import { requireTransportEntitlement } from '@/lib/entitlement/require-transport-entitlement';
import { isPickupBlockActive } from '@/lib/pickup-blocks';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { TripStatusQuerySchema } from '@/lib/security/validation-schemas';
import { getStudentProfileAndShift } from '@/lib/student-shift-resolver';
import { getSupabaseServer } from '@/lib/supabase-server';
import { isShiftCompatible, isMatchingBusId } from '@/lib/utils';
import { getSharedBusTripSnapshot } from '@/lib/services/trip-snapshot-cache';
import { recoverPickupPoint } from '@/domains/gps/services/recover-pickup-point';
import { NextResponse } from 'next/server';

/**
 * GET /api/student/trip-status
 * 
 * Check if there's an active trip for a given bus.
 * Uses service role key to bypass RLS policies.
 * Employs Singleflight deduplication and a 3s shared snapshot cache (Optimization 1).
 */
export const GET = withSecurity(
    async (request, { auth }) => {
        // Phase 3 — students may only see live trip status while they own transport
        // access. Staff (driver/admin/moderator) are exempt from this gate.
        let studentRecord: Record<string, any> | null = null;
        if (auth.role === 'student') {
            const gate = await requireTransportEntitlement(auth.uid);
            if (!gate.ok) return (gate as any).response;
            studentRecord = gate.student;
        }

        // Extract busId from URL parameters for GET request
        const url = new URL(request.url);
        const busId = url.searchParams.get('busId');

        if (!busId) {
            return NextResponse.json({
                tripActive: false,
                error: 'busId is required',
                tripData: null
            }, { status: 400 });
        }

        // Resolve student profile once — reused for both the bus-assignment security
        // check and the shift-compatibility check below.
        // PERF: Reuses the student record already loaded by requireTransportEntitlement()
        // to eliminate an unnecessary second PostgREST query to student_profiles.
        let studentProfile: { busId?: string | null; shift?: string | null } | null = null;
        if (auth.role === 'student') {
            if (studentRecord) {
                const { normalizeShift } = await import('@/lib/utils/shift-utils');
                studentProfile = {
                    busId: studentRecord.busId || studentRecord.bus_id || null,
                    shift: normalizeShift(studentRecord.shift),
                };
            } else {
                studentProfile = await getStudentProfileAndShift(auth.uid);
            }
            const studentBusId = studentProfile.busId;
            if (!studentBusId || !isMatchingBusId(studentBusId, busId)) {
                return NextResponse.json({
                    tripActive: false,
                    error: 'Forbidden: You are not assigned to this bus',
                    tripData: null
                }, { status: 403 });
            }
        }

        let snapshot: Awaited<ReturnType<typeof getSharedBusTripSnapshot>>;
        try {
            snapshot = await getSharedBusTripSnapshot(busId, true);
        } catch (error) {
            console.error('Could not load current trip status:', error);
            return NextResponse.json({ error: 'Trip status is temporarily unavailable' }, { status: 503 });
        }

        if (!snapshot.tripActive || !snapshot.tripData) {
            return NextResponse.json({
                tripActive: false,
                authorityGeneration: snapshot.authorityGeneration,
                tripData: null,
                activeWaitingFlag: null,
            });
        }

        // Check shift compatibility for student role using already-resolved profile.
        if (auth.role === 'student' && studentProfile) {
            if (!studentProfile.shift || !isShiftCompatible(studentProfile.shift, snapshot.tripData.shift)) {
                return NextResponse.json({
                    tripActive: false,
                    authorityGeneration: snapshot.authorityGeneration,
                    tripData: null,
                    reason: 'shift_mismatch',
                    activeWaitingFlag: null,
                });
            }
        }

        let activeWaitingFlag = null;
        let recentPickupOutcome = null;
        let pickupBlocked: { active: true; expires_at: string | null } | null = null;
        let pickupStatus: 'available' | 'unavailable' = 'available';
        if (auth.role === 'student' && auth.uid) {
            const db = getSupabaseServer();
            const driverUid = snapshot.tripData.driverUid;
            if (driverUid) {
                const { data: blockRow } = await db
                    .from('pickup_driver_blocks')
                    .select('active, expires_at')
                    .eq('driver_uid', driverUid)
                    .eq('student_uid', auth.uid)
                    .eq('active', true)
                    .maybeSingle();
                if (blockRow && isPickupBlockActive(blockRow)) {
                    pickupBlocked = { active: true, expires_at: blockRow.expires_at ?? null };
                }
            }
            const flag = snapshot.activeFlagsByStudentUid?.[auth.uid];
            if (flag) {
                try {
                    const point = await recoverPickupPoint(db, {
                        id: flag.id, student_uid: auth.uid, bus_id: flag.busId, trip_id: snapshot.tripData.tripId,
                    });
                    if (point) activeWaitingFlag = { id: flag.id, studentUid: flag.studentUid, status: flag.status };
                } catch {
                    pickupStatus = 'unavailable';
                }
            } else {
                const latest = snapshot.latestPickupByStudentUid?.[auth.uid];
                if (latest) recentPickupOutcome = { id: latest.id, status: latest.status };
            }
        }

        return NextResponse.json({
            tripActive: true,
            authorityGeneration: snapshot.authorityGeneration,
            tripData: snapshot.tripData,
            activeWaitingFlag,
            recentPickupOutcome,
            pickupBlocked,
            pickupStatus,
        });
    },
    {
        requiredRoles: ['student', 'driver', 'admin', 'moderator'],
        schema: TripStatusQuerySchema,
        rateLimit: RateLimits.READ
    }
);
