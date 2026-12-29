import { createAuditEvent } from '@/domains/audit';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import {
  activateSingleApplication,
  activateUpcomingSessionApplications,
} from '@/lib/services/session-activation.service';
import { NextResponse } from 'next/server';
import { z } from 'zod';

const RunSessionActivationSchema = z.object({
  applicationId: z.string().trim().min(1).max(128).optional(),
}).optional();

/**
 * Admin manual trigger for the canonical session-activation service.
 * M5 FIX: Uses withSecurity (proper 401 on invalid/expired JWT, CSRF origin check, rate limit).
 */
export const POST = withSecurity(
  async (_request, { auth, body }) => {
    try {
      const parsed = (body || {}) as { applicationId?: string };
      const applicationId = typeof parsed.applicationId === 'string' && parsed.applicationId.trim()
        ? parsed.applicationId.trim()
        : undefined;

      const summary = applicationId
        ? await activateSingleApplication(applicationId, 'admin')
        : await activateUpcomingSessionApplications({ trigger: 'admin' });

      void createAuditEvent({
        action: 'admin_session_activation_triggered',
        actor_id: auth.uid,
        actor_name: auth.name || auth.email || 'Admin',
        actor_role: 'admin',
        target_id: applicationId || 'admin:run-session-activation',
        target_type: 'admin_action',
        target_name: applicationId || 'Bulk Session Activation',
        category: 'system',
        summary: 'Admin triggered session activation',
        severity: 'medium',
        metadata: { reason: 'manual_trigger', ...summary },
      });

      return NextResponse.json({ success: true, summary });
    } catch (error: any) {
      console.error('❌ Manual session activation error:', error);
      return NextResponse.json({ error: 'Session activation failed' }, { status: 500 });
    }
  },
  {
    requiredRoles: ['admin'],
    schema: RunSessionActivationSchema,
    rateLimit: RateLimits.CREATE,
  }
);
