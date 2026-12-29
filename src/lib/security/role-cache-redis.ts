/**
 * Role Cache Redis Bridge
 *
 * Minimal Redis pub/sub client for the Next.js app process.
 * Purpose: broadcast role invalidations across Next.js instances so that
 * a role change on one node is immediately visible to all other nodes,
 * regardless of the 5-minute local TTL.
 *
 * Shares NO code with server/redis-client.ts (different process). Uses the
 * same raw TCP RESP protocol to avoid adding an npm dependency.
 *
 * Channel: 'role_invalidate'
 * Message format: plain UID string
 *
 * Lifecycle:
 *   - Initialized lazily on first call to invalidateCachedRoleGlobally().
 *   - Reconnects automatically on socket error/close.
 *   - If REDIS_URL is not set, operates in no-op mode (local-only behaviour,
 *     safe in single-instance dev deployments).
 */

import * as net from 'net';
import * as tls from 'tls';

const ROLE_INVALIDATE_CHANNEL = 'role_invalidate';
const ROLE_INVALIDATE_CHANNEL_ALT = 'itms:roles:invalidate';
const RECONNECT_DELAY_MS = 5000;

// ──────────────────────────────────────────────────────────────────────────────
// Internal state (globalThis singleton — survives Next.js HMR in dev)
// ──────────────────────────────────────────────────────────────────────────────

interface BridgeState {
  pubSocket: net.Socket | tls.TLSSocket | null;
  subSocket: net.Socket | tls.TLSSocket | null;
  pubReady: boolean;
  subReady: boolean;
  reconnectTimer: NodeJS.Timeout | null;
  host: string;
  port: number;
  tls: boolean;
  username?: string;
  password?: string;
  invalidationHandlers: Set<(uid: string) => void>;
  initialized: boolean;
}

function getState(): BridgeState {
  const g = globalThis as any;
  if (!g.__roleCacheRedis) {
    g.__roleCacheRedis = {
      pubSocket: null,
      subSocket: null,
      pubReady: false,
      subReady: false,
      reconnectTimer: null,
      host: '127.0.0.1',
      port: 6379,
      tls: false,
      username: undefined,
      password: undefined,
      invalidationHandlers: new Set<(uid: string) => void>(),
      initialized: false,
    } as BridgeState;
  }
  return g.__roleCacheRedis as BridgeState;
}

// ──────────────────────────────────────────────────────────────────────────────
// RESP command serialization
// ──────────────────────────────────────────────────────────────────────────────

function encodeCommand(args: string[]): string {
  let cmd = `*${args.length}\r\n`;
  for (const a of args) {
    cmd += `$${Buffer.byteLength(a)}\r\n${a}\r\n`;
  }
  return cmd;
}

