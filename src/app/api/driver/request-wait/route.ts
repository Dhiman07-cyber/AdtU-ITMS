import { emitEvent } from '@/domains/realtime/event-emitter';
import { requireTransportEntitlement } from '@/lib/entitlement/require-transport-entitlement';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { RequestWaitSchema } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { isMatchingBusId } from '@/lib/utils';
import { areShiftsCompatible } from '@/lib/utils/shift-utils';
import { NextResponse } from 'next/server';

/**
 * POST /api/driver/request-wait
 * 
 * Sends a wait request from an entitled student to a driver's live dashboard.
 */
export const POST = withSecurity(
    async (request, { auth, body }) => {
        const { busId, studentId, stop_name } = body as any;
        const resolved_stop_name = stop_name || (body as any).stop_name;

        // Security check: Student can only request wait for themselves
        if (auth.uid !== studentId) {
            return NextResponse.json(
                { error: 'Forbidden: You can only request a wait for your own account' },
                { status: 403 }
            );
        }

        // Enforce canonical transport entitlement (blocks suspended, expired, and soft-blocked students)
        const entitlement = await requireTransportEntitlement(auth.uid);
        if (!entitlement.ok) {
            return 'response' in entitlement
                ? entitlement.response
                : NextResponse.json({ error: 'Transport entitlement is not active.' }, { status: 403 });
        }

        const supabase = getSupabaseServer();
        const [{ data: profile, error: profileErr }, { data: activeTrip, error: tripErr }] = await Promise.all([
            supabase
                .from('student_profiles')
                .select('bus_id, full_name, shift, status')
                .eq('uid', auth.uid)
                .maybeSingle(),
            supabase
                .from('active_trips')
                .select('trip_id, bus_id, driver_id, shift')
                .eq('bus_id', busId)
                .eq('status', 'active')
                .maybeSingle(),
        ]);

        if (profileErr || !profile?.bus_id || !isMatchingBusId(profile.bus_id, busId)) {
            return NextResponse.json(
                { error: 'Forbidden: You can only request a wait on your assigned bus' },
                { status: 403 }
            );
        }

        if (tripErr || !activeTrip) {
            return NextResponse.json(
                { error: 'No active trip is running on your assigned bus right now.' },
                { status: 409 }
            );
        }

        if (activeTrip.shift && (!profile.shift || !areShiftsCompatible(profile.shift, activeTrip.shift))) {
            return NextResponse.json(
                { error: 'This active trip does not match your assigned shift.' },
                { status: 403 }
            );
        }

        // Enforce pickup_driver_blocks (fail closed on DB error)
        if (activeTrip.driver_id) {
            const { data: blockRow, error: blockErr } = await supabase
                .from('pickup_driver_blocks')
                .select('id')
                .eq('driver_uid', activeTrip.driver_id)
                .eq('student_uid', auth.uid)
                .eq('active', true)
                .limit(1)
                .maybeSingle();
            if (blockErr) {
                return NextResponse.json(
                    { error: 'Unable to verify wait-request eligibility right now.' },
                    { status: 503 }
                );
            }
            if (blockRow) {
                return NextResponse.json(
                    { error: 'Wait requests are currently restricted for this driver.' },
                    { status: 403 }
                );
            }
        }

        // Authoritative student name from PostgreSQL (never trust client-supplied studentName)
        const authoritativeName = profile.full_name || auth.name || 'Student';

        // Broadcast to driver channel via WebSocket
        await emitEvent(`driver_wait_request_${busId}`, 'wait_request', {
            studentId: auth.uid,
            studentName: authoritativeName,
            stop_name: resolved_stop_name,
            timestamp: Date.now()
        });

        return NextResponse.json({ success: true });
    },
    {
        requiredRoles: ['student'],
        schema: RequestWaitSchema,
        rateLimit: RateLimits.WAITING_FLAG,
        allowBodyToken: true
    }
);
