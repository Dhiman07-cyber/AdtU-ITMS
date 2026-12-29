/**
 * GPS State Store — Redis-backed, multi-instance-safe
 *
 * Replaces the process-local `inMemoryLastLocations` and `inMemoryLastRawTs`
 * Maps in gps-pipeline.service.ts with a globally consistent Redis store.
 *
 * WHY REDIS:
 *   In production every driver's GPS HTTP POST can land on any Next.js
 *   container. With a process-local Map, the jump guard and raw-clock replay
 *   guard are per-container, which means:
 *     - Container A sees packets 1, 3, 5 → accepts all (no cross-container memory)
 *     - Container B sees packets 2, 4, 6 → accepts all (no cross-container memory)
 *   Result: both jump rejection and replay rejection are silently disabled in
 *   multi-instance deployments. This is a P0 reliability issue.
 *
 * APPROACH:
 *   Store last-location state in a Redis HASH per bus. Use an atomic Lua
 *   script that reads the current state and the incoming packet in a single
 *   Redis round-trip, performs all guard checks server-side, and returns the
 *   decision without a separate read-then-write race window.
 *
 * KEY STRUCTURE:
 *   gps:last:<busId>  →  HASH { lat, lng, ts, rawTs }
 *   TTL: 20 minutes (≈ 2× the trip lock TTL of 600s).
 *   Refreshed on every accepted packet.
 *
 * FALLBACK:
 *   When REDIS_URL is not configured (dev single-instance) or the Redis
 *   connection fails, the implementation falls back to the in-memory Maps
 *   transparently. This preserves correctness on single-instance deployments
 *   and dev environments.
 *
 * IMPORTANT — NOT imported by server/redis-client.ts: this module runs in the
 * Next.js app process. It has its own singleton connection.
 */

import * as net from 'net';
import * as tls from 'tls';
import { getBusIdVariations } from '@/lib/utils';
import type { LastLocation } from './types';

const KEY_PREFIX = 'gps:last:';
const TTL_SECONDS = 1200; // 20 minutes
const RECONNECT_DELAY_MS = 3000;
const CONNECT_TIMEOUT_MS = 3000;
// Match gps-normalizer.service.ts MAX_CLOCK_SKEW_MS exactly
const MAX_CLOCK_SKEW_MS = 2 * 60 * 1000; // 2 minutes

// ──────────────────────────────────────────────────────────────────────────────
// Singleton state (globalThis — survives Next.js HMR in dev)
// ──────────────────────────────────────────────────────────────────────────────

interface GpsRedisState {
  socket: net.Socket | tls.TLSSocket | null;
  ready: boolean;
  reconnectTimer: NodeJS.Timeout | null;
  host: string;
  port: number;
  tls: boolean;
  username?: string;
  password?: string;
  generation: number;
  /** Pending command callbacks: resolve with response string or null on error */
  pending: Array<{ resolve: (v: string | null) => void }>;
  buffer: Buffer;
}

// ──────────────────────────────────────────────────────────────────────────────
// URL parsing
// ──────────────────────────────────────────────────────────────────────────────

function parseRedisUrl(urlStr?: string): {
  host: string;
  port: number;
  tls: boolean;
  username?: string;
  password?: string;
} {
  if (!urlStr) return { host: '127.0.0.1', port: 6379, tls: false };
  try {
    const u = new URL(urlStr);
    return {
      host: u.hostname || '127.0.0.1',
      port: parseInt(u.port || (u.protocol === 'rediss:' ? '6379' : '6379'), 10),
      tls: u.protocol === 'rediss:',
      username: u.username ? decodeURIComponent(u.username) : undefined,
      password: u.password ? decodeURIComponent(u.password) : process.env.ITMS_REDIS_PASSWORD || undefined,
    };
  } catch {
    return { host: '127.0.0.1', port: 6379, tls: false };
  }
}

function getState(): GpsRedisState {
  const g = globalThis as any;
  if (!g.__gpsRedis) {
    const parsed = parseRedisUrl(process.env.REDIS_URL);
    g.__gpsRedis = {
      socket: null,
      ready: false,
      reconnectTimer: null,
      host: parsed.host,
      port: parsed.port,
      tls: parsed.tls,
      username: parsed.username,
      password: parsed.password,
      generation: 0,
      pending: [],
      buffer: Buffer.alloc(0),
    } as GpsRedisState;
  }
  return g.__gpsRedis as GpsRedisState;
}

// ──────────────────────────────────────────────────────────────────────────────
// RESP command serialization
// ──────────────────────────────────────────────────────────────────────────────

function encodeCmd(args: string[]): string {
  let s = `*${args.length}\r\n`;
  for (const a of args) s += `$${Buffer.byteLength(a)}\r\n${a}\r\n`;
  return s;
}

// ──────────────────────────────────────────────────────────────────────────────
// RESP response parser (returns the first complete top-level element)
// ──────────────────────────────────────────────────────────────────────────────

type RespValue = string | number | null | RespValue[];

