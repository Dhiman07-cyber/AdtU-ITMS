import { createBus,getAllBuses,getBusesByRouteId } from '@/domains/fleet/services/fleet.service';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { applyRateLimit,createRateLimitId,RateLimits } from '@/lib/security/rate-limiter';
import { handleApiError } from '@/lib/security/safe-error';
import { NextRequest,NextResponse } from 'next/server';

// D6 Fleet — Bus list API. Runtime owner: PostgreSQL (fleet.repository.pg → buses table).

export async function GET(request: NextRequest) {
  try {
    // SECURITY: Require authentication (any logged-in user can view buses for application forms)
    const auth = await verifyApiAuth(request);
    if (!auth.authenticated) return auth.response;

    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'buses-list'), RateLimits.READ);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    const { searchParams } = new URL(request.url);
    const routeId = searchParams.get('routeId');
    const search = searchParams.get('search') || searchParams.get('q');

    let buses: any[] = [];

    if (search && search.trim()) {
      const { getSupabaseServer } = await import('@/lib/supabase-server');
      const db = getSupabaseServer();
      const sanitized = search.trim().replace(/[%_,().\\]/g, '');
      if (sanitized) {
        const pattern = `%${sanitized}%`;
        const { data, error } = await db
          .from('buses')
          .select('*')
          .or(`bus_number.ilike.${pattern},id.ilike.${pattern},model.ilike.${pattern},route_name.ilike.${pattern},driver_name.ilike.${pattern}`)
          .order('bus_number', { ascending: true });

        if (!error && data) {
          buses = data.map((b: any) => ({
            ...b,
            busNumber: b.bus_number,
            routeId: b.route_id,
            routeName: b.route_name,
            driverName: b.driver_name,
          }));
        } else {
          buses = routeId ? await getBusesByRouteId(routeId) : await getAllBuses();
        }
      }
    } else {
      buses = routeId
        ? await getBusesByRouteId(routeId)
        : await getAllBuses();
    }

    return NextResponse.json({ buses }, { headers: rl.headers });
  } catch (error: any) {
    console.error('Error fetching buses:', error);
    return NextResponse.json(handleApiError(error, 'buses-get', 'Failed to fetch buses'), { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const permissionDenied = await requireModeratorPermission(auth, 'buses', 'canAdd');
    if (permissionDenied) return permissionDenied;

    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'buses-create'), RateLimits.CREATE);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    const busData = await request.json();

    if (!busData.busNumber || typeof busData.busNumber !== 'string' || busData.busNumber.length > 50) {
      return NextResponse.json({ error: 'Valid bus number is required (max 50 chars)' }, { status: 400 });
    }
    if (!busData.routeId || typeof busData.routeId !== 'string' || busData.routeId.length > 100) {
      return NextResponse.json({ error: 'Valid route ID is required' }, { status: 400 });
    }
    const parsedCapacity = busData.capacity !== undefined ? Number(busData.capacity) : 50;
    if (!Number.isInteger(parsedCapacity) || parsedCapacity < 1 || parsedCapacity > 200) {
      return NextResponse.json({ error: 'Capacity must be an integer between 1 and 200' }, { status: 400 });
    }

    const { normalizeShift, isValidBusShift } = await import('@/lib/utils/shift-utils');
    const normalizedShift = busData.shift ? normalizeShift(String(busData.shift)) : 'Both';
    if (!normalizedShift || !isValidBusShift(normalizedShift)) {
      return NextResponse.json({ error: 'Shift must be Morning, Evening, or Both' }, { status: 400 });
    }

    const id = typeof busData.busId === 'string' && busData.busId.trim()
      ? busData.busId.trim()
      : `bus_${Date.now()}`;

    // H-4 FIX: Prevent canAdd-only moderators from overwriting existing buses via upsert
    const { getBusById } = await import('@/domains/fleet/services/fleet.service');
    const existingBus = await getBusById(id);
    if (existingBus) {
      return NextResponse.json({ error: `Bus ${id} already exists.` }, { status: 409 });
    }

    const routeService = await import('@/domains/route');
    const route = await routeService.getById(busData.routeId.trim());
    if (!route) {
      return NextResponse.json({ error: `Route ${busData.routeId} not found.` }, { status: 404 });
    }

    const allowedStatuses = new Set(['active', 'inactive', 'maintenance', 'enroute', 'idle']);
    const rawStatus = String(busData.status || 'active').toLowerCase();
    const mappedStatus = rawStatus === 'under-maintenance' ? 'maintenance' : rawStatus;
    const normalizedStatus = (allowedStatuses.has(mappedStatus) ? mappedStatus : 'active') as 'active' | 'inactive' | 'maintenance' | 'enroute' | 'idle';

    const newBus = {
      id,
      busId: id,
      busNumber: busData.busNumber.trim(),
      model: String(busData.model || 'Standard Model').substring(0, 100),
      capacity: parsedCapacity,
      // H-4/H-5 FIX: Never allow setting driverUID or pre-seeding loads on bus creation
      driverUID: null,
      driverName: '',
      currentMembers: 0,
      morningLoad: 0,
      eveningLoad: 0,
      shift: normalizedShift,
      routeId: busData.routeId.trim(),
      routeName: (route.routeName || busData.routeName || '').substring(0, 200),
      status: normalizedStatus,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await createBus(newBus);
    const { invalidateBusCache } = await import('@/domains/fleet/services/fleet.service');
    invalidateBusCache();
    invalidateBusCache(newBus.id);
    const { invalidateCapacityRouteCache } = await import('@/domains/fleet/services/capacity-cache');
    invalidateCapacityRouteCache();

    return NextResponse.json({ id: newBus.id, ...newBus }, { status: 201, headers: rl.headers });
  } catch (error: any) {
    console.error('Error creating bus:', error);
    return NextResponse.json(handleApiError(error, 'buses-post', 'Failed to create bus'), { status: 500 });
  }
}