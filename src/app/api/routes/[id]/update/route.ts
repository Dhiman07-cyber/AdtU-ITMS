import * as routeService from '@/domains/route';
import { clearRouteCache } from '@/lib/profile-service';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';

const ALLOWED_ROUTE_FIELDS = new Set([
  'routeName',
  'stops',
  'estimatedTime',
  'status',
  'active',
  'distance',
  'description',
]);

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const permissionDenied = await requireModeratorPermission(auth, 'routes', 'canEdit');
    if (permissionDenied) return permissionDenied;

    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'routes-update'), RateLimits.CREATE);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    const { id } = await params;
    if (!id) {
      return NextResponse.json({ error: 'Route ID is required' }, { status: 400 });
    }

    const updatedRouteData = await request.json();

    if (updatedRouteData.stops) {
      const stopsValidation = routeService.validateRouteStops(updatedRouteData.stops);
      if (!stopsValidation.valid) {
        return NextResponse.json({ error: stopsValidation.error }, { status: 400 });
      }
    }

    // M-3 FIX: Explicit allow-list + F-FE-02 preserve totalStops on partial update
    const updated: Record<string, any> = {
      updatedAt: new Date().toISOString(),
    };
    for (const [key, value] of Object.entries(updatedRouteData || {})) {
      if (ALLOWED_ROUTE_FIELDS.has(key)) {
        updated[key] = value;
      }
    }
    if (Array.isArray(updatedRouteData.stops)) {
      updated.totalStops = updatedRouteData.stops.length;
    }
    if (updated.active !== undefined && updated.status === undefined) {
      updated.status = updated.active ? 'active' : 'inactive';
    }

    // Block deactivating a route while an active trip is running on it
    if (String(updated.status || '').toLowerCase() === 'inactive') {
      const supabase = getSupabaseServer();
      const { data: activeTrip } = await supabase
        .from('active_trips')
        .select('trip_id')
        .eq('route_id', id)
        .eq('status', 'active')
        .gt('expires_at', new Date().toISOString())
        .maybeSingle();
      if (activeTrip) {
        return NextResponse.json({ error: 'Cannot deactivate route while an active trip is in progress.' }, { status: 409 });
      }
    }

    const success = await routeService.update(id, updated);
    if (!success) {
      return NextResponse.json({ error: 'Route not found or update failed' }, { status: 404 });
    }

    // Sync denormalized buses.route_name if routeName changed
    if (typeof updated.routeName === 'string' && updated.routeName.trim()) {
      const supabase = getSupabaseServer();
      await supabase
        .from('buses')
        .update({ route_name: updated.routeName.trim(), updated_at: updated.updatedAt })
        .eq('route_id', id);
      const { invalidateBusCache } = await import('@/domains/fleet');
      invalidateBusCache();
    }

    clearRouteCache(id);
    routeService.invalidateRouteCache(id);
    routeService.invalidateRouteCache();
    const { invalidateCapacityRouteCache } = await import('@/domains/fleet/services/capacity-cache');
    invalidateCapacityRouteCache();
    try {
      const { invalidateBusTripSnapshot } = await import('@/lib/services/trip-snapshot-cache');
      invalidateBusTripSnapshot();
    } catch {
      // best-effort
    }

    return NextResponse.json(updated, { headers: rl.headers });
  } catch (error) {
    console.error('Error updating route:', error);
    return NextResponse.json({ error: 'Failed to update route' }, { status: 500 });
  }
}
