import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  trackStopDwell,
  getActiveDwellState,
  clearStopDwellState,
  flushStopDwellOnTripEnd,
  processWaitingFlagsOnGpsTick,
} from '../services/stop-dwell.service';
import { enrichRouteStops } from '@/domains/route/data/canonical-route-geometries';
import { getPickupPointsForBus } from '../services/pickup-runtime';
import { transitionPickup } from '../services/pickup-transition';

vi.mock('../services/pickup-runtime', () => ({ getPickupPointsForBus: vi.fn() }));
vi.mock('../services/pickup-transition', () => ({ transitionPickup: vi.fn() }));
vi.mock('@/domains/route/services/route-alignment-engine', () => ({
  projectPointToRouteCorridor: ({ lat }: { lat: number }) => ({
    routeProgressMeters: Math.round((lat - 26) * 1000),
    totalRouteLengthMeters: 2000,
    isInCorridor: lat > 26 && lat < 28,
  }),
}));

// Mock Supabase
const mockInsert = vi.fn().mockResolvedValue({ error: null });
const mockUpdate = vi.fn().mockReturnValue({
  eq: vi.fn().mockResolvedValue({ error: null }),
});
const mockSelectIn = vi.fn().mockResolvedValue({ data: [], error: null });
const mockSelectEq = vi.fn().mockReturnValue({
  in: mockSelectIn,
  maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
});
const mockSelect = vi.fn().mockReturnValue({
  eq: mockSelectEq,
});
const mockFrom = vi.fn().mockReturnValue({
  insert: mockInsert,
  update: mockUpdate,
  select: mockSelect,
});

vi.mock('@/lib/supabase-server', () => ({
  getSupabaseServer: () => ({
    from: mockFrom,
  }),
}));

// Mock realtime event emitter
const mockEmitEvent = vi.fn().mockResolvedValue(undefined);
vi.mock('@/domains/realtime/event-emitter', () => ({
  emitEvent: (...args: any[]) => mockEmitEvent(...args),
}));

