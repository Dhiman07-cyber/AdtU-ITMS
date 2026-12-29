/**
 * Bus Fee Management Service
 * Handles bus fee storage in Firestore settings/config collection
 */

import { getAdminById } from '@/domains/identity';
import { pgInsertNotification } from '@/domains/notification/repositories/notification.repository.pg';
import { getSupabaseServer } from '@/lib/supabase-server';
import { rupeesToPaise } from '@/lib/payment/fee-snapshot';

/**
 * Sends a system-wide announcement notification when bus fees change.
 */
export async function notifyBusFeeChange(
  adminUid: string,
  oldAmount: number,
  newAmount: number,
  cycleStartYear?: number,
  effectiveFrom?: string,
  revisionId?: string,
): Promise<boolean> {
  try {
    const adminData = await getAdminById(adminUid).catch(() => null);
    const adminName = adminData?.name || adminData?.fullName || 'Admin';

    const scope = cycleStartYear ? ` for academic cycle ${cycleStartYear}` : '';
    const effective = effectiveFrom && Number.isFinite(Date.parse(effectiveFrom))
      ? ` Effective ${new Date(effectiveFrom).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}.`
      : '';
    const notificationContent = `The bus fee${scope} has been revised from ₹${oldAmount.toLocaleString('en-IN')} to ₹${newAmount.toLocaleString('en-IN')}.${effective} ` +
      `Please update your payment plans accordingly. For any queries, contact the administration office.`;

    await pgInsertNotification({
      title: '💰 Bus Fee Update - Important Notice',
      content: notificationContent,
      type: 'announcement',
      sender: {
        userId: adminUid,
        userName: adminName,
        userRole: 'admin',
      },
      target: {
        type: 'all_users',
      },
      recipientIds: [],
      readByUserIds: [],
      ...(revisionId ? { metadata: { idempotencyKey: `bus-fee:${revisionId}` } } : {}),
    });
    return true;
  } catch (error) {
    console.error('[notifyBusFeeChange] Failed to send announcement notification:', error);
    return false;
  }
}

export interface BusFeeData {
  amount: number;
  updatedAt: string;
  updatedBy: string;
  version: number;
  id: string;
  cycleStartYear: number;
  purpose: 'all' | 'new_registration' | 'renewal';
}

export interface BusFeeHistory {
  amount: number;
  effectiveFrom: string;
  createdBy: string;
  version: number;
  purpose: 'all' | 'new_registration' | 'renewal';
}

/**
 * Get current bus fee from system config
 * NO FALLBACK - throws error if config unavailable
 */
export async function getCurrentBusFee(
  cycleStartYear: number,
  purpose: BusFeeData['purpose'] = 'all',
  at?: string,
): Promise<BusFeeData> {
  try {
    if (!Number.isInteger(cycleStartYear) || cycleStartYear < 2000 || cycleStartYear > 2200) {
      throw new Error('An explicit academic cycle is required to resolve the bus fee.');
    }
    const db = getSupabaseServer();
    const { data, error } = await (db.rpc as any)('resolve_bus_fee_revision', {
      p_cycle_start_year: cycleStartYear,
      p_purpose: purpose,
      p_as_of: at || new Date().toISOString(),
    });
    if (error) throw new Error(`Fee revision lookup failed: ${error.message}`);
    const revision = Array.isArray(data) ? data[0] : data;
    if (!revision || !Number.isFinite(Number(revision.amount)) || Number(revision.amount) <= 0 ||
        revision.currency !== 'INR' || !Number.isSafeInteger(Number(revision.revision)) ||
        Number(revision.revision) < 1 || !Number.isFinite(Date.parse(revision.effective_from))) {
      throw new Error(`No valid published bus-fee revision exists for academic cycle ${cycleStartYear}.`);
    }
    return {
      amount: Number(revision.amount),
      updatedAt: revision.effective_from,
      updatedBy: revision.created_by || 'system',
      version: Number(revision.revision),
      id: revision.id,
      cycleStartYear: Number(revision.academic_cycle_start_year),
      purpose: revision.purpose,
    };
  } catch (error: any) {
    console.error('Error getting current bus fee:', error);
    throw new Error(error.message || 'Unstable network detected, please try again later');
  }
}

export const MIN_CONFIG_LEAD_TIME_MINUTES = 10;
export const MIN_CONFIG_LEAD_TIME_MS = MIN_CONFIG_LEAD_TIME_MINUTES * 60 * 1000;

export interface BusFeeRevisionSummary {
  id: string;
  amount: number;
  effectiveFrom: string;
  createdBy: string;
  version: number;
  purpose: 'all' | 'new_registration' | 'renewal';
  previousAmount?: number | null;
  notifiedAt?: string | null;
}

export interface BusFeeState {
  active: BusFeeData | null;
  pending: BusFeeRevisionSummary | null;
  backups: BusFeeRevisionSummary[];
  currentRevision: number;
  minLeadTimeMinutes: number;
}

/**
 * Promote matured revisions (prune excess backups beyond Active + 2 Backups)
 * and dispatch one-time announcement notifications for any newly active fee.
 */
