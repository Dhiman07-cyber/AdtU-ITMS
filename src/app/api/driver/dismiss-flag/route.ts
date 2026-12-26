import { transitionPickup } from '@/domains/gps/services/pickup-transition';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { MarkBoardedSchema } from '@/lib/security/validation-schemas';
import { NextResponse } from 'next/server';

export const POST = withSecurity(
  async (_request, { auth, body }) => {
    const { flagId } = body as { flagId: string };
    const result = await transitionPickup(flagId, auth.uid, 'dismiss');
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status });

    return NextResponse.json({
      success: true,
      message: result.changed ? 'Pickup request dismissed' : 'Pickup request already dismissed',
      data: { flagId, studentUid: result.flag.student_uid },
    });
  },
  {
    requiredRoles: ['driver'],
    schema: MarkBoardedSchema,
    rateLimit: RateLimits.CREATE,
    allowBodyToken: true,
  },
);
