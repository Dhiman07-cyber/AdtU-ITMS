import { getBusById } from '@/domains/fleet/services/fleet.service';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { NextResponse } from 'next/server';

// D6 Fleet — Bus view (authenticated). Runtime owner: PostgreSQL.

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator', 'driver', 'student']);
    if (!auth.authenticated) return auth.response;

    if (auth.role === 'moderator') {
      const denied = await requireModeratorPermission(auth, 'buses', 'canView');
      if (denied) return denied;
    }

    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'bus-view'), RateLimits.READ);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    const { id } = await params;
    if (!id) return NextResponse.json({ error: 'Bus ID is required' }, { status: 400 });

    const bus = await getBusById(id);
    if (!bus) return NextResponse.json({ error: 'Bus not found' }, { status: 404 });

    const isStaff = auth.role === 'admin' || auth.role === 'moderator';
    if (!isStaff) {
      return NextResponse.json({
        id: bus.id || bus.busId,
        busId: bus.busId || bus.id,
        busNumber: bus.busNumber,
        plateNumber: (bus as any).plateNumber || bus.busNumber,
        routeId: bus.routeId,
        routeName: bus.routeName,
        shift: bus.shift,
        status: bus.status,
        capacity: bus.capacity,
      }, { headers: rl.headers });
    }

    return NextResponse.json(bus, { headers: rl.headers });
  } catch (error: any) {
    console.error('Error fetching bus data:', error);
    return NextResponse.json({ error: 'Failed to fetch bus data' }, { status: 500 });
  }
}
