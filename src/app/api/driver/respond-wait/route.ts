import { emitEvent } from '@/domains/realtime/event-emitter';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { RespondWaitSchema } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';

export const POST = withSecurity(
    async (request, { auth, body }) => {
        const { studentId, response, busId } = body as any;

        const supabase = getSupabaseServer();
        const [activeTrip, recipient] = await Promise.all([
            supabase.from('active_trips')
                .select('trip_id')
                .eq('driver_id', auth.uid)
                .eq('bus_id', busId)
                .eq('status', 'active')
                .gt('expires_at', new Date().toISOString())
                .maybeSingle(),
            supabase.from('student_profiles')
                .select('bus_id')
                .eq('uid', studentId)
                .maybeSingle(),
        ]);

        if (activeTrip.error || recipient.error) {
            return NextResponse.json({ error: 'Wait response is temporarily unavailable' }, { status: 503 });
        }
        if (!activeTrip.data || recipient.data?.bus_id !== busId) {
            return NextResponse.json(
                { error: 'The driver and student must belong to the same active bus trip' },
                { status: 403 }
            );
        }

        await emitEvent(`student_${studentId}`, 'wait_response', {
            busId,
            tripId: activeTrip.data.trip_id,
            response,
            timestamp: Date.now()
        });

        return NextResponse.json({ success: true });
    },
    {
        requiredRoles: ['driver'],
        schema: RespondWaitSchema,
        rateLimit: RateLimits.CREATE,
        allowBodyToken: true
    }
);
