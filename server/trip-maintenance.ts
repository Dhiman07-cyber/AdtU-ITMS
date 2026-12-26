import { logger } from './structured-logger';

export const TRIP_MAINTENANCE_INTERVAL_MS = 60_000;

export function startTripMaintenance(origin = process.env.TRIP_MAINTENANCE_ORIGIN, secret = process.env.CRON_SECRET) {
  if (!origin) return undefined;
  let endpoint: URL;
  try {
    endpoint = new URL('/api/cron/cleanup-stale-locks?scope=trip', origin);
    const internalHttp = endpoint.protocol === 'http:' && ['nextjs', '127.0.0.1', 'localhost'].includes(endpoint.hostname);
    if (!secret || endpoint.username || endpoint.password || (endpoint.protocol !== 'https:' && !internalHttp)) {
      throw new Error('Invalid maintenance configuration');
    }
  } catch {
    logger.warn('trip_maintenance_configuration_invalid');
    return undefined;
  }

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${secret}` },
        redirect: 'error',
        signal: AbortSignal.timeout(45_000),
      });
      await response.body?.cancel();
      if (!response.ok) logger.warn('trip_maintenance_request_incomplete', { status: response.status });
    } catch {
      logger.warn('trip_maintenance_request_unavailable');
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), TRIP_MAINTENANCE_INTERVAL_MS);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}
