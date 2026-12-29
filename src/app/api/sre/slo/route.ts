import { errorBudgetTracker } from '@/lib/observability/sre/error-budget';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { NextResponse } from 'next/server';

export async function GET(req: Request) {
  const auth = await verifyApiAuth(req, ['admin']);
  if (!auth.authenticated) return auth.response;

  const rl = await applyRateLimit(createRateLimitId(auth.uid, 'sre-slo'), RateLimits.ADMIN);
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
  }

  const report = errorBudgetTracker.evaluateAllErrorBudgets();
  return NextResponse.json(report, { status: 200, headers: rl.headers });
}
