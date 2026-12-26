import { getSupabaseServer } from '@/lib/supabase-server';
import { removeRedisActiveFlag } from './gps-redis-guard';
import { deletePickupPoint } from './pickup-runtime';

export async function reconcilePickupCleanupBatch() {
  const db = getSupabaseServer();
  const { data, error } = await db.rpc('claim_pickup_runtime_cleanup');
  if (error || !data) throw new Error('Pickup cleanup claim failed');
  const claimed: { flag_id: string; bus_id: string; lease: string }[] = data;

  let completed = 0;
  for (let offset = 0; offset < claimed.length; offset += 8) {
    const jobs = claimed.slice(offset, offset + 8);
    const outcomes = await Promise.allSettled(jobs.map(async job => {
      await Promise.all([
        deletePickupPoint(job.bus_id, job.flag_id),
        removeRedisActiveFlag(job.bus_id, job.flag_id, true),
      ]);
      const { data: confirmed, error: acknowledgementError } = await db.rpc('confirm_pickup_runtime_cleanup', {
        p_flag_id: job.flag_id, p_lease: job.lease,
      });
      if (acknowledgementError || confirmed !== true) throw new Error('Pickup cleanup acknowledgement failed');
    }));
    completed += outcomes.filter(outcome => outcome.status === 'fulfilled').length;
  }
  const { data: oldest, error: ageError } = await db.from('pickup_runtime_cleanup')
    .select('queued_at').order('queued_at').limit(1).maybeSingle();
  const oldestPendingSeconds = ageError ? null : oldest ? Math.max(0, (Date.now() - Date.parse(oldest.queued_at)) / 1000) : 0;
  return { selected: claimed.length, pending: claimed.length - completed, completed, oldestPendingSeconds };
}