function parseResp(buf: Buffer, offset: number): { value: RespValue; next: number } | null {
  if (offset >= buf.length) return null;
  const prefix = buf[offset];
  const crlf = buf.indexOf('\r\n', offset + 1);
  if (crlf === -1) return null;

  if (prefix === 0x2b) { // '+' simple string
    return { value: buf.toString('utf8', offset + 1, crlf), next: crlf + 2 };
  }
  if (prefix === 0x2d) { // '-' error
    return { value: null, next: crlf + 2 };
  }
  if (prefix === 0x3a) { // ':' integer
    return { value: parseInt(buf.toString('utf8', offset + 1, crlf), 10), next: crlf + 2 };
  }
  if (prefix === 0x24) { // '$' bulk string
    const len = parseInt(buf.toString('utf8', offset + 1, crlf), 10);
    if (len === -1) return { value: null, next: crlf + 2 };
    const end = crlf + 2 + len;
    if (end + 2 > buf.length) return null;
    return { value: buf.toString('utf8', crlf + 2, end), next: end + 2 };
  }
  if (prefix === 0x2a) { // '*' array
    const numElems = parseInt(buf.toString('utf8', offset + 1, crlf), 10);
    if (numElems === -1) return { value: null, next: crlf + 2 };
    const arr: RespValue[] = [];
    let pos = crlf + 2;
    for (let i = 0; i < numElems; i++) {
      const elem = parseResp(buf, pos);
      if (!elem) return null;
      arr.push(elem.value);
      pos = elem.next;
    }
    return { value: arr, next: pos };
  }
  return null;
}

// ──────────────────────────────────────────────────────────────────────────────
// Connection
// ──────────────────────────────────────────────────────────────────────────────

function connectGpsRedis(state: GpsRedisState): void {
  const gen = ++state.generation;
  if (state.socket && !state.socket.destroyed) state.socket.destroy();
  state.ready = false;
  state.buffer = Buffer.alloc(0);

  const sock = state.tls
    ? tls.connect({ host: state.host, port: state.port, servername: state.host })
    : net.createConnection({ host: state.host, port: state.port });

  const timeout = setTimeout(() => {
    if (gen !== state.generation) return;
    sock.destroy(new Error('GPS Redis connect timeout'));
  }, CONNECT_TIMEOUT_MS);

  const connectEvent = state.tls ? 'secureConnect' : 'connect';

  sock.on(connectEvent, () => {
    clearTimeout(timeout);
    if (gen !== state.generation) return;
    sock.setKeepAlive(true, 30000);
    if (state.password) {
      // Must consume AUTH reply before marking state.ready = true
      // Prevents +OK reply from desynchronizing subsequent command responses (GPS-01)
      state.pending.push({
        resolve: (val) => {
          if (val === 'OK') {
            state.ready = true;
          } else {
            console.warn('[gps-redis] AUTH failed:', val);
            state.ready = false;
            sock.destroy(new Error('GPS Redis AUTH failed'));
          }
        },
      });
      const authCmd = (state.username && state.username !== 'default')
        ? ['AUTH', state.username, state.password]
        : ['AUTH', state.password];
      sock.write(encodeCmd(authCmd));
    } else {
      state.ready = true;
    }
    state.socket = sock;
  });

  sock.on('data', (chunk: Buffer) => {
    if (gen !== state.generation) return;
    state.buffer = Buffer.concat([state.buffer, chunk]);
    // Drain all complete messages and resolve pending callbacks
    while (state.pending.length > 0) {
      const parsed = parseResp(state.buffer, 0);
      if (!parsed) break;
      state.buffer = state.buffer.subarray(parsed.next);
      const cb = state.pending.shift();
      if (cb) {
        const raw = parsed.value;
        // Normalise to string | null for callers
        if (raw === null || raw === undefined) {
          cb.resolve(null);
        } else if (typeof raw === 'string') {
          cb.resolve(raw);
        } else if (typeof raw === 'number') {
          cb.resolve(String(raw));
        } else {
          // Array (Lua table, etc.) — JSON-encode for callers that parse it
          cb.resolve(JSON.stringify(raw));
        }
      }
    }
  });

  sock.on('error', (err) => {
    clearTimeout(timeout);
    if (gen !== state.generation) return;
    console.warn('[gps-redis] connection error:', err.message);
    state.ready = false;
    // Reject all pending
    for (const cb of state.pending) cb.resolve(null);
    state.pending = [];
    scheduleGpsReconnect(state);
  });

  sock.on('close', () => {
    clearTimeout(timeout);
    if (gen !== state.generation) return;
    state.ready = false;
    for (const cb of state.pending) cb.resolve(null);
    state.pending = [];
    scheduleGpsReconnect(state);
  });

  state.socket = sock;
}

function scheduleGpsReconnect(state: GpsRedisState): void {
  if (state.reconnectTimer) return;
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    connectGpsRedis(state);
  }, RECONNECT_DELAY_MS);
}

