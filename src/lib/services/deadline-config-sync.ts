import type { DeadlineConfig } from '@/lib/types/deadline-config';

/**
 * @deprecated Global academic settings cannot be recalculated over live
 * lifecycle records. A cycle-scoped, effective-dated policy revision must be
 * published before any such synchronization is allowed.
 */
export async function syncSystemConfigDates(_deadlineConfig: DeadlineConfig, _uid: string): Promise<never> {
  throw new Error('ACADEMIC_POLICY_REVISION_REQUIRED: retroactive lifecycle recalculation is disabled.');
}
