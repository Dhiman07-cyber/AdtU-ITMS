// Run with node against a disposable container initialized with COMPLETE_SCHEMA.sql.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

const container = process.argv[2];
assert.match(container ?? '', /^itms-trip-(?:continuation|test)[a-z0-9-]*$/);
const database = process.argv[3] ?? 'itms_trip_test';
assert.match(database, /^itms_trip_test(?:_[a-z0-9]+)?$/);

function sql(query, applicationName = 'trip-concurrency-assert') {
  return new Promise((resolve, reject) => {
    const psql = spawn('docker', [
      'exec', '-i', '-e', `PGAPPNAME=${applicationName}`, container,
      'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', database,
    ], { windowsHide: true });
    let output = '';
    let error = '';
    psql.stdout.on('data', chunk => { output += chunk; });
    psql.stderr.on('data', chunk => { error += chunk; });
    psql.once('error', reject);
    psql.stdin.on('error', reject);
    psql.once('close', code => {
      if (code === 0) resolve(output.trim());
      else reject(new Error(error || `psql exited with ${code}`));
    });
    psql.stdin.end(`SET lock_timeout='25s'; SET statement_timeout='35s';\n${query}\n`);
  });
}

function holdTransaction(query, applicationName) {
  const psql = spawn('docker', [
    'exec', '-i', '-e', `PGAPPNAME=${applicationName}`, container,
    'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', database,
  ], { windowsHide: true });
  let output = '';
  let error = '';
  const complete = new Promise((resolve, reject) => {
    psql.stderr.on('data', chunk => { error += chunk; });
    psql.once('error', reject);
    psql.once('close', code => {
      if (code === 0) resolve(output.trim());
      else reject(new Error(error || `psql exited with ${code}`));
    });
  });
  const ready = new Promise(resolve => {
    psql.stdout.on('data', chunk => {
      output += chunk;
      if (output.includes('TRIP_FIXTURE_READY')) resolve();
    });
  });
  psql.stdin.write(`BEGIN; SET LOCAL statement_timeout='30s';\n${query}\\echo TRIP_FIXTURE_READY\n`);
  return {
    ready: Promise.race([ready, complete.then(() => { throw new Error('Transaction closed before its barrier'); })]),
    commit() { psql.stdin.end('COMMIT;\n'); return complete; },
  };
}

async function waitForBlockedQuery(applicationName) {
  for (let attempt = 0; attempt < 25; attempt++) {
    const waiting = await sql(
      `SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='${applicationName}' AND wait_event_type='Lock');`,
    );
    if (waiting.split('\n').at(-1) === 't') return;
  }
  assert.fail(`Contending connection did not wait for a database lock: ${applicationName}`);
}

const bus = 'continuation-test-bus';
const oldBus = 'continuation-test-old-bus';
const first = '00000000-0000-4000-8000-000000000051';
const second = '00000000-0000-4000-8000-000000000052';
const third = '00000000-0000-4000-8000-000000000053';
const oldTrip = '00000000-0000-4000-8000-000000000054';
const movingTrip = '00000000-0000-4000-8000-000000000055';
const beginTrip = (trip, driver, busId = bus) =>
  `public.acquire_trip_lock('${trip}', '${busId}', '${driver}', 'test-route', 'morning', 1800, 'test-device')`;

await sql(`INSERT INTO buses (id,bus_number,capacity) VALUES
  ('${bus}','Continuation test bus',24), ('${oldBus}','Continuation test old bus',24);`);
const acquire = JSON.parse((await sql(`SELECT ${beginTrip(first, 'driver-one')};`)).split('\n').at(-1));
assert.equal(acquire.success, true);
await sql(`INSERT INTO waiting_flags (student_uid,student_name,bus_id,route_id,trip_id) VALUES
  ('continuation-test-student','Fixture','${bus}','test-route','${first}');`);

const handover = await sql(`SELECT ${beginTrip(second, 'driver-two')};`);
const result = JSON.parse(handover.split('\n').at(-1));
assert.equal(result.handover, true);
assert.equal(result.previousTrips[0].tripId, first);
assert.equal(result.previousTrips[0].removedFlags[0].student_uid, 'continuation-test-student');

