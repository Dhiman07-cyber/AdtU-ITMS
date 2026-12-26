import { transitionPickup } from '@/domains/gps/services/pickup-transition';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { getSupabaseServer } from '@/lib/supabase-server';
import { isWaitingFlagExpired } from '@/lib/waiting-flag-helpers';
import { NextResponse } from 'next/server';
import { z } from 'zod';

const DispatchActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('resolve_flag'),
    flagId: z.string().uuid(),
    resolution: z.enum(['dismiss', 'approve']),
    reason: z.string().trim().max(500).optional(),
  }),
  z.object({
    action: z.literal('unblock_student'),
    driverUid: z.string().min(1).max(128),
    studentUid: z.string().min(1).max(128),
    reason: z.string().trim().min(1).max(500).default('Unblocked via dispatch oversight'),
  }),
]);

/**
 * GET /api/dispatch/pickup-review
 *
 * Authorized administrative/moderator oversight endpoint for dispatch_review
 * pickup requests, active driver-student blocks, and block audit history.
 * Does not expose sensitive pickup coordinates.
 */
export const GET = withSecurity(
  async () => {
    const supabase = getSupabaseServer();

    const [flagsRes, blocksRes, auditRes] = await Promise.all([
      supabase
        .from('waiting_flags')
        .select('id, student_uid, student_name, bus_id, route_id, trip_id, status, created_at, expires_at, dispatch_review')
        .eq('dispatch_review', true)
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('pickup_driver_blocks')
        .select('driver_uid, student_uid, active, reason, updated_by, updated_at')
        .eq('active', true)
        .order('updated_at', { ascending: false })
        .limit(100),
      supabase
        .from('pickup_block_audit')
        .select('id, driver_uid, student_uid, actor_uid, action, reason, created_at')
        .order('created_at', { ascending: false })
        .limit(100),
    ]);

    if (flagsRes.error || blocksRes.error || auditRes.error) {
      return NextResponse.json({ error: 'Failed to load dispatch pickup review data' }, { status: 500 });
    }

    const uids = Array.from(
      new Set([
        ...(blocksRes.data || []).flatMap((b: any) => [b.driver_uid, b.student_uid]),
        ...(auditRes.data || []).flatMap((a: any) => [a.driver_uid, a.student_uid, a.actor_uid]),
      ].filter(Boolean))
    );

    const userNames = new Map<string, string>();
    if (uids.length > 0) {
      const { data: users } = await supabase
        .from('users')
        .select('uid, name, email, role')
        .in('uid', uids);
      for (const u of users || []) {
        userNames.set(u.uid, u.name || u.email || u.uid);
      }
    }

    const activeReviewFlags = (flagsRes.data || []).filter(
      (f: any) => ['raised', 'waiting', 'acknowledged'].includes(f.status) && !isWaitingFlagExpired(f)
    );

    return NextResponse.json({
      success: true,
      data: {
        reviewFlags: activeReviewFlags,
        activeBlocks: (blocksRes.data || []).map((b: any) => ({
          ...b,
          driverName: userNames.get(b.driver_uid) || b.driver_uid,
          studentName: userNames.get(b.student_uid) || b.student_uid,
        })),
        auditHistory: (auditRes.data || []).map((a: any) => ({
          ...a,
          driverName: userNames.get(a.driver_uid) || a.driver_uid,
          studentName: userNames.get(a.student_uid) || a.student_uid,
          actorName: userNames.get(a.actor_uid) || a.actor_uid,
        })),
      },
    });
  },
  {
    requiredRoles: ['admin', 'moderator'],
    rateLimit: RateLimits.READ,
  }
);

/**
 * POST /api/dispatch/pickup-review
 *
 * Allows Admin or Moderator dispatch oversight to dismiss or approve a
 * dispatch_review request, or unblock a driver-student block with full auditability.
 */
export const POST = withSecurity(
  async (_request, { auth, body }) => {
    const payload = body as z.infer<typeof DispatchActionSchema>;

    if (payload.action === 'unblock_student') {
      const { driverUid, studentUid, reason } = payload;
      const { data, error } = await getSupabaseServer().rpc('resolve_dispatch_pickup_block', {
        p_driver_uid: driverUid, p_student_uid: studentUid, p_actor: auth.uid, p_reason: reason,
      });
      if (data?.error === 'FORBIDDEN') {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }
      if (error || data?.success !== true || typeof data.changed !== 'boolean') {
        return NextResponse.json({ error: 'Failed to unblock student' }, { status: 503 });
      }

      return NextResponse.json({
        success: true,
        unblocked: data.changed,
      });
    }

    const { flagId, resolution, reason } = payload;
    const result = await transitionPickup(
      flagId, auth.uid, resolution === 'approve' ? 'approve_review' : 'dismiss_review', { reason },
    );
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ success: true, resolution: resolution === 'approve' ? 'approved' : 'dismissed', flagId });

  },
  {
    requiredRoles: ['admin', 'moderator'],
    schema: DispatchActionSchema,
    rateLimit: RateLimits.CREATE,
    allowBodyToken: true,
  }
);
