import { beforeEach, describe, expect, it } from 'vitest';
import { allowSocketHandshake, checkRateLimit, clearAllRateLimits } from './rate-limiter';

beforeEach(clearAllRateLimits);

describe('shared-address websocket budgets', () => {
  it('admits verified subscription traffic for a whole campus while preserving user and socket limits', () => {
    const ip = '127.0.0.1';
    for (let i = 0; i < 550; i++) {
      expect(allowSocketHandshake(ip)).toBe(true);
      for (const type of ['presence', 'subscribe', 'subscribe', 'subscribe', 'pong']) {
        expect(checkRateLimit(ip, `rider-${i}`, `socket-${i}`, type)).toEqual([]);
      }
    }
    for (let i = 5; i < 60; i++) expect(checkRateLimit(ip, 'rider-0', 'socket-0', 'pong')).toEqual([]);
    expect(checkRateLimit(ip, 'rider-0', 'socket-0', 'pong')).toContain('socket');
  });

  it('retains coarse limits before authentication and for other frames', () => {
    const ip = '127.0.0.1';
    for (let i = 0; i < 600; i++) expect(allowSocketHandshake(ip)).toBe(true);
    expect(allowSocketHandshake(ip)).toBe(false);
    for (let i = 0; i < 100; i++) expect(checkRateLimit(ip, `rider-${i}`, `socket-${i}`, 'location_update')).toEqual([]);
    expect(checkRateLimit(ip, 'last-rider', 'last-socket', 'location_update')).toContain('ip');
  });
});