// Hold the bus while a second database connection tries to end the outgoing trip.
// The second connection must wait at the bus, leaving the active trip row free.
const start = holdTransaction(`
  SELECT id FROM buses WHERE id='${bus}' FOR UPDATE;
  SELECT ${beginTrip(third, 'driver-three')};
`, 'trip-concurrency-start');
await start.ready;
const endWaiting = sql(
  `SELECT public.end_trip_atomically('${second}', '${bus}', 'driver-two');`,
  'trip-concurrency-end',
);
await waitForBlockedQuery('trip-concurrency-end');
const [started, ended] = await Promise.all([start.commit(), endWaiting]);
assert.ok(started.includes('"handover": true'));
assert.ok(ended.includes('"alreadyEnded": true'));
assert.equal((await sql(`SELECT trip_id FROM active_trips WHERE bus_id='${bus}';`)).split('\n').at(-1), third);

await sql(`UPDATE active_trips SET last_heartbeat=clock_timestamp()-interval '12 minutes' WHERE trip_id='${third}';
  INSERT INTO waiting_flags (student_uid,student_name,bus_id,route_id,trip_id) VALUES
    ('continuation-test-student','Fixture','${bus}','test-route','${third}');`);
const reaps = await Promise.all([
  sql(`SELECT cleaned_trip_id, jsonb_array_length(removed_flags) FROM public.reap_stale_trips(600);`, 'trip-concurrency-reap-1'),
  sql(`SELECT cleaned_trip_id, jsonb_array_length(removed_flags) FROM public.reap_stale_trips(600);`, 'trip-concurrency-reap-2'),
]);
assert.equal(reaps.filter(value => value.includes(`${third}|1`)).length, 1);
assert.equal((await sql(`SELECT count(*) FROM driver_trip_history WHERE trip_id='${third}';`)).split('\n').at(-1), '1');

await sql(`SELECT ${beginTrip(oldTrip, 'moving-driver', oldBus)};
  UPDATE active_trips SET expires_at=clock_timestamp()-interval '1 minute' WHERE trip_id='${oldTrip}';`);
const moved = JSON.parse((await sql(`SELECT ${beginTrip(movingTrip, 'moving-driver')};`)).split('\n').at(-1));
assert.equal(moved.previousTrips[0].busId, oldBus);
assert.equal((await sql(`SELECT active_trip_id IS NULL FROM buses WHERE id='${oldBus}';`)).split('\n').at(-1), 't');

console.log('PASS overlapping handover/end, concurrent reapers, committed flag metadata and cross-bus stale cleanup');

const pickupId = '00000000-0000-4000-8000-000000000061';
const reviewId = '00000000-0000-4000-8000-000000000062';
const expiryId = '00000000-0000-4000-8000-000000000063';
const command = (flag, actor, action) => "SELECT public.transition_pickup('" + flag + "','" + actor + "','" + action + "');";

await sql(`INSERT INTO users (uid,email,name,role) VALUES
  ('dispatch-fixture','dispatch@example.invalid','Dispatch fixture','admin');
  INSERT INTO pickup_driver_blocks (driver_uid,student_uid,reason,updated_by)
  VALUES ('moving-driver','review-fixture','Fixture hold','dispatch-fixture');
  INSERT INTO waiting_flags (id,student_uid,student_name,bus_id,route_id,trip_id) VALUES
  ('${pickupId}','pickup-fixture','Pickup fixture','${bus}','test-route','${movingTrip}'),
  ('${reviewId}','review-fixture','Review fixture','${bus}','test-route','${movingTrip}'),
  ('${expiryId}','expiry-fixture','Expiry fixture','${bus}','test-route','${movingTrip}');`);

const actions = await Promise.all([
  sql(command(pickupId, 'moving-driver', 'board'), 'trip-concurrency-board'),
  sql(command(pickupId, 'moving-driver', 'dismiss'), 'trip-concurrency-dismiss'),
]);
assert.equal(actions.filter(result => result.includes('"changed": true')).length, 1);
assert.equal(actions.filter(result => result.includes('"error": "CONFLICT"')).length, 1);

