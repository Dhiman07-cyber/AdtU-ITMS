import type WebSocket from 'ws';
import type { Session } from './session-manager';
import { sessionManager } from './session-manager';
import { subscriptionManager } from './subscription-manager';
import { runMiddlewareChain } from './socket-middleware';
import { metricsService } from './metrics-service';
import { logger } from './structured-logger';
import { perfMonitor } from './performance-monitor';
import { wsServer } from './websocket-server';
import { encode } from './socket-encoder';
import { getSupabaseServer } from '@/lib/supabase-server';
import { readCurrentTripLocation, toTripLocationEvent } from '@/domains/gps/services/current-trip-location';
import { areShiftsCompatible } from '@/lib/utils/shift-utils';
import { startGpsTimer } from '@/lib/observability/gps-timing';

function getBusIdVariations(busId: string): string[] {
  if (!busId) return [];
  const clean = busId.trim();
  const variations = new Set<string>([clean]);
  if (clean.toLowerCase().startsWith('bus_')) {
    variations.add(clean.substring(4));
    variations.add(clean.toLowerCase());
  } else {
    variations.add(`bus_${clean}`);
    variations.add(`bus_${clean.toLowerCase()}`);
  }
  return Array.from(variations);
}

function isMatchingBusId(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  const cleanA = a.trim().toLowerCase().replace(/^bus_/, '');
  const cleanB = b.trim().toLowerCase().replace(/^bus_/, '');
  return cleanA === cleanB;
}

// Short-lived per-bus caches to absorb morning-rush subscribe/presence bursts
// (e.g. 80 students connecting to one bus simultaneously). Immediately invalidated
// whenever trip_started / trip_ended / trip_superseded / bus_location_update arrives.
interface CachedBusActiveTrip {
  trip: { id?: string; shift?: string | null } | null;
  expiresAtMs: number;
}
const busActiveTripCache = new Map<string, CachedBusActiveTrip>();
const busLocationSnapshotCache = new Map<string, { current: Awaited<ReturnType<typeof readCurrentTripLocation>>; expiresAtMs: number }>();
const BUS_ACTIVE_TRIP_TTL_MS = 5_000;
const BUS_LOCATION_SNAPSHOT_TTL_MS = 2_000;

function canonicalBusKey(busId: string): string {
  return busId.trim().toLowerCase().replace(/^bus_/, '');
}

function invalidateBusRuntimeCaches(busId?: string | null): void {
  if (!busId) return;
  const key = canonicalBusKey(busId);
  busActiveTripCache.delete(key);
  busLocationSnapshotCache.delete(key);
}

async function getCachedActiveTripShiftForBus(busId: string): Promise<{ id?: string; shift?: string | null } | null> {
  const key = canonicalBusKey(busId);
  const now = Date.now();
  const cached = busActiveTripCache.get(key);
  if (cached && now < cached.expiresAtMs) {
    return cached.trip;
  }
  const supabase = getSupabaseServer();
  const { data: activeTrip } = await supabase
    .from('active_trips')
    .select('id, shift')
    .in('bus_id', getBusIdVariations(busId))
    .eq('status', 'active')
    .maybeSingle();
  const trip = activeTrip ? { id: activeTrip.id, shift: activeTrip.shift } : null;
  busActiveTripCache.set(key, { trip, expiresAtMs: now + BUS_ACTIVE_TRIP_TTL_MS });
  if (busActiveTripCache.size > 500) {
    const oldest = busActiveTripCache.keys().next().value;
    if (oldest) busActiveTripCache.delete(oldest);
  }
  return trip;
}

async function getCachedCurrentTripLocation(busId: string): Promise<Awaited<ReturnType<typeof readCurrentTripLocation>>> {
  const key = canonicalBusKey(busId);
  const now = Date.now();
  const cached = busLocationSnapshotCache.get(key);
  if (cached && now < cached.expiresAtMs) {
    return cached.current;
  }
  const current = await readCurrentTripLocation(busId);
  busLocationSnapshotCache.set(key, { current, expiresAtMs: now + BUS_LOCATION_SNAPSHOT_TTL_MS });
  if (busLocationSnapshotCache.size > 500) {
    const oldest = busLocationSnapshotCache.keys().next().value;
    if (oldest) busLocationSnapshotCache.delete(oldest);
  }
  return current;
}

