/**
 * POST /api/tokenRefresh
 *
 * Accepts a refreshed FCM token from the authenticated active user.
 * Hardened via withSecurity: enforces active moderator/driver gates, CSRF,
 * distributed rate limiting, Zod validation, and sanitized errors.
 */

import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { isValidTokenFormat, saveToken } from '@/lib/services/fcm-token-service';
import { NextResponse } from 'next/server';
import { z } from 'zod';

const TokenRefreshSchema = z.object({
  token: z.string().min(100).max(4096).regex(/^\S+$/, 'Invalid FCM token format'),
  platform: z.enum(['web', 'android', 'ios']).optional().default('web'),
});

export const POST = withSecurity(
  async (_request, { auth, body }) => {
    const { token, platform } = body as z.infer<typeof TokenRefreshSchema>;

    if (!isValidTokenFormat(token)) {
      return NextResponse.json(
        { success: false, error: 'Invalid FCM token format' },
        { status: 400 }
      );
    }

    if (!auth.role) {
      return NextResponse.json(
        { success: false, error: 'User not found' },
        { status: 404 }
      );
    }

    const result = await saveToken(auth.uid, 'students', token, platform || 'web');
    if (!result.success) {
      console.error('[tokenRefresh] saveToken failed:', result.error);
      return NextResponse.json(
        { success: false, error: 'Failed to save refreshed token' },
        { status: 500 }
      );
    }

    return NextResponse.json({ success: true });
  },
  {
    requiredRoles: ['student', 'driver', 'moderator', 'admin'],
    schema: TokenRefreshSchema,
    rateLimit: RateLimits.CREATE,
    allowBodyToken: false,
  }
);
