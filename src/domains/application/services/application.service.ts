/**
 * ApplicationService
 *
 * Responsibilities: application workflow orchestration, CRUD, approval,
 * rejection, submission, review.
 *
 * This service is an ORCHESTRATOR. It coordinates cross-domain operations
 * via public domain APIs (Identity, Payment, Audit, Notification) but never
 * writes to their tables directly.
 *
 * Cross-domain writes happen via PostgreSQL RPCs (called from TypeScript):
 *   - approve_application()     → Application table only
 *   - identity_activate_student() → Identity tables only (fresh applications)
 *   - finalize_application_approval() → Application table only
 *
 * All side effects are idempotent. Retrying a completed operation
 * never produces duplicate state.
 *
 * D8 RENEWAL PATH — renewal applications follow a different approval flow:
 *   - Fresh: identity_activate_student → finalize (delete)
 *   - Renewal: Student.update() → Seat.assignSeat() if seat released → finalize (preserve as approved)
 *   - Renewal applications are PRESERVED in approved state (audit trail).
 */
import { createAuditEvent } from '@/domains/audit';
import { deleteUnauthUser } from '@/domains/identity';
import * as Notification from '@/domains/notification';
import * as Seat from '@/domains/seat';
import * as Student from '@/domains/student';
import { randomUUID } from 'crypto';
import { getCurrentBusFee } from '@/lib/bus-fee-service';
import { resolveCurrentAcademicPolicyRevision, validateAcademicPolicy } from '@/domains/calendar/services/academic-policy.service';
import { createAuthoritativeFeeSnapshot, readAuthoritativeFeeSnapshot, rupeesToPaise } from '@/lib/payment/fee-snapshot';
import { getSupabaseServer } from '@/lib/supabase-server';
import type { Application,ApplicationState,ApplicationType } from '@/lib/types/application';
import { isUpcomingApplication } from '@/lib/utils/application-eligibility';
import { calculateValidUntilDate } from '@/lib/utils/date-utils';
import { computeBlockDatesFromValidUntil } from '@/lib/utils/deadline-computation';
import { isValidStudentShift, normalizeShift } from '@/lib/utils/shift-utils';
import * as repository from '../repositories/application.repository';

// ─── CRUD Methods ────────────────────────────────────────────────────────────

export async function getAll(): Promise<Application[]> {
  return repository.findAll();
}

export async function getAllPaginated(limit: number, offset: number): Promise<Application[]> {
  return repository.findAllPaginated(limit, offset);
}

export async function getById(id: string): Promise<Application | null> {
  return repository.findByApplicationId(id);
}

export async function getByApplicantUid(uid: string): Promise<Application | null> {
  return repository.findByApplicantUid(uid);
}

export async function getAllByState(state: ApplicationState): Promise<Application[]> {
  return repository.findAllByState(state);
}

export async function getAllByStateAndType(
  state: ApplicationState,
  applicationType: ApplicationType
): Promise<Application[]> {
  return repository.findAllByStateAndType(state, applicationType);
}

export async function count(): Promise<number> {
  return repository.count();
}

// ─── Workflow Methods ────────────────────────────────────────────────────────

/**
 * Save or update a draft application.
 * Creates new draft if applicationId not provided.
 * Updates existing draft if in editable state.
 */