type MessageHandler = (ws: WebSocket, session: Session, payload: any) => void | Promise<void>;

const handlers = new Map<string, MessageHandler>();

export function handle(type: string, handler: MessageHandler): void {
  handlers.set(type, handler);
}

/**
 * Route a single parsed WS message to its registered handler.
 *
 * DESIGN: returns a Promise so callers can await it, preserving per-socket
 * message ordering.  The 'presence' handler is async (DB query) — if the
 * caller does NOT await this function the next message (e.g. 'subscribe')
 * may execute before the DB query resolves and before session.busId is set,
 * producing the observed race:
 *
 *   presence → DB query starts → subscribe runs → session.busId unset → REJECTED
 *
 * By awaiting routeMessage inside processMessage's per-socket queue, each
 * socket processes one message at a time.  Cross-socket concurrency is
 * unaffected: the per-socket queue is independent per WebSocket instance.
 */
export async function routeMessage(ws: WebSocket, session: Session, parsed: any): Promise<void> {
  const { type, ...payload } = parsed;
  if (!type || typeof type !== 'string') {
    send(ws, { type: 'error', message: 'Message must have a "type" field' });
    return;
  }

  const proceed = runMiddlewareChain(ws, session, parsed);
  if (!proceed) return;

  const handler = handlers.get(type);
  if (!handler) {
    send(ws, { type: 'error', message: `Unknown message type: ${type}` });
    return;
  }

  const done = perfMonitor.start(`handler:${type}`);
  try {
    await handler(ws, session, payload);
  } catch (err) {
    metricsService.inc('errors');
    logger.error('handler_error', { type, uid: session.uid, error: (err as Error).message });
    send(ws, { type: 'error', message: 'Internal error' });
  }
  done();
}

function send(ws: WebSocket, data: Record<string, unknown>): void {
  if (ws.readyState === ws.OPEN) {
    ws.send(encode(data));
    metricsService.inc('messagesSent');
  }
}

