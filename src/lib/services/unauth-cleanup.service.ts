import { deleteUnauthUser, getAllUnauthUsers, getUserById } from '@/domains/identity';
import { adminAuth } from '@/lib/firebase-admin';
import { getSupabaseServer } from '@/lib/supabase-server';

export interface UnauthCleanupSummary {
  totalProcessed: number;
  deleted: number;
  moved: number;
  kept: number;
  details: Array<{ userId: string; action: string; reason: string }>;
}

const DEFAULT_MAX_BATCH = 200;

/**
 * Shared, bounded cleanup of abandoned or rejected unauth_users records.
 *
 * SAFETY INVARIANTS:
 * 1. NEVER delete a Firebase Auth account if a provisioned record already exists in `public.users`
 *    (admins, moderators, drivers, or students created via /api/admin/create-user).
 * 2. Fail CLOSED if applications/payments lookup returns a DB error (skip user rather than delete).
 * 3. Delete the PostgreSQL `unauth_users` row BEFORE deleting Firebase Auth, and only increment
 *    `deleted` when PostgreSQL deletion succeeds.
 * 4. Cap per-run processing to `maxBatch` records to prevent serverless timeout/OOM.
 */
export async function runUnauthUsersCleanup(options?: { maxBatch?: number }): Promise<UnauthCleanupSummary> {
  const maxBatch = Math.max(1, Math.min(options?.maxBatch ?? DEFAULT_MAX_BATCH, 500));
  const now = new Date();
  const fortyFiveDaysAgo = new Date(now.getTime() - 45 * 24 * 60 * 60 * 1000);

  let deletedCount = 0;
  const movedCount = 0;
  let totalProcessed = 0;
  const cleanupResults: Array<{ userId: string; action: string; reason: string }> = [];

  const allUnauthUsers = await getAllUnauthUsers();
  const unauthUsers = allUnauthUsers.slice(0, maxBatch);
  const supabase = getSupabaseServer();

  for (const userData of unauthUsers) {
    const userId = userData.uid;
    const lastLoginAt = userData.lastLoginAt ? new Date(userData.lastLoginAt) : new Date(userData.createdAt);
    totalProcessed++;

    // Always check if user was already provisioned into `public.users` first!
    let existingProvisionedUser = null;
    try {
      existingProvisionedUser = await getUserById(userId);
    } catch (lookupErr: any) {
      // Fail closed: never touch an account if we cannot verify whether it is provisioned.
      console.error(`[unauth-cleanup] Failed to verify users table for ${userId}:`, lookupErr?.message);
      cleanupResults.push({ userId, action: 'skipped', reason: 'users_lookup_error' });
      continue;
    }

    if (existingProvisionedUser) {
      // User is already active in public.users — ONLY remove stale unauth_users row, NEVER touch Firebase Auth!
      try {
        await deleteUnauthUser(userId);
        deletedCount++;
        cleanupResults.push({ userId, action: 'deleted', reason: 'already_provisioned_in_users' });
      } catch (pgErr: any) {
        console.error(`[unauth-cleanup] Failed to remove stale unauth row for provisioned user ${userId}:`, pgErr?.message);
      }
      continue;
    }

    // Approved unauth user not yet in public.users — leave for session activation
    if (userData.status === 'approved') {
      cleanupResults.push({ userId, action: 'skipped', reason: 'awaiting_proper_session_activation' });
      continue;
    }

    const isInactive = lastLoginAt < fortyFiveDaysAgo;
    const isRejected = userData.status === 'rejected';
    if (!isInactive && !isRejected) {
      continue;
    }

    // Fail-closed check for active/pending applications and payments
    const [appsRes, paymentsRes] = await Promise.all([
      isInactive
        ? supabase
            .from('applications')
            .select('application_id')
            .eq('applicant_uid', userId)
            .in('state', ['submitted', 'verified', 'awaiting_verification', 'verified_upcoming', 'pending_seat_allocation', 'approved'])
            .limit(1)
        : Promise.resolve({ data: [], error: null }),
      supabase
        .from('payments')
        .select('payment_id')
        .eq('student_uid', userId)
        .in('status', ['Completed', 'Pending', 'Captured_Pending_Review', 'Duplicate_Pending_Refund'])
        .limit(1),
    ]);

    if (appsRes.error || paymentsRes.error) {
      console.error(`[unauth-cleanup] Protection lookup failed for ${userId}; failing closed.`);
      cleanupResults.push({ userId, action: 'skipped', reason: 'protection_lookup_error' });
      continue;
    }

    if ((appsRes.data && appsRes.data.length > 0) || (paymentsRes.data && paymentsRes.data.length > 0)) {
      cleanupResults.push({
        userId,
        action: 'skipped',
        reason: isRejected ? 'protected_active_or_unconsumed_payment' : 'protected_active_application_or_payment',
      });
      continue;
    }

    // Commit PostgreSQL unauth_users delete first
    try {
      await deleteUnauthUser(userId);
    } catch (pgErr: any) {
      console.error(`[unauth-cleanup] PG delete failed for ${userId}:`, pgErr?.message);
      cleanupResults.push({ userId, action: 'skipped', reason: 'pg_delete_failed' });
      continue;
    }

    // Best-effort Firebase Auth delete (strictly only reached when user is NOT in public.users)
    try {
      await adminAuth.deleteUser(userId);
    } catch (authError: any) {
      if (authError?.code !== 'auth/user-not-found') {
        console.error(`[unauth-cleanup] Firebase Auth delete failed for ${userId}:`, authError?.message);
      }
    }

    deletedCount++;
    cleanupResults.push({
      userId,
      action: 'deleted',
      reason: isRejected ? 'rejected application' : '45+ days inactive',
    });
  }

  return {
    totalProcessed,
    deleted: deletedCount,
    moved: movedCount,
    kept: totalProcessed - deletedCount - movedCount,
    details: cleanupResults,
  };
}
