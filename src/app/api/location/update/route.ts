import { processUpdate, setActiveTripCache } from '@/domains/gps';
import { emitEvent } from '@/domains/realtime/event-emitter';
import { sampleGpsRequest, startGpsTimer } from '@/lib/observability/gps-timing';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { LocationUpdateBodySchema } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { runTripHeartbeatIfDue } from '@/lib/services/location-write-throttle';
import { tripLockService } from '@/lib/services/trip-lock-service';
import { after, NextResponse } from 'next/server';

export const POST = withSecurity(
  async (request, { auth, body, requestId }) => {
    const { busId, routeId, lat, lng, accuracy, speed, heading, timestamp, tripId, deviceId } = body as any;
    const driverUid = auth.uid;

    const captureMs = typeof timestamp === 'number' || /^\d+$/.test(timestamp ?? '')
      ? Number(timestamp)
      : Date.parse(timestamp);
    const ageMs = Date.now() - captureMs;
    if (!Number.isFinite(captureMs) || ageMs > 30_000 || ageMs < -5_000 || !tripId) {
      return NextResponse.json({ error: 'A fresh GPS fix and current trip ID are required.', requestId }, { status: 400 });
    }
    const requestDeviceId = deviceId || request.headers.get('x-device-id');
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(tripId)) {
      return NextResponse.json({ error: 'Invalid trip identifier', requestId }, { status: 400 });
    }
    const writePromises: Promise<void>[] = [];

    const numLat = Number(lat);
    const numLng = Number(lng);

    if (!busId || isNaN(numLat) || isNaN(numLng) || (numLat === 0 && numLng === 0)) {
      return NextResponse.json({
        success: false,
        error: 'Invalid GPS location data provided. Please ensure GPS is active and try again.',
        requestId,
      }, { status: 400 });
    }

    const result = await processUpdate({
      driverId: driverUid,
      requestDeviceId,
      tripId: tripId || '',
      busId,
      routeId: routeId || '',
      lat: Number(lat),
      lng: Number(lng),
      accuracy: accuracy !== undefined ? Number(accuracy) : undefined,
      heading: heading !== undefined ? Number(heading) : undefined,
      speed: speed !== undefined ? Number(speed) : undefined,
      timestamp: new Date(captureMs).toISOString(),
      correlationId: requestId,
      shift: (body as any).shift,
    } as any, after);

    if (!result.accepted) {
      const isUnavailable = result.errorClass === 'DATABASE_UNAVAILABLE' || result.reason?.toLowerCase().includes('unavailable');
      const status = result.errorClass === 'DEVICE_SESSION_CONFLICT' ? 409 : isUnavailable ? 503 : 400;
      return NextResponse.json({ error: result.reason, code: result.errorClass }, { status });
    }

    // F-GPS-05: Track WS broadcast inside writePromises so serverless runtimes do not freeze before emission
    const norm = result.normalized;
    const canonicalBusId = norm?.busId || busId;
    const timePublish = startGpsTimer('realtime_publication', requestId);
    writePromises.push(
      emitEvent(`bus_location_${canonicalBusId}`, 'bus_location_update', {
        busId: canonicalBusId,
        driverUid,
        lat: norm?.lat ?? numLat,
        lng: norm?.lng ?? numLng,
        accuracy: norm?.accuracy ?? accuracy,
        speed: norm?.speed ?? speed,
        heading: norm?.heading ?? heading ?? 0,
        tripId: norm?.tripId || tripId || undefined,
        ...(norm?.shift ? { shift: norm.shift } : {}),
        tripStartedAtMs: norm?.tripStartedAtMs,
        ownershipGeneration: norm?.ownershipGeneration,
        timestamp: norm?.timestamp?.toISOString() || (timestamp ? String(timestamp) : new Date().toISOString()),
        ...(sampleGpsRequest(requestId) ? { traceId: requestId } : {}),
      }).catch(() => console.warn('Location broadcast failed', { requestId })).finally(timePublish)
    );


    const acceptedTripId = norm?.tripId || tripId;
    writePromises.push(runTripHeartbeatIfDue(acceptedTripId, async () => {
      const timeHeartbeat = startGpsTimer('registered_heartbeat', requestId);
      const heartbeat = await tripLockService.heartbeat(acceptedTripId, driverUid, canonicalBusId, 7200, requestDeviceId)
        .finally(timeHeartbeat);
      if (!heartbeat.success) {
        console.warn('GPS heartbeat was not confirmed:', heartbeat.reason);
        return;
      }

      if (heartbeat.updated && heartbeat.busId && heartbeat.expiresAt) {
        const nowMs = Date.now();
        setActiveTripCache(heartbeat.busId, {
          tripId: acceptedTripId,
          driverId: driverUid,
          routeId: norm?.routeId,
          shift: norm?.shift,
          deviceId: heartbeat.deviceId ?? undefined,
          expiresAtMs: Date.parse(heartbeat.expiresAt),
        });
        if (requestDeviceId && heartbeat.deviceId === requestDeviceId) {
          const now = new Date(nowMs).toISOString();
          const { error } = await getSupabaseServer().from('device_sessions')
            .update({
              last_active_at: now,
              last_active: now,
              expires_at: new Date(nowMs + 24 * 60 * 60_000).toISOString(),
            })
            .eq('user_id', driverUid)
            .eq('device_id', requestDeviceId)
            .eq('feature', 'driver_location_share');
          if (error) console.warn('Failed to update device session heartbeat:', error);
        }
      }
      return heartbeat.lastHeartbeat;
    }));

    if (writePromises.length > 0) {
      await Promise.all(writePromises);
    }

    return NextResponse.json({
      success: true,
      message: 'Location updated successfully',
      tripId: result.normalized?.tripId,
      timestamp: result.normalized?.timestamp.toISOString(),
    });
  },
  {
    requiredRoles: ['driver'],
    schema: LocationUpdateBodySchema,
    rateLimit: RateLimits.LOCATION_UPDATE,
    allowBodyToken: true,
  }
);