function sendCommand(state: GpsRedisState, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    if (!state.ready || !state.socket || state.socket.destroyed) {
      resolve(null);
      return;
    }
    // Per-command timeout: prevents hanging promises under half-open TCP connections (GPS-02)
    const entry = {
      resolve: (val: string | null) => {
        clearTimeout(cmdTimer);
        resolve(val);
      },
    };
    const cmdTimer = setTimeout(() => {
      // FIX 55: Destroy socket and reject all pending callbacks on command timeout after socket write
      if (state.socket && !state.socket.destroyed) {
        state.socket.destroy();
      }
      state.ready = false;
      state.buffer = Buffer.alloc(0);
      for (const cb of state.pending) {
        cb.resolve(null);
      }
      state.pending = [];
      scheduleGpsReconnect(state);
      resolve(null);
    }, 2000);

    state.pending.push(entry);
    state.socket.write(encodeCmd(args));
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// Lua script — atomic GPS guard
// ──────────────────────────────────────────────────────────────────────────────
// Inputs (ARGV):
//   1: newLat         (float, string)
//   2: newLng         (float, string)
//   3: newTs          (epoch ms, normalised, string)
//   4: newRawTs       (epoch ms, raw client clock, string; '-1' if unavailable)
//   5: maxJumpMeters  (string, e.g. '5000')
//   6: maxSkewMs      (string, e.g. '300000')
//
// Returns (bulk string):
//   'ok'              — packet accepted, state updated
//   'stale_raw'       — raw client clock older than last accepted
//   'jump'            — haversine distance exceeds maxJumpMeters
//   'speed'           — implied speed exceeds maxSpeedKmh
//   'out_of_order'    — normalised timestamp older than last accepted
//
// The KEYS[1] is the per-bus Redis HASH key.

const LUA_GPS_GUARD = `
local key = KEYS[1]
local newLat    = tonumber(ARGV[1])
local newLng    = tonumber(ARGV[2])
local newTs     = tonumber(ARGV[3])
local newRawTs  = tonumber(ARGV[4])
local maxJump   = tonumber(ARGV[5])
local maxSkew   = tonumber(ARGV[6])

local cur = redis.call('HMGET', key, 'lat', 'lng', 'ts', 'rawTs', 'tripId', 'tripStartedAtMs', 'tripEnded', 'accuracy')
local oldTripStart = tonumber(cur[6])
local newTripStart = tonumber(ARGV[13])
if cur[7] == '1' and cur[5] == ARGV[12] then
  return 'superseded'
end
if oldTripStart and (not newTripStart or newTripStart < oldTripStart
    or (newTripStart == oldTripStart and cur[5] ~= ARGV[12])) then
  return 'superseded'
end
if newTripStart and cur[5] ~= ARGV[12] then
  -- Do not compare a new trip's first fix with its predecessor's coordinates.
  cur = {}
  redis.call('HDEL', key, 'speed', 'heading', 'accuracy', 'tripEnded')
end
local curLat   = tonumber(cur[1])
local curLng   = tonumber(cur[2])
local curTs    = tonumber(cur[3])
local curRawTs = tonumber(cur[4])

-- Raw clock replay guard (2000ms NTP / tower-handoff clock-jitter tolerance)
if newRawTs > 0 and curRawTs ~= nil and newRawTs + 2000 < curRawTs then
  return 'stale_raw'
end

-- Keep accepted capture times monotonic
if curTs ~= nil and newTs > 0 and newTs < curTs then
  return 'out_of_order'
end

-- Haversine jump + speed guard (only when we have a previous fix)
if curLat ~= nil and curLng ~= nil then
  local R = 6371000
  local lat1 = math.rad(curLat)
  local lat2 = math.rad(newLat)
  local dlat = math.rad(newLat - curLat)
  local dlng = math.rad(newLng - curLng)
  local sinDlat = math.sin(dlat / 2)
  local sinDlng = math.sin(dlng / 2)
  local a = sinDlat * sinDlat + math.cos(lat1) * math.cos(lat2) * sinDlng * sinDlng
  local c = 2 * math.atan(math.sqrt(a), math.sqrt(1 - a))
  local dist = R * c

  local timeDiffSec = 0
  if curTs ~= nil and newTs > 0 then
    timeDiffSec = (newTs - curTs) / 1000.0
  end

  local effectiveMaxJump = maxJump
  if timeDiffSec > 90 then
    -- Cellular dead-zone recovery: allow dynamic displacement up to 120 km/h over blackout duration, capped at 35km
    local dynamicJump = timeDiffSec * (120.0 / 3.6)
    if dynamicJump > effectiveMaxJump then
      effectiveMaxJump = dynamicJump
    end
    if effectiveMaxJump > 35000 then
      effectiveMaxJump = 35000
    end
  end

  if dist > effectiveMaxJump then
    return 'jump'
  end

  -- Duplicate timestamp check: identical ts with significant relocation (>50m) is rejected
  if curTs ~= nil and newTs > 0 and newTs == curTs then
    if dist > 50 then
      return 'duplicate'
    end
    return 'ok'
  end

  if curTs ~= nil and newTs > 0 then
    local dt = (newTs - curTs) / 1000.0
    if dist > 100 and dt > 0 then
      local effectiveDt = dt
      if effectiveDt < 0.1 then effectiveDt = 0.1 end
      local prevAcc = tonumber(cur[8]) or 0
      local currAcc = tonumber(ARGV[11]) or 0
      if prevAcc < 0 then prevAcc = 0 elseif prevAcc > 150 then prevAcc = 150 end
      if currAcc < 0 then currAcc = 0 elseif currAcc > 150 then currAcc = 150 end
      local jitterAllowance = (prevAcc + currAcc) * 0.5
      if jitterAllowance > 100 then jitterAllowance = 100 end
      local effectiveDist = dist - jitterAllowance
      if effectiveDist < 0 then effectiveDist = 0 end
      local speedMps = effectiveDist / effectiveDt
      local maxSpeedMps = 120.0 / 3.6
      if speedMps > maxSpeedMps then
        return 'speed'
      end
    end
  end
end

-- Accept: write new state and refresh TTL
local clampedRaw = newRawTs
if newRawTs > 0 then
  local serverNow = tonumber(ARGV[7])
  if newRawTs > serverNow + maxSkew then
    clampedRaw = serverNow + maxSkew
  end
end

redis.call('HSET', key, 'lat', newLat, 'lng', newLng, 'ts', newTs, 'rawTs', clampedRaw)
if ARGV[9] and ARGV[9] ~= '' then redis.call('HSET', key, 'speed', ARGV[9]) end
if ARGV[10] and ARGV[10] ~= '' then redis.call('HSET', key, 'heading', ARGV[10]) end
if ARGV[11] and ARGV[11] ~= '' then redis.call('HSET', key, 'accuracy', ARGV[11]) end
if ARGV[12] and ARGV[12] ~= '' then redis.call('HSET', key, 'tripId', ARGV[12]) end
if newTripStart then redis.call('HSET', key, 'tripStartedAtMs', newTripStart) end
redis.call('EXPIRE', key, tonumber(ARGV[8]))
return 'ok'
`;

// ──────────────────────────────────────────────────────────────────────────────
// In-memory fallback (single-instance / Redis unavailable)
// ──────────────────────────────────────────────────────────────────────────────

interface LastLoc {
  tripId?: string;
  lat: number;
  lng: number;
  ts: number;
  rawTs: number;
  speed?: number | null;
  heading?: number | null;
  accuracy?: number | null;
}

const memLast = new Map<string, LastLoc>();

function boundMap<K, V>(map: Map<K, V>, max: number = 500): void {
  if (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

const MAX_JUMP_M = 5000;
const MAX_SPEED_MPS = 120 / 3.6;

function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371e3;
  const toRad = Math.PI / 180;
  const φ1 = lat1 * toRad, φ2 = lat2 * toRad;
  const Δφ = (lat2 - lat1) * toRad;
  const Δλ = (lng2 - lng1) * toRad;
  const a = Math.sin(Δφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export type GpsGuardResult = 'ok' | 'stale_raw' | 'jump' | 'speed' | 'out_of_order' | 'duplicate' | 'superseded' | 'redis_unavailable';

export function allowsGpsMemoryGuard(): boolean {
  return process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
}

export function getGpsRedisHealth(): { ready: boolean; host: string; port: number } {
  const state = getState();
  return {
    ready: Boolean(state.ready && state.socket && !state.socket.destroyed),
    host: state.host,
    port: state.port,
  };
}

function memoryGuard(
  busId: string,
  newLat: number,
  newLng: number,
  newTs: number,
  newRawTs: number | null,
  speed?: number | null,
  heading?: number | null,
  accuracy?: number | null,
): GpsGuardResult {
  const cur = memLast.get(busId);
  if (cur) {
    // Raw clock replay guard (2000ms NTP / tower-handoff clock-jitter tolerance)
    if (newRawTs !== null && cur.rawTs > 0 && newRawTs + 2000 < cur.rawTs) return 'stale_raw';

    const timeDiffSec = (newTs - cur.ts) / 1000;

    // Keep accepted capture times monotonic
    if (timeDiffSec < 0) return 'out_of_order';

    const dist = haversineM(cur.lat, cur.lng, newLat, newLng);

    // Duplicate timestamp special cases
    if (timeDiffSec === 0) {
      if (dist > 50) return 'duplicate';  // same ts, big jump
      return 'ok';                         // same ts, same-ish coords — idempotent retry
    }

    let effectiveMaxJump = MAX_JUMP_M;
    if (timeDiffSec > 90) {
      // Cellular dead-zone recovery: allow dynamic displacement up to 120 km/h over blackout duration, capped at 35km
      effectiveMaxJump = Math.min(35000, Math.max(MAX_JUMP_M, timeDiffSec * (120 / 3.6)));
    }

    if (dist > effectiveMaxJump) return 'jump';
    if (dist > 100 && timeDiffSec > 0) {
      const prevAcc = Math.min(Math.max(Number(cur.accuracy ?? 0) || 0, 0), 150);
      const currAcc = Math.min(Math.max(Number(accuracy ?? 0) || 0, 0), 150);
      const jitterAllowance = Math.min((prevAcc + currAcc) * 0.5, 100);
      const effectiveDist = Math.max(0, dist - jitterAllowance);
      if (effectiveDist / Math.max(timeDiffSec, 0.1) > MAX_SPEED_MPS) return 'speed';
    }
  }

  const clampedRaw = newRawTs !== null
    ? Math.min(newRawTs, Date.now() + MAX_CLOCK_SKEW_MS)
    : 0;
  boundMap(memLast, 500);
  memLast.set(busId, {
    lat: newLat,
    lng: newLng,
    ts: newTs,
    rawTs: clampedRaw,
    speed: speed ?? null,
    heading: heading ?? null,
    accuracy: accuracy ?? null,
  });
  return 'ok';
}

// ──────────────────────────────────────────────────────────────────────────────
// Public API
// ──────────────────────────────────────────────────────────────────────────────

let initialized = false;

function ensureInit(): void {
  const url = process.env.REDIS_URL;
  if (!url) return; // memory-only mode
  const parsed = parseRedisUrl(url);
  const state = getState();
  state.host = parsed.host;
  state.port = parsed.port;
  state.tls = parsed.tls;
  state.username = parsed.username;
  state.password = parsed.password;

  if (initialized && state.socket && !state.socket.destroyed) {
    return;
  }
  initialized = true;
  connectGpsRedis(state);
}

async function waitForReady(state: GpsRedisState, timeoutMs = 800): Promise<boolean> {
  if (state.ready) return true;
  const start = Date.now();
  while (!state.ready && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 20));
  }
  return state.ready;
}

/**
 * Atomically check GPS guard conditions and update state.
 *
 * Returns 'ok' if the packet passes all guards and was committed.
 * Returns a rejection reason string otherwise.
 *
 * Thread-safe across Next.js instances via Redis Lua script.
 * In production, fails closed on Redis failure to guarantee multi-instance spatial correctness.
 * Falls back to process-local guard ONLY in non-production/dev environments.
 */
export async function atomicGpsGuardAndUpdate(
  busId: string,
  newLat: number,
  newLng: number,
  newTs: number,
  newRawTs: number | null,
  speed?: number | null,
  heading?: number | null,
  accuracy?: number | null,
  tripId?: string,
  tripStartedAtMs?: number,
  isolateTrip = false,
): Promise<GpsGuardResult> {
  ensureInit();
  const state = getState();

  if ((!state.ready || !state.socket || state.socket.destroyed) && process.env.REDIS_URL) {
    if (!state.socket || state.socket.destroyed) {
      connectGpsRedis(state);
    }
    await waitForReady(state, 800);
  }

  if (state.ready && state.socket && !state.socket.destroyed) {
    try {
      const key = isolateTrip ? `gps:trip-guard:${tripId}` : `${KEY_PREFIX}${busId}`;
      const rawTsArg = newRawTs !== null ? String(newRawTs) : '-1';
      const serverNow = String(Date.now());
      const speedArg = speed != null && Number.isFinite(speed) ? String(speed) : '';
      const headingArg = heading != null && Number.isFinite(heading) ? String(heading) : '';
      const accuracyArg = accuracy != null && Number.isFinite(accuracy) ? String(accuracy) : '';

      // EVALSHA is not used here (no script pre-loading); EVAL is fine at this
      // call frequency (50 buses × 0.5 Hz = 25 calls/sec max).
      const result = await sendCommand(state, [
        'EVAL', LUA_GPS_GUARD, '1', key,
        String(newLat), String(newLng), String(newTs),
        rawTsArg,
        String(MAX_JUMP_M),
        String(MAX_CLOCK_SKEW_MS),
        serverNow,
        String(TTL_SECONDS),
        speedArg,
        headingArg,
        accuracyArg,
        tripId || '',
        Number.isFinite(tripStartedAtMs) ? String(tripStartedAtMs) : '',
      ]);

      if (result === 'ok' || result === 'stale_raw' || result === 'jump'
          || result === 'speed' || result === 'out_of_order' || result === 'duplicate' || result === 'superseded') {
        return result as GpsGuardResult;
      }
      // Unexpected result — log and evaluate fallback policy below
    } catch (e) {
      console.warn('[gps-redis] atomicGpsGuardAndUpdate Redis error:', e);
    }
  }

  // Fail closed outside development and tests because process-local anchors cannot coordinate workers.
  if (!allowsGpsMemoryGuard()) {
    console.error('[gps-redis] Redis coordination unavailable during atomicGpsGuardAndUpdate; failing closed.');
    return 'redis_unavailable';
  }

  console.warn('[gps-redis] Redis coordination unavailable in non-production. Falling back to memoryGuard.');
  const guardId = isolateTrip ? `gps:trip-guard:${tripId}` : busId;
  const result = memoryGuard(guardId, newLat, newLng, newTs, newRawTs, speed, heading, accuracy);
  const anchor = memLast.get(guardId);
  if (result === 'ok' && anchor && tripId) anchor.tripId = tripId;
  return result;
}

/**
 * Read the latest GPS fix for a bus directly from Redis.
 * Cross-instance safe: any Next.js instance can read the authoritative
 * live coordinate even if the GPS update POST was handled by a different instance.
 * Falls back to process-local memLast when Redis is not configured or unavailable.
 */
export async function getGpsStateFromRedis(busId: string): Promise<LastLocation | null> {
  if (!busId) return null;
  ensureInit();
  const state = getState();

  if ((!state.ready || !state.socket || state.socket.destroyed) && process.env.REDIS_URL) {
    if (!state.socket || state.socket.destroyed) {
      connectGpsRedis(state);
    }
    await waitForReady(state, 500);
  }

  if (state.ready && state.socket && !state.socket.destroyed) {
    try {
      const key = `${KEY_PREFIX}${busId}`;
      const result = await sendCommand(state, ['HMGET', key, 'lat', 'lng', 'ts', 'speed', 'heading', 'accuracy', 'tripId']);
      if (result) {
        let parsed: any = null;
        try {
          parsed = JSON.parse(result);
        } catch {
          parsed = null;
        }

        if (Array.isArray(parsed) && parsed.length >= 3) {
          const [latStr, lngStr, tsStr, speedStr, headingStr, accuracyStr, tripId] = parsed;
          if (latStr !== null && latStr !== undefined && lngStr !== null && lngStr !== undefined) {
            const lat = Number(latStr);
            const lng = Number(lngStr);
            if (Number.isFinite(lat) && Number.isFinite(lng)) {
              const tsNum = Number(tsStr);
              if (!Number.isFinite(tsNum) || tsNum <= 0) return null;
              const timestamp = new Date(tsNum).toISOString();
              const speed = speedStr != null && speedStr !== '' && Number.isFinite(Number(speedStr))
                ? Number(speedStr)
                : null;
              const heading = headingStr != null && headingStr !== '' && Number.isFinite(Number(headingStr))
                ? Number(headingStr)
                : null;
              const accuracy = accuracyStr != null && accuracyStr !== '' && Number.isFinite(Number(accuracyStr))
                ? Number(accuracyStr)
                : null;

              return {
                tripId: tripId || undefined,
                lat,
                lng,
                timestamp,
                speed,
                heading,
                accuracy,
              };
            }
          }
        }
      }
    } catch (e) {
      console.warn('[gps-redis] getGpsStateFromRedis error:', e);
    }
  }

  // Fallback to process-local memLast (single-instance / dev / offline)
  const mem = memLast.get(busId);
  if (mem) {
    return {
      tripId: mem.tripId,
      lat: mem.lat,
      lng: mem.lng,
      timestamp: new Date(mem.ts).toISOString(),
      speed: mem.speed ?? null,
      heading: mem.heading ?? null,
      accuracy: mem.accuracy ?? null,
    };
  }

  return null;
}

export const getRedisLastLocation = getGpsStateFromRedis;

/**
 * Clear GPS state for a bus (called when a trip ends).
 * Best-effort: clears both Redis and the in-memory fallback.
 */
export async function clearGpsState(busId: string, tripId?: string): Promise<void> {
  const variations = getBusIdVariations(busId);
  for (const v of variations) {
    if (tripId) {
      if (memLast.get(v)?.tripId === tripId) memLast.delete(v);
      continue;
    }
    memLast.delete(v);
    memActiveFlags.delete(v);
    memFlagsHydrated.delete(v);
  }
  if (tripId) {
    memLast.delete(`gps:trip-guard:${tripId}`);
    const keys = [...variations.map(v => `${KEY_PREFIX}${v}`), `gps:trip-guard:${tripId}`];
    await Promise.all(keys.map(key => executeGpsRedisCommand([
      'EVAL', `
        local currentTrip = redis.call('HGET', KEYS[1], 'tripId')
        if currentTrip and currentTrip ~= ARGV[1] then return 0 end
        redis.call('HDEL', KEYS[1], 'lat', 'lng', 'ts', 'rawTs', 'speed', 'heading', 'accuracy')
        redis.call('HSET', KEYS[1], 'tripId', ARGV[1], 'tripEnded', '1')
        return redis.call('EXPIRE', KEYS[1], ARGV[2])
      `,
      '1', key, tripId, String(TTL_SECONDS),
    ])));
    return;
  }
  const state = getState();
  if (state.ready && state.socket && !state.socket.destroyed) {
    try {
      const keysToDelete = variations.flatMap((v) => [
        `${KEY_PREFIX}${v}`,
        `${FLAGS_ACTIVE_PREFIX}${v}`,
        `${DWELL_ACTIVE_PREFIX}${v}`,
        `${FLAGS_HYDRATED_PREFIX}${v}`,
      ]);
      await sendCommand(state, ['DEL', ...keysToDelete]);
    } catch { /* best-effort */ }
  }
}


export interface RedisTripLockData {
  tripId: string;
  driverId: string;
  routeId?: string;
  deviceId?: string;
  expiresAtMs: number;
  shift?: string;
}

/**
 * Execute an arbitrary Redis command using the singleton connection.
 * Safe for use across Next.js domain services (singleflight caches, student assignments).
 */
export async function executeGpsRedisCommand(args: string[]): Promise<string | null> {
  ensureInit();
  const state = getState();
  if ((!state.ready || !state.socket || state.socket.destroyed) && process.env.REDIS_URL) {
    if (!state.socket || state.socket.destroyed) {
      connectGpsRedis(state);
    }
    await waitForReady(state, 500);
  }
  if (!state.ready || !state.socket || state.socket.destroyed) {
    return null;
  }
  return sendCommand(state, args);
}

const TRIP_LOCK_PREFIX = 'trip:active:';
const memTripLocks = new Map<string, RedisTripLockData>();

export async function getRedisTripLock(busId: string): Promise<RedisTripLockData | null> {
  ensureInit();
  const state = getState();
  if (process.env.REDIS_URL && !state.ready) await waitForReady(state, 500);
  if (state.ready && state.socket && !state.socket.destroyed) {
    try {
      const raw = await sendCommand(state, ['GET', `${TRIP_LOCK_PREFIX}${busId}`]);
      if (raw) {
        const data = JSON.parse(raw) as RedisTripLockData;
        if (data && typeof data.expiresAtMs === 'number' && data.expiresAtMs > Date.now()) {
          memTripLocks.set(busId, data);
          return data;
        }
      }
      memTripLocks.delete(busId);
      return null;
    } catch {
      // fall through to in-memory fallback
    }
  }
  const memData = memTripLocks.get(busId);
  if (memData && memData.expiresAtMs > Date.now()) {
    return memData;
  }
  return null;
}

export async function setRedisTripLock(busId: string, data: RedisTripLockData): Promise<void> {
  const previous = memTripLocks.get(busId);
  const existing = previous?.tripId === data.tripId && previous.driverId === data.driverId ? previous : undefined;
  const merged: RedisTripLockData = {
    tripId: data.tripId,
    driverId: data.driverId,
    routeId: data.routeId || existing?.routeId,
    shift: data.shift || existing?.shift,
    deviceId: data.deviceId || existing?.deviceId,
    expiresAtMs: data.expiresAtMs,
  };
  boundMap(memTripLocks, 500);
  memTripLocks.set(busId, merged);

  try {
    await executeGpsRedisCommand(['SET', `${TRIP_LOCK_PREFIX}${busId}`, JSON.stringify(merged), 'EX', '120']);
  } catch { /* best-effort */ }
}

export async function clearRedisTripLock(busId: string, tripId?: string): Promise<void> {
  if (!tripId || memTripLocks.get(busId)?.tripId === tripId) memTripLocks.delete(busId);
  try {
    if (tripId) {
      await executeGpsRedisCommand(['EVAL',
        "local raw=redis.call('GET',KEYS[1]); if not raw then return 0 end; local ok,v=pcall(cjson.decode,raw); if ok and v.tripId==ARGV[1] then return redis.call('DEL',KEYS[1]) end; return 0",
        '1', `${TRIP_LOCK_PREFIX}${busId}`, tripId]);
    } else {
      await executeGpsRedisCommand(['DEL', `${TRIP_LOCK_PREFIX}${busId}`]);
    }
  } catch { /* best-effort */ }
}

const DWELL_ACTIVE_PREFIX = 'dwell:active:';
const memActiveDwells = new Map<string, any>();

export async function getRedisActiveDwell(busId: string): Promise<any | null> {
  const state = getState();
  if (state.ready && state.socket && !state.socket.destroyed) {
    try {
      const raw = await sendCommand(state, ['GET', `${DWELL_ACTIVE_PREFIX}${busId}`]);
      if (raw) return JSON.parse(raw);
    } catch {
      // fall through to in-memory fallback
    }
  }
  return memActiveDwells.get(busId) || null;
}

export async function setRedisActiveDwell(busId: string, data: any): Promise<void> {
  boundMap(memActiveDwells, 500);
  memActiveDwells.set(busId, data);
  const state = getState();
  if (!state.ready || !state.socket || state.socket.destroyed) return;
  try {
    await sendCommand(state, ['SET', `${DWELL_ACTIVE_PREFIX}${busId}`, JSON.stringify(data), 'EX', '1800']);
  } catch { /* best-effort */ }
}

export async function clearRedisActiveDwell(busId: string): Promise<void> {
  memActiveDwells.delete(busId);
  const state = getState();
  if (!state.ready || !state.socket || state.socket.destroyed) return;
  try {
    await sendCommand(state, ['DEL', `${DWELL_ACTIVE_PREFIX}${busId}`]);
  } catch { /* best-effort */ }
}

// ──────────────────────────────────────────────────────────────────────────────
// Active Waiting Flags Store (flags:active:<busId>)
// Zero DB reads on the 2s GPS tick.
// ──────────────────────────────────────────────────────────────────────────────

export interface ActiveWaitingFlag {
  flagId: string;
  studentUid: string;
  studentName: string;
  stopName: string;
  lat: number;
  lng: number;
  routeProgressMeters: number;
  ackSent: boolean;
  busId: string;
  routeId: string;
  tripId: string;
  createdAt: number;
  shift?: string;
}

const FLAGS_ACTIVE_PREFIX = 'flags:active:';
const FLAGS_HYDRATED_PREFIX = 'flags:hydrated:';
const FLAGS_HYDRATED_TTL_MS = 1800_000;
const memActiveFlags = new Map<string, Map<string, ActiveWaitingFlag>>();
const memFlagsHydrated = new Map<string, number>();
const lastFlagSyncMs = new Map<string, number>();

function isMemFlagsHydrated(busId: string): boolean {
  const exp = memFlagsHydrated.get(busId);
  if (exp === undefined) return false;
  if (Date.now() >= exp) {
    memFlagsHydrated.delete(busId);
    return false;
  }
  return true;
}

function markMemFlagsHydrated(busId: string): void {
  boundMap(memFlagsHydrated, 500);
  memFlagsHydrated.set(busId, Date.now() + FLAGS_HYDRATED_TTL_MS);
}

export async function getRedisActiveFlags(busId: string): Promise<Record<string, ActiveWaitingFlag>> {
  if (!busId) return {};
  const now = Date.now();
  const lastSync = lastFlagSyncMs.get(busId) || 0;
  const busMap = memActiveFlags.get(busId);

  // Zero-Waste Fast Path: If hydrated and synced within last 4s (2 GPS ticks), return local mirror
  if (isMemFlagsHydrated(busId) && busMap !== undefined && now - lastSync < 4_000) {
    const res: Record<string, ActiveWaitingFlag> = {};
    for (const [k, v] of busMap.entries()) {
      res[k] = v;
    }
    return res;
  }

  const state = getState();

  if (state.ready && state.socket && !state.socket.destroyed) {
    try {
      const raw = await sendCommand(state, ['HGETALL', `${FLAGS_ACTIVE_PREFIX}${busId}`]);
      if (raw) {
        lastFlagSyncMs.set(busId, now);
        const parsed = JSON.parse(raw);
        const result: Record<string, ActiveWaitingFlag> = {};
        if (Array.isArray(parsed)) {
          for (let i = 0; i < parsed.length; i += 2) {
            const k = parsed[i];
            const v = parsed[i + 1];
            if (k && v) {
              try {
                result[k] = typeof v === 'string' ? JSON.parse(v) : v;
              } catch { /* ignore malformed */ }
            }
          }
        } else if (typeof parsed === 'object' && parsed !== null) {
          for (const [k, v] of Object.entries(parsed)) {
            try {
              result[k] = typeof v === 'string' ? JSON.parse(v as string) : (v as ActiveWaitingFlag);
            } catch { /* ignore malformed */ }
          }
        }

        // Sync local memory mirror
        let m = memActiveFlags.get(busId);
        if (!m) {
          m = new Map();
          memActiveFlags.set(busId, m);
        }
        m.clear();
        for (const [k, v] of Object.entries(result)) {
          m.set(k, v);
        }
        markMemFlagsHydrated(busId);
        return result;
      }
    } catch {
      // fallback to memory below
    }
  }

  // In-memory fallback
  if (!busMap) return {};
  const res: Record<string, ActiveWaitingFlag> = {};
  for (const [k, v] of busMap.entries()) {
    res[k] = v;
  }
  return res;
}

export async function setRedisActiveFlag(busId: string, flag: ActiveWaitingFlag): Promise<void> {
  if (!busId || !flag.flagId) return;

  // Update in-memory fallback
  let busMap = memActiveFlags.get(busId);
  if (!busMap) {
    boundMap(memActiveFlags, 500);
    busMap = new Map();
    memActiveFlags.set(busId, busMap);
  }
  busMap.set(flag.flagId, flag);

  markMemFlagsHydrated(busId);
  boundMap(lastFlagSyncMs, 500);
  lastFlagSyncMs.set(busId, Date.now());

  const state = getState();
  if (!state.ready || !state.socket || state.socket.destroyed) return;

  try {
    const key = `${FLAGS_ACTIVE_PREFIX}${busId}`;
    await sendCommand(state, ['HSET', key, flag.flagId, JSON.stringify(flag)]);
    await sendCommand(state, ['EXPIRE', key, '7200']);
    await sendCommand(state, ['SET', `${FLAGS_HYDRATED_PREFIX}${busId}`, '1', 'EX', '1800']);
  } catch { /* best-effort */ }
}

export async function updateRedisActiveFlag(
  busId: string,
  flagId: string,
  patch: Partial<ActiveWaitingFlag>
): Promise<void> {
  if (!busId || !flagId) return;

  const state = getState();
  if (state.ready && state.socket && !state.socket.destroyed) {
    // Read and patch atomically. A stale process-local copy must never recreate
    // a request deleted by cancellation, boarding, expiration, or trip cleanup.
    await sendCommand(state, ['EVAL', `
      local raw = redis.call('HGET', KEYS[1], ARGV[1])
      if not raw then return false end
      local flag = cjson.decode(raw)
      local patch = cjson.decode(ARGV[2])
      for k,v in pairs(patch) do flag[k] = v end
      local encoded = cjson.encode(flag)
      redis.call('HSET', KEYS[1], ARGV[1], encoded)
      redis.call('EXPIRE', KEYS[1], 7200)
      return encoded
    `, '1', `${FLAGS_ACTIVE_PREFIX}${busId}`, flagId, JSON.stringify(patch)]);
    // Invalidate the mirror even on timeout: the outcome is then unknown.
    memActiveFlags.get(busId)?.delete(flagId);
    lastFlagSyncMs.delete(busId);
    return;
  }

  // Only a single-process development runtime can safely use local state.
  // With Redis configured, leave reconciliation to the next authoritative read.
  if (process.env.REDIS_URL) {
    memActiveFlags.get(busId)?.delete(flagId);
    lastFlagSyncMs.delete(busId);
    return;
  }
  const busMap = memActiveFlags.get(busId);
  const existing = busMap?.get(flagId);
  if (existing) busMap!.set(flagId, { ...existing, ...patch });

}

export async function removeRedisActiveFlag(busId: string, flagId: string, requireConfirmation = false): Promise<void> {
  if (!busId || !flagId) return;

  const busMap = memActiveFlags.get(busId);
  if (busMap) {
    busMap.delete(flagId);
    lastFlagSyncMs.set(busId, Date.now());
  }

  if (requireConfirmation && process.env.REDIS_URL) {
    const deleted = await executeGpsRedisCommand(['HDEL', `${FLAGS_ACTIVE_PREFIX}${busId}`, flagId]);
    if (deleted !== '0' && deleted !== '1') throw new Error('Legacy pickup cleanup was not confirmed');
    return;
  }

  const state = getState();
  if (!state.ready || !state.socket || state.socket.destroyed) return;

  try {
    await sendCommand(state, ['HDEL', `${FLAGS_ACTIVE_PREFIX}${busId}`, flagId]);
  } catch { /* best-effort */ }
}

export async function isRedisFlagsHydrated(busId: string): Promise<boolean> {
  if (!busId) return false;
  // Zero-Waste Fast Path: If already hydrated in memory, avoid sequential Redis TCP GET
  if (isMemFlagsHydrated(busId)) return true;
  const state = getState();
  if (state.ready && state.socket && !state.socket.destroyed) {
    try {
      const raw = await sendCommand(state, ['GET', `${FLAGS_HYDRATED_PREFIX}${busId}`]);
      if (raw === '1') {
        markMemFlagsHydrated(busId);
        return true;
      }
      return false;
    } catch {
      return isMemFlagsHydrated(busId);
    }
  }
  return isMemFlagsHydrated(busId);
}

export async function setRedisFlagsHydrated(busId: string): Promise<void> {
  if (!busId) return;
  markMemFlagsHydrated(busId);
  const state = getState();
  if (state.ready && state.socket && !state.socket.destroyed) {
    try {
      await sendCommand(state, ['SET', `${FLAGS_HYDRATED_PREFIX}${busId}`, '1', 'EX', '1800']);
    } catch { /* best-effort */ }
  }
}

export async function clearRedisFlagsHydrated(busId: string): Promise<void> {
  if (!busId) return;
  memFlagsHydrated.delete(busId);
  const state = getState();
  if (state.ready && state.socket && !state.socket.destroyed) {
    try {
      await sendCommand(state, ['DEL', `${FLAGS_HYDRATED_PREFIX}${busId}`]);
    } catch { /* best-effort */ }
  }
}

export async function clearRedisActiveFlags(busId: string, tripId?: string): Promise<void> {
  if (tripId) {
    for (const [id, flag] of memActiveFlags.get(busId) || []) {
      if (flag.tripId === tripId) memActiveFlags.get(busId)?.delete(id);
    }
    await executeGpsRedisCommand(['EVAL',
      "local all=redis.call('HGETALL',KEYS[1]); local n=0; for i=1,#all,2 do local ok,v=pcall(cjson.decode,all[i+1]); if ok and v.tripId==ARGV[1] then n=n+redis.call('HDEL',KEYS[1],all[i]) end end; return n",
      '1', `${FLAGS_ACTIVE_PREFIX}${busId}`, tripId]);
    return;
  }
  if (!busId) return;

  memActiveFlags.delete(busId);
  memFlagsHydrated.delete(busId);
  lastFlagSyncMs.delete(busId);

  const state = getState();
  if (!state.ready || !state.socket || state.socket.destroyed) return;

  try {
    await sendCommand(state, ['DEL', `${FLAGS_ACTIVE_PREFIX}${busId}`]);
    await sendCommand(state, ['DEL', `${FLAGS_HYDRATED_PREFIX}${busId}`]);
  } catch { /* best-effort */ }
}

/**
 * Seed the process-local guard anchor for a bus.
 *
 * Called by setInMemoryLastLocation (pipeline) and the WS socket-router
 * when a driver connects and an initial position is available.
 * Keeps memLast coherent with inMemoryLastLocations so duplicate/replay
 * guards work correctly in single-instance (no-Redis) mode.
 *
 * Does NOT write to Redis — the HTTP pipeline owns the Redis state.
 */
export function seedGpsState(
  busId: string,
  lat: number,
  lng: number,
  ts: number,
  speed?: number | null,
  heading?: number | null,
  accuracy?: number | null,
): void {
  memLast.set(busId, {
    lat,
    lng,
    ts,
    rawTs: ts,
    speed: speed ?? null,
    heading: heading ?? null,
    accuracy: accuracy ?? null,
  });
}


