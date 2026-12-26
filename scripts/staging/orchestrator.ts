/**
 * Staged load orchestrator — the E2E/LOAD harness driver.
 *
 *   npx tsx scripts/staging/orchestrator.ts --stage 1 --duration 60
 *
 * Stages (drivers/students):  0: 1/1   1: 5/25   2: 10/100   3: 25/500
 *                             4: 50/500   5: 50/2000
 *
 * What it does, end to end:
 *   mint real Firebase tokens -> real initiate-trip (HTTP, role=driver)
 *   -> real WS auth+presence -> realistic GPS through the driver HTTP endpoint
 *   -> real student trip-status polls + WS subscriptions
 *   -> waiting-flag raise/ack (real APIs)
 *   -> abrupt WS kill/reconnect cycles (driver + sample students)
 *   -> end-trip -> DB cleanup/assertions
 *   -> correlate every GPS packet (driver sent vs student received, by
 *      `${driverUid}|${timestamp}`), latency percentiles, per-node-pair split
 *   -> WS /metrics + Next /api/metrics deltas, report JSON+MD
 *
 * PASS/FAIL is behavioral, not "requests succeeded":
 *   delivery, wrong-bus isolation, HTTP user-facing errors, DB state, reconnects.
 */
import { DriverAgent, StudentAgent, type Failure } from './agents';
import { loadPersonas, mintIdToken, supabase, sleep, latencyStats, requestFailureReason, writeReport, gitCommit, WS_URLS, WS_HEALTH_BASES, APP_URL } from './lib';
import { pace } from './pace';
import { monitorEventLoopDelay } from 'node:perf_hooks';

const STAGES: Record<number, { drivers: number; students: number }> = {
  0: { drivers: 1, students: 1 },
  1: { drivers: 5, students: 25 },
  2: { drivers: 10, students: 100 },
  3: { drivers: 25, students: 500 },
  4: { drivers: 50, students: 500 },
  5: { drivers: 50, students: 2000 },
};

const num = (flag: string, dflt: number) => {
  const i = process.argv.indexOf(flag);
  if (i < 0) return dflt;
  const value = Number(process.argv[i + 1]);
  if (!Number.isSafeInteger(value) || value < (flag === '--stage' ? 0 : 1)) {
    throw new Error(`${flag} requires a valid whole number`);
  }
  return value;
};
const STAGE = num('--stage', 0);
const DURATION_S = num('--duration', STAGE >= 4 ? 300 : 60);
const WARMUP_S = num('--warmup', 30);
const GPS_INTERVAL_MS = num('--gps-ms', 3000);
const POLL_MS = num('--poll-ms', 15000);

async function collectMetrics(): Promise<Record<string, number>> {
  const sources = WS_HEALTH_BASES.map((base, i) => ({ endpoint: `${base}/metrics`, prefix: `node${i}` }));
  sources.push({ endpoint: `${APP_URL}/api/metrics`, prefix: 'app' });
  const samples = await Promise.all(sources.map(async ({ endpoint, prefix }) => {
    try {
      const metricsToken = prefix === 'app' ? process.env.STAGING_METRICS_SECRET : undefined;
      const response = await fetch(endpoint, {
        signal: AbortSignal.timeout(3000),
        redirect: 'error',
        headers: metricsToken ? { Authorization: `Bearer ${metricsToken}` } : undefined,
      });
      if (!response.ok) return {};
      const sample: Record<string, number> = {};
      for (const line of (await response.text()).split('\n')) {
        const match = line.match(/^(itms_\w+(?:\{.*\})?)\s+(\S+)$/);
        if (match && Number.isFinite(Number(match[2]))) {
          sample[`${prefix}.${match[1]}`] = Number(match[2]);
        }
      }
      return sample;
    } catch { return {}; }
  }));
  return Object.assign({}, ...samples);
}

