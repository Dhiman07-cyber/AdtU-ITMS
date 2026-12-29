import { isPickupBlockActive } from '@/lib/pickup-blocks';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { getSupabaseServer } from '@/lib/supabase-server';
import { getBusIdVariations, isShiftCompatible } from '@/lib/utils';
import { isWaitingFlagExpired } from '@/lib/waiting-flag-helpers';
import { deletePickupPoint, getPickupPointsForBus } from '@/domains/gps/services/pickup-runtime';
import { NextResponse } from 'next/server';

/**
 * GET /api/driver/dashboard-data
 * 
 * COMPREHENSIVE DRIVER DASHBOARD DATA FETCH
 * Parallelizes: Driver Profile, Assigned Bus, Route, Student Count, and Trip Status.
 * D9: All reads from Supabase (PostgreSQL) — no Firestore.
 */
export const GET = withSecurity(
    async (request, { auth }) => {
        const uid = auth.uid;
        const supabase = getSupabaseServer();

        // 1 & 2. Fetch Driver Profile and Active Trip in PARALLEL
        const [profileQueryRes, activeTripRes] = await Promise.all([
            supabase
                .from('driver_profiles')
                .select('uid, full_name, license_number, employee_id, joining_date, status, bus_id, route_id, assigned_bus_id, assigned_route_id, shift, phone, profile_photo_url')
                .eq('uid', uid)
                .maybeSingle(),
            supabase
                .from('active_trips')
                .select('trip_id, bus_id, route_id, shift, status, start_time')
                .eq('driver_id', uid)
                .eq('status', 'active')
                .gt('expires_at', new Date().toISOString())
                .maybeSingle()
        ]);

        if (profileQueryRes.error || activeTripRes.error) {
            return NextResponse.json({ error: 'Driver trip information is temporarily unavailable.' }, { status: 503 });
        }
        const driverProfile = profileQueryRes.data;

        // F-DRV-02: Never auto-provision/resurrect a deleted driver_profiles row on a read endpoint
        if (!driverProfile) {
            return NextResponse.json(
                { error: 'Driver profile not found or account has been removed.' },
                { status: 403 }
            );
        }

        const activeTrip = activeTripRes.data;
        const isTripActive = !!activeTrip;

        // 2-Tier Authority Resolution:
        // Tier 1 (On-Duty Active Trip Authority):
        // If an active trip exists, busId, routeId, and shift come 100% from active_trips.
        let busId = activeTrip?.bus_id || null;
        let routeId = activeTrip?.route_id || null;
        let isPrimaryBus = false;
        let isReliefPool = false;

        // Tier 2 (Off-Duty Primary Bus Fallback):
        if (!isTripActive) {
            let primaryBusQuery = null;
            if (driverProfile.bus_id) {
                primaryBusQuery = await supabase.from('buses').select('id, route_id').eq('id', driverProfile.bus_id).maybeSingle();
            }
            if (!primaryBusQuery?.data) {
                primaryBusQuery = await supabase
                    .from('buses')
                    .select('id, route_id')
                    .or(`primary_driver_uid.eq.${uid},driver_uid.eq.${uid}`)
                    .maybeSingle();
            }

            if (primaryBusQuery?.data) {
                busId = primaryBusQuery.data.id;
                routeId = primaryBusQuery.data.route_id;
                isPrimaryBus = true;
            } else {
                isReliefPool = true;
            }
        }

        // 3. Fetch Bus details, Route details, Active Roster, Active Waiting Flags, and Fleet Summary
        const now = new Date().toISOString();
        const busVariations = busId ? getBusIdVariations(busId) : [];
        const [busResult, routeResult, waitingFlagsRes, allBusesRes, allActiveTripsRes, activeRosterRes, blockedRes] = await Promise.all([
            busId
                ? supabase.from('buses').select('id, bus_number, status, current_members, capacity, route_id, morning_load, evening_load, shift').in('id', busVariations).maybeSingle()
                : Promise.resolve({ data: null, error: null }),
            routeId
                ? supabase.from('routes').select('id, route_name, stops').eq('id', routeId).maybeSingle()
                : Promise.resolve({ data: null, error: null }),
            activeTrip && busVariations.length > 0
                ? supabase.from('waiting_flags').select('id, student_uid, student_name, bus_id, route_id, stop_name, status, created_at, expires_at, message, dispatch_review').in('bus_id', busVariations).eq('trip_id', activeTrip.trip_id).eq('dispatch_review', false).in('status', ['raised', 'waiting', 'acknowledged']).order('created_at', { ascending: false })
                : Promise.resolve({ data: null, error: null }),
            // Fleet overview for available buses
            supabase.from('buses').select('id, bus_number, status').neq('status', 'inactive'),
            supabase.from('active_trips').select('bus_id').eq('status', 'active').gt('expires_at', now),
            // Single student_profiles query: feeds counts + offline roster cache
            busVariations.length > 0
                ? supabase.from('student_profiles').select('uid, full_name, enrollment_id, stop_name, shift, status, valid_until, soft_block, profile_photo_url').in('bus_id', busVariations).eq('status', 'active')
                : Promise.resolve({ data: [] }),
            supabase.from('pickup_driver_blocks').select('student_uid, reason, updated_at, expires_at').eq('driver_uid', uid).eq('active', true).order('updated_at', { ascending: false }),
        ]);

        const bus = busResult.data || null;
        const route = routeResult.data || null;
        const allBusStudents = (activeRosterRes as any)?.data || [];
        const studentCount = allBusStudents.length > 0 ? allBusStudents.length : (bus?.current_members ?? 0);
        const morningCount = allBusStudents.length > 0
            ? allBusStudents.filter((s: any) => s.shift === 'Morning').length
            : (bus?.morning_load ?? 0);
        const eveningCount = allBusStudents.length > 0
            ? allBusStudents.filter((s: any) => s.shift === 'Evening').length
            : (bus?.evening_load ?? 0);

        const occupiedBusIds = new Set((allActiveTripsRes.data || []).map((t: any) => t.bus_id));
        const availableBusesCount = (allBusesRes.data || []).filter((b: any) => !occupiedBusIds.has(b.id)).length;
        const totalBusesCount = (allBusesRes.data || []).length;

        if (waitingFlagsRes.error) {
            return NextResponse.json({ error: 'The pickup queue is temporarily unavailable.' }, { status: 503 });
        }
        const allCandidateFlags = waitingFlagsRes.data || [];
        const rosterPhotos = new Map((activeRosterRes.data || []).map(student => [student.uid, student.profile_photo_url]));
        const expiredFlags = allCandidateFlags.filter((f: any) => isWaitingFlagExpired(f));
        if (expiredFlags.length > 0) {
            await Promise.allSettled([
                ...expiredFlags.map((f: any) => deletePickupPoint(f.bus_id, f.id)),
                supabase.from('waiting_flags').update({ status: 'expired' }).in('id', expiredFlags.map((f: any) => f.id)).in('status', ['raised', 'waiting', 'acknowledged']),
            ]);
        }

        const rawFlags = allCandidateFlags.filter((f: any) => !isWaitingFlagExpired(f));
        const ephemeralPoints = (activeTrip?.bus_id && rawFlags.length > 0)
            ? await getPickupPointsForBus(activeTrip.bus_id).catch(() => new Map())
            : new Map();

        const waitingFlags = rawFlags.map((f: any) => {
            const candidate = ephemeralPoints.get(f.id);
            const pt = candidate?.tripId === activeTrip?.trip_id && candidate?.busId === f.bus_id
                && candidate?.studentUid === f.student_uid ? candidate : null;
            const lat = pt && !pt.noLocation ? (pt.lat ?? null) : null;
            const lng = pt && !pt.noLocation ? (pt.lng ?? null) : null;
            const locationAvailable = lat !== null && lng !== null;
            const locationApproximate = Boolean(locationAvailable && pt?.approximate);
            return {
                id: f.id,
                student_uid: f.student_uid,
                studentUid: f.student_uid,
                student_name: f.student_name || 'Student',
                studentName: f.student_name || 'Student',
                student_profile_photo: rosterPhotos.get(f.student_uid) ?? null,
                bus_id: f.bus_id,
                busId: f.bus_id,
                route_id: f.route_id,
                routeId: f.route_id,
                stop_name: f.stop_name || (locationAvailable ? (locationApproximate ? 'Approximate location' : 'Pickup location') : 'Location unavailable'),
                stop_lat: lat,
                stop_lng: lng,
                lat,
                lng,
                accuracy: locationAvailable ? (pt?.accuracy ?? null) : null,
                location_available: locationAvailable,
                location_approximate: locationApproximate,
                status: f.status,
                created_at: f.created_at,
                createdAt: f.created_at,
                message: f.message || null,
            };
        });

        const formattedBus = bus ? {
            ...bus,
            busId: bus.id,
            busNumber: bus.bus_number,
            currentMembers: studentCount,
            totalCapacity: bus.capacity,
            load: {
                morningCount,
                eveningCount,
            }
        } : null;

        const formattedRoute = route ? {
            ...route,
            routeId: route.id,
            routeName: route.route_name,
            stops: Array.isArray(route.stops) ? route.stops : [],
            totalStops: Array.isArray(route.stops) ? route.stops.length : 0
        } : null;

        const nowMs = Date.now();
        const activeRoster = allBusStudents
            .filter((s: any) => (!s.soft_block || Date.parse(s.soft_block) > nowMs))
            .filter((s: any) => !activeTrip?.shift || (Boolean(s.shift) && isShiftCompatible(s.shift, activeTrip.shift)))
            .map((s: any) => ({
                uid: s.uid,
                fullName: s.full_name || 'Student',
                enrollmentId: s.enrollment_id || '',
                stopName: s.stop_name || '',
                shift: s.shift || 'Morning',
                status: s.status || 'active',
                validUntil: s.valid_until || null,
                softBlock: s.soft_block || null,
                profilePhotoUrl: s.profile_photo_url || null,
            }));

        const activeBlockedRows = ((blockedRes as any)?.data || []).filter((b: any) =>
            isPickupBlockActive({ active: true, expires_at: b.expires_at }, nowMs)
        );
        const rosterNameByUid = new Map<string, string>(
            allBusStudents.map((s: any) => [s.uid, s.full_name || s.enrollment_id || s.uid])
        );
        const missingBlockedUids = activeBlockedRows
            .map((b: any) => b.student_uid)
            .filter((sUid: string) => sUid && !rosterNameByUid.has(sUid));
        if (missingBlockedUids.length > 0) {
            const { data: extraStudents } = await supabase
                .from('student_profiles')
                .select('uid, full_name, enrollment_id')
                .in('uid', missingBlockedUids);
            for (const s of extraStudents || []) {
                rosterNameByUid.set(s.uid, s.full_name || s.enrollment_id || s.uid);
            }
        }
        const blockedStudents = activeBlockedRows.map((b: any) => ({
            ...b,
            studentName: rosterNameByUid.get(b.student_uid) || b.student_uid,
        }));

        return NextResponse.json({
            driver: {
                ...driverProfile,
                fullName: driverProfile.full_name,
                licenseNumber: driverProfile.license_number,
                employeeId: driverProfile.employee_id,
                driverId: driverProfile.employee_id,
                joiningDate: driverProfile.joining_date,
                shift: driverProfile.shift || bus?.shift || null,
                phone: driverProfile.phone || null,
                profilePhotoUrl: driverProfile.profile_photo_url || null,
                busId,
                routeId,
                isPrimaryBus,
                isReliefPool,
            },
            bus: formattedBus,
            route: formattedRoute,
            studentCount,
            isPrimaryBus,
            isReliefPool,
            tripActive: isTripActive,
            fleetSummary: {
                availableBusesCount,
                totalBusesCount,
            },
            waitingFlags,
            blockedStudents,
            activeRoster,
            tripData: activeTrip ? {
                tripId: activeTrip.trip_id,
                busId: activeTrip.bus_id,
                routeId: activeTrip.route_id,
                shift: activeTrip.shift,
                startTime: activeTrip.start_time,
            } : null
        });
    },
    {
        requiredRoles: ['driver'],
        rateLimit: RateLimits.READ
    }
);
