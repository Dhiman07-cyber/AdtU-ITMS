import { emitEvent } from '@/domains/realtime/event-emitter';
import {
  ALLOWED_BLOCK_DURATION_HOURS,
  DEFAULT_BLOCK_DURATION_HOURS,
  isPickupBlockActive,
} from '@/lib/pickup-blocks';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { invalidateBusTripSnapshot } from '@/lib/services/trip-snapshot-cache';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';
import { z } from 'zod';

const BlockPostSchema = z.object({
  studentUid: z.string().min(1).max(128),
  reason: z.string().trim().min(1).max(500).default('Blocked by driver from pickup queue'),
  durationHours: z
    .number()
    .int()
    .refine((v) => ALLOWED_BLOCK_DURATION_HOURS.has(v), {
      message: 'Invalid block duration',
    })
    .default(DEFAULT_BLOCK_DURATION_HOURS),
});

const BlockDeleteSchema = z.object({
  studentUid: z.string().min(1).max(128),
  reason: z.string().trim().min(1).max(500).optional(),
});

export const GET = withSecurity(
  async (_request, { auth }) => {
    const supabase = getSupabaseServer();
    const { data: blocks, error } = await supabase
      .from('pickup_driver_blocks')
      .select('driver_uid, student_uid, active, reason, updated_by, updated_at, expires_at')
      .eq('driver_uid', auth.uid)
      .eq('active', true)
      .order('updated_at', { ascending: false });

    if (error) {
      return NextResponse.json({ error: 'Failed to load blocked students' }, { status: 500 });
    }

    const nowMs = Date.now();
    const activeBlocks = (blocks || []).filter((b: any) => isPickupBlockActive(b, nowMs));
    const uids = activeBlocks.map((b: any) => b.student_uid);
    const nameByUid = new Map<string, string>();
    if (uids.length > 0) {
      const { data: students } = await supabase
        .from('student_profiles')
        .select('uid, full_name, enrollment_id')
        .in('uid', uids);
      for (const s of students || []) {
        nameByUid.set(s.uid, s.full_name || s.enrollment_id || s.uid);
      }
    }

    return NextResponse.json({
      success: true,
      blocks: activeBlocks.map((b: any) => ({
        ...b,
        studentName: nameByUid.get(b.student_uid) || b.student_uid,
      })),
    });
  },
  {
    requiredRoles: ['driver'],
    rateLimit: RateLimits.READ,
  }
);

export const POST = withSecurity(
  async (_request, { auth, body }) => {
    const { studentUid, reason, durationHours } = body as z.infer<typeof BlockPostSchema>;
    const { data, error } = await getSupabaseServer().rpc('mutate_driver_pickup_block', {
      p_driver_uid: auth.uid,
      p_student_uid: studentUid,
      p_action: 'block',
      p_reason: reason,
      p_duration_hours: durationHours,
    });
    if (data?.error === 'NOT_FOUND') return NextResponse.json({ error: 'Student not found' }, { status: 404 });
    if (data?.error === 'INVALID_DURATION' || data?.error === 'INVALID_ACTION') {
      return NextResponse.json({ error: 'Invalid block request' }, { status: 400 });
    }
    if (data?.error === 'FORBIDDEN') {
      return NextResponse.json({ error: 'Forbidden: Student is outside your pickup assignment' }, { status: 403 });
    }
    if (error || data?.success !== true || !data.block || !Array.isArray(data.movedFlags)) {
      return NextResponse.json({ error: 'Failed to block student from pickup queue' }, { status: 503 });
    }

    await Promise.allSettled(data.movedFlags.flatMap((flag: {
      id: string; bus_id: string; trip_id: string; student_uid: string;
    }) => {
      invalidateBusTripSnapshot(flag.bus_id);
      const removal = { flagId: flag.id, busId: flag.bus_id, tripId: flag.trip_id, studentUid, reason: 'blocked_for_review' };
      return [
        emitEvent(`waiting_flags_${flag.bus_id}`, 'waiting_flag_removed', removal),
        emitEvent('pickup_dispatch', 'waiting_flag_created', flag),
      ];
    }));
    return NextResponse.json({ success: true, block: data.block });
  },
  {
    requiredRoles: ['driver'],
    schema: BlockPostSchema,
    rateLimit: RateLimits.CREATE,
    allowBodyToken: true,
  }
);

export const DELETE = withSecurity(
  async (_request, { auth, body }) => {
    const { studentUid, reason } = body as z.infer<typeof BlockDeleteSchema>;
    const { data, error } = await getSupabaseServer().rpc('mutate_driver_pickup_block', {
      p_driver_uid: auth.uid,
      p_student_uid: studentUid,
      p_action: 'unblock',
      p_reason: reason ?? null,
    });
    if (data?.error === 'FORBIDDEN') return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    if (error || data?.success !== true || typeof data.changed !== 'boolean') {
      return NextResponse.json({ error: 'Failed to unblock student' }, { status: 503 });
    }
    return NextResponse.json({ success: true, unblocked: data.changed });
  },
  {
    requiredRoles: ['driver'],
    schema: BlockDeleteSchema,
    rateLimit: RateLimits.CREATE,
    allowBodyToken: true,
  }
);
