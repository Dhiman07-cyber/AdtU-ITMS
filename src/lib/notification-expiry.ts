/**
 * Notification Expiry Management
 * Automatically deletes expired notifications in bounded batches.
 */

import { pgBulkDeleteNotifications, pgFindExpiredNotifications } from '@/domains/notification/repositories/notification.repository.pg';

const BATCH_SIZE = 500;
const MAX_BATCHES_PER_RUN = 10;

export function calculateNotificationExpiry(startDate: Date, daysToLive: number = 0): string {
  const expiresAt = new Date(startDate);
  expiresAt.setDate(expiresAt.getDate() + daysToLive);
  expiresAt.setHours(23, 59, 59, 999);
  return expiresAt.toISOString();
}

/**
 * Delete expired notifications (where expires_at <= NOW()).
 * Loops in bounded batches so an expired backlog drains cleanly without OOM.
 */
export async function deleteExpiredNotifications(): Promise<{
  deletedNotifications: number;
  errors: string[];
  debug?: { method: string; scanned: number; batches: number };
}> {
  const result = {
    deletedNotifications: 0,
    errors: [] as string[],
    debug: { method: 'bounded-batch-delete', scanned: 0, batches: 0 },
  };

  try {
    console.log(`🧹 Starting notification expiry cleanup at ${new Date().toISOString()}`);

    for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
      const expired = await pgFindExpiredNotifications(BATCH_SIZE);
      result.debug.scanned += expired.length;

      if (expired.length === 0) break;

      const ids = expired.map((n) => n.id);
      const deleted = await pgBulkDeleteNotifications(ids);
      result.deletedNotifications += deleted || ids.length;
      result.debug.batches += 1;

      if (expired.length < BATCH_SIZE) break;
    }

    console.log(
      `   Scanned ${result.debug.scanned} expired notifications across ${result.debug.batches} batch(es). Deleted ${result.deletedNotifications}.`
    );
    return result;
  } catch (error: any) {
    console.error('❌ Notification expiry cleanup failed:', error);
    result.errors.push(`Notification cleanup exception: ${error?.message || String(error)}`);
    return result;
  }
}


