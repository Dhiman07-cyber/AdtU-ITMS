/**
 * Trip Lock Service (PostgreSQL-only)
 *
 * Handles multi-driver lock management with automatic heartbeat recovery.
 * No audit logging, no admin intervention - fully automatic and driver-driven.
 *
 * D9: All Firestore usage has been removed. The trip lock now lives entirely
 * in PostgreSQL active_trips table via RPCs. The unique partial indexes on
 * active_trips enforce the same atomic lock semantics that Firestore
 * transactions previously provided.
 *
 * "The system enforces exclusive bus operation using a server-controlled
 * distributed lock and automatic heartbeat recovery, without manual
 * overrides or administrative intervention."
 */

import { getSupabaseServer } from '@/lib/supabase-server';
import { SupabaseClient } from '@supabase/supabase-js';
import { appLogger } from '@/lib/logger';
import { getBusIdVariations } from '@/lib/utils';

// 30 minutes — prevents premature trip expiration during rural connectivity dead zones
// while zero-wait atomic handover allows Driver 2 to take over immediately with zero delay.
const HEARTBEAT_TIMEOUT_SECONDS = 1800;
const LOCK_TTL_SECONDS = 1800;

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'Unknown error';
}

function isLockExpired(expiresAt: string | null | undefined, nowMs = Date.now()): boolean {
    if (!expiresAt) return true;
    const expiresAtMs = new Date(expiresAt).getTime();
    return nowMs > expiresAtMs;
}

// Types
export interface ActiveTripLock {
    active: boolean;
    tripId: string | null;
    driverId: string | null;
    shift: 'morning' | 'evening' | 'both' | null;
    since: string | null;
    expiresAt: string | null;
}

export interface CanOperateResult {
    allowed: boolean;
    reason?: string;
}

export interface StartTripResult {
    success: boolean;
    tripId?: string;
    ownershipGeneration?: number;
    busId?: string;
    alreadyActive?: boolean;
    routeId?: string;
    shift?: string;
    reason?: string;
    errorCode?: 'DEVICE_SESSION_CONFLICT' | 'DRIVER_ASSIGNMENT_CONFLICT' | 'LOCKED_BY_OTHER' | 'SUPABASE_ERROR' | 'VALIDATION_ERROR';
    handover?: boolean;
    previousDriverId?: string;
    previousTripId?: string;
    previousTrips?: Array<{ tripId: string; busId: string; driverId: string; removedFlags: RemovedTripFlag[] }>;
}

export interface RemovedTripFlag {
    id: string;
    student_uid: string;
    bus_id: string;
}

export interface EndTripResult {
    success: boolean;
    alreadyEnded?: boolean;
    reason?: string;
    status?: 403 | 409 | 503;
    busId?: string;
    routeId?: string;
    durationSeconds?: number;
    removedFlags?: RemovedTripFlag[];
}

export interface HeartbeatResult {
    success: boolean;
    reason?: string;
    status?: 409 | 503;
    updated?: boolean;
    busId?: string;
    deviceId?: string | null;
    lastHeartbeat?: string;
    expiresAt?: string;
}

/**
 * Trip Lock Service Class
 *
 * D9: Pure PostgreSQL implementation. Uses RPCs for atomic lock operations
 * and direct queries for reads. The unique partial index on
 * active_trips(bus_id) WHERE status = 'active' enforces single-driver
 * exclusion — the same guarantee that Firestore transactions provided.
 */
export class TripLockService {
    private supabase: SupabaseClient;

    constructor() {
        this.supabase = getSupabaseServer();
    }

    /**
     * Check if a driver can operate a specific bus
     *
     * D9: Reads from PostgreSQL active_trips instead of Firestore buses.activeTripLock.
     * Uses the same expiry logic: if the lock exists and hasn't expired, only the
     * owning driver can operate.
     */
    async canOperate(driverId: string, busId: string): Promise<CanOperateResult> {
        try {
            const { data: activeTrip } = await this.supabase
                .from('active_trips')
                .select('driver_id, expires_at')
                .eq('bus_id', busId)
                .eq('status', 'active')
                .maybeSingle();

            // No active trip — bus is free
            if (!activeTrip) {
                return { allowed: true };
            }

            // Active trip exists — check if expired
            if (isLockExpired(activeTrip.expires_at)) {
                return { allowed: true };
            }

            // Lock exists and is valid — check if same driver (continuation)
            if (activeTrip.driver_id === driverId) {
                return { allowed: true };
            }

            // Locked by another driver
            return {
                allowed: false,
                reason: 'This bus is currently being operated by another driver. Please wait or try again later.'
            };

        } catch (error: unknown) {
            appLogger.error('trip-lock', 'can_operate_error', { busId, driverId, error: getErrorMessage(error) });
            throw error;
        }
    }

