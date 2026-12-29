import { createAuditEvent } from '@/domains/audit';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { EmptySchema, FirestoreCleanupSchema } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';

/**
 * DATABASE CLEANUP ROUTE (SUPABASE)
 *
 * H2 FIX:
 * - NEVER raw-DELETE from active_trips (uses reap_stale_trip_batch RPC to preserve Three-Way Lock integrity).
 * - Filters waiting_flags strictly to terminal statuses only.
 * - Filters reassignment_logs strictly to terminal statuses (committed/rolled_back/failed).
 * - Supports driver_trip_history via cleanup_old_trip_history RPC.
 * - Enforces minimum 7-day retention floor & records an immutable audit_event.
 */
export const POST = withSecurity(
  async (request, { auth, body }) => {
    const { cleanupType, daysOld } = body as any;
    const cleanupDays = Math.max(7, Number(daysOld) || 30);
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - cleanupDays);
    const isoCutoff = cutoffDate.toISOString();

    const supabase = getSupabaseServer();
    const results: Record<string, number> = {};

    // 1. Reap stale active trips atomically via RPC (never raw DELETE)
    if (cleanupType === 'active_trips' || cleanupType === 'all') {
      const { data: reaped, error } = await supabase.rpc('reap_stale_trip_batch', {
        p_heartbeat_timeout_seconds: Math.max(3600, cleanupDays * 86400),
        p_limit: 32,
      });
      if (error) console.error('Error reaping stale active_trips:', error.message);
      results.activeTripsReaped = Array.isArray(reaped) ? reaped.length : 0;
    }

    // 2. Clean terminal reassignment logs only
    if (cleanupType === 'reassignment_logs' || cleanupType === 'all') {
      const { count, error } = await supabase
        .from('reassignment_logs')
        .delete({ count: 'exact' })
        .in('status', ['committed', 'rolled_back', 'failed'])
        .lt('created_at', isoCutoff);

      if (error) console.error('Error cleaning reassignment_logs:', error.message);
      results.reassignmentLogsDeleted = count || 0;
    }

    // 3. Clean terminal waiting flags only (never active/raised/acknowledged flags)
    if (cleanupType === 'waiting_flags' || cleanupType === 'all') {
      const { count, error } = await supabase
        .from('waiting_flags')
        .delete({ count: 'exact' })
        .in('status', ['expired', 'boarded', 'cancelled', 'removed'])
        .lt('created_at', isoCutoff);

      if (error) console.error('Error cleaning waiting_flags:', error.message);
      results.waitingFlagsDeleted = count || 0;
    }

    // 4. Clean aged driver_trip_history via canonical RPC (minimum 30 days)
    if (cleanupType === 'driver_trip_history' || cleanupType === 'all') {
      const { data: deletedHistory, error } = await supabase.rpc('cleanup_old_trip_history', {
        retention_days: Math.max(30, cleanupDays),
      });
      if (error) console.error('Error cleaning driver_trip_history:', error.message);
      results.tripHistoryDeleted = Number(deletedHistory || 0);
    }

    void createAuditEvent({
      action: 'admin_database_cleanup',
      category: 'system',
      severity: 'high',
      summary: `Admin executed guarded database cleanup (${cleanupType}, older than ${cleanupDays}d)`,
      actor_id: auth.uid,
      actor_name: auth.name || auth.email || 'Admin',
      actor_role: 'admin',
      target_type: 'database',
      target_id: `cleanup:${cleanupType}`,
      target_name: cleanupType,
      metadata: { cleanupType, cleanupDays, cutoffDate: isoCutoff, results },
    });

    return NextResponse.json({
      success: true,
      message: `Database cleanup completed for ${cleanupType}`,
      results,
      cleanupDays,
      cutoffDate: isoCutoff,
    });
  },
  {
    requiredRoles: ['admin'],
    schema: FirestoreCleanupSchema,
    rateLimit: RateLimits.CREATE,
    allowBodyToken: true,
  }
);

export const GET = withSecurity(
  async () => {
    const supabase = getSupabaseServer();

    const [
      { count: activeTrips },
      { count: reassignmentLogs },
      { count: tripHistory },
      { count: waitingFlags },
    ] = await Promise.all([
      supabase.from('active_trips').select('*', { count: 'exact', head: true }),
      supabase.from('reassignment_logs').select('*', { count: 'exact', head: true }),
      supabase.from('driver_trip_history').select('*', { count: 'exact', head: true }),
      supabase.from('waiting_flags').select('*', { count: 'exact', head: true }),
    ]);

    return NextResponse.json({
      success: true,
      stats: {
        activeTrips: activeTrips || 0,
        reassignmentLogs: reassignmentLogs || 0,
        tripHistory: tripHistory || 0,
        waitingFlags: waitingFlags || 0,
        total: (activeTrips || 0) + (reassignmentLogs || 0) + (tripHistory || 0) + (waitingFlags || 0),
      },
    });
  },
  {
    requiredRoles: ['admin'],
    schema: EmptySchema,
    rateLimit: RateLimits.READ,
  }
);
