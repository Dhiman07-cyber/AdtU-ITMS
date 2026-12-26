/**
 * Singleflight Request Coalescing & Shared Bus Snapshot Cache
 *
 * Prevents "Thundering Herd" query storms on Supabase PostgreSQL when multiple students
 * on the same bus (or students during reconnect blips) query /api/student/trip-status simultaneously.
 *
 * Invariants:
 * - In-flight Promise deduplication (Singleflight): If 60 students query bus_04 within the same
 *   execution window, only ONE Supabase query executes. All 60 callers resolve with the same snapshot.
 * - Short-lived L1 cache: 3,000ms TTL. Fresh enough to absorb high-concurrency bursts while
 *   ensuring fast convergence.
 * - Deterministic, immediate invalidation: Invalidate immediately on trip_started, trip_ended,
 *   or active trip cancellation.
 */

import { getSupabaseServer } from '@/lib/supabase-server';

export interface ActiveWaitingFlagSummary {
  id: string;
  studentUid: string;
  status: string;
  busId: string;
}

export interface BusTripSnapshot {
  tripActive: boolean;
  authorityGeneration: number;
  authorityTripId: string | null;
  tripData: {
    tripId: string;
    ownershipGeneration: number;
    status: string;
    driverUid: string;
    routeId: string;
    shift: string;
    startedAt: string;
    lastUpdated: string;
    current_location: {
      busId: string;
      driverUid: string;
      lat: number;
      lng: number;
      speed: number;
      heading: number;
      accuracy?: number;
      timestamp: string;
    } | null;
  } | null;
  activeFlagsByStudentUid: Record<string, ActiveWaitingFlagSummary>;
  latestPickupByStudentUid: Record<string, ActiveWaitingFlagSummary>;
  fetchedAtMs: number;
}

const SNAPSHOT_CACHE_TTL_MS = 3000; // 3 seconds
const busSnapshotCache = new Map<string, { snapshot: BusTripSnapshot; expiresAtMs: number }>();
const inFlightBusFetches = new Map<string, Promise<BusTripSnapshot>>();

function normalizeBusKey(busId: string): string {
  if (!busId) return '';
  return busId.trim();
}

function getBusVariations(busId: string): string[] {
  const norm = normalizeBusKey(busId);
  if (!norm) return [];
  if (norm.startsWith('bus_')) {
    return [norm, norm.replace('bus_', '')];
  }
  return [norm, `bus_${norm}`];
}

/**
 * Get shared bus trip snapshot with singleflight request deduplication
 */
