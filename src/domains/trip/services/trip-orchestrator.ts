import type { CanOperateResult,EndTripResult,HeartbeatResult } from '@/lib/services/trip-lock-service';
import { tripLockService } from '@/lib/services/trip-lock-service';
import { appLogger } from '@/lib/logger';
import { ErrorClass } from '@/lib/error-classes';
import { normalizeShift } from '@/lib/utils/shift-utils';
import crypto from 'crypto';
import { broadcastTripEvent } from './trip-broadcast.service';
import { cleanupTrip } from './trip-cleanup.service';
import { dispatchTripNotification } from './trip-notification.service';
import { checkNoConflict,resolveRouteId,resolveRouteName,tripStartPreflight,verifyDriverBusAssignment } from './trip-validation.service';
import { setActiveTripCache } from '@/domains/gps/services/gps-persistence.service';
import { invalidateScannerBusCache } from '@/lib/security/scanner-auth';

// FCM send is best-effort and must not dictate trip-response latency, but it
// also must not be dropped silently: serverless runtimes may freeze the
// function after the response, so a bare fire-and-forget can lose the send.
// Bound it: give FCM up to 5s, then return and let the dedup lock
// (acquire_fcm_lock) make any late/duplicate delivery safe.
function dispatchFcmBounded(promise: Promise<unknown>, label: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) =>
    timer = setTimeout(() => reject(new Error('FCM dispatch timeout (5s)')), 5000)
  );
  return Promise.race([promise, timeout]).then(
    () => undefined,
    (e) => {
      console.warn(`${label} FCM dispatch failed or timed out (non-critical):`, (e as Error)?.message || e);
    }
  ).finally(() => clearTimeout(timer));
}

type ShiftLower = 'morning' | 'evening' | 'both';

export interface StartTripParams {
  driverId: string;
  busId: string;
  routeId?: string;
  shift?: string;
  tripId?: string;
  deviceId?: string;
  requireRegisteredDevice?: boolean;
}

export interface StartTripOutput {
  success: boolean;
  tripId?: string;
  ownershipGeneration?: number;
  busId?: string;
  routeId?: string;
  reason?: string;
  errorCode?: string;
  shift?: ShiftLower;
}

export interface EndTripParams {
  driverId: string;
  busId: string;
  tripId?: string;
  deviceId?: string | null;
}

export interface EndTripOutput {
  success: boolean;
  tripId?: string;
  reason?: string;
    status?: EndTripResult['status'];
}

export interface HeartbeatParams {
  driverId: string;
  busId: string;
  tripId: string;
  deviceId?: string | null;
}

