import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateJump } from '@/domains/gps/services/gps-pipeline.service';
import type { LocationUpdateNormalized } from '@/domains/gps/services/types';
import { SessionManager, sessionManager } from '../../../server/session-manager';
import { connectionRegistry } from '../../../server/connection-registry';
import { subscriptionManager } from '../../../server/subscription-manager';
import { routeMessage } from '../../../server/socket-router';

// Mock dependencies for DPDP submitFinal behavioral tests
const mockFindByApplicantUid = vi.fn();
const mockFindByApplicationId = vi.fn();
const mockInsertWithPolicy = vi.fn();
const mockGetStudentByUid = vi.fn();
const mockGetCurrentBusFee = vi.fn();
const mockResolveCurrentPolicy = vi.fn();

vi.mock('@/domains/application/repositories/application.repository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/domains/application/repositories/application.repository')>();
  return {
    ...actual,
    findByApplicantUid: (...args: any[]) => mockFindByApplicantUid(...args),
    findByApplicationId: (...args: any[]) => mockFindByApplicationId(...args),
    insertWithAcademicPolicy: (...args: any[]) => mockInsertWithPolicy(...args),
  };
});

vi.mock('@/domains/student', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/domains/student')>();
  return {
    ...actual,
    getByUid: (...args: any[]) => mockGetStudentByUid(...args),
  };
});

vi.mock('@/lib/bus-fee-service', () => ({
  getCurrentBusFee: (...args: any[]) => mockGetCurrentBusFee(...args),
}));

vi.mock('@/domains/calendar/services/academic-policy.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/domains/calendar/services/academic-policy.service')>();
  return {
    ...actual,
    resolveCurrentAcademicPolicyRevision: (...args: any[]) => mockResolveCurrentPolicy(...args),
  };
});

