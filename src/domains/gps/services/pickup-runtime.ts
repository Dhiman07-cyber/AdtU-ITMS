import net from 'node:net';
import tls from 'node:tls';
import { performance } from 'node:perf_hooks';
import { metrics } from '@/lib/observability/metrics';

// Safety ceiling aligned with active trip lifetime (flags are deleted on trip end).
export const PICKUP_TTL_SECONDS = 4 * 60 * 60;
export interface PickupPoint {
  flagId: string;
  tripId: string;
  busId: string;
  studentUid: string;
  lat: number | null;
  lng: number | null;
  accuracy?: number;
  approximate?: boolean;
  noLocation?: boolean;
}

function isValidPickupRecord(point: PickupPoint | null, flagId: string): point is PickupPoint {
  if (!point || point.flagId !== flagId) return false;
  if (point.noLocation === true) return true;
  return typeof point.lat === 'number' && Number.isFinite(point.lat)
    && typeof point.lng === 'number' && Number.isFinite(point.lng);
}

// A separate non-persistent Redis is required for personal pickup locations.
// No local mirror, database recovery, logging, or offline event queue holds them.
type PickupFailure = 'not_configured' | 'invalid_endpoint' | 'connect_timeout' | 'disconnected' |
  'command_timeout' | 'queue_full' | 'command_rejected' | 'authentication_failed' | 'protocol_error' | 'persistent_storage';

export class PickupRuntimeError extends Error {
  constructor(readonly reason: PickupFailure, readonly isPermissionDenied = false) {
    super(`Pickup runtime unavailable (${reason})`);
  }
}

export function isInfoPersistenceEphemeral(raw: unknown): boolean {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  const fields = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const sep = trimmed.indexOf(':');
    if (sep <= 0) continue;
    fields.set(trimmed.slice(0, sep), trimmed.slice(sep + 1));
  }
  if (fields.get('aof_enabled') !== '0') return false;
  if (fields.get('rdb_bgsave_in_progress') !== '0') return false;
  const rdbSaves = fields.get('rdb_saves');
  if (rdbSaves !== undefined && rdbSaves !== '0') return false;
  const rdbLastBgsave = fields.get('rdb_last_bgsave_time_sec');
  if (rdbLastBgsave !== undefined && rdbLastBgsave !== '-1') return false;
  return true;
}

function parse(buffer: Buffer, offset = 0): { value: any; next: number } | null {
  const end = buffer.indexOf('\r\n', offset);
  if (end < 0) return null;
  const kind = String.fromCharCode(buffer[offset]);
  const line = buffer.toString('utf8', offset + 1, end);
  if (kind === '-') {
    const isPermissionDenied = /^(?:NOPERM\b|ERR (?:unknown|disabled|forbidden|not allowed|not permitted)\b|ERR .*command.*(?:disabled|not allowed|not permitted))/i.test(line);
    return { value: new PickupRuntimeError('command_rejected', isPermissionDenied), next: end + 2 };
  }
  if (kind === '+' || kind === ':') return { value: kind === ':' ? Number(line) : line, next: end + 2 };
  if (kind === '$') {
    const length = Number(line);
    if (length === -1) return { value: null, next: end + 2 };
    if (buffer.length < end + length + 4) return null;
    return { value: buffer.toString('utf8', end + 2, end + 2 + length), next: end + length + 4 };
  }
  if (kind === '*') {
    const values = []; let next = end + 2;
    for (let i = 0; i < Number(line); i++) {
      const item = parse(buffer, next);
      if (!item) return null;
      values.push(item.value); next = item.next;
    }
    return { value: values, next };
  }
  throw new PickupRuntimeError('protocol_error');
}

interface PendingCommand {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function encode(command: string[]): string {
  return `*${command.length}\r\n` + command.map(value => `$${Buffer.byteLength(value)}\r\n${value}\r\n`).join('');
}

class PickupConnection {
  private socket: net.Socket;
  private ready: Promise<void>;
  private pending: PendingCommand[] = [];
  private buffer = Buffer.alloc(0);
  private inFlight = 0;
  private closeReason: PickupFailure = 'disconnected';
  private checkingStorage?: Promise<void>;
  private ephemeralVerifiedUntil = 0;

