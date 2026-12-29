/**
 * JSON Metrics API Route (`/api/metrics/json`)
 * Exports all registered runtime and infrastructure metrics as a JSON snapshot (admin-only).
 */

import { nodeRuntimeCollector } from '@/lib/observability/infrastructure/node';
import { metricsRegistry } from '@/lib/observability/metrics';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const auth = await verifyApiAuth(req, ['admin']);
  if (!auth.authenticated) return auth.response;

  const rl = await applyRateLimit(createRateLimitId(auth.uid, 'metrics-json'), RateLimits.ADMIN);
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
  }

  try {
    nodeRuntimeCollector.collect();
    const snapshot = metricsRegistry.getMetricsJSON();

    return NextResponse.json({
      timestamp: new Date().toISOString(),
      metricsCount: snapshot.length,
      metrics: snapshot,
    }, { headers: rl.headers });
  } catch (err: any) {
    console.error('[metrics/json] Error:', err?.message);
    return NextResponse.json({ error: 'Failed to collect metrics' }, { status: 500 });
  }
}
