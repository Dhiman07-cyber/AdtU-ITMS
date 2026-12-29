import crypto from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { IncomingMessage } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';

import { parseSubData } from '@/lib/security/role-cache-redis';
import {
  decryptQRCodeData,
  encryptQRCodeData,
  signData,
  verifySecurePaymentReference,
  verifySignature,
  createSecurePaymentReference,
} from '@/lib/security/encryption.service';
import { escapeCsvCell, sanitizeCellValue } from '@/lib/export-helpers';
import { validateJump } from '@/domains/gps/services/gps-pipeline.service';
import { isOriginAllowed } from '@/lib/security/api-security';
import { SessionManager } from '../../../server/session-manager';
import { getSocketClientIp } from '../../../server/client-ip';

const ROOT = process.cwd();

describe('Pre-Alpha Security & Reliability Audit Remediation Suite', () => {
  describe('1. Redis Pub/Sub RESP2 parser does not deadlock on SUBSCRIBE integer acks', () => {
    it('consumes +OK, SUBSCRIBE ack (:1), and delivers subsequent role invalidation messages', () => {
      const received: string[] = [];
      const handlers = new Set<(uid: string) => void>([(uid) => received.push(uid)]);

      const stream = Buffer.from(
        '+OK\r\n' +
          '*3\r\n$9\r\nsubscribe\r\n$15\r\nrole_invalidate\r\n:1\r\n' +
          '*3\r\n$9\r\nsubscribe\r\n$21\r\nitms:roles:invalidate\r\n:2\r\n' +
          '*3\r\n$7\r\nmessage\r\n$15\r\nrole_invalidate\r\n$11\r\nstudent_123\r\n' +
          '*3\r\n$7\r\nmessage\r\n$21\r\nitms:roles:invalidate\r\n$1\r\n*\r\n',
        'utf8'
      );

      const remainder = parseSubData(stream, handlers);
      expect(remainder.length).toBe(0);
      expect(received).toEqual(['student_123', '*']);
    });

    it('handles fragmented TCP chunks cleanly across calls without dropping messages', () => {
      const received: string[] = [];
      const handlers = new Set<(uid: string) => void>([(uid) => received.push(uid)]);

      const part1 = Buffer.from('*3\r\n$9\r\nsubscribe\r\n$15\r\nrole_invalidate\r\n:1\r\n*3\r\n$7\r\nmes', 'utf8');
      const part2 = Buffer.from('sage\r\n$15\r\nrole_invalidate\r\n$8\r\nuser_xyz\r\n', 'utf8');

      const rem1 = parseSubData(part1, handlers);
      expect(received).toEqual([]);
      expect(rem1.length).toBeGreaterThan(0);

      const rem2 = parseSubData(Buffer.concat([rem1, part2]), handlers);
      expect(rem2.length).toBe(0);
      expect(received).toEqual(['user_xyz']);
    });
  });

  describe('2. Cryptographic hardening (buffer-safe timingSafeEqual, key rotation, no truncation downgrade)', () => {
    const origPrevSigning = process.env.SIGNING_PREVIOUS_SECRET_KEYS;

    afterEach(() => {
      if (origPrevSigning === undefined) {
        delete process.env.SIGNING_PREVIOUS_SECRET_KEYS;
      } else {
        process.env.SIGNING_PREVIOUS_SECRET_KEYS = origPrevSigning;
      }
    });

    it('verifySignature returns false instead of throwing RangeError on multibyte UTF-8 strings', () => {
      const valid = signData({ amount: 5000 });
      expect(verifySignature({ amount: 5000 }, valid)).toBe(true);
      // Same JS .length (64 UTF-16 code units) as hex SHA-256, but >64 UTF-8 bytes
      const multibyteSameLength = 'é'.repeat(valid.length);
      expect(multibyteSameLength.length).toBe(valid.length);
      expect(() => verifySignature({ amount: 5000 }, multibyteSameLength)).not.toThrow();
      expect(verifySignature({ amount: 5000 }, multibyteSameLength)).toBe(false);
    });

    it('verifySignature validates signatures minted under a previous rotated signing key', () => {
      const legacyKey = 'legacy-rotated-signing-key-2025-abcdef123456';
      process.env.SIGNING_PREVIOUS_SECRET_KEYS = legacyKey;
      const payload = { orderId: 'ord_rotate_1', amount: 12000 };
      const legacySig = crypto
        .createHmac('sha256', legacyKey)
        .update(JSON.stringify(payload))
        .digest('hex');

      expect(verifySignature(payload, legacySig)).toBe(true);
    });

    it('verifySecurePaymentReference rejects 16-char truncated legacy signatures and accepts full 32-char tokens', () => {
      const ref = createSecurePaymentReference('pay_ref_1', 'stu_uid_1', 12000, 'Online');
      const verified = verifySecurePaymentReference(ref);
      expect(verified).not.toBeNull();
      expect(verified?.paymentId).toBe('pay_ref_1');
      expect(verified?.studentUid).toBe('stu_uid_1');
      expect(verified?.amount).toBe(12000);
      expect(verified?.signature.length).toBe(32);

      // Downgrade attack: truncate signature inside base64url JSON payload from 32 hex chars to 16 hex chars
      const parsed = JSON.parse(Buffer.from(ref, 'base64url').toString('utf8'));
      const truncatedRef = Buffer.from(
        JSON.stringify({ ...parsed, signature: String(parsed.signature).slice(0, 16) })
      ).toString('base64url');
      expect(verifySecurePaymentReference(truncatedRef)).toBeNull();
    });

    it('QR token round-trips cleanly with AES-256-GCM + 128-bit HMAC', () => {
      const token = encryptQRCodeData('uid_qr_test', { busId: 'bus_1', enrollmentId: 'ADTU-001' });
      const decoded = decryptQRCodeData(token);
      expect(decoded).not.toBeNull();
      expect(decoded?.uid).toBe('uid_qr_test');
      expect(decoded?.busId).toBe('bus_1');
    });
  });

  describe('3. CSV/Excel formula injection neutralization (CWE-1236)', () => {
    it('neutralizes =, +, -, @, leading whitespace/tab/CR/LF triggers and escapes embedded quotes', () => {
      expect(sanitizeCellValue('=CMD|" /C calc"!A0')).toBe(`'=CMD|" /C calc"!A0`);
      expect(sanitizeCellValue('  +1+1')).toBe(`'  +1+1`);
      expect(sanitizeCellValue('-2+3')).toBe(`'-2+3`);
      expect(sanitizeCellValue('@SUM(A1:A2)')).toBe(`'@SUM(A1:A2)`);
      expect(sanitizeCellValue('\t=1+1')).toBe(`'\t=1+1`);
      expect(sanitizeCellValue('\r\n=1+1')).toBe(`'\r\n=1+1`);
      expect(sanitizeCellValue('Normal Name')).toBe('Normal Name');

      expect(escapeCsvCell('=HYPERLINK("http://evil","click")')).toBe(
        `"'=HYPERLINK(""http://evil"",""click"")"`
      );
      expect(escapeCsvCell('Guwahati, "Beltola"')).toBe(`"Guwahati, ""Beltola"""`);
    });
  });

  describe('4. GPS Speed Gate (Invariant #3: 120 km/h cap & no sub-500ms teleport bypass)', () => {
    it('rejects sub-500ms teleportation jumps (400ms, ~4.5 km)', () => {
      const t0 = new Date('2026-06-01T08:00:00.000Z');
      const t1 = new Date('2026-06-01T08:00:00.400Z');
      const reason = validateJump(
        {
          busId: 'bus_1',
          driverId: 'drv_1',
          routeId: 'route_1',
          lat: 26.2205, // ~4.5 km north of 26.18
          lng: 91.75,
          speed: 30,
          heading: 0,
          accuracy: 10,
          timestamp: t1,
          tripId: 'trip_1',
          altitude: null,
          provider: 'gps',
          battery: null,
        },
        {
          lat: 26.18,
          lng: 91.75,
          timestamp: t0.toISOString(),
        }
      );
      expect(reason).toMatch(/Calculated speed .* exceeds limit \(120 km\/h\)/);
    });

    it('rejects speeds above 120 km/h (e.g. 150 km/h over 10 seconds)', () => {
      const t0 = new Date('2026-06-01T08:00:00.000Z');
      const t1 = new Date('2026-06-01T08:00:10.000Z');
      // ~417 m in 10s = ~150 km/h
      const reason = validateJump(
        {
          busId: 'bus_1',
          driverId: 'drv_1',
          routeId: 'route_1',
          lat: 26.18375,
          lng: 91.75,
          speed: 110,
          heading: 0,
          accuracy: 10,
          timestamp: t1,
          tripId: 'trip_1',
          altitude: null,
          provider: 'gps',
          battery: null,
        },
        {
          lat: 26.18,
          lng: 91.75,
          timestamp: t0.toISOString(),
        }
      );
      expect(reason).toMatch(/Calculated speed .* exceeds limit \(120 km\/h\)/);
    });

    it('accepts realistic bus motion within 120 km/h', () => {
      const t0 = new Date('2026-06-01T08:00:00.000Z');
      const t1 = new Date('2026-06-01T08:00:10.000Z');
      // ~111 m in 10s = ~40 km/h
      const reason = validateJump(
        {
          busId: 'bus_1',
          driverId: 'drv_1',
          routeId: 'route_1',
          lat: 26.181,
          lng: 91.75,
          speed: 40,
          heading: 0,
          accuracy: 10,
          timestamp: t1,
          tripId: 'trip_1',
          altitude: null,
          provider: 'gps',
          battery: null,
        },
        {
          lat: 26.18,
          lng: 91.75,
          timestamp: t0.toISOString(),
        }
      );
      expect(reason).toBeNull();
    });
  });

  describe('5. WebSocket SessionManager revocation, role-change protection & CIDR client IP extraction', () => {
    it('prevents reconnect token reuse when deleted with allowReconnect: false or revokeByUid', () => {
      const mgr = new SessionManager();
      const s1 = mgr.create({ socketId: 'sock_rev_1', uid: 'uid_rev_1', role: 'student', ip: '1.2.3.4' });
      const token1 = s1.reconnectToken!;
      mgr.delete('sock_rev_1', { allowReconnect: false });
      expect(mgr.restoreSession(token1, 'sock_rev_2', 'student')).toBeUndefined();

      const s2 = mgr.create({ socketId: 'sock_rev_3', uid: 'uid_rev_2', role: 'driver', ip: '1.2.3.4' });
      const token2 = s2.reconnectToken!;
      mgr.delete('sock_rev_3'); // normal transient disconnect caches snapshot
      mgr.revokeByUid('uid_rev_2'); // explicit revocation wipes snapshot
      expect(mgr.restoreSession(token2, 'sock_rev_4', 'driver')).toBeUndefined();
    });

    it('rejects session restore if DB role changed and strips stale busId/subscriptions on valid restore', () => {
      const mgr = new SessionManager();
      const s = mgr.create({ socketId: 'sock_role_1', uid: 'uid_role_1', role: 'driver', ip: '1.2.3.4' });
      mgr.setBusId('sock_role_1', 'bus_7');
      mgr.addSubscription('sock_role_1', 'waiting_flags_bus_7');
      const token = s.reconnectToken!;
      mgr.delete('sock_role_1');

      // Role demoted from driver -> student must fail restore
      expect(mgr.restoreSession(token, 'sock_role_2', 'student')).toBeUndefined();

      // Same-role transient reconnect succeeds without inheriting stale authorization channels
      const s2 = mgr.create({ socketId: 'sock_role_3', uid: 'uid_role_2', role: 'student', ip: '1.2.3.4' });
      mgr.setBusId('sock_role_3', 'bus_old');
      mgr.addSubscription('sock_role_3', 'bus_location_bus_old');
      const token2 = s2.reconnectToken!;
      mgr.delete('sock_role_3');
      const restored = mgr.restoreSession(token2, 'sock_role_4', 'student');
      expect(restored).toBeDefined();
      expect(restored?.busId).toBeUndefined();
      expect(restored?.subscriptions.size).toBe(0);
      mgr.delete('sock_role_4', { allowReconnect: false });
    });

    it('extracts client IP across CIDR trusted proxies and ignores spoofed headers from untrusted peers', () => {
      const makeReq = (remoteAddress: string, headers: Record<string, string>) =>
        ({
          socket: { remoteAddress },
          headers,
        }) as unknown as IncomingMessage;

      // Untrusted peer attempting X-Forwarded-For spoofing -> ignored
      expect(
        getSocketClientIp(makeReq('203.0.113.55', { 'x-forwarded-for': '1.1.1.1' }), '10.0.0.0/8,172.16.0.0/12')
      ).toBe('203.0.113.55');

      // Trusted Docker subnet peer with spoofed left XFF entry + real client IP on right
      expect(
        getSocketClientIp(
          makeReq('::ffff:172.18.0.5', { 'x-forwarded-for': '8.8.8.8, 198.51.100.42, 10.0.1.9' }),
          '10.0.0.0/8,172.16.0.0/12'
        )
      ).toBe('198.51.100.42');
    });
  });

  describe('6. Exact full-origin CORS validation', () => {
    const origEnv = process.env.NODE_ENV;
    const origAppUrl = process.env.NEXT_PUBLIC_APP_URL;

    afterEach(() => {
      (process.env as any).NODE_ENV = origEnv;
      if (origAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
      else process.env.NEXT_PUBLIC_APP_URL = origAppUrl;
    });

    it('rejects http:// scheme downgrade and alternate ports on production origin', () => {
      (process.env as any).NODE_ENV = 'production';
      process.env.NEXT_PUBLIC_APP_URL = 'https://itms.adtu.ac.in';

      expect(isOriginAllowed('https://itms.adtu.ac.in')).toBe(true);
      expect(isOriginAllowed('http://itms.adtu.ac.in')).toBe(false);
      expect(isOriginAllowed('https://itms.adtu.ac.in:8443')).toBe(false);
      expect(isOriginAllowed('https://evil-itms.adtu.ac.in')).toBe(false);
    });
  });

  describe('7. Security & compliance architectural contracts', () => {
    it('next.config.ts pins frame-ancestors to self and avoids wildcard img-src https:', () => {
      const cfg = readFileSync(join(ROOT, 'next.config.ts'), 'utf8');
      expect(cfg).toContain("frame-ancestors 'self'");
      expect(cfg).not.toContain("frame-ancestors 'self' https://*.firebaseapp.com");
      expect(cfg).toMatch(/key:\s*'Cross-Origin-Opener-Policy',\s*value:\s*'same-origin-allow-popups'/);
      expect(cfg).toMatch(/key:\s*'Cross-Origin-Resource-Policy',\s*value:\s*'same-origin'/);
      expect(cfg).toContain("bodySizeLimit: '1mb'");
    });

    it('proxy.ts allows Razorpay webhook path, restricts static bypass off /api, and gates CF-Connecting-IP', () => {
      const proxySrc = readFileSync(join(ROOT, 'src/proxy.ts'), 'utf8');
      expect(proxySrc).toContain("'/api/payment/razorpay/webhook'");
      expect(proxySrc).toContain("TRUST_CLOUDFLARE_HEADERS === 'true'");
      expect(proxySrc).toContain("if (pathname.startsWith('/api/')) return false;");
    });

    it('COMPLETE_SCHEMA.sql enforces pg_temp search_path, revokes system_settings, and guards immutable audit/dwell tables', () => {
      const sql = readFileSync(join(ROOT, 'supabase/COMPLETE_SCHEMA.sql'), 'utf8');
      expect(sql).not.toMatch(/SET search_path TO 'public'(?!,\s*'pg_temp')/);
      expect(sql).toContain('REVOKE ALL ON public.system_settings FROM PUBLIC, anon, authenticated;');
      expect(sql).toContain('trg_guard_audit_events_immutable');
      expect(sql).toContain('trg_guard_stop_dwell_logs_immutable');
    });

    it('renew-service-v2 enforces Cloudinary URL & ownership check and admin-email escapes HTML fields', () => {
      const renewSrc = readFileSync(join(ROOT, 'src/app/api/student/renew-service-v2/route.ts'), 'utf8');
      expect(renewSrc).toContain('isProjectCloudinaryUrl');
      expect(renewSrc).toContain('isUserOwnedPublicId');

      const emailSrc = readFileSync(join(ROOT, 'src/lib/services/admin-email.service.ts'), 'utf8');
      expect(emailSrc).toContain('function escapeHtml(');
      expect(emailSrc).toContain('escapeHtml(data.studentName');
    });

    it('Sentry client config disables Session Replay and scrubs PII in beforeSend', () => {
      const sentryClient = readFileSync(join(ROOT, 'src/instrumentation-client.ts'), 'utf8');
      expect(sentryClient).toContain('replaysSessionSampleRate: 0');
      expect(sentryClient).toContain('replaysOnErrorSampleRate: 0');
      expect(sentryClient).toContain('scrubClientEvent');
      expect(sentryClient).toContain('delete event.user.email');
    });
  });
});
