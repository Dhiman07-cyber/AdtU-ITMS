import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { getSocketClientIp } from './client-ip';

function incoming(remoteAddress: string, headers: IncomingMessage['headers']): IncomingMessage {
  return { socket: { remoteAddress }, headers } as IncomingMessage;
}

describe('relay client address', () => {
  it('uses the actual peer for a direct connection', () => {
    const request = incoming('::ffff:127.0.0.2', { 'x-real-ip': '127.0.0.3' });
    expect(getSocketClientIp(request, '127.0.0.1')).toBe('127.0.0.2');
  });

  it('uses the single rewritten address from a configured proxy peer', () => {
    const request = incoming('::ffff:127.0.0.1', { 'x-real-ip': '192.0.2.14' });
    expect(getSocketClientIp(request, '127.0.0.1')).toBe('192.0.2.14');
  });

  it('falls back to the peer for a malformed proxy address', () => {
    const request = incoming('127.0.0.1', { 'x-real-ip': 'unknown' });
    expect(getSocketClientIp(request, '127.0.0.1')).toBe('127.0.0.1');
  });
});