function metricDelta(before: Record<string, number>, after: Record<string, number>): Record<string, number> {
  const d: Record<string, number> = {};
  for (const k of Object.keys(after)) {
    if (!(k in before)) continue;
    const delta = after[k] - before[k];
    if (delta !== 0 || k.endsWith('itms_ws_connections_active')) d[k] = delta;
  }
  return d;
}

async function dbCheck(name: string, fn: () => Promise<{ ok: boolean; detail?: string }>): Promise<{ name: string; ok: boolean; detail?: string }> {
  try { const r = await fn(); return { name, ok: r.ok, detail: r.detail }; }
  catch (e: any) { return { name, ok: false, detail: e.message }; }
}

async function main() {
  const target = STAGES[STAGE];
  if (!target) throw new Error(`unknown stage ${STAGE}`);
  const personas = loadPersonas();
  if (!personas) throw new Error('No personas found. Run: npx tsx scripts/staging/personas.ts first');
  const buses = personas.buses.slice(0, target.drivers);
  if (buses.length < target.drivers) throw new Error(`Need >= ${target.drivers} staging buses; re-run personas.ts --drivers ${target.drivers}`);
  const driverPersonas = personas.drivers.slice(0, target.drivers);
  const studentPersonas = personas.students.slice(0, target.students);
  const profile = { drivers: driverPersonas.length, students: studentPersonas.length };
  if (profile.drivers !== target.drivers || profile.students !== target.students) {
    throw new Error(`Stage ${STAGE} requires ${target.drivers} drivers and ${target.students} students`);
  }
  if (new Set(driverPersonas.map(p => p.uid)).size !== profile.drivers ||
      new Set(driverPersonas.map(p => p.busId)).size !== buses.length ||
      new Set(studentPersonas.map(p => p.uid)).size !== profile.students ||
      studentPersonas.some(p => !buses.some(bus => bus.id === p.busId))) {
    throw new Error('Distinct identities and correct fixture bus assignments are required');
  }
  const distinctLoopbackSources = process.argv.includes('--loopback-sources');
  if (distinctLoopbackSources && WS_URLS.some(url => new URL(url).hostname !== '127.0.0.1')) {
    throw new Error('Loopback source binding requires loopback relay endpoints');
  }
  const source = (busId?: string) => distinctLoopbackSources
    ? `127.0.0.${buses.findIndex(bus => bus.id === busId) + 2}`
    : undefined;

  console.log(`== STAGE ${STAGE}: ${profile.drivers} drivers / ${profile.students} students / ${buses.length} buses / ${DURATION_S}s ==`);
  console.log(`nodes: ${WS_URLS.join(', ')}${WS_URLS.length < 2 ? '  (single-node — STAGING_WS_URLS not set; multi-node NOT tested this run)' : ''}`);
  const failures: Failure[] = [];
  const t0 = Date.now();

  // ── 1. Mint tokens (real Firebase Identity Toolkit) ────────────────────
  console.log('minting tokens...');
  const driverTokens = new Map<string, string>();
  const studentTokens = new Map<string, string>();
  const B = 10;
  for (let i = 0; i < driverPersonas.length; i += B) {
    await Promise.all(driverPersonas.slice(i, i + B).map(async (p) => driverTokens.set(p.uid, await mintIdToken(p.uid))));
  }
  for (let i = 0; i < studentPersonas.length; i += B) {
    try {
      await Promise.all(studentPersonas.slice(i, i + B).map(async (p) => studentTokens.set(p.uid, await mintIdToken(p.uid))));
    } catch (e: any) {
      failures.push({ stage: 'mint', persona: 'students-batch', error: String(e?.message || e), at: new Date().toISOString() });
      throw e;
    }
  }
  console.log(`tokens minted: ${driverTokens.size} drivers, ${studentTokens.size} students in ${Date.now() - t0}ms`);

  // ── 2. Agents ──────────────────────────────────────────────────────────
  const drivers = driverPersonas.map((p, i) =>
    new DriverAgent({ label: p.label, uid: p.uid, idToken: driverTokens.get(p.uid)!, busId: p.busId!, routeId: p.routeId!, gpsSeed: `gps-${p.busId}`, localAddress: source(p.busId) }));
  const students = studentPersonas.map((p, i) =>
    new StudentAgent({ label: p.label, uid: p.uid, idToken: studentTokens.get(p.uid)!, busId: p.busId!, routeId: p.routeId!, localAddress: source(p.busId) }));

  const initialMetrics = await collectMetrics();

  // ── 3. Drivers: real trip start ────────────────────────────────────────
  console.log('starting trips (HTTP initiate-trip)...');
  const startResults = await Promise.allSettled(drivers.map((d) => d.startTrip()));
  startResults.forEach((r, i) => {
    if (r.status === 'rejected') failures.push({ stage: 'initiate-trip', persona: drivers[i].label, error: String(r.reason), at: new Date().toISOString() });
  });
  console.log(`trips started: ${startResults.filter((r) => r.status === 'fulfilled').length}/${drivers.length}`);

  // ── 4. Drivers: WS connect; Students: initial poll + WS subscribe ──────
  const driverWsResults = await Promise.allSettled(drivers.map((d, i) => d.connectWs(WS_URLS[i % WS_URLS.length])));
  driverWsResults.forEach((r, i) => {
    if (r.status === 'rejected') failures.push({ stage: 'driver-ws-connect', persona: drivers[i].label, error: String(r.reason), at: new Date().toISOString() });
  });
  console.log(`driver WS connected: ${driverWsResults.filter((r) => r.status === 'fulfilled').length}/${drivers.length}`);

  console.log('students joining (trip-status + WS subscribe)...');
  for (let i = 0; i < students.length; i += 25) {
    const batch = students.slice(i, i + 25);
    const results = await Promise.allSettled(batch.map(async (s, j) => {
      await s.pollTripStatus();
      await s.connectWs(WS_URLS[(i + j) % WS_URLS.length]);
    }));
    results.forEach((r, j) => {
      if (r.status === 'rejected') failures.push({ stage: 'student-join', persona: batch[j].label, error: String(r.reason), at: new Date().toISOString() });
    });
    if (i % 250 === 0 && i > 0) console.log(`  students joined: ${i}/${students.length}`);
  }
  console.log(`student connections established: ${students.length - failures.filter((f) => f.stage === 'student-join').length}/${students.length}`);

  // ── 5. DB check: trips active ──────────────────────────────────────────
  const dbChecks: { name: string; ok: boolean; detail?: string }[] = [];
  dbChecks.push(await dbCheck('active_trips contains all staging trips', async () => {
    const { data } = await supabase().from('active_trips').select('trip_id, bus_id, driver_id').in('bus_id', buses.map((b) => b.id)).eq('status', 'active').throwOnError();
    const n = data?.length ?? 0;
    return { ok: n === drivers.length, detail: `expected ${drivers.length}, found ${n}` };
  }));

  // ── 6. Run the load ────────────────────────────────────────────────────
  console.log(`running for ${DURATION_S}s (GPS every ${GPS_INTERVAL_MS}ms/driver, polls every ${POLL_MS}ms/student)...`);
  const activeDrivers = drivers.filter(driver => driver.tripId);
  const studentsByBus = new Map(buses.map(bus => [bus.id, students.filter(student => student.busId === bus.id)]));
  const tick = async (driver: DriverAgent) => {
    const now = Date.now();
    const eligible = (studentsByBus.get(driver.busId) ?? []).filter(student =>
      student.isConnectedAndSubscribedAt(now, `bus_location_${driver.busId}`));
    await driver.tick(now, eligible.length);
  };
  const poll = async (student: StudentAgent) => {
    try { await student.pollTripStatus(); }
    catch (error) { failures.push({ stage: 'student-poll', persona: student.label, error: requestFailureReason(error), at: new Date().toISOString() }); }
  };
  await pace(activeDrivers, WARMUP_S * 1000, GPS_INTERVAL_MS, tick);
  const studentSubscriptions = students.filter(student =>
    student.isConnectedAndSubscribedAt(Date.now(), `bus_location_${student.busId}`)).length;
  console.log(`student location subscriptions acknowledged: ${studentSubscriptions}/${students.length}`);
  for (const driver of drivers) driver.sent.length = 0;
  for (const student of students) {
    student.received.length = 0;
    student.httpSamples.length = 0;
  }
  const before = await collectMetrics();
  const pickupActivity = async () => {
    await sleep(Math.min(15_000, DURATION_S * 500));
    const riders = buses.flatMap(bus => (studentsByBus.get(bus.id) ?? []).slice(0, 1));
    await pace(riders, 4500, 4500, async rider => {
      const fix = activeDrivers.find(driver => driver.busId === rider.busId)?.sent.at(-1);
      if (!fix || fix.httpStatus !== 200) return;
      try { await rider.raiseWaitingFlag(fix.lat, fix.lng); }
      catch { failures.push({ stage: 'raise-flag', persona: rider.label, error: 'Request did not complete', at: new Date().toISOString() }); }
    });
  };
  const loopDelay = monitorEventLoopDelay({ resolution: 20 });
  loopDelay.enable();
  const [cadence] = await Promise.all([
    pace(activeDrivers, DURATION_S * 1000, GPS_INTERVAL_MS, tick),
    pace(students, DURATION_S * 1000, POLL_MS, poll),
    pickupActivity(),
  ]);
  loopDelay.disable();
  await sleep(1500);
  const after = await collectMetrics();
  const steadyReceives = new Map(students.map(student => [student.uid, student.received.slice()]));
  const httpSamples = students.flatMap(student => student.httpSamples);
  const recoveryStartedAt = Date.now();
  const recovery = await Promise.allSettled([
    ...(activeDrivers.length ? [activeDrivers[0].reconnectCycle(WS_URLS[0])] : []),
    ...students.slice(0, Math.min(10, students.length)).map(student => student.reconnectCycle(WS_URLS[0])),
  ]);
  const recoveryElapsedMs = Date.now() - recoveryStartedAt;
  recovery.forEach(result => {
    if (result.status === 'rejected') {
      failures.push({ stage: 'reconnect', persona: 'recovery-sample', error: String(result.reason), at: new Date().toISOString() });
    }
  });

  // ── 7. End trips + final DB checks ─────────────────────────────────────
  console.log('ending trips...');
  const endResults = await Promise.allSettled(drivers.filter((d) => d.tripId).map((d) => d.endTrip()));
  endResults.forEach((r, i) => {
    if (r.status === 'rejected') failures.push({ stage: 'end-trip', persona: `driver#${i}`, error: String(r.reason), at: new Date().toISOString() });
    else if (r.value.status !== 200) failures.push({ stage: 'end-trip', persona: `driver#${i}`, error: `HTTP ${r.value.status}`, at: new Date().toISOString() });
  });
  await sleep(1500); // let trip_ended broadcasts land

  dbChecks.push(await dbCheck('active_trips empty for staging buses after end-trip', async () => {
    const { data } = await supabase().from('active_trips').select('trip_id').in('bus_id', buses.map((b) => b.id)).eq('status', 'active').throwOnError();
    return { ok: (data?.length ?? 0) === 0, detail: `remaining=${data?.length ?? 0}` };
  }));

  dbChecks.push(await dbCheck('no active waiting flags left on staging buses', async () => {
    const { data } = await supabase().from('waiting_flags').select('id').in('bus_id', buses.map((b) => b.id)).in('status', ['raised']).throwOnError();
    return { ok: data?.length === 0, detail: `still-raised=${data?.length ?? 0} (acked=${drivers.reduce((a, d) => a + d.flagsAcked.length, 0)})` };
  }));

  students.forEach((s) => s.close());

  // ── 8. Correlate GPS ───────────────────────────────────────────────────
  console.log('correlating packets...');
  const sentByKey = new Map<string, { tsMs: number; busId: string; driverNodeIdx: number; accepted: boolean }>();
  drivers.forEach((d, di) => d.sent.forEach((s) => sentByKey.set(s.key, {
    tsMs: s.tsMs, busId: s.busId, driverNodeIdx: di % WS_URLS.length, accepted: s.httpStatus === 200,
  })));

  let received = 0, wrongBus = 0, dupExtra = 0;
  const latencies: number[] = [];
  const latenciesCrossNode: number[] = [];
  const latenciesSameNode: number[] = [];
  const seenKeys = new Set<string>(); // student|key
  const distinctStudentsWithData = new Set<string>();

  for (let si = 0; si < students.length; si++) {
    const s = students[si];
    const studentNodeIdx = si % WS_URLS.length;
    for (const r of steadyReceives.get(s.uid) ?? []) {
      if (r.initialSnapshot) continue;
      const sent = sentByKey.get(r.key);
      if (!sent) continue; // pre-join packets the driver sent before this run's window
      if (sent.busId !== s.busId || r.busId !== s.busId) { wrongBus++; continue; }
      if (!sent.accepted) continue;
      if (!s.isConnectedAndSubscribedAt(sent.tsMs, `bus_location_${s.busId}`)) continue;
      const dupKey = `${si}|${r.key}`;
      if (seenKeys.has(dupKey)) { dupExtra++; continue; }
      seenKeys.add(dupKey);
      const lat = r.recvAtMs - sent.tsMs;
      latencies.push(lat);
      (sent.driverNodeIdx === studentNodeIdx ? latenciesSameNode : latenciesCrossNode).push(lat);
      received++; distinctStudentsWithData.add(s.uid);
    }
  }

  const expectedDistinct = drivers.flatMap(driver => driver.sent)
    .reduce((sum, fix) => sum + (fix.httpStatus === 200 ? fix.expectedFanOut : 0), 0);
  const deliveryPct = expectedDistinct > 0 ? (received / expectedDistinct) * 100 : 0;

  const http2xx = httpSamples.filter((h) => h.status === 200).length;
  const driverHttp = drivers.flatMap((d) => d.sent).filter((s) => s.httpStatus !== null);
  const driverHttp2xx = driverHttp.filter((s) => s.httpStatus === 200).length;

  const allFailures = [...failures, ...drivers.flatMap((d) => d.failures), ...students.flatMap((s) => s.failures)];

  const multiNodeVerified = WS_URLS.length >= 2 && latenciesCrossNode.length > 0;
  const fullDurationProfile = STAGE < 4 || DURATION_S >= 300 && WARMUP_S >= 30 && GPS_INTERVAL_MS === 3000;
  const pass =
    fullDurationProfile &&
    expectedDistinct > 0 &&
    received === expectedDistinct &&
    wrongBus === 0 &&
    dupExtra === 0 &&
    cadence.missed === 0 &&
    studentSubscriptions === students.length &&
    driverHttp2xx / Math.max(1, driverHttp.length) >= 0.95 &&
    http2xx / Math.max(1, httpSamples.length) >= 0.95 &&
    dbChecks.every((c) => c.ok) &&
    allFailures.length === 0;

  const report = {
    timestamp: new Date().toISOString(),
    gitCommit: gitCommit(),
    environment: { target: APP_URL, wsNodes: WS_URLS, nodeEnv: process.env.NODE_ENV || 'unset' },
    stage: STAGE,
    durationSec: (Date.now() - t0) / 1000,
    profile: { drivers: drivers.length, students: students.length, buses: buses.length, gpsIntervalMs: GPS_INTERVAL_MS, pollMs: POLL_MS },
    cadence: { ...cadence, warmupSeconds: WARMUP_S, acknowledgedStudents: studentSubscriptions, requestsPerSecond: cadence.submitted / cadence.scheduledSeconds, distinctLoopbackSources, fullDurationProfile },
    gps: {
      sent: drivers.reduce((a, d) => a + d.sent.length, 0),
      expectedDeliveries: expectedDistinct,
      received, deliveryPct: Math.round(deliveryPct * 100) / 100,
      missing: Math.max(0, expectedDistinct - received),
      duplicates: dupExtra, wrongBus,
      studentsWithData: distinctStudentsWithData.size,
      latency: latencyStats(latencies),
      latencySameNode: latencyStats(latenciesSameNode),
      latencyCrossNode: latencyStats(latenciesCrossNode),
    },
    http: {
      driverGps: {
        total: driverHttp.length, ok2xx: driverHttp2xx,
        latency: latencyStats(driverHttp.flatMap(s => s.httpLatencyMs === null ? [] : [s.httpLatencyMs])),
        requests: driverHttp.map(({ key, traceId, requestId, tripId, busId, tsMs, httpStatus, httpLatencyMs }) => ({
          key, traceId, requestId, tripId, busId, submittedAtMs: tsMs, httpStatus, httpLatencyMs,
        })),
      },
      studentPolls: {
        total: httpSamples.length, ok2xx: http2xx,
        transportFailures: httpSamples.filter(sample => sample.status === 0).length,
        latency: latencyStats(httpSamples.filter(sample => sample.status === 200).map(sample => sample.latencyMs)),
      },
    },
    flags: { raised: students.reduce((a, s) => a + s.flagsRaised, 0), ackedByDrivers: drivers.reduce((a, d) => a + d.flagsAcked.length, 0) },
    wsProtocolErrors: {
      drivers: drivers.map((d) => ({ persona: d.label, errors: d.serverErrors })).filter((x) => x.errors.length),
      students: students.map((s) => ({ persona: s.label, errors: s.serverErrors })).filter((x) => x.errors.length),
    },
    reconnects: {
      drivers: drivers.reduce((a, d) => a + d.wsStats.reconnects, 0),
      students: students.reduce((a, s) => a + s.wsReconnects, 0),
      elapsedMs: recoveryElapsedMs,
    },
    multiNode: { configured: WS_URLS.length >= 2, crossNodeSamples: latenciesCrossNode.length, verified: multiNodeVerified },
    dbChecks,
    wsServerMetrics: metricDelta(before, after),
    telemetry: {
      before, after,
      setupMetricDelta: metricDelta(initialMetrics, before),
      generatorEventLoopP99Ms: loopDelay.count ? loopDelay.percentile(99) / 1e6 : null,
    },
    failures: allFailures.slice(0, 100),
    failureCount: allFailures.length,
    pass,
  };

  const { jsonPath, mdPath } = writeReport(`stage-${STAGE}`, report);
  console.log(`\n== RESULTS: stage ${STAGE} ==`);
  console.log(`delivery: ${report.gps.deliveryPct}% (${received}/${expectedDistinct})  wrong-bus: ${wrongBus}  dup-extra: ${dupExtra}`);
  console.log(`latency p50=${report.gps.latency.p50}ms p95=${report.gps.latency.p95}ms p99=${report.gps.latency.p99}ms max=${report.gps.latency.max}ms`);
  console.log(`driver HTTP GPS: ${driverHttp2xx}/${driverHttp.length} ok (p95=${report.http.driverGps.latency.p95}ms)  student polls: ${http2xx}/${httpSamples.length} ok`);
  console.log(`flags raised/acked: ${report.flags.raised}/${report.flags.ackedByDrivers}  reconnects: ${report.reconnects.drivers}d/${report.reconnects.students}s`);
  dbChecks.forEach((c) => console.log(`  [${c.ok ? 'PASS' : 'FAIL'}] ${c.name} — ${c.detail}`));
  console.log(`failures: ${allFailures.length}  multi-node: ${multiNodeVerified ? 'VERIFIED' : 'NOT VERIFIED (single-node or zero cross-node traffic)'}`);
  console.log(`WS metrics delta:`, JSON.stringify(report.wsServerMetrics, null, 0).slice(0, 400));
  console.log(`\nPASS=${pass}\nreports:\n  ${jsonPath}\n  ${mdPath}`);
  process.exit(pass ? 0 : 1);
}

main().catch((e) => { console.error('ORCHESTRATOR FATAL:', e); process.exit(2); });
