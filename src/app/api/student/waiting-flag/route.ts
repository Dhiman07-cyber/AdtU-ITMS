import { randomUUID } from 'node:crypto';
import { emitEvent } from '@/domains/realtime/event-emitter';
import { getByUid } from '@/domains/student';
import { getTransportEntitlement } from '@/lib/entitlement/transport-entitlement';
import { isPickupBlockActive } from '@/lib/pickup-blocks';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { WaitingFlagDeleteSchema, WaitingFlagPostSchema, WaitingFlagQuerySchema } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { isWaitingFlagExpired } from '@/lib/waiting-flag-helpers';
import { invalidateBusTripSnapshot } from '@/lib/services/trip-snapshot-cache';
import { isShiftCompatible, isMatchingBusId, getBusIdVariations } from '@/lib/utils';
import { putPickupPoint, deletePickupPoint, PICKUP_TTL_SECONDS, PickupRuntimeError } from '@/domains/gps/services/pickup-runtime';
import { recoverPickupPoint } from '@/domains/gps/services/recover-pickup-point';
import { NextResponse } from 'next/server';

const FLAG_COLUMNS = 'id, student_uid, student_name, bus_id, route_id, shift, status, trip_id, created_at, expires_at, dispatch_review';
const APPROXIMATE_ACCURACY_THRESHOLD_METERS = 150;

async function reusePickup(db: ReturnType<typeof getSupabaseServer>, flag: {
    id: string; student_uid: string; bus_id: string; trip_id: string;
}) {
    let point;
    try {
        point = await recoverPickupPoint(db, flag);
    } catch (err) {
        console.error('[waiting-flag] reusePickup failed:', err instanceof PickupRuntimeError ? err.reason : 'unknown');
        return NextResponse.json({ error: 'Private pickup storage is temporarily unavailable', code: 'PICKUP_RUNTIME_UNAVAILABLE' }, { status: 503 });
    }
    if (point) {
        return NextResponse.json({
            success: true,
            flagId: flag.id,
            flag: {
                ...flag,
                lat: point.noLocation ? null : point.lat,
                lng: point.noLocation ? null : point.lng,
                ...(point.approximate ? { approximate: true } : {}),
                ...(point.noLocation ? { locationAvailable: false } : {}),
            },
            alreadyActive: true,
        });
    }

    return NextResponse.json({ error: 'The pickup point expired. Refresh and raise a new request.', code: 'PICKUP_POINT_EXPIRED' }, { status: 409 });
}

