import { verifyApiAuth } from '@/lib/security/api-auth';
import { requireModeratorPermission } from '@/lib/security/moderator-permissions';
import { checkRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { NextRequest, NextResponse } from 'next/server';

/** Legacy direct profile creation is disabled to prevent bypassing policy and fee binding. */
export async function POST(request: NextRequest) {
  const auth = await verifyApiAuth(request, ['admin', 'moderator']);
  if (!auth.authenticated) return auth.response;

  if (auth.role === 'moderator') {
    const permissionDenied = await requireModeratorPermission(auth, 'students', 'canAdd');
    if (permissionDenied) return permissionDenied;
  }

  const rateLimitId = createRateLimitId(auth.uid, 'students-add');
  const rateCheck = checkRateLimit(rateLimitId, RateLimits.CREATE.maxRequests, RateLimits.CREATE.windowMs);
  if (!rateCheck.allowed) {
    return NextResponse.json({ error: 'Too many requests. Please wait.' }, { status: 429 });
  }

  return NextResponse.json({
    success: false,
    error: 'Direct student creation is disabled. Use the policy and fee bound admin registration flow.',
    code: 'LEGACY_ENDPOINT_DISABLED',
  }, { status: 410 });
}
