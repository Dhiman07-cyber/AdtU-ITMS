// Run against an isolated, non-persistent Redis container named below.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const name = process.argv[2];
assert.match(name ?? '', /^itms-trip-test-phase1-[a-z0-9-]+$/);
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 15000 }).trim();
const endpoint = docker('port', name, '6379');
assert.match(endpoint, /^127\.0\.0\.1:\d+$/);
const config = docker('exec', name, 'redis-cli', '--raw', 'CONFIG', 'GET', 'appendonly', 'save');
assert.match(config, /appendonly\r?\nno/);
assert.match(config, /(?:^|\r?\n)save(?:\r?\n\r?\n|$)/);
process.env.PICKUP_REDIS_URL = `redis://${endpoint}`;
const require = createRequire(import.meta.url);
const { pickupCommand, putPickupPoint, getPickupPoint, deletePickupPoint } =
  require('../../src/domains/gps/services/pickup-runtime.ts');
const { captureConfiguredRouteFix } = require('../../src/domains/gps/services/route-trace-capture.ts');
const busId = randomUUID(), tripId = randomUUID(), routeId = `trace-${randomUUID()}`;
const point = { busId, tripId, studentUid: 'synthetic-rider', flagId: randomUUID(), lat: 26.15, lng: 91.73 };
process.env.ITMS_TRACE_ROUTE_IDS = routeId;
const trace = { ...point, routeId, shift: 'morning', timestamp: new Date(), accuracy: 10 };
let resumed = false;
try {
  await putPickupPoint(point);
  // Redis command errors occupy one FIFO acknowledgment. An adjacent valid
  // read must still complete on the same connection.
  const id = await pickupCommand(['CLIENT', 'ID']);
  const duplicate = await Promise.allSettled([
    pickupCommand(['GET', 'deny', 'invalid-extra-argument']),
    getPickupPoint(point.flagId),
  ]);
  assert.equal(duplicate[0].reason?.reason, 'command_rejected');
  assert.deepEqual(duplicate[1].value, point);
  assert.equal(await pickupCommand(['CLIENT', 'ID']), id);

  docker('exec', name, 'redis-cli', 'CLIENT', 'PAUSE', '10000', 'ALL');
  const backlog = Array.from({ length: 260 }, () => getPickupPoint(point.flagId));
  const outcomes = await Promise.allSettled([
    ...backlog, putPickupPoint({ ...point, flagId: randomUUID() }),
    deletePickupPoint(busId, point.flagId), captureConfiguredRouteFix(trace),
  ]);
  assert.ok(outcomes.some(result => result.status === 'rejected' && result.reason?.reason === 'command_timeout'));
  assert.ok(outcomes.some(result => result.status === 'rejected' && result.reason?.reason === 'queue_full'));
  assert.ok(outcomes.every(result => result.status === 'rejected'));
  docker('exec', name, 'redis-cli', 'CLIENT', 'UNPAUSE');
  resumed = true;
  const recovered = { ...point, flagId: randomUUID() };
  await Promise.all([putPickupPoint(recovered), captureConfiguredRouteFix(trace)]);
  assert.deepEqual(await getPickupPoint(recovered.flagId), recovered);
  await deletePickupPoint(busId, recovered.flagId);
  assert.equal(await getPickupPoint(recovered.flagId), null);
  console.log('PASS Redis reply isolation, capped queue, classified timeout and mixed-operation recovery');
} finally {
  if (!resumed) docker('exec', name, 'redis-cli', 'CLIENT', 'UNPAUSE');
}
