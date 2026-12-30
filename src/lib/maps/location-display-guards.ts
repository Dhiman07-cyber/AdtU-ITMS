/**
 * Pure helpers for GPS/display sanity (unit-testable, no I/O).
 */

export const BUS_FIX_MAX_AGE_MS = 30_000;

/**
 * Canonical extent of the Guwahati PMTiles vector dataset:
 * [[westLng, southLat], [eastLng, northLat]]
 */
export const GUWAHATI_MAP_BOUNDS: [[number, number], [number, number]] = [
    [91.45, 26.00],
    [92.05, 26.35],
];

export function isWithinGuwahatiBounds(lat: number, lng: number): boolean {
    if (!isValidLatLng(lat, lng)) return false;
    const [[w, s], [e, n]] = GUWAHATI_MAP_BOUNDS;
    return lat >= s && lat <= n && lng >= w && lng <= e;
}

export function clampLatLngToBounds(lat: number, lng: number): { lat: number; lng: number } {
    const [[w, s], [e, n]] = GUWAHATI_MAP_BOUNDS;
    return {
        lat: Math.max(s, Math.min(n, lat)),
        lng: Math.max(w, Math.min(e, lng)),
    };
}

export function isFreshBusFix(timestampMs: number, nowMs = Date.now()): boolean {
    const ageMs = nowMs - timestampMs;
    return Number.isFinite(timestampMs) && timestampMs > 0 &&
        ageMs >= -BUS_FIX_MAX_AGE_MS && ageMs < BUS_FIX_MAX_AGE_MS;
}

export function getDriverGpsStatus(
    acceptedAt: number | undefined,
    failure: 'offline' | 'rejected' | null,
    nowMs = Date.now(),
) {
    if (failure) return failure;
    if (acceptedAt === undefined) return 'waiting';
    return isFreshBusFix(acceptedAt, nowMs) ? 'live' : 'stale';
}

export function isValidLatLng(lat: number, lng: number): boolean {
    if (lat === 0 && lng === 0) return false;
    return (
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        Math.abs(lat) <= 90 &&
        Math.abs(lng) <= 180
    );
}

export function haversineMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
    const R = 6371000;
    const φ1 = (a.lat * Math.PI) / 180;
    const φ2 = (b.lat * Math.PI) / 180;
    const Δφ = ((b.lat - a.lat) * Math.PI) / 180;
    const Δλ = ((b.lng - a.lng) * Math.PI) / 180;
    const x =
        Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
        Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
    const c = 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
    return R * c;
}

/**
 * Returns the formatted distance to the closest active waiting student flag.
 * Automatically shrinks if a closer student raises a flag.
 */
export function getNearestWaitingDistanceLabel(
    busPos: { lat: number; lng: number } | null | undefined,
    waitingStudents: Array<{ stop_lat?: number | null; stop_lng?: number | null; status?: string }>
): string {
    if (!isValidLatLng(busPos?.lat, busPos?.lng)) return '—';
    let minMeters = Infinity;
    for (const s of waitingStudents) {
        if (s.status === 'boarded') continue;
        if (isValidLatLng(s.stop_lat, s.stop_lng)) {
            const d = haversineMeters({ lat: busPos!.lat, lng: busPos!.lng }, { lat: s.stop_lat!, lng: s.stop_lng! });
            if (d < minMeters) minMeters = d;
        }
    }
    if (!Number.isFinite(minMeters)) return 'No flags';
    return minMeters < 1000 ? `${Math.round(minMeters)} m` : `${(minMeters / 1000).toFixed(1)} km`;
}

export function parseIsoMs(ts: string | undefined | null): number {
    if (!ts) return 0;
    const n = Date.parse(ts);
    return Number.isFinite(n) ? n : 0;
}

/** Reject stale out-of-order telemetry. */
export function isNewerTimestamp(incomingTs: string | undefined | null, lastTs: string | undefined | null): boolean {
    const a = parseIsoMs(incomingTs);
    const b = parseIsoMs(lastTs);
    if (!lastTs || b <= 0) return true;
    return a >= b - 500; // small clock skew tolerance
}

/**
 * Reject impossible jumps vs last accepted fix (telemetry glitch / duplicate tab).
 */
export function isImpossibleJump(
    prev: { lat: number; lng: number; atMs: number } | null,
    next: { lat: number; lng: number; atMs: number },
    maxMps: number
): boolean {
    if (!prev) return false;
    const dt = Math.max(1, (next.atMs - prev.atMs) / 1000);
    const d = haversineMeters(prev, next);
    return d / dt > maxMps;
}

export interface DisplayThrottleOpts {
    minIntervalMs: number;
    minMoveMeters: number;
    /** When tab hidden, require longer interval */
    hiddenIntervalMs: number;
}

export interface ThrottleState {
    lastEmitMs: number;
    lastLat?: number;
    lastLng?: number;
}

/**
 * Whether to push a UI update (student-side / map repaint).
 */
export function shouldEmitDisplayUpdate(
    next: { lat: number; lng: number },
    nowMs: number,
    state: ThrottleState | null,
    opts: DisplayThrottleOpts,
    pageHidden: boolean
): { emit: boolean; nextState: ThrottleState } {
    const interval = pageHidden ? opts.hiddenIntervalMs : opts.minIntervalMs;
    if (!state) {
        return {
            emit: true,
            nextState: { lastEmitMs: nowMs, lastLat: next.lat, lastLng: next.lng },
        };
    }
    const elapsed = nowMs - state.lastEmitMs;
    if (state.lastLat === undefined || state.lastLng === undefined) {
        return {
            emit: true,
            nextState: { lastEmitMs: nowMs, lastLat: next.lat, lastLng: next.lng },
        };
    }
    const moved = haversineMeters({ lat: state.lastLat, lng: state.lastLng }, next);
    if (elapsed >= interval || moved >= opts.minMoveMeters) {
        return {
            emit: true,
            nextState: { lastEmitMs: nowMs, lastLat: next.lat, lastLng: next.lng },
        };
    }
    return {
        emit: false,
        nextState: state,
    };
}
