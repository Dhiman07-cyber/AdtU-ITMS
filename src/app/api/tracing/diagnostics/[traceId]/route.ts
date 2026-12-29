import { diagnosticsEngine } from '@/lib/observability/tracing/root-cause';
import { distributedTracer } from '@/lib/observability/tracing/tracer';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { NextResponse } from 'next/server';

export async function GET(req: Request, { params }: { params: Promise<{ traceId: string }> }) {
  const auth = await verifyApiAuth(req, ['admin']);
  if (!auth.authenticated) return auth.response;

  const rl = await applyRateLimit(createRateLimitId(auth.uid, 'tracing-diagnostics'), RateLimits.ADMIN);
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
  }

  const { traceId } = await params;

  const latency = diagnosticsEngine.analyzeLatency(traceId);
  const diagnosis = diagnosticsEngine.diagnoseRootCause(traceId);
  const otlp = distributedTracer.exportOTLPJSON(traceId);

  if (!latency && !diagnosis) {
    return NextResponse.json({ error: 'Trace ID not found' }, { status: 404 });
  }

  return NextResponse.json({
    traceId,
    latencyBreakdown: latency,
    rootCauseDiagnosis: diagnosis,
    otlpPayload: otlp,
  }, { status: 200, headers: rl.headers });
}
