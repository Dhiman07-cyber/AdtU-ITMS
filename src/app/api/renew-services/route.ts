import { getUserById } from '@/domains/identity';
import { adminAuth } from '@/lib/firebase-admin';
import { NextRequest, NextResponse } from 'next/server';

/**
 * Legacy bulk renewal endpoint. Kept as an authenticated tombstone so old
 * clients receive a stable response instead of reaching a ledgerless path.
 */
export async function POST(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  let decodedToken;
  try {
    decodedToken = await adminAuth.verifyIdToken(authHeader.substring(7));
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid token' }, { status: 401 });
  }

  const user = await getUserById(decodedToken.uid);
  if (!user) return NextResponse.json({ success: false, error: 'User not found' }, { status: 404 });
  if (!['admin', 'moderator'].includes(user.role)) {
    return NextResponse.json({ success: false, error: 'Forbidden: Insufficient permissions' }, { status: 403 });
  }
  if (user.role === 'moderator') {
    const { requireModeratorPermission } = await import('@/lib/security/moderator-permissions');
    const permissionDenied = await requireModeratorPermission(
      { uid: decodedToken.uid, email: decodedToken.email || '', role: 'moderator', name: user.fullName || '' },
      'students',
      'canEdit'
    );
    if (permissionDenied) return permissionDenied;
  }

  return NextResponse.json({
    success: false,
    error: 'Legacy bulk renewal is disabled. Use the ledger-backed renewal request flow.',
    code: 'LEGACY_ENDPOINT_DISABLED',
  }, { status: 410 });
}
