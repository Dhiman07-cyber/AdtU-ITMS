import { invalidateBusCache } from '@/domains/fleet';
import { getUserById } from '@/domains/identity';
import { clearStudentAssignmentMemoryCache } from '@/domains/student';
import { adminAuth } from '@/lib/firebase-admin';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { getSupabaseServer } from '@/lib/supabase-server';
import { headers } from 'next/headers';
import { NextResponse } from 'next/server';

export async function PUT(request: Request) {
    try {
        const headersList = await headers();
        const authHeader = headersList.get('authorization') || headersList.get('Authorization');
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
        }

        const token = authHeader.substring(7);
        const decodedToken = await adminAuth.verifyIdToken(token);

        // Check if user is admin or moderator via PostgreSQL (canonical source of truth)
        const user = await getUserById(decodedToken.uid);
        if (!user || !['admin', 'moderator'].includes(user.role)) {
            return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
        }

        const permissionDenied = await requireModeratorPermission(
            { uid: user.id || decodedToken.uid, role: user.role } as any,
            'buses',
            'canEdit'
        );
        if (permissionDenied) return permissionDenied;

        const body = await request.json();
        const { busId, busNumber, capacity, routeId, shift, load, status } = body;
        if (typeof busId !== 'string' || !busId) {
            return NextResponse.json({ success: false, error: 'Bus ID is required' }, { status: 400 });
        }

        const { data: result, error: updateError } = await getSupabaseServer().rpc('update_bus_configuration', {
            p_bus_id: busId,
            p_changes: { busNumber, capacity, routeId, shift, status, morningLoad: load?.morningCount, eveningLoad: load?.eveningCount },
        });
        if (updateError || result?.success !== true) {
            if (updateError) console.error('Guarded bus update failed:', updateError.code);
            const status = [400, 404, 409].includes(result?.status) ? result.status : 503;
            return NextResponse.json({ success: false, error: result?.error || 'Could not save bus configuration' }, { status });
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

        return NextResponse.json({ success: true, message: 'Bus updated successfully' });

    } catch (error: any) {
        console.error('Update bus error:', error);
        return NextResponse.json({ success: false, error: 'An unexpected error occurred' }, { status: 500 });
    }
}
