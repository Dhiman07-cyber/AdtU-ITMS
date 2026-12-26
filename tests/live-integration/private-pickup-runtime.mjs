// Run from the repository root with Node 22 and --import tsx.
// Use a disposable, non-persistent Redis on loopback (default port 56381).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const port = process.env.ITMS_PICKUP_FIXTURE_PORT || '56381';
assert.match(port, /^\d{1,5}$/);
process.env.PICKUP_REDIS_URL = `redis://127.0.0.1:${port}`;
const require = createRequire(import.meta.url);
const { clearPickupPoints, getPickupPoint, getPickupPointsForBus, putPickupPoint } =
  require('../../src/domains/gps/services/pickup-runtime.ts');

const busId = randomUUID();
const previous = {
  busId, flagId: randomUUID(), tripId: randomUUID(), studentUid: 'fixture-previous', lat: 26.15, lng: 91.73,
};
const current = {
  ...previous, flagId: randomUUID(), tripId: randomUUID(), studentUid: 'fixture-current',
};

try {
  await putPickupPoint(previous);
  await putPickupPoint(current);
  assert.deepEqual(await getPickupPoint(previous.flagId), previous);
  const visible = await getPickupPointsForBus(busId);
  assert.deepEqual(visible.get(previous.flagId), previous);
  assert.deepEqual(visible.get(current.flagId), current);

  await clearPickupPoints(busId, previous.tripId);
  assert.equal(await getPickupPoint(previous.flagId), null);
  assert.deepEqual(await getPickupPoint(current.flagId), current);
  assert.deepEqual(Array.from((await getPickupPointsForBus(busId)).keys()), [current.flagId]);
  console.log('PASS private points are visible and trip-scoped cleanup preserves the successor');
} finally {
  await clearPickupPoints(busId, '');
}
