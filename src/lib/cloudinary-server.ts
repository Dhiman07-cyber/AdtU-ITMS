/**
 * Cloudinary Server-Side Configuration (Singleton)
 * ─────────────────────────────────────────────────
 * SECURITY: This module MUST only be imported in server-side code (API routes).
 * It configures the Cloudinary v2 SDK with API_SECRET which must NEVER be
 * sent to the client.
 *
 * The v2 SDK is used for:
 *  - Generating upload signatures  (cloudinary.utils.api_sign_request)
 *  - Generating signed/authenticated delivery URLs
 *  - Admin operations  (destroy malicious assets detected post-upload)
 *
 * Every API route that needs Cloudinary should import from HERE instead of
 * duplicating cloudinary.config() calls.
 */

import { v2 as cloudinary } from 'cloudinary';

// ── Env Validation ──────────────────────────────────────────────────────────
const CLOUD_NAME =
    process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME ??
    process.env.CLOUDINARY_CLOUD_NAME;
const API_KEY = process.env.CLOUDINARY_API_KEY;
const API_SECRET = process.env.CLOUDINARY_API_SECRET;

if (!CLOUD_NAME || !API_KEY || !API_SECRET) {
    if (process.env.NODE_ENV !== 'test' && !process.env.VITEST && process.env.NEXT_PHASE !== 'phase-production-build') {
        console.error(
            '[cloudinary-server] ⚠️ Missing env var(s): ' +
            'CLOUDINARY_CLOUD_NAME | CLOUDINARY_API_KEY | CLOUDINARY_API_SECRET'
        );
    }
}

// ── Configure SDK (idempotent — safe to call multiple times) ────────────────
cloudinary.config({
    cloud_name: CLOUD_NAME,
    api_key: API_KEY,
    api_secret: API_SECRET,
    secure: true, // Always use HTTPS URLs
});

// ── Allowed upload targets ──────────────────────────────────────────────────
/** Only these folders are valid Cloudinary destinations */
export const ALLOWED_FOLDERS = ['adtu', 'ADTU', 'profiles', 'receipts'] as const;

/** MIME-types we accept */
export const ALLOWED_MIME_TYPES = new Set([
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
]);

/** File extensions for post-upload webhook validation */
export const ALLOWED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);

/** 2 MB for images */
export const MAX_FILE_SIZE = 2 * 1024 * 1024;

// ── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Validate & sanitise a folder name from client input.
 * Returns a safe folder or the default 'adtu'.
 */
export function sanitizeFolder(folder: string | null | undefined): string {
    if (!folder) return 'adtu';
    return (ALLOWED_FOLDERS as readonly string[]).includes(folder) ? folder : 'adtu';
}

/**
 * Validate MIME type against the server allowlist.
 */
export function isAllowedMimeType(mime: string): boolean {
    return ALLOWED_MIME_TYPES.has(mime);
}

/**
 * Validate file size (bytes).
 */
export function isAllowedSize(bytes: number): boolean {
    return bytes > 0 && bytes <= MAX_FILE_SIZE;
}

/**
 * Delete a Cloudinary asset by its public_id using the SDK.
 * Server-only — never expose this to the client.
 */
export async function deleteAsset(
    publicId: string,
    resourceType: 'image' | 'raw' | 'video' = 'image'
): Promise<boolean> {
    try {
        const result = await cloudinary.uploader.destroy(publicId, {
            resource_type: resourceType,
        });
        return result.result === 'ok';
    } catch (err) {
        console.error('[cloudinary-server] deleteAsset failed:', err);
        return false;
    }
}

/**
 * Validate image file magic bytes against JPEG, PNG, and WebP signatures.
 * Prevents spoofed Content-Type headers (e.g. SVG/HTML disguised as image/png).
 */
export function isAllowedImageBuffer(buffer: Buffer): boolean {
    if (!buffer || buffer.length < 12) return false;
    // JPEG: FF D8 FF
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
        buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
    ) return true;
    // WebP: RIFF....WEBP
    if (
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) return true;
    return false;
}

/**
 * Verify a URL points strictly to this project's Cloudinary account over HTTPS.
 */
export function isProjectCloudinaryUrl(url: string): boolean {
    if (!url || typeof url !== 'string') return false;
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'https:') return false;
        if (parsed.hostname.toLowerCase() !== 'res.cloudinary.com') return false;
        const segments = parsed.pathname.split('/').filter(Boolean);
        if (segments.length < 4) return false;
        const cloudName =
            process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME ??
            process.env.CLOUDINARY_CLOUD_NAME ??
            CLOUD_NAME;
        if (cloudName && segments[0].toLowerCase() !== cloudName.toLowerCase()) {
            return false;
        }
        if (segments[1] !== 'image' && segments[1] !== 'raw' && segments[1] !== 'video') {
            return false;
        }
        return segments[2] === 'upload';
    } catch {
        return false;
    }
}

/**
 * Verify whether a Cloudinary public_id is owned by the given user UID
 * via path-segment or boundary-delimited naming.
 */
export function isUserOwnedPublicId(publicId: string, uid: string): boolean {
    if (!publicId || !uid) return false;
    const segments = publicId.split('/');
    const lastSegment = segments[segments.length - 1] || '';
    return (
        segments.includes(uid) ||
        lastSegment === uid ||
        lastSegment.startsWith(`${uid}_`) ||
        lastSegment.startsWith(`${uid}-`) ||
        lastSegment.endsWith(`_${uid}`) ||
        lastSegment.endsWith(`-${uid}`)
    );
}

/**
 * Extract the Cloudinary public_id from a strict project Cloudinary secure_url.
 * e.g. https://res.cloudinary.com/<cloud>/image/upload/v123/ADTU/profile_123.jpg
 *   → "ADTU/profile_123"
 */
export function extractPublicId(url: string): string | null {
    if (!isProjectCloudinaryUrl(url)) return null;
    try {
        const pathname = new URL(url).pathname;
        const parts = pathname.split('/').filter(Boolean);
        const uploadIdx = parts.indexOf('upload');
        if (uploadIdx === -1 || parts.length < uploadIdx + 2) return null;
        // Skip "upload" and optional version segment (v123456)
        let tailParts = parts.slice(uploadIdx + 1);
        if (tailParts.length > 1 && /^v\d+$/.test(tailParts[0])) {
            tailParts = tailParts.slice(1);
        }
        const tail = tailParts.join('/');
        const cleaned = tail.replace(/\.[^/.]+$/, '');
        if (!cleaned || !/^[a-zA-Z0-9/_-]+$/.test(cleaned)) return null;
        return cleaned;
    } catch {
        return null;
    }
}

export default cloudinary;
export { API_KEY,CLOUD_NAME };
// SECURITY: API_SECRET is NOT exported — consumers use the SDK which has it
// configured internally.
