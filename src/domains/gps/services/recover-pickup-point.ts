import { emitEvent } from '@/domains/realtime/event-emitter';
import { invalidateBusTripSnapshot } from '@/lib/services/trip-snapshot-cache';
import type { getSupabaseServer } from '@/lib/supabase-server';
import { getPickupPoint } from './pickup-runtime';

interface OwnedPickup {
  id: string;
  student_uid: string;
  bus_id: string;
  trip_id: string;
}

export async function recoverPickupPoint(db: ReturnType<typeof getSupabaseServer>, flag: OwnedPickup) {
  const point = await getPickupPoint(flag.id);
  if (point?.studentUid === flag.student_uid && point.busId === flag.bus_id && point.tripId === flag.trip_id) {
    return point;
  }

  const { data, error } = await db.from('waiting_flags').update({ status: 'expired' })
    .eq('id', flag.id).eq('trip_id', flag.trip_id).eq('bus_id', flag.bus_id).eq('student_uid', flag.student_uid)
    .in('status', ['raised', 'waiting', 'acknowledged']).select('id').maybeSingle();
  if (error) throw new Error('Pickup recovery is temporarily unavailable');
  if (data) {
    invalidateBusTripSnapshot(flag.bus_id);
    const event = {
      flagId: flag.id, studentUid: flag.student_uid, busId: flag.bus_id, tripId: flag.trip_id, reason: 'expired',
    };
    await Promise.allSettled([
      emitEvent(`waiting_flags_${flag.bus_id}`, 'waiting_flag_removed', event),
      emitEvent(`student_${flag.student_uid}`, 'waiting_flag_removed', event),
    ]);
  }
  return null;
}