describe('Targeted Remediation — Genuine Behavioral Regression Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ── 1. GPS Accuracy-Aware Speed Gate (Priority 6) ──────────────────────────
  describe('GPS Accuracy-Aware Speed Gate & Synthetic Drive Jitter Simulation', () => {
    function makeFix(lat: number, lng: number, ms: number, accuracy: number | null, speed = 35): LocationUpdateNormalized {
      return {
        busId: 'bus_1',
        driverId: 'drv_1',
        routeId: 'route_1',
        lat,
        lng,
        speed,
        heading: 0,
        accuracy,
        timestamp: new Date(ms),
        tripId: 'trip_1',
        altitude: null,
        provider: 'gps',
        battery: null,
      };
    }

    it('accepts urban Android jitter (115m apparent jump over 3s with 80m accuracy on both fixes)', () => {
      const t0 = Date.parse('2026-06-01T08:00:00.000Z');
      // ~115m north (0.001035 deg lat) in 3s = 138 km/h raw, but (80+80)*0.5=80m allowance -> 35m/3s = 42 km/h
      const reason = validateJump(makeFix(26.181035, 91.75, t0 + 3000, 80, 32), {
        lat: 26.18,
        lng: 91.75,
        timestamp: new Date(t0).toISOString(),
        accuracy: 80,
      });
      expect(reason).toBeNull();
    });

    it('still rejects forged high accuracy (150m) attempting a 500m teleport in 2s', () => {
      const t0 = Date.parse('2026-06-01T08:00:00.000Z');
      // ~500m north (0.0045 deg lat) in 2s; allowance capped at 100m -> 400m/2s = 720 km/h
      const reason = validateJump(makeFix(26.1845, 91.75, t0 + 2000, 150, 40), {
        lat: 26.18,
        lng: 91.75,
        timestamp: new Date(t0).toISOString(),
        accuracy: 150,
      });
      expect(reason).toMatch(/Calculated speed .* exceeds limit \(120 km\/h\)/);
    });

    it('still rejects high-accuracy (10m) speeding jump (150m in 3s = 168 km/h adjusted)', () => {
      const t0 = Date.parse('2026-06-01T08:00:00.000Z');
      // ~150m north (0.00135 deg lat) in 3s; allowance = 10m -> 140m/3s = 168 km/h
      const reason = validateJump(makeFix(26.18135, 91.75, t0 + 3000, 10, 90), {
        lat: 26.18,
        lng: 91.75,
        timestamp: new Date(t0).toISOString(),
        accuracy: 10,
      });
      expect(reason).toMatch(/Calculated speed .* exceeds limit \(120 km\/h\)/);
    });

    it('keeps false-rejection rate low across a 200-sample simulated urban jitter drive (35 km/h, 3s, +/-55m jitter)', () => {
      const baseTime = Date.parse('2026-06-01T08:00:00.000Z');
      let lastLat = 26.15;
      let lastLng = 91.75;
      let lastTs = baseTime;
      let lastAcc = 65;
      let rejected = 0;

      // Deterministic pseudo-random jitter so the test never flakes
      let seed = 42;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 0xffffffff - 0.5;
      };

      for (let i = 1; i <= 200; i++) {
        const dtMs = 3000;
        const trueLat = 26.15 + i * 0.00026; // ~29 m per 3s = ~35 km/h
        const noisyLat = trueLat + rand() * 0.0008; // +/- ~44m jitter
        const noisyLng = 91.75 + rand() * 0.0008;
        const acc = 55 + Math.floor((rand() + 0.5) * 40); // 55-95m
        const res = validateJump(makeFix(noisyLat, noisyLng, baseTime + i * dtMs, acc, 35), {
          lat: lastLat,
          lng: lastLng,
          timestamp: new Date(lastTs).toISOString(),
          accuracy: lastAcc,
        });
        if (res !== null) {
          rejected++;
        } else {
          lastLat = noisyLat;
          lastLng = noisyLng;
          lastTs = baseTime + i * dtMs;
          lastAcc = acc;
        }
      }
      expect(rejected / 200).toBeLessThan(0.05);
    });
  });

  // ── 2. WebSocket Handover & Multi-Role Isolation (Priority 5) ──────────────
  describe('WebSocket Driver Handover, Role-Scoped Invalidation & Multi-Connection Isolation', () => {
    const createdSocketIds: string[] = [];

    function registerMockSocket(opts: { socketId: string; uid: string; role: string; busId?: string; channels?: string[] }) {
      const ws = {
        readyState: 1,
        OPEN: 1,
        send: vi.fn(),
        close: vi.fn(),
      } as any;
      const session = sessionManager.create({
        socketId: opts.socketId,
        uid: opts.uid,
        role: opts.role,
        ip: '10.0.0.10',
      });
      if (opts.busId) sessionManager.setBusId(opts.socketId, opts.busId);
      connectionRegistry.register(opts.socketId, ws, session);
      for (const ch of opts.channels || []) {
        subscriptionManager.subscribe(opts.socketId, ch, ws, session);
      }
      createdSocketIds.push(opts.socketId);
      return { ws, session };
    }

    afterEach(() => {
      while (createdSocketIds.length) {
        const id = createdSocketIds.pop()!;
        const s = sessionManager.get(id);
        if (s) subscriptionManager.unsubscribeAll(id, s);
        connectionRegistry.unregister(id);
        sessionManager.delete(id, { allowReconnect: false });
      }
    });

    it('revokes outgoing driver trip subscriptions on handover while preserving incoming driver and admin observer', async () => {
      const outgoing = registerMockSocket({
        socketId: 'ws_drv_out_1',
        uid: 'drv_out',
        role: 'driver',
        busId: 'bus_12',
        channels: ['waiting_flags_bus_12', 'driver_wait_request_bus_12', 'bus_location_bus_12', 'trip-status-bus_12'],
      });
      const incoming = registerMockSocket({
        socketId: 'ws_drv_in_1',
        uid: 'drv_in',
        role: 'driver',
        busId: 'bus_12',
        channels: ['waiting_flags_bus_12', 'driver_wait_request_bus_12', 'bus_location_bus_12', 'trip-status-bus_12'],
      });
      const admin = registerMockSocket({
        socketId: 'ws_admin_1',
        uid: 'admin_1',
        role: 'admin',
        channels: ['waiting_flags_bus_12', 'trip-status-bus_12'],
      });
      const serverSession = { socketId: 'ws_srv', uid: 'system', role: 'server', subscriptions: new Set<string>() } as any;
      const serverWs = { readyState: 1, OPEN: 1, send: vi.fn() } as any;

      await routeMessage(serverWs, serverSession, {
        type: 'broadcast',
        channel: 'trip-status-bus_12',
        event: 'trip_started',
        payload: {
          busId: 'bus_12',
          tripId: 'trip_new_99',
          driverUid: 'drv_in',
          previousDriverId: 'drv_out',
          handover: 'true',
        },
      });

      // Outgoing driver lost handed-over bus operational subscriptions
      expect(outgoing.session.subscriptions.has('waiting_flags_bus_12')).toBe(false);
      expect(outgoing.session.subscriptions.has('driver_wait_request_bus_12')).toBe(false);
      expect(outgoing.session.subscriptions.has('bus_location_bus_12')).toBe(false);

      // Incoming driver and admin retained all subscriptions
      expect(incoming.session.subscriptions.has('waiting_flags_bus_12')).toBe(true);
      expect(incoming.session.subscriptions.has('driver_wait_request_bus_12')).toBe(true);
      expect(incoming.session.subscriptions.has('bus_location_bus_12')).toBe(true);
      expect(admin.session.subscriptions.has('waiting_flags_bus_12')).toBe(true);
      expect(admin.session.subscriptions.has('trip-status-bus_12')).toBe(true);
    });

    it('revokeByRole("student") purges student reconnect snapshots without touching driver or admin snapshots', () => {
      const mgr = new SessionManager();
      const stu = mgr.create({ socketId: 's_stu', uid: 'u_stu', role: 'student', ip: '1.1.1.1' });
      const drv = mgr.create({ socketId: 's_drv', uid: 'u_drv', role: 'driver', ip: '1.1.1.2' });
      const adm = mgr.create({ socketId: 's_adm', uid: 'u_adm', role: 'admin', ip: '1.1.1.3' });

      const stuTok = stu.reconnectToken!;
      const drvTok = drv.reconnectToken!;
      const admTok = adm.reconnectToken!;

      mgr.delete('s_stu');
      mgr.delete('s_drv');
      mgr.delete('s_adm');

      mgr.revokeByRole('student');

      expect(mgr.findByReconnectToken(stuTok)).toBeUndefined();
      expect(mgr.findByReconnectToken(drvTok)?.uid).toBe('u_drv');
      expect(mgr.findByReconnectToken(admTok)?.uid).toBe('u_adm');

      mgr.revokeByUid('*');
    });

    it('simultaneous connections for different roles do not interfere during disconnect cleanup', () => {
      const drv1 = registerMockSocket({
        socketId: 'ws_drv_multi_a',
        uid: 'drv_multi',
        role: 'driver',
        busId: 'bus_5',
        channels: ['waiting_flags_bus_5'],
      });
      const drv2 = registerMockSocket({
        socketId: 'ws_drv_multi_b',
        uid: 'drv_multi',
        role: 'driver',
        busId: 'bus_5',
        channels: ['waiting_flags_bus_5'],
      });

      const token1 = drv1.session.reconnectToken!;
      // Simulate restoring token1 onto a fresh socket while token2 stays untouched
      const restored = sessionManager.restoreSession(token1, 'ws_drv_multi_c', 'driver');
      createdSocketIds.push('ws_drv_multi_c');

      expect(restored).toBeDefined();
      expect(sessionManager.get('ws_drv_multi_a')).toBeUndefined();
      expect(sessionManager.get('ws_drv_multi_b')).toBeDefined();
      expect(drv2.session.subscriptions.has('waiting_flags_bus_5')).toBe(true);
    });
  });

  // ── 3. DPDP Required DOB & Self-Declaration Enforcement (Priority 4) ───────
  describe('DPDP submitFinal DOB & Minor Consent Self-Declaration Enforcement', () => {
    beforeEach(() => {
      mockFindByApplicantUid.mockResolvedValue(null);
      mockFindByApplicationId.mockResolvedValue(null);
      mockGetStudentByUid.mockResolvedValue(null);
      mockResolveCurrentPolicy.mockResolvedValue({
        id: 'pol_1',
        academic_cycle_start_year: 2026,
        policy: { academicSessionStart: { month: 5, day: 1 } },
      });
      mockGetCurrentBusFee.mockResolvedValue({
        id: 'fee_1',
        amount: 6000,
        version: 1,
        updatedAt: new Date().toISOString(),
      });
      mockInsertWithPolicy.mockResolvedValue({ success: true, applicationId: 'app_123' });
    });

    it('rejects fresh applications missing dob with 400 (no bypass)', async () => {
      const { submitFinal } = await import('@/domains/application/services/application.service');
      const res = await submitFinal('uid_nodob', 's@adtu.ac.in', {
        fullName: 'Test Student',
        sessionStartYear: 2026,
        durationYears: 1,
        paymentMode: 'offline',
      });
      expect(res.success).toBe(false);
      expect(res.status).toBe(400);
      expect(res.error).toMatch(/Date of Birth is required/i);
    });

    it('rejects under-18 fresh application without parentalConsentAccepted self-declaration', async () => {
      const { submitFinal } = await import('@/domains/application/services/application.service');
      const minorYear = new Date().getFullYear() - 17;
      const res = await submitFinal('uid_minor_block', 'm@adtu.ac.in', {
        fullName: 'Minor Student',
        dob: `${minorYear}-06-15`,
        parentName: 'Parent Name',
        parentPhone: '9876543210',
        parentalConsentAccepted: false,
        sessionStartYear: 2026,
        durationYears: 1,
        paymentMode: 'offline',
      });
      expect(res.success).toBe(false);
      expect(res.status).toBe(400);
      expect(res.error).toMatch(/under 18 require parent\/guardian/i);
    });

    it('records self-declaration metadata (not verified flag) when under-18 applicant checks parental consent', async () => {
      const { submitFinal } = await import('@/domains/application/services/application.service');
      const minorYear = new Date().getFullYear() - 17;
      const formData: Record<string, any> = {
        fullName: 'Minor Student',
        dob: `${minorYear}-06-15`,
        parentName: 'Parent Name',
        parentPhone: '9876543210',
        parentalConsentAccepted: true,
        shift: 'Morning',
        sessionStartYear: 2026,
        durationYears: 1,
        paymentMode: 'offline',
      };
      const res = await submitFinal('uid_minor_ok', 'm2@adtu.ac.in', formData);
      expect(res.success).toBe(true);
      expect(formData.authoritativeIsMinor).toBe(true);
      expect(formData.minorConsentMethod).toBe('self_declaration_checkbox');
      expect(formData.minorConsentVerificationStatus).toBe('pending_independent_verification');
      expect(formData.minorConsentDeclaredAt).toBeTruthy();
      expect(formData.minorConsentVerifiedAt).toBeUndefined();
    });

    it('on renewal, ignores forged client DOB and uses trusted student_profiles.dob', async () => {
      const minorYear = new Date().getFullYear() - 17;
      mockGetStudentByUid.mockResolvedValue({
        uid: 'uid_renew_minor',
        dob: `${minorYear}-05-10`,
        status: 'active',
      });
      const { submitFinal } = await import('@/domains/application/services/application.service');
      const formData: Record<string, any> = {
        fullName: 'Renewing Student',
        dob: '1990-01-01', // forged adult DOB from client
        minorConsentVerifiedAt: '2026-01-01T00:00:00.000Z', // forged consent flag
        shift: 'Morning',
        sessionStartYear: 2026,
        durationYears: 1,
        paymentMode: 'offline',
      };
      const res = await submitFinal('uid_renew_minor', 'r@adtu.ac.in', formData, {
        applicationType: 'renewal',
      });
      expect(res.success).toBe(true);
      expect(formData.dob).toBe(`${minorYear}-05-10`);
      expect(formData.authoritativeIsMinor).toBe(true);
      expect(formData.minorConsentVerifiedAt).toBeUndefined();
    });
  });
});
