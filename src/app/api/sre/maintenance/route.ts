import { maintenanceManager } from '@/lib/observability/sre/maintenance-mode';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { NextResponse } from 'next/server';
import { z } from 'zod';

const MaintenancePostSchema = z.object({
  action: z.enum(['enable', 'disable']),
  reason: z.string().trim().max(200).optional(),
  durationMinutes: z.number().int().min(1).max(1440).optional(),
  readOnly: z.boolean().optional(),
});

export async function GET() {
  const status = maintenanceManager.getStatus();
  // M5 FIX: Do not expose internal admin UID (`activatedBy`) on public GET
  return NextResponse.json({
    enabled: status.enabled,
    readOnly: status.readOnly,
    draining: status.draining,
    activatedAt: status.activatedAt,
    estimatedDurationMinutes: status.estimatedDurationMinutes,
    reason: status.enabled ? 'Scheduled Maintenance' : undefined,
  }, { status: 200 });
}

export async function POST(req: Request) {
  const auth = await verifyApiAuth(req, ['admin']);
  if (!auth.authenticated) return auth.response;

  const rl = await applyRateLimit(createRateLimitId(auth.uid, 'sre-maintenance'), RateLimits.CREATE);
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: rl.headers });
  }

  try {
    const raw = await req.json();
    const parsed = MaintenancePostSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid maintenance payload' }, { status: 400 });
    }
    const body = parsed.data;
    if (body.action === 'enable') {
      const status = maintenanceManager.enableMaintenance({
        reason: body.reason || 'Scheduled Maintenance',
        activatedBy: auth.uid || 'System Admin',
        durationMinutes: body.durationMinutes,
        readOnly: body.readOnly,
      });
      return NextResponse.json(status, { status: 200, headers: rl.headers });
    }
    const status = maintenanceManager.disableMaintenance();
    return NextResponse.json(status, { status: 200, headers: rl.headers });
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }
}
