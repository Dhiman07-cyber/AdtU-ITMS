/**
 * Production push notifications for trip events.
 *
 * Lifecycle jobs target currently assigned students and enter a durable
 * handoff before sending. The topic sender also serves route announcements.
 */

import { messaging } from '@/lib/firebase-admin';
import { getSupabaseServer } from '@/lib/supabase-server';
import { deleteToken, hashToken } from '@/domains/identity/repositories/fcm-token.repository.pg';
import type { TokenWithMeta } from '@/lib/services/fcm-token-service';

export type TripEventType = 'TRIP_STARTED' | 'TRIP_ENDED';
export type RouteTopicEventType = TripEventType | 'BUS_CHANGED';

/**
 * Formats raw DB route identifiers (e.g. "route_6", "route_x") into
 * clean display labels ("Route-6", "Route-X") while preserving custom names.
 */
export function formatDisplayRouteName(routeName?: string, routeId?: string): string {
  const raw = (routeName || routeId || '').trim();
  if (!raw) return 'your route';
  const match = /^route[_\s-]*(\w+)$/i.exec(raw);
  if (match) {
    return `Route-${match[1].toUpperCase()}`;
  }
  return raw.replace(/_/g, '-');
}

function resolveNotificationLink(pathOrUrl: string): string {
  const normalizedPath = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
  if (/^https:\/\//i.test(pathOrUrl)) return pathOrUrl;
  const base = (process.env.NEXT_PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
  // Firebase FCM webpush.fcmOptions.link rejects non-HTTPS absolute URLs (e.g. http://localhost).
  // Only prepend NEXT_PUBLIC_APP_URL when it is a valid HTTPS origin; otherwise keep a relative path.
  if (!base || !/^https:\/\//i.test(base)) return normalizedPath;
  return `${base}${normalizedPath}`;
}

export interface NotifyRouteResult {
  success: boolean;
  successCount: number;
  failureCount: number;
  totalTokens: number;
  batchCount: number;
  invalidTokensRemoved: number;
  skipped?: 'duplicate' | 'no_recipients';
  unconfirmedCount?: number;
  error?: string;
}

async function acquireNotificationLock(busId: string, tripId: string, eventType: TripEventType): Promise<boolean> {
  // D9: Use PostgreSQL RPC instead of Firestore transaction
  const supabase = getSupabaseServer();
  const lockType = eventType === 'TRIP_ENDED' ? 'end' : 'start';

  const { data: result, error } = await supabase
    .rpc('acquire_fcm_lock', {
      p_trip_id: tripId,
      p_bus_id: busId,
      p_lock_type: lockType,
    });

  if (error || result?.success !== true || typeof result.acquired !== 'boolean') {
    console.error('FCM dispatch claim could not be confirmed:', error?.code || result?.error);
    throw new Error('FCM_LOCK_ERROR');
  }
  return result.acquired;
}

export async function verifyDriverRouteBinding(
  driverId: string,
  _routeId: string,
  busId: string
): Promise<{ authorized: boolean; reason?: string }> {
  try {
    const supabase = getSupabaseServer();

    // 1. Check active_trips for active assignment
    const { data: activeTrip } = await supabase
      .from('active_trips')
      .select('bus_id, driver_id')
      .eq('driver_id', driverId)
      .eq('status', 'active')
      .maybeSingle();

    if (activeTrip?.bus_id === busId) return { authorized: true };

    // 2. Check driver profile status (dynamic QR scan system support)
    const { data: driverProfile } = await supabase
      .from('driver_profiles')
      .select('uid, status')
      .eq('uid', driverId)
      .maybeSingle();

    if (driverProfile && driverProfile.status !== 'suspended' && driverProfile.status !== 'inactive') {
      return { authorized: true };
    }

    return { authorized: false, reason: 'No active trip or valid active driver found for this bus' };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Driver authorization failed';
    console.error('Error verifying driver-route binding:', message);
    return { authorized: false, reason: message };
  }
}

export async function notifyRoute(params: {
  routeId: string;
  tripId: string;
  routeName: string;
  busId: string;
  shift?: string;
  eventType?: TripEventType;
  skipIdempotencyCheck?: boolean;
  assignedDelivery?: {
    getTokens: () => Promise<TokenWithMeta[]>;
    beginHandoff: () => Promise<boolean>;
  };
}): Promise<NotifyRouteResult> {
  const { routeId, tripId, routeName, busId, shift, skipIdempotencyCheck, assignedDelivery } = params;
  const eventType: TripEventType = params.eventType || 'TRIP_STARTED';
  const logCtx = { routeId, tripId, busId, shift, eventType };
  const zeroDispatch = { successCount: 0, failureCount: 0, totalTokens: 0, batchCount: 0, invalidTokensRemoved: 0 };

  if (!skipIdempotencyCheck && !assignedDelivery) {
    try {
      if (!await acquireNotificationLock(busId, tripId, eventType)) {
        return { ...zeroDispatch, success: false, skipped: 'duplicate' };
      }
    } catch {
      return { ...zeroDispatch, success: false, error: 'FCM_LOCK_ERROR' };
    }
  }

  // Dispatch strategy: Direct token multicast targets registered student tokens in fcm_tokens.
  // A topic fallback is safe when no direct notification was accepted.
  let directTokensCount = 0;
  let directSuccess = 0;
  let directFailures = 0;
  let unconfirmedCount = 0;
  let batchCount = 0;
  let deadTokensPruned = 0;
  let topicResult: { success: boolean; messageId?: string; error?: string } = { success: false };

  if (assignedDelivery && !messaging) throw new Error('FCM provider unavailable');
  if (messaging) {
    try {
      let tokensWithMeta: TokenWithMeta[];
      if (assignedDelivery) {
        tokensWithMeta = await assignedDelivery.getTokens();
      } else {
        const { getValidTokensForBusAndShift, getValidTokensForRoute } = await import('@/lib/services/fcm-token-service');
        tokensWithMeta = busId
          ? await getValidTokensForBusAndShift(busId, shift)
          : await getValidTokensForRoute(routeId);

        if (tokensWithMeta.length === 0 && routeId && busId) {
          console.log(`[notifyRoute] 0 tokens found for bus ${busId}, falling back to route ${routeId} tokens`);
          tokensWithMeta = await getValidTokensForRoute(routeId);
        }
      }

      if (tokensWithMeta.length === 0 && assignedDelivery) {
        return { ...zeroDispatch, success: false, skipped: 'no_recipients' };
      }
      if (tokensWithMeta.length > 0) {
        const tokens = Array.from(new Set(tokensWithMeta.map(t => t.token)));
        directTokensCount = tokens.length;
        console.log(`[notifyRoute] Direct multicast: sending to ${tokens.length} token(s)`, logCtx);

        const displayRouteName = formatDisplayRouteName(routeName, routeId);
        const isStart = eventType === 'TRIP_STARTED';
        const title = isStart ? 'Bus Journey Started' : 'Trip Ended';
        const body = isStart
          ? `Your bus for ${displayRouteName} is now on the move. Open the app to track it live.`
          : `Your bus trip on ${displayRouteName} has concluded.`;
        const link = resolveNotificationLink(isStart ? '/student/track-bus' : '/student');

        const tokenMetaMap = new Map<string, string>();
        for (const tm of tokensWithMeta) {
          if (tm.token && tm.studentId) {
            tokenMetaMap.set(tm.token, tm.studentId);
          }
        }

        const deadTokensToPrune: { studentId: string; token: string }[] = [];

        if (assignedDelivery && !await assignedDelivery.beginHandoff()) {
          return { ...zeroDispatch, success: false, skipped: 'duplicate' };
        }
        for (let i = 0; i < tokens.length; i += 500) {
          const batch = tokens.slice(i, i + 500);
          batchCount++;
          const batchResponse = await messaging.sendEachForMulticast({
            tokens: batch,
            notification: { title, body },
            data: {
              type: eventType,
              eventId: `${tripId}:${eventType}`,
              routeId,
              routeName: displayRouteName,
              busId,
              tripId,
              ...(shift ? { shift } : {}),
              timestamp: new Date().toISOString(),
            },
            android: {
              priority: 'high',
              notification: {
                channelId: 'bus_alerts',
                sound: 'default',
                tag: `trip_${tripId}_${eventType}`,
              },
            },
            webpush: {
              headers: { Urgency: 'high' },
              notification: {
                title,
                body,
                icon: '/icons/icon-192x192.png',
                badge: '/icons/icon-72x72.png',
              },
              fcmOptions: { link },
            },
            apns: {
              headers: { 'apns-priority': '10' },
              payload: {
                aps: {
                  alert: { title, body },
                  sound: 'default',
                },
              },
            },
          }).catch((batchErr: unknown) => {
            console.error('[notifyRoute] FCM multicast batch failed:', batchErr instanceof Error ? batchErr.message : batchErr, logCtx);
            return null;
          });
          if (!batchResponse) {
            if (assignedDelivery) unconfirmedCount += batch.length;
            else directFailures += batch.length;
            continue;
          }
          directSuccess += batchResponse.successCount;
          directFailures += batchResponse.failureCount;

          batchResponse.responses.forEach((resp, idx) => {
            if (!resp.success) {
              const errCode = resp.error?.code;
              if (
                errCode === 'messaging/registration-token-not-registered' ||
                errCode === 'messaging/invalid-registration-token'
              ) {
                const deadToken = batch[idx];
                const studentId = tokenMetaMap.get(deadToken);
                if (studentId) deadTokensToPrune.push({ studentId, token: deadToken });
              }
            }
          });
          const batchInvalid = batchResponse.responses.filter(r => !r.success).length;
          console.log(`[notifyRoute] Batch ${Math.floor(i / 500) + 1}: ${batchResponse.successCount} sent, ${batchInvalid} failed`);
        }

        for (let i = 0; i < deadTokensToPrune.length; i += 25) {
          const removals = await Promise.allSettled(deadTokensToPrune.slice(i, i + 25).map(async ({ studentId, token }) =>
            deleteToken(studentId, hashToken(token))));
          deadTokensPruned += removals.filter(result => result.status === 'fulfilled' && result.value).length;
        }
        if (deadTokensPruned < deadTokensToPrune.length) {
          console.warn('[notifyRoute] Token removals could not all be confirmed', {
            ...logCtx, requested: deadTokensToPrune.length, removed: deadTokensPruned,
          });
        }

        console.log(`[notifyRoute] Direct multicast complete: ${directSuccess} accepted, ${directFailures} failed`, logCtx);
      }
    } catch (directErr) {
      if (assignedDelivery) throw directErr;
      console.error('[notifyRoute] Direct token multicast threw an error:', directErr, logCtx);
    }
  }

  const useTopic = directSuccess === 0 && !assignedDelivery;
  if (useTopic) {
    console.log('[notifyRoute] 0 direct tokens notified — executing topic push fallback', logCtx);
    topicResult = await notifyRouteTopic({ routeId, tripId, routeName, busId, shift, eventType });
    if (messaging) batchCount++;
  }

  const totalSuccess = (topicResult.success ? 1 : 0) + directSuccess;

  console.log(`[notifyRoute] Dispatch complete for trip ${tripId} (${eventType}): topic=${topicResult.success}, directTokens=${directTokensCount}`, logCtx);

  return {
    success: totalSuccess > 0,
    successCount: totalSuccess,
    failureCount: directFailures + (useTopic && !topicResult.success ? 1 : 0),
    totalTokens: directTokensCount,
    batchCount,
    invalidTokensRemoved: deadTokensPruned,
    ...(assignedDelivery ? { unconfirmedCount } : {}),
    error: topicResult.error,
  };
}

export async function notifyRouteTopic(params: {
  routeId: string;
  tripId?: string;
  routeName?: string;
  busId?: string;
  shift?: string;
  eventType?: RouteTopicEventType;
  title?: string;
  body?: string;
  data?: Record<string, string | number | boolean | null | undefined>;
  link?: string;
}): Promise<{ success: boolean; messageId?: string; error?: string }> {
  if (!messaging) return { success: false, error: 'Firebase Admin Messaging not initialized' };

  const { routeId, tripId, routeName, busId, shift } = params;
  const eventType: RouteTopicEventType = params.eventType || 'TRIP_STARTED';
  const isStart = eventType === 'TRIP_STARTED';
  const displayRouteName = formatDisplayRouteName(routeName, routeId);
  const defaultTitle =
    eventType === 'BUS_CHANGED'
      ? 'Bus Assignment Updated'
      : isStart
        ? 'Bus Journey Started'
        : 'Trip Ended';
  const defaultBody =
    eventType === 'BUS_CHANGED'
      ? `The bus assigned to ${displayRouteName} has been updated. Check the app for details.`
      : isStart
        ? `Your bus for ${displayRouteName} is now on the move. Open the app to track it live.`
        : `Your bus trip on ${displayRouteName} has concluded.`;
  const link = resolveNotificationLink(params.link || (isStart ? '/student/track-bus' : '/student'));

  const data: Record<string, string> = {
    type: eventType,
    routeId,
    timestamp: new Date().toISOString(),
  };

  if (tripId) {
    data.tripId = tripId;
    if (eventType !== 'BUS_CHANGED') data.eventId = `${tripId}:${eventType}`;
  }
  if (busId) data.busId = busId;
  if (routeName) data.routeName = routeName;
  if (shift) data.shift = shift;

  for (const [key, value] of Object.entries(params.data || {})) {
    if (value !== undefined && value !== null) {
      data[key] = String(value);
    }
  }

  const targetTopic = (shift && shift.toLowerCase() !== 'both')
    ? `route_${routeId}_${shift.toLowerCase()}`
    : `route_${routeId}`;

  try {
    const messageId = await messaging.send({
      topic: targetTopic,
      notification: {
        title: params.title || defaultTitle,
        body: params.body || defaultBody,
      },
      data,
      android: {
        priority: 'high',
        notification: { channelId: 'bus_alerts', sound: 'default' },
      },
      webpush: {
        headers: { Urgency: 'high' },
        notification: {
          title: params.title || defaultTitle,
          body: params.body || defaultBody,
          icon: '/icons/icon-192x192.png',
          badge: '/icons/icon-72x72.png',
        },
        fcmOptions: { link },
      },
      apns: {
        headers: { 'apns-priority': '10' },
        payload: {
          aps: {
            alert: { title: params.title || defaultTitle, body: params.body || defaultBody },
            sound: 'default',
          },
        },
      },
    });

    return { success: true, messageId };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Topic notification failed';
    console.error(`Topic notification failed for route_${routeId}:`, message);
    return { success: false, error: message };
  }
}

export async function notifyAllUsers(params: {
  title: string;
  body: string;
  data?: Record<string, string>;
}): Promise<{ success: boolean; messageId?: string; error?: string }> {
  if (!messaging) return { success: false, error: 'Firebase Admin Messaging not initialized' };

  try {
    const messageId = await messaging.send({
      topic: 'all_users',
      notification: { title: params.title, body: params.body },
      data: params.data || {},
      android: { priority: 'high', notification: { channelId: 'announcements', sound: 'default' } },
      webpush: {
        headers: { Urgency: 'high' },
        notification: {
          title: params.title,
          body: params.body,
          icon: '/icons/icon-192x192.png',
          badge: '/icons/icon-72x72.png',
        },
        fcmOptions: { link: '/dashboard' },
      },
    });

    return { success: true, messageId };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Global notification failed';
    console.error('Global notification failed:', message);
    return { success: false, error: message };
  }
}