    /**
     * Start a trip with exclusive lock acquisition
     *
     * D9: Uses PostgreSQL RPC for atomic lock acquisition. The unique partial
     * index on active_trips(bus_id) WHERE status = 'active' enforces the same
     * single-driver exclusion that the Firestore transaction provided.
     *
     * Steps:
     * 1. Call acquire_trip_lock RPC (atomic INSERT with unique constraint)
     * 2. On unique violation → check if it's our own trip (idempotent retry)
     */
    async startTrip(
        driverId: string,
        busId: string,
        routeId: string,
        shift: 'morning' | 'evening' | 'both',
        tripId: string,
        deviceId?: string,
        requireRegisteredDevice = false
    ): Promise<StartTripResult> {
        const idPattern = /^[a-zA-Z0-9_-]{1,128}$/;
        if (!idPattern.test(driverId) || !idPattern.test(busId) || !idPattern.test(routeId) || !idPattern.test(tripId)) {
            return { success: false, reason: 'Invalid ID formats provided', errorCode: 'VALIDATION_ERROR' };
        }

        try {
            const { data: result, error: rpcError } = await this.supabase
                .rpc(requireRegisteredDevice ? 'acquire_registered_trip_lock' : 'acquire_trip_lock', {
                    p_trip_id: tripId,
                    p_bus_id: busId,
                    p_driver_id: driverId,
                    p_route_id: routeId,
                    p_shift: shift,
                    p_ttl_seconds: LOCK_TTL_SECONDS,
                    p_device_id: deviceId || null,
                });

            if (rpcError) {
                appLogger.error('trip-lock', 'acquire_lock_rpc_error', { busId, driverId, tripId, error: rpcError.message });
                return { success: false, reason: rpcError.message, errorCode: 'SUPABASE_ERROR' };
            }

            if (!result?.success) {
                if (result?.error === 'DEVICE_SESSION_CONFLICT') {
                    return { success: false, reason: 'The device does not own this trip or its registration is inactive.', errorCode: 'DEVICE_SESSION_CONFLICT' };
                }
                if (result?.error === 'DRIVER_ASSIGNMENT_CONFLICT') {
                    return { success: false, reason: 'Your bus assignment or driver status changed. Refresh and try again.', errorCode: 'DRIVER_ASSIGNMENT_CONFLICT' };
                }
                if (result?.error === 'LOCKED_BY_OTHER') {
                    return {
                        success: false,
                        reason: 'This bus is currently being operated by another driver. Please wait or try again later.',
                        errorCode: 'LOCKED_BY_OTHER'
                    };
                }
                return { success: false, reason: result?.error || 'Failed to acquire lock', errorCode: 'SUPABASE_ERROR' };
            }

            return {
                success: true,
                tripId: result.tripId || tripId,
                ownershipGeneration: result.ownershipGeneration,
                busId: result.busId,
                alreadyActive: result.alreadyActive === true,
                routeId: result.routeId,
                shift: result.shift,
                handover: result.handover === true,
                previousDriverId: result.previousDriverId,
                previousTripId: result.previousTripId,
                previousTrips: result.previousTrips,
            };

        } catch (error: unknown) {
            appLogger.error('trip-lock', 'start_trip_error', { busId, driverId, tripId, error: getErrorMessage(error) });
            return { success: false, reason: 'Trip start is temporarily unavailable.', errorCode: 'SUPABASE_ERROR' };
        }
    }

