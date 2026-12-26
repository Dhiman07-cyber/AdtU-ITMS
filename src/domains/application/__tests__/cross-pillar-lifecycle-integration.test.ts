import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { syncSystemConfigDates } from '@/lib/services/deadline-config-sync';
import {
  calculateAcademicSessionStartYear,
  resolveApplicationType,
  isUpcomingApplication,
} from '@/lib/utils/application-eligibility';
import { invalidateConfigCache } from '@/domains/admin/services/config.service';

// ── Hoisted Mocks ─────────────────────────────────────────────────────────────
const {
  mockRpc,
  mockSupabaseFrom,
  mockCreateRazorpayOrder,
  mockGetCurrentBusFee,
  mockGetSystemConfig,
  mockGetStudentById,
  mockVerifyApiAuth,
  mockInsertPayment,
} = vi.hoisted(() => {
  return {
    mockRpc: vi.fn(),
    mockSupabaseFrom: vi.fn(),
    mockCreateRazorpayOrder: vi.fn(),
    mockGetCurrentBusFee: vi.fn(),
    mockGetSystemConfig: vi.fn(),
    mockGetStudentById: vi.fn(),
    mockVerifyApiAuth: vi.fn(),
    mockInsertPayment: vi.fn(),
  };
});

vi.mock('@/lib/supabase-server', () => ({
  getSupabaseServer: () => ({
    rpc: mockRpc,
    from: mockSupabaseFrom,
  }),
}));

vi.mock('@/domains/student', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/domains/student')>();
  return {
    ...actual,
    getByUid: mockGetStudentById,
    getStudentByUid: mockGetStudentById,
    invalidateStudentAssignmentCache: vi.fn().mockResolvedValue(undefined),
    invalidateStudentAssignment: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('@/domains/admin', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/domains/admin')>();
  return {
    ...actual,
    getSystemConfig: mockGetSystemConfig,
    invalidateConfigCache: vi.fn(),
  };
});

vi.mock('@/domains/admin/services/config.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/domains/admin/services/config.service')>();
  return {
    ...actual,
    getSystemConfig: mockGetSystemConfig,
    invalidateConfigCache: vi.fn(),
  };
});

vi.mock('@/lib/bus-fee-service', () => ({
  getCurrentBusFee: mockGetCurrentBusFee,
}));

vi.mock('@/domains/identity', () => ({
  getStudentById: mockGetStudentById,
}));

vi.mock('@/lib/security/api-security', () => ({
  withSecurity: (handler: any) => {
    return async (req: any) => {
      const body = await req.json();
      return handler(req, {
        auth: { uid: 'student_123', role: 'student', name: 'John Doe', email: 'john@adtu.edu' },
        body,
      });
    };
  },
}));

vi.mock('@/lib/security/api-auth', () => ({
  verifyApiAuth: mockVerifyApiAuth,
  verifyTokenOnly: vi.fn().mockResolvedValue({ uid: 'mock_uid' }),
}));

vi.mock('@/lib/payment/razorpay.service', () => ({
  createRazorpayOrder: mockCreateRazorpayOrder,
  generateReceiptId: vi.fn().mockReturnValue('ADTU_BUS_REC_123'),
}));

vi.mock('@/lib/services/payments-supabase', () => ({
  paymentsSupabaseService: {
    createPayment: mockInsertPayment,
    upsertPayment: mockInsertPayment,
  },
}));

