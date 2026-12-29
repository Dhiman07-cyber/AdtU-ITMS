
import { withSecurity } from '@/lib/security/api-security';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { RateLimits } from '@/lib/security/rate-limiter';
import { EmptySchema } from '@/lib/security/validation-schemas';
import { paymentsSupabaseService } from '@/lib/services/payments-supabase';
import { NextResponse } from 'next/server';

export const GET = withSecurity(
    async (request, { auth, requestId }) => {
        if (auth.role === 'moderator') {
            const denied = await requireModeratorPermission(auth, 'payments', 'canViewTransactions', requestId);
            if (denied) return denied;
        }

        // Get mode from query parameter: 'days' (default) or 'months'
        const { searchParams } = new URL(request.url);
        const mode = searchParams.get('mode') || 'days';

        const [stats, methodTrend, trend] = await Promise.all([
            paymentsSupabaseService.getPaymentStats(),
            paymentsSupabaseService.getPaymentMethodTrend(),
            mode === 'months'
                ? paymentsSupabaseService.getPaymentTrendMonthly()
                : paymentsSupabaseService.getPaymentTrend()
        ]);

        return NextResponse.json({
            success: true,
            data: {
                ...stats,
                trend,
                methodTrend
            }
        });
    },
    {
        requiredRoles: ['admin', 'moderator'],
        schema: EmptySchema,
        rateLimit: RateLimits.READ,
    }
);