  constructor(endpoint: string) {
    let url: URL;
    try { url = new URL(endpoint); }
    catch { throw new PickupRuntimeError('invalid_endpoint'); }
    if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') throw new PickupRuntimeError('invalid_endpoint');
    const options = { host: url.hostname, port: Number(url.port || 6379) };
    this.socket = url.protocol === 'rediss:' ? tls.connect({ ...options, servername: url.hostname }) : net.connect(options);
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.close('connect_timeout'), 8000);
      this.socket.once('close', () => {
        clearTimeout(timer);
        reject(new PickupRuntimeError(this.closeReason));
        this.failPending();
      });
      this.socket.once(url.protocol === 'rediss:' ? 'secureConnect' : 'connect', async () => {
        clearTimeout(timer);
        try {
          const password = url.password
            ? decodeURIComponent(url.password)
            : (process.env.PICKUP_REDIS_PASSWORD || undefined);
          if (password) {
            const auth = url.username ? ['AUTH', decodeURIComponent(url.username), password] : ['AUTH', password];
            await this.send(auth);
          }
          resolve();
        } catch (error) {
          const reason = error instanceof PickupRuntimeError && error.reason !== 'command_rejected'
            ? error.reason : 'authentication_failed';
          reject(new PickupRuntimeError(reason));
          if (!this.closed) this.close(reason);
        }
      });
    });
    this.socket.on('error', () => this.socket.destroy());
    this.socket.on('data', chunk => {
      this.buffer = Buffer.concat([this.buffer, typeof chunk === 'string' ? Buffer.from(chunk) : chunk]);
      try {
        while (this.pending.length) {
          const result = parse(this.buffer);
          if (!result) return;
          this.buffer = this.buffer.subarray(result.next);
          const request = this.pending.shift()!;
          clearTimeout(request.timer);
          if (result.value instanceof PickupRuntimeError) request.reject(result.value);
          else request.resolve(result.value);
        }
      } catch {
        this.close('protocol_error');
      }
    });
    this.socket.unref();
  }

  get closed(): boolean { return this.socket.destroyed; }

  close(reason: PickupFailure = 'disconnected'): void {
    this.closeReason = reason;
    this.socket.destroy();
  }

  private failPending(): void {
    for (const request of this.pending) {
      clearTimeout(request.timer);
      request.reject(new PickupRuntimeError(this.closeReason));
    }
    this.pending = [];
  }

  private send(command: string[]): Promise<unknown> {
    if (this.closed) return Promise.reject(new PickupRuntimeError(this.closeReason));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.close('command_timeout'), 8000);
      this.pending.push({ resolve, reject, timer });
      this.socket.write(encode(command));
    });
  }

  async command(args: string[]): Promise<any> {
    const command = ['CONFIG', 'EVAL', 'GET', 'INFO', 'MGET', 'SMEMBERS', 'SREM'].includes(args[0]) ? args[0] : 'other';
    if (this.inFlight >= 256) {
      metrics.counter('pickup_redis_failures_total', 'Private Redis command failures', { command, reason: 'queue_full' });
      throw new PickupRuntimeError('queue_full');
    }
    this.inFlight++;
    const waitingAt = performance.now();
    try {
      await this.ready;
      const sendingAt = performance.now();
      metrics.timer('pickup_redis_connection_wait_seconds', 'Private Redis wait to acquire a ready connection', sendingAt - waitingAt, { command });
      try {
        return await this.send(args);
      } finally {
        metrics.timer('pickup_redis_round_trip_seconds', 'Private Redis command round-trip time', performance.now() - sendingAt, { command });
      }
    } catch (error) {
      const reason = error instanceof PickupRuntimeError ? error.reason : 'protocol_error';
      metrics.counter('pickup_redis_failures_total', 'Private Redis command failures', { command, reason });
      throw error;
    } finally {
      this.inFlight--;
    }
  }

  assertEphemeral(): Promise<void> {
    if (Date.now() < this.ephemeralVerifiedUntil) {
      return Promise.resolve();
    }
    if (!this.checkingStorage) {
      this.checkingStorage = (async () => {
        try {
          const config: string[] = await this.command(['CONFIG', 'GET', 'save', 'appendonly']);
          const values = new Map<string, string>();
          for (let i = 0; i < config.length; i += 2) values.set(config[i], config[i + 1]);
          if (values.get('save') !== '' || values.get('appendonly') !== 'no') {
            metrics.counter('pickup_redis_failures_total', 'Private Redis command failures', { command: 'CONFIG', reason: 'persistent_storage' });
            throw new PickupRuntimeError('persistent_storage');
          }
        } catch (error) {
          // Managed Redis/Valkey (e.g. Render Key Value) restricts CONFIG GET via ACL.
          // Fall back to INFO persistence and still fail closed if AOF or RDB saves are active.
          if (!(error instanceof PickupRuntimeError && error.reason === 'command_rejected' && error.isPermissionDenied)) {
            throw error;
          }
          const info = await this.command(['INFO', 'persistence']);
          if (!isInfoPersistenceEphemeral(info)) {
            metrics.counter('pickup_redis_failures_total', 'Private Redis command failures', { command: 'INFO', reason: 'persistent_storage' });
            throw new PickupRuntimeError('persistent_storage');
          }
        }
        // Cache successful ephemeral verification for 60s per connection so morning
        // waiting-flag bursts do not issue redundant verification commands per student.
        this.ephemeralVerifiedUntil = Date.now() + 60_000;
      })().finally(() => { this.checkingStorage = undefined; });
    }
    return this.checkingStorage;
  }
}

