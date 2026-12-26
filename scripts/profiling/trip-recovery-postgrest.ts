import { performance } from 'node:perf_hooks';

// Use the snapshot-bench fixture rows from trip-recovery-snapshot-baseline.sql
// in a disposable PostgreSQL database visible to a local PostgREST endpoint.
const endpoint = new URL(process.env.ITMS_SNAPSHOT_REST_URL || 'http://127.0.0.1:55434/rest/v1/');
if (endpoint.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(endpoint.hostname)) {
  throw new Error('A loopback PostgREST fixture endpoint is required');
}
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!serviceKey) throw new Error('The disposable fixture service role key is required');

const locationFields = 'bus_id,trip_id,driver_id,route_id,shift,status,start_time,last_heartbeat,expires_at,ownership_generation,location';
const flagFields = 'id,trip_id,student_uid,status,expires_at';
type Measurement = { ms: number; bytes: number };

async function get(table: string, params: Record<string, string>) {
  const url = new URL(table, endpoint);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`${table} HTTP ${response.status}`);
  const body = await response.text();
  return { rows: JSON.parse(body), bytes: Buffer.byteLength(body) };
}

async function measure(busId: string, versioned: boolean): Promise<Measurement> {
  const started = performance.now();
  let bytes: number;
  if (versioned) {
    const snapshot = await get('bus_recovery_snapshots', {
      select: `${locationFields},authority_trip_id,authority_generation,pickups`, bus_id: `eq.${busId}`,
    });
    if (snapshot.rows[0]?.pickups?.length !== 10) throw new Error('Expected ten versioned pickup rows');
    bytes = snapshot.bytes;
  } else {
    const location = await get('current_trip_live_locations', { select: locationFields, bus_id: `eq.${busId}` });
    const tripId = location.rows[0]?.trip_id;
    if (!tripId) throw new Error('The snapshot benchmark bus must have an active trip');
    const pickups = await get('waiting_flags', {
      select: flagFields, trip_id: `eq.${tripId}`, bus_id: `eq.${busId}`,
      status: 'in.(waiting,raised,acknowledged)', expires_at: `gt.${new Date().toISOString()}`,
    });
    if (pickups.rows.length !== 10) throw new Error('Expected ten legacy pickup rows');
    bytes = location.bytes + pickups.bytes;
  }
  return { ms: performance.now() - started, bytes };
}

function summarize(samples: Measurement[]) {
  const latency = samples.map(sample => sample.ms).sort((a, b) => a - b);
  const percentile = (fraction: number) => Number(latency[Math.floor((latency.length - 1) * fraction)].toFixed(2));
  return {
    calls: samples.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95), p99Ms: percentile(0.99),
    meanResponseBytes: Math.round(samples.reduce((sum, sample) => sum + sample.bytes, 0) / samples.length),
  };
}

async function run() {
  const legacy: Measurement[] = [];
  const versioned: Measurement[] = [];
  for (let sample = 0; sample < 110; sample++) {
    const busId = `snapshot-bench-${sample % 50 + 1}`;
    const modes = sample % 2 === 0 ? [false, true] : [true, false];
    for (const current of modes) {
      const result = await measure(busId, current);
      if (sample >= 10) (current ? versioned : legacy).push(result);
    }
  }
  console.log(JSON.stringify({ twoRequests: summarize(legacy), versioned: summarize(versioned) }, null, 2));
}

void run().catch(error => {
  console.error(error instanceof Error ? error.message : 'Snapshot benchmark failed');
  process.exitCode = 1;
});
