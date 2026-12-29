import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  trackStopDwell,
  getActiveDwellState,
  clearStopDwellState,
  flushStopDwellOnTripEnd,
  processWaitingFlagsOnGpsTick,
} from '../services/stop-dwell.service';

describe('Stop Dwell & Waiting Flag Hooks (Alpha V1 No-Op)', () => {
  const busId = 'bus_test_101';
  const tripId = 'trip_test_001';
  const driverId = 'driver_test_001';
  const routeId = 'route_1';

  beforeEach(() => {
    vi.clearAllMocks();
    clearStopDwellState(busId);
  });

  it('trackStopDwell is a safe zero-overhead no-op', async () => {
    await trackStopDwell({
      busId,
      tripId,
      driverId,
      routeId,
      lat: 26.1128,
      lng: 91.6876,
      speed: 0,
      timestamp: new Date(),
    });
    expect(getActiveDwellState(busId)).toBeUndefined();
  });

  it('processWaitingFlagsOnGpsTick is a safe no-op without route geometry', async () => {
    await expect(
      processWaitingFlagsOnGpsTick({
        busId,
        tripId,
        driverId,
        routeId,
        lat: 26.1128,
        lng: 91.6876,
        shift: 'Morning',
        accuracy: 10,
        capturedAtMs: Date.now(),
      })
    ).resolves.toBeUndefined();
  });

  it('flushStopDwellOnTripEnd and clearStopDwellState are safe no-ops', async () => {
    await expect(flushStopDwellOnTripEnd(busId)).resolves.toBeUndefined();
    expect(() => clearStopDwellState(busId)).not.toThrow();
  });
});
