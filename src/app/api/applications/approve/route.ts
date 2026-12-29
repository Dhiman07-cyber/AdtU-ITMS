import { approve, getById as getApplicationById } from '@/domains/application';
import { withSecurity } from '@/lib/security/api-security';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { RateLimits } from '@/lib/security/rate-limiter';
import { safeErrorMessage } from '@/lib/security/safe-error';
import { getUpdaterInfo } from '@/lib/utils/updatedBy';
import { NextResponse } from 'next/server';

export const POST = withSecurity(
  async (request, { auth, body, requestId }) => {
    try {
      const { applicationId, notes, overrideBusId, sessionStartYear, sessionEndYear, queueForSeat } = (body || {}) as any;
      if (!applicationId) return NextResponse.json({ error: 'Application ID required', requestId }, { status: 400 });

      const updaterInfo = await getUpdaterInfo(auth.uid);
      const actorAuth = {
        uid: auth.uid,
        email: auth.email || '',
        role: auth.role,
        name: updaterInfo.name || auth.name,
      };

      const permissionDenied = await requireModeratorPermission(
        actorAuth,
        'applications',
        'canApprove',
        requestId
      );
      if (permissionDenied) return permissionDenied;

      // SECURITY: Prevent bypassing renewal-specific payment permissions via fresh application route
      const targetApp = await getApplicationById(String(applicationId));
      if (targetApp) {
        const isRenewal = targetApp.applicationType === 'renewal' || targetApp.applicationType === 'renewal_after_soft_block';
        if (isRenewal) {
          return NextResponse.json(
            { error: 'Renewal applications must be approved via /api/renewal-requests/approve-v2', requestId },
            { status: 400 }
          );
        }
        const fd = (targetApp.formData || {}) as Record<string, any>;
        const payMode = String(fd?.paymentInfo?.paymentMode || fd?.paymentMode || '').toLowerCase();
        if (payMode === 'offline' && auth.role === 'moderator') {
          const offlineDenied = await requireModeratorPermission(
            actorAuth,
            'payments',
            'canApproveOfflinePayment',
            requestId
          );
          if (offlineDenied) return offlineDenied;
        }
      }

      // SECURITY: Restrict bus/session overrides strictly to admins (prevents moderator validity tampering)
      const isAdmin = auth.role === 'admin';
      const result = await approve(
        applicationId,
        {
          uid: auth.uid,
          name: updaterInfo.name || auth.name || 'Admin',
          role: auth.role,
        },
        notes,
        {
          busId: isAdmin ? overrideBusId : undefined,
          startYear: isAdmin && sessionStartYear ? Number(sessionStartYear) : undefined,
          endYear: isAdmin && sessionEndYear ? Number(sessionEndYear) : undefined,
          queueForSeat: Boolean(queueForSeat),
        }
      );

      if (!result.success) {
        return NextResponse.json(
          { error: result.error, needsCapacityReview: result.needsCapacityReview, requestId },
          { status: result.status || 500 }
        );
      }

      return NextResponse.json({
        success: true,
        message: result.queuedForSeat ? 'Application queued for seat allocation' : 'Application approved successfully',
        studentUid: result.studentUid,
        queuedForSeat: result.queuedForSeat,
        requestId,
      });
    } catch (error: any) {
      console.error('Approval error:', error);
      return NextResponse.json({ error: safeErrorMessage(error, 'Failed to approve application'), requestId }, { status: 500 });
    }
  },
  {
    requiredRoles: ['admin', 'moderator'],
    rateLimit: RateLimits.UPDATE,
  }
);
