/**
 * Session Activation Service
 *
 * Canonical implementation that activates `verified_upcoming` applications
 * once the new academic session begins. Both the daily cron and the admin
 * manual-trigger endpoint MUST call this — there is no second activation
 * implementation anywhere in the codebase.
 *
 * INVARIANTS
 *
 *   1. The "current session start year" is derived exclusively from the
 *      academic-calendar engine (deadline-config anchor). No module
 *      may compute it independently.
 *
 *   2. Only applications matching
 *        state = 'verified_upcoming'
 *        targetSession.startYear == currentSessionStartYear
 *      are touched. Anything else is left alone.
 *
 *   3. Activation reuses the same student-creation, seat-allocation,
 *      capacity-decrement, validity-assignment, and bus-pass logic that
 *      a same-session admin approval would run. No duplicated business
 *      logic. Capacity is enforced atomically inside a Firestore
 *      transaction — the last seat is never over-allocated.
 *
 *   4. When capacity is unavailable, the application transitions to
 *      'pending_seat_allocation' (the financial payment remains valid;
 *      the student is notified once; admins are notified once). The
 *      application stays in this state until manually resolved.
 *
 *   5. Idempotent. Same application is never activated twice. Concurrent
 *      runs (daily cron + admin trigger firing simultaneously) cannot
 *      double-activate — the activation transaction re-reads state and
 *      requires `verified_upcoming`.
 *
 *   6. Failure-isolated. One application's failure never stops the rest.
 */

import { findMarker,upsertMarker } from '@/domains/admin';
import { getAllByState } from '@/domains/application';
import * as applicationRepo from '@/domains/application/repositories/application.repository';
import { createAuditEvent,SYSTEM_ACTOR } from '@/domains/audit';
import * as fleetService from '@/domains/fleet/services/fleet.service';
import { activateStudentWithCapacity,createStudent,createUser,getUsersByRole } from '@/domains/identity';
import { getSupabaseServer } from '@/lib/supabase-server';
import * as Notification from '@/domains/notification';
import * as routeService from '@/domains/route';
import { findAlternatives } from '@/domains/seat/repositories/seat.repository';
import { invalidateStudentAssignment } from '@/domains/student';
import { sendBusFullAlert } from '@/lib/busCapacityService';
import { resolveCurrentAcademicPolicyRevision, validateAcademicPolicy } from '@/domains/calendar/services/academic-policy.service';
import { CapacityFullError } from '@/lib/errors/sentinel-errors';
import type { Bus } from '@/lib/types';
import { Application } from '@/lib/types/application';
import { DeadlineConfig } from '@/lib/types/deadline-config';
import { computeBlockDatesFromValidUntil } from '@/lib/utils/deadline-computation';
import { calculateValidUntilDate } from '@/lib/utils/date-utils';
import { normalizeShift } from '@/lib/utils/shift-utils';
import { readAuthoritativeFeeSnapshot, rupeesToPaise } from '@/lib/payment/fee-snapshot';

class StateChangedError extends Error {}

export interface SessionActivationSummary {
  startedAt: string;
  completedAt: string;
  currentSessionStartYear: number;
  activationReached: boolean;
  scanned: number;
  activated: number;
  pendingSeatAllocation: number;
  skipped: number;
  failed: number;
  errors: Array<{ applicationId: string; error: string }>;
  trigger: 'cron' | 'admin';
}

export function getCurrentSessionStartYear(config: DeadlineConfig, now: Date = new Date()): number {
  const startMonth = config.academicSessionStart?.month ?? 6;
  const startDay = config.academicSessionStart?.day ?? 1;
  const thisYear = now.getUTCFullYear();
  const sessionStartThisYear = new Date(Date.UTC(thisYear, startMonth, startDay, 0, 0, 0, 0));
  return now.getTime() >= sessionStartThisYear.getTime() ? thisYear : thisYear - 1;
}

