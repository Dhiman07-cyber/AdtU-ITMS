import { getFeedbackById, updateFeedback } from '@/lib/feedback-utils';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { NextRequest, NextResponse } from 'next/server';

/**
 * PATCH /api/feedback/:id/mark-forwarded
 * Mark feedback as forwarded (admin & active moderator only)
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'feedback-mark-forwarded'), RateLimits.CREATE);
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

    await updateFeedback(feedbackId, { forwarded: true });

    return NextResponse.json({
      success: true,
      message: 'Feedback marked as forwarded',
    }, { headers: rl.headers });
  } catch (error: any) {
    console.error('❌ Error marking feedback as forwarded:', error);
    return NextResponse.json({ error: 'Failed to mark feedback as forwarded' }, { status: 500 });
  }
}