handle('subscribe', async (ws, session, payload) => {
  try {
    const channel = payload.channel as string | undefined;
    if (!channel) { send(ws, { type: 'error', message: 'subscribe requires "channel"' }); return; }

    // SECURITY:
    // 1. Only drivers (for their active trip bus) and students (for their assigned bus) have access to waiting flags.
    //    Administrators and moderators have ZERO access to student waiting flags or driver wait requests.
    //    Admins/mods may ONLY subscribe to fleet GPS location streams (bus_location_*, bus:*, etc.).
    if ((channel.startsWith('waiting_flags_') || channel.startsWith('driver_wait_request_')) && (session.role === 'admin' || session.role === 'moderator')) {
      send(ws, { type: 'error', message: 'Not authorized: Admin and Moderator roles have no access to student waiting flags' });
      metricsService.inc('errors');
      logger.warn('subscribe_unauthorized_admin_mod_waiting_channel', { uid: session.uid, role: session.role, channel });
      return;
    }

    // 2. driver_wait_request_* is strictly driver-only: carries student names and stops.
    if (channel.startsWith('driver_wait_request_') && session.role === 'student') {
      send(ws, { type: 'error', message: 'Not authorized to subscribe to this channel' });
      metricsService.inc('errors');
      logger.warn('subscribe_unauthorized_student_wait_channel', { uid: session.uid, channel });
      return;
    }
    if (session.role === 'student' || session.role === 'driver') {
      const busIdMatch = channel.match(/^(?:bus:|bus_location_|trip-status-|waiting_flags_|driver_wait_request_)(.+)$/);
      if (busIdMatch) {
        const channelBusId = busIdMatch[1];
        // REJECT if session.busId is not set (presence not sent yet)
        if (!session.busId) {
          send(ws, { type: 'error', message: 'Must send presence with busId before subscribing to bus channels' });
          metricsService.inc('errors');
          logger.warn('subscribe_unauthorized_no_presence', { uid: session.uid, role: session.role, channel });
          return;
        }
        if (!isMatchingBusId(channelBusId, session.busId)) {
          send(ws, { type: 'error', message: 'Not authorized to subscribe to this bus channel' });
          metricsService.inc('errors');
          logger.warn('subscribe_unauthorized', { uid: session.uid, role: session.role, channel, sessionBusId: session.busId, channelBusId });
          return;
        }

        // PERMANENT SHIFT ISOLATION: Validate student shift against active trip shift
        if (session.role === 'student') {
          let studentShift = session.shift || studentPresenceCache.get(session.uid)?.data.shift;
          const supabase = getSupabaseServer();
          if (!studentShift) {
            const { data: profile } = await supabase
              .from('student_profiles')
              .select('shift')
              .eq('uid', session.uid)
              .maybeSingle();
            if (profile?.shift) {
              studentShift = profile.shift;
              session.shift = profile.shift;
            }
          }

          if (!studentShift) {
            logger.warn('security_audit_shift_mismatch', {
              event: 'SHIFT_MISSING',
              uid: session.uid,
              role: session.role,
              busId: channelBusId,
              channel,
            });
            metricsService.inc('errors');
            metricsService.inc('securityAuditShiftMismatch');
            ws.close(4403, 'SHIFT_MISMATCH');
            return;
          }

          const activeTrip = await getCachedActiveTripShiftForBus(channelBusId);

          if (activeTrip?.shift && !areShiftsCompatible(studentShift, activeTrip.shift)) {
            logger.warn('security_audit_shift_mismatch', {
              event: 'SHIFT_MISMATCH',
              uid: session.uid,
              role: session.role,
              busId: channelBusId,
              studentShift,
              tripShift: activeTrip.shift,
              tripId: activeTrip.id,
              channel,
            });
            metricsService.inc('errors');
            metricsService.inc('securityAuditShiftMismatch');
            ws.close(4403, 'SHIFT_MISMATCH');
            return;
          }
        }
      } else {
        // FIX-02 (WS-01): Default-deny for all non-bus-prefixed channels.
        // A student_${uid} private channel is ONLY accessible to the owning socket.
        // Any other unrecognized channel pattern is denied outright.
        const privateStudentChannel = `student_${session.uid}`;
        if (channel !== privateStudentChannel) {
          send(ws, { type: 'error', message: 'Not authorized to subscribe to this channel' });
          metricsService.inc('errors');
          logger.warn('subscribe_unauthorized_channel_pattern', { uid: session.uid, role: session.role, channel });
          return;
        }
      }
    } else if (session.role === 'admin' || session.role === 'moderator') {
      const isAllowedFleetChannel =
        /^(?:bus:|bus_location_|trip-status-|fleet:)/.test(channel) ||
        channel === 'pickup_dispatch';
      if (!isAllowedFleetChannel) {
        send(ws, { type: 'error', message: 'Not authorized to subscribe to this channel' });
        metricsService.inc('errors');
        logger.warn('subscribe_unauthorized_admin_mod_channel', { uid: session.uid, role: session.role, channel });
        return;
      }
    } else if (session.role !== 'server') {
      // Defense-in-depth default-deny for any unknown or future role
      send(ws, { type: 'error', message: 'Not authorized to subscribe to this channel' });
      metricsService.inc('errors');
      logger.warn('subscribe_unauthorized_unknown_role', { uid: session.uid, role: session.role, channel });
      return;
    }

    subscriptionManager.subscribe(session.socketId, channel, ws, session);
    logger.debug('subscribe', { uid: session.uid, socketId: session.socketId, channel });
    send(ws, { type: 'subscribed', channel });

    // Immediate initial location push for newly subscribed clients (cached 2s per bus)
    const busIdMatch = channel.match(/^(?:bus:|bus_location_)(.+)$/);
    if (busIdMatch) {
      const current = await getCachedCurrentTripLocation(busIdMatch[1]);
      const shiftAllowed =
        session.role !== 'student' ||
        (Boolean(session.shift) && Boolean(current?.shift) && areShiftsCompatible(session.shift!, current!.shift!));
      if (current && shiftAllowed && Date.now() - Date.parse(current.fix_time) <= 120_000) {
        send(ws, { type: 'message', channel, event: 'bus_location_update',
          payload: { ...toTripLocationEvent(current), source: 'snapshot' } });
      }
    }
  } catch (err) {
    logger.error('subscribe_error', { uid: session.uid, error: (err as Error)?.message });
    send(ws, { type: 'error', message: 'Database error handling subscription' });
  }
});