function parseUrl(urlStr?: string): { host: string; port: number; tls: boolean; username?: string; password?: string } {
  const defaults = { host: '127.0.0.1', port: 6379, tls: false };
  if (!urlStr) return defaults;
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
    return defaults;
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// RESP2 subscription message parser
// ──────────────────────────────────────────────────────────────────────────────

const MAX_SUB_BUFFER_BYTES = 64 * 1024;

/**
 * Parse one RESP2 scalar element (bulk string '$', integer ':', simple string '+', error '-').
 * Returns `{ value, nextPos }` if complete, or `null` if more bytes are needed.
 */
function parseRespElement(buf: Buffer, pos: number): { value: string; nextPos: number } | null {
  if (pos >= buf.length) return null;
  const prefix = buf[pos];

  // Bulk string: $<len>\r\n<bytes>\r\n (or $-1\r\n for null)
  if (prefix === 0x24) {
    const crlf = buf.indexOf('\r\n', pos);
    if (crlf === -1) return null;
    const len = parseInt(buf.toString('utf8', pos + 1, crlf), 10);
    if (!Number.isFinite(len)) return { value: '', nextPos: crlf + 2 };
    if (len < 0) return { value: '', nextPos: crlf + 2 };
    const end = crlf + 2 + len;
    if (end + 2 > buf.length) return null;
    return { value: buf.toString('utf8', crlf + 2, end), nextPos: end + 2 };
  }

  // Integer ':', Simple string '+', Error '-'
  if (prefix === 0x3a || prefix === 0x2b || prefix === 0x2d) {
    const crlf = buf.indexOf('\r\n', pos);
    if (crlf === -1) return null;
    return { value: buf.toString('utf8', pos + 1, crlf), nextPos: crlf + 2 };
  }

  return null;
}

/**
 * Parse incoming RESP2 frames from a subscribed Redis socket.
 * Properly consumes SUBSCRIBE acknowledgements (`*3\r\n$9\r\nsubscribe\r\n$...\r\n:1\r\n`),
 * AUTH replies (`+OK\r\n`), PONGs, and pub/sub `message` frames without deadlocking.
 */
export function parseSubData(buf: Buffer, handlers: Set<(uid: string) => void>): Buffer {
  let offset = 0;
  while (offset < buf.length) {
    const prefix = buf[offset];

    // Consume non-array top-level RESP frames (+OK, -ERR, :int, $bulk) cleanly
    if (prefix !== 0x2a) {
      if (prefix === 0x2b || prefix === 0x2d || prefix === 0x3a || prefix === 0x24) {
        const elem = parseRespElement(buf, offset);
        if (!elem) break;
        offset = elem.nextPos;
        continue;
      }
      // Unexpected framing byte: resync to next RESP frame boundary
      const nextArray = buf.indexOf(0x2a, offset + 1);
      if (nextArray === -1) return Buffer.alloc(0);
      offset = nextArray;
      continue;
    }

    const crlf1 = buf.indexOf('\r\n', offset);
    if (crlf1 === -1) break;
    const numElems = parseInt(buf.toString('utf8', offset + 1, crlf1), 10);
    if (!Number.isFinite(numElems) || numElems <= 0) {
      offset = crlf1 + 2;
      continue;
    }

    // Parse all `numElems` elements of this RESP array so non-message frames
    // (including SUBSCRIBE acks whose 3rd element is a RESP integer `:1`) advance `offset`.
    let pos = crlf1 + 2;
    const parts: string[] = [];
    let complete = true;
    for (let i = 0; i < numElems; i++) {
      const elem = parseRespElement(buf, pos);
      if (!elem) {
        complete = false;
        break;
      }
      parts.push(elem.value);
      pos = elem.nextPos;
    }

    if (!complete) break;
    offset = pos;

    if (parts.length >= 3 && parts[0] === 'message') {
      const uid = parts[2];
      for (const h of handlers) {
        try { h(uid); } catch { /* swallow */ }
      }
    }
  }
  const remaining = buf.subarray(offset) as Buffer;
  // Bound residual buffer to prevent unbounded memory growth on malformed streams
  if (remaining.length > MAX_SUB_BUFFER_BYTES) {
    return Buffer.alloc(0);
  }
  return remaining;
}

// ──────────────────────────────────────────────────────────────────────────────
// Connection management
// ──────────────────────────────────────────────────────────────────────────────

function connectPub(state: BridgeState): void {
  if (state.pubSocket && !state.pubSocket.destroyed) state.pubSocket.destroy();
  state.pubReady = false;

  const sock = state.tls
    ? tls.connect({ host: state.host, port: state.port, servername: state.host })
    : net.createConnection({ host: state.host, port: state.port });

  const connectEvent = state.tls ? 'secureConnect' : 'connect';
  let authPending = Boolean(state.password);

  // Drain all Redis responses so the socket never stalls in paused mode or hits output buffer limits
  sock.on('data', (chunk: Buffer) => {
    if (!authPending) return;
    const text = chunk.toString('utf8');
    if (text.includes('+OK')) {
      authPending = false;
      state.pubReady = true;
    } else if (text.includes('-WRONGPASS') || text.includes('-NOAUTH') || text.includes('-ERR')) {
      authPending = false;
      state.pubReady = false;
      console.error('[role-cache] Redis publisher AUTH failed');
      sock.destroy();
    }
  });

  sock.on(connectEvent, () => {
    if (state.password) {
      const authCmd = (state.username && state.username !== 'default')
        ? ['AUTH', state.username, state.password]
        : ['AUTH', state.password];
      sock.write(encodeCommand(authCmd));
    } else {
      state.pubReady = true;
    }
  });

  sock.on('error', () => {
    state.pubReady = false;
    scheduleReconnect(state);
  });

  sock.on('close', () => {
    state.pubReady = false;
    scheduleReconnect(state);
  });

  state.pubSocket = sock;
}

function connectSub(state: BridgeState): void {
  if (state.subSocket && !state.subSocket.destroyed) state.subSocket.destroy();
  state.subReady = false;

  const sock = state.tls
    ? tls.connect({ host: state.host, port: state.port, servername: state.host })
    : net.createConnection({ host: state.host, port: state.port });

  const connectEvent = state.tls ? 'secureConnect' : 'connect';
  let authPending = Boolean(state.password);

  sock.on(connectEvent, () => {
    if (state.password) {
      const authCmd = (state.username && state.username !== 'default')
        ? ['AUTH', state.username, state.password]
        : ['AUTH', state.password];
      sock.write(encodeCommand(authCmd));
    } else {
      state.subReady = true;
      sock.write(encodeCommand(['SUBSCRIBE', ROLE_INVALIDATE_CHANNEL, ROLE_INVALIDATE_CHANNEL_ALT]));
    }
  });

  let buf: Buffer = Buffer.alloc(0);
  sock.on('data', (chunk: Buffer) => {
    if (authPending) {
      const text = chunk.toString('utf8');
      if (text.includes('-WRONGPASS') || text.includes('-NOAUTH')) {
        authPending = false;
        state.subReady = false;
        console.error('[role-cache] Redis subscriber AUTH failed');
        sock.destroy();
        return;
      }
      if (text.includes('+OK')) {
        authPending = false;
        state.subReady = true;
        sock.write(encodeCommand(['SUBSCRIBE', ROLE_INVALIDATE_CHANNEL, ROLE_INVALIDATE_CHANNEL_ALT]));
      }
    }
    buf = Buffer.concat([buf, chunk]);
    buf = parseSubData(buf, state.invalidationHandlers);
  });

  sock.on('error', () => {
    state.subReady = false;
    scheduleReconnect(state);
  });

  sock.on('close', () => {
    state.subReady = false;
    scheduleReconnect(state);
  });

  state.subSocket = sock;
}

function scheduleReconnect(state: BridgeState): void {
  if (state.reconnectTimer) return;
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    if (!state.pubReady) connectPub(state);
    if (!state.subReady) connectSub(state);
  }, RECONNECT_DELAY_MS);
  state.reconnectTimer.unref();
}