// Mock logger
vi.mock('@/lib/logger', () => ({
  appLogger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

describe('Stop Dwell Audit Service & Hands-Free Waiting Flag Engine', () => {
  const busId = 'bus_test_101';
  const tripId = 'trip_test_001';
  const driverId = 'driver_test_001';
  const routeId = 'route_1';

  // Verified Boragaon coordinates on route_1: lat: 26.1128, lng: 91.6876
  const boragaonLat = 26.1128;
  const boragaonLng = 91.6876;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSelectIn.mockResolvedValue({ data: [], error: null });
    clearStopDwellState(busId);
    vi.mocked(getPickupPointsForBus).mockResolvedValue(new Map());
    vi.mocked(transitionPickup).mockResolvedValue({ error: 'Fixture transition already applied', status: 409 });
  });

  it('executes zero-overhead no-op on canonical stop entry (Zero-DB Hot Path)', async () => {
    const startTime = new Date('2026-10-17T10:00:00.000Z');

    // Exactly at Boragaon
    await trackStopDwell({
      busId,
      tripId,
      driverId,
      routeId,
      lat: boragaonLat,
      lng: boragaonLng,
      speed: 0,
      timestamp: startTime,
    });

    const active = getActiveDwellState(busId);
    expect(active).toBeUndefined();
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('accumulates zero overhead and performs zero DB writes while stationary', async () => {
    const t0 = new Date('2026-10-17T10:00:00.000Z');
    const t1 = new Date('2026-10-17T10:00:15.000Z'); // 15s later

    await trackStopDwell({
      busId,
      tripId,
      driverId,
      routeId,
      lat: boragaonLat,
      lng: boragaonLng,
      speed: 0,
      timestamp: t0,
    });

    await trackStopDwell({
      busId,
      tripId,
      driverId,
      routeId,
      lat: boragaonLat + 0.0001,
      lng: boragaonLng,
      speed: 2.5,
      timestamp: t1,
    });

    const active = getActiveDwellState(busId);
    expect(active).toBeUndefined();
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('executes zero-overhead no-op for roadside halts along corridor without DB writes', async () => {
    const corridorLat = 26.1125;
    const corridorLng = 91.6987;

    const t0 = new Date('2026-10-17T10:00:00.000Z');
    const t1 = new Date('2026-10-17T10:00:20.000Z');

    await trackStopDwell({
      busId,
      tripId,
      driverId,
      routeId,
      lat: corridorLat,
      lng: corridorLng,
      speed: 0,
      timestamp: t0,
    });

    await trackStopDwell({
      busId,
      tripId,
      driverId,
      routeId,
      lat: corridorLat,
      lng: corridorLng,
      speed: 1.0,
      timestamp: t1,
    });

    expect(getActiveDwellState(busId)).toBeUndefined();
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('flushStopDwellOnTripEnd and clearStopDwellState are zero-overhead no-ops', async () => {
    await flushStopDwellOnTripEnd(busId);
    clearStopDwellState(busId);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('enriches non-empty DB stops missing lat/lng from canonical geometry dictionary', () => {
    const rawDbStops = [
      { name: 'Boragaon', stopId: 'stop_bora', sequence: 1 },
      { name: 'Garchuk', stopId: 'stop_gar', sequence: 2 },
      { name: 'Beltola Tiniali', stopId: 'stop_bel', sequence: 6 },
    ];

    const enriched = enrichRouteStops('route_1', rawDbStops);

    expect(enriched).toHaveLength(3);
    expect(enriched[0].lat).toBe(26.1128);
    expect(enriched[0].lng).toBe(91.6876);
    expect(enriched[1].lat).toBe(26.1122);
    expect(enriched[1].lng).toBe(91.7098);
    expect(enriched[2].lat).toBe(26.1241);
    expect(enriched[2].lng).toBe(91.7994);
  });

  function fix(lat: number, shift = 'Morning') {
    return { busId, tripId, driverId, routeId, lat, lng: boragaonLng, shift, accuracy: 10, capturedAtMs: Date.now() };
  }

  function pickup(lat: number, pointTrip = tripId) {
    return { flagId: 'flag-1', busId, tripId: pointTrip, studentUid: 'student-1', lat, lng: boragaonLng };
  }

  it.each([
    ['Morning', 26.5, 26.85, 'auto_acknowledge', 350],
    ['Morning', 27.3, 26.85, 'pass_by', -450],
    ['Evening', 26.85, 26.5, 'auto_acknowledge', 350],
    ['Evening', 26.5, 26.85, 'pass_by', -350],
  ] as const)('uses private coordinates for %s progress (%s, %s)', async (shift, busLat, pointLat, action, distance) => {
    const point = pickup(pointLat);
    vi.mocked(getPickupPointsForBus).mockResolvedValue(new Map([[point.flagId, point]]));
    await processWaitingFlagsOnGpsTick(fix(busLat, shift));
    expect(getPickupPointsForBus).toHaveBeenCalledExactlyOnceWith(busId);
    expect(transitionPickup).toHaveBeenCalledExactlyOnceWith(point.flagId, driverId, action, { distanceMeters: distance });
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it('does not hydrate private coordinates from SQL after Redis is empty', async () => {
    await processWaitingFlagsOnGpsTick(fix(26.5));
    expect(transitionPickup).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
    const nextPoint = pickup(26.85);
    vi.mocked(getPickupPointsForBus).mockResolvedValue(new Map([[nextPoint.flagId, nextPoint]]));
    await processWaitingFlagsOnGpsTick(fix(26.5));
    expect(transitionPickup).toHaveBeenCalledOnce();
  });

  it('ignores previous-trip points and unavailable geometry', async () => {
    const previous = pickup(26.9, 'previous-trip');
    const invalid = { ...pickup(0), flagId: 'bad-point', lng: 0 };
    vi.mocked(getPickupPointsForBus).mockResolvedValue(new Map([[previous.flagId, previous], [invalid.flagId, invalid]]));
    await processWaitingFlagsOnGpsTick(fix(26.5));
    expect(transitionPickup).not.toHaveBeenCalled();
  });

  it('skips automation without a fresh, accurate GPS fix and known direction', async () => {
    await processWaitingFlagsOnGpsTick({ ...fix(26.5), accuracy: null });
    await processWaitingFlagsOnGpsTick({ ...fix(26.5), capturedAtMs: Date.now() - 60_000 });
    await processWaitingFlagsOnGpsTick(fix(26.5, 'Both'));
    expect(getPickupPointsForBus).not.toHaveBeenCalled();
    expect(transitionPickup).not.toHaveBeenCalled();
  });

  it('stationary dwell resilience: executes zero-overhead no-op without DB writes', async () => {
    const t0 = new Date('2026-10-17T10:00:00.000Z');
    const t1 = new Date('2026-10-17T10:00:10.000Z');
    const t2 = new Date('2026-10-17T10:00:25.000Z');
    const t3 = new Date('2026-10-17T10:00:40.000Z');

    await trackStopDwell({
      busId,
      tripId,
      driverId,
      routeId,
      lat: boragaonLat,
      lng: boragaonLng,
      speed: 0,
      timestamp: t0,
    });

    await trackStopDwell({
      busId,
      tripId,
      driverId,
      routeId,
      lat: boragaonLat + 0.0001,
      lng: boragaonLng,
      speed: 8.5,
      timestamp: t1,
    });

    await trackStopDwell({
      busId,
      tripId,
      driverId,
      routeId,
      lat: boragaonLat + 0.00015,
      lng: boragaonLng,
      speed: 6.2,
      timestamp: t2,
    });

    await trackStopDwell({
      busId,
      tripId,
      driverId,
      routeId,
      lat: boragaonLat + 0.005,
      lng: boragaonLng,
      speed: 35.0,
      timestamp: t3,
    });

    expect(mockInsert).not.toHaveBeenCalled();
  });
});

