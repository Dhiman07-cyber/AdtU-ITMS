import { diagnosticsEngine } from '@/lib/observability/tracing/root-cause';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { NextResponse } from 'next/server';

export async function GET(req: Request) {
  const auth = await verifyApiAuth(req, ['admin']);
  if (!auth.authenticated) return auth.response;

  const rl = await applyRateLimit(createRateLimitId(auth.uid, 'tracing-servicemap'), RateLimits.ADMIN);
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
  }

  const serviceMap = diagnosticsEngine.generateServiceMap();
  return NextResponse.json(serviceMap, { status: 200, headers: rl.headers });
}
