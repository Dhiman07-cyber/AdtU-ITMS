import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getSharedBusTripSnapshot, invalidateBusTripSnapshot } from '../trip-snapshot-cache';
import { getSupabaseServer } from '@/lib/supabase-server';

vi.mock('@/lib/supabase-server', () => ({
  getSupabaseServer: vi.fn(),
}));

describe('Optimization 1: getSharedBusTripSnapshot (Singleflight & Snapshot Cache)', () => {
  let queryCount = 0;
  const currentFix = {
    tripId: 'trip_100', lat: 26.1445, lng: 91.7362, speed: 35, heading: 90, accuracy: 10,
    timestamp: '2026-10-18T07:15:00.000Z',
  };
  let location: typeof currentFix;
  let pickupRows: Array<{ id: string; trip_id: string; student_uid: string; status: string; expires_at: string }>;
  let tripId: string | null;


  beforeEach(() => {
    queryCount = 0;
    location = { ...currentFix };
    invalidateBusTripSnapshot();
    vi.clearAllMocks();

    tripId = 'trip_100';
    pickupRows = [{
      id: 'flag_01', trip_id: 'trip_100', student_uid: 'student_99',
      status: 'waiting', expires_at: new Date(Date.now() + 60_000).toISOString(),
    }];
    const query = {
      select: vi.fn(() => query),
      in: vi.fn(() => query),
      order: vi.fn(() => query),
      limit: vi.fn(async () => {
        queryCount++;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return {
          data: [{
            trip_id: tripId, authority_trip_id: 'trip_100', authority_generation: 2, bus_id: 'bus_04',
            ownership_generation: tripId ? 2 : null, location: tripId ? location : null,
            driver_id: 'driver_01', route_id: 'route_1', shift: 'Morning', status: 'active',
            start_time: '2026-10-18T07:00:00.000Z', last_heartbeat: '2026-10-18T07:15:00.000Z',
            expires_at: new Date(Date.now() + 60_000).toISOString(), pickups: pickupRows,
          }],
          error: null,
        };
      }),
    };
    const mockSupabase = { from: vi.fn(() => query) };

    (getSupabaseServer as any).mockReturnValue(mockSupabase);
  });

  it('coalesces 60 concurrent requests for the same bus into one shared active-trip query', async () => {
    // 60 students on bus_04 requesting trip-status simultaneously
    const requests = Array.from({ length: 60 }, () => getSharedBusTripSnapshot('bus_04'));
    const results = await Promise.all(requests);

    expect(results).toHaveLength(60);
    expect(queryCount).toBe(1);

    for (const r of results) {
      expect(r.tripActive).toBe(true);
      expect(r.tripData?.tripId).toBe('trip_100');
      expect(r.tripData?.current_location?.lat).toBe(26.1445);
      expect(r.activeFlagsByStudentUid['student_99']).toBeDefined();
      expect(r.activeFlagsByStudentUid['student_99'].status).toBe('waiting');
    }
  });

  it('serves sequential requests within 3000ms TTL directly from memory without querying database', async () => {
    const first = await getSharedBusTripSnapshot('bus_04');
    expect(queryCount).toBe(1);
    expect(first.tripActive).toBe(true);

    const second = await getSharedBusTripSnapshot('bus_04');
    expect(queryCount).toBe(1); // 0 additional DB queries
    expect(second.tripData?.tripId).toBe('trip_100');
  });

  it('coalesces both spellings of the bus ID', async () => {
    await Promise.all([getSharedBusTripSnapshot('04'), getSharedBusTripSnapshot('bus_04')]);
    expect(queryCount).toBe(1);
  });

  it('preserves the case of the stored bus identifier in the lookup', async () => {
    const db = getSupabaseServer();
    const query = vi.mocked(db.from).mock.results.at(-1)?.value ?? db.from('bus_recovery_snapshots');
    await getSharedBusTripSnapshot('STAGING-BUS-001');
    expect(query.in).toHaveBeenCalledWith('bus_id', ['STAGING-BUS-001', 'bus_STAGING-BUS-001']);
  });

  it('keeps a previous shift location out of a newly active trip', async () => {
    location.timestamp = '2026-10-18T06:59:00.000Z';
    const snapshot = await getSharedBusTripSnapshot('04');
    expect(snapshot.tripActive).toBe(true);
    expect(snapshot.tripData?.current_location).toBeNull();
  });

  it('propagates a trip lookup failure and retries on the next request', async () => {
    const db = getSupabaseServer();
    vi.mocked(db.from).mockReturnValueOnce({
      select: () => ({ in: () => ({ order: () => ({
        limit: () => Promise.resolve({ data: null, error: { message: 'offline' } }),
      }) }) }),
    } as any);
    await expect(getSharedBusTripSnapshot('04')).rejects.toThrow('unavailable');
    expect((await getSharedBusTripSnapshot('04')).tripActive).toBe(true);
  });

  it('prevents an invalidated in-flight read from repopulating the cache', async () => {
    const first = getSharedBusTripSnapshot('bus_04');
    invalidateBusTripSnapshot('04');
    await first;
    await getSharedBusTripSnapshot('bus_04');
    expect(queryCount).toBe(2);
  });

  it('immediately queries database after invalidateBusTripSnapshot is called', async () => {
    await getSharedBusTripSnapshot('bus_04');
    expect(queryCount).toBe(1);

    invalidateBusTripSnapshot('bus_04');

    await getSharedBusTripSnapshot('bus_04');
    expect(queryCount).toBe(2);
  });
  it('excludes a previous trip GPS packet even with a recent timestamp', async () => {
    location.tripId = 'old-trip';
    expect((await getSharedBusTripSnapshot('04')).tripData?.current_location).toBeNull();
  });

  it('excludes earlier-trip and malformed-expiry pickup flags', async () => {
    pickupRows = [
      { id: 'old', trip_id: 'old-trip', student_uid: 'student_old', status: 'waiting', expires_at: new Date(Date.now() + 60000).toISOString() },
      { id: 'bad', trip_id: 'trip_100', student_uid: 'student_bad', status: 'waiting', expires_at: 'invalid' },
    ];
    expect((await getSharedBusTripSnapshot('04')).activeFlagsByStudentUid).toEqual({});
    expect(getSupabaseServer().from).toHaveBeenCalledExactlyOnceWith('bus_recovery_snapshots');
  });

  it('recovers a boarded request without presenting it as an active pickup', async () => {
    pickupRows[0].status = 'boarded';
    const snapshot = await getSharedBusTripSnapshot('04');
    expect(snapshot.activeFlagsByStudentUid).toEqual({});
    expect(snapshot.latestPickupByStudentUid.student_99).toMatchObject({ id: 'flag_01', status: 'boarded' });
  });

  it('returns the last known generation when there is no active trip', async () => {
    tripId = null;
    expect(await getSharedBusTripSnapshot('04')).toMatchObject({
      tripActive: false, tripData: null, authorityGeneration: 2, authorityTripId: 'trip_100',
    });
  });
});