export async function saveDraft(
  uid: string,
  applicationId: string | undefined,
  formData: Record<string, any>
): Promise<{ success: boolean; applicationId?: string; error?: string }> {
  const now = new Date().toISOString();
  const requestedCycle = formData?.sessionInfo?.sessionStartYear ?? formData?.sessionInfo?.startYear ??
    formData?.sessionStartYear ?? formData?.startYear;
  const draftStartYear = Number(requestedCycle);
  if (requestedCycle === undefined || !Number.isInteger(draftStartYear) || draftStartYear < 2000 || draftStartYear > 2200) {
    return { success: false, error: 'Select a valid academic cycle before saving the application.' };
  }

  if (applicationId) {
    // Update existing draft
    const existing = await repository.findByApplicationId(applicationId);
    if (!existing) {
      return { success: false, error: 'Application not found' };
    }
    if (existing.applicantUid !== uid) {
      return { success: false, error: 'Unauthorized' };
    }

    const immutableStates: ApplicationState[] = [
      'verified', 'submitted', 'verified_upcoming',
      'pending_seat_allocation', 'approved', 'rejected',
    ];
    if (immutableStates.includes(existing.state)) {
      return { success: false, error: 'Cannot edit application in current state' };
    }

    const policyBinding = await repository.bindAcademicPolicy(applicationId, uid, draftStartYear);
    if (!policyBinding.success) {
      const error = policyBinding.code === 'ACADEMIC_POLICY_MISSING'
        ? `No published academic policy exists for cycle ${draftStartYear}. Ask an administrator to publish one.`
        : policyBinding.code === 'ACADEMIC_POLICY_RECONCILIATION_REQUIRED'
          ? 'This legacy application has no recorded academic policy revision. An administrator must reconcile it before editing.'
          : policyBinding.code === 'APPLICATION_CYCLE_IMMUTABLE'
            ? 'The academic cycle for this application is already bound and cannot be changed.'
            : 'The academic policy for this application could not be verified.';
      return { success: false, error };
    }

    await repository.update(applicationId, {
      formData: formData as any,
      state: 'draft',
      sessionStartYear: draftStartYear,
      academicPolicyRevisionId: policyBinding.id,
      academicPolicySnapshot: policyBinding.policy,
      academicPolicyBoundAt: policyBinding.boundAt,
      updatedAt: now,
    });

    return { success: true, applicationId };
  }

  // Create the draft and bind the applicable revision in one PostgreSQL transaction.
  const newId = `app_${Date.now()}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const insertResult = await repository.insertWithAcademicPolicy({
    applicationId: newId,
    applicantUid: uid,
    formData: formData as any,
    state: 'draft',
    sessionStartYear: draftStartYear,
    stateHistory: [{ state: 'draft', timestamp: now, actor: uid }],
    verificationAttempts: 0,
    createdAt: now,
    updatedAt: now,
    createdBy: uid,
  } as Partial<Application>, draftStartYear);

  if (!insertResult.success) {
    return {
      success: false,
      error: insertResult.code === 'ACADEMIC_POLICY_MISSING'
        ? `No published academic policy exists for cycle ${draftStartYear}. Ask an administrator to publish one.`
        : 'The application draft could not be saved with a verified academic policy.',
    };
  }

  return { success: true, applicationId: newId };
}

/**
 * Submit a verified application via RPC (atomic verified → submitted).
 */
export async function submit(
  applicationId: string,
  uid: string
): Promise<{ success: boolean; error?: string; status?: number }> {
  const existing = await repository.findByApplicationId(applicationId);
  if (!existing) {
    return { success: false, error: 'Application not found', status: 404 };
  }
  if (existing.applicantUid && existing.applicantUid !== uid) {
    return { success: false, error: 'Unauthorized: applicant UID does not match actor', status: 403 };
  }
  if (!existing.academicPolicyRevisionId) {
    return { success: false, error: 'This application has no recorded academic policy revision. An administrator must reconcile it before submission.', status: 409 };
  }

  const db = getSupabaseServer();

  const { data: result, error } = await db.rpc('transition_application_state', {
    p_application_id: applicationId,
    p_new_state: 'submitted',
    p_actor_uid: uid,
  });

  if (error) {
    return { success: false, error: error.message, status: 500 };
  }

  return { success: result?.success, error: result?.error, status: result?.status };
}

/**
 * Submit a new application directly (bypass verification).
 * Creates application in submitted state.
 */
export async function submitFinal(
  uid: string,
  email: string,
  formData: Record<string, any>,
  body: Record<string, any> = {}
): Promise<{ success: boolean; applicationId?: string; error?: string; status?: number }> {
  const now = new Date().toISOString();
  const isRenewal = body.applicationType === 'renewal' || body.applicationType === 'renewal_after_soft_block';

  const LIVE_STATES: ApplicationState[] = [
    'submitted', 'approved', 'verified', 'awaiting_verification',
    'verified_upcoming', 'pending_seat_allocation',
  ];

  const existing = await repository.findByApplicantUid(uid);
  if (isRenewal) {
    if (existing && existing.applicationId !== (body.applicationId || uid) &&
        ['submitted', 'awaiting_verification', 'pending_seat_allocation', 'verified'].includes(existing.state)) {
      return { success: false, error: 'A renewal application is already in progress' };
    }
  } else {
    // FIX 25: Check student_profiles first; active students must renew rather than submit duplicate fresh app
    const student = await Student.getByUid(uid).catch(() => null);
    if (student && student.status === 'active') {
      return { success: false, error: 'Active students must submit a renewal application instead of a fresh application.' };
    }
    if (existing && ['submitted', 'verified', 'awaiting_verification', 'verified_upcoming', 'pending_seat_allocation'].includes(existing.state)) {
      return { success: false, error: 'An application is already in progress' };
    }
  }

  // SECURITY (HIGH-2): Validate applicant-supplied Cloudinary asset URLs at write time so
  // an applicant cannot attach another user's photo/receipt URL (prevents cross-tenant deletion IDOR & javascript: URI storage).
  {
    const imageUrlFields: Array<[string, unknown]> = [
      ['profilePhotoUrl', formData.profilePhotoUrl],
      ['profile_photo_url', formData.profile_photo_url],
      ['paymentEvidenceUrl', formData.paymentInfo?.paymentEvidenceUrl],
      ['receiptImageUrl', formData.receiptImageUrl],
    ];
    const nonEmptyUrls = imageUrlFields.filter(([, v]) => typeof v === 'string' && v.trim().length > 0);
    if (nonEmptyUrls.length > 0) {
      const { extractPublicId, isProjectCloudinaryUrl, isUserOwnedPublicId } = await import('@/lib/cloudinary-server');
      for (const [fieldName, rawVal] of nonEmptyUrls) {
        const urlStr = String(rawVal).trim();
        if (!isProjectCloudinaryUrl(urlStr)) {
          return {
            success: false,
            error: `Invalid ${fieldName}: must be a valid project Cloudinary HTTPS URL.`,
            status: 400,
          };
        }
        const publicId = extractPublicId(urlStr);
        if (!publicId || !isUserOwnedPublicId(publicId, uid)) {
          return {
            success: false,
            error: `Forbidden ${fieldName}: uploaded asset must belong to your account.`,
            status: 403,
          };
        }
      }
    }
  }

  // DPDP Act 2023 § 9: Server-side DOB & minor (<18) parental consent self-declaration enforcement.
  // - Fresh/future applications MUST provide a valid DOB (missing DOB cannot bypass age checks).
  // - Renewal applications ALWAYS read trusted DOB from student_profiles (never trusting client DOB).
  {
    const computeAgeYears = (dobStr: string): number | null => {
      const birthDate = new Date(dobStr);
      if (Number.isNaN(birthDate.getTime()) || birthDate > new Date()) return null;
      const today = new Date();
      let years = today.getFullYear() - birthDate.getFullYear();
      const mDiff = today.getMonth() - birthDate.getMonth();
      if (mDiff < 0 || (mDiff === 0 && today.getDate() < birthDate.getDate())) {
        years--;
      }
      return years;
    };

    if (isRenewal) {
      const renewalStudent = await Student.getByUid(uid).catch(() => null);
      const trustedDob = typeof (renewalStudent as any)?.dob === 'string' ? (renewalStudent as any).dob.trim() : '';
      // Never trust client-supplied DOB/consent flags on renewal payloads
      delete formData.minorConsentDeclaredAt;
      delete formData.minorConsentVerifiedAt;
      if (trustedDob) {
        formData.dob = trustedDob;
        const renewalAge = computeAgeYears(trustedDob);
        if (renewalAge !== null) {
          formData.authoritativeIsMinor = renewalAge < 18;
        }
      }
    } else {
      const rawDob = typeof formData.dob === 'string' ? formData.dob.trim() : '';
      if (!rawDob) {
        return { success: false, error: 'Date of Birth is required to complete age verification.', status: 400 };
      }
      const computedAge = computeAgeYears(rawDob);
      if (computedAge === null) {
        return { success: false, error: 'Valid Date of Birth is required.', status: 400 };
      }
      if (computedAge < 12 || computedAge > 100) {
        return { success: false, error: 'Applicant age must be between 12 and 100 years.', status: 400 };
      }
      formData.authoritativeIsMinor = computedAge < 18;
      delete formData.minorConsentVerifiedAt;
      if (computedAge < 18) {
        const parentName = String(formData.parentName || '').trim();
        const parentPhone = String(formData.parentPhone || '').trim();
        if (!parentName || !parentPhone || formData.parentalConsentAccepted !== true) {
          return {
            success: false,
            error: 'Applicants under 18 require parent/guardian contact details and parental consent acknowledgment before submitting.',
            status: 400,
          };
        }
        formData.minorConsentDeclaredAt = now;
        formData.minorConsentMethod = 'self_declaration_checkbox';
        formData.minorConsentVerificationStatus = 'pending_independent_verification';
      }
    }
  }

  // Preflight check for offline payment transaction reference anti-replay
  const offlineTxId = String(
    formData.transactionId ||
    formData.paymentInfo?.paymentReference ||
    body.transactionId ||
    ''
  ).trim();

  const requestedPaymentMode =
    body.paymentMode ||
    formData.paymentMode ||
    formData.paymentInfo?.paymentMode ||
    'offline';

  if (String(requestedPaymentMode).toLowerCase() === 'offline' && offlineTxId) {
    const db = getSupabaseServer();
    const cleanTxId = offlineTxId.trim();

    // SECURITY: Reject PostgREST filter metacharacters & wildcards (prevents filter injection
    // and wildcard bypasses like '%' or ',state.eq.submitted' in the .or() JSONB duplicate check).
    if (!/^[A-Za-z0-9/_-]{3,100}$/.test(cleanTxId)) {
      return {
        success: false,
        error: 'Transaction reference ID may only contain letters, numbers, hyphens, underscores, or slashes (3–100 characters).',
        status: 400,
      };
    }

    // 1. Check existing payments (fail closed on DB errors)
    const { data: existingPay, error: existingPayErr } = await db
      .from('payments')
      .select('payment_id, offline_transaction_id')
      .ilike('offline_transaction_id', cleanTxId)
      .in('status', ['Completed', 'Pending'])
      .limit(1);

    if (existingPayErr) {
      console.error('[ApplicationService] Failed to verify offline transaction uniqueness (payments):', existingPayErr.message);
      return {
        success: false,
        error: 'Unable to verify payment reference right now. Please try again shortly.',
        status: 503,
      };
    }

    if (existingPay && existingPay.length > 0) {
      return {
        success: false,
        error: 'This bank transaction reference ID has already been used.',
        status: 409,
      };
    }

    // 2. Direct PostgreSQL JSONB filter across all non-rejected applications (fail closed on DB errors)
    const targetAppId = body.applicationId || uid;
    const { data: dupApps, error: dupAppsErr } = await db
      .from('applications')
      .select('application_id')
      .not('state', 'in', '("rejected","cancelled","expired")')
      .neq('application_id', targetAppId)
      .or(`form_data->>transactionId.ilike.${cleanTxId},form_data->paymentInfo->>paymentReference.ilike.${cleanTxId},form_data->paymentInfo->>transactionId.ilike.${cleanTxId},form_data->paymentDetails->>transactionId.ilike.${cleanTxId},payment_info->>transactionId.ilike.${cleanTxId}`)
      .limit(1);

    if (dupAppsErr) {
      console.error('[ApplicationService] Failed to verify offline transaction uniqueness (applications):', dupAppsErr.message);
      return {
        success: false,
        error: 'Unable to verify payment reference right now. Please try again shortly.',
        status: 503,
      };
    }

    if (dupApps && dupApps.length > 0) {
      return {
        success: false,
        error: 'This bank transaction reference ID has already been used.',
        status: 409,
      };
    }
  }

  const rawStartYear = formData.sessionStartYear || formData.sessionInfo?.sessionStartYear || formData.startYear || formData.session_start_year || formData.start_year ||
    body.sessionStartYear || body.startYear;
  const rawDurationYears = formData.durationYears || formData.sessionInfo?.durationYears || body.durationYears ||
    ((formData.sessionEndYear || formData.sessionInfo?.sessionEndYear) && rawStartYear
      ? Number(formData.sessionEndYear || formData.sessionInfo?.sessionEndYear) - Number(rawStartYear)
      : undefined);
  const requestedStartYear = rawStartYear === undefined ? undefined : Number(rawStartYear);
  const requestedDurationYears = rawDurationYears === undefined ? undefined : Number(rawDurationYears);

  if (requestedStartYear !== undefined && (!Number.isInteger(requestedStartYear) || requestedStartYear < 2000 || requestedStartYear > 2200)) {
    return { success: false, error: 'A valid academic session year is required.', status: 400 };
  }
  if (requestedDurationYears !== undefined && (!Number.isInteger(requestedDurationYears) || requestedDurationYears < 1 || requestedDurationYears > 10)) {
    return { success: false, error: 'A valid application duration is required.', status: 400 };
  }

  const paymentMode = String(body.paymentMode || formData.paymentMode || formData.paymentInfo?.paymentMode || 'offline').toLowerCase();
  if (paymentMode !== 'online' && paymentMode !== 'offline') {
    return { success: false, error: 'Payment method is invalid.', status: 400 };
  }

  let startYear = requestedStartYear;
  let durationYears = requestedDurationYears;
  let paymentPolicyRevisionId: string | undefined;
  let paymentFormData = { ...formData };

  if (paymentMode === 'online') {
    const paymentId = String(formData.paymentInfo?.razorpayPaymentId || formData.paymentId || body.paymentId || '').trim();
    const orderId = String(formData.paymentInfo?.razorpayOrderId || formData.razorpayOrderId || body.razorpayOrderId || '').trim();
    let verifiedPayment;
    try {
      const Payment = await import('@/domains/payment');
      verifiedPayment = await Payment.getVerifiedOnlinePayment({ paymentId, orderId, studentUid: uid });
    } catch (error) {
      console.error('[application] Could not verify captured online payment:', error);
      return { success: false, error: 'Payment confirmation is temporarily unavailable. Retry after the payment record is checked.', status: 503 };
    }
    if (!verifiedPayment || !verifiedPayment.session_start_year || !verifiedPayment.session_end_year || !verifiedPayment.duration_years) {
      return { success: false, error: 'A provider-confirmed payment for this student and session is required before submitting the application.', status: 409 };
    }
    const policySnapshot = verifiedPayment.metadata?.academic_policy_snapshot;
    const policyRevisionId = String(verifiedPayment.metadata?.academic_policy_revision_id || '');
    if (!policyRevisionId || !validateAcademicPolicy(policySnapshot)) {
      return { success: false, error: 'The payment has no valid immutable academic policy snapshot.', status: 409 };
    }
    const paymentFeeSnapshot = readAuthoritativeFeeSnapshot(verifiedPayment.metadata?.fee_snapshot);
    const expectedPurpose = isRenewal ? 'renewal' : 'new_registration';
    const paymentOrderType = String(verifiedPayment.metadata?.order_type || verifiedPayment.metadata?.type || '');
    if (!paymentFeeSnapshot || paymentFeeSnapshot.academicCycleStartYear !== verifiedPayment.session_start_year ||
        paymentFeeSnapshot.purpose !== expectedPurpose ||
        (paymentOrderType && paymentOrderType !== expectedPurpose) ||
        paymentFeeSnapshot.totalAmountPaise !== rupeesToPaise(verifiedPayment.amount)) {
      return { success: false, error: 'The payment has no matching immutable cycle fee snapshot.', status: 409 };
    }
    if (
      (requestedStartYear !== undefined && requestedStartYear !== verifiedPayment.session_start_year) ||
      (requestedDurationYears !== undefined && requestedDurationYears !== verifiedPayment.duration_years) ||
      verifiedPayment.session_end_year !== verifiedPayment.session_start_year + verifiedPayment.duration_years
    ) {
      return { success: false, error: 'The payment session does not match the submitted academic session.', status: 409 };
    }
    startYear = verifiedPayment.session_start_year;
    durationYears = verifiedPayment.duration_years;
    paymentPolicyRevisionId = policyRevisionId;
    const paymentInfo = formData.paymentInfo && typeof formData.paymentInfo === 'object' ? formData.paymentInfo : {};
    paymentFormData = {
      ...formData,
      durationYears,
      sessionStartYear: startYear,
      sessionEndYear: verifiedPayment.session_end_year,
      totalFee: verifiedPayment.amount,
      paymentMode: 'online',
      paymentInfo: {
        ...paymentInfo,
        paymentMode: 'online',
        razorpayPaymentId: verifiedPayment.razorpay_payment_id,
        razorpayOrderId: verifiedPayment.razorpay_order_id,
        amountPaid: verifiedPayment.amount,
        paymentStatus: 'paid',
        feeSnapshot: paymentFeeSnapshot,
      },
    };
  } else {
    if (startYear === undefined || durationYears === undefined) {
      return { success: false, error: 'Academic session and duration are required before submitting an offline payment application.', status: 400 };
    }
    const feePurpose = isRenewal ? 'renewal' : 'new_registration';
    const feeConfig = await getCurrentBusFee(startYear, feePurpose).catch((error) => {
      console.error('[application] Official fee lookup failed:', error);
      return null;
    });
    if (!feeConfig) {
      return { success: false, error: 'The official fee is temporarily unavailable. No application or payment record was created.', status: 503 };
    }
    const feeSnapshot = createAuthoritativeFeeSnapshot({
      amountPerYearRupees: feeConfig.amount,
      academicCycleStartYear: startYear,
      purpose: feePurpose,
      feeRevisionId: feeConfig.id,
      durationYears,
      feeVersion: feeConfig.version,
      feeUpdatedAt: feeConfig.updatedAt,
    });
    if (!feeSnapshot) {
      return { success: false, error: 'The official fee configuration is invalid. No application or payment record was created.', status: 503 };
    }
    const submittedAmount = formData.paymentInfo?.amountPaid ?? formData.totalFee ?? formData.amount;
    if (submittedAmount !== undefined && rupeesToPaise(Number(submittedAmount)) !== feeSnapshot.totalAmountPaise) {
      return { success: false, error: 'The submitted amount does not match the authoritative fee for this session.', status: 409 };
    }
    const paymentInfo = formData.paymentInfo && typeof formData.paymentInfo === 'object' ? formData.paymentInfo : {};
    paymentFormData = {
      ...formData,
      durationYears,
      sessionStartYear: startYear,
      sessionEndYear: startYear + durationYears,
      totalFee: feeSnapshot.totalAmountPaise / 100,
      paymentMode: 'offline',
      paymentInfo: {
        ...paymentInfo,
        paymentMode: 'offline',
        amountPaid: feeSnapshot.totalAmountPaise / 100,
        feeSnapshot,
      },
    };
  }

  if (startYear === undefined || durationYears === undefined) {
    return { success: false, error: 'Academic session and duration are unavailable.', status: 400 };
  }

  let appType: ApplicationType = (body.applicationType || body.application_type) as ApplicationType;
  if (!appType) {
    const activePolicy = await resolveCurrentAcademicPolicyRevision();
    if (!activePolicy) {
      return { success: false, error: 'No unique published policy applies to the current academic session.', status: 409 };
    }
    if (!isRenewal && startYear < activePolicy.academic_cycle_start_year) {
      return {
        success: false,
        error: `Academic cycle ${startYear} has already ended. Please select the current or upcoming academic session.`,
        status: 400,
      };
    }
    if (startYear > activePolicy.academic_cycle_start_year) {
      appType = 'future';
    } else {
      appType = 'fresh';
    }
  }

  const busId = formData.busId || formData.bus_id || formData.selectedBus || body.busId || body.bus_id;
  const routeId = formData.routeId || formData.route_id || formData.selectedRoute || body.routeId || body.route_id;
  const stop_name = formData.stop_name || formData.selected_stop_name || formData.selectedStop || body.stop_name;
  const rawShift = formData.shift || formData.selectedShift || body.shift;
  const shift = normalizeShift(rawShift);

  if (!shift || !isValidStudentShift(shift)) {
    return {
      success: false,
      error: 'Shift selection (Morning or Evening) is required for application submission.',
      status: 400,
    };
  }

  let needsCapacityReview = Boolean(body.needsCapacityReview);
  if (busId && !needsCapacityReview) {
    try {
      const cap = await Seat.getCapacity(busId, shift);
      if (cap && (!cap.available || cap.shiftLoad >= cap.capacity)) {
        needsCapacityReview = true;
      }
    } catch (e) {
      console.warn('Could not verify server-side bus capacity at submission:', e);
    }
  }

  const applicationData: any = {
    applicationId: body.applicationId || uid,
    applicantUid: uid,
    email,
    state: 'submitted',
    formData: paymentFormData as any,
    busId,
    routeId,
    stop_name,
    shift,
    sessionStartYear: startYear,
    sessionEndYear: startYear + durationYears,
    submittedAt: now,
    createdAt: now,
    updatedAt: now,
    verifiedBy: paymentMode === 'online'
      ? 'system_online_payment'
      : 'system_offline_submission_bypass',
    verifiedAt: now,
    needsCapacityReview,
    applicationType: appType,
    targetSession: body.targetSession || { startYear, endYear: startYear + durationYears, durationYears },
    eligibleApproval: body.eligibleApproval,
  } as Partial<Application>;

  const existingApplication = await repository.findByApplicationId(applicationData.applicationId!);
  if (existingApplication) {
    if (existingApplication.applicantUid !== uid) {
      return { success: false, error: 'Application belongs to another user.', status: 409 };
    }
    if (existingApplication.state !== 'draft' && existingApplication.state !== 'awaiting_verification') {
      return { success: false, error: 'Application is already committed and cannot be overwritten.', status: 409 };
    }
    if (paymentPolicyRevisionId && existingApplication.academicPolicyRevisionId !== paymentPolicyRevisionId) {
      return { success: false, error: 'The existing application and payment are bound to different academic policy revisions.', status: 409 };
    }
    const binding = await repository.bindAcademicPolicy(applicationData.applicationId!, uid, startYear);
    if (!binding.success) {
      return { success: false, error: 'The existing application policy binding must be reconciled before submission.', status: 409 };
    }
    await repository.upsert({
      ...applicationData,
      academicPolicyRevisionId: binding.id,
      academicPolicySnapshot: binding.policy,
      academicPolicyBoundAt: binding.boundAt,
    });
  } else {
    const inserted = await repository.insertWithAcademicPolicy(applicationData, startYear, paymentPolicyRevisionId);
    if (!inserted.success) {
      return {
        success: false,
        error: inserted.code === 'ACADEMIC_POLICY_MISSING'
          ? `No published academic policy exists for cycle ${startYear}. Ask an administrator to publish one.`
          : 'The application could not be committed with an authoritative academic policy.',
        status: inserted.code === 'ACADEMIC_POLICY_MISSING' ? 409 : 500,
      };
    }
  }

  return { success: true, applicationId: applicationData.applicationId };
}

/**
 * Verify an upcoming (future-session) application.
 *
 * Future-session applications follow the gating lifecycle (PHASE 2 & Session Activation Engine):
 * 1. Application is submitted for a future academic session.
 * 2. Admin/Moderator reviews documents/payment evidence and clicks "Verify".
 * 3. Application state transitions to 'verified_upcoming'.
 * 4. NO student profile is created in /students.
 * 5. NO bus capacity is incremented / seat allocated.
 * 6. NO active transport access is granted.
 * 7. When the academic session starts (or session activation engine runs),
 *    the application is activated and assigned a seat.
 */
export async function verifyUpcoming(
  applicationId: string,
  verifierData: { uid: string; name: string; role: string },
  notes?: string
): Promise<{ success: boolean; error?: string; status?: number }> {
  const app = await repository.findByApplicationId(applicationId);
  if (!app) {
    return { success: false, error: 'Application not found', status: 404 };
  }

  if (app.state !== 'submitted') {
    return { success: false, error: `Application in state '${app.state}' cannot be verified`, status: 400 };
  }

  if (!app.academicPolicyRevisionId || !validateAcademicPolicy(app.academicPolicySnapshot)) {
    return {
      success: false,
      error: 'Application cannot be verified because its immutable academic policy revision is missing or invalid.',
      status: 409,
    };
  }

  const now = new Date().toISOString();
  const db = getSupabaseServer();
  const { data: updatedRows, error: updateErr } = await db
    .from('applications')
    .update({
      state: 'verified_upcoming',
      verified_upcoming_at: now,
      verified_upcoming_by: verifierData.name,
      verified_upcoming_by_id: verifierData.uid,
      updated_at: now,
      state_history: [
        ...(app.stateHistory || []),
        { state: 'verified_upcoming', timestamp: now, actor: verifierData.uid }
      ],
    })
    .eq('application_id', applicationId)
    .eq('state', 'submitted')
    .select('application_id');

  if (updateErr) {
    return { success: false, error: 'Failed to verify upcoming application', status: 500 };
  }
  if (!updatedRows || updatedRows.length === 0) {
    return { success: false, error: 'Application state changed concurrently and could not be verified', status: 409 };
  }

  void createAuditEvent({
    action: 'application_verified_upcoming',
    actor_id: verifierData.uid,
    actor_name: verifierData.name,
    actor_role: verifierData.role,
    target_id: applicationId,
    target_type: 'application',
    target_name: app.formData?.fullName || app.applicantEmail || '',
    category: 'applications',
    summary: `Verified upcoming session application for ${app.formData?.fullName || app.applicantEmail || ''}`,
    severity: 'medium',
    metadata: {
      applicationId,
      sessionStartYear: (app as any).sessionStartYear || app.targetSession?.startYear,
      notes,
    }
  });

  return { success: true };
}

/**
 * Approve an application. Orchestrates:
 * 1. Application RPC (validate + lock + return payload)
 * 2. Student activation (identity for fresh, update for renewal)
 * 3. Seat reclamation (renewal_after_soft_block only)
 * 4. Payment (idempotent)
 * 5. Audit (idempotent)
 * 6. Notification (idempotent)
 * 7. Finalize RPC (delete for fresh, preserve for renewal)
 */
export async function approve(
  applicationId: string,
  approverData: { uid: string; name: string; role: string },
  notes?: string,
  overrides?: { busId?: string; startYear?: number; endYear?: number; queueForSeat?: boolean }
): Promise<{ success: boolean; studentUid?: string; error?: string; status?: number; queuedForSeat?: boolean; needsCapacityReview?: boolean }> {
  const db = getSupabaseServer();

  // ── Step 1: Application RPC — validate + lock + return payload ────
  const { data: rpcResult, error: rpcError } = await db.rpc('approve_application', {
    p_application_id: applicationId,
    p_approver_uid: approverData.uid,
  });

  if (rpcError || !rpcResult?.success) {
    return {
      success: false,
      error: rpcResult?.error || rpcError?.message,
      status: rpcResult?.status || 500,
    };
  }

  const app = rpcResult.application;

  const appFormData = app.form_data && typeof app.form_data === 'object' ? app.form_data : {};
  const appPaymentInfo = appFormData.paymentInfo && typeof appFormData.paymentInfo === 'object' ? appFormData.paymentInfo : {};
  const appPaymentMode = String(app.payment_mode || appPaymentInfo.paymentMode || appFormData.paymentMode || 'offline').toLowerCase();
  const releaseApprovalLock = async () => {
    try {
      await db.rpc('release_application_lock', { p_application_id: applicationId });
    } catch {
      // The application lock also expires through the existing database lease.
    }
  };
  const deadlineConfig = app.academic_policy_snapshot;
  if (!app.academic_policy_revision_id || !validateAcademicPolicy(deadlineConfig)) {
    await releaseApprovalLock();
    return {
      success: false,
      error: 'Application approval is blocked because its immutable academic policy revision is missing or invalid.',
      status: 409,
    };
  }

  if (appPaymentMode === 'online') {
    const paymentId = String(app.payment_id || appFormData.paymentId || appPaymentInfo.razorpayPaymentId || '').trim();
    const orderId = String(appPaymentInfo.razorpayOrderId || appFormData.razorpayOrderId || '').trim();
    const startYear = Number(app.session_start_year || appFormData.sessionStartYear || 0);
    const endYear = Number(app.session_end_year || appFormData.sessionEndYear || 0);
    const durationYears = Number(appFormData.durationYears || (endYear > startYear ? endYear - startYear : 0));
    if (
      !Number.isInteger(startYear) || startYear < 2000 ||
      !Number.isInteger(durationYears) || durationYears < 1 || durationYears > 10 ||
      endYear !== startYear + durationYears
    ) {
      await releaseApprovalLock();
      return { success: false, error: 'Application approval requires a complete, consistent academic session.', status: 409 };
    }
    let confirmedPayment = null;
    try {
      const Payment = await import('@/domains/payment');
      confirmedPayment = await Payment.getVerifiedOnlinePayment({
        paymentId,
        orderId,
        studentUid: app.applicant_uid,
        sessionStartYear: startYear,
        sessionEndYear: endYear,
        durationYears,
      });
    } catch (error) {
      console.error('[application] Online payment verification lookup failed:', error);
    }
    if (!confirmedPayment) {
      await releaseApprovalLock();
      return { success: false, error: 'Application approval is blocked until a matching provider-confirmed payment is available.', status: 409 };
    }
  } else if (appPaymentMode === 'offline') {
    const feeSnapshot = readAuthoritativeFeeSnapshot(appPaymentInfo.feeSnapshot);
    const startYear = Number(app.session_start_year || appFormData.sessionStartYear || 0);
    const endYear = Number(app.session_end_year || appFormData.sessionEndYear || 0);
    const durationYears = Number(appFormData.durationYears || appFormData.sessionEndYear - appFormData.sessionStartYear);
    const submittedAmount = appPaymentInfo.amountPaid ?? appFormData.totalFee;
    if (
      !feeSnapshot || feeSnapshot.durationYears !== durationYears ||
      !Number.isInteger(startYear) || startYear < 2000 || endYear !== startYear + durationYears ||
      (submittedAmount !== undefined && rupeesToPaise(Number(submittedAmount)) !== feeSnapshot.totalAmountPaise)
    ) {
      await releaseApprovalLock();
      return { success: false, error: 'Application approval is blocked until the authoritative offline fee snapshot is present and consistent.', status: 409 };
    }
  } else {
    await releaseApprovalLock();
    return { success: false, error: 'Application payment method is invalid.', status: 409 };
  }

  // Intercept upcoming applications (respecting admin startYear/endYear overrides):
  // verifying an upcoming application MUST NOT create a student profile or consume
  // bus capacity. It transitions state to 'verified_upcoming' only.
  const originalDurationYears = Math.max(
    1,
    Number(
      appFormData.durationYears ||
      (Number(app.session_end_year || appFormData.sessionEndYear || 0) - Number(app.session_start_year || appFormData.sessionStartYear || 0)) ||
      1
    )
  );
  const effectiveOverrideStart = overrides?.startYear ? Number(overrides.startYear) : 0;
  const effectiveOverrideEnd = overrides?.endYear
    ? Number(overrides.endYear)
    : effectiveOverrideStart > 0
    ? effectiveOverrideStart + originalDurationYears
    : 0;
  const effectiveAppForEligibility = effectiveOverrideStart > 0
    ? {
        ...app,
        session_start_year: effectiveOverrideStart,
        session_end_year: effectiveOverrideEnd,
        sessionStartYear: effectiveOverrideStart,
        sessionEndYear: effectiveOverrideEnd,
        form_data: {
          ...appFormData,
          sessionStartYear: effectiveOverrideStart,
          sessionEndYear: effectiveOverrideEnd,
          sessionInfo: {
            ...(appFormData.sessionInfo || {}),
            sessionStartYear: effectiveOverrideStart,
            sessionEndYear: effectiveOverrideEnd,
          },
        },
        formData: {
          ...appFormData,
          sessionStartYear: effectiveOverrideStart,
          sessionEndYear: effectiveOverrideEnd,
          sessionInfo: {
            ...(appFormData.sessionInfo || {}),
            sessionStartYear: effectiveOverrideStart,
            sessionEndYear: effectiveOverrideEnd,
          },
        },
      }
    : app;

  if (isUpcomingApplication(effectiveAppForEligibility, new Date(), deadlineConfig) && app.state === 'submitted') {
    if (effectiveOverrideStart > 0) {
      await db
        .from('applications')
        .update({
          session_start_year: effectiveOverrideStart,
          session_end_year: effectiveOverrideEnd,
          form_data: effectiveAppForEligibility.form_data,
          updated_at: new Date().toISOString(),
        })
        .eq('application_id', applicationId);
    }
    try {
      await db.rpc('release_application_lock', { p_application_id: applicationId });
    } catch {}
    const verifyResult = await verifyUpcoming(applicationId, approverData, notes);
    if (!verifyResult.success) {
      return verifyResult;
    }
    return {
      success: true,
      studentUid: app.applicant_uid,
    };
  }

  // FIX 7: Support queueing for seat (waitlist) when bus is full or admin chooses to waitlist
  if (overrides?.queueForSeat === true) {
    try {
      await db.rpc('release_application_lock', { p_application_id: applicationId });
    } catch {}

    const nowIso = new Date().toISOString();
    const { error: queueErr } = await db
      .from('applications')
      .update({
        state: 'pending_seat_allocation',
        pending_seat_allocation_at: nowIso,
        updated_at: nowIso,
        processing_lock: null,
        processing_lease_expires_at: null,
      })
      .eq('application_id', applicationId);

    if (queueErr) {
      return { success: false, error: queueErr.message, status: 500 };
    }

    void createAuditEvent({
      action: 'application_pending_seat_allocation',
      actor_id: approverData.uid,
      actor_name: approverData.name,
      actor_role: approverData.role as any,
      target_id: applicationId,
      target_type: 'application',
      target_name: app.form_data?.fullName || app.applicant_email || '',
      category: 'applications',
      summary: `Application queued for seat allocation by ${approverData.name}`,
      severity: 'medium',
      metadata: {
        application_id: applicationId,
        applicant_uid: app.applicant_uid,
        bus_id: app.bus_id,
        shift: app.shift,
      },
    }).catch(e => console.error('Queue audit error:', e));

    void Notification.createNotification(
      { userId: approverData.uid, userName: approverData.name, userRole: (approverData.role as any) || 'admin' },
      { type: 'specific_users', specificUserIds: [app.applicant_uid] },
      'Your application has been verified. You have been placed on the transport seat waitlist. You will be assigned a seat once capacity becomes available.',
      'Application Verified — Queued for Seat Allocation',
      { applicationId, statusPage: '/student/application-status' }
    ).catch(e => console.error('Queue notification error:', e));

    return {
      success: true,
      studentUid: app.applicant_uid,
      queuedForSeat: true,
    };
  }

  // Prepare and validate offline payment prerequisites BEFORE touching bus capacity.
  // CRITICAL: Do NOT write an immutable `status = 'Completed'` payment row before capacity
  // and activation succeed — otherwise CAPACITY_FULL (409) / SHIFT_MISMATCH leaves an
  // orphaned immutable Completed receipt that lets rejected applicants download signed PDFs
  // and triggers payment-reconciliation cron auto-activation.
  let pendingOfflinePaymentPayload: Parameters<typeof import('@/domains/payment').createOfflinePaymentAtApproval>[0] | null = null;
  if (appPaymentMode === 'offline') {
    const feeSnapshot = readAuthoritativeFeeSnapshot(appPaymentInfo.feeSnapshot);
    const startYear = Number(app.session_start_year || appFormData.sessionStartYear || 0);
    const endYear = Number(app.session_end_year || appFormData.sessionEndYear || 0);
    const validDuration = Boolean(
      feeSnapshot && startYear >= 2000 && endYear === startYear + feeSnapshot.durationYears
    );
    if (!validDuration || !deadlineConfig) {
      await releaseApprovalLock();
      return {
        success: false,
        error: 'Offline payment approval is blocked because the saved fee, session, or academic validity configuration is unavailable.',
        status: 409,
      };
    }

    const validUntil = calculateValidUntilDate(startYear, feeSnapshot!.durationYears, deadlineConfig);
    const studentId = appFormData.enrollmentId || app.enrollment_id || app.enrollmentId;
    const studentName = appFormData.fullName || app.full_name || '';
    if (!studentId || !studentName) {
      await releaseApprovalLock();
      return { success: false, error: 'Offline payment approval requires the student identity and enrollment record.', status: 409 };
    }

    const candidateOfflineTxId = String(appPaymentInfo.paymentReference || appFormData.transactionId || '').trim();
    const expectedOfflinePaymentId = `offline_application_${applicationId}`;
    if (candidateOfflineTxId) {
      const { data: dupPay, error: dupPayErr } = await db
        .from('payments')
        .select('payment_id')
        .ilike('offline_transaction_id', candidateOfflineTxId)
        .neq('payment_id', expectedOfflinePaymentId)
        .in('status', ['Completed', 'Pending'])
        .limit(1);
      if (dupPayErr) {
        await releaseApprovalLock();
        return { success: false, error: 'Unable to verify offline transaction reference uniqueness before approval.', status: 503 };
      }
      if (dupPay && dupPay.length > 0) {
        await releaseApprovalLock();
        return { success: false, error: 'Duplicate offline transaction reference ID detected; cannot approve.', status: 409 };
      }
    }

    pendingOfflinePaymentPayload = {
      paymentId: expectedOfflinePaymentId,
      studentId,
      studentUid: app.applicant_uid,
      studentName,
      amount: feeSnapshot!.totalAmountPaise / 100,
      durationYears: feeSnapshot!.durationYears,
      sessionStartYear: startYear,
      sessionEndYear: endYear,
      validUntil: validUntil.toISOString(),
      transactionId: appPaymentInfo.paymentReference || appFormData.transactionId || '',
      paidAt: appPaymentInfo.paidAt || appFormData.paidAt
        ? new Date(appPaymentInfo.paidAt || appFormData.paidAt)
        : new Date(),
      receipt: appPaymentInfo.paymentEvidenceUrl || appFormData.receiptImageUrl || '',
      approverUserId: approverData.uid,
      approverName: approverData.name,
      approverEmpId: '',
      approverRole: approverData.role,
      purpose: app.application_type === 'renewal' || app.application_type === 'renewal_after_soft_block'
        ? 'renewal'
        : 'new_registration',
      metadata: {
        fee_snapshot: feeSnapshot,
        application_id: applicationId,
        entitlement_status: 'active',
      },
    };
  }

  const isRenewal = app.application_type === 'renewal' || app.application_type === 'renewal_after_soft_block';
  let seatCompensation: { busId: string; studentId: string; shift: string } | null = null;

  try {
    let studentData: Record<string, any> | null = null;
    let studentDataForRpc: Record<string, any> | null = null;
    let renewalAlreadyFinalized = false;

    if (isRenewal) {
      // ── RENEWAL PATH ──────────────────────────────────────────────
      // Use new atomic RPC: approve_renewal_with_seat handles capacity check +
      // seat increment + student update + application finalization in one TX.
      // Fixes race condition where concurrent renewals could over-allocate.
      const student = await Student.getByUid(app.applicant_uid);
      if (!student) throw new Error('Student not found for renewal');

      const fd = app.form_data || {};
      const durationYears = Number(fd.durationYears || fd.targetSession?.durationYears || 1);
      const now = new Date();
      // Compute renewal validity (max-of-old-and-new invariant)
      const existingValidUntil = (student as any).validUntil
        ? new Date((student as any).validUntil)
        : null;
      const baseYear = Number((student as any).sessionEndYear);
      if (!Number.isInteger(baseYear) || baseYear < 2000) {
        throw new Error('Student is missing the stored academic session required for renewal.');
      }
      const newValidUntil = calculateValidUntilDate(baseYear, durationYears, deadlineConfig);
      const finalValidUntil = (existingValidUntil && existingValidUntil > newValidUntil)
        ? existingValidUntil
        : newValidUntil;
      const newSessionEndYear = baseYear + durationYears;
const finalSessionEndYear = ((student as any).sessionEndYear && (student as any).sessionEndYear > newSessionEndYear)
        ? (student as any).sessionEndYear
        : newSessionEndYear;
      const originalStartYear = (student as any).sessionStartYear || baseYear;
      const totalDuration = Math.max(finalSessionEndYear - originalStartYear, (student as any).durationYears || 0);
      const blockDates: { softBlock: string; hardBlock: string } = computeBlockDatesFromValidUntil(finalValidUntil, deadlineConfig);

      const seatWasReleased = !!(student as any).seatReleasedAt;
      const renewalBusId = overrides?.busId || (student as any).busId || (student as any).currentBusId || null;
      const studentShift = normalizeShift((student as any).shift || app.shift);
      if (!studentShift) {
        throw new Error('Student record is missing a valid shift assignment.');
      }

      let studentDataForRenewalRpc: Record<string, any> | null = null;

      // FIX (APP-04): If student's seat was released during soft-block, ANY renewal
      // must atomically reclaim capacity on the bus and clear seat_released_at.
      if (isRenewal && seatWasReleased && renewalBusId) {
        // Atomic RPC: capacity check + increment + student update + app finalize
        const { data: rpcResult, error: rpcError } = await db.rpc('approve_renewal_with_seat', {
          p_application_id: applicationId,
          p_approver_uid: approverData.uid,
          p_approved_by: approverData.uid,
          p_student_uid: app.applicant_uid,
          p_bus_id: renewalBusId,
          p_shift: studentShift,
          p_valid_until: finalValidUntil.toISOString(),
          p_session_end_year: finalSessionEndYear,
          p_session_duration: String(totalDuration),
          p_soft_block: (typeof blockDates.softBlock === 'string' ? blockDates.softBlock : (blockDates.softBlock as Date)?.toISOString()) || null,
          p_hard_block: (typeof blockDates.hardBlock === 'string' ? blockDates.hardBlock : (blockDates.hardBlock as Date)?.toISOString()) || null,
        });

        if (rpcError || !rpcResult?.success) {
          const rawErr = rpcResult?.error || rpcError?.message || 'Renewal with seat assignment failed';
          const isCapacity = rawErr.includes('CAPACITY_FULL') || rpcResult?.error === 'CAPACITY_FULL';
          const isShiftMismatch = rawErr.includes('SHIFT_MISMATCH');
          const capacityErr: any = new Error(
            isCapacity
              ? 'CAPACITY_FULL: Assigned bus is at full capacity for this shift. Please select an alternative bus (overrideBusId) to approve this renewal.'
              : rawErr
          );
          if (isCapacity) {
            capacityErr.status = 409;
            capacityErr.needsCapacityReview = true;
          } else if (isShiftMismatch) {
            capacityErr.status = 409;
          }
          throw capacityErr;
        }
        // RPC succeeded — student updated, capacity incremented, application finalized
        // No need to call finalize_application_approval separately
        studentDataForRpc = null; // Mark as already finalized
        renewalAlreadyFinalized = true; // Track that finalize_application_approval should be skipped
      } else {
        // Standard renewal (no seat reclamation): just finalize application
        studentDataForRpc = {
          valid_until: finalValidUntil.toISOString(),
          status: 'active',
          session_end_year: finalSessionEndYear,
          session_duration: String(totalDuration),
          soft_block: (typeof blockDates.softBlock === 'string' ? blockDates.softBlock : (blockDates.softBlock as Date)?.toISOString()) || null,
          hard_block: (typeof blockDates.hardBlock === 'string' ? blockDates.hardBlock : (blockDates.hardBlock as Date)?.toISOString()) || null,
        };
      }

      studentData = {
        validUntil: finalValidUntil.toISOString(),
        sessionStartYear: (student as any).sessionStartYear || baseYear,
        sessionEndYear: finalSessionEndYear,
        durationYears: totalDuration,
      };
    } else {
      // ── FRESH APPLICATION PATH ────────────────────────────────────
      studentData = await buildStudentData(app, approverData, overrides);
      studentData.applicationId = applicationId;
      studentData.lastProcessedApplicationId = applicationId;

      const targetBusId = overrides?.busId || studentData.busId || app.bus_id;
      const studentShift = normalizeShift(studentData.shift || app.shift);
      if (!studentShift) {
        throw new Error('Application is missing a valid shift assignment.');
      }

      if (targetBusId) {
      // ── ATOMIC: capacity check + increment + identity activation in one DB transaction ──
      // Single-Transaction Atomic Fresh Application Approval (Fix Blind Spot 5)
      const { data: atomicResult, error: atomicError } = await db.rpc('identity_activate_student_with_capacity', {
        p_bus_id: targetBusId,
        p_shift: studentShift,
        p_uid: app.applicant_uid,
        p_email: app.email || app.applicant_email,
        p_full_name: app.form_data?.fullName || null,
        p_student_data: studentData,
        p_application_id: applicationId,
      });

      if (atomicError) {
        console.error('identity_activate_student_with_capacity RPC error:', atomicError);
        const errMsg = atomicError.message || atomicError.code || '';
        if (/full capacity|CAPACITY_FULL/i.test(errMsg)) {
          const err: any = new Error('CAPACITY_FULL: Assigned bus is at full capacity for this shift. Please select an alternative bus (overrideBusId) or move to waitlist.');
          err.status = 409;
          err.needsCapacityReview = true;
          throw err;
        }
        throw new Error(`Student activation with capacity failed: ${errMsg}`);
      }

      if (!atomicResult?.success) {
        console.error('identity_activate_student_with_capacity returned failure:', atomicResult?.error);
        const errMsg = atomicResult?.error || 'Student activation with capacity failed';
        if (/full capacity|CAPACITY_FULL/i.test(errMsg)) {
          const err: any = new Error('CAPACITY_FULL: Assigned bus is at full capacity for this shift. Please select an alternative bus (overrideBusId) or move to waitlist.');
          err.status = 409;
          err.needsCapacityReview = true;
          throw err;
        }
        if (/SHIFT_MISMATCH/i.test(errMsg)) {
          const err: any = new Error(errMsg);
          err.status = 409;
          throw err;
        }
        throw new Error(errMsg);
      }

      seatCompensation = { busId: targetBusId, studentId: app.applicant_uid, shift: studentShift };
    } else {
      // No bus assigned (e.g. walk-in or bus-less application) — activate identity only.
      const { data: identityResult, error: identityError } = await db.rpc('identity_activate_student', {
        p_uid: app.applicant_uid,
        p_email: app.email || app.applicant_email,
        p_full_name: app.form_data?.fullName || null,
        p_student_data: studentData,
      });

      if (identityError) {
        console.error('identity_activate_student RPC error:', identityError);
        throw new Error(`Identity activation failed: ${identityError.message || identityError.code}`);
      }

      if (!identityResult?.success) {
        throw new Error('Identity activation failed');
      }
    }

    // Identity now owns this user — the transient unauth_users row is
    // superseded. Best-effort delete (45-day TTL cron is the fallback).
    await deleteUnauthUser(app.applicant_uid).catch(() => {});
  }

  // ── Step 2: Finalize application — atomic commit ────────────────
  // C3: For renewals, student update + idempotency marker + application
  // finalization happen in a single RPC (single DB transaction).
  // For fresh: deletes application. Identity already activated above.
  // Skip if renewal was already finalized by approve_renewal_with_seat RPC
  if (!renewalAlreadyFinalized) {
    const { data: finalizeResult, error: finalizeError } = await db.rpc('finalize_application_approval', {
      p_application_id: applicationId,
      p_approver_uid: approverData.uid,
      ...(studentDataForRpc ? { p_student_data: studentDataForRpc } : {}),
    });

    if (finalizeError) {
      console.error('finalize_application_approval RPC error:', finalizeError);
      throw new Error(`Application finalization failed: ${finalizeError.message || finalizeError.code}`);
    }

    if (!finalizeResult?.success) {
      throw new Error('Application finalization failed');
    }
  }

  // Step 2 committed successfully; clear compensating rollback flag
  seatCompensation = null;

  // Commit immutable Completed offline payment ledger row ONLY AFTER capacity & activation succeeded
  if (pendingOfflinePaymentPayload) {
    try {
      const Payment = await import('@/domains/payment');
      await Payment.createOfflinePaymentAtApproval(pendingOfflinePaymentPayload);
    } catch (payErr: any) {
      console.error('[application] CRITICAL: Post-activation offline payment ledger write failed (requires reconciliation):', payErr);
      void createAuditEvent({
        action: 'offline_payment_ledger_sync_failed',
        category: 'payments',
        severity: 'critical',
        summary: `Offline payment ledger write failed after activation for application ${applicationId}`,
        actor_id: approverData.uid,
        actor_name: approverData.name,
        actor_role: approverData.role as any,
        target_type: 'application',
        target_id: applicationId,
        target_name: pendingOfflinePaymentPayload.studentName,
        metadata: {
          payment_id: pendingOfflinePaymentPayload.paymentId,
          student_uid: pendingOfflinePaymentPayload.studentUid,
          amount: pendingOfflinePaymentPayload.amount,
          error: payErr?.message || String(payErr),
        },
      }).catch(() => {});
    }
  }

  // ── Step 3: Side effects — AFTER finalize (non-critical) ───────
  // H4: Payment, audit, notification run last. Each is idempotent.
  if (studentData) {
    await postCommitApprovalSideEffects(app, studentData, approverData, isRenewal ? 'renewal' : 'new');
  }

  return { success: true, studentUid: app.applicant_uid };

  } catch (error: any) {
    // C4: Compensating rollback — release seat if it was assigned before the failure
    if (seatCompensation) {
      // FIX 2: Set seat_released_at = NOW() on student_profiles so subsequent retries
      // will not see an active student with seat_released_at IS NULL (which would skip incrementing bus load)
      try {
        await db.from('student_profiles')
          .update({ seat_released_at: new Date().toISOString() })
          .eq('uid', seatCompensation.studentId);
      } catch (markErr) {
        console.error('Failed to mark seat_released_at during compensation:', markErr);
      }

      await Seat.releaseSeat(seatCompensation.busId, seatCompensation.studentId, seatCompensation.shift)
        .catch(releaseErr => {
          console.error(`CRITICAL: Seat compensation failed for ${seatCompensation?.busId}/${seatCompensation?.studentId}:`, releaseErr);
        });
    }
    // Release lock — application still exists
    try {
      await db.rpc('release_application_lock', { p_application_id: applicationId });
    } catch {
      // Best-effort lock release
    }
    return {
      success: false,
      error: error.message,
      status: error.status || 500,
      ...(error.needsCapacityReview ? { needsCapacityReview: true } : {}),
    };
  }
}

/**
 * Approve an unauthenticated student's application.
 * Same orchestration as approve but with different data source.
 */
export async function approveUnauth(
  studentUid: string,
  moderatorData: { uid: string; name: string; role: string },
  overrides?: { busId?: string; startYear?: number; endYear?: number; queueForSeat?: boolean }
): Promise<{ success: boolean; studentUid?: string; error?: string; status?: number; queuedForSeat?: boolean; needsCapacityReview?: boolean }> {
  // Delegate to approve — the Application RPC handles the same validation
  return approve(studentUid, moderatorData, undefined, overrides);
}

/**
 * Reject an application. Orchestrates:
 * 1. Application RPC (validate + lock + return payload)
 * 2. Payment cleanup (idempotent)
 * 3. Audit (idempotent)
 * 4. Notification (idempotent)
 * 5. Finalize RPC (delete application)
 */
/**
 * Strip one-time/rejected payment proof fields while preserving all student,
 * academic, contact, medical, and route selections for easy re-application.
 */
function sanitizeFormDataForReapply(rawFormData: Record<string, any> | null | undefined): Record<string, any> | null {
  if (!rawFormData || typeof rawFormData !== 'object') return null;

  const cloned: Record<string, any> = { ...rawFormData };
  const pi = cloned.paymentInfo && typeof cloned.paymentInfo === 'object' ? cloned.paymentInfo : {};
  const rawMode = String(pi.paymentMode || cloned.paymentMode || '').toLowerCase();
  const razorpayPaymentId = String(pi.razorpayPaymentId || cloned.razorpayPaymentId || '').trim();
  const razorpayOrderId = String(pi.razorpayOrderId || cloned.razorpayOrderId || '').trim();
  const isOnlinePaid = rawMode === 'online' && Boolean(razorpayPaymentId);

  // Force a fresh profile photo upload on reapply (old asset is deleted from Cloudinary on rejection)
  delete cloned.profile_photo_url;
  delete cloned.receiptImageUrl;
  cloned.profilePhotoUrl = '';

  if (isOnlinePaid) {
    // Preserve verified online payment details so the student is not asked to pay again
    cloned.paymentInfo = {
      ...pi,
      paymentMode: 'online',
      razorpayPaymentId,
      razorpayOrderId: razorpayOrderId || pi.razorpayOrderId || '',
      paymentEvidenceProvided: true,
      paymentEvidenceUrl: '',
      paymentStatus: pi.paymentStatus || 'paid',
    };
  } else {
    // Offline payment: preserve UTR reference and payment date/time, but clear the deleted receipt image
    delete cloned.paymentId;
    delete cloned.razorpayOrderId;
    delete cloned.razorpayPaymentId;
    delete cloned.paymentDetails;

    const offlineReference = String(pi.paymentReference || cloned.transactionId || '').trim();
    const offlinePaidAt = pi.paidAt || cloned.paidAt || '';

    cloned.paymentInfo = {
      paymentMode: rawMode === 'offline' ? 'offline' : '',
      amountPaid: 0,
      paymentEvidenceProvided: false,
      paymentReference: offlineReference,
      paymentEvidenceUrl: '',
      ...(offlinePaidAt ? { paidAt: offlinePaidAt } : {}),
    };
  }

  cloned.declarationAccepted = false;
  return cloned;
}

/**
 * Best-effort deletion of rejected application assets (profile photo + offline receipt)
 * from Cloudinary. Only called AFTER the rejection is finalized in PostgreSQL.
 */
async function deleteRejectedApplicationAssets(app: Record<string, any>): Promise<void> {
  const fd = app?.form_data && typeof app.form_data === 'object' ? app.form_data : {};
  const paymentInfo = fd.paymentInfo && typeof fd.paymentInfo === 'object' ? fd.paymentInfo : {};

  const candidateUrls = Array.from(
    new Set(
      [
        fd.profilePhotoUrl,
        fd.profile_photo_url,
        app?.profile_photo_url,
        paymentInfo.paymentEvidenceUrl,
        fd.receiptImageUrl,
      ].filter((u): u is string => typeof u === 'string' && u.includes('cloudinary'))
    )
  );

  if (candidateUrls.length === 0) return;

  try {
    const { deleteAsset, extractPublicId, isUserOwnedPublicId } = await import('@/lib/cloudinary-server');
    const ownerUid = String(app?.applicant_uid || app?.applicantUid || '').trim();
    if (!ownerUid) return;
    await Promise.allSettled(
      candidateUrls.map(async (url) => {
        const publicId = extractPublicId(url);
        // Defense-in-depth (HIGH-2): only delete Cloudinary assets provably owned by the applicant UID
        if (!publicId || !isUserOwnedPublicId(publicId, ownerUid)) return;
        const ok = await deleteAsset(publicId, 'image');
        if (!ok) {
          console.warn('[application.reject] Cloudinary delete returned false for publicId:', publicId);
        }
      })
    );
  } catch (err) {
    console.error('[application.reject] Failed to delete Cloudinary assets:', err);
  }
}

export async function reject(
  applicationId: string,
  rejectorData: { uid: string; name: string; role: string },
  reason: string,
  options?: { appBaseUrl?: string }
): Promise<{ success: boolean; error?: string; status?: number }> {
  const db = getSupabaseServer();

  // Step 1: Validate + lock + return payload
  const { data: rpcResult, error: rpcError } = await db.rpc('reject_application', {
    p_application_id: applicationId,
    p_rejector_uid: rejectorData.uid,
  });

  if (rpcError) {
    console.error('reject_application RPC error:', rpcError);
    return { success: false, error: rpcError.message, status: 500 };
  }

  if (!rpcResult?.success) {
    return { success: false, error: rpcResult?.error || 'Failed to reject application', status: rpcResult?.status || 400 };
  }

  const app = rpcResult.application;

  try {
    // Step 2: Finalize (delete / commit rejection state) in DB FIRST before external side effects
    const { data: finalizeResult, error: finalizeError } = await db.rpc('finalize_application_rejection', {
      p_application_id: applicationId,
      p_rejector_uid: rejectorData.uid,
    });

    if (finalizeError) {
      console.error('finalize_application_rejection RPC error:', finalizeError);
      throw new Error(finalizeError.message || 'Database error during rejection finalization');
    }

    if (!finalizeResult?.success) {
      throw new Error(finalizeResult?.error || 'Failed to finalize application rejection');
    }

    // Step 3a: Payment cleanup (idempotent, only after DB finalization)
    // H2: Payment operations go through Payment domain public API.
    const paymentId = app.payment_id || 
      app.paymentId || 
      app.form_data?.paymentId || 
      app.form_data?.paymentInfo?.razorpayPaymentId || 
      (typeof app.application_id === 'string' && app.application_id.startsWith('online_') 
        ? app.application_id.replace(/^online_/, '') 
        : null);

    if (paymentId) {
      try {
        const { rejectApplicationPayment } = await import('@/domains/payment');
        await rejectApplicationPayment(
          paymentId,
          {
            userId: rejectorData.uid,
            name: rejectorData.name,
            empId: '',
            role: rejectorData.role,
          },
          reason,
          applicationId
        );
      } catch (paymentError) {
        console.error('Failed to reject/preserve application payment record:', paymentError);
      }
    }

    // Step 3a-ii: Delete rejected profile photo & offline receipt from Cloudinary (best-effort, after DB finalization)
    await deleteRejectedApplicationAssets(app);

    const reapplyFormData = sanitizeFormDataForReapply(app.form_data);

    // Step 3b: Audit (idempotent) — also stores sanitized form_data snapshot so
    // the student's re-application form can be pre-filled on any device.
    await createAuditEvent({
      category: 'applications',
      action: 'application_rejected',
      summary: `Application rejected: ${app.full_name || ''}`,
      severity: 'medium',
      actor_id: rejectorData.uid,
      actor_name: rejectorData.name,
      actor_role: rejectorData.role,
      target_type: 'application',
      target_id: app.applicant_uid,
      target_name: app.full_name || '',
      metadata: {
        reason,
        ...(reapplyFormData ? { formData: reapplyFormData } : {}),
      },
    });

    // Step 3c: Notification (dispatched ONLY after database finalization succeeds)
    if (app.email || app.applicant_email) {
      const { sendApplicationRejectedNotification } = await import('@/lib/services/admin-email.service');
      await sendApplicationRejectedNotification({
        studentName: app.full_name || 'Student',
        studentEmail: app.email || app.applicant_email,
        reason,
        rejectedBy: rejectorData.name,
        appBaseUrl: options?.appBaseUrl,
      }).catch(err => console.error('Rejection email failed:', err));
    }

    return { success: true };

  } catch (error: any) {
    await db.rpc('release_application_lock', { p_application_id: applicationId });
    return { success: false, error: error.message, status: 500 };
  }
}

/**
 * Reject an unauthenticated student's application.
 */
export async function rejectUnauth(
  studentUid: string,
  moderatorData: { uid: string; name: string; role: string },
  reason: string,
  options?: { appBaseUrl?: string }
): Promise<{ success: boolean; error?: string; status?: number }> {
  return reject(studentUid, moderatorData, reason, options);
}

/**
 * Check if a user has an active application.
 */
export async function checkApplication(uid: string): Promise<{
  hasApplication: boolean;
  applicationId?: string;
  state?: ApplicationState;
  applicationType?: ApplicationType;
  eligibleApproval?: string;
}> {
  const app = await repository.findByApplicantUid(uid);
  if (!app) {
    return { hasApplication: false };
  }
  return {
    hasApplication: true,
    applicationId: app.applicationId,
    state: app.state,
    applicationType: app.applicationType,
    eligibleApproval: app.eligibleApproval,
  };
}

/**
 * Get a student's own application.
 */
export async function getMyApplication(uid: string): Promise<Application | null> {
  return repository.findByApplicantUid(uid);
}

/**
 * Retrieve the most recent rejected application snapshot for a student from
 * immutable audit_events so their re-application form can be pre-filled across devices.
 */
export async function getLatestRejectedApplication(uid: string): Promise<{
  formData: Record<string, any>;
  reason: string;
  rejectedAt: string | null;
  rejectedBy: string | null;
} | null> {
  try {
    const db = getSupabaseServer();
    const { data, error } = await db
      .from('audit_events')
      .select('metadata, actor_name, created_at')
      .eq('category', 'applications')
      .eq('action', 'application_rejected')
      .eq('target_id', uid)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error || !data) return null;

    const metadata = (data.metadata || {}) as Record<string, any>;
    const sanitized = sanitizeFormDataForReapply(metadata.formData);
    if (!sanitized) return null;

    return {
      formData: sanitized,
      reason: typeof metadata.reason === 'string' ? metadata.reason : '',
      rejectedAt: typeof data.created_at === 'string' ? data.created_at : null,
      rejectedBy: typeof data.actor_name === 'string' ? data.actor_name : null,
    };
  } catch (err) {
    console.warn('Could not load latest rejected application snapshot:', err);
    return null;
  }
}

/**
 * Get a student's application status.
 */
export async function getMyStatus(uid: string): Promise<{
  status: string;
  message: string;
  applicationData?: Application;
}> {
  const { getStudentById } = await import('@/domains/identity');
  const [studentResult, appResult] = await Promise.allSettled([
    getStudentById(uid),
    repository.findByApplicantUid(uid),
  ]);

  const student = studentResult.status === 'fulfilled' ? studentResult.value : null;
  const app = appResult.status === 'fulfilled' ? appResult.value : null;

  if (student) {
    if (student.status === 'active') {
      return {
        status: 'approved',
        message: 'Your application has been approved!',
        applicationData: app || undefined,
      };
    }
    if (student.status === 'soft_blocked' || student.status === 'pending_deletion') {
      return {
        status: 'renewal_required',
        message: 'Your transport service has expired and requires renewal.',
        applicationData: app || undefined,
      };
    }
  }

  if (!app) {
    return { status: 'no_application', message: 'No application found' };
  }

  if (app.state === 'rejected') {
    return {
      status: 'rejected',
      message: 'Your application has been rejected',
      applicationData: app,
    };
  }

  if (app.state === 'approved') {
    return {
      status: 'approved',
      message: 'Your application has been approved!',
      applicationData: app,
    };
  }

  if (app.state === 'draft') {
    return {
      status: 'draft',
      message: 'Draft application saved',
      applicationData: app,
    };
  }

  if (app.state === 'cancelled') {
    return {
      status: 'cancelled',
      message: 'Your application was cancelled',
      applicationData: app,
    };
  }

  if (app.state === 'expired') {
    return {
      status: 'expired',
      message: 'Your application has expired',
      applicationData: app,
    };
  }

  return {
    status: 'pending',
    message: 'Form submitted and verified! Waiting for approval from the Managing Team',
    applicationData: app,
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function buildStudentData(
  app: any,
  approverData: { uid: string; name: string; role: string },
  overrides?: { busId?: string; startYear?: number; endYear?: number }
): Promise<Record<string, any>> {
  const fd = app.form_data || app.formData || {};
  const si = fd.sessionInfo || {};
  const startYear = Number(overrides?.startYear ?? app.session_start_year ?? si.sessionStartYear ?? fd.sessionStartYear);
  const endYear = Number(overrides?.endYear ?? app.session_end_year ?? si.sessionEndYear ?? fd.sessionEndYear);
  const durationYears = endYear - startYear;
  if (!Number.isInteger(startYear) || startYear < 2000 || !Number.isInteger(endYear) || endYear <= startYear ||
      !Number.isInteger(durationYears) || durationYears > 10) {
    throw new Error('Application is missing an authoritative academic session.');
  }
  const paidFeeSnapshot = readAuthoritativeFeeSnapshot(fd?.paymentInfo?.feeSnapshot || app?.payment_info?.feeSnapshot);
  if (paidFeeSnapshot && durationYears !== paidFeeSnapshot.durationYears) {
    throw new Error(
      `Session duration (${durationYears} yr) does not match paid fee snapshot (${paidFeeSnapshot.durationYears} yr).`
    );
  }

  const busId = overrides?.busId || app.bus_id || app.busId || fd.busId || fd.bus_id || fd.selectedBus;
  const routeId = app.route_id || app.routeId || fd.routeId || fd.route_id || fd.selectedRoute;
  const stop_name = app.stop_name || fd.stop_name || fd.selected_stop_name || fd.selectedStop;
  const rawShift = app.shift || fd.shift || fd.selectedShift;
  const shift = normalizeShift(rawShift);
  if (!shift) {
    throw new Error('Application is missing a valid shift assignment.');
  }

  const fullName = app.full_name || fd.fullName || app.name || '';
  const email = app.email || fd.email || '';
  const enrollmentId = app.enrollment_id || app.enrollmentId || fd.enrollmentId || '';

  const deadlineConfig = app.academic_policy_snapshot;
  if (!app.academic_policy_revision_id || !validateAcademicPolicy(deadlineConfig)) {
    throw new Error('Application has no valid immutable academic policy revision.');
  }
  const validUntilDate = calculateValidUntilDate(startYear, durationYears, deadlineConfig);
  const validUntilStr = validUntilDate.toISOString();
  const blockDates = computeBlockDatesFromValidUntil(validUntilDate, deadlineConfig);

  return {
    applicationId: app.application_id || app.applicationId || app.id || null,
    fullName,
    email,
    phone: fd.phoneNumber || fd.phone || app.phone || '',
    altPhone: fd.alternatePhone || fd.altPhone || null,
    parentName: fd.parentName || null,
    parentPhone: fd.parentPhone || null,
    faculty: app.faculty || fd.faculty || '',
    department: app.department || fd.department || '',
    gender: fd.gender || null,
    dob: fd.dob || null,
    enrollmentId,
    bloodGroup: fd.bloodGroup || null,
    address: fd.address || null,
    profilePhotoUrl: fd.profilePhotoUrl || null,
    busId,
    routeId,
    stop_name,
    shift,
    sessionStartYear: startYear,
    sessionEndYear: endYear,
    academicPolicyRevisionId: app.academic_policy_revision_id,
    academicPolicySnapshot: app.academic_policy_snapshot,
    academicPolicyBoundAt: app.academic_policy_bound_at,
    sessionDuration: String(durationYears),
    semester: app.semester || fd.semester || '',
    durationYears,
    validUntil: validUntilStr,
    softBlock: (typeof blockDates.softBlock === 'string' ? blockDates.softBlock : (blockDates.softBlock as any)?.toISOString()) || null,
    hardBlock: (typeof blockDates.hardBlock === 'string' ? blockDates.hardBlock : (blockDates.hardBlock as any)?.toISOString()) || null,
    approvedBy: approverData.name || approverData.uid,
  };
}

async function postCommitApprovalSideEffects(
  app: any,
  studentData: Record<string, any>,
  approverData: { uid: string; name: string; role: string },
  applicationType?: 'new' | 'renewal'
): Promise<void> {
  const tasks: Array<Promise<unknown>> = [];

  const paymentMode = String(
    app.payment_mode ||
    app.form_data?.paymentInfo?.paymentMode ||
    app.form_data?.paymentMode ||
    'offline'
  ).toLowerCase();

  if (paymentMode === 'online') {
    const resolvedPaymentId =
      app.payment_id ||
      app.form_data?.paymentId ||
      app.form_data?.paymentInfo?.razorpayPaymentId ||
      (typeof app.application_id === 'string' && app.application_id.startsWith('online_')
        ? app.application_id.replace(/^online_/, '')
        : null);

    tasks.push(
      (async () => {
        const Payment = await import('@/domains/payment');
        const payment = await Payment.getVerifiedOnlinePayment({
          paymentId: resolvedPaymentId || undefined,
          orderId: app.form_data?.paymentInfo?.razorpayOrderId || undefined,
          studentUid: app.applicant_uid,
          sessionStartYear: Number(app.session_start_year || app.form_data?.sessionStartYear),
          sessionEndYear: Number(app.session_end_year || app.form_data?.sessionEndYear),
          durationYears: Number(
            app.form_data?.durationYears ||
            (Number(app.session_end_year || app.form_data?.sessionEndYear) - Number(app.session_start_year || app.form_data?.sessionStartYear))
          ),
        });
        if (!payment) throw new Error('Provider-confirmed payment is no longer available for entitlement binding.');
        const activated = await Payment.markVerifiedOnlineEntitlementActive({
          paymentId: payment.payment_id,
          studentUid: app.applicant_uid,
          metadata: {
            approved_by: approverData.name || approverData.uid,
            application_id: app.application_id,
            approved_at: new Date().toISOString(),
            application_type: applicationType,
          },
        });
        if (!activated) throw new Error('Verified payment entitlement metadata could not be updated.');
      })().catch(err => { console.error('Verified online payment entitlement metadata update failed:', err); })
    );
  }

  // Cross-process entitlement & fleet capacity cache invalidation
  tasks.push(
    (async () => {
      const { invalidateStudentAssignmentCache } = await import('@/domains/student');
      const { invalidateBusCache } = await import('@/domains/fleet');
      const { invalidateCapacityCache } = await import('@/domains/fleet/services/capacity-cache');
      await invalidateStudentAssignmentCache(app.applicant_uid);
      invalidateBusCache();
      invalidateCapacityCache();
    })().catch(err => { console.error('Approval cache invalidation failed:', err); })
  );

  // Audit (idempotent)
  const approvedTargetName = app.full_name?.trim() || app.application_id;
  tasks.push(
    createAuditEvent({
      category: 'applications',
      action: 'application_approved',
      summary: `Application approved: ${approvedTargetName}`,
      severity: 'high',
      actor_id: approverData.uid,
      actor_name: approverData.name,
      actor_role: approverData.role,
      target_type: 'student',
      target_id: app.applicant_uid,
      target_name: approvedTargetName,
      metadata: { applicationId: app.application_id },
    })
  );

  // Persist minor parental consent self-declaration evidence in immutable audit_events
  // so it survives finalize_application_approval deleting fresh `applications` rows.
  const appFd = app.form_data || app.formData || {};
  if (
    applicationType === 'new' &&
    (appFd.authoritativeIsMinor === true || appFd.parentalConsentAccepted === true || appFd.minorConsentDeclaredAt)
  ) {
    const rawParentPhone = String(appFd.parentPhone || '').replace(/\D+/g, '');
    tasks.push(
      createAuditEvent({
        category: 'applications',
        action: 'minor_parental_consent_recorded',
        summary: `Under-18 parental consent self-declaration preserved on approval for ${approvedTargetName}`,
        severity: 'medium',
        actor_id: approverData.uid,
        actor_name: approverData.name,
        actor_role: approverData.role,
        target_type: 'student',
        target_id: app.applicant_uid,
        target_name: approvedTargetName,
        metadata: {
          application_id: app.application_id,
          self_declared_parental_consent: Boolean(appFd.parentalConsentAccepted),
          consent_method: appFd.minorConsentMethod || 'self_declaration_checkbox',
          consent_recorded_at: appFd.minorConsentDeclaredAt || app.submitted_at || app.created_at || new Date().toISOString(),
          parent_name: String(appFd.parentName || '').trim() || null,
          parent_phone_last4: rawParentPhone ? rawParentPhone.slice(-4) : null,
          verification_status: appFd.minorConsentVerificationStatus || 'pending_independent_verification',
        },
      })
    );
  }

  // Notification (idempotent)
  tasks.push(
    Notification.createNotification(
      { userId: 'system', userName: 'System', userRole: 'admin' },
      { type: 'specific_users', specificUserIds: [app.applicant_uid] },
      'Your bus service application has been approved.',
      'Application Approved',
      { applicationId: app.application_id }
    ).catch(err => { console.error('Notification failed:', err); })
  );

  await Promise.allSettled(tasks);
}

export type { Application };
