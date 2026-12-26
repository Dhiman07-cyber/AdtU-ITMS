import { verifyCronAuth } from '@/lib/security/cron-auth';
import { dispatchDueBusFeeNotifications } from '@/lib/bus-fee-service';
import { dispatchDueAcademicPolicyNotifications } from '@/domains/calendar/services/academic-policy.service';
import { NextRequest, NextResponse } from 'next/server';

/**
 * Cron endpoint: /api/cron/config-activation
 * Promotes matured scheduled bus fee & academic policy revisions,
 * prunes excess backups beyond Active + 2 Backups, syncs deadline config,
 * and dispatches one-time notifications ONLY after effective_from arrives.
 */
export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const [feeNotificationsSent, policyNotificationsSent] = await Promise.all([
      dispatchDueBusFeeNotifications(),
      dispatchDueAcademicPolicyNotifications(),
    ]);

    return NextResponse.json({
      success: true,
      feeNotificationsSent,
      policyNotificationsSent,
      ranAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error('[cron/config-activation] Failed:', error);
    return NextResponse.json({ success: false, error: 'Config activation cron failed' }, { status: 500 });
  }
}
