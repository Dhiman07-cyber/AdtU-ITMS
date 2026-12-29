import { approveUnauth, getById as getApplicationById } from '@/domains/application';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { RateLimits, applyRateLimit, createRateLimitId } from '@/lib/security/rate-limiter';
import { safeErrorMessage } from '@/lib/security/safe-error';
import { getUpdaterInfo } from '@/lib/utils/updatedBy';
import { NextRequest,NextResponse } from 'next/server';

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === 'object' ? value as JsonRecord : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export async function POST(request: NextRequest) {
  try {
    const auth = await verifyApiAuth(request, ['admin', 'moderator']);
    if (!auth.authenticated) return auth.response;

    const rateLimitId = createRateLimitId(auth.uid, 'app:approve-unauth');
    const rateCheck = await applyRateLimit(rateLimitId, RateLimits.UPDATE);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Too many requests. Please wait before approving again.' },
        {
          status: 429,
          headers: { ...rateCheck.headers, 'Retry-After': String(Math.ceil(rateCheck.resetIn / 1000)) },
        }
      );
    }

    const moderatorUid = auth.uid;
    const body = asRecord(await request.json());
    const applicationId = asString(body.applicationId || body.studentUid);

    if (!applicationId) {
      return NextResponse.json({ error: 'Missing application ID' }, { status: 400 });
    }

    const updaterInfo = await getUpdaterInfo(moderatorUid);
    const actorAuth = {
      uid: moderatorUid,
      email: auth.email || '',
      role: auth.role,
      name: updaterInfo.name || auth.name,
    };

    const permissionDenied = await requireModeratorPermission(
      actorAuth,
      'applications',
      'canApprove'
    );
    if (permissionDenied) return permissionDenied;

    // SECURITY: Block renewal bypass & require offline payment approval perm for offline fresh apps
    const targetApp = await getApplicationById(applicationId);
    if (targetApp) {
      const isRenewal = targetApp.applicationType === 'renewal' || targetApp.applicationType === 'renewal_after_soft_block';
      if (isRenewal) {
        return NextResponse.json(
          { error: 'Renewal applications must be approved via /api/renewal-requests/approve-v2' },
          { status: 400 }
        );
      }
      const fd = (targetApp.formData || {}) as Record<string, any>;
      const payMode = String(fd?.paymentInfo?.paymentMode || fd?.paymentMode || '').toLowerCase();
      if (payMode === 'offline' && auth.role === 'moderator') {
        const offlineDenied = await requireModeratorPermission(actorAuth, 'payments', 'canApproveOfflinePayment');
        if (offlineDenied) return offlineDenied;
      }
    }

    // SECURITY: Restrict bus/session overrides strictly to admins
    const isAdmin = auth.role === 'admin';
    const result = await approveUnauth(
      applicationId,
      {
        uid: moderatorUid,
        name: updaterInfo.name || auth.name || 'Approver',
        role: auth.role,
      },
      {
        busId: isAdmin && body.overrideBusId ? asString(body.overrideBusId) : undefined,
        startYear: isAdmin && body.sessionStartYear ? Number(body.sessionStartYear) : undefined,
        endYear: isAdmin && body.sessionEndYear ? Number(body.sessionEndYear) : undefined,
        queueForSeat: Boolean(body.queueForSeat),
      }
    );

    if (!result.success) {
      return NextResponse.json(
        { error: result.error, needsCapacityReview: result.needsCapacityReview },
        { status: result.status || 500 }
      );
    }

    return NextResponse.json({
      success: true,
      message: result.queuedForSeat ? 'Application queued for seat allocation' : 'Application approved successfully',
      studentUid: result.studentUid,
      queuedForSeat: result.queuedForSeat,
    });
  } catch (error) {
    console.error('Error approving application:', error);
    return NextResponse.json(
      { error: safeErrorMessage(error, 'Failed to approve application') },
      { status: 500 }
    );
  }
}
