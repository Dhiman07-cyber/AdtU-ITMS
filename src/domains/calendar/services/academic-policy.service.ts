import { getSupabaseServer } from '@/lib/supabase-server';
import type { DeadlineConfig } from '@/lib/types/deadline-config';
import { invalidateActiveConfigCache } from '@/domains/calendar/repositories/calendar.repository';
import { pgInsertNotification } from '@/domains/notification/repositories/notification.repository.pg';
import { getAdminById } from '@/domains/identity';

export const MIN_POLICY_LEAD_TIME_MINUTES = 10;
export const MIN_POLICY_LEAD_TIME_MS = MIN_POLICY_LEAD_TIME_MINUTES * 60 * 1000;

export async function dispatchDueAcademicPolicyNotifications(cycleStartYear?: number): Promise<number> {
  try {
    const db = getSupabaseServer();
    if (cycleStartYear !== undefined) {
      await (db.rpc as any)('promote_and_prune_academic_policies', {
        p_cycle_start_year: cycleStartYear,
      });
    } else {
      const { data: cycles } = await db
        .from('academic_policy_revisions')
        .select('academic_cycle_start_year');
      const unique = new Set<number>((cycles || []).map((c: any) => Number(c.academic_cycle_start_year)));
      for (const year of unique) {
        await (db.rpc as any)('promote_and_prune_academic_policies', {
          p_cycle_start_year: year,
        });
      }
    }

    invalidateActiveConfigCache();

    const { data: claimed, error } = await (db.rpc as any)('claim_due_academic_policy_notifications');
    if (error || !Array.isArray(claimed) || claimed.length === 0) return 0;

    let sent = 0;
    const months = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];
    for (const row of claimed) {
      const admin = await getAdminById(row.created_by || 'system').catch(() => null);
      const start = row.policy?.academicSessionStart;
      const startLabel = start ? `${start.day} ${months[start.month] || ''}` : 'updated date';
      try {
        await pgInsertNotification({
          title: '📅 Academic Session Schedule Updated',
          content: `The academic session calendar for cycle ${row.academic_cycle_start_year} is now active. Session start is set to ${startLabel}. All renewal reminders and deadlines have been recalculated accordingly.`,
          type: 'announcement',
          sender: {
            userId: row.created_by || 'system',
            userName: admin?.name || admin?.fullName || 'Admin',
            userRole: 'admin',
          },
          target: { type: 'all_users' },
          recipientIds: [],
          readByUserIds: [],
          metadata: { idempotencyKey: `academic-policy:${row.id}` },
        });
        sent += 1;
      } catch (insertErr) {
        console.error('[dispatchDueAcademicPolicyNotifications] Insert failed — releasing claim for retry:', insertErr);
        await (db.rpc as any)('release_academic_policy_notification_claim', {
          p_revision_id: row.id,
        }).catch(() => undefined);
      }
    }
    return sent;
  } catch (err) {
    console.warn('[dispatchDueAcademicPolicyNotifications] Non-fatal dispatch error:', err);
    return 0;
  }
}

export async function publishAcademicPolicyImmediate(input: {
  cycleStartYear: number;
  expectedCurrentRevision: number;
  effectiveFrom: string;
  policy: DeadlineConfig;
  actor: string;
}) {
  if (
    !validateAcademicPolicy(input.policy) ||
    !Number.isInteger(input.cycleStartYear) ||
    input.cycleStartYear < 2000 ||
    input.cycleStartYear > 2200 ||
    !Number.isSafeInteger(input.expectedCurrentRevision) ||
    input.expectedCurrentRevision < 0 ||
    !Number.isFinite(Date.parse(input.effectiveFrom))
  ) {
    return { success: false, code: 'INVALID_ACADEMIC_POLICY' };
  }
  if (Date.parse(input.effectiveFrom) < Date.now() + MIN_POLICY_LEAD_TIME_MS) {
    return {
      success: false,
      code: 'MIN_LEAD_TIME_REQUIRED',
      minEffectiveFrom: new Date(Date.now() + MIN_POLICY_LEAD_TIME_MS).toISOString(),
    };
  }
  const db = getSupabaseServer();
  const { data, error } = await (db.rpc as any)('publish_academic_policy_immediate', {
    p_cycle_start_year: input.cycleStartYear,
    p_expected_current_revision: input.expectedCurrentRevision,
    p_effective_from: input.effectiveFrom,
    p_policy: input.policy,
    p_actor: input.actor,
  });
  if (error) throw new Error(`Academic policy schedule failed: ${error.message}`);
  invalidateActiveConfigCache();
  return data;
}

export async function cancelPendingAcademicPolicyRevision(input: {
  revisionId: string;
  cycleStartYear: number;
  actor: string;
}) {
  if (!input.revisionId || !Number.isInteger(input.cycleStartYear) || input.cycleStartYear < 2000 || input.cycleStartYear > 2200) {
    return { success: false, code: 'INVALID_ACADEMIC_POLICY' };
  }
  const db = getSupabaseServer();
  const { data, error } = await (db.rpc as any)('cancel_pending_academic_policy_revision', {
    p_revision_id: input.revisionId,
    p_cycle_start_year: input.cycleStartYear,
    p_actor: input.actor,
  });
  if (error) throw new Error(`Academic policy cancellation failed: ${error.message}`);
  invalidateActiveConfigCache();
  return data;
}

