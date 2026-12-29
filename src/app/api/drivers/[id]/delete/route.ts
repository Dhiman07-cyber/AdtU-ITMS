import { deleteUserAndData } from '@/lib/cleanup-helpers';
import { clearDriverDisplayCache } from '@/lib/services/driver-display-cache';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { invalidateDriverStatusCache } from '@/lib/security/driver-status';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { NextResponse } from 'next/server';

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const permissionDenied = await requireModeratorPermission(auth, 'drivers', 'canDelete');
    if (permissionDenied) return permissionDenied;

    const { id } = await params;

    const result = await deleteUserAndData(id, 'driver');
    invalidateDriverStatusCache(id);
    clearDriverDisplayCache();

    if (!result.success) {
      const isConflict = Boolean(result.error && /active trip/i.test(result.error));
      const isNotFound = result.error === 'User not found';
      return NextResponse.json(
        { error: isConflict || isNotFound ? result.error : 'Failed to delete driver' },
        { status: isNotFound ? 404 : isConflict ? 409 : 500 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Driver deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting driver:', error);
    return NextResponse.json({ error: 'Failed to delete driver' }, { status: 500 });
  }
}
