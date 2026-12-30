/**
 * Stale Lock Cleanup Worker
 *
 * Cron job endpoint that cleans up stale active_trips locks automatically.
 *
 * The relay invokes the bounded trip scope every minute when configured.
 * The daily cron also processes stale device sessions and application locks.
 * PostgreSQL commits trip and flag changes before realtime publication.
 *
 * Actions:
 * 1. Clean stale active trips (no heartbeat > HEARTBEAT_TIMEOUT)
 * 2. Comprehensive cleanup of all trip-related tables
 * 3. Broadcast trip end to connected clients
 *
 * No manual overrides, no admin intervention - fully automatic.
 */

import { emitEvent } from '@/domains/realtime/event-emitter';
import { broadcastTripEvent, cleanupTrip, processTripNotifications } from '@/domains/trip';
import { reconcilePickupCleanupBatch } from '@/domains/gps/services/reconcile-pickup-cleanup';
import { metrics } from '@/lib/observability/metrics';
import { invalidateBusTripSnapshot } from '@/lib/services/trip-snapshot-cache';
import type { RemovedTripFlag } from '@/lib/services/trip-lock-service';
import { verifyCronAuth } from '@/lib/security/cron-auth';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';

// Configuration — 10 minutes; university buses commonly pass through
// connectivity dead zones (tunnels, parking garages) where heartbeats
// pause temporarily. 5 min was too aggressive and killed active trips.
const HEARTBEAT_TIMEOUT_SECONDS = 600;

interface ReapedTrip {
    cleaned_trip_id: string;
    cleaned_bus_id: string;
    cleaned_driver_id: string;
    removed_flags: RemovedTripFlag[];
    eligibility_delay_ms: number;
}
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

export async function GET(request: Request) {
    // Verify cron auth
    if (!verifyCronAuth(request)) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const startTime = Date.now();
    const tripOnly = new URL(request.url).searchParams.get('scope') === 'trip';
    const stats = {
        staleLocksCleaned: 0,
        comprehensiveCleanups: 0,
        pickupCleanupsConfirmed: 0,
        errors: [] as string[]
    };

    try {
        // Initialize Supabase
        if (!supabaseUrl || !supabaseKey) {
            return NextResponse.json(
                { error: 'Missing Supabase configuration' },
                { status: 500 }
            );
        }

        const supabase = getSupabaseServer();

        const { data: cleanedLocks, error: cleanError } = await supabase
            .rpc('reap_stale_trip_batch', { p_heartbeat_timeout_seconds: HEARTBEAT_TIMEOUT_SECONDS, p_limit: 32 });
        if (cleanError) {
            console.error('Error cleaning stale locks:', cleanError);
            stats.errors.push('stale_locks_cleanup_error');
        } else {
            const locks: ReapedTrip[] = cleanedLocks ?? [];
            stats.staleLocksCleaned = locks.length;
            const results = await Promise.allSettled(locks.map(async lock => {
                const busId = lock.cleaned_bus_id;
                const tripId = lock.cleaned_trip_id;
                metrics.timer('trip_reaping_delay_seconds', 'Time between stale eligibility and completed reaping', lock.eligibility_delay_ms);
                await cleanupTrip({
                    busId, tripId, driverId: lock.cleaned_driver_id, removedFlags: lock.removed_flags,
                });
                await broadcastTripEvent({ busId, tripId, event: 'trip_ended' });
            }));
            for (const result of results) {
                if (result.status === 'fulfilled') stats.comprehensiveCleanups++;
                else {
                    console.error('Stale trip runtime cleanup failed:', result.reason);
                    stats.errors.push('comprehensive_cleanup_error');
                }
            }
        }

        const flagsRes = await supabase.rpc('expire_waiting_flag_batch');

        if (flagsRes.error) stats.errors.push('expire_waiting_flags_error');
        if (!tripOnly) {
            const [sessionsRes, appLocksRes] = await Promise.all([
                supabase.rpc('cleanup_stale_device_sessions'),
                supabase.rpc('cleanup_abandoned_application_locks'),
            ]);
            if (sessionsRes.error) stats.errors.push('cleanup_stale_device_sessions_error');
            if (appLocksRes.error) stats.errors.push('cleanup_abandoned_application_locks_error');
        }

        for (const flag of flagsRes.data ?? []) {
            invalidateBusTripSnapshot(flag.bus_id);
            const event = { flagId: flag.id, busId: flag.bus_id, studentUid: flag.student_uid, reason: 'expired' };
            const outcomes = await Promise.allSettled([
                emitEvent(`student_${flag.student_uid}`, 'waiting_flag_removed', event),
                emitEvent(`waiting_flags_${flag.bus_id}`, 'waiting_flag_removed', event),
            ]);
            if (outcomes.some(outcome => outcome.status === 'rejected')) {
                stats.errors.push('expired_flag_runtime_cleanup_error');
            }
        }

        try {
            const pickupCleanup = await reconcilePickupCleanupBatch();
            stats.pickupCleanupsConfirmed = pickupCleanup.completed;
            metrics.counter('trip_maintenance_pickup_rows_total', 'Pickup cleanup rows by outcome', { outcome: 'selected' }, pickupCleanup.selected);
            metrics.counter('trip_maintenance_pickup_rows_total', 'Pickup cleanup rows by outcome', { outcome: 'confirmed' }, pickupCleanup.completed);
            metrics.counter('trip_maintenance_pickup_rows_total', 'Pickup cleanup rows by outcome', { outcome: 'retry' }, pickupCleanup.pending);
            if (pickupCleanup.oldestPendingSeconds !== null) {
                metrics.gauge('trip_maintenance_oldest_pickup_age_seconds', 'Age of oldest queued pickup cleanup', undefined, pickupCleanup.oldestPendingSeconds);
            }
            if (pickupCleanup.pending > 0) stats.errors.push('pickup_cleanup_pending');
        } catch {
            stats.errors.push('pickup_cleanup_lookup_error');
        }

        // Relay any pending/timed-out trip_notification_jobs (TRIP_STARTED / TRIP_ENDED FCM)
        try {
            await processTripNotifications();
        } catch (notifErr) {
            console.warn('Trip notification relay sweep did not complete:', notifErr instanceof Error ? notifErr.message : notifErr);
            stats.errors.push('trip_notification_relay_error');
        }

        const elapsed = Date.now() - startTime;
        metrics.timer('trip_maintenance_duration_seconds', 'Duration of an authorized trip maintenance run', elapsed);
        metrics.counter('trip_maintenance_runs_total', 'Trip maintenance runs by outcome', { outcome: stats.errors.length ? 'incomplete' : 'success' });
        metrics.counter('trip_maintenance_reaped_total', 'Trips committed by the stale reaper', undefined, stats.staleLocksCleaned);
        if (!stats.errors.length) {
            metrics.gauge('trip_maintenance_last_success_timestamp_seconds', 'Unix timestamp of latest successful trip maintenance', undefined, Date.now() / 1000);
        }

        if (stats.staleLocksCleaned > 0) {
            console.log(`✅ Cleanup completed in ${elapsed}ms:`, stats);
        }

        return NextResponse.json({
            success: stats.errors.length === 0,
            stats,
            elapsedMs: elapsed,
            timestamp: new Date().toISOString()
        }, { status: stats.errors.length > 0 ? 503 : 200 });

    } catch (error: any) {
        console.error('❌ Cleanup worker error:', error);
        return NextResponse.json(
            { error: 'Cleanup failed' },
            { status: 500 }
        );
    }
}

// Also support POST for manual trigger
export async function POST(request: Request) {
    return GET(request);
}