export interface AcademicPolicyRevision {
  id: string;
  academic_cycle_start_year: number;
  revision: number;
  status: 'draft' | 'published';
  effective_from: string;
  policy: DeadlineConfig;
  created_by: string;
  created_at: string;
  draft_version: number;
  updated_at: string;
  published_by: string | null;
  published_at: string | null;
}

export function validateAcademicPolicy(policy: unknown): policy is DeadlineConfig {
  if (!policy || typeof policy !== 'object') return false;
  const value = policy as Record<string, any>;
  const start = value.academicSessionStart;
  const anchor = value.academicYear;
  const fields = [value.renewalDeadline, value.softBlock, value.hardDelete];
  if (!start || !Number.isInteger(start.month) || start.month < 0 || start.month > 11 ||
      !Number.isInteger(start.day) || start.day < 1 || start.day > 31) return false;
  const validMonthDay = (month: number, day: number) => {
    const date = new Date(Date.UTC(2024, month, day));
    return date.getUTCMonth() === month && date.getUTCDate() === day;
  };
  if (!validMonthDay(start.month, start.day)) return false;
  if (!anchor || !Number.isInteger(anchor.anchorMonth) || anchor.anchorMonth < 0 || anchor.anchorMonth > 11 ||
      !Number.isInteger(anchor.anchorDay) || anchor.anchorDay < 1 || anchor.anchorDay > 31) return false;
  if (!validMonthDay(anchor.anchorMonth, anchor.anchorDay)) return false;
  if (fields.some((field) => !field || !Number.isInteger(field.month) || field.month < 0 || field.month > 11 ||
      !Number.isInteger(field.day) || field.day < 1 || field.day > 31)) return false;
  if (fields.some((field) => !validMonthDay(field.month, field.day))) return false;
  if (!value.urgentWarningThreshold || !Number.isInteger(value.urgentWarningThreshold.days) || value.urgentWarningThreshold.days < 0) return false;
  return true;
}

export async function resolveAcademicPolicyRevision(cycleStartYear: number, at?: string) {
  if (!Number.isInteger(cycleStartYear) || cycleStartYear < 2000 || cycleStartYear > 2200) return null;
  const db = getSupabaseServer();
  const { data, error } = await (db.rpc as any)('resolve_academic_policy_revision', {
    p_cycle_start_year: cycleStartYear,
    p_as_of: at || new Date().toISOString(),
  });
  if (error) throw new Error(`Academic policy lookup failed: ${error.message}`);
  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.id || !validateAcademicPolicy(row.policy)) return null;
  return row as {
    id: string;
    academic_cycle_start_year: number;
    revision: number;
    effective_from: string;
    effective_until: string | null;
    policy: DeadlineConfig;
  };
}

export async function getAcademicPolicyRevisionById(revisionId: string, cycleStartYear: number) {
  if (!revisionId || !Number.isInteger(cycleStartYear) || cycleStartYear < 2000 || cycleStartYear > 2200) return null;
  const db = getSupabaseServer();
  const { data, error } = await db.from('academic_policy_revisions')
    .select('id,academic_cycle_start_year,revision,effective_from,policy')
    .eq('id', revisionId)
    .eq('academic_cycle_start_year', cycleStartYear)
    .eq('status', 'published')
    .maybeSingle();
  if (error) throw new Error(`Academic policy revision lookup failed: ${error.message}`);
  if (!data?.id || !validateAcademicPolicy(data.policy)) return null;
  return {
    id: String(data.id),
    academic_cycle_start_year: Number(data.academic_cycle_start_year),
    revision: Number(data.revision),
    effective_from: String(data.effective_from),
    policy: data.policy,
  };
}

export async function resolveCurrentAcademicPolicyRevision(at = new Date()) {
  const db = getSupabaseServer();
  const atIso = at.toISOString();
  const { data, error } = await db.from('academic_policy_revisions')
    .select('id,academic_cycle_start_year,revision,effective_from,policy')
    .eq('status', 'published')
    .lte('effective_from', atIso)
    .order('effective_from', { ascending: false })
    .order('revision', { ascending: false });
  if (error) throw new Error(`Current academic policy lookup failed: ${error.message}`);

  const latestByCycle = new Map<number, any>();
  for (const row of data || []) {
    const cycle = Number(row.academic_cycle_start_year);
    if (!latestByCycle.has(cycle)) latestByCycle.set(cycle, row);
  }
  const matches: any[] = [];
  for (const [cycle, row] of latestByCycle) {
    if (!validateAcademicPolicy(row.policy)) continue;
    const start = new Date(Date.UTC(cycle, row.policy.academicSessionStart.month, row.policy.academicSessionStart.day));
    const nextStart = new Date(Date.UTC(cycle + 1, row.policy.academicSessionStart.month, row.policy.academicSessionStart.day));
    if (at.getTime() >= start.getTime() && at.getTime() < nextStart.getTime()) matches.push(row);
  }
  if (matches.length !== 1) return null;
  return {
    id: matches[0].id as string,
    academic_cycle_start_year: Number(matches[0].academic_cycle_start_year),
    revision: Number(matches[0].revision),
    effective_from: matches[0].effective_from as string,
    policy: matches[0].policy as DeadlineConfig,
  };
}

