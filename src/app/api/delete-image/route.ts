/**
 * POST /api/delete-image — Secure Image Deletion
 *
 * SECURITY HARDENING:
 *  - Active-status enforcement for moderators and drivers (blocks suspended staff)
 *  - Distributed rate limiting (10 deletes / 60 s per user)
 *  - Strict UID ownership verification for all non-admin callers (including moderators)
 */

import { deleteAsset, isUserOwnedPublicId } from '@/lib/cloudinary-server';
import { verifyTokenOnly } from '@/lib/security/api-auth';
import { isDriverActive } from '@/lib/security/driver-status';
import { isModeratorActive } from '@/lib/security/moderator-permissions';
import { applyRateLimit, createRateLimitId } from '@/lib/security/rate-limiter';
import { resolveUserRole } from '@/lib/security/role-cache';
import { handleApiError } from '@/lib/security/safe-error';
import { NextRequest, NextResponse } from 'next/server';

export async function POST(request: NextRequest) {
  try {
    // 1. Authentication + active status enforcement
    const user = await verifyTokenOnly(request);
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    const userRole = await resolveUserRole(user.uid);
    if (userRole.role === 'moderator' && !(await isModeratorActive(user.uid))) {
      return NextResponse.json({ error: 'Account suspended or inactive' }, { status: 403 });
    }
    if (userRole.role === 'driver' && !(await isDriverActive(user.uid))) {
      return NextResponse.json({ error: 'Driver account suspended or inactive' }, { status: 403 });
    }

    // 2. Distributed Rate Limiting
    const rateLimitId = createRateLimitId(user.uid, 'delete-image');
    const rateCheck = await applyRateLimit(rateLimitId, { maxRequests: 10, windowMs: 60_000 });
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Too many requests. Please wait.' },
        { status: 429, headers: rateCheck.headers }
      );
    }

    // 3. Parse & validate input
    const body = await request.json();
    const { publicId } = body;

    if (!publicId || typeof publicId !== 'string' || publicId.length > 300) {
      return NextResponse.json({ error: 'Missing or invalid public ID' }, { status: 400 });
    }

    if (!/^[a-zA-Z0-9/_-]+$/.test(publicId) || publicId.includes('..')) {
      return NextResponse.json({ error: 'Invalid public ID format' }, { status: 400 });
    }

    // H-2 FIX: Only admins may delete arbitrary assets; all other roles (including moderators)
    // may only delete assets strictly owned by their own UID.
    if (userRole.role !== 'admin') {
      if (!isUserOwnedPublicId(publicId, user.uid)) {
        return NextResponse.json(
          { error: 'Forbidden: You can only delete your own uploaded images' },
          { status: 403 }
        );
      }
    }

    // 4. Delete via SDK
    const deleted = await deleteAsset(publicId);

    if (deleted) {
      return NextResponse.json({
        success: true,
        message: 'Image deleted successfully',
      }, { headers: rateCheck.headers });
    }

    return NextResponse.json(
      { success: false, message: 'Image not found or already deleted' },
      { status: 404 }
    );
  } catch (error: any) {
    console.error('❌ [delete-image] Error:', error);
    return NextResponse.json(
      handleApiError(error, 'delete-image', 'Failed to delete image'),
      { status: 500 }
    );
  }
}
