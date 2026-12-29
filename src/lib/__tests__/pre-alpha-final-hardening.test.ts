import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it, vi } from 'vitest';
import {
  extractPublicId,
  isAllowedImageBuffer,
  isProjectCloudinaryUrl,
  isUserOwnedPublicId,
} from '@/lib/cloudinary-server';
import {
  decryptQRCodeData,
  encryptQRCodeData,
  quickValidateQRToken,
} from '@/lib/security/encryption.service';

const ROOT = process.cwd();

describe('Pre-Alpha Final Hardening Verification Suite', () => {
  describe('Cloudinary URL pinning, magic bytes & asset ownership (C-3 / H-3)', () => {
    it('accepts valid JPEG, PNG, and WebP magic bytes and rejects SVG/HTML/text', () => {
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
      const webp = Buffer.from('RIFF\x24\x00\x00\x00WEBP', 'binary');
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      const html = Buffer.from('<!DOCTYPE html><html><body>xss</body></html>');

      expect(isAllowedImageBuffer(jpeg)).toBe(true);
      expect(isAllowedImageBuffer(png)).toBe(true);
      expect(isAllowedImageBuffer(webp)).toBe(true);
      expect(isAllowedImageBuffer(svg)).toBe(false);
      expect(isAllowedImageBuffer(html)).toBe(false);
      expect(isAllowedImageBuffer(Buffer.alloc(4))).toBe(false);
    });

    it('rejects non-Cloudinary hosts and spoofed cloudinary substrings in extractPublicId', () => {
      expect(extractPublicId('https://evil.example.com/cloudinary/image/upload/v1/adtu/victim.jpg')).toBeNull();
      expect(extractPublicId('http://res.cloudinary.com/demo/image/upload/v1/adtu/victim.jpg')).toBeNull();
      expect(isProjectCloudinaryUrl('https://cloudinary.attacker.tld/cloud/image/upload/v1/a/b.png')).toBe(false);
    });

    it('enforces boundary-delimited UID ownership on public IDs', () => {
      expect(isUserOwnedPublicId('profiles/user123_1700000000_ab12cd', 'user123')).toBe(true);
      expect(isUserOwnedPublicId('profiles/user123/avatar', 'user123')).toBe(true);
      expect(isUserOwnedPublicId('profiles/user1234_1700000000_ab12cd', 'user123')).toBe(false);
      expect(isUserOwnedPublicId('profiles/other_user', 'user123')).toBe(false);
    });
  });

  describe('Fast HKDF v3 QR token cryptography & tamper rejection (M-4)', () => {
    it('encrypts, quick-validates, and decrypts rotating v3 QR tokens cleanly', () => {
      const token = encryptQRCodeData('student_uid_001', {
        enrollmentId: 'ADTU2026001',
        name: 'Aarav Das',
        busId: 'bus_1',
      });
      expect(token.length).toBeGreaterThan(60);
      expect(quickValidateQRToken(token)).toBe(true);

      const payload = decryptQRCodeData(token);
      expect(payload).not.toBeNull();
      expect(payload?.uid).toBe('student_uid_001');
      expect(payload?.enrollmentId).toBe('ADTU2026001');
      expect(payload?.name).toBe('Aarav');
      expect(payload?.busId).toBe('bus_1');

      // Tampering a single byte must fail verification
      const tampered = token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA');
      expect(quickValidateQRToken(tampered)).toBe(false);
      expect(decryptQRCodeData(tampered)).toBeNull();

      // Legacy v1 (version byte = 1) must be rejected
      const buf = Buffer.from(token, 'base64url');
      buf[0] = 1;
      const v1Token = buf.toString('base64url');
      expect(quickValidateQRToken(v1Token)).toBe(false);
      expect(decryptQRCodeData(v1Token)).toBeNull();
    });

    it('supports session-scoped validUntil expiresAt without rotating QR or leaking studentUid in UI', () => {
      const sessionExpiry = Date.now() + 180 * 24 * 60 * 60 * 1000;
      const token = encryptQRCodeData('student_uid_perm', {
        enrollmentId: 'ADTU2026999',
        name: 'Riya Sen',
        busId: 'bus_3',
        expiresAt: sessionExpiry,
      });
      const payload = decryptQRCodeData(token);
      expect(payload).not.toBeNull();
      expect(payload?.expiresAt).toBe(sessionExpiry);

      const inlineSrc = readFileSync(join(ROOT, 'src/components/bus-pass/InlineQRDisplay.tsx'), 'utf8');
      const modalSrc = readFileSync(join(ROOT, 'src/components/bus-pass/StudentQRDisplay.tsx'), 'utf8');
      for (const src of [inlineSrc, modalSrc]) {
        expect(src).not.toContain('setInterval');
        expect(src).toContain('value={secureToken}');
        expect(src).not.toContain('secureToken || studentUid');
        expect(src).toContain('loadCachedQrToken');
      }
    });
  });

  describe('Static contract checks for critical security & DB invariants', () => {
    const schemaSql = readFileSync(join(ROOT, 'supabase/COMPLETE_SCHEMA.sql'), 'utf8');

    it('create-user blocks overwriting existing public.users accounts before touching Firebase claims (C-1)', () => {
      const src = readFileSync(join(ROOT, 'src/app/api/admin/create-user/route.ts'), 'utf8');
      const existingCheckIdx = src.indexOf('const existingPgUser = await getUserById(uid);');
      const setClaimsIdx = src.indexOf('await adminAuth.setCustomUserClaims(uid, { role });');
      expect(existingCheckIdx).toBeGreaterThan(-1);
      expect(setClaimsIdx).toBeGreaterThan(existingCheckIdx);
      expect(src).toContain('status: 409');
    });

    it('cleanup-helpers passes canonicalUid (not raw enrollment_id) to delete_student_cascade_v1 (C-3)', () => {
      const src = readFileSync(join(ROOT, 'src/lib/cleanup-helpers.ts'), 'utf8');
      expect(src).toContain('p_student_uid: canonicalUid');
      expect(src).not.toContain('p_student_uid: userId');
    });

    it('unauth-cleanup service checks public.users before deleting Firebase Auth (H-1)', () => {
      const src = readFileSync(join(ROOT, 'src/lib/services/unauth-cleanup.service.ts'), 'utf8');
      const userCheckIdx = src.indexOf('existingProvisionedUser = await getUserById(userId)');
      const authDelIdx = src.indexOf('await adminAuth.deleteUser(userId)');
      expect(userCheckIdx).toBeGreaterThan(-1);
      expect(authDelIdx).toBeGreaterThan(userCheckIdx);
    });

    it('BusPassScannerModal enforces canBoard === true and removes hardcoded registration (C-2)', () => {
      const src = readFileSync(join(ROOT, 'src/components/BusPassScannerModal.tsx'), 'utf8');
      expect(src).toContain("const canBoard = resAny?.canBoard === true && resAny?.status === 'success';");
      expect(src).not.toContain('AS-01-SC-1392');
    });

    it('BusQRStickerModal HTML-escapes dynamic values before document.write (M-5)', () => {
      const src = readFileSync(join(ROOT, 'src/components/bus/BusQRStickerModal.tsx'), 'utf8');
      expect(src).toContain('const escapeHtml =');
      expect(src).toContain('${safeBusLabel}');
      expect(src).toContain('${safeRouteName}');
    });

    it('audit.service.pg accepts financial, finance, security categories and critical severity (C3)', () => {
      const src = readFileSync(join(ROOT, 'src/domains/audit/services/audit.service.pg.ts'), 'utf8');
      expect(src).toContain("'financial'");
      expect(src).toContain("'finance'");
      expect(src).toContain("'security'");
      expect(src).toContain("'critical'");
    });

    it('COMPLETE_SCHEMA.sql preserves stop_dwell_logs & audit_events, recomputes bus loads, and locks down mark_notifications_read', () => {
      const retentionFn = schemaSql.match(/CREATE OR REPLACE FUNCTION public\.run_retention_cleanup_batch[\s\S]*?\$function\$;/);
      expect(retentionFn).toBeTruthy();
      expect(retentionFn![0]).not.toMatch(/DELETE FROM public\.stop_dwell_logs/i);
      expect(retentionFn![0]).not.toMatch(/DELETE FROM public\.audit_events/i);
      expect(retentionFn![0]).toContain("'finished', 'no_recipients', 'obsolete'");
      expect(retentionFn![0]).toContain('f.token = d.token');

      const busConfigFn = schemaSql.match(/CREATE OR REPLACE FUNCTION public\.update_bus_configuration[\s\S]*?\$function\$;/);
      expect(busConfigFn).toBeTruthy();
      expect(busConfigFn![0]).not.toContain("p_changes->>'morningLoad'");
      expect(busConfigFn![0]).toContain('FROM public.student_profiles');

      const routeDelFn = schemaSql.match(/CREATE OR REPLACE FUNCTION public\.delete_route_cascade_v1[\s\S]*?\$function\$;/);
      expect(routeDelFn).toBeTruthy();
      expect(routeDelFn![0]).toContain('active seat-holding students');

      expect(schemaSql).toContain('REVOKE ALL ON FUNCTION public.mark_notifications_read(TEXT[], TEXT) FROM PUBLIC, anon, authenticated;');
    });

    it('docker-compose files have no corrupted nested pickup-redis blocks and wire TRIP_MAINTENANCE_ORIGIN', () => {
      const prodYaml = readFileSync(join(ROOT, 'docker-compose.prod.yml'), 'utf8');
      const devYaml = readFileSync(join(ROOT, 'docker-compose.yml'), 'utf8');
      for (const yml of [prodYaml, devYaml]) {
        expect((yml.match(/container_name:\s*itms-pickup-redis/g) || []).length).toBe(1);
        expect(yml).toContain('TRIP_MAINTENANCE_ORIGIN=http://nextjs:3000');
      }
    });
  });
});
