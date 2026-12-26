// Requires a disposable non-persistent Redis bound to loopback.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const port = process.env.ITMS_PICKUP_FIXTURE_PORT;
assert.match(port ?? '', /^\d{1,5}$/);
process.env.PICKUP_REDIS_URL = `redis://127.0.0.1:${port}`;
const require = createRequire(import.meta.url);
const { pickupCommand } = require('../../src/domains/gps/services/pickup-runtime.ts');
const {
  captureConfiguredRouteFix, ROUTE_TRACE_SECONDS, ROUTE_TRACE_SAMPLE_SECONDS, ROUTE_TRACE_MAX_SAMPLES, ROUTE_TRACE_INDEX,
} = require('../../src/domains/gps/services/route-trace-capture.ts');

const tripId = randomUUID();
const routeId = 'route-trace-fixture';
const key = `route-trace:trip:${tripId}`;
const timestamp = Math.floor(Date.now() / 15000) * 15000;
const fix = { tripId, routeId, busId: 'trace-bus', shift: 'morning', lat: 26.15, lng: 91.73, accuracy: 10, timestamp: new Date(timestamp) };

try {
  delete process.env.ITMS_TRACE_ROUTE_IDS;
  assert.equal(await captureConfiguredRouteFix(fix), false);
  process.env.ITMS_TRACE_ROUTE_IDS = routeId;
  assert.equal(await captureConfiguredRouteFix({ ...fix, routeId: 'other-route' }), false);
  assert.equal(await captureConfiguredRouteFix({ ...fix, accuracy: 80 }), false);
  assert.deepEqual(
    (await Promise.all([captureConfiguredRouteFix(fix), captureConfiguredRouteFix(fix)])).sort(),
    [false, true],
  );
  const [stored] = await pickupCommand(['HVALS', key]);
  assert.deepEqual(JSON.parse(stored), {
    routeId, busId: fix.busId, reportedShift: 'morning', lat: 26.15, lng: 91.73,
    accuracy: 10, capturedAt: new Date(timestamp).toISOString(),
  });
  await pickupCommand(['EXPIRE', key, '60']);
  assert.equal(await captureConfiguredRouteFix({
    ...fix, timestamp: new Date(timestamp + ROUTE_TRACE_SAMPLE_SECONDS * 1000),
  }), true);
  const ttl = await pickupCommand(['TTL', key]);
  assert.ok(ttl > 0 && ttl <= 60 && ttl < ROUTE_TRACE_SECONDS);
  await pickupCommand(['EVAL', "for i=1,tonumber(ARGV[1]) do redis.call('HSET',KEYS[1],'fixture'..i,'{}') end return 1",
    '1', key, String(ROUTE_TRACE_MAX_SAMPLES - 2)]);
  assert.equal(await captureConfiguredRouteFix({
    ...fix, timestamp: new Date(timestamp + ROUTE_TRACE_SAMPLE_SECONDS * 2000),
  }), false);
  assert.equal(await pickupCommand(['HLEN', key]), ROUTE_TRACE_MAX_SAMPLES);
  console.log('PASS opt-in scope, one sample per slot, retention deadline and per-trip cap in real Redis');
} finally {
  await pickupCommand(['DEL', key]);
  await pickupCommand(['ZREM', ROUTE_TRACE_INDEX, key]);
}
