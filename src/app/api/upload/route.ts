/**
 * POST /api/upload — Secure Image Upload
 *
 * SECURITY HARDENING:
 *  - Firebase auth required + active status gate for suspended moderators/drivers
 *  - Distributed rate limiting (5 uploads / 60 s per user)
 *  - MIME-type allowlist + magic-byte validation (JPEG / PNG / WebP only — blocks SVG/HTML)
 *  - Cloudinary allowed_formats restriction + EXIF strip
 *  - UID-namespaced unique public_id for verifiable asset ownership
 */

import cloudinary, {
  isAllowedImageBuffer,
  isAllowedMimeType,
  isAllowedSize,
  MAX_FILE_SIZE,
  sanitizeFolder,
} from '@/lib/cloudinary-server';
import { verifyTokenOnly } from '@/lib/security/api-auth';
import { isDriverActive } from '@/lib/security/driver-status';
import { isModeratorActive } from '@/lib/security/moderator-permissions';
import { applyRateLimit, createRateLimitId } from '@/lib/security/rate-limiter';
import { resolveUserRole } from '@/lib/security/role-cache';
import { handleApiError } from '@/lib/security/safe-error';
import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';

export async function POST(request: NextRequest) {
  try {
    // 1. Authentication + active status check (still permits unauth_users applying on /apply)
    const user = await verifyTokenOnly(request);
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    const roleInfo = await resolveUserRole(user.uid);
    if (roleInfo.role === 'moderator' && !(await isModeratorActive(user.uid))) {
      return NextResponse.json({ error: 'Account suspended or inactive' }, { status: 403 });
    }
    if (roleInfo.role === 'driver' && !(await isDriverActive(user.uid))) {
      return NextResponse.json({ error: 'Driver account suspended or inactive' }, { status: 403 });
    }

    // 2. Distributed Rate Limiting (5 uploads / 60s per user)
    const rateLimitId = createRateLimitId(user.uid, 'upload');
    const rateCheck = await applyRateLimit(rateLimitId, { maxRequests: 5, windowMs: 60_000 });
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Too many uploads. Please wait before trying again.' },
        {
          status: 429,
          headers: {
            ...rateCheck.headers,
            'Retry-After': String(Math.ceil(rateCheck.resetIn / 1000)),
          },
        }
      );
    }

    // 3. Parse Form Data
    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const rawFolder = formData.get('folder') as string | null;

    if (!file) {
      return NextResponse.json({ error: 'No file provided' }, { status: 400 });
    }

    // 4. Validate MIME Type & Size
    if (!isAllowedMimeType(file.type)) {
      return NextResponse.json(
        { error: 'Invalid file type. Only JPEG, PNG, and WebP images are allowed.' },
        { status: 400 }
      );
    }

    if (!isAllowedSize(file.size)) {
      return NextResponse.json(
        { error: `File size too large. Maximum is ${MAX_FILE_SIZE / 1024 / 1024} MB.` },
        { status: 400 }
      );
    }

    // 5. Inspect Magic Bytes (H-3 FIX: blocks SVG/HTML/disguised files)
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (!isAllowedSize(buffer.byteLength) || !isAllowedImageBuffer(buffer)) {
      return NextResponse.json(
        { error: 'Invalid image content. Only authentic JPEG, PNG, and WebP images are allowed.' },
        { status: 400 }
      );
    }

    // 6. Sanitise Folder & Namespace public_id under uploader UID
    const folder = sanitizeFolder(rawFolder);
    const safeUid = user.uid.replace(/[^a-zA-Z0-9_-]/g, '');
    const publicId = `${safeUid}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;

    const result = await new Promise<any>((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {
          folder,
          public_id: publicId,
          use_filename: false,
          unique_filename: false,
          overwrite: false,
          allowed_formats: ['jpg', 'jpeg', 'png', 'webp'],
          transformation: [{ flags: 'strip_profile' }],
          resource_type: 'image',
        },
        (error, uploadResult) => {
          if (error) {
            reject(error instanceof Error ? error : new Error(error?.message || 'Cloudinary upload error'));
          } else {
            resolve(uploadResult);
          }
        }
      );
      uploadStream.end(buffer);
    });

    if (!result.secure_url) {
      throw new Error('Cloudinary upload succeeded but returned no URL');
    }

    return NextResponse.json({
      url: result.secure_url,
      public_id: result.public_id,
    }, { headers: rateCheck.headers });
  } catch (error: any) {
    console.error('❌ [Upload] Error:', error);

    if (error.name === 'AbortError' || error.message?.includes('timeout')) {
      return NextResponse.json(
        { error: 'Upload timed out. Please try with a smaller image.' },
        { status: 408 }
      );
    }

    return NextResponse.json(
      handleApiError(error, 'upload', 'Failed to upload image'),
      { status: 500 }
    );
  }
}
