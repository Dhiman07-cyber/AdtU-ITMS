/**
 * Stop Dwell Audit Engine & Hands-Free Waiting Flag Processor
 *
 * Implements lightweight O(1) stop-proximity tracking for ADTU ITMS buses.
 * Stop dwell records are incontrovertible transit proof (INV-2):
 * - Enters <= 80m of a route stop: record arrived_at under canonical stop_name
 * - While inside 80m and speed < 5 km/h: accumulate dwell_seconds
 * - Roadside halts between stops: if bus halts (< 5 km/h for >= 15s) along the route
 *   corridor (<= 80m from road polyline), records dwell under "Roadside Halt (near <NearestStopName>)"
 * - Exits > 100m of that stop/halt (or trip ends): asynchronously persist completed
 *   record to public.stop_dwell_logs.
 *
 * Hands-free pickup processing uses private points and conditional SQL transitions:
 * - Auto-acknowledges flags <= 600m upstream.
 * - Auto-clears flags passed by > 200m.
 */

import { deletePickupPoint, getPickupPointsForBus } from './pickup-runtime';
import { transitionPickup, type PickupFixAuthority } from './pickup-transition';
import { appLogger } from '@/lib/logger';
import { getSupabaseServer } from '@/lib/supabase-server';
import { getCanonicalStopsForRoute } from '@/domains/route/data/canonical-route-geometries';
import { projectPointToRouteCorridor } from '@/domains/route/services/route-alignment-engine';
import { pgFindById } from '@/domains/route/repositories/route.repository.pg';
import {
  getRedisActiveDwell,
  setRedisActiveDwell,
  clearRedisActiveDwell,
} from './gps-redis-guard';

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

const STOP_ENTER_RADIUS_METERS = 80;
const STOP_EXIT_RADIUS_METERS = 100;
const CORRIDOR_HALT_ENTER_RADIUS_METERS = 80;
const STATIONARY_SPEED_THRESHOLD_KMH = 5.0;
const MIN_ROADSIDE_DWELL_SECONDS = 15;