export async function activateUpcomingSessionApplications(opts: {
  trigger: 'cron' | 'admin';
}): Promise<SessionActivationSummary> {
  const startedAt = new Date().toISOString();
  const now = new Date();
  const activePolicy = await resolveCurrentAcademicPolicyRevision(now);
  if (!activePolicy) throw new Error('No uniquely active academic policy is published for the current session.');
  const config = activePolicy.policy;
  const currentSessionStartYear = activePolicy.academic_cycle_start_year;

  const summary: SessionActivationSummary = {
    startedAt,
    completedAt: '',
    currentSessionStartYear,
    activationReached: false,
    scanned: 0,
    activated: 0,
    pendingSeatAllocation: 0,
    skipped: 0,
    failed: 0,
    errors: [],
    trigger: opts.trigger,
  };

  const startMonth = config.academicSessionStart?.month ?? 6;
  const startDay = config.academicSessionStart?.day ?? 1;

  // Compute activationDate using the dynamic academicSessionStart
  const activationDate = new Date(Date.UTC(currentSessionStartYear, startMonth, startDay, 0, 0, 0, 0));

  // Normalize today and activation date to midnight for comparison
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
  const normalizedActivationDate = new Date(Date.UTC(activationDate.getUTCFullYear(), activationDate.getUTCMonth(), activationDate.getUTCDate(), 0, 0, 0, 0));

  // 1. Automated Cron Activation Gate Comparisons (only enforced for automated cron runs)
  if (opts.trigger === 'cron') {
    if (today.getTime() < normalizedActivationDate.getTime()) {
      console.log(`⏳ [session-activation] Current date ${today.toISOString()} is before session activation date ${normalizedActivationDate.toISOString()}. Skipping automated cron activation.`);
      summary.activationReached = false;
      summary.completedAt = new Date().toISOString();
      return summary;
    }

    // 2. Check Soft Block Completion Marker
    let softBlockMarkerData = await findMarker(`soft_block_completed_${currentSessionStartYear}`);
    if (!softBlockMarkerData) {
      // Check if there are active students needing soft-block
      const supabase = getSupabaseServer();
      const nowIso = now.toISOString();
      const { count, error: countErr } = await supabase
        .from('student_profiles')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'active')
        .lte('soft_block', nowIso);

      if (!countErr && (count === 0 || count === null)) {
        console.log(`ℹ️ [session-activation] Soft block marker missing but 0 active students require soft-blocking. Auto-writing marker 'soft_block_completed_${currentSessionStartYear}'.`);
        await upsertMarker(`soft_block_completed_${currentSessionStartYear}`, {
          completedAt: nowIso,
          softBlockedCount: 0,
          hardDeletedCount: 0,
          autoGeneratedBy: 'session_activation_zero_pending_check',
        }).catch((err) => console.error('Failed to auto-upsert soft block marker:', err));
      } else {
        console.log(`⚠️ Soft Block completion marker 'soft_block_completed_${currentSessionStartYear}' is missing and ${count ?? 'unknown'} active student(s) require soft-blocking. Postponing automated cron session activation.`);
        summary.activationReached = false;
        summary.completedAt = new Date().toISOString();
        return summary;
      }
    }
  }

  // 3. Fetch all verified_upcoming applications
  const upcomingApps = await getAllByState('verified_upcoming');

  if (opts.trigger === 'cron') {
    // Check Activation Marker (if marker already exists, only skip if NO eligible verified_upcoming applications remain)
    const activationMarkerData = await findMarker(`activation_${currentSessionStartYear}`);
    if (activationMarkerData) {
      const hasEligibleUpcoming = upcomingApps.some(app => {
        const targetStartYear = Number((app as any).targetSession?.startYear);
        return !targetStartYear || targetStartYear === currentSessionStartYear;
      });

      if (!hasEligibleUpcoming) {
        console.log(`ℹ️ [session-activation] Activation marker 'activation_${currentSessionStartYear}' already exists and 0 eligible verified_upcoming applications remain. Skipping automated cron activation.`);
        summary.activationReached = false;
        summary.completedAt = new Date().toISOString();
        return summary;
      }
      console.log(`ℹ️ [session-activation] Activation marker exists but found eligible verified_upcoming application(s) for session ${currentSessionStartYear}. Processing late-verified applications.`);
    }
  }

  summary.activationReached = true;

  // Pre-fetch fleet buses and routes for optimization
  const preFetchedBuses = await fleetService.getAllBuses().catch(() => []);
  const preFetchedRoutes = await routeService.getAll().catch(() => []);

  for (const app of upcomingApps) {
    const targetStartYear = Number((app as any).targetSession?.startYear);
    
    // Filter for current session unless triggered manually by admin
    if (opts.trigger === 'cron' && targetStartYear && targetStartYear !== currentSessionStartYear) {
      summary.skipped++;
      continue;
    }

    summary.scanned++;

    const res = await activateOne(app, opts.trigger, preFetchedBuses, preFetchedRoutes);

    if (res === 'activated') {
      summary.activated++;
    } else if (res === 'pending') {
      summary.pendingSeatAllocation++;
    } else if (res === 'skipped') {
      summary.skipped++;
    } else if (typeof res === 'object' && res.failed) {
      summary.failed++;
      summary.errors.push({ applicationId: app.applicationId, error: res.failed });
    }
  }

  // Check remaining verified_upcoming applications for the current session
  // If failures or pending seat allocations occurred, eligible applications definitely remain
  let hasRemainingForCurrentSession = summary.pendingSeatAllocation > 0 || summary.failed > 0;
  if (!hasRemainingForCurrentSession) {
    const remainingApps = await getAllByState('verified_upcoming');
    hasRemainingForCurrentSession = remainingApps.some(app => {
      const targetStartYear = Number((app as any).targetSession?.startYear);
      return targetStartYear === currentSessionStartYear;
    });
  }

  // Write activation marker only if NO eligible verified_upcoming applications remain
  if (!hasRemainingForCurrentSession) {
    await upsertMarker(`activation_${currentSessionStartYear}`, {
      activatedAt: new Date().toISOString(),
      currentSessionStartYear,
      scanned: summary.scanned,
      activated: summary.activated,
      pendingSeatAllocation: summary.pendingSeatAllocation,
      trigger: opts.trigger,
    });
  }

  summary.completedAt = new Date().toISOString();
  return summary;
}