export async function dispatchDueBusFeeNotifications(
  cycleStartYear?: number,
  purpose?: BusFeeData['purpose'],
): Promise<number> {
  try {
    const db = getSupabaseServer();
    if (cycleStartYear !== undefined && purpose) {
      await (db.rpc as any)('promote_and_prune_bus_fee_revisions', {
        p_cycle_start_year: cycleStartYear,
        p_purpose: purpose,
      });
    } else {
      const { data: scopes } = await db
        .from('bus_fee_revisions')
        .select('academic_cycle_start_year,purpose');
      const seen = new Set<string>();
      for (const s of scopes || []) {
        const key = `${s.academic_cycle_start_year}:${s.purpose}`;
        if (seen.has(key)) continue;
        seen.add(key);
        await (db.rpc as any)('promote_and_prune_bus_fee_revisions', {
          p_cycle_start_year: Number(s.academic_cycle_start_year),
          p_purpose: s.purpose,
        });
      }
    }

    const { data: claimed, error } = await (db.rpc as any)('claim_due_bus_fee_notifications', {
      p_cycle_start_year: cycleStartYear ?? null,
      p_purpose: purpose ?? null,
    });
    if (error || !Array.isArray(claimed) || claimed.length === 0) return 0;

    let sent = 0;
    for (const row of claimed) {
      if (row.previous_amount === null || row.previous_amount === undefined) continue;
      const ok = await notifyBusFeeChange(
        row.created_by || 'system',
        Number(row.previous_amount),
        Number(row.amount),
        Number(row.academic_cycle_start_year),
        row.effective_from,
        row.id,
      );
      if (ok) {
        sent += 1;
      } else {
        console.error('[dispatchDueBusFeeNotifications] Insert failed — releasing claim for retry:', row.id);
        await (db.rpc as any)('release_bus_fee_notification_claim', {
          p_revision_id: row.id,
        }).catch(() => undefined);
      }
    }
    return sent;
  } catch (err) {
    console.warn('[dispatchDueBusFeeNotifications] Non-fatal dispatch error:', err);
    return 0;
  }
}

/**
 * Returns full Active + Pending + Backups (max 2) state for a (cycle, purpose).
 */
export async function getBusFeeState(
  cycleStartYear: number,
  purpose: BusFeeData['purpose'] = 'all',
): Promise<BusFeeState> {
  const db = getSupabaseServer();
  // Ensure any matured revision is promoted, excess backups pruned, and due notifications sent.
  await dispatchDueBusFeeNotifications(cycleStartYear, purpose);

  const nowMs = Date.now();
  const { data: revisions, error } = await db
    .from('bus_fee_revisions')
    .select('id,amount,effective_from,created_by,revision,purpose,previous_amount,notified_at')
    .eq('academic_cycle_start_year', cycleStartYear)
    .eq('purpose', purpose)
    .order('effective_from', { ascending: false })
    .order('revision', { ascending: false });

  if (error) throw error;

  const rows: BusFeeRevisionSummary[] = (revisions || []).map((r: any) => ({
    id: String(r.id),
    amount: Number(r.amount),
    effectiveFrom: String(r.effective_from),
    createdBy: String(r.created_by || 'system'),
    version: Number(r.revision),
    purpose: r.purpose,
    previousAmount: r.previous_amount !== null && r.previous_amount !== undefined ? Number(r.previous_amount) : null,
    notifiedAt: r.notified_at || null,
  }));

  const currentRevision = rows.reduce((max, r) => Math.max(max, r.version), 0);
  const pending = rows.find((r) => Date.parse(r.effectiveFrom) > nowMs) || null;
  const effectiveRows = rows.filter((r) => Date.parse(r.effectiveFrom) <= nowMs);
  const activeRow = effectiveRows[0] || null;
  // Keep up to 2 distinct prior fee amounts (so reverting 30k -> 20k places 30k first and keeps 10k second).
  const seenAmounts = new Set<number>(activeRow ? [activeRow.amount] : []);
  const backups: BusFeeRevisionSummary[] = [];
  for (const row of effectiveRows.slice(1)) {
    if (seenAmounts.has(row.amount)) continue;
    seenAmounts.add(row.amount);
    backups.push(row);
    if (backups.length >= 2) break;
  }

  const active: BusFeeData | null = activeRow
    ? {
        id: activeRow.id,
        amount: activeRow.amount,
        updatedAt: activeRow.effectiveFrom,
        updatedBy: activeRow.createdBy,
        version: activeRow.version,
        cycleStartYear,
        purpose: activeRow.purpose,
      }
    : null;

  return {
    active,
    pending,
    backups,
    currentRevision,
    minLeadTimeMinutes: MIN_CONFIG_LEAD_TIME_MINUTES,
  };
}

/**
 * Schedule a bus fee revision (requires >= 10 min lead time, no existing pending revision).
 * Notifications are NOT sent here — they fire only once effective_from arrives.
 */
