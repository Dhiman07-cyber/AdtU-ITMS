import { getById as getApplicationById, rejectUnauth } from '@/domains/application';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { getUpdaterInfo } from '@/lib/utils/updatedBy';
import { NextResponse } from 'next/server';

function getRequestOrigin(request: Request): string | undefined {
  const originHeader = request.headers.get('origin');
  if (originHeader) return originHeader;
  const forwardedHost = request.headers.get('x-forwarded-host');
  if (forwardedHost) {
    const proto = request.headers.get('x-forwarded-proto') || 'https';
    return `${proto}://${forwardedHost.split(',')[0].trim()}`;
  }
  try {
    return new URL(request.url).origin;
  } catch {
    return undefined;
  }
}

export const POST = withSecurity(
  async (request, { auth, body }) => {
    const moderatorUid = auth.uid;

    const parsedBody = (body || {}) as Record<string, any>;
    const applicationId = parsedBody.applicationId || parsedBody.studentUid;
    const reason = parsedBody.reason || 'Application rejected by moderator';

    if (!applicationId) {
      return NextResponse.json({ error: 'Missing required field: applicationId' }, { status: 400 });
    }

    const updaterInfo = await getUpdaterInfo(moderatorUid);

    const permissionDenied = await requireModeratorPermission(
      {
        uid: moderatorUid,
        email: auth.email || '',
        role: auth.role,
        name: updaterInfo.name,
      },
      'applications',
      'canReject'
    );
    if (permissionDenied) return permissionDenied;

    // SECURITY: Prevent bypassing renewal payment rejection permissions via fresh application route
    const targetApp = await getApplicationById(String(applicationId));
    if (targetApp && (targetApp.applicationType === 'renewal' || targetApp.applicationType === 'renewal_after_soft_block')) {
      return NextResponse.json(
        { error: 'Renewal applications must be rejected via /api/renewal-requests/reject' },
        { status: 400 }
      );
    }

    const result = await rejectUnauth(
      applicationId,
      {
        uid: moderatorUid,
        name: updaterInfo.name || 'Moderator',
        role: auth.role,
      },
      reason,
      { appBaseUrl: getRequestOrigin(request) }
    );

    if (!result.success) {
      return NextResponse.json({ error: result.error }, { status: result.status || 500 });
    }

    return NextResponse.json({ success: true, message: 'Application rejected' });
  },
  {
    requiredRoles: ['admin', 'moderator'],
    rateLimit: RateLimits.WRITE,
  }
);
