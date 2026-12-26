/**
 * Typed reader/normalizer for Razorpay order notes.
 *
 * Canonical `create-order` writes snake_case keys (`user_id`, `order_type`,
 * `duration_years`, `session_start_year`, `session_end_year`,
 * `fee_revision_id`, `academic_policy_revision_id`). Historical and in-flight
 * orders may carry legacy camelCase keys (`userId`, `type`/`purpose`,
 * `durationYears`, `sessionStartYear`, `sessionEndYear`,
 * `academicPolicyRevisionId`, `enrollmentId`/`studentId`, `studentName`/`userName`).
 *
 * Never invents missing amounts, dates, currencies, durations, session years,
 * purposes, or user IDs.
 */

export type RazorpayRawNotes = Record<string, string | number | boolean | null | undefined>;

export interface NormalizedRazorpayOrderNotes {
  userId: string;
  orderType: 'new_registration' | 'renewal' | '';
  rawPurpose: string;
  durationYears?: number;
  sessionStartYear?: number;
  sessionEndYear?: number;
  feeRevisionId: string;
  academicPolicyRevisionId: string;
  enrollmentId: string;
  studentName: string;
  applicationId: string;
  timestamp: string;
}

function readStr(notes: RazorpayRawNotes, ...keys: string[]): string {
  for (const key of keys) {
    const val = notes[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0) return trimmed;
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val);
    }
  }
  return '';
}

function readInt(notes: RazorpayRawNotes, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const val = notes[key];
    if (val === null || val === undefined || val === '') continue;
    const parsed = typeof val === 'number' ? val : Number(String(val).trim());
    if (Number.isInteger(parsed)) return parsed;
  }
  return undefined;
}

export function normalizeRazorpayOrderNotes(
  input?: RazorpayRawNotes | null
): NormalizedRazorpayOrderNotes {
  const notes: RazorpayRawNotes = input && typeof input === 'object' ? input : {};
  const rawPurpose = readStr(notes, 'order_type', 'type', 'purpose');
  const lower = rawPurpose.toLowerCase();
  let orderType: 'new_registration' | 'renewal' | '' = '';
  if (lower) {
    orderType = lower.includes('registration') || lower === 'new_registration'
      ? 'new_registration'
      : 'renewal';
  }

  return {
    userId: readStr(notes, 'user_id', 'userId'),
    orderType,
    rawPurpose,
    durationYears: readInt(notes, 'duration_years', 'durationYears'),
    sessionStartYear: readInt(notes, 'session_start_year', 'sessionStartYear'),
    sessionEndYear: readInt(notes, 'session_end_year', 'sessionEndYear'),
    feeRevisionId: readStr(notes, 'fee_revision_id', 'feeRevisionId'),
    academicPolicyRevisionId: readStr(notes, 'academic_policy_revision_id', 'academicPolicyRevisionId'),
    enrollmentId: readStr(notes, 'enrollment_id', 'enrollmentId', 'student_id', 'studentId'),
    studentName: readStr(notes, 'student_name', 'studentName', 'user_name', 'userName'),
    applicationId: readStr(notes, 'application_id', 'applicationId'),
    timestamp: readStr(notes, 'timestamp'),
  };
}

/**
 * Returns a shallow copy of raw notes augmented with normalized camelCase keys
 * (only when present in raw notes; never fabricates missing fields) so legacy
 * code inside `payment.service.ts` seamlessly handles both canonical snake_case
 * and historical camelCase orders.
 */
export function expandRazorpayOrderNotes(input?: RazorpayRawNotes | null): Record<string, any> {
  const raw: Record<string, any> = input && typeof input === 'object' ? { ...input } : {};
  const norm = normalizeRazorpayOrderNotes(raw);

  if (norm.userId && !raw.userId) raw.userId = norm.userId;
  if (norm.rawPurpose && !raw.type) raw.type = norm.rawPurpose;
  if (norm.rawPurpose && !raw.purpose) raw.purpose = norm.rawPurpose;
  if (norm.durationYears !== undefined && raw.durationYears === undefined) raw.durationYears = norm.durationYears;
  if (norm.sessionStartYear !== undefined && raw.sessionStartYear === undefined) raw.sessionStartYear = norm.sessionStartYear;
  if (norm.sessionEndYear !== undefined && raw.sessionEndYear === undefined) raw.sessionEndYear = norm.sessionEndYear;
  if (norm.feeRevisionId && !raw.feeRevisionId) raw.feeRevisionId = norm.feeRevisionId;
  if (norm.academicPolicyRevisionId && !raw.academicPolicyRevisionId) raw.academicPolicyRevisionId = norm.academicPolicyRevisionId;
  if (norm.enrollmentId && !raw.enrollmentId) raw.enrollmentId = norm.enrollmentId;
  if (norm.studentName && !raw.studentName) raw.studentName = norm.studentName;
  if (norm.applicationId && !raw.applicationId) raw.applicationId = norm.applicationId;
  return raw;
}
