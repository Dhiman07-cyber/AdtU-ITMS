import { getFeedbackById, updateFeedback } from '@/lib/feedback-utils';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { getUpdaterInfo } from '@/lib/utils/updatedBy';
import { NextRequest, NextResponse } from 'next/server';

/**
 * PATCH /api/feedback/:id/mark-read
 * Mark feedback as read (admin & active moderator only)
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'feedback-mark-read'), RateLimits.CREATE);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    const { id: feedbackId } = await params;
    if (!feedbackId || !/^[a-zA-Z0-9_-]{1,128}$/.test(feedbackId)) {
      return NextResponse.json({ error: 'Invalid feedback ID' }, { status: 400 });
    }

    const entry = await getFeedbackById(feedbackId);
    if (!entry) {
      return NextResponse.json({ error: 'Feedback not found' }, { status: 404 });
    }

    const updaterInfo = await getUpdaterInfo(auth.uid);
    const readByString = auth.role === 'admin'
      ? `${updaterInfo.name} (Admin)`
      : `${updaterInfo.name} ( ${updaterInfo.roleOrEmployeeId} )`;

    const updates = {
      read: true,
      read_at: new Date().toISOString(),
      read_by: readByString,
    };

    await updateFeedback(feedbackId, updates);

    return NextResponse.json({
      success: true,
      message: 'Feedback marked as read',
      feedback: { ...entry, ...updates },
    }, { headers: rl.headers });
  } catch (error: any) {
    console.error('❌ Error marking feedback as read:', error);
    return NextResponse.json({ error: 'Failed to mark feedback as read' }, { status: 500 });
  }
}
