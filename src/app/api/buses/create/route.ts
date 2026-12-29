import { createBus, getBusById, invalidateBusCache } from '@/domains/fleet';
import * as routeService from '@/domains/route';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { isValidBusShift, normalizeShift } from '@/lib/utils/shift-utils';
import { NextResponse } from 'next/server';

/**
 * Create Bus API - PostgreSQL-backed (hardened H-5)
 */
export async function POST(request: Request) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const permissionDenied = await requireModeratorPermission(auth, 'buses', 'canAdd');
    if (permissionDenied) return permissionDenied;

    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'buses-create'), RateLimits.CREATE);
    if (!rl.allowed) {
      return NextResponse.json({ success: false, error: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    const busData = await request.json();
    const {
      busId,
      busNumber,
      capacity,
      routeId,
      status = 'active',
      shift,
    } = busData || {};

    if (!busId || !busNumber || capacity === undefined || !routeId || !shift) {
      return NextResponse.json({ success: false, error: 'Missing required fields' }, { status: 400 });
    }

    const parsedCapacity = Number(capacity);
    if (!Number.isInteger(parsedCapacity) || parsedCapacity < 1 || parsedCapacity > 200) {
      return NextResponse.json({ success: false, error: 'Capacity must be an integer between 1 and 200.' }, { status: 400 });
    }

    const normalizedShift = normalizeShift(String(shift));
    if (!normalizedShift || !isValidBusShift(normalizedShift)) {
      return NextResponse.json({ success: false, error: 'Shift must be Morning, Evening, or Both.' }, { status: 400 });
    }

    const allowedStatuses = new Set(['active', 'inactive', 'maintenance', 'enroute', 'idle']);
    const rawStatus = String(status).toLowerCase();
    const mappedStatus = rawStatus === 'under-maintenance' ? 'maintenance' : rawStatus;
    const normalizedStatus = (allowedStatuses.has(mappedStatus) ? mappedStatus : 'active') as 'active' | 'inactive' | 'maintenance' | 'enroute' | 'idle';

    const existingBus = await getBusById(String(busId).trim());
    if (existingBus) {
      return NextResponse.json({
        success: false,
        error: `Bus ID ${busId} already exists.`,
      }, { status: 409 });
    }

    const routeData = await routeService.getById(String(routeId).trim());
    if (!routeData) {
      return NextResponse.json(
        { success: false, error: `Route ${routeId} not found. Please create the route first.` },
        { status: 404 }
      );
    }

    // H-5 FIX: Never accept caller-supplied load counts on new bus creation (always starts at 0)
    await createBus({
      id: String(busId).trim(),
      busId: String(busId).trim(),
      busNumber: String(busNumber).trim(),
      capacity: parsedCapacity,
      currentMembers: 0,
      routeId: String(routeId).trim(),
      routeName: routeData.routeName,
      shift: normalizedShift,
      status: normalizedStatus,
      morningLoad: 0,
      eveningLoad: 0,
    });

    invalidateBusCache();
    invalidateBusCache(String(busId).trim());
    const { invalidateCapacityRouteCache } = await import('@/domains/fleet/services/capacity-cache');
    invalidateCapacityRouteCache();

    return NextResponse.json({
      success: true,
      message: 'Bus created successfully',
      busId: String(busId).trim(),
    }, { headers: rl.headers });
  } catch (error: any) {
    console.error('❌ Error creating bus:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}
