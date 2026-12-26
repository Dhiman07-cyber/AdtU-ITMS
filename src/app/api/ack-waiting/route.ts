import { transitionPickup } from '@/domains/gps/services/pickup-transition';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { AckWaitingSchema } from '@/lib/security/validation-schemas';
import { NextResponse } from 'next/server';

export const POST = withSecurity(
  async (_request, { auth, body, requestId }) => {
    const { waitingFlagId } = body as { waitingFlagId: string };
    const result = await transitionPickup(waitingFlagId, auth.uid, 'acknowledge');
    if ('error' in result) {
      return NextResponse.json({ success: false, error: result.error, requestId }, { status: result.status });
    }
    return NextResponse.json({
      success: true,
      message: result.changed ? 'Waiting flag acknowledged successfully' : 'Waiting flag already acknowledged',
      requestId,
    });
  },
  {
    requiredRoles: ['driver'],
    schema: AckWaitingSchema,
    rateLimit: RateLimits.CREATE,
  },
);
