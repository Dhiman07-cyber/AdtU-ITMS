import { beforeEach, describe, expect, it, vi } from 'vitest';
import { recoverPickupPoint } from '../services/recover-pickup-point';

const mocks = vi.hoisted(() => ({ getPoint: vi.fn(), publish: vi.fn(), invalidate: vi.fn() }));
vi.mock('../services/pickup-runtime', () => ({ getPickupPoint: mocks.getPoint }));
vi.mock('@/domains/realtime/event-emitter', () => ({ emitEvent: mocks.publish }));
vi.mock('@/lib/services/trip-snapshot-cache', () => ({ invalidateBusTripSnapshot: mocks.invalidate }));

const flag = { id: 'flag-fixture', bus_id: 'bus-fixture', trip_id: 'trip-fixture', student_uid: 'student-fixture' };

function database(data: { id: string } | null, error: Error | null = null) {
  const query = {
    update: vi.fn(() => query),
    eq: vi.fn(() => query),
    in: vi.fn(() => query),
    select: vi.fn(() => query),
    maybeSingle: vi.fn().mockResolvedValue({ data, error }),
  };
  const db = { from: vi.fn(() => query) };
  return { db: db as unknown as Parameters<typeof recoverPickupPoint>[0], query };
}

describe('pickup point recovery', () => {
  beforeEach(() => vi.resetAllMocks());

  it('expires a confirmed missing point with the exact flag scope before notifying', async () => {
    mocks.getPoint.mockResolvedValue(null);
    const { db, query } = database({ id: flag.id });
    await expect(recoverPickupPoint(db, flag)).resolves.toBeNull();
    expect(query.update).toHaveBeenCalledWith({ status: 'expired' });
    expect(query.eq.mock.calls).toEqual([
      ['id', flag.id], ['trip_id', flag.trip_id], ['bus_id', flag.bus_id], ['student_uid', flag.student_uid],
    ]);
    expect(mocks.publish.mock.calls[0][2]).toMatchObject({ flagId: flag.id, tripId: flag.trip_id, reason: 'expired' });
    expect(query.maybeSingle.mock.invocationCallOrder[0]).toBeLessThan(mocks.publish.mock.invocationCallOrder[0]);
  });

  it('preserves the active request during a Redis outage', async () => {
    mocks.getPoint.mockRejectedValue(new Error('private Redis unreachable'));
    const { db, query } = database({ id: flag.id });
    await expect(recoverPickupPoint(db, flag)).rejects.toThrow('private Redis unreachable');
    expect(query.update).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it('suppresses a duplicate expiry event when a competing transition already won', async () => {
    mocks.getPoint.mockResolvedValue(null);
    await expect(recoverPickupPoint(database(null).db, flag)).resolves.toBeNull();
    expect(mocks.publish).not.toHaveBeenCalled();
  });
});
