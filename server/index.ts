import 'dotenv/config';
import crypto from 'crypto';
import { createServer } from 'http';
import { wsServer } from './websocket-server';
import { logger } from './structured-logger';
import { healthService } from './health-service';
import { metricsService } from './metrics-service';
import { stopOfflineQueue } from './offline-queue';
import { stopRateLimiter } from './rate-limiter';
import { stopMessageValidator } from './message-validator';
import { validateEnvironment } from '../src/lib/env-validator';
import { redisClient } from './redis-client';
import { initRedisBroadcastRelay } from './redis-broadcast';

import { assertPrivilegedTokenSafe } from './authenticator';
import { processTripNotifications } from '../src/domains/trip/services/trip-notification.service';
import { startTripMaintenance } from './trip-maintenance';
import { metricsRegistry } from '../src/lib/observability/metrics';
import { adminAuth } from '../src/lib/firebase-admin';

const WS_PORT = parseInt(process.env.PORT || process.env.WS_PORT || '3001', 10);
const HEALTH_PORT = parseInt(process.env.HEALTH_PORT || '9090', 10);

function isAuthorizedMetricsRequest(authHeaderRaw: string | string[] | undefined): boolean {
  const expectedToken = (process.env.METRICS_SECRET || process.env.METRICS_TOKEN || '').trim();
  if (!expectedToken) return false;
  const authHeader = Array.isArray(authHeaderRaw) ? authHeaderRaw[0] : String(authHeaderRaw || '');
  const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!provided) return false;
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expectedToken, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