export async function startTrip(params: StartTripParams): Promise<StartTripOutput> {
  const start = Date.now();
  const normalized = normalizeShift(params.shift);
  if (!normalized) {
    return { success: false, reason: 'Invalid or missing trip shift parameters', errorCode: 'VALIDATION_ERROR' };
  }
  const tripShift = normalized.toLowerCase() as ShiftLower;
  const logCtx = { driverId: params.driverId, busId: params.busId };

  // Single preflight: fires buses + active_trips in parallel (replaces 3 serial DB calls)
  const preflight = await tripStartPreflight(params.driverId, params.busId, tripShift);
  if (!preflight.authorized) {
    const errorCode = preflight.errorCode ?? (preflight.conflict ? 'LOCKED_BY_OTHER' : 'VALIDATION_ERROR');
    const errorClass = preflight.conflict ? ErrorClass.TRIP_LOCK_CONFLICT : ErrorClass.TRIP_VALIDATION_FAILED;
    appLogger.warn('trip', 'start_rejected', { ...logCtx, reason: preflight.reason, errorClass, latencyMs: Date.now() - start });
    return { success: false, reason: preflight.reason, errorCode };
  }

  let effectiveRouteId: string;
  let routeName: string;
  try {
    // Use route_id already fetched from preflight busData when available
    const rawRouteId = preflight.busData?.route_id || params.routeId || preflight.existingRouteId;
    if (!rawRouteId) throw new Error(`Bus ${params.busId} is not assigned to a valid route.`);
    effectiveRouteId = rawRouteId;
    routeName = await resolveRouteName(effectiveRouteId);
  } catch (routeErr: any) {
    appLogger.warn('trip', 'start_rejected', { ...logCtx, reason: routeErr.message, errorClass: ErrorClass.TRIP_VALIDATION_FAILED, latencyMs: Date.now() - start });
    return { success: false, reason: routeErr?.message || 'Route assignment validation failed', errorCode: 'VALIDATION_ERROR' };
  }

  const tripId = params.tripId || crypto.randomUUID();

  const lockArguments = [params.driverId, preflight.busData?.id || params.busId, effectiveRouteId, tripShift, tripId, params.deviceId] as const;
  const lockResult = params.requireRegisteredDevice
    ? await tripLockService.startTrip(...lockArguments, true)
    : await tripLockService.startTrip(...lockArguments);
  if (!lockResult.success) {
    appLogger.error('trip', 'start_failed', { ...logCtx, tripId, routeId: effectiveRouteId, reason: lockResult.reason, errorClass: ErrorClass.TRIP_LOCK_FAILED, latencyMs: Date.now() - start });
    return { success: false, reason: lockResult.reason, errorCode: lockResult.errorCode };
  }

  const busId = lockResult.busId || preflight.busData?.id || params.busId;
  if (lockResult.alreadyActive) {
    return { success: true, busId, tripId: lockResult.tripId, routeId: lockResult.routeId,
      ownershipGeneration: lockResult.ownershipGeneration,
      shift: normalizeShift(lockResult.shift)?.toLowerCase() as ShiftLower | undefined };
  }
  if (lockResult.routeId && lockResult.routeId !== effectiveRouteId) {
    effectiveRouteId = lockResult.routeId;
    routeName = await resolveRouteName(effectiveRouteId).catch(() => effectiveRouteId);
  }

  const isHandover = Boolean(lockResult.handover);
  const previousDriverId = lockResult.previousDriverId;

  // Invalidate the ended trip's cache and anchors without clearing successor state.
  for (const previousTrip of lockResult.previousTrips ?? []) {
    await cleanupTrip(previousTrip).catch(error => console.warn('Outgoing trip runtime cleanup failed', error));
    if (previousTrip.busId !== busId) {
      await broadcastTripEvent({ busId: previousTrip.busId, tripId: previousTrip.tripId, event: 'trip_ended' })
        .catch(error => console.warn('Outgoing trip publication failed', error));
    }
  }
  invalidateScannerBusCache(params.driverId);

  const activeTripId = lockResult.tripId || tripId;
  const busNumber = preflight.busData?.bus_number || params.busId;

  // Prime the existing trip cache for callers that use advisory cached state.
  setActiveTripCache(busId, {
    tripId: activeTripId,
    driverId: params.driverId,
    routeId: effectiveRouteId,
    shift: tripShift,
    deviceId: params.deviceId,
    expiresAtMs: Date.now() + 1800_000,
  });

  appLogger.info('trip', 'started', { ...logCtx, tripId: activeTripId, routeId: effectiveRouteId, shift: tripShift, latencyMs: Date.now() - start });
  const broadcast = broadcastTripEvent({
    busId,
    tripId: activeTripId,
    event: 'trip_started',
    driverId: params.driverId,
    routeId: effectiveRouteId,
    shift: tripShift,
    busNumber,
    handover: isHandover,
    previousDriverId,
    deviceId: params.deviceId,
  });

  // The lifecycle transaction already queued the notification for the relay
  // worker. Try it immediately within the existing request deadline.
  await dispatchFcmBounded(
    Promise.allSettled([broadcast, dispatchTripNotification({
      routeId: effectiveRouteId,
      tripId: activeTripId,
      routeName,
      busId,
      shift: tripShift,
      eventType: 'TRIP_STARTED',
    })]),
    'trip start'
  );

  return { success: true, busId, tripId: activeTripId, routeId: effectiveRouteId, shift: tripShift,
    ownershipGeneration: lockResult.ownershipGeneration };
}

