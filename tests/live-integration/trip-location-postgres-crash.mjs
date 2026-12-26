// Use only the disposable itms-trip-test-master-crash container, initialized
// with COMPLETE_SCHEMA.sql and created with --label itms.fixture=unlogged-crash.
// The container must keep its data volume while stopped.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const container = 'itms-trip-test-master-crash';
const options = { timeout: 20_000, windowsHide: true };
const docker = async (...args) => (await run('docker', args, options)).stdout.trim();
const sql = query => docker('exec', container, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1',
  '-U', 'postgres', '-d', 'itms_trip_test', '-c', query);

assert.equal(await docker('inspect', '--format', '{{index .Config.Labels "itms.fixture"}}', container), 'unlogged-crash');
assert.equal(await docker('inspect', '--format', '{{.HostConfig.NetworkMode}}', container), 'none');
assert.equal(await docker('inspect', '--format', '{{.HostConfig.AutoRemove}}', container), 'false');

const trip = randomUUID();
const bus = `crash-test-${trip}`;
const driver = `crash-driver-${trip}`;
const device = 'crash-fixture-device';
await sql(`INSERT INTO public.buses(id,bus_number,capacity) VALUES ('${bus}','${bus}',40);
    INSERT INTO public.device_sessions(user_id,feature,device_id,expires_at)
    VALUES ('${driver}','driver_location_share','${device}',clock_timestamp() + interval '1 hour');`);

const start = await sql(`SELECT public.acquire_registered_trip_lock('${trip}','${bus}','${driver}',
  'fixture-route','morning',1800,'${device}');`);
assert.equal(JSON.parse(start).success, true);
const state = () => sql(`SELECT ownership_generation, COALESCE(location->>'lat','missing')
    FROM public.current_trip_live_locations WHERE trip_id='${trip}';`);
const [generation, empty] = (await state()).split('|');
assert.match(generation, /^\d+$/);
assert.equal(empty, 'missing');

const fix = lat => sql(`SELECT public.accept_trip_live_location('${trip}','${bus}','${driver}','${device}',
    ${generation},clock_timestamp(),jsonb_build_object('tripId','${trip}','lat',${lat},'lng',91.73));`);
assert.equal(await fix(26.15), 'ok');
assert.equal(await state(), `${generation}|26.15`);

await docker('kill', '--signal', 'KILL', container);
await docker('start', container);
let recovered = false;
for (let attempt = 0; attempt < 40; attempt++) {
  try {
    recovered = await sql('SELECT NOT pg_is_in_recovery();') === 't';
  } catch {
    await delay(250);
  }
  if (recovered) break;
}
assert.ok(recovered, 'Disposable PostgreSQL did not recover');
assert.equal(await state(), `${generation}|missing`);
assert.equal(await fix(26.16), 'ok');
assert.equal(await state(), `${generation}|26.16`);
console.log('PASS PostgreSQL crash preserves trip authority, clears the unlogged fix, and accepts a fresh fix');
