import { getAcademicPolicyRevisionById, resolveAcademicPolicyRevision } from '@/domains/calendar/services/academic-policy.service';
import { getByApplicantUid } from '@/domains/application';
import { getByUid as getStudentByUid } from '@/domains/student';
import { getCurrentBusFee } from '@/lib/bus-fee-service';
import { createAuthoritativeFeeSnapshot, rupeesToPaise } from '@/lib/payment/fee-snapshot';
import { createRazorpayOrder, generateReceiptId } from '@/lib/payment/razorpay.service';
import { paymentsSupabaseService } from '@/lib/services/payments-supabase';
import { isOriginAllowed, withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { safeErrorMessage } from '@/lib/security/safe-error';
import { CreateOrderSchema } from '@/lib/security/validation-schemas';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

type CreateOrderBody = z.infer<typeof CreateOrderSchema>;

function amountsMatch(clientAmount: number, expectedAmount: number): boolean {
    const clientPaise = rupeesToPaise(clientAmount);
    const expectedPaise = rupeesToPaise(expectedAmount);
    return clientPaise !== null && expectedPaise !== null && clientPaise === expectedPaise;
}

export const POST = withSecurity<CreateOrderBody>(
    async (_request, { auth, body }) => {
        const { amount, notes, userName, enrollmentId, durationYears } = body;
        const trustedUserId = auth.uid;
        const trustedDurationYears = durationYears;
        if (!Number.isInteger(trustedDurationYears) || trustedDurationYears < 1 || trustedDurationYears > 5) {
            return NextResponse.json({ success: false, error: 'Duration must be between 1 and 5 years.' }, { status: 400 });
        }
        const student = await getStudentByUid(trustedUserId);

        const studentData = student as any;
        if (studentData?.status && !['active', 'soft_blocked'].includes(studentData.status)) {
            return NextResponse.json(
                { success: false, error: 'Your transport account is not eligible for payment or renewal.' },
                { status: 403 }
            );
        }
        const trustedEnrollmentId = studentData?.enrollmentId || enrollmentId || notes?.enrollmentId || '';
        const trustedStudentName = studentData?.fullName || studentData?.name || userName || auth.name || 'Unknown';

        // SECURITY: 'type' is derived server-side, never from the client body.
        // A client claiming 'renewal' vs 'new_registration' at will could route
        // the payment through whichever funnel is cheaper to pass. A renewal is
        // a student who already holds transport validity (paid a prior session);
        // everyone else is a first-time registration.
        const isRenewal = !!(studentData?.validUntil) || !!(studentData?.sessionEndYear);
        const orderType = isRenewal ? 'renewal' : 'new_registration';

        // SECURITY: Academic session boundaries are derived or validated by trusted server-side logic.
        // A client must NEVER be able to inject arbitrary or conflicting years into Razorpay order notes.
        let trustedSessionStartYear: number;
        let trustedSessionEndYear: number;

        if (isRenewal) {
            const currentSessionEnd = Number(studentData?.sessionEndYear || 0);
            if (!Number.isInteger(currentSessionEnd) || currentSessionEnd < 2000 || currentSessionEnd > 2200) {
                return NextResponse.json(
                    { success: false, error: 'The current academic session is missing or invalid. No renewal order was created.' },
                    { status: 409 }
                );
            }
            trustedSessionStartYear = currentSessionEnd;
            trustedSessionEndYear = currentSessionEnd + trustedDurationYears;
        } else {
            const requestedCycle = Number(notes?.sessionStartYear);
            if (!Number.isInteger(requestedCycle) || requestedCycle < 2000 || requestedCycle > 2200) {
                return NextResponse.json(
                    { success: false, error: 'Select an academic cycle with a published policy before creating a payment order.' },
                    { status: 400 }
                );
            }
            trustedSessionStartYear = requestedCycle;
            trustedSessionEndYear = trustedSessionStartYear + trustedDurationYears;
        }

        let academicPolicy = await resolveAcademicPolicyRevision(trustedSessionStartYear).catch((error) => {
            console.error('[create-order] Academic policy lookup failed:', error);
            return null;
        });
        if (!isRenewal) {
            const application = await getByApplicantUid(trustedUserId).catch(() => null);
            if (application && ['draft', 'awaiting_verification', 'verified', 'submitted'].includes(application.state)) {
                if (Number(application.sessionStartYear) !== trustedSessionStartYear || !application.academicPolicyRevisionId) {
                    return NextResponse.json(
                        { success: false, error: 'The in-progress application has a different or missing academic policy binding. Resolve the application before creating a payment order.' },
                        { status: 409 }
                    );
                }
                academicPolicy = await getAcademicPolicyRevisionById(application.academicPolicyRevisionId, trustedSessionStartYear).catch(() => null);
            }
        }
        if (!academicPolicy) {
            return NextResponse.json(
                { success: false, error: `No applicable academic policy exists for cycle ${trustedSessionStartYear}. No payment order was created.` },
                { status: 409 }
            );
        }

        const feePurpose = orderType as 'renewal' | 'new_registration';
        let busFeeResult = await getCurrentBusFee(trustedSessionStartYear, feePurpose).catch((error) => {
            console.error('[create-order] Fee revision lookup failed:', error);
            return null;
        });
        if (!busFeeResult) {
            return NextResponse.json(
                { success: false, error: `No valid fee revision exists for academic cycle ${trustedSessionStartYear}. No payment order was created.` },
                { status: 503 }
            );
        }
        let feeSnapshot = createAuthoritativeFeeSnapshot({
            amountPerYearRupees: busFeeResult.amount,
            academicCycleStartYear: trustedSessionStartYear,
            purpose: feePurpose,
            feeRevisionId: busFeeResult.id,
            durationYears: trustedDurationYears,
            feeVersion: busFeeResult.version,
            feeUpdatedAt: busFeeResult.updatedAt,
        });
        if (!feeSnapshot) {
            return NextResponse.json(
                { success: false, error: 'The official fee revision is invalid. No payment order was created.' },
                { status: 503 }
            );
        }
        let expectedAmount = feeSnapshot.totalAmountPaise / 100;
        if (!amountsMatch(amount, expectedAmount)) {
            // Re-read once in case a stale read or just-published fee revision
            // raced checkout creation. The second read remains cycle/purpose scoped.
            busFeeResult = await getCurrentBusFee(trustedSessionStartYear, feePurpose).catch(() => null);
            feeSnapshot = busFeeResult ? createAuthoritativeFeeSnapshot({
                amountPerYearRupees: busFeeResult.amount,
                academicCycleStartYear: trustedSessionStartYear,
                purpose: feePurpose,
                feeRevisionId: busFeeResult.id,
                durationYears: trustedDurationYears,
                feeVersion: busFeeResult.version,
                feeUpdatedAt: busFeeResult.updatedAt,
            }) : null;
            if (!feeSnapshot) {
                return NextResponse.json(
                    { success: false, error: 'The latest cycle fee revision is invalid or unavailable.' },
                    { status: 503 }
                );
            }
            expectedAmount = feeSnapshot.totalAmountPaise / 100;
        }
        if (!amountsMatch(amount, feeSnapshot.totalAmountPaise / 100)) {
            return NextResponse.json(
                { success: false, error: 'Payment amount does not match the official bus fee', currentFee: feeSnapshot.totalAmountPaise / 100 },
                { status: 400 }
            );
        }

        // If client provided conflicting session years in notes, log warning and overwrite
        if (notes?.sessionStartYear && Number(notes.sessionStartYear) !== trustedSessionStartYear) {
            console.warn(`[create-order] Client provided conflicting sessionStartYear (${notes.sessionStartYear} vs trusted ${trustedSessionStartYear}). Enforcing trusted server value.`);
        }
        if (notes?.sessionEndYear && Number(notes.sessionEndYear) !== trustedSessionEndYear) {
            console.warn(`[create-order] Client provided conflicting sessionEndYear (${notes.sessionEndYear} vs trusted ${trustedSessionEndYear}). Enforcing trusted server value.`);
        }

        // Generate unique receipt ID
        const receipt = generateReceiptId('ADTU_BUS');

        // Minimal canonical order notes (no duplicate camelCase keys, no plaintext PII spread).
        // Authoritative snapshots live in the durable public.payments row persisted below.
        const orderNotes = {
            user_id: trustedUserId || 'unknown',
            order_type: orderType,
            duration_years: String(trustedDurationYears),
            session_start_year: String(trustedSessionStartYear),
            session_end_year: String(trustedSessionEndYear),
            fee_revision_id: feeSnapshot.feeRevisionId,
            academic_policy_revision_id: academicPolicy.id,
            timestamp: new Date().toISOString(),
        };

        // Create Razorpay order with sanitized error handling
        let order;
        try {
            order = await createRazorpayOrder(expectedAmount, receipt, orderNotes);
        } catch (orderErr: any) {
            console.error('❌ Failed to create Razorpay order:', orderErr?.message || orderErr);
            const rawStatus = Number(orderErr?.statusCode);
            const status = rawStatus === 502 || rawStatus === 503 || rawStatus === 504 ? rawStatus : 502;
            const message = status === 503 || status === 504 || status === 502
                ? 'Payment gateway is temporarily unavailable. Please try again shortly or use offline payment.'
                : safeErrorMessage(orderErr, 'Failed to create payment order');
            return NextResponse.json(
                { success: false, error: message },
                { status }
            );
        }

        console.log('📝 Order created:', {
            orderId: order.id,
            amount: order.amount,
            currency: order.currency,
            receipt: order.receipt,
        });

        // DURABLE PRE-CHECKOUT PERSISTENCE: Write pending payment record to Supabase
        // before student begins client checkout. This provides trusted server attribution
        // and enables background reconciliation sweeps to discover captured funds even if
        // the client session is interrupted or webhook retries lapse.
        // INVARIANT: Fail-closed. Client MUST NOT receive a usable checkout response with
        // order ID unless the pending ledger record has been durably persisted locally.
        let persistedPaymentId: string | null = null;
        try {
            persistedPaymentId = await paymentsSupabaseService.upsertPayment({
                paymentId: order.id,
                studentUid: trustedUserId,
                studentId: trustedEnrollmentId,
                studentName: trustedStudentName,
                amount: expectedAmount,
                method: 'Online',
                status: 'Pending',
                sessionStartYear: trustedSessionStartYear,
                sessionEndYear: trustedSessionEndYear,
                durationYears: trustedDurationYears,
                razorpayOrderId: order.id,
                purpose: orderType,
                notes: `Order created for ${orderType}. Awaiting checkout capture.`,
                metadata: {
                    order_type: orderType,
                    fee_snapshot: feeSnapshot,
                    academic_policy_revision_id: academicPolicy.id,
                    academic_policy_revision: academicPolicy.revision,
                    academic_policy_snapshot: academicPolicy.policy,
                    receipt_id: receipt,
                    checkout_initiated_at: new Date().toISOString(),
                    entitlement_status: 'pending_checkout',
                },
            });
        } catch (dbErr: any) {
            console.error('[create-order] Database write failure for pending payment:', dbErr);
            return NextResponse.json(
                {
                    success: false,
                    error: 'Database service failure: Unable to initiate order registration. Please try again.',
                },
                { status: 500 }
            );
        }

        if (!persistedPaymentId) {
            console.error('[create-order] Failed to persist initial pending payment record (null returned)');
            return NextResponse.json(
                {
                    success: false,
                    error: 'Failed to record pending checkout order in financial ledger. Checkout cannot proceed.',
                },
                { status: 500 }
            );
        }

        return NextResponse.json({
            success: true,
            order: {
                id: order.id,
                amount: order.amount,
                currency: order.currency,
                receipt: order.receipt,
                status: order.status,
                notes: order.notes,
            },
            key_id: process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID,
        });
    },
    {
        requiredRoles: [], // Any authenticated user can create an order
        schema: CreateOrderSchema,
        rateLimit: RateLimits.PAYMENT_CREATE,
        allowBodyToken: true
    }
);

// OPTIONS method for CORS - Production safe
export async function OPTIONS(request: NextRequest) {
    const origin = request.headers.get('origin') || '';
    const isAllowed = isOriginAllowed(origin);

    return new NextResponse(null, {
        status: isAllowed ? 204 : 403,
        headers: isAllowed ? {
            'Access-Control-Allow-Origin': origin,
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization',
            'Access-Control-Allow-Credentials': 'true',
            'Access-Control-Max-Age': '86400',
        } : {},
    });
}
