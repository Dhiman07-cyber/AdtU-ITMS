import { getById, invalidateStudentAssignmentCache, SeatReclaimRequiredError, update } from '@/domains/student';
import { isSeatReleaseAtSoftBlockEnabled } from '@/lib/config/capacity-flags';
import { CapacityFullError } from '@/lib/errors/sentinel-errors';
import { adminAuth } from '@/lib/firebase-admin';
import { withSecurity } from '@/lib/security/api-security';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { invalidateCachedRole } from '@/lib/security/role-cache';
import { UIDSchema, validateInput } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';
import { z } from 'zod';

const StudentStatusSchema = z.object({
  status: z.enum(['active', 'suspended', 'inactive', 'revoked', 'soft_blocked', 'expired']),
});

/**
 * PATCH /api/students/[id]/status
 * Update a student's active/suspended status (admin only)
 */
export const PATCH = withSecurity(
  async (request, { auth, body, requestId }) => {
    try {
      const permissionDenied = await requireModeratorPermission(auth, 'students', 'canRevoke', requestId);
      if (permissionDenied) return permissionDenied;

      const url = new URL(request.url);
      const pathParts = url.pathname.split('/');
      // /api/students/[id]/status -> pathParts[length - 2] is [id]
      const id = pathParts[pathParts.length - 2];

      const uidValidation = validateInput(UIDSchema, id);
      if (!uidValidation.success) {
        return NextResponse.json({ error: 'Invalid student ID' }, { status: 400 });
      }

      const bodyValidation = validateInput(StudentStatusSchema, body);
      if (!bodyValidation.success) {
        return NextResponse.json({ error: 'Invalid status provided' }, { status: 400 });
      }

      const existingStudent = await getById(id);
      if (!existingStudent) {
        return NextResponse.json({ error: 'Student not found' }, { status: 404 });
      }

      const { status } = body as { status: string };

      if (status === 'soft_blocked' && existingStudent.status === 'active') {
        const releaseSeat = isSeatReleaseAtSoftBlockEnabled();
        const nowIso = new Date().toISOString();
        const supabase = getSupabaseServer();
        const { data: rpcResult, error: rpcError } = await supabase.rpc('soft_block_student_with_seat_release', {
          p_student_uid: id,
          p_bus_id: releaseSeat ? (existingStudent.busId || (existingStudent as any).bus_id || null) : null,
          p_shift: existingStudent.shift || 'Morning',
          p_release_seat: releaseSeat,
          p_soft_blocked_at: nowIso,
          p_seat_released_at: nowIso,
          p_expected_soft_block: (existingStudent as any).softBlock || null,
          p_expected_valid_until: (existingStudent as any).validUntil || null,
        });
        if (rpcError || !rpcResult?.success) {
          return NextResponse.json(
            { error: rpcError?.message || rpcResult?.error || 'Failed to soft-block student' },
            { status: 409 }
          );
        }
        if (releaseSeat) {
          const { invalidateBusCache } = await import('@/domains/fleet');
          const { invalidateCapacityCache } = await import('@/domains/fleet/services/capacity-cache');
          invalidateBusCache();
          invalidateCapacityCache();
        }
      } else {
        await update(id, {
          status: status as any,
          updatedAt: new Date().toISOString(),
        });
        const { invalidateBusCache } = await import('@/domains/fleet');
        const { invalidateCapacityCache } = await import('@/domains/fleet/services/capacity-cache');
        invalidateBusCache();
        invalidateCapacityCache();
      }

      if (['suspended', 'revoked', 'inactive'].includes(status)) {
        await adminAuth.revokeRefreshTokens(existingStudent.uid || id).catch(() => {});
      }

      invalidateCachedRole(id);
      await invalidateStudentAssignmentCache(id).catch(() => {});

      console.log(`Student ${id} status updated to ${status} by admin ${auth.uid}`);

      return NextResponse.json({
        success: true,
        status,
        message: `Student status updated to ${status} successfully`,
      });
    } catch (error: any) {
      if (error instanceof SeatReclaimRequiredError || /seat reclaim/i.test(error?.message || '')) {
        return NextResponse.json(
          { error: 'This student’s seat was released. Reactivate via the renewal or seat allocation workflow.' },
          { status: 409 }
        );
      }
      if (error instanceof CapacityFullError) {
        return NextResponse.json(
          { error: 'The student’s assigned bus shift is full. Reassign or free a seat before reactivating.' },
          { status: 409 }
        );
      }
      console.error('Error updating student status:', error);
      return NextResponse.json(
        { error: 'Failed to update student status' },
        { status: 500 }
      );
    }
  },
  {
    requiredRoles: ['admin', 'moderator'],
  }
);
