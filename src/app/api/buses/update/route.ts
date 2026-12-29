import { invalidateBusCache } from '@/domains/fleet';
import { clearStudentAssignmentMemoryCache } from '@/domains/student';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';

export async function PUT(request: Request) {
    try {
        const auth = await verifyApiAuth(request, ['admin', 'moderator']);
        if (!auth.authenticated) return auth.response;

        const permissionDenied = await requireModeratorPermission(auth, 'buses', 'canEdit');
        if (permissionDenied) return permissionDenied;

        const rl = await applyRateLimit(createRateLimitId(auth.uid, 'buses-update'), RateLimits.CREATE);
        if (!rl.allowed) {
            return NextResponse.json({ success: false, error: 'Too many requests' }, { status: 429, headers: rl.headers });
        }

        const body = await request.json();
        const { busId, busNumber, capacity, routeId, shift, status } = body || {};
        if (typeof busId !== 'string' || !busId.trim()) {
            return NextResponse.json({ success: false, error: 'Bus ID is required' }, { status: 400 });
        }

        // SECURITY: Enforce buses.canReassign when a moderator attempts to change a bus's assigned route
        if (auth.role === 'moderator' && routeId !== undefined) {
            const { data: currentBus } = await getSupabaseServer()
                .from('buses')
                .select('route_id')
                .eq('id', busId.trim())
                .maybeSingle();
            if (currentBus && routeId !== currentBus.route_id) {
                const reassignDenied = await requireModeratorPermission(auth, 'buses', 'canReassign');
                if (reassignDenied) return reassignDenied;
            }
        }

        if (capacity !== undefined) {
            const parsedCap = Number(capacity);
            if (!Number.isInteger(parsedCap) || parsedCap < 1 || parsedCap > 200) {
                return NextResponse.json({ success: false, error: 'Capacity must be an integer between 1 and 200' }, { status: 400 });
            }
        }

        // H-5 FIX: Never forward caller-supplied morningLoad/eveningLoad; RPC computes authoritative loads from student_profiles.
        const { data: result, error: updateError } = await getSupabaseServer().rpc('update_bus_configuration', {
            p_bus_id: busId.trim(),
            p_changes: { busNumber, capacity, routeId, shift, status },
        });
        if (updateError || result?.success !== true) {
            if (updateError) console.error('Guarded bus update failed:', updateError.code);
            const errStatus = [400, 404, 409].includes(result?.status) ? result.status : 503;
            return NextResponse.json({ success: false, error: result?.error || 'Could not save bus configuration' }, { status: errStatus });
        }

        invalidateBusCache(busId);
        invalidateBusCache();
        clearStudentAssignmentMemoryCache();
        const { invalidateCapacityRouteCache } = await import('@/domains/fleet/services/capacity-cache');
        invalidateCapacityRouteCache();

        if (result.routeChanged) {
            try {
                const { invalidateBusTripSnapshot } = await import('@/lib/services/trip-snapshot-cache');
                invalidateBusTripSnapshot(busId);
            } catch (snapErr) {
                console.warn('[buses/update] Bus snapshot invalidation warning:', snapErr);
            }
            try {
                const { invalidateRouteCache } = await import('@/domains/route');
                invalidateRouteCache();
            } catch (routeErr) {
                console.warn('[buses/update] Route cache invalidation warning:', routeErr);
            }
            try {
                const { invalidateStudentAssignmentCache } = await import('@/domains/student');
                await invalidateStudentAssignmentCache('*');
            } catch (assignErr) {
                console.warn('[buses/update] Wildcard student cache invalidation warning:', assignErr);
            }
        }

        return NextResponse.json({ success: true, message: 'Bus updated successfully' }, { headers: rl.headers });

    } catch (error: any) {
        console.error('Update bus error:', error);
        return NextResponse.json({ success: false, error: 'An unexpected error occurred' }, { status: 500 });
    }
}
