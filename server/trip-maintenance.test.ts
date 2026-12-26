import { afterEach, describe, expect, it, vi } from 'vitest';
import { startTripMaintenance, TRIP_MAINTENANCE_INTERVAL_MS } from './trip-maintenance';

const origin = 'http://nextjs:3000';
const secret = 'fixture-only';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('relay trip maintenance', () => {
  it('starts immediately and skips elapsed intervals while a request is in flight', async () => {
    vi.useFakeTimers();
    let finish!: (response: Response) => void;
    const request = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
      .mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', request);

    const stop = startTripMaintenance(origin, secret);
    expect(request).toHaveBeenCalledExactlyOnceWith(new URL('/api/cron/cleanup-stale-locks?scope=trip', origin),
      expect.objectContaining({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer fixture-only' } }));
    await vi.advanceTimersByTimeAsync(TRIP_MAINTENANCE_INTERVAL_MS);
    expect(request).toHaveBeenCalledTimes(1);
    finish(new Response(null, { status: 200 }));
    await vi.advanceTimersByTimeAsync(TRIP_MAINTENANCE_INTERVAL_MS);
    expect(request).toHaveBeenCalledTimes(2);
    stop?.();
    await vi.advanceTimersByTimeAsync(TRIP_MAINTENANCE_INTERVAL_MS);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('requires a configured cron secret and rejects non-HTTPS external origins', () => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    expect(startTripMaintenance(origin, '')).toBeUndefined();
    expect(startTripMaintenance('http://example.test', secret)).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });
});
