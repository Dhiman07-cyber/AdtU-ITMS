import { ESCALATION_MATRIX, incidentManager } from '@/lib/observability/sre/incident-framework';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { NextResponse } from 'next/server';

export async function GET(req: Request) {
  const auth = await verifyApiAuth(req, ['admin']);
  if (!auth.authenticated) return auth.response;

  const rl = await applyRateLimit(createRateLimitId(auth.uid, 'sre-incidents'), RateLimits.ADMIN);
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
  }

  return NextResponse.json({
    activeIncidents: incidentManager.getActiveIncidents(),
    history: incidentManager.getIncidentHistory(),
    escalationMatrix: ESCALATION_MATRIX,
  }, { status: 200, headers: rl.headers });
}
