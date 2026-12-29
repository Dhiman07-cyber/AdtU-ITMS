import { deleteExpiredNotifications } from '@/lib/notification-expiry';
import { withSecurity } from '@/lib/security/api-security';
import { verifyCronAuth } from '@/lib/security/cron-auth';
import { RateLimits } from '@/lib/security/rate-limiter';
import { NextRequest, NextResponse } from 'next/server';

/**
 * Cron endpoint for notification cleanup
 * Scheduled in vercel.json: "0 2 *\/3 * *" (Every 3 days at 02:00 UTC)
 */
export async function GET(request: NextRequest) {
  try {
    if (!verifyCronAuth(request)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    console.log('🕐 [CRON] Starting 3-day notification cleanup...');
    const startTime = Date.now();

    const result = await deleteExpiredNotifications();
    const duration = Date.now() - startTime;

    console.log(`🎉 [CRON] Cleanup completed in ${duration}ms (deleted ${result.deletedNotifications})`);

    return NextResponse.json({
      success: result.errors.length === 0,
      timestamp: new Date().toISOString(),
      duration_ms: duration,
      message: `Cleaned up ${result.deletedNotifications} expired notifications`,
      result,
    });
  } catch (error: any) {
    console.error('❌ Cron job error:', error);
    return NextResponse.json({ success: false, error: 'Cron job failed' }, { status: 500 });
  }
}

/**
 * Manual trigger endpoint (admin only)
 */
export const POST = withSecurity(
  async (_request, { auth }) => {
    console.log('🔄 Manual notification cleanup triggered by admin:', auth.uid);
    const result = await deleteExpiredNotifications();
    return NextResponse.json({
      success: result.errors.length === 0,
      message: 'Manual notification cleanup completed',
      result,
    });
  },
  {
    requiredRoles: ['admin'],
    rateLimit: RateLimits.UPDATE,
  }
);

