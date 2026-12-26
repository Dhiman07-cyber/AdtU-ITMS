import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const [, , container, database] = process.argv;
assert.match(container ?? '', /^itms-trip-test-[a-z0-9-]+$/);
assert.match(database ?? '', /^itms_trip_test(?:_[a-z0-9]+)?$/);
const run = promisify(execFile);
const bus = `maintenance-${randomUUID()}`;
const sql = async query => (await run('docker', ['exec', container, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
  '-U', 'postgres', '-d', database, '-c', query], { timeout: 15_000, windowsHide: true })).stdout.trim();

try {
  assert.equal(await sql('SELECT count(*) FROM public.pickup_runtime_cleanup;'), '0', 'Use an empty disposable queue');
  await sql(`INSERT INTO public.pickup_runtime_cleanup(flag_id,bus_id,queued_at)
    SELECT gen_random_uuid(),'${bus}',now()-make_interval(secs=>n)
    FROM generate_series(1,72) n;`);
  const selections = await Promise.all([1, 2].map(() =>
    sql('SELECT flag_id FROM public.claim_pickup_runtime_cleanup();')));
  const claims = selections.map(selection => selection.split(/\r?\n/).filter(Boolean));
  assert.deepEqual(claims.map(batch => batch.length).sort((a, b) => a - b), [24, 48]);
  assert.equal(new Set(claims.flat()).size, 72, 'Concurrent PostgreSQL sessions must receive disjoint jobs');
  const oldest = await sql(`SELECT flag_id FROM public.pickup_runtime_cleanup WHERE bus_id='${bus}' ORDER BY queued_at LIMIT 1;`);
  assert.ok(claims.find(batch => batch.length === 48).includes(oldest));
  console.log('PASS independently connected workers claimed 72 unique cleanup jobs in bounded batches');
} finally {
  await sql(`DELETE FROM public.pickup_runtime_cleanup WHERE bus_id='${bus}';`);
}