let runtime: { endpoint: string; connection: PickupConnection } | undefined;

function getPickupConnection(): PickupConnection {
  const endpoint = process.env.PICKUP_REDIS_URL;
  if (!endpoint) throw new PickupRuntimeError('not_configured');
  if (!runtime || runtime.endpoint !== endpoint || runtime.connection.closed) {
    runtime?.connection.close();
    runtime = { endpoint, connection: new PickupConnection(endpoint) };
    metrics.counter('pickup_redis_connections_total', 'Private Redis connections created');
  }
  return runtime.connection;
}

export async function pickupCommand(args: string[]): Promise<any> {
  return getPickupConnection().command(args);
}

const key = (id: string) => `pickup:point:${id}`;
const index = (busId: string) => `pickup:bus:${busId}`;

export async function writeEphemeralPickupData(args: string[]): Promise<any> {
  const connection = getPickupConnection();
  await connection.assertEphemeral();
  return connection.command(args);
}

export async function putPickupPoint(point: PickupPoint): Promise<void> {
  await writeEphemeralPickupData(['EVAL', `
    redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
    redis.call('SADD', KEYS[2], ARGV[3])
    redis.call('EXPIRE', KEYS[2], ARGV[2])
    return 1`, '2', key(point.flagId), index(point.busId), JSON.stringify(point), String(PICKUP_TTL_SECONDS), point.flagId]);
}

export async function getPickupPoint(flagId: string): Promise<PickupPoint | null> {
  const raw = await pickupCommand(['GET', key(flagId)]);
  try {
    const point: PickupPoint | null = raw ? JSON.parse(raw) : null;
    return isValidPickupRecord(point, flagId) ? point : null;
  } catch {
    return null;
  }
}

export async function getPickupPointsForBus(busId: string): Promise<Map<string, PickupPoint>> {
  const result = new Map<string, PickupPoint>();
  const ids: string[] = (await pickupCommand(['SMEMBERS', index(busId)])) || [];
  if (!Array.isArray(ids) || ids.length === 0) return result;
  const staleIds: string[] = [];
  // Bound command size while sharing one round trip across each group of points.
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    const points: Array<string | null> = await pickupCommand(['MGET', ...batch.map(key)]);
    for (const [position, id] of batch.entries()) {
      try {
        const raw = points[position];
        const point: PickupPoint | null = raw ? JSON.parse(raw) : null;
        if (point?.busId === busId && isValidPickupRecord(point, id)) {
          result.set(id, point);
        } else {
          staleIds.push(id);
        }
      } catch {
        staleIds.push(id);
      }
    }
  }
  if (staleIds.length > 0) {
    await pickupCommand(['SREM', index(busId), ...staleIds]).catch(() => {});
  }
  return result;
}

export async function deletePickupPoint(busId: string, flagId: string): Promise<void> {
  await pickupCommand(['EVAL', "redis.call('DEL',KEYS[1]); redis.call('SREM',KEYS[2],ARGV[1]); return 1",
    '2', key(flagId), index(busId), flagId]);
}

export async function clearPickupPoints(busId: string, tripId: string): Promise<void> {
  await pickupCommand(['EVAL', `
    for _,id in ipairs(redis.call('SMEMBERS',KEYS[1])) do
      local k = 'pickup:point:' .. id
      local raw = redis.call('GET',k)
      local ok, point = false, nil
      if raw then ok, point = pcall(cjson.decode, raw) end
      if not raw or not ok or type(point) ~= 'table' or ARGV[1] == '' or point.tripId == ARGV[1] then
        redis.call('DEL',k); redis.call('SREM',KEYS[1],id)
      end
    end
    return 1`, '1', index(busId), tripId]);
}