export async function updateBusFee(
  adminUid: string,
  newAmount: number,
  cycleStartYear: number,
  expectedVersion: number,
  effectiveFrom: string,
  purpose: BusFeeData['purpose'] = 'all',
): Promise<{
  success: boolean;
  error?: string;
  code?: string;
  previousAmount?: number;
  revision?: number;
  id?: string;
  pendingRevision?: BusFeeRevisionSummary;
  minEffectiveFrom?: string;
}> {
  try {
    if (rupeesToPaise(newAmount) === null) {
      return { success: false, error: 'Bus fee must be a positive INR amount with at most two decimal places.', code: 'INVALID_FEE_REVISION' };
    }
    if (!Number.isInteger(cycleStartYear) || cycleStartYear < 2000 || cycleStartYear > 2200 ||
        !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
        !Number.isFinite(Date.parse(effectiveFrom))) {
      return { success: false, error: 'Please provide a valid academic cycle, revision, and Effective From date.', code: 'INVALID_FEE_REVISION' };
    }
    if (Date.parse(effectiveFrom) < Date.now() + MIN_CONFIG_LEAD_TIME_MS) {
      return {
        success: false,
        error: `Effective From must be at least ${MIN_CONFIG_LEAD_TIME_MINUTES} minutes in the future so you have time to cancel if needed.`,
        code: 'MIN_LEAD_TIME_REQUIRED',
        minEffectiveFrom: new Date(Date.now() + MIN_CONFIG_LEAD_TIME_MS).toISOString(),
      };
    }

    const db = getSupabaseServer();
    const { data, error } = await (db.rpc as any)('publish_bus_fee_revision', {
      p_cycle_start_year: cycleStartYear,
      p_purpose: purpose,
      p_expected_revision: expectedVersion,
      p_amount: newAmount,
      p_effective_from: effectiveFrom,
      p_actor: adminUid,
    });
    if (error) throw new Error(`Fee revision scheduling failed: ${error.message}`);
    if (!data?.success) {
      return {
        success: false,
        error: data?.code || 'Fee revision was not scheduled.',
        code: data?.code,
        pendingRevision: data?.pendingRevision,
        minEffectiveFrom: data?.minEffectiveFrom,
      };
    }
    return {
      success: true,
      id: data.id,
      previousAmount: data.previousAmount !== undefined && data.previousAmount !== null ? Number(data.previousAmount) : undefined,
      revision: Number(data.revision),
    };
  } catch (error: any) {
    console.error('Error updating bus fee:', error);
    return {
      success: false,
      error: error.message || 'Unstable network detected, please try again later',
    };
  }
}

/**
 * Cancel / roll back a pending future bus fee revision before its effective_from time.
 * Does NOT touch Active or Backup revisions. Zero notifications are sent.
 */
export async function cancelPendingBusFeeRevision(
  adminUid: string,
  revisionId: string,
  cycleStartYear: number,
  purpose: BusFeeData['purpose'] = 'all',
): Promise<{ success: boolean; code?: string; error?: string; cancelledAmount?: number }> {
  try {
    const db = getSupabaseServer();
    const { data, error } = await (db.rpc as any)('cancel_pending_bus_fee_revision', {
      p_revision_id: revisionId,
      p_cycle_start_year: cycleStartYear,
      p_purpose: purpose,
      p_actor: adminUid,
    });
    if (error) throw new Error(`Cancel failed: ${error.message}`);
    if (!data?.success) {
      return {
        success: false,
        code: data?.code,
        error:
          data?.code === 'FEE_REVISION_ALREADY_ACTIVE'
            ? 'This fee update is already active and can no longer be cancelled. You can schedule a revert to a previous backup amount instead.'
            : data?.code === 'FEE_REVISION_NOT_FOUND'
            ? 'No matching pending fee update was found. It may have already been cancelled or activated.'
            : 'Could not cancel the scheduled fee update.',
      };
    }
    return {
      success: true,
      cancelledAmount: data.cancelledAmount !== undefined ? Number(data.cancelledAmount) : undefined,
    };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || 'Could not cancel the scheduled fee update.',
    };
  }
}

/**
 * Get bus fee update history
 */
export async function getBusFeeHistory(cycleStartYear: number, purpose: BusFeeData['purpose'] = 'all'): Promise<BusFeeHistory[]> {
  try {
    const db = getSupabaseServer();
    const { data, error } = await db.from('bus_fee_revisions')
      .select('amount,effective_from,created_by,revision,purpose')
      .eq('academic_cycle_start_year', cycleStartYear)
      .eq('purpose', purpose)
      .order('revision', { ascending: false });
    if (error) throw error;
    return (data || []).map((row: any) => ({
      amount: Number(row.amount),
      effectiveFrom: row.effective_from,
      createdBy: row.created_by,
      version: Number(row.revision),
      purpose: row.purpose,
    }));
  } catch (error) {
    console.error('Error getting bus fee history:', error);
    throw new Error('Unstable network detected, please try again later');
  }
}

/**
 * Initialize bus fee config if not exists
 * (This is now largely handled by getSystemConfig fallback, but kept for compatibility)
 */
export async function initializeBusFee(defaultAmount: number = 0): Promise<void> {
  void defaultAmount;
  throw new Error('Bus fee initialization requires an administrator to publish an explicit cycle-scoped revision.');
}
