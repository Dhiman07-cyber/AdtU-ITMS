/**
 * Stop Dwell & Waiting Flag Hook Stubs (Alpha V1)
 *
 * Predefined static route geometry, route-corridor projection, and
 * automated pickup acknowledge/pass-by have been removed for Alpha V1.
 * Drivers handle waiting requests directly from the driver live screen.
 * Exports are preserved as zero-overhead no-ops to keep GPS pipeline
 * and trip-cleanup callers intact.
 */

export interface ActiveDwellState {
  busId: string;
  tripId: string;
  driverId: string;
  routeId: string;
  stopId: string;
  stopName: string;
  stopLat: number;
  stopLng: number;
  arrivedAt: string;
  arrivedAtMs: number;
  lastTickMs: number;
  dwellSeconds: number;
  isRoadside?: boolean;
  lastRedisWriteMs?: number;
}

export interface StopDwellInput {
  busId: string;
  tripId: string;
  driverId: string;
  routeId?: string;
  lat: number;
  lng: number;
  speed: number | null;
  timestamp: Date;
}

export async function trackStopDwell(_input?: StopDwellInput): Promise<void> {
  return;
}

export async function processWaitingFlagsOnGpsTick(_input: {
  busId: string;
  routeId?: string;
  lat: number;
  lng: number;
  shift?: string;
  tripId?: string;
  driverId?: string;
  accuracy?: number | null;
  capturedAtMs?: number;
  fix?: {
    tripId: string;
    deviceId: string;
    ownershipGeneration: number;
    timestamp: string;
  };
}): Promise<void> {
  return;
}

export async function flushStopDwellOnTripEnd(_busId?: string): Promise<void> {
  return;
}

export function clearStopDwellState(_busId?: string): void {
  return;
}

export function getActiveDwellState(_busId?: string): ActiveDwellState | undefined {
  return undefined;
}
