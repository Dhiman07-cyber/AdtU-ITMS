// Requires a disposable local Redis on port 56381. Each update uses a separate Node process.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const run = promisify(execFile);
const bus = `trip-generation-${randomUUID()}`;
const first = randomUUID();
const second = randomUUID();
const now = Date.now();

async function worker(operation, args) {
  const code = `
    const gps = require('./src/domains/gps/services/gps-redis-guard.ts');
    gps[process.argv[1]](...JSON.parse(process.argv[2])).then(
      value => { console.log(JSON.stringify(value ?? null)); process.exit(0); },
      error => { console.error(error); process.exit(1); }
    );
  `;
  const { stdout } = await run(process.execPath, [
    '--import', 'tsx', '-e', code, operation, JSON.stringify(args),
  ], {
    env: { ...process.env, REDIS_URL: 'redis://127.0.0.1:56381', NODE_ENV: 'production' },
    timeout: 15_000,
    windowsHide: true,
  });
  return JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
}

const update = (tripId, start, capture, lat) => worker('atomicGpsGuardAndUpdate', [
  bus, lat, 91.73, capture, capture, 0, 0, 12, tripId, start,
]);

assert.equal(await update(first, now - 1000, now, 26.14), 'ok');
assert.equal(await update(second, now + 1000, now + 2000, 26.14), 'ok');
assert.equal(await update(first, now - 1000, now + 3000, 26.141), 'superseded');
await worker('clearGpsState', [bus, first]);
assert.equal((await worker('getGpsStateFromRedis', [bus])).tripId, second);
await worker('clearGpsState', [bus, second]);
assert.equal(await update(second, now + 1000, now + 4000, 26.14), 'superseded');
assert.equal(await worker('getGpsStateFromRedis', [bus]), null);
console.log('PASS newer generation, scoped cleanup, and terminal tombstone across separate Redis clients');
