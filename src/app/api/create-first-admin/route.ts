import { createAdmin, createUser, getUserById } from '@/domains/identity';
import { adminAuth } from '@/lib/firebase-admin';
import * as rateLimiter from '@/lib/security/rate-limiter';
import { EmailSchema, UIDSchema } from '@/lib/security/validation-schemas';
import { getSupabaseServer } from '@/lib/supabase-server';
import crypto from 'crypto';
import { z } from 'zod';

const CreateFirstAdminSchema = z.object({
  uid: UIDSchema,
  email: EmailSchema,
  name: z.string().trim().min(1).max(200),
});

export async function POST(request: Request) {
  try {
    // Rate limit: max 5 requests per 10 minutes per IP (distributed in prod; checkRateLimit fallback for unit mocks)
    const xff = request.headers.get('x-forwarded-for');
    const xffParts = xff ? xff.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const ip = xffParts[xffParts.length - 1] || request.headers.get('x-real-ip')?.trim() || 'unknown';
    const rlKey = `create-first-admin:${ip}`;
    let applyRlFn: typeof rateLimiter.applyRateLimit | undefined;
    try {
      applyRlFn = rateLimiter.applyRateLimit;
    } catch {
      applyRlFn = undefined;
    }
    const rateLimit = typeof applyRlFn === 'function'
      ? await applyRlFn(rlKey, { maxRequests: 5, windowMs: 10 * 60 * 1000 })
      : rateLimiter.checkRateLimit(rlKey, 5, 10 * 60 * 1000);

    if (!rateLimit.allowed) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Too many requests. Please try again later.',
      }), {
        status: 429,
        headers: {
          'Content-Type': 'application/json',
          'Retry-After': String(Math.ceil(rateLimit.resetIn / 1000)),
        },
      });
    }

    const bootstrapSecret = process.env.FIRST_ADMIN_BOOTSTRAP_SECRET;
    if (!bootstrapSecret) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Bootstrap is disabled',
      }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const headerSecret = request.headers.get('x-bootstrap-secret') || '';
    const hmacKey = 'bootstrap-secret-hasher';
    const expectedHash = crypto.createHmac('sha256', hmacKey).update(bootstrapSecret).digest();
    const actualHash = crypto.createHmac('sha256', hmacKey).update(headerSecret).digest();
    if (!crypto.timingSafeEqual(expectedHash, actualHash)) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Unauthorized bootstrap request',
      }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return new Response(JSON.stringify({
        success: false,
        error: 'Invalid JSON body',
      }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const parsed = CreateFirstAdminSchema.safeParse(rawBody);
    if (!parsed.success) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Valid UID, email, and name are required',
      }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const { uid, email, name } = parsed.data;

    // H-5 FIX: Require verified Firebase Bearer token everywhere outside explicit local dev/test
    const authHeader = request.headers.get('authorization') || request.headers.get('Authorization') || '';
    const isDevOrTest = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test' || !!process.env.VITEST;
    if (!isDevOrTest && !authHeader.startsWith('Bearer ')) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Valid Firebase Bearer token is required for bootstrap',
      }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (authHeader.startsWith('Bearer ')) {
      if (!adminAuth) {
        return new Response(JSON.stringify({ success: false, error: 'Auth service unavailable' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      let decodedToken;
      try {
        decodedToken = await adminAuth.verifyIdToken(authHeader.slice(7).trim());
      } catch {
        return new Response(JSON.stringify({
          success: false,
          error: 'Invalid or expired Firebase authentication token',
        }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (decodedToken.uid !== uid || (decodedToken.email && decodedToken.email.toLowerCase() !== email.toLowerCase())) {
        return new Response(JSON.stringify({
          success: false,
          error: 'Authenticated token does not match bootstrap UID/email',
        }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    // Fail-closed invariant check across users AND admin_profiles (no ignored DB errors)
    const supabase = getSupabaseServer();
    const [usersCountRes, adminProfilesCountRes] = await Promise.all([
      supabase.from('users').select('uid', { count: 'exact', head: true }),
      supabase.from('admin_profiles').select('uid', { count: 'exact', head: true }),
    ]);

    if (usersCountRes.error || adminProfilesCountRes.error) {
      console.error('Database error checking existing users during bootstrap:', {
        usersErr: usersCountRes.error?.message,
        adminProfilesErr: adminProfilesCountRes.error?.message,
      });
      return new Response(JSON.stringify({
        success: false,
        error: 'Database error checking existing users; bootstrap failed closed.',
      }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if ((usersCountRes.count || 0) > 0 || (adminProfilesCountRes.count || 0) > 0) {
      return new Response(JSON.stringify({
        success: false,
        error: 'First admin already exists',
      }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const existingUser = await getUserById(uid);
    if (existingUser) {
      return new Response(JSON.stringify({
        success: false,
        error: 'First admin already exists',
      }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const now = new Date().toISOString();
    await createUser({
      uid,
      email,
      name,
      role: 'admin',
      createdAt: now,
    });

    await createAdmin({
      uid,
      email,
      fullName: name,
      name,
      role: 'admin',
      phone: '',
      createdAt: now,
      updatedAt: now,
    });

    if (adminAuth && typeof adminAuth.setCustomUserClaims === 'function') {
      await adminAuth.setCustomUserClaims(uid, { role: 'admin' }).catch(() => {});
    }

    return new Response(JSON.stringify({
      success: true,
      message: 'First admin created successfully',
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error: any) {
    console.error('Error creating first admin user:', error);
    return new Response(JSON.stringify({
      success: false,
      error: 'Failed to create first admin user',
    }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
