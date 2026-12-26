const MIN_BREADCRUMB_INTERVAL_MS = 60 * 1000;
const breadcrumbWriteCache = new Map<string, number>();

export function shouldWriteLocationBreadcrumb(tripId: string, nowMs: number): boolean {
  const lastWrite = breadcrumbWriteCache.get(tripId) || 0;

  if (nowMs - lastWrite < MIN_BREADCRUMB_INTERVAL_MS) {
    return false;
  }

  breadcrumbWriteCache.set(tripId, nowMs);
  if (breadcrumbWriteCache.size > 5000) {
    const firstKey = breadcrumbWriteCache.keys().next().value;
    if (firstKey) breadcrumbWriteCache.delete(firstKey);
  }

  return true;
}

export function clearTripBreadcrumbCache(tripId: string): void {
  breadcrumbWriteCache.delete(tripId);
}

// A local hint avoids repeated RPCs on this worker. The SQL row lock enforces the
// 45-second write budget across workers, including simultaneous cold requests.
const heartbeatLastSuccess = new Map<string, number>();
const heartbeatInFlight = new Set<string>();

export async function runTripHeartbeatIfDue(
  tripId: string,
  write: () => Promise<string | undefined>,
): Promise<void> {
  if (heartbeatInFlight.has(tripId) ||
      Date.now() - (heartbeatLastSuccess.get(tripId) ?? 0) < 45_000) return;
  heartbeatInFlight.add(tripId);
  try {
    const lastHeartbeat = await write();
    const lastHeartbeatMs = lastHeartbeat ? Date.parse(lastHeartbeat) : NaN;
    if (Number.isFinite(lastHeartbeatMs)) {
      heartbeatLastSuccess.set(tripId, Math.min(lastHeartbeatMs, Date.now()));
      if (heartbeatLastSuccess.size > 1000) {
        const oldest = heartbeatLastSuccess.keys().next().value;
        if (oldest) heartbeatLastSuccess.delete(oldest);
      }
    }
  } finally {
    heartbeatInFlight.delete(tripId);
  }
}
