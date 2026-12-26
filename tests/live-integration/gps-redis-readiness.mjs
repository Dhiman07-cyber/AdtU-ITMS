// Run with Node 22 and --import tsx against disposable ordinary Redis on a fixed loopback port.
import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const container = 'itms-trip-test-closure-redis';

async function docker(...args) {
  return (await run('docker', args, { timeout: 60_000, windowsHide: true })).stdout.trim();
}

if (process.send) {
  const { atomicGpsGuardAndUpdate } = await import('../../src/domains/gps/services/gps-redis-guard.ts');
  const { healthRegistry } = await import('../../src/lib/observability/health.ts');
  process.on('message', async ({ operation, args }) => {
    const result = operation === 'health'
      ? (await healthRegistry.runCheck('redis')).status
      : await atomicGpsGuardAndUpdate(...args);
    process.send(result);
  });
} else {
  const address = await docker('port', container, '6379');
  assert.match(address, /^127\.0\.0\.1:\d{1,5}$/);
  const children = [];
  const bus = `closure-readiness-${randomUUID()}`;
  const trip = randomUUID();
  const now = Date.now();

  function worker(mode, url = `redis://${address}`) {
    const child = fork(new URL(import.meta.url), {
      env: { ...process.env, NODE_ENV: mode, REDIS_URL: url, ITMS_REDIS_PASSWORD: '' },
      windowsHide: true,
    });
    children.push(child);
    let exitCode;
    const onExit = code => { exitCode = code; };
    child.once('exit', onExit);
    return async (operation, args) => {
      assert.equal(exitCode, undefined, 'GPS worker must still be running');
      const abort = AbortSignal.timeout(15_000);
      const reply = once(child, 'message', { signal: abort });
      child.send({ operation, args });
      return (await reply)[0];
    };
  }

  const sendFix = (client, capture, latitude = 26.15) =>
    client('fix', [bus, latitude, 91.73, capture, capture, 0, 0, 12, trip, now - 1000, true]);

  try {
    const a = worker('production');
    const b = worker('production');
    assert.equal(await a('health'), 'UP');
    assert.equal(await b('health'), 'UP');
    assert.equal(await sendFix(a, now), 'ok');
    assert.equal(await sendFix(b, now - 500), 'out_of_order');
    assert.equal(await sendFix(b, now, 26.153), 'duplicate');

    await docker('stop', '--time', '1', container);
    const cold = worker('production');
    for (const client of [a, b, cold]) {
      assert.equal(await client('health'), 'DOWN');
      assert.equal(await sendFix(client, now + 1_000), 'redis_unavailable');
    }
    const unconfigured = worker('production', '');
    assert.equal(await unconfigured('health'), 'DOWN');
    assert.equal(await sendFix(unconfigured, now + 1_000), 'redis_unavailable');
    const dev = worker('development', '');
    assert.equal(await dev('health'), 'DEGRADED');
    assert.equal(await sendFix(dev, now + 1_000), 'ok');
    const unspecified = worker('', '');
    assert.equal(await unspecified('health'), 'DOWN');
    assert.equal(await sendFix(unspecified, now + 1_000), 'redis_unavailable');

    await docker('start', container);
    assert.equal(await docker('port', container, '6379'), address, 'Use a fixed port that survives container restart');
    for (const client of [b, a, cold]) {
      for (let attempt = 0; ; attempt++) {
        if (await client('health') === 'UP') break;
        assert.ok(attempt < 10, 'GPS worker did not recover Redis readiness');
        await delay(150);
      }
    }
    assert.equal(await sendFix(b, now + 2_000), 'ok');
    assert.equal(await sendFix(a, now + 1_000), 'out_of_order');
    assert.equal(await sendFix(cold, now + 2_000, 26.153), 'duplicate');
    console.log('PASS production GPS admission and readiness across workers, outage, cold start and Redis recovery');
  } finally {
    for (const child of children) child.kill();
    await docker('start', container);
  }
}