export async function endTrip(params: EndTripParams): Promise<EndTripOutput> {
  const start = Date.now();
  const logCtx = { driverId: params.driverId, busId: params.busId, tripId: params.tripId };
  let activeTripId = params.tripId;

  if (!activeTripId) {
    try {
      const activeTrip = await tripLockService.getActiveTrip(params.busId, true);
      activeTripId = activeTrip?.trip_id;
    } catch {
      return { success: false, reason: 'Trip lookup is temporarily unavailable', status: 503 };
    }
    if (!activeTripId) return { success: true, reason: 'No active trip found' };
  }

  const endResult = params.deviceId === undefined
    ? await tripLockService.endTrip(activeTripId, params.driverId, params.busId, 600)
    : await tripLockService.endTrip(activeTripId, params.driverId, params.busId, 600, 'completed', params.deviceId);

  if (!endResult.success) {
    // The RPC failed (e.g. lock conflict). Do NOT force-delete — that
    // bypasses the lock. Return failure so the driver can retry.
    appLogger.error('trip', 'end_failed', { ...logCtx, tripId: activeTripId, reason: endResult.reason, errorClass: ErrorClass.TRIP_LOCK_FAILED, latencyMs: Date.now() - start });
    return { success: false, reason: endResult.reason, status: endResult.status };
  }

  // Idempotent retry (double-click / network retry after a successful end):
  // the lock is already gone, so there is nothing to clean up or broadcast.
  // Return success WITHOUT emitting a second trip_ended / FCM / cleanup wave.
  if (endResult.alreadyEnded) {
    appLogger.info('trip', 'end_duplicate_suppressed', { ...logCtx, tripId: activeTripId, latencyMs: Date.now() - start });
    return { success: true, tripId: activeTripId };
  }

  const busId = endResult.busId ?? params.busId;
  const routeId = endResult.routeId ?? 'unassigned_route';
  await cleanupTrip({ driverId: params.driverId, busId, tripId: activeTripId, removedFlags: endResult.removedFlags ?? [] })
    .catch(error => console.warn('Trip ended but runtime cleanup failed', error));

  appLogger.info('trip', 'ended', {
    ...logCtx,
    tripId: activeTripId,
    busId,
    routeId,
    durationSeconds: endResult.durationSeconds,
    latencyMs: Date.now() - start,
  });

  const broadcast = broadcastTripEvent({
    busId,
    tripId: activeTripId,
    event: 'trip_ended',
    busNumber: busId,
  });
  const routeNamePromise = endResult.routeId ? resolveRouteName(endResult.routeId) : Promise.resolve('your route');
  const notification = routeNamePromise.then(routeName => dispatchTripNotification({
    routeId,
    tripId: activeTripId,
    routeName: routeName === routeId ? 'your route' : routeName,
    busId,
    eventType: 'TRIP_ENDED',
  }));

  // The relay worker can recover a committed notification if the immediate
  // attempt ends during preparation.
  await dispatchFcmBounded(
    Promise.allSettled([broadcast, notification]),
    'trip end'
  );

  return { success: true, tripId: activeTripId };
}

export async function forceEndTrip(params: {
  busId: string;
  tripId?: string;
  endedReason?: string;
  actorUid?: string;
}): Promise<{ success: boolean; tripId?: string; reason?: string; alreadyEnded?: boolean }> {
  appLogger.warn('trip', 'force_end_rejected', {
    busId: params.busId,
    tripId: params.tripId,
    actorUid: params.actorUid,
    reason: 'External force-ending of trips has been deprecated and disabled. Trips can only be ended by the assigned driver or automatically reaped by the heartbeat mechanism.',
  });

  return {
    success: false,
    reason: 'External force-ending of trips has been deprecated and disabled. Trips can only be ended by the assigned driver or automatically reaped by the heartbeat mechanism.',
  };
}


export async function heartbeat(params: HeartbeatParams): Promise<HeartbeatResult> {
  return params.deviceId === undefined
    ? tripLockService.heartbeat(params.tripId, params.driverId, params.busId)
    : tripLockService.heartbeat(params.tripId, params.driverId, params.busId, undefined, params.deviceId);
}

export async function canOperate(driverId: string, busId: string): Promise<CanOperateResult> {
  return tripLockService.canOperate(driverId, busId);
}

export async function getActiveTrip(busId: string) {
  return tripLockService.getActiveTrip(busId);
}

export type { CanOperateResult,EndTripResult,HeartbeatResult,StartTripResult } from '@/lib/services/trip-lock-service';