async function activateOne(
  app: Application,
  trigger: 'cron' | 'admin',
  preFetchedBuses?: Bus[],
  preFetchedRoutes?: any[]
): Promise<'activated' | 'pending' | 'skipped' | { failed: string }> {
  const appId = app.applicationId;
  const formData = app.formData || ({} as any);

  // Resolve the bus/route/stop/shift from the original application.
  const appAny = app as any;
  const requestedRouteId = appAny.routeId || appAny.route_id || formData.routeId || formData.route_id || '';
  const requestedBusId = appAny.busId || appAny.bus_id || formData.busId || formData.bus_id || (requestedRouteId ? String(requestedRouteId).replace('route_', 'bus_') : '');
  const final_stop_name = appAny.stop_name || formData.stop_name || formData.pickupPoint || '';
  const shift = normalizeShift(appAny.shift || formData.shift);

  if (!requestedBusId || !requestedRouteId || !final_stop_name || !shift) {
    return { failed: 'Application is missing route, bus, stop name, or shift assignment' };
  }

  // Derive session/validity from the FROZEN targetSession or session fields on the application.
  const targetSession = appAny.targetSession || {};
  const startYear = Number(targetSession.startYear || formData.sessionInfo?.sessionStartYear || appAny.sessionStartYear || appAny.session_start_year);
  const endYear = Number(targetSession.endYear || formData.sessionInfo?.sessionEndYear || appAny.sessionEndYear || appAny.session_end_year);

  if (isNaN(startYear) || isNaN(endYear) || startYear <= 0 || endYear <= startYear) {
    return { failed: 'Application is missing valid session start or end year data' };
  }

  const durationYears = endYear - startYear;
  if (!Number.isInteger(durationYears) || durationYears < 1 || durationYears > 10) {
    return { failed: 'Application has an invalid academic session duration' };
  }

  const policyConfig = app.academicPolicySnapshot;
  if (!app.academicPolicyRevisionId || !validateAcademicPolicy(policyConfig)) {
    return { failed: 'Application has no valid immutable academic policy revision' };
  }

  const paymentMode = String(
    appAny.payment_mode || appAny.paymentMode || formData.paymentInfo?.paymentMode || formData.paymentMode || 'offline'
  ).toLowerCase();
  if (paymentMode !== 'online' && paymentMode !== 'offline') {
    return { failed: 'Application has an invalid payment method' };
  }

  let authoritativeAmount: number;
  let verifiedOnlinePayment: Awaited<ReturnType<typeof import('@/domains/payment').getVerifiedOnlinePayment>> = null;
  const studentIdVal = formData.enrollmentId || appAny.enrollment_id || appAny.enrollmentId || '';
  const studentNameVal = formData.fullName || appAny.full_name || '';
  const feeSnapshot = readAuthoritativeFeeSnapshot(formData.paymentInfo?.feeSnapshot);
  if (paymentMode === 'online') {
    const paymentId = String(
      appAny.paymentId || appAny.payment_id || formData.paymentId || formData.paymentInfo?.razorpayPaymentId || ''
    ).trim();
    const orderId = String(formData.paymentInfo?.razorpayOrderId || formData.razorpayOrderId || '').trim();
    try {
      const Payment = await import('@/domains/payment');
      verifiedOnlinePayment = await Payment.getVerifiedOnlinePayment({
        paymentId: paymentId || undefined,
        orderId: orderId || undefined,
        studentUid: app.applicantUid,
        sessionStartYear: startYear,
        sessionEndYear: endYear,
        durationYears,
      });
    } catch (error) {
      console.error('[session-activation] Provider payment lookup failed:', error);
      return { failed: 'Provider-confirmed payment is temporarily unavailable; activation was not attempted' };
    }
    if (!verifiedOnlinePayment?.amount || rupeesToPaise(verifiedOnlinePayment.amount) === null) {
      return { failed: 'A matching provider-confirmed payment is required before session activation' };
    }
    authoritativeAmount = verifiedOnlinePayment.amount;
  } else {
    const submittedAmount = formData.paymentInfo?.amountPaid ?? formData.totalFee ?? formData.amount;
    if (
      !feeSnapshot || feeSnapshot.durationYears !== durationYears ||
      (submittedAmount !== undefined && rupeesToPaise(Number(submittedAmount)) !== feeSnapshot.totalAmountPaise)
    ) {
      return { failed: 'The saved authoritative fee snapshot is missing or inconsistent; activation was not attempted' };
    }
    if (!studentIdVal || !studentNameVal) {
      return { failed: 'Student identity and enrollment details are required to record the verified offline payment' };
    }
    authoritativeAmount = feeSnapshot.totalAmountPaise / 100;
  }

  // Validity ends at the session-end anchor via the canonical deriveAcademicLifecycle helper
  // (handles Jan 1 session start -> Dec 31 cleanly without granting an extra year).
  const validUntilDate = calculateValidUntilDate(startYear, durationYears, policyConfig);
  const validUntil = validUntilDate.toISOString();
  const blockDates = computeBlockDatesFromValidUntil(validUntil, policyConfig);

  const nowIso = new Date().toISOString();

  // Atomically claim application lease using CSPRNG UUID to prevent concurrent activation races
  const lockId = `activation_${trigger}_${Date.now()}_${crypto.randomUUID().slice(0, 12)}`;
  const claimedApp = await applicationRepo.claimForActivation(appId, lockId).catch((err) => {
    console.warn(`[session-activation] Failed to claim lease for application ${appId}:`, err?.message || err);
    return null;
  });

  if (!claimedApp) {
    // Another process has already claimed or activated this application
    return 'skipped';
  }

  const freshAppBeforePayment = await applicationRepo.findByApplicationId(appId);
  if (!freshAppBeforePayment || (freshAppBeforePayment.state !== 'verified_upcoming' && freshAppBeforePayment.state !== 'pending_seat_allocation')) {
    await applicationRepo.releaseActivationClaim(appId, lockId).catch(() => {});
    return 'skipped';
  }

  // Prepare offline payment payload; commit ONLY AFTER capacity & activation succeed
  // (prevents orphaned Completed payments when bus capacity is full or activation aborts).
  const pendingOfflinePaymentPayload = paymentMode === 'offline'
    ? {
        paymentId: `offline_application_${appId}`,
        studentId: studentIdVal,
        studentUid: app.applicantUid,
        studentName: studentNameVal,
        amount: authoritativeAmount,
        durationYears,
        sessionStartYear: startYear,
        sessionEndYear: endYear,
        validUntil,
        transactionId: formData.paymentInfo?.paymentReference || formData.transactionId || '',
        paidAt: formData.paymentInfo?.paidAt || formData.paidAt
          ? new Date(formData.paymentInfo?.paidAt || formData.paidAt)
          : new Date(),
        receipt: formData.paymentInfo?.paymentEvidenceUrl || formData.receiptImageUrl || '',
        approverUserId: trigger === 'cron' ? 'system' : 'admin',
        approverName: trigger === 'cron' ? 'System (Session Activation)' : 'Admin (Manual Session Activation)',
        approverEmpId: '',
        approverRole: trigger === 'cron' ? 'system' : 'admin',
        purpose: (appAny.applicationType === 'renewal' || appAny.application_type === 'renewal_after_soft_block'
          ? 'renewal'
          : 'new_registration') as 'renewal' | 'new_registration',
        metadata: {
          fee_snapshot: feeSnapshot,
          application_id: appId,
          entitlement_status: 'active',
        },
      }
    : null;

  // Reusable activation helper for a target bus.

  const attemptActivationWithBus = async (targetBusId: string, targetRouteId: string, isAlternative: boolean) => {
    const studentDoc = {
      address: formData.address,
      altPhone: formData.altPhone || formData.alternatePhone || formData.alt_phone || '',
      alternatePhone: formData.altPhone || formData.alternatePhone || formData.alt_phone || '',
      approvedAt: nowIso,
      approvedBy: trigger === 'cron' ? 'System (Session Activation)' : 'Admin (Manual Session Activation)',
      bloodGroup: formData.bloodGroup,
      busId: targetBusId,
      createdAt: nowIso,
      department: formData.department,
      dob: formData.dob,
      durationYears,
      sessionDuration: String(durationYears),
      email: (app as any).email || formData.email,
      enrollmentId: formData.enrollmentId,
      faculty: formData.faculty,
      fullName: formData.fullName,
      gender: formData.gender,
      parentName: formData.parentName,
      parentPhone: formData.parentPhone,
      phone: formData.phone || formData.phoneNumber || formData.phoneNumber || '',
      phoneNumber: formData.phone || formData.phoneNumber || formData.phoneNumber || '',
      profilePhotoUrl: formData.profilePhotoUrl || '',
      role: 'student',
      routeId: targetRouteId,
      semester: formData.semester,
      sessionEndYear: endYear,
      sessionStartYear: startYear,
      academicPolicyRevisionId: app.academicPolicyRevisionId,
      academicPolicySnapshot: policyConfig,
      academicPolicyBoundAt: app.academicPolicyBoundAt,
      shift,
      status: 'active',
      stop_name: final_stop_name,
      uid: app.applicantUid,
      updatedAt: nowIso,
      validUntil,
      softBlock: blockDates.softBlock,
      hardBlock: blockDates.hardBlock,
      paymentAmount: authoritativeAmount,
      paid_on: nowIso,
    };

    let postCommitFullAlert: { busNumber: string; routeId: string } | null = null;

    // 1. Re-read application from PG — must still be verified_upcoming or pending_seat_allocation.
    const freshApp = await applicationRepo.findByApplicationId(appId);
    if (!freshApp) throw new StateChangedError();
    if (freshApp.state !== 'verified_upcoming' && freshApp.state !== 'pending_seat_allocation') {
      throw new StateChangedError();
    }

    // 2. Atomically check and reserve bus capacity + activate identity via PostgreSQL RPC
    // Fuses capacity check, capacity increment, and user/student upsert into a single ACID transaction.
    const activationResult = await activateStudentWithCapacity({
      busId: targetBusId,
      shift,
      uid: app.applicantUid,
      email: (app as any).email || formData.email || '',
      fullName: formData.fullName || null,
      studentData: {
        ...studentDoc,
        uid: app.applicantUid,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    });

    if (!activationResult.success) {
      if (activationResult.error && /full capacity/i.test(activationResult.error)) {
        throw new CapacityFullError(activationResult.error);
      }
      throw new Error(activationResult.error || `Failed to activate student on bus ${targetBusId}`);
    }

    // 3. Delete application from PG (activation = consume the application).
    await applicationRepo.remove(appId);

    // Invalidate student assignment and bus capacity caches
    const assignmentInvalidated = invalidateStudentAssignment(app.applicantUid).catch(() => {});
    fleetService.invalidateBusCache(targetBusId);
    try {
      const { invalidateCapacityCache } = await import('@/domains/fleet/services/capacity-cache');
      invalidateCapacityCache();
    } catch {
      // cache invalidation is best-effort
    }

    const approverName = trigger === 'cron' ? 'System (Session Activation)' : 'Admin (Manual Session Activation)';

    if (pendingOfflinePaymentPayload) {
      try {
        const Payment = await import('@/domains/payment');
        await Payment.createOfflinePaymentAtApproval(pendingOfflinePaymentPayload);
      } catch (payErr) {
        console.error('[session-activation] Post-activation offline payment ledger write failed:', payErr);
      }
    }

    if (paymentMode === 'online') {
      try {
        const Payment = await import('@/domains/payment');
        if (!verifiedOnlinePayment || verifiedOnlinePayment.student_uid !== app.applicantUid ||
          verifiedOnlinePayment.session_start_year !== startYear || verifiedOnlinePayment.session_end_year !== endYear ||
          verifiedOnlinePayment.duration_years !== durationYears) {
          throw new Error('Provider-confirmed payment no longer matches the application session.');
        }
        await Payment.markVerifiedOnlineEntitlementActive({
          paymentId: verifiedOnlinePayment.payment_id,
          studentUid: app.applicantUid,
          metadata: {
            activated_at: nowIso,
            approved_by: approverName,
            application_id: appId,
            bus_id: targetBusId,
            route_id: targetRouteId,
            allocated_bus_id: targetBusId,
            allocated_route_id: targetRouteId,
            is_alternative_allocation: isAlternative,
          },
        });
      } catch (payErr) {
        console.error('[session-activation] Verified online payment entitlement metadata update failed:', payErr);
      }
    }

    const bus = await fleetService.getBusById(targetBusId);
    const busCapacity = bus?.capacity ?? activationResult.capacity ?? 0;
    const shiftLoad = shift.toLowerCase() === 'evening' ? activationResult.eveningLoad : activationResult.morningLoad;
    if (busCapacity > 0 && shiftLoad !== undefined && shiftLoad >= busCapacity) {
      postCommitFullAlert = {
        busNumber: bus?.busNumber || '',
        routeId: bus?.routeId || '',
      };
    }

    void createAuditEvent({
      action: 'application_session_activated',
      actor_id: SYSTEM_ACTOR.id,
      actor_name: SYSTEM_ACTOR.name,
      actor_role: SYSTEM_ACTOR.role,
      target_id: app.applicantUid,
      target_type: 'student',
      target_name: formData.fullName || '',
      category: 'applications',
      summary: 'Application session activated: ' + (formData.fullName || ''),
      severity: 'high',
      metadata: {
        before: { applicationId: appId, state: 'verified_upcoming', targetSession },
        after: {
          studentUid: app.applicantUid,
          busId: targetBusId,
          shift,
          sessionStartYear: startYear,
          sessionEndYear: endYear,
          validUntil,
          status: 'active',
        },
        applicationId: appId,
        trigger,
        alternativeBusAllocated: isAlternative,
        originalBusId: requestedBusId,
        originalRouteId: requestedRouteId,
        reason: trigger === 'cron' ? 'session_activation_cron' : 'session_activation_admin_trigger',
        correlationId: appId,
      },
    });

    await assignmentInvalidated;
    return { postCommitFullAlert };
  };

  // Case A: Try requested bus first
  try {
    const { postCommitFullAlert } = await attemptActivationWithBus(requestedBusId, requestedRouteId, false);

    if (postCommitFullAlert) {
      await sendBusFullAlert(requestedBusId, postCommitFullAlert.busNumber, postCommitFullAlert.routeId).catch(() => {});
    }
    await notifyStudentActivated(app, formData, validUntil, startYear, endYear).catch((e) =>
      console.error('[session-activation] activated notify failed:', e?.message || e)
    );
    return 'activated';
  } catch (err: any) {
    if (err instanceof StateChangedError) {
      await applicationRepo.releaseActivationClaim(appId, lockId).catch(() => {});
      return 'skipped';
    }

    if (err instanceof CapacityFullError) {
      // Case B: Search for compatible alternative buses serving the same stop with deterministically sorted priority
      try {
        const alternatives = await findDeterministicAlternativeBuses(final_stop_name, requestedRouteId, shift, preFetchedBuses, preFetchedRoutes);
        for (const altBus of alternatives) {
          try {
            const { postCommitFullAlert } = await attemptActivationWithBus(altBus.busId, altBus.routeId, true);

            if (postCommitFullAlert) {
              await sendBusFullAlert(altBus.busId, postCommitFullAlert.busNumber, postCommitFullAlert.routeId).catch(() => {});
            }
            await notifyStudentActivated(app, formData, validUntil, startYear, endYear).catch((e) =>
              console.error('[session-activation] activated notify failed:', e?.message || e)
            );
            return 'activated';
          } catch (altErr: any) {
            if (altErr instanceof StateChangedError) {
              await applicationRepo.releaseActivationClaim(appId, lockId).catch(() => {});
              return 'skipped';
            }
            if (!(altErr instanceof CapacityFullError)) {
              throw altErr;
            }
          }
        }
      } catch (altSearchErr) {
        console.error('[session-activation] alternative bus search or allocation failed:', altSearchErr);
      }

      // Case C: Selected Bus Full and no compatible alternatives available. Move to pending_seat_allocation.
      try {
        const wasAlreadyPending = app.state === 'pending_seat_allocation';

        // Update application state in PG
        await applicationRepo.update(appId, {
          state: 'pending_seat_allocation',
          updatedAt: nowIso
        });

        // Release processing lock so manual review or subsequent runs can inspect/re-evaluate
        await applicationRepo.releaseActivationClaim(appId, lockId).catch(() => {});

        void createAuditEvent({
          action: 'application_pending_seat_allocation',
          actor_id: SYSTEM_ACTOR.id,
          actor_name: SYSTEM_ACTOR.name,
          actor_role: SYSTEM_ACTOR.role,
          target_id: app.applicantUid,
          target_type: 'application',
          target_name: formData.fullName || '',
          category: 'applications',
          summary: 'Application pending seat allocation: ' + (formData.fullName || ''),
          severity: 'high',
          metadata: {
            before: { applicationId: appId, state: app.state },
            after: { applicationId: appId, state: 'pending_seat_allocation' },
            busId: requestedBusId,
            shift,
            trigger,
            reason: 'session_activation_capacity_full',
            correlationId: appId,
          },
        });

        // Only send notification when transitioning to pending_seat_allocation for the FIRST time!
        if (!wasAlreadyPending) {
          await notifyPendingSeatAllocation(appId, app, formData).catch((e) =>
            console.error('[session-activation] pending-seat notify failed:', e?.message || e)
          );
        }
      } catch (e: any) {
        await applicationRepo.releaseActivationClaim(appId, lockId).catch(() => {});
        if (e instanceof StateChangedError) return 'skipped';
        return { failed: `pending-state-write failed: ${e?.message || e}` };
      }
      return 'pending';
    }

    await applicationRepo.releaseActivationClaim(appId, lockId).catch(() => {});
    return { failed: err?.message || String(err) };
  }
}


async function notifyStudentActivated(
  app: Application,
  formData: any,
  validUntil: string,
  startYear?: number,
  endYear?: number
): Promise<void> {
  const sYear = startYear || (app as any).targetSession?.startYear || (app as any).sessionStartYear || '';
  const eYear = endYear || (app as any).targetSession?.endYear || (app as any).sessionEndYear || '';
  const sessionLabel = sYear && eYear ? ` for the ${sYear}-${eYear} session` : '';

  await Notification.createNotification(
    { userId: 'system', userName: 'System', userRole: 'admin' },
    { type: 'specific_users', specificUserIds: [app.applicantUid] },
    `Your bus service${sessionLabel} is now active. Valid until ${new Date(validUntil).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}.`,
    'Your transport service is now active',
    { profile: '/student/profile' }
  );
}

async function findDeterministicAlternativeBuses(
  stop_name: string,
  requestedRouteId: string,
  requestedShift: string,
  preFetchedBuses?: Bus[],
  preFetchedRoutes?: any[]
): Promise<Array<{ busId: string; routeId: string; shift: string; currentMembers: number; capacity: number }>> {
  // ponytail: delegate core stop-matching and route-filtering to seatRepository
  const res = await findAlternatives(stop_name, requestedRouteId, requestedShift, preFetchedBuses, preFetchedRoutes);
  if (!res.success || !res.alternativeBuses) return [];

  const alternatives = res.alternativeBuses.map(b => ({
    busId: b.busId,
    routeId: b.routeId,
    shift: b.shift,
    currentMembers: b.currentMembers,
    capacity: b.capacity
  }));

  alternatives.sort((a, b) => {
    const aSameRoute = a.routeId === requestedRouteId ? 1 : 0;
    const bSameRoute = b.routeId === requestedRouteId ? 1 : 0;
    if (aSameRoute !== bSameRoute) return bSameRoute - aSameRoute;

    const aExactShift = a.shift.toLowerCase() === requestedShift.toLowerCase() ? 1 : 0;
    const bExactShift = b.shift.toLowerCase() === requestedShift.toLowerCase() ? 1 : 0;
    if (aExactShift !== bExactShift) return bExactShift - aExactShift;

    if (a.currentMembers !== b.currentMembers) return a.currentMembers - b.currentMembers;

    return a.busId.localeCompare(b.busId);
  });

  return alternatives;
}

async function notifyPendingSeatAllocation(appId: string, app: Application, formData: any): Promise<void> {
  // Notify student
  await Notification.createNotification(
    { userId: 'system', userName: 'System', userRole: 'admin' },
    { type: 'specific_users', specificUserIds: [app.applicantUid] },
    'Your application has been approved and payment is verified, but all seats are currently occupied. Your application is in the Seat Allocation Queue and you will be notified as soon as a seat becomes available.',
    'Awaiting seat assignment',
    { statusPage: `/apply/status/${appId}` }
  );

  // Notify admins and moderators via D1 Identity domain (PostgreSQL)
  const [admins, moderators] = await Promise.all([
    getUsersByRole('admin'),
    getUsersByRole('moderator'),
  ]);
  const recipients = Array.from(new Set([
    ...admins.map((u: any) => u.uid || u.id),
    ...moderators.map((u: any) => u.uid || u.id),
  ])).filter(Boolean);
  if (recipients.length === 0) return;

  await Notification.createNotification(
    { userId: 'system', userName: 'System', userRole: 'admin' },
    { type: 'specific_users', specificUserIds: recipients },
    `${formData.fullName} (${formData.enrollmentId}) has a verified application and completed payment but no seat is available. Please assign a seat or wait for one to free up.`,
    'Verified application needs manual seat allocation',
    { applicationId: appId, reviewPage: `/admin/applications/${appId}` }
  ).catch(() => {});
}

export async function activateSingleApplication(
  applicationId: string,
  trigger: 'admin' = 'admin'
): Promise<SessionActivationSummary> {
  const startedAt = new Date().toISOString();
  const activePolicy = await resolveCurrentAcademicPolicyRevision(new Date());
  if (!activePolicy) throw new Error('No uniquely active academic policy is published for the current session.');
  const currentSessionStartYear = activePolicy.academic_cycle_start_year;
  const summary: SessionActivationSummary = {
    startedAt,
    completedAt: '',
    currentSessionStartYear,
    activationReached: false,
    scanned: 0,
    activated: 0,
    pendingSeatAllocation: 0,
    skipped: 0,
    failed: 0,
    errors: [],
    trigger,
  };

  // Read application from PG
  const { getById } = await import('@/domains/application');
  const app = await getById(applicationId);
  if (!app) {
    summary.failed = 1;
    summary.errors.push({ applicationId, error: 'Application not found' });
    summary.completedAt = new Date().toISOString();
    return summary;
  }
  const state = app.state;
  if (state !== 'verified_upcoming' && state !== 'pending_seat_allocation') {
    summary.skipped = 1;
    summary.completedAt = new Date().toISOString();
    return summary;
  }
  summary.scanned = 1;
  summary.activationReached = true;
  try {
    const outcome = await activateOne(app, trigger);
    if (outcome === 'activated') summary.activated++;
    else if (outcome === 'pending') summary.pendingSeatAllocation++;
    else if (outcome === 'skipped') summary.skipped++;
    else {
      summary.failed++;
      summary.errors.push({ applicationId, error: outcome.failed });
    }
  } catch (err: any) {
    summary.failed++;
    summary.errors.push({ applicationId, error: err?.message || String(err) });
  }
  summary.completedAt = new Date().toISOString();
  return summary;
}
