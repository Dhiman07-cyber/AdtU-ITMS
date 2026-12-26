import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { getSupabaseServer } from '@/lib/supabase-server';
import { normalizeBusId } from '@/lib/utils';
import { NextResponse } from 'next/server';

export const GET = withSecurity(
  async (request, { auth }) => {
    const supabase = getSupabaseServer();
    const now = new Date().toISOString();

    const [busesRes, activeTripsRes, driverRes] = await Promise.all([
      supabase
        .from('buses')
        .select('id, bus_number, status, route_id, route_name, capacity')
        .neq('status', 'inactive')
        .order('bus_number'),
      supabase
        .from('active_trips')
        .select('trip_id, bus_id, driver_id, status, expires_at, start_time')
        .eq('status', 'active')
        .gt('expires_at', now),
      supabase.from('driver_profiles')
        .select('status, assigned_bus_id, bus_id, is_reserved')
        .eq('uid', auth.uid)
        .maybeSingle(),
    ]);

    const error = busesRes.error ?? activeTripsRes.error ?? driverRes.error;
    if (error) {
      console.error('Available buses lookup failed', error.code);
      return NextResponse.json({ error: 'Available buses temporarily unavailable' }, { status: 503 });
    }

    const driver = driverRes.data;
    if (!driver || !['active', 'reserved'].includes(driver.status?.trim().toLowerCase())) {
      return NextResponse.json({ error: 'Driver access is unavailable' }, { status: 403 });
    }

    const activeTripsMap = new Map<string, any>();
    (activeTripsRes.data || []).forEach((trip) => {
      activeTripsMap.set(trip.bus_id, trip);
    });

    const assignedBus = normalizeBusId(driver.assigned_bus_id || driver.bus_id);
    const enrichedBuses = (busesRes.data || []).filter(bus =>
      !assignedBus || driver.is_reserved || normalizeBusId(bus.id) === assignedBus ||
      activeTripsMap.get(bus.id)?.driver_id === auth.uid
    ).map((bus) => {
      const activeTrip = activeTripsMap.get(bus.id);
      const isInTrip = !!activeTrip;
      const canHandover = isInTrip && activeTrip.driver_id !== auth.uid;
      const isOperatedByMe = isInTrip && activeTrip.driver_id === auth.uid;

      return {
        ...bus,
        isInTrip,
        is_in_trip: isInTrip,
        canHandover,
        can_handover: canHandover,
        isOperatedByOther: false,
        is_operated_by_other: false,
        isOperatedByMe,
        is_operated_by_me: isOperatedByMe,
        activeDriverId: activeTrip?.driver_id || null,
        active_driver_id: activeTrip?.driver_id || null,
        tripId: activeTrip?.trip_id || null,
      };
    });

    return NextResponse.json({ buses: enrichedBuses });
  },
  {
    requiredRoles: ['driver'],
    rateLimit: RateLimits.READ,
  },
);