async function main() {
  if (process.env.NODE_ENV === 'production') {
    try {
      assertPrivilegedTokenSafe();
    } catch (err: any) {
      logger.error('startup_blocked_insecure_token', { error: err.message });
      process.exit(1);
    }
  }

  const envCheck = validateEnvironment({ isWebSocketServer: true });
  if (!envCheck.valid && process.env.NODE_ENV === 'production') {
    logger.error('startup_blocked_invalid_environment', { missing: envCheck.missing });
    process.exit(1);
  }
  if (!adminAuth) {
    logger.warn('Firebase Admin credentials not found; auth will reject all connections', { port: WS_PORT });
  }

  const server = createServer((req, res) => {
    // Health probe responder on main server port (for Render, Railway, and external keep-alive crons)
    const rawUrl = req.url?.split('?')[0];
    if (rawUrl === '/health' || rawUrl === '/health/live' || rawUrl === '/') {
      const status = healthService.liveness();
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.writeHead(status.status === 'ok' ? 200 : 503);
      res.end(JSON.stringify({ status: status.status, service: 'itms-ws-server', uptime: status.uptime }));
      return;
    }
    if (rawUrl === '/health/ready') {
      const status = healthService.readiness();
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.writeHead(status.status === 'ok' ? 200 : 503);
      res.end(JSON.stringify(status));
      return;
    }
    if (rawUrl === '/metrics' || rawUrl === '/metrics/json') {
      // F-WS-05: Protect /metrics endpoints with constant-time dedicated METRICS_SECRET / METRICS_TOKEN
      if (!isAuthorizedMetricsRequest(req.headers.authorization)) {
        res.setHeader('Content-Type', 'application/json');
        res.writeHead(401);
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      if (rawUrl === '/metrics') {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.writeHead(200);
        res.end(`${metricsService.prometheus()}\n${metricsRegistry.toPrometheusFormat()}`);
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.writeHead(200);
      res.end(JSON.stringify(metricsService.snapshot()));
      return;
    }
    // F-WS-05: Always terminate unmatched HTTP requests instead of hanging
    res.setHeader('Content-Type', 'application/json');
    res.writeHead(404);
    res.end(JSON.stringify({ error: 'Not Found' }));
  });
  wsServer.start(server);

  // Register listeners before the first connection so retry after a cold Redis
  // outage restores the same role and assignment subscriptions.
  if (process.env.REDIS_URL) await initRedisBroadcastRelay();
  void redisClient.connect();

  server.listen(WS_PORT, () => {
    logger.info('websocket_runtime_started', { port: WS_PORT });
  });

  const healthServer = createServer((req, res) => {
    const rawHealthUrl = req.url?.split('?')[0];
    res.setHeader('Content-Type', 'application/json');

    if (rawHealthUrl === '/health/live') {
      const status = healthService.liveness();
      res.writeHead(status.status === 'ok' ? 200 : 503);
      res.end(JSON.stringify({ status: status.status, uptime: status.uptime }));
    } else if (rawHealthUrl === '/health/ready') {
      const status = healthService.readiness();
      res.writeHead(status.status === 'ok' ? 200 : 503);
      res.end(JSON.stringify(status));
    } else if (rawHealthUrl === '/health/startup') {
      healthService.startup().then((status) => {
        res.writeHead(status.status === 'ok' ? 200 : 503);
        res.end(JSON.stringify(status));
      }).catch(() => {
        res.writeHead(503);
        res.end(JSON.stringify({ status: 'error' }));
      });
      return;
    } else if (rawHealthUrl === '/health') {
      res.writeHead(200);
      res.end(JSON.stringify(healthService.liveness()));
    } else if (rawHealthUrl === '/metrics' || rawHealthUrl === '/metrics/json') {
      // Require dedicated metrics token in production when configured (or always if METRICS_SECRET/METRICS_TOKEN set)
      const metricsSecretConfigured = Boolean((process.env.METRICS_SECRET || process.env.METRICS_TOKEN || '').trim());
      if ((process.env.NODE_ENV === 'production' || metricsSecretConfigured) && !isAuthorizedMetricsRequest(req.headers.authorization)) {
        res.writeHead(401);
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      if (rawHealthUrl === '/metrics') {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.writeHead(200);
        res.end(`${metricsService.prometheus()}\n${metricsRegistry.toPrometheusFormat()}`);
      } else {
        res.writeHead(200);
        res.end(JSON.stringify(metricsService.snapshot()));
      }
    } else {
      res.writeHead(404);
      res.end(JSON.stringify({ error: 'not_found' }));
    }
  });

  if (HEALTH_PORT !== WS_PORT) {
    healthServer.listen(HEALTH_PORT, () => {
      logger.info('health_server_started', { port: HEALTH_PORT });
    });
  }

  let notificationRun: Promise<void> | undefined;
  const notificationTimer = setInterval(() => {
    if (notificationRun) return;
    notificationRun = processTripNotifications()
      .catch(() => logger.warn('trip_notification_recovery_unavailable'))
      .finally(() => { notificationRun = undefined; });
  }, 15_000);
  notificationTimer.unref();
  const stopTripMaintenance = startTripMaintenance();

  let shuttingDown = false;
  const shutdown = async (signal: string, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;

    clearInterval(notificationTimer);
    stopTripMaintenance?.();
    logger.info('shutdown_started', { signal, drainTimeout: 30000 });

    healthService.startShutdown();
    healthService.startDraining();

    const drainTimer = setTimeout(() => {
      logger.warn('drain_timeout_reached', { elapsed: healthService.getDrainElapsed() });
      forceExit(exitCode);
    }, 30000);
    drainTimer.unref();

    wsServer.shutdown(() => {
      clearTimeout(drainTimer);
      healthService.stopDraining();
      stopOfflineQueue();
      stopRateLimiter();
      stopMessageValidator();
      redisClient.disconnect();
      try { server.close(); } catch {}
      try { healthServer.close(); } catch {}
      forceExit(exitCode);
    });
  };

  const forceExit = (code = 0) => {
    logger.info('shutdown_complete', { exitCode: code });
    process.exit(code);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM', 0));
  process.on('SIGINT', () => shutdown('SIGINT', 0));
  process.on('uncaughtException', (err) => {
    logger.error('uncaught_exception', { error: err.message, stack: err.stack });
    void shutdown('uncaughtException', 1);
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('unhandled_rejection', { reason: String(reason) });
  });
}

main().catch(err => {
  logger.error('fatal_error', { error: (err as Error).message, stack: (err as Error).stack });
  process.exit(1);
});
