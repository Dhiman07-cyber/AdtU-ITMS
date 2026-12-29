import { isProjectCloudinaryUrl } from '@/lib/cloudinary-server';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { safeExternalUrl } from '@/lib/security/url-sanitizer';
import { EmptySchema } from '@/lib/security/validation-schemas';
import { NextResponse } from 'next/server';

const SAFE_DOWNLOAD_CONTENT_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'text/csv',
  'application/json',
  'application/octet-stream',
]);

/**
 * H1 FIX: Strictly pin allowed download URLs to THIS project's own Cloudinary cloud,
 * Firebase Storage bucket, and Supabase project host (never open proxy to arbitrary tenants).
 */
function isAllowedDownloadUrl(value: string): string | null {
  const parsed = safeExternalUrl(value);
  if (!parsed) return null;
  const url = new URL(parsed);
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();

  // 1. Project Cloudinary cloud (strictly /<cloudName>/(image|raw|video)/upload/... — blocks image/fetch/ proxy)
  if (host === 'res.cloudinary.com') {
    return isProjectCloudinaryUrl(url.toString()) ? url.toString() : null;
  }

  // 2. Project Firebase Storage bucket
  const fbBucket = (process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || '').trim().toLowerCase();
  if (host === 'firebasestorage.googleapis.com') {
    if (!fbBucket) return null;
    return url.pathname.toLowerCase().startsWith(`/v0/b/${fbBucket}/`) ? url.toString() : null;
  }

  // 3. Project Supabase Storage host
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (supabaseUrl) {
    try {
      const expectedSupabaseHost = new URL(supabaseUrl).hostname.toLowerCase();
      if (host === expectedSupabaseHost && url.pathname.startsWith('/storage/v1/')) {
        return url.toString();
      }
    } catch {
      // ignore invalid env
    }
  }

  return null;
}

function safeFilename(value: string): string {
  const cleaned = value
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 120);
  return cleaned || 'file';
}

export const GET = withSecurity(
  async (request) => {
    const url = new URL(request.url);
    const searchParams = url.searchParams;
    const fileUrl = searchParams.get('url');
    const filename = safeFilename(searchParams.get('filename') || 'file');

    if (!fileUrl) {
      return NextResponse.json({ error: 'Missing file URL' }, { status: 400 });
    }

    const safeUrl = isAllowedDownloadUrl(fileUrl);
    if (!safeUrl) {
      return NextResponse.json({ error: 'Unsupported download source' }, { status: 400 });
    }

    try {
      const response = await fetch(safeUrl, {
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });

      if (!response.ok) {
        console.error('Failed to fetch download source');
        return NextResponse.json({ error: 'Failed to fetch file from source' }, { status: 502 });
      }

      const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
      const declaredLength = Number(response.headers.get('content-length') || 0);
      if (Number.isFinite(declaredLength) && declaredLength > MAX_DOWNLOAD_BYTES) {
        return NextResponse.json({ error: 'File too large' }, { status: 413 });
      }

      const rawMime = (response.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase();
      const safeContentType = SAFE_DOWNLOAD_CONTENT_TYPES.has(rawMime) ? rawMime : 'application/octet-stream';

      const reader = response.body?.getReader();
      if (!reader) {
        return NextResponse.json({ error: 'Failed to fetch file from source' }, { status: 502 });
      }
      const chunks: Uint8Array[] = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > MAX_DOWNLOAD_BYTES) {
          try { await reader.cancel(); } catch { /* ignore */ }
          return NextResponse.json({ error: 'File too large' }, { status: 413 });
        }
        chunks.push(value);
      }
      const total = chunks.reduce((n, c) => n + c.byteLength, 0);
      const buffer = Buffer.allocUnsafe(total);
      let offset = 0;
      for (const c of chunks) {
        buffer.set(c, offset);
        offset += c.byteLength;
      }

      return new NextResponse(buffer, {
        status: 200,
        headers: {
          'Content-Type': safeContentType,
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Content-Length': buffer.length.toString(),
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': 'sandbox',
        },
      });
    } catch (error) {
      console.error('Download proxy error:', error);
      return NextResponse.json({ error: 'Internal server error during download' }, { status: 500 });
    }
  },
  {
    requiredRoles: ['student', 'driver', 'moderator', 'admin'],
    schema: EmptySchema,
    rateLimit: RateLimits.READ,
  }
);
