// Run with Node 22 and --import tsx against the dedicated disposable Redis on port 56381.
import { randomUUID } from 'node:crypto';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { setTimeout } from 'node:timers/promises';
import { computeDistribution } from '../gps/gps-metrics';

async function main() {
  const endpoint = 'redis://127.0.0.1:56381';
  Object.assign(process.env, { REDIS_URL: endpoint, PICKUP_REDIS_URL: endpoint, NODE_ENV: 'production' });
  const gps = await import('../../src/domains/gps/services/gps-redis-guard');
  const pickup = await import('../../src/domains/gps/services/pickup-runtime');

  async function counters() {
    const raw = await gps.executeGpsRedisCommand(['INFO', 'all']);
    if (!raw) throw new Error('Disposable Redis is unavailable');
    const fields = Object.fromEntries(raw.split('\r\n').filter(line => line.includes(':')).map(line => line.split(':', 2)));
    return {
      connections: Number(fields.total_connections_received),
      clients: Number(fields.connected_clients),
      commands: Number(fields.total_commands_processed),
      memoryBytes: Number(fields.used_memory),
      luaCalls: Number(fields.cmdstat_eval?.match(/calls=(\d+)/)?.[1] ?? 0),
      mgetCalls: Number(fields.cmdstat_mget?.match(/calls=(\d+)/)?.[1] ?? 0),
    };
  }

  const prefix = 'perf-b-' + randomUUID();
  const buses = Array.from({ length: 50 }, (_, i) => ({ bus: prefix + '-' + i, trip: randomUUID() }));
  const points = Array.from({ length: 30 }, (_, i) => ({
    flagId: randomUUID(), studentUid: 'fixture-' + i, tripId: buses[0].trip,
    busId: buses[0].bus, lat: 26.14, lng: 91.73,
  }));
  await counters(); // Establish the shared GPS socket before the measured windows.
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  const latencies: number[] = [];
  const outcomes: Record<string, number> = {};
  const cpuStart = process.cpuUsage();
  const before = await counters();
  const start = performance.now();
  const tripStart = Date.now() - 1000;
  await Promise.all(buses.map(async ({ bus, trip }, i) => {
    for (let tick = 0; tick < 5; tick++) {
      const due = start + i * 60 + tick * 3000;
      await setTimeout(Math.max(0, due - performance.now()));
      const time = performance.now();
      const now = Date.now();
      const result = await gps.atomicGpsGuardAndUpdate(bus, 26.14, 91.73, now, now, 0, 0, 10, trip, tripStart);
      latencies.push(performance.now() - time);
      outcomes[result] = (outcomes[result] ?? 0) + 1;
    }
  }));
  const elapsedMs = performance.now() - start;
  const after = await counters();
  const cpu = process.cpuUsage(cpuStart);
  delay.disable();
  console.log(JSON.stringify({
    case: 'GPS Redis guard, 50 buses, five fixes each at 3-second cadence',
    elapsedMs, outcomes, latencyMs: computeDistribution(latencies),
    redisBefore: before, redisAfter: after, nodeCpuUs: cpu,
    nodeRssBytes: process.memoryUsage().rss, eventLoopP95Ms: delay.percentile(95) / 1e6,
  }));

  const pickupBefore = await counters();
  const createTimes: number[] = [];
  for (const point of points) {
    const time = performance.now();
    await pickup.putPickupPoint(point);
    createTimes.push(performance.now() - time);
  }
  const pickupAfterCreate = await counters();
  const pickupReadTimes: number[] = [];
  for (let i = 0; i < 30; i++) {
    const time = performance.now();
    const found = await pickup.getPickupPointsForBus(buses[0].bus);
    if (found.size !== points.length) throw new Error('Private pickup fixture was incomplete');
    pickupReadTimes.push(performance.now() - time);
  }
  const pickupAfterRead = await counters();
  console.log(JSON.stringify({
    case: '30 sequential private pickup writes, then 30 reads of the same 30-point bus',
    createLatencyMs: computeDistribution(createTimes), readLatencyMs: computeDistribution(pickupReadTimes),
    redisBefore: pickupBefore, redisAfterCreate: pickupAfterCreate, redisAfterRead: pickupAfterRead,
  }));
  await pickup.clearPickupPoints(buses[0].bus, buses[0].trip);
  for (const { bus } of buses) await gps.clearGpsState(bus);
}

main().then(() => process.exit(0), error => {
  console.error(error);
  process.exit(1);
});