const holdAttempt = await sql(command(reviewId, 'moving-driver', 'auto_acknowledge'));
assert.ok(holdAttempt.includes('"error": "FORBIDDEN"'));
const review = await Promise.all([
  sql(command(reviewId, 'dispatch-fixture', 'approve_review'), 'trip-concurrency-approve'),
  sql(command(reviewId, 'dispatch-fixture', 'dismiss_review'), 'trip-concurrency-review-dismiss'),
]);
assert.equal(review.filter(result => result.includes('"changed": true')).length, 1);
assert.equal((await sql(`SELECT count(*) FROM audit_events WHERE category='pickup' AND target_id='${reviewId}';`)).split('\n').at(-1), '1');

await sql(`UPDATE waiting_flags SET expires_at=clock_timestamp() - interval '1 second' WHERE id='${expiryId}';`);
assert.ok((await sql(command(expiryId, 'moving-driver', 'board'))).includes('"error": "EXPIRED"'));
assert.ok((await sql(command(expiryId, 'moving-driver', 'pass_by'))).includes('"error": "EXPIRED"'));
assert.equal((await sql("SELECT has_function_privilege('anon', 'public.transition_pickup(uuid,text,text,text)', 'EXECUTE');")).split('\n').at(-1), 'f');
const unblock = "SELECT public.resolve_dispatch_pickup_block('moving-driver','review-fixture','dispatch-fixture','Fixture resolution');";
const unblockOutcomes = await Promise.all([
  sql(unblock, 'trip-concurrency-unblock-1'),
  sql(unblock, 'trip-concurrency-unblock-2'),
]);
assert.equal(unblockOutcomes.filter(result => result.includes('"changed": true')).length, 1);
assert.equal(unblockOutcomes.filter(result => result.includes('"changed": false')).length, 1);
assert.equal((await sql("SELECT count(*) FROM pickup_block_audit WHERE student_uid='review-fixture' AND action='unblock';")).split('\n').at(-1), '1');
console.log('PASS boarding versus dismissal, competing dispatch actions, audit, expiry and review guards');

assert.ok((await sql(`SELECT public.update_bus_configuration('${bus}', '{"capacity":30}');`)).includes('"status": 409'));
await sql(`INSERT INTO routes (id,route_name) VALUES ('edited-route','Edited fixture route');
  INSERT INTO student_profiles (uid,bus_id,route_id) VALUES ('edit-student','${oldBus}','test-route');`);
const edit = holdTransaction(`
  SELECT public.update_bus_configuration('${oldBus}', '{"routeId":"edited-route"}');
`, 'trip-concurrency-edit');
await edit.ready;
const startAfterEdit = sql(
  `SELECT ${beginTrip('00000000-0000-4000-8000-000000000064', 'edit-driver', oldBus)};`,
  'trip-concurrency-start-after-edit',
);
await waitForBlockedQuery('trip-concurrency-start-after-edit');
const [editOutcome, startOutcome] = await Promise.all([edit.commit(), startAfterEdit]);
assert.ok(editOutcome.includes('"routeChanged": true'));
assert.ok(startOutcome.includes('"routeId": "edited-route"'));
assert.equal((await sql("SELECT route_id FROM student_profiles WHERE uid='edit-student';")).split('\n').at(-1), 'edited-route');
console.log('PASS guarded bus route edits and a simultaneous trip start using the committed route');

const cancelId = '00000000-0000-4000-8000-000000000065';
const endingId = '00000000-0000-4000-8000-000000000066';
await sql(`INSERT INTO waiting_flags (id,student_uid,student_name,bus_id,route_id,trip_id) VALUES
  ('${cancelId}','cancel-fixture','Cancellation fixture','${bus}','test-route','${movingTrip}'),
  ('${endingId}','end-fixture','End fixture','${bus}','test-route','${movingTrip}');`);

