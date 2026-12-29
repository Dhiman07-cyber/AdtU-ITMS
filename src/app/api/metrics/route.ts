/**
 * Prometheus Metrics API Route (`/api/metrics`)
 * Exports all registered runtime and infrastructure metrics in standard Prometheus text format.
 *
 * Restricted to administrators and authenticated monitoring scrapers.
 */

import { verifyApiAuth } from '@/lib/security/api-auth';
import { NextRequest, NextResponse } from 'next/server';
import { metricsRegistry } from '@/lib/observability/metrics';
import { nodeRuntimeCollector } from '@/lib/observability/infrastructure/node';
import { getSupabaseServer } from '@/lib/supabase-server';
import * as net from 'node:net';
import * as tls from 'node:tls';
import crypto from 'crypto';

export const dynamic = 'force-dynamic';

interface FleetCounts {
  registered: number;
  operational: number;
  on_trip: number;
}

const FLEET_REFRESH_MS = 30_000;
let fleetRefresh: Promise<FleetCounts | null> | undefined;
let fleetRefreshExpiresAt = 0;
let fleetSampleTime = 0;

function readFleetCounts() {
  if (!fleetRefresh || (fleetRefreshExpiresAt && Date.now() >= fleetRefreshExpiresAt)) {
    fleetRefreshExpiresAt = 0;
    fleetRefresh = (async () => {
      try {
        const { data, error } = await getSupabaseServer()
          .rpc('fleet_utilization_counts')
          .abortSignal(AbortSignal.timeout(1200))
          .single<FleetCounts>();
        if (error || !data) return null;
        fleetSampleTime = Date.now() / 1000;
        return data;
      } catch {
        return null;
      } finally {
        fleetRefreshExpiresAt = Date.now() + FLEET_REFRESH_MS;
      }
    })();
  }
  return fleetRefresh;
}

