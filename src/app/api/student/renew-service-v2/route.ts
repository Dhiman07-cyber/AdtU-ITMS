import * as Application from '@/domains/application';
import { getUsersByRole } from '@/domains/identity';
import { createNotification } from '@/domains/notification';
import { getById } from '@/domains/student';
import { resolveAcademicPolicyRevision } from '@/domains/calendar/services/academic-policy.service';
import { getCurrentBusFee } from '@/lib/bus-fee-service';
import { createAuthoritativeFeeSnapshot } from '@/lib/payment/fee-snapshot';
import { createRazorpayOrder } from '@/lib/payment/razorpay.service';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { RenewServiceV2Schema } from '@/lib/security/validation-schemas';
import { NextResponse } from 'next/server';

type RenewServiceBody = {
  durationYears: number;
  paymentMode: 'online' | 'offline';
  transactionId?: string;
  receiptImageUrl?: string;
  paidAt?: string; // ISO timestamp of when student claims payment was made (offline only)
};

export const POST = withSecurity<RenewServiceBody>(
  async (_request, { auth, body }) => {
    const userId = auth.uid;
    const { durationYears, paymentMode, transactionId, receiptImageUrl, paidAt } = body;

    const student = await getById(userId);

    if (!student) {
      return NextResponse.json({ error: 'Student not found' }, { status: 404 });
    }

    if (student.status && !['active', 'soft_blocked'].includes(student.status)) {
      return NextResponse.json(
        { error: 'Your transport account is not eligible for renewal.' },
        { status: 403 }
      );
    }

    const currentSessionEndYear = Number((student as any).sessionEndYear);
    if (!Number.isInteger(currentSessionEndYear) || currentSessionEndYear < 2000) {
      return NextResponse.json(
        { error: 'Your current academic session is missing or invalid. Contact student services before renewing.' },
        { status: 409 }
      );
    }

    const trustedSessionStartYear = currentSessionEndYear;
    const trustedSessionEndYear = currentSessionEndYear + durationYears;
    const academicPolicy = await resolveAcademicPolicyRevision(trustedSessionStartYear).catch(() => null);
    if (!academicPolicy) {
      return NextResponse.json(
        { error: `No applicable academic policy exists for cycle ${trustedSessionStartYear}. No renewal request was created.` },
        { status: 409 }
      );
    }
    const busFeeData = await getCurrentBusFee(trustedSessionStartYear, 'renewal').catch(() => null);
    if (!busFeeData) {
      return NextResponse.json({ error: `No valid fee revision exists for academic cycle ${trustedSessionStartYear}.` }, { status: 503 });
    }
    const feeSnapshot = createAuthoritativeFeeSnapshot({
      amountPerYearRupees: busFeeData.amount,
      academicCycleStartYear: trustedSessionStartYear,
      purpose: 'renewal',
      feeRevisionId: busFeeData.id,
      durationYears,
      feeVersion: busFeeData.version,
      feeUpdatedAt: busFeeData.updatedAt,
    });
    if (!feeSnapshot) {
      return NextResponse.json({ error: 'The published fee revision is invalid.' }, { status: 503 });
    }

    const enrollmentId = student.enrollmentId || '';
    const studentName = student.fullName || student.name || auth.name || 'Student';

    const totalFee = feeSnapshot.totalAmountPaise / 100;
    const currentBusFee = feeSnapshot.amountPerYearPaise / 100;

    if (!currentBusFee || totalFee <= 0) {
      return NextResponse.json({ error: 'Bus fee is not configured' }, { status: 500 });
    }

    if (paymentMode === 'online') {
      const receipt = `renewal_${enrollmentId || userId}_${Date.now()}`;
      const order = await createRazorpayOrder(totalFee, receipt, {
        userId,
        studentId: userId,
        enrollmentId,
        studentName,
        durationYears: durationYears.toString(),
        sessionStartYear: String(trustedSessionStartYear),
        sessionEndYear: String(trustedSessionEndYear),
        type: 'renewal',
        purpose: 'renewal',
        feeVersion: String(feeSnapshot.feeVersion),
        feeUpdatedAt: feeSnapshot.feeUpdatedAt,
        feeRevisionId: feeSnapshot.feeRevisionId,
        feeAmountPaise: String(feeSnapshot.totalAmountPaise),
        academicPolicyRevisionId: academicPolicy.id,
      });

      // Persist the pre-checkout Pending row in public.payments (matching create-order/route.ts)
      const { paymentsSupabaseService } = await import('@/lib/services/payments-supabase');
      let persistedPaymentId: string | null = null;
      try {
        persistedPaymentId = await paymentsSupabaseService.upsertPayment({
          paymentId: order.id,
          studentUid: userId,
          studentId: enrollmentId,
          studentName,
          amount: totalFee,
          method: 'Online',
          status: 'Pending',
          sessionStartYear: trustedSessionStartYear,
          sessionEndYear: trustedSessionEndYear,
          durationYears,
          razorpayOrderId: order.id,
          purpose: 'renewal',
          notes: 'Order created for renewal. Awaiting checkout capture.',
          metadata: {
            order_type: 'renewal',
            receipt_id: receipt,
            fee_snapshot: feeSnapshot,
            academic_policy_revision_id: academicPolicy.id,
            academic_policy_revision: academicPolicy.revision,
            academic_policy_snapshot: academicPolicy.policy,
            checkout_initiated_at: new Date().toISOString(),
            entitlement_status: 'pending_checkout',
          },
        });
      } catch (dbErr: any) {
        console.error('[renew-service-v2] Database write failure for pending payment:', dbErr);
        return NextResponse.json(
          { error: 'Database service failure: Unable to initiate renewal registration. Please try again.' },
          { status: 500 }
        );
      }
      if (!persistedPaymentId) {
        return NextResponse.json(
          { error: 'Database service failure: Unable to persist pending renewal order. Please try again.' },
          { status: 500 }
        );
      }

      return NextResponse.json({
        success: true,
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        key: process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID,
      });
    }

    if (paymentMode === 'offline') {
      const { getSupabaseServer } = await import('@/lib/supabase-server');
      const supabase = getSupabaseServer();
      const cleanTxId = transactionId ? transactionId.trim() : '';
      if (cleanTxId) {

        // 1. Check if transaction ID was already used in public.payments
        const { data: existingPay } = await supabase
          .from('payments')
          .select('payment_id')
          .ilike('offline_transaction_id', cleanTxId)
          .in('status', ['Completed', 'Pending'])
          .limit(1);

        if (existingPay && existingPay.length > 0) {
          return NextResponse.json(
            { error: 'This bank transaction reference ID has already been used.' },
            { status: 409 }
          );
        }

        // 2. Direct PostgreSQL JSONB filter across active public.applications (<2ms, 0 memory overhead)
        const { data: dupApps } = await supabase
          .from('applications')
          .select('application_id')
          .not('state', 'in', '("rejected","cancelled","expired")')
          .or(`form_data->>transactionId.ilike.${cleanTxId},form_data->paymentInfo->>paymentReference.ilike.${cleanTxId},form_data->paymentInfo->>transactionId.ilike.${cleanTxId},form_data->paymentDetails->>transactionId.ilike.${cleanTxId},payment_info->>transactionId.ilike.${cleanTxId}`)
          .limit(1);

        if (dupApps && dupApps.length > 0) {
          return NextResponse.json(
            { error: 'This bank transaction reference ID has already been used.' },
            { status: 409 }
          );
        }
      }

      // Check for any existing pending renewal for this student
      const { data: pendingApps } = await supabase
        .from('applications')
        .select('application_id')
        .eq('applicant_uid', userId)
        .in('application_type', ['renewal', 'renewal_after_soft_block'])
        .eq('state', 'submitted')
        .limit(1);

      if (pendingApps && pendingApps.length > 0) {
        return NextResponse.json(
          { error: 'A pending renewal request already exists. Please wait for it to be reviewed.' },
          { status: 409 }
        );
      }

      const applicationId = `renewal_${userId}_${Date.now()}`;

      try {
        await Application.submitFinal(
          userId,
          student.email || '',
          {
            studentId: userId,
            enrollmentId,
            studentName,
            durationYears,
            totalFee,
            paymentInfo: { paymentMode: 'offline', amountPaid: totalFee, feeSnapshot },
            transactionId: transactionId || '',
            receiptImageUrl: receiptImageUrl || '',
            paidAt: paidAt || '',
            paymentMode: 'offline',
            phoneNumber: (student as any).phone || '',
            // FIX-10 (APP-01): Pass the correct session_start_year for the renewal.
            //
            // The unique index is: (applicant_uid, session_start_year) WHERE state NOT IN
            // ('rejected', 'cancelled', 'expired'). Without a sessionStartYear, submitFinal
            // defaults to 0 — every renewal from the same student collides on (uid, 0) the
            // moment a previous renewal reaches 'approved' state.
            //
            // WHY sessionEndYear, not sessionStartYear:
            //   A renewal extends service into the NEXT academic period. The student's current
            //   session ends at sessionEndYear (e.g. 2025). The renewal starts from 2025 and
            //   covers durationYears (e.g. 1 year → ends 2026). Subsequent renewals would
            //   start from 2026, 2027, etc. Each is a distinct (uid, year) pair — no collision.
            //
            //   Using sessionStartYear (e.g. 2024) would collide with the still-active fresh
            //   application that has (uid, 2024) in the approved state.
            busId: student.busId || '',
            routeId: student.routeId || '',
            stop_name: student.stop_name || '',
            shift: student.shift || 'Morning',
            sessionStartYear: currentSessionEndYear,
          },
          {
            applicationId,
            applicationType: 'renewal',
            busId: student.busId || '',
            routeId: student.routeId || '',
            stop_name: student.stop_name || '',
            shift: student.shift || 'Morning',
          }
        );
      } catch (err: any) {
        console.error('Failed to create renewal application:', err);
        return NextResponse.json(
          { error: 'Failed to create renewal request. Please retry.' },
          { status: 503 }
        );
      }

      // OFFLINE PAYMENT: No Supabase payment row is created at submission time.
      // Financial ledger records are created ONLY after admin/moderator verification
      // and approval. The student's submitted payment details (transactionId,
      // receiptImageUrl) are stored in the application form_data for review.

      // Notify staff via domain API
      try {
        const [admins, moderators] = await Promise.all([
          getUsersByRole('admin'),
          getUsersByRole('moderator'),
        ]);
        const allStaffIds = [
          ...admins.map((u: any) => u.id || u.uid),
          ...moderators.map((u: any) => u.id || u.uid),
        ].filter(Boolean);
        if (allStaffIds.length > 0) {
          await createNotification(
            { userId, userName: studentName, userRole: 'student' },
            { type: 'specific_users', specificUserIds: allStaffIds },
            `${studentName} (${enrollmentId}) has submitted an offline renewal request for ${durationYears} year(s).`,
            'New Renewal Request',
          );
        }
      } catch (notifyErr) {
        console.error('Failed to send renewal notification to staff:', notifyErr);
      }

      return NextResponse.json({
        success: true,
        message: 'Offline renewal request submitted successfully',
        requestId: applicationId,
      });
    }

    return NextResponse.json({ error: 'Invalid payment mode' }, { status: 400 });
  },
  {
    requiredRoles: ['student'],
    schema: RenewServiceV2Schema,
    rateLimit: RateLimits.CREATE,
    allowBodyToken: true,
  }
);