export const POST = withSecurity(async (_request, { auth, body }) => {
    const { busId, lat, lng, accuracy } = body as any;
    const db = getSupabaseServer();
    // Assignment and entitlement are checked against the current authoritative profile.
    const [studentLookup, tripLookup] = await Promise.allSettled([
        getByUid(auth.uid),
        db.from('active_trips').select('trip_id, bus_id, driver_id, route_id, shift, expires_at')
          .in('bus_id', getBusIdVariations(busId)).eq('status', 'active').gt('expires_at', new Date().toISOString()).maybeSingle(),
    ]);
    if (studentLookup.status === 'rejected' || tripLookup.status === 'rejected') {
        return NextResponse.json({ error: 'Pickup eligibility data is temporarily unavailable. Please retry.', code: 'DATABASE_UNAVAILABLE' }, { status: 503 });
    }
    const student = studentLookup.value;
    const tripResult = tripLookup.value;
    if (tripResult.error) return NextResponse.json({ error: 'Trip lookup is temporarily unavailable. Please retry.', code: 'DATABASE_UNAVAILABLE' }, { status: 503 });
    if (!student) return NextResponse.json({ error: 'Student record not found' }, { status: 404 });
    if (!getTransportEntitlement(student).entitled) return NextResponse.json({ error: 'Transport access is not active' }, { status: 403 });
    if (!isMatchingBusId(student.bus_id || student.busId || '', busId)) return NextResponse.json({ error: 'Forbidden: you are not assigned to this bus' }, { status: 403 });
    const trip = tripResult.data;
    if (!trip) return NextResponse.json({ error: 'No active trip is currently running on this bus', code: 'NO_ACTIVE_TRIP' }, { status: 409 });
    if (!student.shift || !isShiftCompatible(student.shift, trip.shift)) return NextResponse.json({ error: 'Trip is outside your assigned shift', code: 'SHIFT_MISMATCH' }, { status: 403 });
    const assignedRouteId = student.route_id || student.routeId;
    if (!assignedRouteId || assignedRouteId !== trip.route_id) {
        return NextResponse.json({ error: 'Your assigned route does not match the active trip. Refresh your assignment and retry.', code: 'ROUTE_ASSIGNMENT_MISMATCH' }, { status: 403 });
    }

    // Reject new pickup requests while the student has an active block from this trip's driver (fail closed).
    if (trip.driver_id) {
        const { data: blockRow, error: blockErr } = await db
            .from('pickup_driver_blocks')
            .select('active, expires_at')
            .eq('driver_uid', trip.driver_id)
            .eq('student_uid', auth.uid)
            .eq('active', true)
            .maybeSingle();
        if (blockErr) {
            return NextResponse.json(
                { error: 'Pickup eligibility data is temporarily unavailable. Please retry.', code: 'DATABASE_UNAVAILABLE' },
                { status: 503 }
            );
        }
        if (blockRow && isPickupBlockActive(blockRow)) {
            return NextResponse.json(
                {
                    error: 'Your pickup requests have been temporarily paused due to suspicious activity. If you believe this is an error, please contact the administrative office.',
                    code: 'PICKUP_BLOCKED',
                },
                { status: 403 }
            );
        }
    }

    // Retry the same active request without creating a second request or changing its point.
    let existing;
    try {
        existing = await db.from('waiting_flags').select(FLAG_COLUMNS).eq('student_uid', auth.uid)
          .eq('trip_id', trip.trip_id).in('status', ['raised', 'waiting', 'acknowledged']).gt('expires_at', new Date().toISOString()).maybeSingle();
    } catch {
        return NextResponse.json({ error: 'Pickup lookup is temporarily unavailable. Please retry.', code: 'DATABASE_UNAVAILABLE' }, { status: 503 });
    }
    if (existing.error) return NextResponse.json({ error: 'Pickup lookup is temporarily unavailable. Please retry.', code: 'DATABASE_UNAVAILABLE' }, { status: 503 });
    if (existing.data) return reusePickup(db, existing.data);

    // Alpha V1: Location is optional informational context, never a route-based admission gate.
    // Server receipt time is always used instead of client timestamps.
    const serverNowMs = Date.now();
    const hasLat = lat !== undefined && lat !== null;
    const hasLng = lng !== undefined && lng !== null;
    if (hasLat !== hasLng) {
        return NextResponse.json({ error: 'Both latitude and longitude are required when sending location.', code: 'INVALID_COORDINATES' }, { status: 400 });
    }

    const hasCoordinates = hasLat && hasLng;
    let sanitizedLat: number | null = null;
    let sanitizedLng: number | null = null;
    let sanitizedAccuracy: number | undefined;
    let isApproximate = false;

    if (hasCoordinates) {
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
            return NextResponse.json({ error: 'Invalid coordinates provided.', code: 'INVALID_COORDINATES' }, { status: 400 });
        }
        if (lat < 25 || lat > 28.5 || lng < 89.5 || lng > 96.5) {
            return NextResponse.json({ error: 'Provided location is outside the operating region.', code: 'OUT_OF_OPERATING_REGION' }, { status: 400 });
        }
        sanitizedLat = lat;
        sanitizedLng = lng;
        if (typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy > 0) {
            sanitizedAccuracy = accuracy;
        }
        isApproximate = sanitizedAccuracy === undefined || sanitizedAccuracy > APPROXIMATE_ACCURACY_THRESHOLD_METERS;
    }

    const flagId = randomUUID();
    try {
      await putPickupPoint({
        flagId,
        tripId: trip.trip_id,
        busId: trip.bus_id,
        studentUid: auth.uid,
        lat: sanitizedLat,
        lng: sanitizedLng,
        ...(sanitizedAccuracy !== undefined ? { accuracy: sanitizedAccuracy } : {}),
        ...(hasCoordinates ? { approximate: isApproximate } : { noLocation: true }),
      });
    } catch (err) {
      console.error('[waiting-flag] putPickupPoint failed:', err instanceof PickupRuntimeError ? err.reason : 'unknown');
      return NextResponse.json({ error: 'Private pickup location storage is unavailable. Please retry.', code: 'PICKUP_RUNTIME_UNAVAILABLE' }, { status: 503 });
    }
    // No coordinates, derived route position, or stop identifier enter PostgreSQL.
    let result;
    try {
        result = await db.from('waiting_flags').insert({
          id: flagId, student_uid: auth.uid, student_name: student.fullName || student.name || 'Student',
          bus_id: trip.bus_id, route_id: trip.route_id, trip_id: trip.trip_id, shift: trip.shift,
          status: 'raised', expires_at: trip.expires_at || new Date(serverNowMs + PICKUP_TTL_SECONDS * 1000).toISOString(),
        }).select(FLAG_COLUMNS).single();
    } catch {
        await deletePickupPoint(trip.bus_id, flagId).catch(() => {});
        return NextResponse.json({ error: 'Pickup could not be saved because the database is temporarily unavailable. Refresh and retry.', code: 'DATABASE_UNAVAILABLE' }, { status: 503 });
    }
    if (result.error) {
      await deletePickupPoint(trip.bus_id, flagId).catch(() => {});
      if (result.error.code === '23505') {
        let conflict;
        try {
            conflict = await db.from('waiting_flags').select(FLAG_COLUMNS).eq('student_uid', auth.uid)
              .eq('trip_id', trip.trip_id).in('status', ['raised', 'waiting', 'acknowledged']).gt('expires_at', new Date().toISOString()).maybeSingle();
        } catch {
            return NextResponse.json({ error: 'Pickup lookup is temporarily unavailable. Please retry.', code: 'DATABASE_UNAVAILABLE' }, { status: 503 });
        }
        if (conflict.error) return NextResponse.json({ error: 'Pickup lookup is temporarily unavailable. Please retry.', code: 'DATABASE_UNAVAILABLE' }, { status: 503 });
        if (conflict.data) return reusePickup(db, conflict.data);
        return NextResponse.json({ error: 'You already have an active waiting flag. Refresh before retrying.' }, { status: 409 });
      }
      const status = result.error.code === 'PT429' ? 429 : result.error.code === 'PT409' ? 409 : 503;
      const code = result.error.code === 'PT429'
        ? 'FLAG_COOLDOWN_ACTIVE'
        : result.error.code === 'PT409' ? 'NO_ACTIVE_TRIP' : 'DATABASE_UNAVAILABLE';
      const error = result.error.code === 'PT429'
        ? 'Please wait 30 seconds before raising another request.'
        : result.error.code === 'PT409'
            ? 'The trip ended before your pickup request could be saved. Refresh and try again on an active trip.'
            : 'Pickup request could not be created because the database is temporarily unavailable. Refresh and retry.';
      return NextResponse.json({
        error,
        code,
      }, { status });
    }
    const flag = result.data;
    if (!flag?.id) return NextResponse.json({ error: 'Pickup creation could not be confirmed. Refresh and retry.' }, { status: 503 });
    // Events contain metadata only: transport retries must not persist pickup coordinates.
    const channel = flag.dispatch_review ? 'pickup_dispatch' : `waiting_flags_${trip.bus_id}`;
    await Promise.allSettled([
      emitEvent(channel, 'waiting_flag_created', flag),
      emitEvent(`student_${auth.uid}`, 'waiting_flag_created', flag),
    ]);
    invalidateBusTripSnapshot(trip.bus_id);
    return NextResponse.json({
      success: true,
      flagId: flag.id,
      flag: {
        ...flag,
        lat: sanitizedLat,
        lng: sanitizedLng,
        ...(hasCoordinates ? { approximate: isApproximate } : { locationAvailable: false }),
      },
    });
}, { requiredRoles: ['student'], schema: WaitingFlagPostSchema, rateLimit: RateLimits.WAITING_FLAG, allowBodyToken: true });

