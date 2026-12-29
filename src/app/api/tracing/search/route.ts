import { traceStore } from '@/lib/observability/tracing/tracer';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { NextResponse } from 'next/server';

export async function GET(req: Request) {
  const auth = await verifyApiAuth(req, ['admin']);
  if (!auth.authenticated) return auth.response;

  const rl = await applyRateLimit(createRateLimitId(auth.uid, 'tracing-search'), RateLimits.ADMIN);
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
  }

  const { searchParams } = new URL(req.url);
  const traceId = searchParams.get('traceId') || undefined;
  const hasErrorParam = searchParams.get('hasError');
  const hasError = hasErrorParam !== null ? hasErrorParam === 'true' : undefined;

  const results = traceStore.searchTraces({
    traceId,
    hasError,
    limit: 50,
  });

  return NextResponse.json({ traces: results, count: results.length }, { status: 200, headers: rl.headers });
}
