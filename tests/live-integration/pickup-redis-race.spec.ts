// Run with: npx tsx tests/live-integration/pickup-redis-race.spec.ts
// This test deliberately uses loopback Redis only and never loads .env.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

async function main() {
  process.env.REDIS_URL = 'redis://127.0.0.1:6379';
  delete process.env.ITMS_REDIS_PASSWORD;
  const { executeGpsRedisCommand: command, setRedisActiveFlag, updateRedisActiveFlag } =
    await import('../../src/domains/gps/services/gps-redis-guard');
  assert.equal(await command(['PING']), 'PONG');
  const busId = `test-pickup-${randomUUID()}`;
  const key = `flags:active:${busId}`;
  try {
    await setRedisActiveFlag(busId, {
      flagId: 'test-flag', studentUid: 'synthetic-student', studentName: 'Test',
      stopName: 'Test', lat: 26.14, lng: 91.73, routeProgressMeters: 0,
      ackSent: false, busId, routeId: 'test-route', tripId: 'test-trip', createdAt: Date.now(),
    });
    await updateRedisActiveFlag(busId, 'test-flag', { ackSent: true });
    const updated = await command(['HGET', key, 'test-flag']);
    assert.equal(JSON.parse(updated!).ackSent, true);
    // Another process cancels while this process still has an old memory copy.
    await command(['HDEL', key, 'test-flag']);
    await updateRedisActiveFlag(busId, 'test-flag', { ackSent: true });
    assert.equal(await command(['HGET', key, 'test-flag']), null);
    console.log('PASS: Redis acknowledgement cannot resurrect a removed pickup request');
  } finally {
    await command(['DEL', key, `flags:hydrated:${busId}`]);
  }
}
main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
