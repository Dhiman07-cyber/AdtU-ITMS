import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const container = process.argv[2];
assert.match(container ?? '', /^itms-trip-test-[a-z0-9-]+$/);
const run = promisify(execFile);
const docker = async (...args) => (await run('docker', args, { timeout: 6000, windowsHide: true })).stdout.trim();
const address = await docker('port', container, '6379');
assert.match(address, /^127\.0\.0\.1:\d{1,5}$/);
process.env.REDIS_URL = `redis://${address}`;
const require = createRequire(import.meta.url);
const { redisClient } = require('../../server/redis-client.ts');
const { redisPubSub } = require('../../server/redis-pubsub.ts');
const channel = `closure-redis-listener-${randomUUID()}`;
const seen = new Set();

async function expectDelivery(message) {
  for (let attempt = 0; attempt < 20; attempt++) {
    await docker('exec', container, 'redis-cli', 'PUBLISH', channel, message);
    if (seen.has(message)) return;
    await sleep(200);
  }
  assert.fail(`Relay did not receive the fixture message: ${message}`);
}

try {
  assert.equal(redisClient.isReady(), false);
  await redisPubSub.subscribe(channel, message => seen.add(message));
  assert.equal(redisClient.isSubscriptionReady(), false);
  assert.equal(await redisClient.connect(), true);
  await expectDelivery('queued-before-connect');
  assert.equal(redisClient.isSubscriptionReady(), true);
  for (const message of ['after-subscriber-reconnect', 'after-second-disconnect']) {
    await docker('exec', container, 'redis-cli', 'CLIENT', 'KILL', 'TYPE', 'pubsub');
    await expectDelivery(message);
    assert.equal(redisClient.isSubscriptionReady(), true);
  }
  console.log('PASS acknowledged subscription readiness, registration before connection and repeated Redis subscriber recovery');
  process.exit(0);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
