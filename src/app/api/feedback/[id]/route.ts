import { deleteFeedback, getFeedbackById } from '@/lib/feedback-utils';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { NextRequest, NextResponse } from 'next/server';

/**
 * DELETE /api/feedback/:id
 * Delete feedback entry (admin only)
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await verifyApiAuth(request, ['admin']);
    if (!auth.authenticated) return auth.response;

    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'feedback-delete'), RateLimits.CREATE);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    const { id: feedbackId } = await params;
    if (!feedbackId || !/^[a-zA-Z0-9_-]{1,128}$/.test(feedbackId)) {
      return NextResponse.json({ error: 'Invalid feedback ID' }, { status: 400 });
    }

    const entryToDelete = await getFeedbackById(feedbackId);
    if (!entryToDelete) {
      return NextResponse.json({ error: 'Feedback not found' }, { status: 404 });
    }

    await deleteFeedback(feedbackId);

    return NextResponse.json({
      success: true,
      message: 'Feedback deleted successfully',
      deleted: entryToDelete,
    }, { headers: rl.headers });
  } catch (error: any) {
    console.error('❌ Error deleting feedback:', error);
    return NextResponse.json({ error: 'Failed to delete feedback' }, { status: 500 });
  }
}
