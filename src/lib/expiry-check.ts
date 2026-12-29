import { getUsersByRole } from '@/domains/identity';
import { validateAcademicPolicy } from '@/domains/calendar/services/academic-policy.service';
import { pgInsertNotification } from '@/domains/notification/repositories/notification.repository.pg';
import { getSupabaseServer } from '@/lib/supabase-server';
import { deriveAcademicLifecycle } from './utils/deadline-computation';

interface ExpiryCheckResult {
  totalChecked: number;
  remindersSent: number;
  errors: string[];
  skipped?: boolean;
  truncated?: boolean;
}

const PAGE_SIZE = 500;
const MAX_RUN_MS = 240_000;

export async function checkAndNotifyExpiringStudents(force: boolean = false): Promise<ExpiryCheckResult> {
  const result: ExpiryCheckResult = { totalChecked: 0, remindersSent: 0, errors: [] };
  const supabase = getSupabaseServer();
  const startedAt = Date.now();
  const now = new Date();
  let lastUid: string | undefined;

  try {
    while (true) {
      if (Date.now() - startedAt >= MAX_RUN_MS) {
        result.truncated = true;
        result.errors.push('Expiry reminder scan reached its time budget; remaining students were not scanned.');
        break;
      }

      let query = supabase
        .from('student_profiles')
        .select('uid, status, valid_until, session_start_year, session_end_year, expiry_reminder_count, academic_policy_snapshot')
        .eq('status', 'active')
        .not('session_end_year', 'is', null)
        .order('uid', { ascending: true })
        .limit(PAGE_SIZE);
      if (lastUid) query = query.gt('uid', lastUid);

      const { data: students, error } = await query;
      if (error) throw new Error(`Failed to query active students for expiry reminders: ${error.message}`);
      if (!students?.length) break;

      lastUid = String(students[students.length - 1].uid);
      result.totalChecked += students.length;

      for (const student of students) {
        const studentUid = String(student.uid);
        const sessionStartYear = Number(student.session_start_year);
        const sessionEndYear = Number(student.session_end_year);
        const policy = student.academic_policy_snapshot;
        if (!Number.isInteger(sessionStartYear) || !Number.isInteger(sessionEndYear) ||
            sessionEndYear <= sessionStartYear || !validateAcademicPolicy(policy)) {
          result.errors.push(`Skipped expiry reminder for ${studentUid}: missing valid session or pinned academic policy.`);
          continue;
        }

        const lifecycle = deriveAcademicLifecycle(
          policy.academicSessionStart.month,
          policy.academicSessionStart.day,
          sessionEndYear
        );
        const currentCount = Number(student.expiry_reminder_count || 0);
        if (!Number.isInteger(currentCount) || currentCount < 0 || currentCount >= 3) continue;

        if (!force) {
          if (now > lifecycle.expiry) continue;
          // Gate each reminder stage to its milestone date (still self-healing if cron misses a day)
          // so daily cron runs do NOT exhaust all 3 reminders on consecutive days in April.
          if (currentCount === 0 && now < lifecycle.reminder1) continue;
          if (currentCount === 1 && now < lifecycle.reminder2) continue;
          if (currentCount === 2 && now < lifecycle.finalReminder) continue;
        }

        const expiryDate = student.valid_until ? new Date(student.valid_until) : lifecycle.expiry;
        if (Number.isNaN(expiryDate.getTime())) {
          result.errors.push(`Skipped expiry reminder for ${studentUid}: invalid valid_until date.`);
          continue;
        }
        const formattedExpiry = expiryDate.toLocaleDateString('en-IN', {
          year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC'
        });

        const title = currentCount >= 2
          ? 'Final Reminder: Bus Service Expiring Soon'
          : 'Bus Service Renewal Reminder';
        const body = currentCount === 0
          ? `Your bus service (session ${sessionStartYear}-${sessionEndYear}) will expire on ${formattedExpiry}. Please renew to continue your service.`
          : currentCount === 1
            ? `This is your second reminder that your bus service (session ${sessionStartYear}-${sessionEndYear}) will expire on ${formattedExpiry}. Please apply online to renew.`
            : `This is your final reminder that your bus service (session ${sessionStartYear}-${sessionEndYear}) expires on ${formattedExpiry}. Renew now to avoid service interruption.`;

        try {
          // This RPC claims one reminder per student per UTC day, preventing duplicate
          // sends when scheduled and manual checks overlap.
          const { data: claimed, error: claimErr } = await supabase
            .rpc('increment_expiry_reminder_count', { p_uid: studentUid });
          if (claimErr) {
            result.errors.push(`Failed to claim reminder slot for ${studentUid}: ${claimErr.message}`);
            continue;
          }
          if (!claimed) continue;

          await pgInsertNotification({
            title,
            content: body,
            type: 'info',
            sender: { userId: 'system', userName: 'System', userRole: 'admin' },
            target: { type: 'specific_users', specificUserIds: [studentUid] },
            recipientIds: [studentUid],
            readByUserIds: [],
            metadata: {
              sessionStartYear,
              sessionEndYear,
              validUntil: student.valid_until,
              academicPolicySnapshot: policy,
              profile: '/student/profile',
              renewPage: '/apply'
            }
          });
          result.remindersSent++;
        } catch (error: any) {
          result.errors.push(`Failed to process student ${studentUid}: ${error?.message || 'unknown error'}`);
        }
      }
    }

    if (result.remindersSent > 0) await sendAdminSummary(result, 'Expiry Reminders Sent');
    if (result.totalChecked === 0 && !result.errors.length) result.skipped = true;
    return result;
  } catch (error: any) {
    console.error('❌ Fatal error in expiry check:', error);
    result.errors.push(`Fatal error: ${error?.message || 'unknown error'}`);
    return result;
  }
}

/** Kept for the existing scheduler contract; the per-student window selects due reminders. */
export async function sendMidJuneReminder(force: boolean = false): Promise<ExpiryCheckResult> {
  return checkAndNotifyExpiringStudents(force);
}

async function sendAdminSummary(result: ExpiryCheckResult, title: string) {
  const admins = await getUsersByRole('admin');
  const adminIds = admins.map((admin) => admin.uid).filter(Boolean);
  if (!adminIds.length) return;

  await pgInsertNotification({
    title,
    content: `${result.remindersSent} students were notified about their cycle-specific bus service expiry dates.`,
    type: 'info',
    sender: { userId: 'system', userName: 'System', userRole: 'admin' },
    target: { type: 'specific_users', specificUserIds: adminIds },
    recipientIds: adminIds,
    readByUserIds: [],
    metadata: {
      totalChecked: result.totalChecked,
      remindersSent: result.remindersSent,
      errors: result.errors.length,
      truncated: result.truncated || false
    }
  });
}

export async function manualExpiryCheck(_targetMonth?: number, _targetYear?: number): Promise<ExpiryCheckResult> {
  console.log('🔧 Manual expiry check triggered');
  return checkAndNotifyExpiringStudents(true);
}