vi.mock('@/domains/calendar/services/academic-policy.service', () => ({
  resolveAcademicPolicyRevision: vi.fn().mockResolvedValue({
    id: 'policy-2026', academic_cycle_start_year: 2026, revision: 1,
    effective_from: '2026-01-01T00:00:00.000Z',
    policy: {
      academicSessionStart: { month: 6, day: 1 },
      academicYear: { anchorMonth: 5, anchorDay: 30 },
      renewalDeadline: { month: 5, day: 15 },
      softBlock: { month: 6, day: 15 },
      hardDelete: { month: 7, day: 1 },
      urgentWarningThreshold: { days: 14 },
    },
  }),
  getAcademicPolicyRevisionById: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/domains/application', () => ({
  getByApplicantUid: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/deadline-config-service', () => ({
  getDeadlineConfig: vi.fn().mockResolvedValue({
    academicSessionStart: { month: 11, day: 1 },
    academicYear: { anchorMonth: 10, anchorDay: 30 },
  }),
  updateDeadlineConfig: vi.fn().mockResolvedValue({ success: true }),
  invalidateActiveConfigCache: vi.fn(),
}));

describe('Cross-Pillar Lifecycle Integration & Zero-Redis-Load Cache Healing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('1. Academic configuration protects committed lifecycle records', () => {
    it('blocks the legacy global cascade without calling the database or mutating lifecycle rows', async () => {
      const deadlineConfig = {
        academicSessionStart: { month: 11, day: 1 },
      } as any;

      await expect(syncSystemConfigDates(deadlineConfig, 'admin_user_1'))
        .rejects.toThrow('ACADEMIC_POLICY_REVISION_REQUIRED');

      expect(mockRpc).not.toHaveBeenCalled();
      expect(mockSupabaseFrom).not.toHaveBeenCalled();
    });
  });
  describe('2. Dynamic calculateAcademicSessionStartYear & Application Eligibility', () => {
    it('should dynamically calculate session start year according to configured month/day', () => {
      // Date: August 15, 2026
      const testDate = new Date(Date.UTC(2026, 7, 15, 12, 0, 0));

      // With default (July 1, month 6): August 15 is after July 1 -> start year is 2026
      const julyConfig = { academicSessionStart: { month: 6, day: 1 } };
      expect(calculateAcademicSessionStartYear(testDate, julyConfig)).toBe(2026);

      // With December 1 start (month 11): August 15 is before December 1 -> start year is 2025
      const decConfig = { academicSessionStart: { month: 11, day: 1 } };
      expect(calculateAcademicSessionStartYear(testDate, decConfig)).toBe(2025);
    });

    it('should resolve application type and upcoming status dynamically based on configured calendar', () => {
      // Date: August 15, 2026
      const testDate = new Date(Date.UTC(2026, 7, 15, 12, 0, 0));

      const application = {
        applicationId: 'app_test_1',
        sessionStartYear: 2026,
        sessionEndYear: 2027,
        state: 'submitted',
        eligibleApproval: '2026-12-02T00:00:00.000Z',
      } as any;

      // Under December 1 start config, current session is 2025, so target 2026 is FUTURE
      const decConfig = { academicSessionStart: { month: 11, day: 1 } } as any;
      expect(resolveApplicationType(application, testDate, decConfig)).toBe('future');
      expect(isUpcomingApplication(application, testDate, decConfig)).toBe(true);

      // Under July 1 start config, current session is 2026, and eligibleApproval has passed if set to July 2
      const pastEligibleApp = {
        ...application,
        eligibleApproval: '2026-07-02T00:00:00.000Z',
      };
      const julyConfig = { academicSessionStart: { month: 6, day: 1 } } as any;
      expect(resolveApplicationType(pastEligibleApp, testDate, julyConfig)).toBe('fresh');
      expect(isUpcomingApplication(pastEligibleApp, testDate, julyConfig)).toBe(false);
    });
  });

  describe('3. Zero-Redis-Load Stale Fee Self-Healing on create-order', () => {
    it('should invalidate stale L1 fee cache, re-fetch fresh fee from DB, and succeed without false rejection', async () => {
      const { POST: createOrderPost } = await import('@/app/api/payment/razorpay/create-order/route');

      // 1. Setup authenticated student
      mockVerifyApiAuth.mockResolvedValueOnce({
        authenticated: true,
        uid: 'student_123',
        role: 'student',
        name: 'John Doe',
        email: 'john@adtu.edu',
      });

      mockGetStudentById.mockResolvedValueOnce({
        uid: 'student_123',
        fullName: 'John Doe',
        enrollmentId: 'ENR-2026-001',
        sessionEndYear: 2026,
        validUntil: '2026-06-30T23:59:59.999Z',
      });

      // 2. First call to getCurrentBusFee returns STALE 5000 (cached in L1)
      // Fresh second call returns 6000 (updated in DB)
      mockGetCurrentBusFee
        .mockResolvedValueOnce({ id: 'fee-2026-1', amount: 5000, version: 1, purpose: 'renewal', cycleStartYear: 2026, updatedAt: '2026-01-01T00:00:00.000Z' }) // Stale check
        .mockResolvedValueOnce({ id: 'fee-2026-2', amount: 6000, version: 2, purpose: 'renewal', cycleStartYear: 2026, updatedAt: '2026-02-01T00:00:00.000Z' }); // Fresh read after cache invalidation

      mockGetSystemConfig
        .mockResolvedValueOnce({ data: { busFee: { amount: 5000 } } })
        .mockResolvedValueOnce({ data: { busFee: { amount: 6000 } } });

      mockCreateRazorpayOrder.mockResolvedValueOnce({
        id: 'order_fresh_789',
        amount: 600000, // paise
        currency: 'INR',
        receipt: 'ADTU_BUS_REC_123',
        status: 'created',
      });

      mockInsertPayment.mockResolvedValueOnce({
        id: 'pay_db_123',
        order_id: 'order_fresh_789',
      });

      // 3. Client sends 6000 (matching the freshly updated fee)
      const request = new NextRequest('http://localhost:3000/api/payment/razorpay/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: 6000,
          durationYears: 1,
          notes: { sessionStartYear: '2026' },
        }),
      });

      const response = await createOrderPost(request);
      const json = await response.json();

      // Assert self-healing succeeded and order was generated
      expect(response.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.order.id).toBe('order_fresh_789');
      expect(mockCreateRazorpayOrder).toHaveBeenCalledWith(
        6000,
        expect.any(String),
        expect.objectContaining({
          duration_years: '1',
          user_id: 'student_123',
          order_type: 'renewal',
          session_start_year: '2026',
          session_end_year: '2027',
        })
      );
    });

    it('should reject with 400 and return fresh currentFee if amount still mismatches after DB re-read', async () => {
      const { POST: createOrderPost } = await import('@/app/api/payment/razorpay/create-order/route');

      mockVerifyApiAuth.mockResolvedValueOnce({
        authenticated: true,
        uid: 'student_123',
        role: 'student',
        name: 'John Doe',
      });

      mockGetStudentById.mockResolvedValueOnce({
        uid: 'student_123',
        fullName: 'John Doe',
      });

      // Stale fee was 5000, DB fee is 6000, but client sent 9999
      mockGetCurrentBusFee
        .mockResolvedValueOnce({ id: 'fee-2026-1', amount: 5000, version: 1, purpose: 'new_registration', cycleStartYear: 2026, updatedAt: '2026-01-01T00:00:00.000Z' })
        .mockResolvedValueOnce({ id: 'fee-2026-2', amount: 6000, version: 2, purpose: 'new_registration', cycleStartYear: 2026, updatedAt: '2026-02-01T00:00:00.000Z' });

      mockGetSystemConfig
        .mockResolvedValueOnce({ data: { busFee: { amount: 5000 } } })
        .mockResolvedValueOnce({ data: { busFee: { amount: 6000 } } });

      const request = new NextRequest('http://localhost:3000/api/payment/razorpay/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: 9999,
          durationYears: 1,
          notes: { sessionStartYear: '2026' },
        }),
      });

      const response = await createOrderPost(request);
      const json = await response.json();

      expect(response.status).toBe(400);
      expect(json.success).toBe(false);
      expect(json.error).toBe('Payment amount does not match the official bus fee');
      expect(json.currentFee).toBe(6000);
    });
  });
});
