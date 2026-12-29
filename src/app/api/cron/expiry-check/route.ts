import { verifyCronAuth } from '@/lib/security/cron-auth';
import { checkAndNotifyExpiringStudents, sendMidJuneReminder } from '@/lib/expiry-check';
import { NextRequest, NextResponse } from 'next/server';

/**
 * Cron endpoint for expiry checks
 * 
 * This should be called by a cron service (e.g., Vercel Cron, Cloud Scheduler)
 * Schedule:
 * - June 1st: Main expiry check
 * - June 15th: Mid-month reminder
 * 
 * Security: Add authorization header check in production
 */
export async function GET(request: NextRequest) {
  try {
    if (!verifyCronAuth(request)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Check query params for which check to run
    const searchParams = request.nextUrl.searchParams;
    const checkType = searchParams.get('type') || 'main';

    let result;

    if (checkType === 'mid-june') {
      console.log('🔄 Running mid-June reminder check...');
      result = await sendMidJuneReminder();
    } else {
      console.log('🔄 Running main expiry check...');
      result = await checkAndNotifyExpiringStudents();
    }

    return NextResponse.json({
      success: true,
      message: 'Expiry check completed',
      result
    });
  } catch (error: any) {
    console.error('❌ Cron job error:', error);
    return NextResponse.json(
      {
        success: false,
        error: 'Expiry check failed'
      },
      { status: 500 }
    );
  }
}

/**
 * Manual trigger endpoint (for testing)
 */
export async function POST(request: NextRequest) {
  try {
    const { verifyApiAuth } = await import('@/lib/security/api-auth');
    const auth = await verifyApiAuth(request, ['admin']);
    if (!auth.authenticated) return auth.response;

    const { applyRateLimit, createRateLimitId, RateLimits } = await import('@/lib/security/rate-limiter');
    const rl = await applyRateLimit(createRateLimitId(auth.uid, 'cron:expiry-check-manual'), RateLimits.CREATE);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
    }

    const checkType = request.nextUrl.searchParams.get('type') || 'main';
    console.log(`🔄 Manual expiry check (${checkType}) triggered by admin:`, auth.uid);

    const result = checkType === 'mid-june'
      ? await sendMidJuneReminder()
      : await checkAndNotifyExpiringStudents();

    return NextResponse.json({
      success: true,
      message: 'Manual expiry check completed',
      result
    });
  } catch (error: any) {
    console.error('❌ Manual trigger error:', error);
    return NextResponse.json(
      {
        success: false,
        error: 'Manual trigger failed'
      },
      { status: 500 }
    );
  }
}