export async function listAvailableAcademicPolicyCycles(at = new Date()) {
  const db = getSupabaseServer();
  const { data, error } = await db.from('academic_policy_revisions')
    .select('id,academic_cycle_start_year,revision,effective_from,policy')
    .eq('status', 'published')
    .lte('effective_from', at.toISOString())
    .order('effective_from', { ascending: false })
    .order('revision', { ascending: false });
  if (error) throw new Error(`Academic policy cycle list failed: ${error.message}`);
  const latestByCycle = new Map<number, any>();
  for (const row of data || []) {
    const cycle = Number(row.academic_cycle_start_year);
    if (!latestByCycle.has(cycle)) latestByCycle.set(cycle, row);
  }
  return Array.from(latestByCycle.values())
    .filter((row) => validateAcademicPolicy(row.policy))
    .sort((a, b) => Number(a.academic_cycle_start_year) - Number(b.academic_cycle_start_year))
    .map((row) => ({
      cycleStartYear: Number(row.academic_cycle_start_year),
      revisionId: String(row.id),
      revision: Number(row.revision),
      effectiveFrom: String(row.effective_from),
      policy: row.policy as DeadlineConfig,
    }));
}

export async function createAcademicPolicyDraft(input: {
  cycleStartYear: number;
  effectiveFrom: string;
  policy: DeadlineConfig;
  actor: string;
}) {
  if (!validateAcademicPolicy(input.policy) || !Number.isInteger(input.cycleStartYear) ||
      input.cycleStartYear < 2000 || input.cycleStartYear > 2200 ||
      !Number.isFinite(Date.parse(input.effectiveFrom))) {
    return { success: false, code: 'INVALID_ACADEMIC_POLICY' };
  }
  const db = getSupabaseServer();
  const { data, error } = await (db.rpc as any)('create_academic_policy_draft', {
    p_cycle_start_year: input.cycleStartYear,
    p_effective_from: input.effectiveFrom,
    p_policy: input.policy,
    p_actor: input.actor,
  });
  if (error) throw new Error(`Academic policy draft failed: ${error.message}`);
  return data;
}

export async function publishAcademicPolicyRevision(input: {
  revisionId: string;
  expectedCurrentRevision: number;
  expectedDraftVersion: number;
  actor: string;
}) {
  if (!input.revisionId || !Number.isSafeInteger(input.expectedCurrentRevision) || input.expectedCurrentRevision < 0 ||
      !Number.isSafeInteger(input.expectedDraftVersion) || input.expectedDraftVersion < 1) {
    return { success: false, code: 'INVALID_ACADEMIC_POLICY' };
  }
  const db = getSupabaseServer();
  const { data, error } = await (db.rpc as any)('publish_academic_policy_revision', {
    p_revision_id: input.revisionId,
    p_expected_current_revision: input.expectedCurrentRevision,
    p_expected_draft_version: input.expectedDraftVersion,
    p_actor: input.actor,
  });
  if (error) throw new Error(`Academic policy publication failed: ${error.message}`);
  invalidateActiveConfigCache();
  return data;
}

export async function updateAcademicPolicyDraft(input: {
  revisionId: string;
  expectedDraftVersion: number;
  effectiveFrom: string;
  policy: DeadlineConfig;
}) {
  if (!input.revisionId || !Number.isSafeInteger(input.expectedDraftVersion) || input.expectedDraftVersion < 1 ||
      !Number.isFinite(Date.parse(input.effectiveFrom)) ||
      !validateAcademicPolicy(input.policy)) {
    return { success: false, code: 'INVALID_ACADEMIC_POLICY' };
  }
  const db = getSupabaseServer();
  const { data, error } = await (db.rpc as any)('update_academic_policy_draft', {
    p_revision_id: input.revisionId,
    p_expected_draft_version: input.expectedDraftVersion,
    p_effective_from: input.effectiveFrom,
    p_policy: input.policy,
  });
  if (error) throw new Error(`Academic policy draft update failed: ${error.message}`);
  return data;
}

export async function reconcileApplicationAcademicPolicy(input: {
  applicationId: string;
  revisionId: string;
  actor: string;
  reason: string;
}) {
  const reason = input.reason.trim();
  if (!input.applicationId || !input.revisionId || reason.length < 10) {
    return { success: false, code: 'RECONCILIATION_AUDIT_REQUIRED' };
  }
  const db = getSupabaseServer();
  const { data, error } = await (db.rpc as any)('reconcile_application_academic_policy', {
    p_application_id: input.applicationId,
    p_policy_revision_id: input.revisionId,
    p_actor: input.actor,
    p_reason: reason,
  });
  if (error) throw new Error(`Academic policy reconciliation failed: ${error.message}`);
  return data;
}