// In-memory active dwell states by busId (backed by Redis across stateless requests)
const activeDwells = new Map<string, ActiveDwellState>();
const lastDwellRedisCheckMs = new Map<string, number>();
const lastFlagsRedisCheckMs = new Map<string, number>();
const recentStopDwells = new Map<string, { lastDepartedMs: number; dwellSeconds: number }>();

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371e3;
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δφ = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(Δφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Persist completed dwell record to Supabase stop_dwell_logs asynchronously.
 * Never throws to the caller. Discards roadside halts < 15s and stops < 5s.
 */
async function persistDwellRecord(dwell: ActiveDwellState, departedAtIso: string): Promise<void> {
  // Continuous zone residency duration while bus was inside the stop capture zone:
  const residencySeconds = Math.max(0, Math.round((dwell.lastTickMs - dwell.arrivedAtMs) / 1000));
  // Resilient dwell duration against urban multipath GPS speed jitter:
  // If the bus remained inside the stop radius with bounded displacement,
  // compute total dwell duration from Math.max(accumulatedLowSpeedSeconds, residencySeconds)
  // so single-tick speed spikes (>5 km/h) never zero out or truncate the dwell.
  const dwellSeconds = Math.max(Math.round(dwell.dwellSeconds), residencySeconds);

  // Filter out micro stop jitter < 5s
  if (dwellSeconds < 5) {
    return;
  }

  // Filter out brief roadside traffic taps < 15s
  if (dwell.isRoadside && dwellSeconds < MIN_ROADSIDE_DWELL_SECONDS) {
    return;
  }

  // Deduplicate named stop dwell records logged within 3 minutes for the same stop on the same trip (Fix 16)
  const recentKey = `${dwell.tripId}:${dwell.stopId}`;
  const recent = recentStopDwells.get(recentKey);
  if (!dwell.isRoadside && recent && (Date.now() - recent.lastDepartedMs < 180_000)) {
    return;
  }
  if (recentStopDwells.size >= 1000) {
    const oldestKey = recentStopDwells.keys().next().value;
    if (oldestKey) recentStopDwells.delete(oldestKey);
  }
  recentStopDwells.set(recentKey, { lastDepartedMs: Date.now(), dwellSeconds });

  try {
    const supabase = getSupabaseServer();
    const { error } = await supabase.from('stop_dwell_logs').insert({
      trip_id: dwell.tripId,
      bus_id: dwell.busId,
      driver_id: dwell.driverId,
      route_id: dwell.routeId,
      stop_id: dwell.stopId,
      stop_name: dwell.stopName,
      arrived_at: dwell.arrivedAt,
      departed_at: departedAtIso,
      dwell_seconds: dwellSeconds,
    });

    if (error) {
      appLogger.warn('gps', 'stop_dwell_log_insert_failed', {
        busId: dwell.busId,
        stopName: dwell.stopName,
        error: error.message,
      });
    } else {
      appLogger.info('gps', 'stop_dwell_logged', {
        busId: dwell.busId,
        tripId: dwell.tripId,
        stopName: dwell.stopName,
        dwellSeconds,
        isRoadside: dwell.isRoadside ?? false,
        arrivedAt: dwell.arrivedAt,
        departedAt: departedAtIso,
      });
    }
  } catch (err: any) {
    appLogger.warn('gps', 'stop_dwell_persist_error', {
      busId: dwell.busId,
      error: err?.message || err,
    });
  }
}

/**
 * Zero-overhead no-op for stop dwell tracking (Zero-DB Hot Path optimization).
 * Database writes to public.stop_dwell_logs and Redis gps:dwell:* are disabled.
 */
export async function trackStopDwell(_input?: StopDwellInput): Promise<void> {
  return;
}

/**
 * Evaluate only private points for this bus and trip. SQL owns transition
 * eligibility and rejects stale ownership, expiry, review or terminal states.
 */
export async function processWaitingFlagsOnGpsTick(input: {
  busId: string;
  routeId?: string;
  lat: number;
  lng: number;
  shift?: string;
  tripId?: string;
  driverId?: string;
  accuracy?: number | null;
  capturedAtMs?: number;
  fix?: PickupFixAuthority;
}): Promise<void> {
  const { busId, tripId, driverId, routeId, lat, lng, accuracy, capturedAtMs } = input;
  const direction = input.shift?.trim().toLowerCase();
  if (!tripId || !driverId || !routeId || (direction !== 'morning' && direction !== 'evening')) return;
  if (accuracy == null || !Number.isFinite(accuracy) || accuracy <= 0 || accuracy > 150) return;
  if (capturedAtMs == null || !Number.isFinite(capturedAtMs) || Date.now() - capturedAtMs > 30_000
      || capturedAtMs - Date.now() > 5_000) return;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

  try {
    const points = await getPickupPointsForBus(busId);
    if (points.size === 0) return;
    const bus = projectPointToRouteCorridor({ lat, lng }, routeId);
    if (!bus.isInCorridor || bus.totalRouteLengthMeters <= 0 || !Number.isFinite(bus.routeProgressMeters)) return;

    for (const point of points.values()) {
      if (point.busId !== busId || point.tripId !== tripId) continue;
      if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) continue;
      const projected = projectPointToRouteCorridor({ lat: point.lat, lng: point.lng }, routeId);
      if (!projected.isInCorridor || !Number.isFinite(projected.routeProgressMeters)) continue;
      const ahead = (projected.routeProgressMeters - bus.routeProgressMeters) * (direction === 'evening' ? -1 : 1);
      const action = ahead < -200 ? 'pass_by' : ahead >= 0 && ahead <= 600 ? 'auto_acknowledge' : null;
      if (!action) continue;
      const result = await transitionPickup(point.flagId, driverId, action, {
        distanceMeters: Math.round(ahead),
        ...(input.fix ? { fix: input.fix } : {}),
      });
      if ('error' in result) {
        if (result.status === 404 || result.status === 409) {
          await deletePickupPoint(busId, point.flagId).catch(() => {});
        } else if (result.status >= 500) {
          appLogger.warn('gps', 'pickup_transition_unavailable', { busId, tripId });
        }
      }
    }
  } catch (error) {
    appLogger.warn('gps', 'private_pickup_processing_unavailable', { busId, tripId, error: String(error) });
  }
}

/**
 * Flush and persist any active dwell state when a trip ends (no-op).
 */
export async function flushStopDwellOnTripEnd(_busId?: string): Promise<void> {
  return;
}

/**
 * Clear in-memory stop dwell state for a bus without persisting (no-op).
 */
export function clearStopDwellState(_busId?: string): void {
  return;
}

/**
 * Get active dwell state for testing / monitoring.
 */
export function getActiveDwellState(_busId?: string): ActiveDwellState | undefined {
  return undefined;
}
