import { createAuditEvent, SYSTEM_ACTOR } from '@/domains/audit';
import { verifyCronAuth } from '@/lib/security/cron-auth';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextRequest, NextResponse } from 'next/server';

/**
 * Daily Bounded Retention Cleanup Cron (/api/cron/retention-cleanup)
 *
 * Uses existing Vercel Cron (no pg_cron required).
 * Calls public.run_retention_cleanup_batch(500) to prune ONLY expired/terminal
 * records using table-specific retention windows, plus cleans abandoned unauth_users
 * (45+ days inactive with zero active/pending applications or payments).
 *
 * NEVER deletes payments, committed applications/policies, active trips, or pending work.
 * Logs an audit_event ONLY when rows were actually deleted or an error occurred.
 */
export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const startMs = Date.now();
  try {
    const supabase = getSupabaseServer();
    const { data, error } = await (supabase.rpc as any)('run_retention_cleanup_batch', {
      p_batch_limit: 500,
    });
    if (error) {
      throw new Error(`run_retention_cleanup_batch failed: ${error.message}`);
    }

    const summary = (data || {}) as Record<string, number>;
    const totalDeleted = Object.values(summary).reduce(
      (sum, v) => sum + (typeof v === 'number' && Number.isFinite(v) ? v : 0),
      0,
    );

    // Also run existing abandoned unauth_users cleanup safely (internal POST handler).
    let unauthDeleted = 0;
    let unauthError: string | null = null;
    try {
      const cronSecret = process.env.CRON_SECRET;
      if (cronSecret) {
        const origin = new URL(request.url).origin;
        const res = await fetch(`${origin}/api/unauth-users/cleanup`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${cronSecret}` },
        });
        if (res.ok) {
          const body = await res.json().catch(() => ({}));
          unauthDeleted = Number(body?.deletedCount || 0);
        } else {
          unauthError = `HTTP ${res.status}`;
        }
      }
    } catch (err: any) {
      unauthError = err?.message || 'unauth_cleanup_error';
    }

    if (totalDeleted > 0 || unauthDeleted > 0 || unauthError) {
      await createAuditEvent({
        category: 'system',
        action: 'retention_cleanup_completed',
        summary: `Retention cleanup purged ${totalDeleted + unauthDeleted} expired record(s)`,
        severity: unauthError ? 'medium' : 'low',
        actor_id: SYSTEM_ACTOR.id,
        actor_name: SYSTEM_ACTOR.name,
        actor_role: SYSTEM_ACTOR.role,
        target_type: 'cron',
        target_id: 'cron:retention-cleanup',
        target_name: 'Retention Cleanup',
        metadata: {
          deleted: summary,
          totalDeleted,
          unauthDeleted,
          unauthError,
          durationMs: Date.now() - startMs,
        },
      });
    }

    return NextResponse.json({
      success: true,
      deleted: summary,
      totalDeleted,
      unauthDeleted,
      unauthError,
      durationMs: Date.now() - startMs,
    });
  } catch (error: any) {
    console.error('[cron/retention-cleanup] Failed:', error);
    await createAuditEvent({
      category: 'system',
      action: 'retention_cleanup_failed',
      summary: 'Retention cleanup failed',
      severity: 'high',
      actor_id: SYSTEM_ACTOR.id,
      actor_name: SYSTEM_ACTOR.name,
      actor_role: SYSTEM_ACTOR.role,
      target_type: 'cron',
      target_id: 'cron:retention-cleanup',
      target_name: 'Retention Cleanup',
      metadata: { error: error?.message || 'unknown_error' },
    }).catch(() => undefined);

    return NextResponse.json({ success: false, error: 'Retention cleanup failed' }, { status: 500 });
  }
}
