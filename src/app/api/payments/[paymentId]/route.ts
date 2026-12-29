/**
 * Payment Details API Route
 *
 * GET /api/payments/[paymentId]
 * Returns detailed payment information for the modal view.
 *
 * Authentication: Required (Admin, Moderator, or owning Student)
 */

import { getPaymentDetails } from '@/lib/payment/payment.service';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { NextRequest, NextResponse } from 'next/server';

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ paymentId: string }> }
) {
    try {
        const auth = await verifyApiAuth(request, ['admin', 'moderator', 'student']);
        if (!auth.authenticated) return auth.response;

        const rateCheck = await applyRateLimit(
            createRateLimitId(auth.uid, 'payments:detail'),
            RateLimits.READ
        );
        if (!rateCheck.allowed) {
            return NextResponse.json(
                { success: false, error: 'Too many requests. Please slow down.' },
                {
                    status: 429,
                    headers: {
                        ...rateCheck.headers,
                        'Retry-After': String(Math.ceil(rateCheck.resetIn / 1000)),
                    },
                }
            );
        }

        if (auth.role === 'moderator') {
            const denied = await requireModeratorPermission(
                { uid: auth.uid, email: auth.email || '', role: auth.role, name: auth.name || '' },
                'payments',
                'canViewTransactions'
            );
            if (denied) return denied;
        }

        const { paymentId } = await params;

        if (!paymentId) {
            return NextResponse.json(
                { success: false, error: 'Payment ID is required' },
                { status: 400 }
            );
        }

        const details = await getPaymentDetails(paymentId);

        if (!details) {
            return NextResponse.json(
                { success: false, error: 'Payment not found' },
                { status: 404 }
            );
        }

        // Authorization check: Only Admin, permitted Moderator, or the owning Student can view payment details
        if (auth.role === 'student' && details.studentUid !== auth.uid) {
            return NextResponse.json(
                { success: false, error: 'Access denied' },
                { status: 403 }
            );
        }

        const serializedDetails = {
            ...details,
            validUntil: details.validUntil && Number.isFinite(details.validUntil.getTime())
                ? details.validUntil.toISOString()
                : null,
            createdAt: details.createdAt.toISOString(),
            updatedAt: details.updatedAt.toISOString(),
            approver: details.approver ? {
                ...details.approver,
                approvedAt: details.approver.approvedAt.toISOString()
            } : undefined
        };

        return NextResponse.json({
            success: true,
            data: serializedDetails
        }, { headers: rateCheck.headers });
    } catch (error) {
        console.error('Error fetching payment details:', error);
        return NextResponse.json(
            {
                success: false,
                error: 'Failed to fetch payment details'
            },
            { status: 500 }
        );
    }
}