export async function getSharedBusTripSnapshot(busId: string, requireFreshAuthority = false): Promise<BusTripSnapshot> {
  const normKey = normalizeBusKey(busId).replace(/^bus_/, '');
  const empty = {
    tripActive: false, authorityGeneration: 0, authorityTripId: null, tripData: null,
    activeFlagsByStudentUid: {}, latestPickupByStudentUid: {}, fetchedAtMs: Date.now(),
  } satisfies BusTripSnapshot;
  if (!normKey) {
    return empty;
  }

  const now = Date.now();

  // 1. Check L1 Memory Cache
  const cached = busSnapshotCache.get(normKey);
  if (!requireFreshAuthority && cached && now < cached.expiresAtMs) {
    return cached.snapshot;
  }

  // 2. Singleflight: Deduplicate concurrent in-flight fetches for the same bus
  const inFlight = inFlightBusFetches.get(normKey);
  if (inFlight) {
    return inFlight;
  }

  // 3. Initiate fetch promise
  const fetchPromise: Promise<BusTripSnapshot> = Promise.resolve().then(async () => {
    try {
      const busVariations = getBusVariations(normKey);
      const supabase = getSupabaseServer();

      const tripsRes = await supabase
        .from('bus_recovery_snapshots')
        .select('bus_id, authority_generation, authority_trip_id, trip_id, driver_id, route_id, shift, status, start_time, last_heartbeat, expires_at, ownership_generation, location, pickups')
        .in('bus_id', busVariations)
        .order('authority_generation', { ascending: false })
        .limit(1);

      if (tripsRes.error) {
        console.error('[trip-snapshot-cache] Error querying active_trips:', tripsRes.error.message);
        throw new Error('Active trip lookup unavailable');
      }

      const activeRow = tripsRes.data && tripsRes.data.length > 0 ? tripsRes.data[0] : null;

      const authority = {
        authorityGeneration: activeRow?.authority_generation ?? 0,
        authorityTripId: activeRow?.authority_trip_id ?? null,
      };
      if (!activeRow?.trip_id) {
        const inactiveSnapshot: BusTripSnapshot = {
          ...empty,
          ...authority,
          fetchedAtMs: Date.now(),
        };
        if (inFlightBusFetches.get(normKey) === fetchPromise) busSnapshotCache.set(normKey, {
          snapshot: inactiveSnapshot,
          expiresAtMs: Date.now() + SNAPSHOT_CACHE_TTL_MS,
        });
        return inactiveSnapshot;
      }

      const activeFlagsByStudentUid: Record<string, ActiveWaitingFlagSummary> = {};
      const latestPickupByStudentUid: Record<string, ActiveWaitingFlagSummary> = {};
      const flagsFetchedAt = Date.now();
      for (const flag of activeRow.pickups ?? []) {
        if (flag.trip_id !== activeRow.trip_id || !flag.student_uid) continue;
        const expiry = Date.parse(flag.expires_at);
        const activeStatus = ['waiting', 'raised', 'acknowledged'].includes(flag.status);
        const status = activeStatus && expiry <= flagsFetchedAt ? 'expired' : flag.status;
        if (activeStatus && !Number.isFinite(expiry)) continue;
        const pickup = { id: flag.id, studentUid: flag.student_uid, status, busId: activeRow.bus_id };
        latestPickupByStudentUid[flag.student_uid] = pickup;
        if (activeStatus && expiry > flagsFetchedAt) {
          activeFlagsByStudentUid[flag.student_uid] = pickup;
        }
      }

      const lastLoc = activeRow.location;

      let currentLocation = null;
      if (lastLoc?.tripId === activeRow.trip_id && Date.parse(lastLoc.timestamp) >= Date.parse(activeRow.start_time)) {
        currentLocation = {
          busId: activeRow.bus_id,
          driverUid: activeRow.driver_id,
          lat: lastLoc.lat,
          lng: lastLoc.lng,
          speed: lastLoc.speed != null ? Number(lastLoc.speed) : 0,
          heading: lastLoc.heading != null ? Number(lastLoc.heading) : 0,
          accuracy: lastLoc.accuracy ?? 10,
          timestamp: lastLoc.timestamp,
        };
      }

      const snapshot: BusTripSnapshot = {
        tripActive: true,
        ...authority,
        tripData: {
          tripId: activeRow.trip_id,
          ownershipGeneration: activeRow.ownership_generation,
          status: activeRow.status,
          driverUid: activeRow.driver_id,
          routeId: activeRow.route_id,
          shift: activeRow.shift,
          startedAt: activeRow.start_time,
          lastUpdated: activeRow.last_heartbeat,
          current_location: currentLocation,
        },
        activeFlagsByStudentUid,
        latestPickupByStudentUid,
        fetchedAtMs: Date.now(),
      };

      // Both bus ID spellings share this cache key.
      const expiresAtMs = Math.min(Date.now() + SNAPSHOT_CACHE_TTL_MS, Date.parse(activeRow.expires_at));
      if (inFlightBusFetches.get(normKey) === fetchPromise) {
        busSnapshotCache.set(normKey, { snapshot, expiresAtMs });
      }

      // Bound cache size
      if (busSnapshotCache.size > 1000) {
        const oldestKey = busSnapshotCache.keys().next().value;
        if (oldestKey) busSnapshotCache.delete(oldestKey);
      }

      return snapshot;
    } finally {
      if (inFlightBusFetches.get(normKey) === fetchPromise) inFlightBusFetches.delete(normKey);
    }
  });

  inFlightBusFetches.set(normKey, fetchPromise);
  return fetchPromise;
}

/**
 * Immediate cache invalidation on trip start, end, or cancellation
 */
export function invalidateBusTripSnapshot(busId?: string): void {
  if (busId) {
    const variations = getBusVariations(busId);
    for (const v of variations) {
      busSnapshotCache.delete(v);
      inFlightBusFetches.delete(v);
    }
  } else {
    busSnapshotCache.clear();
    inFlightBusFetches.clear();
  }
}
