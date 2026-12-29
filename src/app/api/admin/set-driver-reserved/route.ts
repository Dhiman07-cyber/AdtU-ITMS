import { createAuditEvent } from '@/domains/audit';
import { invalidateBusCache } from '@/domains/fleet';
import { getDriverById, updateDriver } from '@/domains/identity';
import { clearDriverDisplayCache } from '@/lib/services/driver-display-cache';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { invalidateDriverStatusCache } from '@/lib/security/driver-status';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { UIDSchema } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { getBusIdVariations } from '@/lib/utils';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

const SetDriverReservedSchema = z.object({
  driverUID: UIDSchema,
});

/**
 * Set a driver as "Reserved" (not assigned to any bus)
 * H5 FIX: Uses verifyApiAuth + distributed rate limit + Zod schema, passes camelCase
 * isReserved so DRIVER_FIELD_MAP persists is_reserved = true, clears assigned_bus_id,
 * assigned_route_id, and buses.driver_name, checks DB errors, invalidates caches,
 * and logs an immutable audit event.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await verifyApiAuth(req, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const permissionDenied = await requireModeratorPermission(auth, 'drivers', 'canReassign');
    if (permissionDenied) return permissionDenied;

    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'set-driver-reserved'), RateLimits.CREATE);
    if (!rl.allowed) {
      return NextResponse.json({ success: false, error: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    const rawBody = await req.json();
    const parsed = SetDriverReservedSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: 'Valid driverUID is required' }, { status: 400 });
    }
    const { driverUID } = parsed.data;

    const driverData = await getDriverById(driverUID);
    if (!driverData) {
      return NextResponse.json({ success: false, error: 'Driver not found' }, { status: 404 });
    }

    const supabase = getSupabaseServer();

    // F-FLT-04: Block setting a driver to reserved while they have a non-expired active trip
    const { data: activeTrip } = await supabase
      .from('active_trips')
      .select('trip_id, bus_id')
      .eq('driver_id', driverUID)
      .eq('status', 'active')
      .gt('expires_at', new Date().toISOString())
      .maybeSingle();

    if (activeTrip) {
      return NextResponse.json(
        { success: false, error: 'Cannot set driver to Reserved while an active trip is in progress.' },
        { status: 409 }
      );
    }

    const oldBusId = driverData.busId || (driverData as any).bus_id || null;
    const nowIso = new Date().toISOString();

    await updateDriver(driverUID, {
      isReserved: true,
      status: 'reserved',
      busId: null as any,
      routeId: null as any,
      updatedAt: nowIso,
    } as any);

    const { error: dpErr } = await supabase
      .from('driver_profiles')
      .update({
        is_reserved: true,
        bus_id: null,
        route_id: null,
        assigned_bus_id: null,
        assigned_route_id: null,
        updated_at: nowIso,
      })
      .eq('uid', driverUID);

    if (dpErr) {
      console.error('[set-driver-reserved] Failed syncing driver_profiles columns:', dpErr.message);
      return NextResponse.json({ success: false, error: 'Failed to update driver reservation state' }, { status: 500 });
    }

    if (oldBusId) {
      const { error: busErr } = await supabase
        .from('buses')
        .update({
          primary_driver_uid: null,
          driver_uid: null,
          driver_name: null,
          updated_at: nowIso,
        })
        .in('id', getBusIdVariations(oldBusId))
        .or(`primary_driver_uid.eq.${driverUID},driver_uid.eq.${driverUID}`);

      if (busErr) {
        console.error('[set-driver-reserved] Failed clearing bus driver pointers:', busErr.message);
        return NextResponse.json({ success: false, error: 'Driver reserved, but failed clearing previous bus assignment' }, { status: 500 });
      }
    }

    invalidateDriverStatusCache(driverUID);
    clearDriverDisplayCache();
    invalidateBusCache();

    void createAuditEvent({
      action: 'driver_set_reserved',
      category: 'reassignments',
      severity: 'medium',
      summary: `Driver ${driverData.fullName || driverUID} moved to Reserved pool`,
      actor_id: auth.uid,
      actor_name: auth.name || auth.email || auth.role,
      actor_role: auth.role as any,
      target_type: 'driver',
      target_id: driverUID,
      target_name: driverData.fullName || '',
      metadata: { oldBusId },
    });

    return NextResponse.json({
      success: true,
      message: `${driverData?.fullName || 'Driver'} is now Reserved`,
      driver: {
        uid: driverUID,
        name: driverData?.fullName,
        oldBusId,
        newStatus: 'Reserved',
      },
    }, { headers: rl.headers });
  } catch (error: any) {
    console.error('❌ Error setting driver as reserved:', error);
    return NextResponse.json(
      { success: false, error: 'An unexpected error occurred' },
      { status: 500 }
    );
  }
}
