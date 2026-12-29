import { getPickupPoint, deletePickupPoint } from '@/domains/gps/services/pickup-runtime';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { getSupabaseServer } from '@/lib/supabase-server';
import { isMatchingBusId } from '@/lib/utils';
import { isWaitingFlagExpired } from '@/lib/waiting-flag-helpers';
import { NextResponse } from 'next/server';
import { z } from 'zod';

const QuerySchema = z.object({
  flagId: z.string().uuid(),
});

/**
 * GET /api/driver/pickup-point?flagId=<uuid>
 *
 * Returns the temporary roadside pickup coordinates stored in ephemeral Pickup Redis
 * strictly to the authenticated driver who holds the active trip for that flag's bus.
 * Coordinates are never read from or persisted in PostgreSQL.
 */
export const GET = withSecurity(
  async (_request, { auth, body }) => {
    const { flagId } = body as z.infer<typeof QuerySchema>;
    const driverUid = auth.uid;
    const supabase = getSupabaseServer();

    const [flagRes, tripRes] = await Promise.all([
      supabase
        .from('waiting_flags')
        .select('id, bus_id, trip_id, status, created_at, expires_at, dispatch_review')
        .eq('id', flagId)
        .maybeSingle(),
      supabase
        .from('active_trips')
        .select('trip_id, bus_id')
        .eq('driver_id', driverUid)
        .eq('status', 'active')
        .gt('expires_at', new Date().toISOString())
        .maybeSingle(),
    ]);

    if (flagRes.error || tripRes.error) {
      return NextResponse.json({ error: 'Pickup lookup unavailable' }, { status: 503 });
    }

    const flag = flagRes.data;
    if (!flag) {
      return NextResponse.json({ error: 'Waiting flag not found' }, { status: 404 });
    }

    const activeTrip = tripRes.data;
    if (
      !activeTrip ||
      !flag.trip_id ||
      activeTrip.trip_id !== flag.trip_id ||
      !isMatchingBusId(activeTrip.bus_id, flag.bus_id)
    ) {
      return NextResponse.json({ error: 'Forbidden: Not authorized for this bus trip' }, { status: 403 });
    }

    if (flag.dispatch_review) {
      return NextResponse.json({ error: 'Forbidden: Request is under dispatch review' }, { status: 403 });
    }

    if (!['raised', 'waiting', 'acknowledged'].includes(flag.status) || isWaitingFlagExpired(flag)) {
      await deletePickupPoint(flag.bus_id, flag.id).catch(() => {});
      return NextResponse.json({ error: 'Pickup request is no longer active' }, { status: 410 });
    }

    let point;
    try {
      point = await getPickupPoint(flag.id);
    } catch {
      return NextResponse.json({ error: 'Private pickup storage is temporarily unavailable' }, { status: 503 });
    }
    if (!point || point.tripId !== activeTrip.trip_id || point.busId !== flag.bus_id) {
      return NextResponse.json({ error: 'The temporary pickup location has expired' }, { status: 410 });
    }

    if (point.noLocation) {
      return NextResponse.json({
        success: true,
        point: {
          flagId: point.flagId,
          lat: null,
          lng: null,
          locationAvailable: false,
        },
      });
    }

    return NextResponse.json({
      success: true,
      point: {
        flagId: point.flagId,
        lat: point.lat,
        lng: point.lng,
        ...(point.accuracy !== undefined ? { accuracy: point.accuracy } : {}),
        ...(point.approximate ? { approximate: true } : {}),
        locationAvailable: true,
      },
    });
  },
  {
    requiredRoles: ['driver'],
    schema: QuerySchema,
    rateLimit: RateLimits.READ,
  }
);