handle('unsubscribe', (ws, session, payload) => {
  const channel = payload.channel as string | undefined;
  if (!channel) { send(ws, { type: 'error', message: 'unsubscribe requires "channel"' }); return; }
  subscriptionManager.unsubscribe(session.socketId, channel, session);
  logger.debug('unsubscribe', { uid: session.uid, socketId: session.socketId, channel });
  send(ws, { type: 'unsubscribed', channel });
});

handle('pong', (ws, session) => {
  sessionManager.updateHeartbeat(session.socketId);
  metricsService.inc('heartbeatsSent');
  // Reply so the client can detect a silently-dead server: the client closes
  // and reconnects when no message (incl. this ack) arrives for >3 ping cycles.
  send(ws, { type: 'pong_ack' });
});

interface CachedStudentPresence {
  busId: string | null;
  status: string;
  softBlock: string | null;
  validUntil: string | null;
  shift: string | null;
}
const studentPresenceCache = new Map<string, { data: CachedStudentPresence; expiresAtMs: number }>();
const STUDENT_PRESENCE_TTL_MS = 5 * 60 * 1000;

export function clearStudentPresenceCache(uid?: string) {
  if (uid) {
    studentPresenceCache.delete(uid);
  } else {
    studentPresenceCache.clear();
  }
}