async function probeRedis(): Promise<{ usedMemory: number; totalCommands: number } | null> {
  const redisUrl = process.env.REDIS_URL || 'redis://redis:6379';
  let host = 'redis';
  let port = 6379;
  let password = process.env.ITMS_REDIS_PASSWORD || '';
  let useTls = false;
  try {
    const u = new URL(redisUrl);
    host = u.hostname || 'redis';
    port = parseInt(u.port || '6379', 10);
    useTls = u.protocol === 'rediss:';
    if (u.password) password = decodeURIComponent(u.password);
  } catch {}

  return new Promise((resolve) => {
    let socket: net.Socket;
    const timer = setTimeout(() => {
      try { socket?.destroy(); } catch {}
      resolve(null);
    }, 1200);

    try {
      const onConnect = () => {
        let cmd = '';
        if (password) cmd += `*2\r\n$4\r\nAUTH\r\n$${Buffer.byteLength(password)}\r\n${password}\r\n`;
        cmd += 'INFO memory\r\nINFO stats\r\nQUIT\r\n';
        socket.write(cmd);
      };
      socket = useTls
        ? tls.connect({ host, port, servername: host }, onConnect)
        : net.createConnection({ host, port }, onConnect);

      let buf = '';
      socket.on('data', (d) => { buf += d.toString(); });
      socket.on('end', () => {
        clearTimeout(timer);
        const memMatch = buf.match(/used_memory:(\d+)/);
        const cmdMatch = buf.match(/total_commands_processed:(\d+)/);
        resolve({
          usedMemory: memMatch ? parseInt(memMatch[1], 10) : 0,
          totalCommands: cmdMatch ? parseInt(cmdMatch[1], 10) : 0,
        });
      });
      socket.on('error', () => {
        clearTimeout(timer);
        resolve(null);
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get('authorization') || '';
  const metricsSecret = process.env.METRICS_SECRET;
  const configured = Buffer.from(metricsSecret || '');
  const provided = Buffer.from(authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '');
  const validScraper = configured.length > 0 && configured.length === provided.length &&
    crypto.timingSafeEqual(provided, configured);

  if (!validScraper) {
    const auth = await verifyApiAuth(request, ['admin']);
    if (!auth.authenticated) {
      return new NextResponse('# Unauthorized: admin authentication or valid metrics secret required', {
        status: 401,
        headers: { 'Content-Type': 'text/plain' },
      });
    }
  }

  try {
    // Trigger on-demand collection of Node.js process metrics
    nodeRuntimeCollector.collect();

    const prometheusText = metricsRegistry.toPrometheusFormat();

    // Export standard Node.js process aliases without itms_ prefix for standard Grafana templates
    const cpu = process.cpuUsage();
    const mem = process.memoryUsage();
    const cpuSeconds = ((cpu.user + cpu.system) / 1e6).toFixed(4);

    const standardAliases = [
      '# HELP process_cpu_seconds_total Total user and system CPU time spent in seconds',
      '# TYPE process_cpu_seconds_total counter',
      `process_cpu_seconds_total ${cpuSeconds}`,
      '# HELP process_resident_memory_bytes Resident memory size in bytes',
      '# TYPE process_resident_memory_bytes gauge',
      `process_resident_memory_bytes ${mem.rss}`,
      '# HELP nodejs_heap_size_used_bytes Node.js heap memory used in bytes',
      '# TYPE nodejs_heap_size_used_bytes gauge',
      `nodejs_heap_size_used_bytes ${mem.heapUsed}`,
      '# HELP nodejs_heap_size_total_bytes Node.js heap memory total in bytes',
      '# TYPE nodejs_heap_size_total_bytes gauge',
      `nodejs_heap_size_total_bytes ${mem.heapTotal}`,
    ];

    const [redisInfo, fleet] = await Promise.all([probeRedis(), readFleetCounts()]);
    if (fleet) {
      standardAliases.push(
        '# HELP itms_buses_total Registered buses in inventory including inactive and maintenance units',
        '# TYPE itms_buses_total gauge',
        `itms_buses_total ${fleet.registered}`,
        '# HELP itms_buses_operational Buses with active inventory status',
        '# TYPE itms_buses_operational gauge',
        `itms_buses_operational ${fleet.operational}`,
        '# HELP itms_buses_on_trip Operational buses with a current unexpired active trip',
        '# TYPE itms_buses_on_trip gauge',
        `itms_buses_on_trip ${fleet.on_trip}`,
        '# HELP itms_fleet_sample_timestamp_seconds Unix timestamp of the fleet count sample',
        '# TYPE itms_fleet_sample_timestamp_seconds gauge',
        `itms_fleet_sample_timestamp_seconds ${fleetSampleTime}`,
      );
    }
    if (redisInfo) {
      standardAliases.push(
        '# HELP redis_memory_used_bytes Redis memory used in bytes',
        '# TYPE redis_memory_used_bytes gauge',
        `redis_memory_used_bytes ${redisInfo.usedMemory}`,
        '# HELP redis_commands_total Total Redis commands processed',
        '# TYPE redis_commands_total counter',
        `redis_commands_total ${redisInfo.totalCommands}`,
        '# HELP itms_redis_memory_used_bytes Redis memory used in bytes',
        '# TYPE itms_redis_memory_used_bytes gauge',
        `itms_redis_memory_used_bytes ${redisInfo.usedMemory}`,
        '# HELP itms_redis_commands_total Total Redis commands processed',
        '# TYPE itms_redis_commands_total counter',
        `itms_redis_commands_total ${redisInfo.totalCommands}`
      );
    }

    const fullText = `${prometheusText.trim()}\n${standardAliases.join('\n')}\n`;

    return new NextResponse(fullText, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    });
  } catch (err: any) {
    console.error('[metrics] Error generating metrics:', err?.message);
    return new NextResponse('# Error generating metrics', {
      status: 500,
      headers: { 'Content-Type': 'text/plain' },
    });
  }
}
