// Requires a disposable database initialized with COMPLETE_SCHEMA.sql and a
// disposable, non-persistent container itms-trip-test-closure-redis on loopback.
// Run from the repo root with Node 22 and --import tsx.
import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const require = createRequire(import.meta.url);
const container = process.argv[2];
assert.match(container, /^itms-trip-test-[a-z0-9-]+$/);
const redis = 'itms-trip-test-closure-redis';
const runId = process.send ? process.env.ITMS_CLOSURE_RUN_ID : randomUUID();
assert.match(runId, /^[0-9a-f-]{36}$/);
const bus = `closure-gps-${runId}`;
const device = 'closure-device';
const trip = randomUUID;
const driverA = `closure-driver-a-${runId}`;
const driverB = `closure-driver-b-${runId}`;

async function sql(query) {
  const { stdout } = await run('docker', ['exec', container, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1',
    '-U', 'postgres', '-d', 'itms_trip_test', '-c', query], { timeout: 20_000, windowsHide: true });
  return stdout.trim();
}

const start = (tripId, driver, deviceId = device) => sql(`SELECT public.acquire_registered_trip_lock('${tripId}', '${bus}', '${driver}', 'closure-route', 'morning', 1800, '${deviceId}');`);
const finish = (tripId, driver) => sql(`SELECT public.end_trip_atomically('${tripId}', '${bus}', '${driver}');`);
const visible = () => sql(`SELECT location->>'lat' FROM public.current_trip_live_locations WHERE bus_id='${bus}';`);

async function redisEndpoint() {
  const { stdout } = await run('docker', ['port', redis, '6379'], { timeout: 20_000, windowsHide: true });
  const bind = stdout.trim().match(/^127\.0\.0\.1:(\d{1,5})$/);
  assert.ok(bind, 'Redis test fixture must bind only to loopback');
  const port = Number(bind[1]);
  for (let attempt = 0; attempt < 50; attempt++) {
    const ready = await new Promise(resolve => {
      const socket = connect(port, '127.0.0.1');
      socket.once('error', () => resolve(false));
      socket.once('connect', () => {
        socket.end();
        resolve(true);
      });
    });
    if (ready) return `redis://127.0.0.1:${port}`;
    await delay(100);
  }
  throw new Error('The disposable Redis loopback socket did not become ready');
}

