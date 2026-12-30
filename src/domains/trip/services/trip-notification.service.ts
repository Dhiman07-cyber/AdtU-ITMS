import { notifyRoute } from '@/lib/services/fcm-notification-service';
import { getSupabaseServer } from '@/lib/supabase-server';
import { areShiftsCompatible, normalizeShift } from '@/lib/utils/shift-utils';
import type { TokenWithMeta } from '@/lib/services/fcm-token-service';
import { hasTransportEntitlement } from '@/lib/entitlement/transport-entitlement';

interface NotificationJob {
  trip_id: string;
  event: 'start' | 'end';
  bus_id: string;
  route_id: string;
  shift: string;
  lease: string;
}

interface NotificationRecipient extends TokenWithMeta {
  status: string | null;
  softBlock: string | null;
  validUntil: string | null;
}

export async function processTripNotifications(target?: {
  tripId: string;
  eventType: 'TRIP_STARTED' | 'TRIP_ENDED';
  routeName: string;
}): Promise<void> {
  const db = getSupabaseServer();
  const { data, error } = await db.rpc('lease_trip_notifications', {
    p_trip_id: target?.tripId ?? null,
    p_event: target ? (target.eventType === 'TRIP_STARTED' ? 'start' : 'end') : null,
  });
  if (error) throw new Error('Trip notification jobs unavailable');

  for (const job of (data ?? []) as NotificationJob[]) {
    try {
      const outcome = await notifyRoute({
        routeId: job.route_id,
        routeName: target?.routeName || job.route_id || 'your route',
        tripId: job.trip_id,
        busId: job.bus_id,
        shift: job.shift,
        eventType: job.event === 'start' ? 'TRIP_STARTED' : 'TRIP_ENDED',
        assignedDelivery: {
          getTokens: async () => {
            const shift = normalizeShift(job.shift);
            if (!shift) throw new Error('Trip notification shift unavailable');
            const tokens: TokenWithMeta[] = [];
            for (let start = 0; ; start += 500) {
              const page = await db.rpc('get_trip_notification_tokens', {
                p_bus_id: job.bus_id, p_shift: shift,
              }).order('token').range(start, start + 499);
              if (page.error) throw new Error('Trip notification recipients unavailable');
              const recipients = (page.data ?? []) as NotificationRecipient[];
              for (const { token, platform, studentId, status, softBlock, validUntil } of recipients) {
                if (hasTransportEntitlement({ busId: job.bus_id, status, softBlock, validUntil })) {
                  tokens.push({ token, platform, studentId });
                }
              }
              if (recipients.length < 500) break;
            }
            if (tokens.length > 0) return tokens;

            // Fallback lookup when the RPC returns 0 rows (e.g., case/whitespace mismatch
            // in student_profiles.shift or NULL fcm_tokens.valid on older rows).
            const busVariations = [
              job.bus_id,
              job.bus_id.startsWith('bus_') ? job.bus_id.slice(4) : `bus_${job.bus_id}`,
            ];
            const { data: students, error: studentErr } = await db
              .from('student_profiles')
              .select('uid, shift, status, soft_block, valid_until')
              .in('bus_id', busVariations);
            if (studentErr) throw new Error('Trip notification recipients unavailable');
            if (!students?.length) return tokens;

            const eligibleUids = (students as Array<{
              uid: string;
              shift: string | null;
              status: string | null;
              soft_block: string | null;
              valid_until: string | null;
            }>)
              .filter(s =>
                areShiftsCompatible(s.shift, shift) &&
                hasTransportEntitlement({
                  busId: job.bus_id,
                  status: s.status,
                  softBlock: s.soft_block,
                  validUntil: s.valid_until,
                })
              )
              .map(s => s.uid);

            if (eligibleUids.length === 0) return tokens;

            const { data: tokenRows, error: tokenErr } = await db
              .from('fcm_tokens')
              .select('token, platform, user_id, valid')
              .in('user_id', eligibleUids);
            if (tokenErr) throw new Error('Trip notification tokens unavailable');
            if (!tokenRows?.length) return tokens;

            const seen = new Set<string>();
            for (const row of tokenRows as Array<{ token: string; platform: string | null; user_id: string; valid: boolean | null }>) {
              if (row.valid === false || !row.token || seen.has(row.token)) continue;
              seen.add(row.token);
              tokens.push({
                token: row.token,
                platform: row.platform || 'web',
                studentId: row.user_id,
              });
            }
            return tokens;
          },
          beginHandoff: async () => {
            const handoff = await db.rpc('begin_trip_notification_handoff', {
              p_trip_id: job.trip_id, p_event: job.event, p_lease: job.lease,
            });
            if (handoff.error) throw new Error('Trip notification handoff unavailable');
            return handoff.data === true;
          },
        },
      });
      if (outcome.skipped === 'duplicate') continue;
      const finished = await db.from('trip_notification_jobs').update({
        status: outcome.skipped === 'no_recipients' ? 'no_recipients' : 'finished',
        accepted: outcome.successCount,
        rejected: outcome.failureCount,
        unconfirmed: outcome.unconfirmedCount ?? 0,
      }).eq('trip_id', job.trip_id).eq('event', job.event).eq('lease', job.lease)
        .eq('status', outcome.skipped === 'no_recipients' ? 'pending' : 'handing_off');
      if (finished.error) throw new Error('Trip notification result unavailable');
    } catch (err) {
      console.warn('Trip notification preparation or handoff did not complete', {
        tripId: job.trip_id,
        event: job.event,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

export async function dispatchTripNotification(params: {
  routeId: string;
  tripId: string;
  routeName: string;
  busId: string;
  shift?: string;
  eventType: 'TRIP_STARTED' | 'TRIP_ENDED';
}) {
  try {
    await processTripNotifications(params);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'unknown';
    console.error('FCM notification error:', msg);
  }
}
