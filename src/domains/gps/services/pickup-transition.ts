import { emitEvent } from '@/domains/realtime/event-emitter';
import { getSupabaseServer } from '@/lib/supabase-server';
import { invalidateBusTripSnapshot } from '@/lib/services/trip-snapshot-cache';
import { removeRedisActiveFlag, updateRedisActiveFlag } from './gps-redis-guard';
import { deletePickupPoint } from './pickup-runtime';

type DriverAction = 'acknowledge' | 'board' | 'dismiss';
type PickupAction = DriverAction | 'auto_acknowledge' | 'pass_by' | 'approve_review' | 'dismiss_review';

interface CommittedPickup {
  id: string;
  student_uid: string;
  student_name: string;
  bus_id: string;
  trip_id: string;
  route_id: string;
  status: string;
  expires_at: string;
  created_at: string;
  dispatch_review: boolean;
}

export interface PickupFixAuthority {
  tripId: string;
  ownershipGeneration: number;
  deviceId: string;
  timestamp: string;
}

export async function transitionPickup(
  flagId: string, actorUid: string, action: PickupAction,
  options?: { reason?: string; distanceMeters?: number; fix?: PickupFixAuthority },
): Promise<{ flag: CommittedPickup; changed: boolean } | { error: string; status: number }> {
  const args = { p_flag_id: flagId, p_actor: actorUid, p_action: action };
  const dispatch = action === 'approve_review' || action === 'dismiss_review';
  const fix = options?.fix;
  const db = getSupabaseServer();
  const { data, error } = fix
    ? await db.rpc('transition_pickup_from_fix', {
      ...args, p_trip_id: fix.tripId, p_ownership_generation: fix.ownershipGeneration,
      p_device_id: fix.deviceId, p_fix_time: fix.timestamp,
    })
    : await db.rpc('transition_pickup', dispatch ? { ...args, p_reason: options?.reason ?? null } : args);
  if (error) {
    console.error('Pickup transition failed:', error.code);
    return { error: 'Pickup transition is temporarily unavailable', status: 503 };
  }
  if (data?.success !== true || typeof data.changed !== 'boolean' || !data.flag) {
    if (data?.error === 'NOT_FOUND') return { error: 'Waiting flag not found', status: 404 };
    if (data?.error === 'FORBIDDEN') return { error: 'Driver is not assigned to this pickup or review prevents the action', status: 403 };
    if (data?.error === 'EXPIRED') return { error: 'Cannot change pickup: flag has expired', status: dispatch ? 409 : 400 };
    if (data?.error === 'CONFLICT') return { error: 'The pickup request has already changed', status: 409 };
    return { error: 'Pickup transition was not confirmed', status: 503 };
  }
  const flag = data.flag as CommittedPickup;
  if (!data.changed) return { flag, changed: false };

  invalidateBusTripSnapshot(flag.bus_id);
  const ack = action === 'acknowledge' || action === 'auto_acknowledge';
  const event = ack ? 'waiting_flag_acknowledged' : action === 'board' ? 'waiting_flag_boarded'
    : action === 'approve_review' ? 'waiting_flag_created' : 'waiting_flag_removed';
  const payload = {
    id: flag.id,
    flagId: flag.id,
    busId: flag.bus_id,
    bus_id: flag.bus_id,
    tripId: flag.trip_id,
    trip_id: flag.trip_id,
    route_id: flag.route_id,
    studentUid: flag.student_uid,
    student_uid: flag.student_uid,
    student_name: flag.student_name,
    status: flag.status,
    created_at: flag.created_at,
    expires_at: flag.expires_at,
    dispatch_review: flag.dispatch_review,
    timestamp: new Date().toISOString(),
    ...(ack || action === 'board' ? { ackByDriverUid: actorUid } : {}),
    ...(action === 'auto_acknowledge' ? { autoAck: true, distanceMeters: options?.distanceMeters } : {}),
    ...(event === 'waiting_flag_removed' ? { reason: options?.reason || (action === 'pass_by' ? 'bus_passed' : 'dismissed') } : {}),
  };
  const cacheUpdates = [];
  if (ack) cacheUpdates.push(updateRedisActiveFlag(flag.bus_id, flag.id, { ackSent: true }));
  if (event === 'waiting_flag_removed' || action === 'board') {
    cacheUpdates.push(deletePickupPoint(flag.bus_id, flag.id), removeRedisActiveFlag(flag.bus_id, flag.id));
  }
  const cacheOutcomes = await Promise.allSettled(cacheUpdates);
  const deliveries = await Promise.allSettled([
    emitEvent(`waiting_flags_${flag.bus_id}`, event, payload),
    emitEvent(`student_${flag.student_uid}`, action === 'acknowledge' ? 'flag_acknowledged' : event, payload),
  ]);
  if ([...cacheOutcomes, ...deliveries].some(outcome => outcome.status === 'rejected')) {
    console.warn('Pickup committed with incomplete realtime cleanup', { flagId, action });
  }
  return { flag, changed: true };
}
