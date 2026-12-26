import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockFrom = vi.hoisted(() => vi.fn());
const mockEmitEvent = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock('@/lib/supabase-server', () => ({
  getSupabaseServer: vi.fn(() => ({ from: mockFrom })),
}));

vi.mock('@/domains/realtime/event-emitter', () => ({
  emitEvent: mockEmitEvent,
}));

vi.mock('@/domains/gps', () => ({
  clearHistory: vi.fn(),
  flushStopDwellOnTripEnd: vi.fn().mockResolvedValue(undefined),
  invalidateActiveTripCache: vi.fn(),
  clearStopDwellState: vi.fn(),
}));

vi.mock('@/domains/gps/services/gps-pipeline.service', () => ({
  clearInMemoryLastLocation: vi.fn(),
}));

vi.mock('@/domains/gps/services/gps-redis-guard', () => ({
  clearRedisActiveFlags: vi.fn().mockResolvedValue(undefined),
  clearRedisTripLock: vi.fn().mockResolvedValue(undefined),
  clearGpsState: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/services/trip-snapshot-cache', () => ({
  invalidateBusTripSnapshot: vi.fn(),
}));

vi.mock('@/lib/services/device-session-cache', () => ({
  invalidateCachedDeviceSession: vi.fn(),
}));

vi.mock('@/lib/services/location-write-throttle', () => ({
  clearTripBreadcrumbCache: vi.fn(),
}));

import { clearInMemoryLastLocation } from '@/domains/gps/services/gps-pipeline.service';
import { cleanupTrip } from '../services/trip-cleanup.service';

describe('cleanupTrip — committed flag removals', () => {
  const trip = { driverId: 'd1', busId: 'b1', tripId: 't1' };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('evicts the ended trip before broadcasting each committed removal', async () => {
    await cleanupTrip({
      ...trip,
      removedFlags: [
        { id: 'f1', student_uid: 's1', bus_id: 'b1' },
        { id: 'f2', student_uid: 's2', bus_id: 'b1' },
      ],
    });

    expect(clearInMemoryLastLocation).toHaveBeenCalledWith('b1', 't1');
    expect(vi.mocked(clearInMemoryLastLocation).mock.invocationCallOrder[0])
      .toBeLessThan(mockEmitEvent.mock.invocationCallOrder[0]);
    expect(mockEmitEvent.mock.calls.map(([channel, event, body]) => [channel, event, body.flagId])).toEqual([
      ['student_s1', 'waiting_flag_removed', 'f1'],
      ['waiting_flags_b1', 'waiting_flag_removed', 'f1'],
      ['student_s2', 'waiting_flag_removed', 'f2'],
      ['waiting_flags_b1', 'waiting_flag_removed', 'f2'],
    ]);
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it('leaves unrelated flags untouched and publishes nothing when none were removed', async () => {
    await cleanupTrip({ ...trip, removedFlags: [] });

    expect(clearInMemoryLastLocation).toHaveBeenCalledWith('b1', 't1');
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockEmitEvent).not.toHaveBeenCalled();
  });
});