// ──────────────────────────────────────────────────────────────────────────────
// Public API
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Initialize the Redis bridge. Safe to call multiple times.
 * No-ops if REDIS_URL is not configured.
 */
export function initRoleCacheRedis(localInvalidate: (uid: string) => void): void {
  const state = getState();
  if (state.initialized) {
    // Register the (potentially new) handler from the current module instance
    state.invalidationHandlers.add(localInvalidate);
    return;
  }

  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    // No Redis configured — log once and operate in local-only mode.
    console.info('[role-cache] REDIS_URL not set; role invalidations are local-only (single-instance mode).');
    state.initialized = true;
    return;
  }

  const parsed = parseUrl(redisUrl);
  state.host = parsed.host;
  state.port = parsed.port;
  state.tls = parsed.tls;
  state.username = parsed.username;
  state.password = parsed.password;
  state.initialized = true;

  state.invalidationHandlers.add(localInvalidate);

  connectPub(state);
  connectSub(state);
}

/**
 * Publish a role invalidation to all Next.js instances via Redis pub/sub.
 * Falls back to no-op if Redis is not connected.
 */
export function publishRoleInvalidation(uid: string): void {
  const state = getState();
  if (!state.initialized) return;
  if (state.pubReady && state.pubSocket && !state.pubSocket.destroyed) {
    try {
      // Publish on canonical channel only; both Next.js and WS relay still subscribe
      // to both channels for backward compatibility with older publishers.
      state.pubSocket.write(encodeCommand(['PUBLISH', ROLE_INVALIDATE_CHANNEL, uid]));
    } catch {
      /* best-effort — local invalidation already happened */
    }
  }
}