handle('presence', async (ws, session, payload) => {
  try {
    const claimedBusId = payload.busId && typeof payload.busId === 'string' && payload.busId.trim()
      ? payload.busId.trim()
      : null;

    if (claimedBusId) {
      const supabase = getSupabaseServer();
      let authorized = false;

      if (session.role === 'student') {
        let data: CachedStudentPresence | null = null;
        const cached = studentPresenceCache.get(session.uid);
        const nowMs = Date.now();
        if (cached && nowMs < cached.expiresAtMs) {
          data = cached.data;
          if (data.shift && !session.shift) {
            session.shift = data.shift;
          }
        } else {
          const { data: dbRow } = await supabase
            .from('student_profiles')
            // Enforce canonical entitlement: status must be active AND not past soft_block / valid_until boundary
            .select('bus_id, status, soft_block, valid_until, shift')
            .eq('uid', session.uid)
            .maybeSingle();

          if (dbRow) {
            data = {
              busId: dbRow.bus_id || null,
              status: dbRow.status || 'active',
              softBlock: dbRow.soft_block || null,
              validUntil: dbRow.valid_until || null,
              shift: dbRow.shift || null,
            };
            if (dbRow.shift) {
              session.shift = dbRow.shift;
            }
            studentPresenceCache.set(session.uid, {
              data,
              expiresAtMs: nowMs + STUDENT_PRESENCE_TTL_MS,
            });
            if (studentPresenceCache.size > 5000) {
              const first = studentPresenceCache.keys().next().value;
              if (first) studentPresenceCache.delete(first);
            }
          }
        }

        if (isMatchingBusId(data?.busId, claimedBusId)) {
          const st = data.status || 'active';
          if (st === 'active') {
            const now = new Date();
            let pastBoundary = false;
            if (data.softBlock) {
              pastBoundary = new Date(data.softBlock) <= now;
            } else if (data.validUntil) {
              pastBoundary = new Date(data.validUntil) <= now;
            }
            if (!pastBoundary) {
              authorized = true;
            }
          }
        }

        // PERMANENT SHIFT ISOLATION: Check student shift against active trip shift on claimed bus
        if (authorized) {
          if (!data?.shift) {
            logger.warn('security_audit_shift_mismatch', {
              event: 'SHIFT_MISSING',
              uid: session.uid,
              role: session.role,
              busId: claimedBusId,
            });
            metricsService.inc('errors');
            metricsService.inc('securityAuditShiftMismatch');
            ws.close(4403, 'SHIFT_MISMATCH');
            return;
          }
          const trip = await getCachedActiveTripShiftForBus(claimedBusId);

          if (trip?.shift && !areShiftsCompatible(data.shift, trip.shift)) {
            logger.warn('security_audit_shift_mismatch', {
              event: 'SHIFT_MISMATCH',
              uid: session.uid,
              role: session.role,
              busId: claimedBusId,
              studentShift: data.shift,
              tripShift: trip.shift,
              tripId: trip.id,
            });
            metricsService.inc('errors');
            metricsService.inc('securityAuditShiftMismatch');
            ws.close(4403, 'SHIFT_MISMATCH');
            return;
          }
        }
      } else if (session.role === 'driver') {
        const { data: trip } = await supabase
          .from('active_trips')
          .select('bus_id')
          .eq('driver_id', session.uid)
          .eq('status', 'active')
          .maybeSingle();
        if (isMatchingBusId(trip?.bus_id, claimedBusId)) {
          authorized = true;
        } else {
          const { data: profile } = await supabase
            .from('driver_profiles')
            .select('bus_id')
            .eq('uid', session.uid)
            .maybeSingle();
          if (isMatchingBusId(profile?.bus_id, claimedBusId)) authorized = true;
        }
      } else if (session.role === 'admin' || session.role === 'moderator') {
        authorized = true;
      }

      if (!authorized) {
        send(ws, { type: 'error', message: 'Unauthorized: you do not own this bus' });
        metricsService.inc('errors');
        logger.warn('presence_unauthorized_bus', { uid: session.uid, role: session.role, claimedBusId });
        return;
      }

      // If a driver or student switches busId, unsubscribe all stale channels for the previous bus
      if (session.busId && !isMatchingBusId(session.busId, claimedBusId) && (session.role === 'driver' || session.role === 'student')) {
        for (const ch of Array.from(session.subscriptions)) {
          const m = ch.match(/^(?:bus:|bus_location_|trip-status-|waiting_flags_|driver_wait_request_)(.+)$/);
          if (m && isMatchingBusId(m[1], session.busId)) {
            subscriptionManager.unsubscribe(session.socketId, ch, session);
          }
        }
      }

      sessionManager.setBusId(session.socketId, claimedBusId);
    }

    if (payload.tripId && typeof payload.tripId === 'string' && payload.tripId.trim()) {
      const tripId = payload.tripId.trim();
      sessionManager.setTripId(session.socketId, tripId);
      if (session.role === 'student') {
        const studentShift = session.shift || studentPresenceCache.get(session.uid)?.data.shift;
        if (studentShift) {
          const supabase = getSupabaseServer();
          const { data: tripRow } = await supabase
            .from('active_trips')
            .select('trip_id, shift')
            .eq('trip_id', tripId)
            .maybeSingle();

          if (tripRow?.shift && !areShiftsCompatible(studentShift, tripRow.shift)) {
            logger.warn('security_audit_shift_mismatch', {
              event: 'SHIFT_MISMATCH',
              uid: session.uid,
              role: session.role,
              tripId,
              studentShift,
              tripShift: tripRow.shift,
            });
            metricsService.inc('errors');
            metricsService.inc('securityAuditShiftMismatch');
            ws.close(4403, 'SHIFT_MISMATCH');
            return;
          }
        }
      }
    }
    if (payload.routeId && typeof payload.routeId === 'string' && payload.routeId.trim()) {
      sessionManager.setRouteId(session.socketId, payload.routeId.trim());
    }

    logger.debug('presence', { uid: session.uid, socketId: session.socketId, busId: claimedBusId, tripId: payload.tripId, routeId: payload.routeId });
    send(ws, { type: 'presence_ok' });
  } catch (err) {
    logger.error('presence_error', { uid: session.uid, error: (err as Error)?.message });
    send(ws, { type: 'error', message: 'Database error handling presence' });
  }
});