const cancellation = holdTransaction(`
  UPDATE waiting_flags SET status='cancelled' WHERE id='${cancelId}' AND student_uid='cancel-fixture';
`, 'trip-concurrency-cancel');
await cancellation.ready;
const acknowledgement = sql(command(cancelId, 'moving-driver', 'acknowledge'), 'trip-concurrency-ack');
await waitForBlockedQuery('trip-concurrency-ack');
const [, acknowledgementOutcome] = await Promise.all([cancellation.commit(), acknowledgement]);
assert.ok(acknowledgementOutcome.includes('"error": "CONFLICT"'));

const ending = holdTransaction(`
  SELECT public.end_trip_atomically('${movingTrip}', '${bus}', 'moving-driver');
`, 'trip-concurrency-end-before-board');
await ending.ready;
const boarding = sql(command(endingId, 'moving-driver', 'board'), 'trip-concurrency-board-after-end');
await waitForBlockedQuery('trip-concurrency-board-after-end');
const [endOutcome, boardOutcome] = await Promise.all([ending.commit(), boarding]);
assert.ok(endOutcome.includes('"success": true'));
assert.match(boardOutcome, /"error": "(FORBIDDEN|NOT_FOUND)"/);
assert.equal((await sql(`SELECT count(*) FROM waiting_flags WHERE id='${endingId}';`)).split('\n').at(-1), '0');
console.log('PASS concurrent cancellation and acknowledgement, and trip end versus boarding');

const guardedTrip = '00000000-0000-4000-8000-000000000064';
const blockedId = '00000000-0000-4000-8000-000000000067';
await assert.rejects(sql(`UPDATE buses SET driver_uid='another-driver' WHERE id='${oldBus}';`), /Bus assignment cannot change/);
await sql(`INSERT INTO users (uid,email,name,role) VALUES ('edit-driver','driver@example.invalid','Driver fixture','driver');
  INSERT INTO waiting_flags (id,student_uid,student_name,bus_id,route_id,trip_id)
  VALUES ('${blockedId}','edit-student','Student under review','${oldBus}','edited-route','${guardedTrip}');`);
const block = "SELECT public.mutate_driver_pickup_block('edit-driver','edit-student','block','Fixture reason');";
const blocks = await Promise.all([sql(block, 'pickup-block-first'), sql(block, 'pickup-block-second')]);
assert.equal(blocks.filter(result => result.includes('"changed": true')).length, 1);
assert.equal(blocks.filter(result => result.includes('"changed": false')).length, 1);
assert.equal((await sql("SELECT count(*) FROM pickup_block_audit WHERE student_uid='edit-student' AND action='block';")).split('\n').at(-1), '1');
assert.equal((await sql(`SELECT dispatch_review FROM waiting_flags WHERE id='${blockedId}';`)).split('\n').at(-1), 't');
assert.ok((await sql(command(blockedId, 'dispatch-fixture', 'dismiss_review'))).includes('"changed": true'));
assert.equal((await sql(`SELECT bus_id FROM pickup_runtime_cleanup WHERE flag_id='${blockedId}';`)).split('\n').at(-1), oldBus);
console.log('PASS direct bus assignment guard, concurrent driver block retries, committed audit and terminal cleanup work');

const readRecovery = async () => {
  const value = await sql(`SELECT to_jsonb(s) FROM public.bus_recovery_snapshots s WHERE bus_id='${oldBus}';`);
  return JSON.parse(value.split('\n').at(-1));
};
const activeRecovery = await readRecovery();
assert.equal(activeRecovery.trip_id, guardedTrip);
assert.ok(activeRecovery.authority_generation > 0);
assert.equal(activeRecovery.pickups.find(flag => flag.id === blockedId)?.status, 'removed');
assert.equal(activeRecovery.location, null);
await sql(`INSERT INTO public.driver_profiles(uid,bus_id,route_id) VALUES ('edit-driver','${oldBus}','edited-route');`);
await assert.rejects(sql(`UPDATE public.driver_profiles SET route_id='future-route' WHERE uid='edit-driver';`),
  /Driver assignment cannot change/);

