import { getUserById } from '@/domains/identity';
import { deleteUserAndData } from '@/lib/cleanup-helpers';
import { withSecurity } from '@/lib/security/api-security';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { UidOnlySchema } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextResponse } from 'next/server';

export const DELETE = withSecurity(
  async (request, { auth, body, requestId }) => {
    try {
      const { uid } = body as { uid: string };

      const targetUser = await getUserById(uid);
      if (!targetUser) {
        return NextResponse.json({ success: false, error: 'User not found' }, { status: 404 });
      }

      if (targetUser.role === 'admin') {
        return NextResponse.json({ success: false, error: 'Cannot delete admin users' }, { status: 403 });
      }

      if (auth.role === 'moderator') {
        if (targetUser.role !== 'student') {
          return NextResponse.json({ success: false, error: 'Moderators can only delete student accounts' }, { status: 403 });
        }
        const permissionDenied = await requireModeratorPermission(auth, 'students', 'canDelete');
        if (permissionDenied) return permissionDenied;
      }

      const userType = targetUser.role as 'student' | 'driver' | 'moderator';
      let result = await deleteUserAndData(uid, userType);

      // In development only, allow admins to delete an active student directly
      // by atomically releasing their bus seat and soft-blocking first (never double-decrementing).
      if (
        !result.success &&
        process.env.NODE_ENV !== 'production' &&
        auth.role === 'admin' &&
        userType === 'student' &&
        result.error?.includes('active transport status')
      ) {
        const db = getSupabaseServer();
        const { data: student } = await db
          .from('student_profiles')
          .select('bus_id, shift, status, soft_block, valid_until, seat_released_at')
          .eq('uid', uid)
          .maybeSingle();

        if (student && student.status === 'active') {
          const nowIso = new Date().toISOString();
          const releaseSeat = !!student.bus_id && !student.seat_released_at;
          const { data: sbResult, error: sbError } = await db.rpc('soft_block_student_with_seat_release', {
            p_student_uid: uid,
            p_bus_id: releaseSeat ? student.bus_id : null,
            p_shift: student.shift || 'Morning',
            p_release_seat: releaseSeat,
            p_soft_blocked_at: nowIso,
            p_seat_released_at: nowIso,
            p_expected_soft_block: student.soft_block || null,
            p_expected_valid_until: student.valid_until || null,
          });

          if (!sbError && sbResult?.success) {
            result = await deleteUserAndData(uid, userType);
          }
        }
      }

      if (!result.success) {
        const isPrecondition = result.error?.startsWith('Cannot delete');
        return NextResponse.json(
          { success: false, error: result.error || 'Failed to delete user' },
          { status: isPrecondition ? 409 : 500 }
        );
      }

      return NextResponse.json({ success: true, message: 'User and all associated data deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting user:', error);
      return NextResponse.json({ success: false, error: 'Failed to delete user' }, { status: 500 });
    }
  },
  {
    requiredRoles: ['admin', 'moderator'],
    schema: UidOnlySchema,
  }
);