    /**
     * Update heartbeat for an active trip
     *
     * D9: Uses PostgreSQL RPC for heartbeat extension. No Firestore transaction needed.
     * PostgreSQL checks ownership, expiry and the shared write interval.
     */
    async heartbeat(
        tripId: string,
        driverId: string,
        busId: string,
        ttlSeconds = LOCK_TTL_SECONDS,
        deviceId?: string | null
    ): Promise<HeartbeatResult> {
        try {
            const { data: result, error: rpcError } = await this.supabase
                .rpc(deviceId === undefined ? 'extend_trip_lock' : 'extend_registered_trip_lock', {
                    p_trip_id: tripId,
                    p_driver_id: driverId,
                    p_bus_id: busId,
                    p_ttl_seconds: ttlSeconds,
                    ...(deviceId !== undefined ? { p_device_id: deviceId } : {}),
                });

            if (rpcError) {
                appLogger.error('trip-lock', 'extend_lock_rpc_error', { tripId, driverId, busId, error: rpcError.message });
                return { success: false, reason: 'Heartbeat service is temporarily unavailable', status: 503 };
            }

            if (!result?.success) {
                return { success: false, reason: result?.error || 'Active trip not found', status: 409 };
            }

            return {
                success: true,
                updated: result.updated,
                busId: result.busId,
                deviceId: result.deviceId,
                lastHeartbeat: result.lastHeartbeat,
                expiresAt: result.expiresAt,
            };

        } catch (error: unknown) {
            appLogger.error('trip-lock', 'heartbeat_error', { tripId, driverId, busId, error: getErrorMessage(error) });
            return { success: false, reason: 'Heartbeat service is temporarily unavailable', status: 503 };
        }
    }

    /**
     * End a trip and archive its history in the authoritative transaction.
     */
    async endTrip(
        tripId: string,
        driverId?: string | null,
        busId = '',
        minDurationSeconds = 0,
        endedReason = 'completed',
        deviceId?: string | null
    ): Promise<EndTripResult> {
        try {
            const { data: result, error: rpcError } = await this.supabase.rpc(deviceId === undefined ? 'end_trip_atomically' : 'end_registered_trip', {
                p_trip_id: tripId,
                p_bus_id: busId,
                p_driver_id: driverId || null,
                p_min_duration_seconds: minDurationSeconds,
                p_ended_reason: endedReason,
                ...(deviceId !== undefined ? { p_device_id: deviceId } : {}),
            });

            if (rpcError) {
                appLogger.error('trip-lock', 'end_trip_rpc_error', { tripId, driverId, busId, error: rpcError.message });
                return { success: false, reason: rpcError.message || 'Database error during end_trip_atomically', status: 503 };
            }

            if (result?.success !== true) {
                const status = result?.status === 403 || result?.status === 409 ? result.status : 503;
                const reason = typeof result?.error === 'string' ? result.error : 'Trip termination was not confirmed';
                return { success: false, reason, status };
            }

            return {
                success: true,
                alreadyEnded: result.alreadyEnded === true,
                busId: result.busId,
                routeId: result.routeId,
                durationSeconds: result.durationSeconds,
                removedFlags: result.removedFlags,
            };
        } catch (error: unknown) {
            appLogger.error('trip-lock', 'end_trip_error', { tripId, driverId, busId, error: getErrorMessage(error) });
            return { success: false, reason: getErrorMessage(error), status: 503 };
        }
    }

    /**
     * Get active trip for a bus across all busId variations
     */
    async getActiveTrip(busId: string, throwOnError = false) {
        const busVariations = getBusIdVariations(busId);
        let query: any = this.supabase
            .from('active_trips')
            .select('*');
        if (typeof query?.in === 'function') {
            const inRes = query.in('bus_id', busVariations.length > 0 ? busVariations : [busId]);
            query = inRes && typeof inRes.eq === 'function' ? inRes : query.eq('bus_id', busId);
        } else if (typeof query?.eq === 'function') {
            query = query.eq('bus_id', busId);
        }
        if (typeof query?.eq === 'function') {
            query = query.eq('status', 'active');
        }
        if (typeof query?.limit === 'function') {
            query = query.limit(1);
        }
        const { data, error } = typeof query?.maybeSingle === 'function'
            ? await query.maybeSingle()
            : { data: null, error: null };

        if (error) {
            appLogger.error('trip-lock', 'get_active_trip_error', { busId, error: (error as any).message || String(error) });
            if (throwOnError) throw error;
            return null;
        }

        return data;
    }
}

// Export singleton instance
export const tripLockService = new TripLockService();
