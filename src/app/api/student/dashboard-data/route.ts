import { getBusById } from '@/domains/fleet';
import { getCachedDriverDisplay } from '@/lib/services/driver-display-cache';
import * as routeService from '@/domains/route';
import { getByUid } from '@/domains/student';
import { getTransportEntitlement } from '@/lib/entitlement/transport-entitlement';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { getSharedBusTripSnapshot } from '@/lib/services/trip-snapshot-cache';
import { getSupabaseServer } from '@/lib/supabase-server';
import { isShiftCompatible, getBusIdVariations } from '@/lib/utils';
import { isWaitingFlagExpired } from '@/lib/waiting-flag-helpers';
import { NextResponse } from 'next/server';

/**
 * GET /api/student/dashboard-data
 * 
 * COMPREHENSIVE DASHBOARD DATA FETCH
 * Fetches student profile, bus, route, driver, and live trip status with coalesced singleflight caching.
 */
export const GET = withSecurity(
    async (request, { auth }) => {
        const uid = auth.uid;
        const supabase = getSupabaseServer();

        // 1. Fetch Student Profile and Application fallback in parallel
        const [studentDataRes, appRes] = await Promise.all([
            getByUid(uid).catch(() => null),
            supabase
                .from('applications')
                .select('application_id, application_type, state, applicant_email, form_data, target_session, bus_id, route_id, stop_name, shift, created_at')
                .eq('applicant_uid', uid)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle(),
        ]);

        let studentData = studentDataRes as Record<string, any> | null;
        const appRow = appRes?.data;

        // F-FE-01: Preserve authoritative student_profiles.status — never overwrite
        // suspended, inactive, revoked, expired, or pending_deletion to 'active'.
        let renewalApplication: any = null;
        if (studentData) {
            if (appRow && (appRow.application_type === 'renewal' || appRow.form_data?.isRenewal) &&
                ['submitted', 'awaiting_verification', 'pending_seat_allocation'].includes(appRow.state)) {
                renewalApplication = appRow;
            }
        } else if (appRow) {
            const appState = appRow.state;
            let reason: any = 'application_submitted';
            if (appState === 'verified_upcoming') reason = 'verified_upcoming';
            else if (appState === 'pending_seat_allocation') reason = 'pending_seat_allocation';

            return NextResponse.json({
                student: {
                    uid,
                    fullName: appRow.form_data?.fullName || appRow.applicant_email,
                    status: appState,
                    state: appState,
                    applicationId: appRow.application_id,
                    targetSession: appRow.target_session || appRow.form_data?.sessionInfo,
                    busId: appRow.bus_id || appRow.form_data?.busId,
                    routeId: appRow.route_id || appRow.form_data?.routeId,
                    stop_name: appRow.stop_name || appRow.form_data?.stop_name || appRow.form_data?.stopName,
                    shift: appRow.shift || appRow.form_data?.shift || 'Morning',
                },
                application: appRow,
                renewalApplication: null,
                bus: null,
                route: null,
                driver: null,
                tripActive: false,
                tripData: null,
                entitled: false,
                entitlementReason: reason,
            });
        } else {
            return NextResponse.json({
                student: null,
                renewalApplication: null,
                bus: null,
                route: null,
                driver: null,
                tripActive: false,
                tripData: null,
                entitled: false,
                entitlementReason: 'no_account',
            });
        }

        // CANONICAL entitlement gate (Phase 3)
        const entitlement = getTransportEntitlement(studentData);
        if (!entitlement.entitled) {
            return NextResponse.json({
                student: studentData,
                renewalApplication,
                bus: null,
                route: null,
                driver: null,
                tripActive: false,
                tripData: null,
                entitled: false,
                entitlementReason: entitlement.reason,
            });
        }

        // FIX 21 & 22: Parallelize Bus Lookup and Student Route Lookup
        const rawBusId = studentData.busId || studentData.bus_id || studentData.assignedBusId;
        const studentRouteCandidate = studentData.routeId || studentData.route_id || studentData.assignedRouteId;

        async function lookupBus(): Promise<any | null> {
            if (!rawBusId) return null;
            const busVariations = getBusIdVariations(rawBusId);
            const { data: busesById } = await supabase
                .from('buses')
                .select('*')
                .in('id', busVariations.length > 0 ? busVariations : [rawBusId])
                .limit(1);
            let found = busesById?.[0] || null;

            if (!found && busVariations.length > 0) {
                const { data: busesByNum } = await supabase
                    .from('buses')
                    .select('*')
                    .in('bus_number', busVariations)
                    .limit(1);
                found = busesByNum?.[0] || null;
            }
            if (!found) {
                found = await getBusById(rawBusId).catch(() => null);
            }
            return found;
        }

        async function lookupRoute(candidate: string): Promise<any | null> {
            const cleanRoute = candidate.replace(/^route_/i, '').trim();
            const routeVariations = Array.from(new Set([
                candidate.trim(),
                `route_${cleanRoute}`,
                cleanRoute,
                `Route-${cleanRoute}`,
                `Route ${cleanRoute}`
            ]));

            const { data: routesById } = await supabase
                .from('routes')
                .select('*')
                .in('id', routeVariations)
                .limit(1);
            if (routesById?.[0]) return routesById[0];

            const { data: routesByName } = await supabase
                .from('routes')
                .select('*')
                .in('route_name', routeVariations)
                .limit(1);
            if (routesByName?.[0]) return routesByName[0];

            return await routeService.getById(candidate).catch(() => null);
        }

        const [busRes, initialRouteRes] = await Promise.all([
            lookupBus(),
            typeof studentRouteCandidate === 'string' && studentRouteCandidate.trim().length > 0
                ? lookupRoute(studentRouteCandidate)
                : Promise.resolve(null),
        ]);

        let busData: any = busRes;
        if (busData?.id) {
            studentData.busId = busData.id;
            studentData.bus_id = busData.id;
        }
        const canonicalBusId = busData?.id || rawBusId;

        const busRouteCandidate = busData?.routeId || busData?.route_id;
        const routeCandidates = Array.from(
            new Set([studentRouteCandidate, busRouteCandidate].filter((v): v is string => typeof v === 'string' && v.trim().length > 0))
        );

        let dbRoute: any = initialRouteRes;
        if (!dbRoute && typeof busRouteCandidate === 'string' && busRouteCandidate.trim().length > 0 && busRouteCandidate !== studentRouteCandidate) {
            dbRoute = await lookupRoute(busRouteCandidate);
        }

        // 2. Parallelize trip snapshot and waiting flag reads:
        const [tripSnapshot, waitingFlagRes] = await Promise.all([
            canonicalBusId ? getSharedBusTripSnapshot(canonicalBusId) : Promise.resolve(null),
            supabase.from('waiting_flags').select('id, student_uid, bus_id, status, trip_id, stop_name, created_at, expires_at, dispatch_review').eq('student_uid', uid).in('status', ['raised', 'acknowledged', 'waiting']).limit(1)
        ]);

        // Final fallback: if neither student nor bus row resolved a route, try the active trip's route_id
        if (!dbRoute && tripSnapshot?.tripData?.routeId && !routeCandidates.includes(tripSnapshot.tripData.routeId)) {
            dbRoute = await lookupRoute(tripSnapshot.tripData.routeId);
        }

        // Process Bus & Route (normalize snake_case PG columns to camelCase while preserving raw fields)
        const bus = busData ? {
            ...busData,
            busId: busData.id || busData.busId,
            busNumber: busData.bus_number || busData.busNumber,
            routeId: busData.route_id || busData.routeId,
            routeName: busData.route_name || busData.routeName,
            totalCapacity: busData.capacity ?? busData.totalCapacity,
            currentMembers: busData.current_members ?? busData.currentMembers ?? 0,
            morningLoad: busData.morning_load ?? busData.morningLoad ?? 0,
            eveningLoad: busData.evening_load ?? busData.eveningLoad ?? 0,
            primaryDriverUid: busData.primary_driver_uid || busData.driver_uid || busData.primaryDriverUid,
            driverName: busData.driver_name || busData.driverName,
        } : null;
        const route = dbRoute ? {
            ...dbRoute,
            routeId: dbRoute.id || dbRoute.routeId,
            routeName: dbRoute.route_name || dbRoute.routeName,
            stops: Array.isArray(dbRoute.stops) ? dbRoute.stops : [],
            totalStops: Array.isArray(dbRoute.stops) ? dbRoute.stops.length : 0,
            active: dbRoute.status ? dbRoute.status === 'active' : true,
        } : null;

        // Process Trip Status (Match student shift strictly with trip shift)
        const studentShift = studentData.shift;
        let isTripActive = tripSnapshot?.tripActive ?? false;
        const tripData = tripSnapshot?.tripData || null;

        if (isTripActive && tripData) {
            if (!studentShift || !isShiftCompatible(studentShift, tripData.shift)) {
                isTripActive = false;
            }
        }

        // Process Driver (2-Tier Authority: Live On-Duty Driver -> Primary Driver -> Relief Pool Fallback)
        let driver: any = null;

        if (isTripActive && tripData?.driverUid) {
            const liveDriver = await getCachedDriverDisplay(tripData.driverUid, supabase);

            if (liveDriver) {
                driver = {
                    uid: liveDriver.uid,
                    fullName: liveDriver.fullName,
                    driverName: liveDriver.fullName,
                    name: liveDriver.fullName,
                    phone: liveDriver.phone,
                    profilePhotoUrl: liveDriver.profilePhotoUrl,
                    joiningDate: liveDriver.joiningDate,
                    driverStatus: 'on_duty_live',
                    activeShift: tripData.shift,
                };
            } else {
                driver = {
                    uid: tripData.driverUid,
                    fullName: 'Active Transit Driver',
                    driverName: 'Active Transit Driver',
                    name: 'Active Transit Driver',
                    driverStatus: 'on_duty_live',
                    activeShift: tripData.shift,
                };
            }
        } else {
            // Bus is Off-Duty: resolve Primary Driver (shift-aware, then last trip history)
            let primaryDriverUid = bus?.primaryDriverUid || bus?.driverUID || bus?.primary_driver_uid || bus?.driver_uid;

            if (!primaryDriverUid && canonicalBusId) {
                const busVars = getBusIdVariations(canonicalBusId);
                const queryVars = busVars.length > 0 ? busVars : [canonicalBusId];
                const normalizedStudentShift = String(studentShift || '').trim().toLowerCase();

                // Query driver_profiles cleanly without fragile .or() string interpolation
                const [{ data: byBusId }, { data: byAssignedBusId }] = await Promise.all([
                    supabase
                        .from('driver_profiles')
                        .select('uid, shift, status')
                        .in('bus_id', queryVars),
                    supabase
                        .from('driver_profiles')
                        .select('uid, shift, status')
                        .in('assigned_bus_id', queryVars),
                ]);

                const candidateMap = new Map<string, { uid: string; shift: string; status: string }>();
                for (const row of [...(byBusId || []), ...(byAssignedBusId || [])]) {
                    if (row?.uid && !candidateMap.has(row.uid)) {
                        candidateMap.set(row.uid, {
                            uid: row.uid,
                            shift: String(row.shift || '').trim().toLowerCase(),
                            status: String(row.status || '').trim().toLowerCase(),
                        });
                    }
                }
                const activeCandidates = Array.from(candidateMap.values()).filter(
                    (d) => d.status !== 'suspended' && d.status !== 'inactive'
                );

                // 1) Exact shift match (Morning -> Morning, Evening -> Evening)
                const exactShiftMatches = normalizedStudentShift
                    ? activeCandidates.filter((d) => d.shift === normalizedStudentShift)
                    : [];
                // 2) 'both' shift driver
                const bothShiftMatches = activeCandidates.filter((d) => d.shift === 'both');

                if (exactShiftMatches.length === 1 && bothShiftMatches.length === 0) {
                    primaryDriverUid = exactShiftMatches[0].uid;
                } else if (activeCandidates.length === 1) {
                    primaryDriverUid = activeCandidates[0].uid;
                } else if (exactShiftMatches.length === 1) {
                    primaryDriverUid = exactShiftMatches[0].uid;
                } else if (bothShiftMatches.length === 1 && exactShiftMatches.length === 0) {
                    primaryDriverUid = bothShiftMatches[0].uid;
                }

                // 3) Fallback / tie-breaker: most recent driver from driver_trip_history
                if (!primaryDriverUid) {
                    const { data: recentTrips } = await supabase
                        .from('driver_trip_history')
                        .select('driver_id, shift')
                        .in('bus_id', queryVars)
                        .not('driver_id', 'is', null)
                        .order('end_time', { ascending: false, nullsFirst: false })
                        .order('start_time', { ascending: false })
                        .limit(5);

                    const shiftMatchedTrip = normalizedStudentShift
                        ? (recentTrips || []).find(
                              (t: any) =>
                                  t.driver_id &&
                                  isShiftCompatible(normalizedStudentShift, t.shift)
                          )
                        : null;
                    const chosenTrip = shiftMatchedTrip || recentTrips?.[0];
                    if (chosenTrip?.driver_id) {
                        primaryDriverUid = chosenTrip.driver_id;
                    } else if (activeCandidates.length > 0) {
                        primaryDriverUid = activeCandidates[0].uid;
                    }
                }
            }

            if (primaryDriverUid) {
                const primaryDriver = await getCachedDriverDisplay(primaryDriverUid, supabase);

                if (primaryDriver) {
                    driver = {
                        uid: primaryDriver.uid,
                        fullName: primaryDriver.fullName,
                        driverName: primaryDriver.fullName,
                        name: primaryDriver.fullName,
                        phone: primaryDriver.phone,
                        profilePhotoUrl: primaryDriver.profilePhotoUrl,
                        joiningDate: primaryDriver.joiningDate,
                        driverStatus: 'off_duty_primary',
                    };
                } else if (bus?.driverName || bus?.driver_name) {
                    driver = {
                        uid: primaryDriverUid,
                        fullName: bus.driverName || bus.driver_name,
                        driverName: bus.driverName || bus.driver_name,
                        name: bus.driverName || bus.driver_name,
                        driverStatus: 'off_duty_primary',
                    };
                }
            } else if (bus?.driverName || bus?.driver_name) {
                driver = {
                    fullName: bus.driverName || bus.driver_name,
                    driverName: bus.driverName || bus.driver_name,
                    name: bus.driverName || bus.driver_name,
                    driverStatus: 'off_duty_primary',
                };
            } else {
                driver = {
                    fullName: 'Transit Relief Pool Operator',
                    driverName: 'Transit Relief Pool Operator',
                    name: 'Transit Relief Pool Operator',
                    driverStatus: 'relief_pool',
                };
            }
        }

        const flagCandidate = waitingFlagRes?.data?.[0];
        const isFlagExpired = isWaitingFlagExpired(flagCandidate);
        const activeWaitingFlag = (isTripActive && tripData && flagCandidate && !isFlagExpired && flagCandidate.trip_id === tripData.tripId)
            ? flagCandidate
            : null;

        const formattedTripData = (isTripActive && tripData) ? {
            ...tripData,
            trip_id: tripData.tripId,
            driver_id: tripData.driverUid,
            start_time: tripData.startedAt,
            last_heartbeat: tripData.lastUpdated,
        } : null;

        return NextResponse.json({
            student: studentData,
            renewalApplication,
            bus,
            route,
            driver,
            tripActive: isTripActive,
            tripData: formattedTripData,
            activeWaitingFlag,
            entitled: true,
            entitlementReason: entitlement.reason,
        });
    },
    {
        requiredRoles: ['student'],
        rateLimit: RateLimits.READ
    }
);
