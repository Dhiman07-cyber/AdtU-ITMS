import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { isInfoPersistenceEphemeral, PickupRuntimeError, putPickupPoint } from '../services/pickup-runtime';

const RENDER_EPHEMERAL_INFO = [
  '# Persistence',
  'loading:0',
  'rdb_changes_since_last_save:563',
  'rdb_bgsave_in_progress:0',
  'rdb_last_save_time:1796617477',
  'rdb_last_bgsave_status:ok',
  'rdb_last_bgsave_time_sec:-1',
  'rdb_saves:0',
  'aof_enabled:0',
  '',
].join('\r\n');

function parseRespCommand(buf: Buffer): { args: string[]; rest: Buffer } | null {
  if (!buf.length || buf[0] !== 0x2a /* '*' */) return null;
  const firstEnd = buf.indexOf('\r\n');
  if (firstEnd < 0) return null;
  const count = Number(buf.subarray(1, firstEnd).toString('utf8'));
  let offset = firstEnd + 2;
  const args: string[] = [];
  for (let i = 0; i < count; i++) {
    if (offset >= buf.length || buf[offset] !== 0x24 /* '$' */) return null;
    const lenEnd = buf.indexOf('\r\n', offset);
    if (lenEnd < 0) return null;
    const len = Number(buf.subarray(offset + 1, lenEnd).toString('utf8'));
    const start = lenEnd + 2;
    const end = start + len;
    if (buf.length < end + 2) return null;
    args.push(buf.subarray(start, end).toString('utf8'));
    offset = end + 2;
  }
  return { args, rest: Buffer.from(buf.subarray(offset)) };
}

function startMockRedis(handler: (args: string[]) => string): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      let buf: Buffer = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, typeof chunk === 'string' ? Buffer.from(chunk) : chunk]);
        while (true) {
          const parsed = parseRespCommand(buf);
          if (!parsed) return;
          buf = parsed.rest;
          socket.write(handler(parsed.args));
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({
        url: `redis://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise((r) => {
            for (const s of sockets) s.destroy();
            server.close(() => r());
          }),
      });
    });
  });
}

describe('pickup-runtime ephemeral persistence verification', () => {
  const originalUrl = process.env.PICKUP_REDIS_URL;
  let server: { url: string; close: () => Promise<void> } | undefined;

  afterEach(async () => {
    process.env.PICKUP_REDIS_URL = originalUrl;
    if (server) {
      await server.close();
      server = undefined;
    }
  });

  it('validates INFO persistence strictly', () => {
    expect(isInfoPersistenceEphemeral(RENDER_EPHEMERAL_INFO)).toBe(true);
    expect(isInfoPersistenceEphemeral(RENDER_EPHEMERAL_INFO.replace('aof_enabled:0', 'aof_enabled:1'))).toBe(false);
    expect(isInfoPersistenceEphemeral(RENDER_EPHEMERAL_INFO.replace('rdb_saves:0', 'rdb_saves:1'))).toBe(false);
    expect(isInfoPersistenceEphemeral(RENDER_EPHEMERAL_INFO.replace('rdb_last_bgsave_time_sec:-1', 'rdb_last_bgsave_time_sec:2'))).toBe(false);
    expect(isInfoPersistenceEphemeral(RENDER_EPHEMERAL_INFO.replace('rdb_bgsave_in_progress:0', 'rdb_bgsave_in_progress:1'))).toBe(false);
    expect(isInfoPersistenceEphemeral('# Persistence\r\nloading:0\r\n')).toBe(false);
  });

  it('allows writes when CONFIG GET is blocked with NOPERM and INFO persistence proves ephemeral', async () => {
    server = await startMockRedis((args) => {
      if (args[0] === 'CONFIG') return "-NOPERM User default has no permissions to run the 'config|get' command\r\n";
      if (args[0] === 'INFO') return `$${Buffer.byteLength(RENDER_EPHEMERAL_INFO)}\r\n${RENDER_EPHEMERAL_INFO}\r\n`;
      if (args[0] === 'EVAL') return ':1\r\n';
      return '+OK\r\n';
    });
    process.env.PICKUP_REDIS_URL = server.url;

    await expect(
      putPickupPoint({
        flagId: 'flag-1',
        tripId: 'trip-1',
        busId: 'bus_6',
        studentUid: 'stu-1',
        lat: 26.15,
        lng: 91.77,
      })
    ).resolves.toBeUndefined();
  });

  it('rejects writes when CONFIG GET is blocked with NOPERM and INFO persistence reports AOF enabled', async () => {
    const persistentInfo = RENDER_EPHEMERAL_INFO.replace('aof_enabled:0', 'aof_enabled:1');
    server = await startMockRedis((args) => {
      if (args[0] === 'CONFIG') return "-NOPERM User default has no permissions to run the 'config|get' command\r\n";
      if (args[0] === 'INFO') return `$${Buffer.byteLength(persistentInfo)}\r\n${persistentInfo}\r\n`;
      return ':1\r\n';
    });
    process.env.PICKUP_REDIS_URL = server.url;

    await expect(
      putPickupPoint({
        flagId: 'flag-2',
        tripId: 'trip-1',
        busId: 'bus_6',
        studentUid: 'stu-1',
        lat: 26.15,
        lng: 91.77,
      })
    ).rejects.toSatisfy((err: unknown) => err instanceof PickupRuntimeError && err.reason === 'persistent_storage');
  });

  it('still rejects writes when CONFIG GET succeeds and reports persistent settings', async () => {
    server = await startMockRedis((args) => {
      if (args[0] === 'CONFIG') {
        return '*4\r\n$4\r\nsave\r\n$6\r\n3600 1\r\n$10\r\nappendonly\r\n$2\r\nno\r\n';
      }
      return ':1\r\n';
    });
    process.env.PICKUP_REDIS_URL = server.url;

    await expect(
      putPickupPoint({
        flagId: 'flag-3',
        tripId: 'trip-1',
        busId: 'bus_6',
        studentUid: 'stu-1',
        lat: 26.15,
        lng: 91.77,
      })
    ).rejects.toSatisfy((err: unknown) => err instanceof PickupRuntimeError && err.reason === 'persistent_storage');
  });
});