const claim = phase => `SELECT public.acquire_fcm_lock('${guardedTrip}', '${oldBus}', '${phase}');`;
const startClaims = await Promise.all([sql(claim('start')), sql(claim('start'))]);
assert.equal(startClaims.filter(result => result.includes('"acquired": true')).length, 1);
assert.equal(startClaims.filter(result => result.includes('"acquired": false')).length, 1);
assert.ok((await sql(claim('end'))).includes('"error": "FCM_LOCK_NOT_FOUND"'));
const endGuarded = holdTransaction(`SELECT id FROM public.buses WHERE id='${oldBus}' FOR UPDATE;`,
  'trip-concurrency-bus-before-end');
await endGuarded.ready;
await assert.rejects(sql(`UPDATE public.driver_profiles SET route_id='future-route' WHERE uid='edit-driver';`,
  'trip-concurrency-driver-reassign'), /Driver assignment cannot change/);
await endGuarded.commit();
const endedGuarded = await sql(`SELECT public.end_trip_atomically('${guardedTrip}', '${oldBus}', 'edit-driver');`);
const reassigned = await sql(`UPDATE public.driver_profiles SET route_id='future-route' WHERE uid='edit-driver'
    RETURNING route_id;`);
assert.ok(endedGuarded.includes('"success": true'));
assert.ok(reassigned.includes('future-route'));
const endedRecovery = await readRecovery();
assert.equal(endedRecovery.trip_id, null);
assert.equal(endedRecovery.authority_trip_id, guardedTrip);
assert.equal(endedRecovery.authority_generation, activeRecovery.authority_generation);
assert.deepEqual(endedRecovery.pickups, []);
console.log('PASS durable terminal snapshot and profile reassignment ordered after trip end');
const endClaims = await Promise.all([sql(claim('end')), sql(claim('end'))]);
assert.equal(endClaims.filter(result => result.includes('"acquired": true')).length, 1);
assert.equal(endClaims.filter(result => result.includes('"acquired": false')).length, 1);
const grants = await sql(`SELECT has_function_privilege('authenticated','public.acquire_fcm_lock(text,text,text)','EXECUTE'),
    has_function_privilege('service_role','public.acquire_fcm_lock(text,text,text)','EXECUTE');`);
assert.equal(grants.split('\n').at(-1), 'f|t');
console.log('PASS single notification claims across independent start and archived-end sessions');

const assignedDriver = 'phase1-reassigned-driver';
const oldOwner = 'phase1-outgoing-driver';
const outgoingTrip = '00000000-0000-4000-8000-000000000070';
const incomingTrip = '00000000-0000-4000-8000-000000000071';
await sql(`INSERT INTO public.driver_profiles(uid,bus_id,status)
  VALUES ('${assignedDriver}','${oldBus}','active');
  INSERT INTO public.device_sessions(user_id,feature,device_id,expires_at)
  VALUES ('${assignedDriver}','driver_location_share','phase1-registered-device',now()+interval '1 hour');
  SELECT ${beginTrip(outgoingTrip, oldOwner, oldBus)};`);
const reassignment = holdTransaction(`UPDATE public.driver_profiles SET bus_id='${bus}' WHERE uid='${assignedDriver}';`,
  'phase1-profile-while-starting');
await reassignment.ready;
const contendingStart = sql(`SELECT public.acquire_registered_trip_lock(
  '${incomingTrip}','${oldBus}','${assignedDriver}','edited-route','morning',1800,'phase1-registered-device');`,
  'phase1-registered-start');
try {
  await waitForBlockedQuery('phase1-registered-start');
} finally {
  await reassignment.commit();
}
const contendingOutcome = JSON.parse((await contendingStart).split('\n').at(-1));
assert.deepEqual(contendingOutcome, { success: false, error: 'DRIVER_ASSIGNMENT_CONFLICT' });
const authority = await sql(`SELECT trip_id FROM public.active_trips WHERE bus_id='${oldBus}';`);
assert.equal(authority.split('\n').at(-1), outgoingTrip);
const archived = await sql(`SELECT count(*) FROM public.driver_trip_history WHERE trip_id='${outgoingTrip}';`);
assert.equal(archived.split('\n').at(-1), '0');
console.log('PASS profile reassignment wins against a stale registered start and rolls back its handover');