handle('location_update', (ws, session, payload) => {
  // SECURITY: Only drivers may publish GPS location updates.
  // Students, moderators and other roles are rejected immediately.
  if (session.role !== 'driver') {
    send(ws, { type: 'error', message: 'Only drivers may publish location updates' });
    metricsService.inc('gpsRejected');
    metricsService.inc('errors');
    logger.warn('location_update_unauthorized', {
      uid: session.uid,
      role: session.role,
      socketId: session.socketId,
    });
    return;
  }

  const claimedBusId = (payload.busId || payload.bus_id) as string | undefined;
  // Resolve busId: prefer session.busId (set during presence handshake and
  // validated by the HTTP trip-start flow) over the payload value.
  // If payload supplies a busId that differs from session.busId the driver
  // declared, reject — this prevents a driver from spoofing another bus's GPS.
  const busId = session.busId || claimedBusId;

  if (!busId) {
    send(ws, { type: 'error', message: 'location_update requires a busId. Send a presence message first.' });
    metricsService.inc('gpsRejected');
    return;
  }

  // FIX-03 (WS-02/A-01): Removed the auto-bind that allowed a driver to skip
  // the authenticated `presence` handshake and bind any arbitrary busId to their
  // session by sending location_update{busId:'BUS-X'}. The subscribe handler
  // relies on session.busId for bus-channel authorization; auto-binding without
  // DB validation bypasses the ownership check and enables cross-bus PII leakage.
  // Drivers MUST send a `presence` message first (which validates ownership via PG).
  if (!session.busId) {
    send(ws, { type: 'error', message: 'location_update requires an active presence. Send a presence message with your busId first.' });
    metricsService.inc('gpsRejected');
    return;
  }

  if (claimedBusId && session.busId && claimedBusId !== session.busId) {
    send(ws, { type: 'error', message: 'busId mismatch: claimed bus does not match your active trip bus' });
    metricsService.inc('gpsRejected');
    metricsService.inc('errors');
    logger.warn('location_update_bus_mismatch', {
      uid: session.uid,
      sessionBusId: session.busId,
      claimedBusId,
      socketId: session.socketId,
    });
    return;
  }

  // DEPRECATED: Direct WS location updates bypass the HTTP validation pipeline
  // (bounds, speed/heading limits, accuracy cap, active-trip check, jump and
  // replay-ordering guards in gps-pipeline.service) and drop trip metadata.
  // The authoritative path is now the HTTP API which emits via Redis.
  // We no longer broadcast or cache from this handler to prevent duplicate packets.
  // We just increment the metric to track if any legacy clients are still sending this.
  // FIX-09 (A-12): This handler is DEPRECATED. Frames that arrive here are dropped
  // (no broadcast, no persistence). Incrementing 'gpsAccepted' was misleading;
  // 'gpsLegacyDropped' correctly reflects that these packets are discarded.
  metricsService.inc('gpsLegacyDropped');
});