if (process.send) {
  const [, , , tripId, driver, lat] = process.argv;
  assert.match(tripId, /^[0-9a-f-]{36}$/);
  assert.ok([driverA, driverB].includes(driver));
  assert.ok(Number.isFinite(Number(lat)));
  const generation = await sql(`SELECT ownership_generation FROM public.active_trips WHERE trip_id='${tripId}' AND driver_id='${driver}';`);
  assert.match(generation, /^\d+$/);
  const resume = once(process, 'message');
  process.send({ generation });
  await resume;
  process.env.REDIS_URL = await redisEndpoint();
  process.env.NODE_ENV = 'production';
  const { atomicGpsGuardAndUpdate } = require('../../src/domains/gps/services/gps-redis-guard.ts');
  const now = Date.now();
  const quality = await atomicGpsGuardAndUpdate(bus, Number(lat), 91.7, now, now, null, null, 10, tripId, undefined, true);
  const result = await sql(`SELECT public.accept_trip_live_location('${tripId}', '${bus}', '${driver}', '${device}',
    ${generation}, '${new Date(now).toISOString()}', jsonb_build_object('tripId','${tripId}','lat',${Number(lat)},'lng',91.7));`);
  process.send({ quality, result }, () => process.exit(0));
} else {
  async function prepare(tripId, driver, lat) {
    const child = fork(new URL(import.meta.url), [container, tripId, driver, String(lat)], {
      windowsHide: true,
      env: { ...process.env, ITMS_CLOSURE_RUN_ID: runId },
    });
    const failed = once(child, 'exit').then(([code]) => { throw new Error(`GPS worker exited early (${code})`); });
    const [validated] = await Promise.race([once(child, 'message'), failed]);
    return {
      generation: Number(validated.generation),
      async resume() {
        const response = once(child, 'message');
        child.send('resume');
        const [result] = await Promise.race([response, failed]);
        return result;
      },
    };
  }

  await sql(`INSERT INTO public.buses (id,bus_number,capacity) VALUES ('${bus}','${bus}', 24);
    INSERT INTO public.device_sessions (user_id, feature, device_id, expires_at)
    VALUES ('${driverA}', 'driver_location_share', '${device}', clock_timestamp()+interval '1 hour'),
           ('${driverB}', 'driver_location_share', '${device}', clock_timestamp()+interval '1 hour');`);

  const first = trip();
  const second = trip();
  assert.equal(JSON.parse(await start(first, driverA)).success, true);
  assert.deepEqual(await (await prepare(first, driverA, 26.1)).resume(), { quality: 'ok', result: 'ok' });
  const replacementRegistration = await sql(`SELECT public.register_driver_location_session('${driverA}','closure-second-device');`);
  assert.equal(JSON.parse(replacementRegistration).success, false);
  assert.equal(JSON.parse(await start(second, driverB, 'closure-unregistered-device')).error, 'DEVICE_SESSION_CONFLICT');
  assert.equal(await visible(), '26.1');
  const pausedFirst = await prepare(first, driverA, 26.1);
  const delayedFirst = await prepare(first, driverA, 26.1);
  assert.equal(JSON.parse(await start(second, driverB)).handover, true);
  assert.equal(await visible(), '');
  assert.equal((await pausedFirst.resume()).result, 'superseded');
  assert.equal(await visible(), '');
  const successor = await prepare(second, driverB, 26.2);
  assert.ok(successor.generation > pausedFirst.generation);
  assert.deepEqual(await successor.resume(), { quality: 'ok', result: 'ok' });
  assert.equal((await delayedFirst.resume()).result, 'superseded');
  assert.equal(await visible(), '26.2');

  const pickupId = randomUUID();
  await sql(`INSERT INTO public.waiting_flags (id,student_uid,student_name,bus_id,route_id,trip_id)
    VALUES ('${pickupId}','closure-pickup-student-${runId}','Pickup fixture','${bus}','closure-route','${second}');`);
  const pickupResult = await sql(`SELECT public.transition_pickup_from_fix('${pickupId}','${driverB}','auto_acknowledge',
    '${second}',${successor.generation},'${device}',fix_time)
    FROM public.current_trip_live_locations WHERE trip_id='${second}';`);
  assert.equal(JSON.parse(pickupResult).flag.status, 'acknowledged');
  const obsoletePickup = await sql(`SELECT public.transition_pickup_from_fix('${pickupId}','${driverA}','pass_by',
    '${first}',${pausedFirst.generation},'${device}',clock_timestamp());`);
  assert.equal(JSON.parse(obsoletePickup).error, 'FORBIDDEN');

  const pausedSecond = await prepare(second, driverB, 26.2);
  assert.equal(JSON.parse(await finish(second, driverB)).success, true);
  await run('docker', ['restart', redis], { timeout: 20_000, windowsHide: true });
  const { stdout: redisReady } = await run('docker', ['exec', redis, 'redis-cli', 'PING'], { timeout: 20_000, windowsHide: true });
  assert.equal(redisReady.trim(), 'PONG');
  assert.deepEqual(await pausedSecond.resume(), { quality: 'ok', result: 'superseded' });
  assert.equal(await visible(), '');

  const third = trip();
  assert.equal(JSON.parse(await start(third, driverA)).success, true);
  const pausedForReaper = await prepare(third, driverA, 26.3);
  await sql(`UPDATE public.active_trips SET last_heartbeat=clock_timestamp()-interval '12 minutes' WHERE trip_id='${third}';`);
  assert.ok((await sql('SELECT cleaned_trip_id FROM public.reap_stale_trips(600);')).includes(third));
  assert.equal((await pausedForReaper.resume()).result, 'superseded');
  assert.equal(await visible(), '');

  const fourth = trip();
  assert.equal(JSON.parse(await start(fourth, driverB)).success, true);
  const pausedForRevocation = await prepare(fourth, driverB, 26.4);
  await sql(`DELETE FROM public.device_sessions WHERE user_id='${driverB}' AND feature='driver_location_share';`);
  assert.equal((await pausedForRevocation.resume()).result, 'device_revoked');
  assert.equal(await visible(), '');
  assert.equal(JSON.parse(await sql(`SELECT public.extend_registered_trip_lock('${fourth}', '${driverB}', '${bus}', 1800, '${device}');`)).success, false);
  assert.equal(JSON.parse(await sql(`SELECT public.end_registered_trip('${fourth}', '${bus}', '${driverB}', 0, 'completed', '${device}');`)).success, false);

  const legacy = trip();
  assert.equal(JSON.parse(await sql(`SELECT public.acquire_trip_lock('${legacy}', '${bus}', '${driverA}',
    'closure-route', 'morning', 1800, NULL);`)).success, true);
  const legacyGeneration = Number(await sql(`SELECT ownership_generation FROM public.active_trips WHERE trip_id='${legacy}';`));
  const rebound = JSON.parse(await start(trip(), driverA));
  assert.equal(rebound.tripId, legacy);
  assert.equal(rebound.alreadyActive, true);
  const reboundFix = await prepare(legacy, driverA, 26.5);
  assert.ok(reboundFix.generation > legacyGeneration);
  assert.deepEqual(await reboundFix.resume(), { quality: 'ok', result: 'ok' });
  assert.equal(JSON.parse(await finish(legacy, driverA)).success, true);
  assert.equal(await visible(), '');
  console.log('PASS registered start and rollback, canonical location fencing, Redis restart, reaping, device revocation, and GPS pickup authority');
}