/**
 * DELETE /api/student/waiting-flag
 * 
 * Cancels a waiting flag.
 */
export const DELETE = withSecurity(
    async (request, { auth, body }) => {
        const { flagId, busId } = body as any;
        const studentUid = auth.uid;
        const supabase = getSupabaseServer();

        // 1. Concurrent status update (audit-safe)
        const { data: updatedData, error: supabaseError } = await supabase
            .from('waiting_flags')
            .update({ status: 'cancelled' })
            .eq('id', flagId)
            .eq('student_uid', studentUid)
            .in('status', ['raised', 'acknowledged', 'waiting'])
            .select('id, bus_id, shift');

        if (supabaseError) {
            console.error('Supabase error:', supabaseError);
            return NextResponse.json({ error: 'Failed to cancel waiting flag' }, { status: 500 });
        }

        if (!updatedData || updatedData.length === 0) {
            return NextResponse.json({ error: 'Cannot cancel waiting flag that is already boarded, cancelled, or expired' }, { status: 409 });
        }

        // Use the stored bus identity; the client busId cannot choose the eviction or broadcast target.
        const authoritativeBusId = updatedData[0].bus_id;
        const flagShift = updatedData[0].shift;

        // 2. Evict from Redis active flags
        await deletePickupPoint(authoritativeBusId, flagId).catch(() => {});

        // 3. Await WS broadcasts via allSettled so serverless runtimes do not freeze before
        //    the driver's live map receives the cancellation (prevents ghost waiting-flag pins).
        await Promise.allSettled([
            emitEvent(`waiting_flags_${authoritativeBusId}`, 'waiting_flag_removed', { flagId, studentUid, shift: flagShift, reason: 'cancelled' }),
            emitEvent(`student_${studentUid}`, 'waiting_flag_removed', { flagId, studentUid, shift: flagShift, reason: 'cancelled' }),
        ]);
        invalidateBusTripSnapshot(authoritativeBusId);

        return NextResponse.json({ success: true });
    },
    {
        requiredRoles: ['student'],
        schema: WaitingFlagDeleteSchema,
        rateLimit: RateLimits.WAITING_FLAG,
        allowBodyToken: true
    }
);

