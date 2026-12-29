/**
 * Client-side cache for the student's permanent-for-session opaque QR pass token.
 *
 * The token itself is an AES-256-GCM + 128-bit HMAC encrypted payload generated
 * once per session (expiring at the student's `validUntil` date) — it NEVER
 * exposes the raw Firebase/Supabase UID, never rotates on a 15-minute timer,
 * and stays identical for downloaded/printed passes throughout the session.
 */

const QR_CACHE_PREFIX = 'itms_qr_pass_v3_';

interface CachedQrEntry {
  token: string;
  expiresAt: string | null;
  validUntilKey: string;
}

export function normalizeValidUntilKey(validUntil: unknown): string {
  if (!validUntil) return 'default';
  try {
    const raw =
      typeof (validUntil as any)?.toDate === 'function'
        ? (validUntil as any).toDate()
        : new Date(validUntil as string | number | Date);
    if (Number.isNaN(raw.getTime())) return 'default';
    return raw.toISOString();
  } catch {
    return 'default';
  }
}

export function loadCachedQrToken(studentUid: string, validUntil: unknown): string | null {
  if (typeof window === 'undefined' || !studentUid) return null;
  const key = `${QR_CACHE_PREFIX}${studentUid}`;
  const expectedValidUntilKey = normalizeValidUntilKey(validUntil);
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedQrEntry;
    if (
      !parsed ||
      typeof parsed.token !== 'string' ||
      parsed.token.length <= 60 ||
      parsed.validUntilKey !== expectedValidUntilKey
    ) {
      return null;
    }
    if (parsed.expiresAt) {
      const expiresMs = Date.parse(parsed.expiresAt);
      if (Number.isNaN(expiresMs) || expiresMs <= Date.now()) {
        window.localStorage.removeItem(key);
        return null;
      }
    }
    return parsed.token;
  } catch {
    return null;
  }
}

export function saveCachedQrToken(
  studentUid: string,
  validUntil: unknown,
  token: string,
  expiresAt?: string | null
): void {
  if (typeof window === 'undefined' || !studentUid || !token || token.length <= 60) return;
  const key = `${QR_CACHE_PREFIX}${studentUid}`;
  const entry: CachedQrEntry = {
    token,
    expiresAt: expiresAt ?? null,
    validUntilKey: normalizeValidUntilKey(validUntil),
  };
  try {
    window.localStorage.setItem(key, JSON.stringify(entry));
  } catch {
    // Ignore storage quota / private-mode errors
  }
}