handle('broadcast', async (ws, session, payload) => {
  if (session.role !== 'server') {
    send(ws, { type: 'error', message: 'Only server can broadcast' });
    return;
  }
  const channel = payload.channel as string;
  const event = payload.event as string;
  if (!channel || !event) {
    send(ws, { type: 'error', message: 'broadcast requires "channel" and "event"' });
    return;
  }
  let eventPayload = (payload.payload || {}) as Record<string, unknown>;
  let traceId: string | undefined;
  const broadcastBusId = channel.match(/^(?:bus:|bus_location_|trip-status-|waiting_flags_)(.+)$/)?.[1];
  if (broadcastBusId && (event === 'trip_started' || event === 'trip_ended' || event === 'trip_superseded')) {
    invalidateBusRuntimeCaches(broadcastBusId);
    const isHandoverStart =
      event === 'trip_started' &&
      (eventPayload.handover === true || eventPayload.handover === 'true') &&
      typeof eventPayload.previousDriverId === 'string' &&
      eventPayload.previousDriverId.trim().length > 0;

    // On driver handover (trip_started with handover=true), trip_ended, or trip_superseded,
    // explicitly revoke stale subscriptions from the outgoing / non-owning driver(s)
    // while keeping the incoming active driver and admin/moderator observers intact.
    if (isHandoverStart) {
      const outgoingDriverUid = String(eventPayload.previousDriverId).trim();
      const incomingDriverUid = typeof eventPayload.driverUid === 'string' ? eventPayload.driverUid : undefined;
      for (const drvSession of sessionManager.getByUid(outgoingDriverUid)) {
        if (drvSession.role !== 'driver') continue;
        if (incomingDriverUid && outgoingDriverUid === incomingDriverUid) continue;
        for (const ch of Array.from(drvSession.subscriptions)) {
          const m = ch.match(/^(?:waiting_flags_|driver_wait_request_|bus:|bus_location_)(.+)$/);
          if (m && isMatchingBusId(m[1], broadcastBusId)) {
            subscriptionManager.unsubscribe(drvSession.socketId, ch, drvSession);
          }
        }
      }
    } else if (event === 'trip_ended' || event === 'trip_superseded') {
      const previousDriverUid = typeof eventPayload.previousDriverId === 'string'
        ? eventPayload.previousDriverId
        : (event === 'trip_ended' && typeof eventPayload.driverUid === 'string' ? eventPayload.driverUid : undefined);
      const activeDriverUid = event === 'trip_superseded' && typeof eventPayload.driverUid === 'string'
        ? eventPayload.driverUid
        : undefined;
      for (const drvSession of sessionManager.getByRole('driver')) {
        if (!drvSession.busId || !isMatchingBusId(drvSession.busId, broadcastBusId)) continue;
        if (activeDriverUid && drvSession.uid === activeDriverUid) continue;
        if (previousDriverUid && drvSession.uid !== previousDriverUid && event === 'trip_superseded') continue;
        for (const ch of Array.from(drvSession.subscriptions)) {
          const m = ch.match(/^(?:waiting_flags_|driver_wait_request_)(.+)$/);
          if (m && isMatchingBusId(m[1], broadcastBusId)) {
            subscriptionManager.unsubscribe(drvSession.socketId, ch, drvSession);
          }
        }
      }
    }
  }
  if (event === 'bus_location_update') {
    const busId = channel.match(/^(?:bus:|bus_location_)(.+)$/)?.[1];
    const tripId = eventPayload.tripId;
    if (!busId || typeof tripId !== 'string' || typeof eventPayload.timestamp !== 'string') return;
    traceId = typeof eventPayload.traceId === 'string' ? eventPayload.traceId : undefined;
    const timeAuthority = startGpsTimer('relay_current_authority', traceId);
    const current = await readCurrentTripLocation(busId, tripId).finally(timeAuthority);
    if (!current || current.ownership_generation !== eventPayload.ownershipGeneration
        || Date.parse(current.fix_time) !== Date.parse(eventPayload.timestamp)
        || Date.now() - Date.parse(current.fix_time) > 30_000) return;
    busLocationSnapshotCache.set(canonicalBusKey(busId), { current, expiresAtMs: Date.now() + BUS_LOCATION_SNAPSHOT_TTL_MS });
    eventPayload = toTripLocationEvent(current);
  }
  const timeFanout = startGpsTimer('relay_local_fanout', traceId);
  wsServer.broadcastToChannel(channel, event, eventPayload);
  timeFanout();
  if (event === 'trip_started') metricsService.inc('tripsStarted');
  if (event === 'trip_ended') metricsService.inc('tripsEnded');
  if (event === 'waiting_flag_raised' || event === 'waiting_flag_created') metricsService.inc('waitingFlagsCreated');
  if (event === 'waiting_flag_cancelled' || event === 'waiting_flag_resolved' || event === 'waiting_flag_removed' || event === 'waiting_flag_boarded') metricsService.inc('waitingFlagsCancelled');
});

export { send as sendToSocket };