/**
 * GET /api/student/waiting-flag
 * 
 * Fetches the current active flag for a student.
 */
export const GET = withSecurity(
    async (request, { auth, body }) => {
        const { studentUid } = body as any;
        const requesterUid = auth.uid;

        // SECURITY: IDOR prevention — students can only query their own flags
        if (requesterUid !== studentUid) {
            return NextResponse.json({ error: 'Forbidden: Cannot query another student\'s waiting flag' }, { status: 403 });
        }

        const supabase = getSupabaseServer();

        const { data, error } = await supabase
            .from('waiting_flags')
            .select(FLAG_COLUMNS)
            .eq('student_uid', studentUid)
            .in('status', ['waiting', 'raised', 'acknowledged'])
            .maybeSingle();

        if (error) {
            console.error('Error fetching waiting flag:', error);
            return NextResponse.json({ error: 'Database error' }, { status: 500 });
        }

        const isExpired = isWaitingFlagExpired(data);
        if (data && isExpired) {
            await Promise.allSettled([
                deletePickupPoint(data.bus_id, data.id),
                supabase.from('waiting_flags').update({ status: 'expired' }).eq('id', data.id).in('status', ['raised', 'waiting', 'acknowledged']),
            ]);
        }
        return NextResponse.json({ data: isExpired ? null : (data || null) });
    },
    {
        requiredRoles: ['student'],
        schema: WaitingFlagQuerySchema,
        rateLimit: RateLimits.READ
    }
);
