import { transitionPickup } from '@/domains/gps/services/pickup-transition';
import { BLOCK_RETENTION_DAYS, getPickupBlockStatus } from '@/lib/pickup-blocks';
import { withSecurity } from '@/lib/security/api-security';
import {
  getModeratorPermissions,
  requireModeratorPermission,
} from '@/lib/security/moderator-permissions';
import { RateLimits } from '@/lib/security/rate-limiter';
import { getSupabaseServer } from '@/lib/supabase-server';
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
 * Lightweight read endpoint for the Fleet Map "Blocks" tab.
 * Returns driver-student pickup blocks from the last 7 days enriched with
 * student, driver, and bus display info. Does not expose pickup coordinates.
 */
export const GET = withSecurity(
  async (_request, { auth }) => {
    let canUnblock = auth.role === 'admin';
    if (auth.role === 'moderator') {
      const perms = await getModeratorPermissions(auth.uid);
      const canView = Boolean(
        perms.buses.canView || perms.drivers.canView || perms.drivers.canManagePickupBlocks
      );
      if (!canView) {
        return NextResponse.json({ error: 'Moderator permission not granted' }, { status: 403 });
      }
      canUnblock = Boolean(perms.drivers.canManagePickupBlocks);
    }

    const supabase = getSupabaseServer();
    const nowMs = Date.now();
    const sinceIso = new Date(nowMs - BLOCK_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();

    const { data: rawBlocks, error: blocksError } = await supabase
      .from('pickup_driver_blocks')
      .select('driver_uid, student_uid, active, reason, updated_by, updated_at, expires_at')
      .gte('updated_at', sinceIso)
      .order('updated_at', { ascending: false })
      .limit(100);

    if (blocksError) {
      return NextResponse.json({ error: 'Failed to load pickup blocks' }, { status: 500 });
    }

    const rows = rawBlocks || [];
    if (rows.length === 0) {
      return NextResponse.json({
        success: true,
        data: {
          blocks: [],
          canUnblock,
          retentionDays: BLOCK_RETENTION_DAYS,
        },
      });
    }

    const studentUids = Array.from(new Set(rows.map((b: any) => b.student_uid).filter(Boolean)));
    const driverUids = Array.from(new Set(rows.map((b: any) => b.driver_uid).filter(Boolean)));

    const [studentsRes, driversRes] = await Promise.all([
      studentUids.length > 0
        ? supabase.from('student_profiles').select('uid, full_name, enrollment_id').in('uid', studentUids)
        : Promise.resolve({ data: [] }),
      driverUids.length > 0
        ? supabase.from('driver_profiles').select('uid, full_name, bus_id, assigned_bus_id').in('uid', driverUids)
        : Promise.resolve({ data: [] }),
    ]);

    const studentNames = new Map<string, string>();
    for (const s of (studentsRes as any).data || []) {
      studentNames.set(s.uid, s.full_name || s.enrollment_id || s.uid);
    }

    const driverInfo = new Map<string, { name: string; busId: string | null }>();
    const busIds = new Set<string>();
    for (const d of (driversRes as any).data || []) {
      const busId = d.bus_id || d.assigned_bus_id || null;
      if (busId) busIds.add(busId);
      driverInfo.set(d.uid, { name: d.full_name || d.uid, busId });
    }

    const busNumbers = new Map<string, string>();
    if (busIds.size > 0) {
      const { data: busRows } = await supabase
        .from('buses')
        .select('id, bus_number')
        .in('id', Array.from(busIds));
      for (const b of busRows || []) {
        busNumbers.set(b.id, b.bus_number || b.id);
      }
    }

    const blocks = rows.map((b: any) => {
      const drv = driverInfo.get(b.driver_uid);
      const busId = drv?.busId || null;
      return {
        driver_uid: b.driver_uid,
        student_uid: b.student_uid,
        active: Boolean(b.active),
        reason: b.reason,
        updated_by: b.updated_by,
        updated_at: b.updated_at,
        expires_at: b.expires_at ?? null,
        status: getPickupBlockStatus(b, nowMs),
        studentName: studentNames.get(b.student_uid) || b.student_uid,
        driverName: drv?.name || b.driver_uid,
        busId,
        busNumber: busId ? busNumbers.get(busId) || busId : null,
      };
    });

    return NextResponse.json({
      success: true,
      data: {
        blocks,
        canUnblock,
        retentionDays: BLOCK_RETENTION_DAYS,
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
 * Allows Admin or a Moderator explicitly granted `drivers.canManagePickupBlocks`
 * to unblock a student or resolve a dispatch review flag.
 */
export const POST = withSecurity(
  async (_request, { auth, body, requestId }) => {
    const denied = await requireModeratorPermission(auth, 'drivers', 'canManagePickupBlocks', requestId);
    if (denied) return denied;

    const payload = body as z.infer<typeof DispatchActionSchema>;

    if (payload.action === 'unblock_student') {
      const { driverUid, studentUid, reason } = payload;
      const { data, error } = await getSupabaseServer().rpc('resolve_dispatch_pickup_block', {
        p_driver_uid: driverUid,
        p_student_uid: studentUid,
        p_actor: auth.uid,
        p_reason: reason,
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
      flagId,
      auth.uid,
      resolution === 'approve' ? 'approve_review' : 'dismiss_review',
      { reason }
    );
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({
      success: true,
      resolution: resolution === 'approve' ? 'approved' : 'dismissed',
      flagId,
    });
  },
  {
    requiredRoles: ['admin', 'moderator'],
    schema: DispatchActionSchema,
    rateLimit: RateLimits.CREATE,
    allowBodyToken: true,
  }
);
