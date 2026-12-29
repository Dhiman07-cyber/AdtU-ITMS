import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const mockVerifyApiAuth = vi.hoisted(() => vi.fn());
vi.mock('@/lib/security/api-auth', () => ({
  verifyApiAuth: (...args: any[]) => mockVerifyApiAuth(...args),
}));

const mockRequireModeratorPermission = vi.hoisted(() => vi.fn());
vi.mock('@/lib/security/moderator-permissions', () => ({
  requireModeratorPermission: (...args: any[]) => mockRequireModeratorPermission(...args),
}));

const mockApplyRateLimit = vi.hoisted(() => vi.fn());
vi.mock('@/lib/security/rate-limiter', () => ({
  RateLimits: { READ: { maxRequests: 100, windowMs: 60000 } },
  createRateLimitId: (uid: string, key: string) => `${uid}:${key}`,
  applyRateLimit: (...args: any[]) => mockApplyRateLimit(...args),
}));

const mockGetPaymentDetails = vi.hoisted(() => vi.fn());
vi.mock('@/lib/payment/payment.service', () => ({
  getPaymentDetails: (...args: any[]) => mockGetPaymentDetails(...args),
}));

import { GET } from '../route';

function makeRequest(token?: string): NextRequest {
  const headers: Record<string, string> = {};
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return new NextRequest('http://localhost:3000/api/payments/pay_123', {
    headers,
  });
}

function makeParams(paymentId: string) {
  return { params: Promise.resolve({ paymentId }) };
}

describe('GET /api/payments/[paymentId] Authentication, Authorization & IDOR Guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApplyRateLimit.mockResolvedValue({ allowed: true, remaining: 99, resetIn: 60000, headers: {} });
    mockRequireModeratorPermission.mockResolvedValue(null);
  });

  it('1. Rejects request without Authorization header with 401 Unauthorized', async () => {
    mockVerifyApiAuth.mockResolvedValue({
      authenticated: false,
      response: NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 }),
    });

    const req = makeRequest();
    const res = await GET(req, makeParams('pay_123'));
    expect(res.status).toBe(401);

    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe('Authentication required');
  });

  it('2. Rejects request with expired or invalid token with 401 Unauthorized', async () => {
    mockVerifyApiAuth.mockResolvedValue({
      authenticated: false,
      response: NextResponse.json({ success: false, error: 'Session expired. Please sign in again.' }, { status: 401 }),
    });

    const req = makeRequest('expired_token_xyz');
    const res = await GET(req, makeParams('pay_123'));
    expect(res.status).toBe(401);

    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toContain('Session expired');
  });

  it('3. Rejects unmapped / disallowed role via verifyApiAuth with 403 Forbidden', async () => {
    mockVerifyApiAuth.mockResolvedValue({
      authenticated: false,
      response: NextResponse.json({ success: false, error: 'Insufficient permissions' }, { status: 403 }),
    });

    const req = makeRequest('valid_token_12345');
    const res = await GET(req, makeParams('pay_123'));
    expect(res.status).toBe(403);
    expect(mockVerifyApiAuth).toHaveBeenCalledWith(req, ['admin', 'moderator', 'student']);
  });

  it('4. Returns 404 when payment record does not exist', async () => {
    mockVerifyApiAuth.mockResolvedValue({
      authenticated: true,
      uid: 'admin_uid',
      role: 'admin',
      email: 'admin@adtu.ac.in',
      name: 'Admin',
    });
    mockGetPaymentDetails.mockResolvedValue(null);

    const req = makeRequest('valid_token_12345');
    const res = await GET(req, makeParams('non_existent_pay_id'));
    expect(res.status).toBe(404);

    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe('Payment not found');
  });

  it('5. IDOR Prevention: Rejects student attempting to view another student payment with 403 Forbidden', async () => {
    mockVerifyApiAuth.mockResolvedValue({
      authenticated: true,
      uid: 'student_attacker_uid',
      role: 'student',
      email: 'attacker@adtu.ac.in',
      name: 'Attacker',
    });
    mockGetPaymentDetails.mockResolvedValue({
      paymentId: 'pay_victim',
      studentUid: 'student_victim_uid',
      studentName: 'Victim Student',
      studentId: 'VICTIM001',
      amount: 15000,
      method: 'Online',
      status: 'Completed',
      durationYears: 1,
      sessionStartYear: 2026,
      sessionEndYear: 2027,
      validUntil: new Date('2027-06-30T00:00:00Z'),
      createdAt: new Date('2026-07-01T10:00:00Z'),
      updatedAt: new Date('2026-07-01T10:00:00Z'),
    });

    const req = makeRequest('student_token_12345');
    const res = await GET(req, makeParams('pay_victim'));
    expect(res.status).toBe(403);

    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe('Access denied');
  });

  it('6. Rejects moderator lacking payments.canViewTransactions permission with 403 Forbidden', async () => {
    mockVerifyApiAuth.mockResolvedValue({
      authenticated: true,
      uid: 'mod_limited_uid',
      role: 'moderator',
      email: 'mod@adtu.ac.in',
      name: 'Limited Moderator',
    });
    mockRequireModeratorPermission.mockResolvedValue(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    );

    const req = makeRequest('mod_token_12345');
    const res = await GET(req, makeParams('pay_123'));
    expect(res.status).toBe(403);
    expect(mockGetPaymentDetails).not.toHaveBeenCalled();
  });

  it('7. Allows student to view their own payment record (matching studentUid)', async () => {
    const ownStudentUid = 'student_owner_uid';
    mockVerifyApiAuth.mockResolvedValue({
      authenticated: true,
      uid: ownStudentUid,
      role: 'student',
      email: 'owner@adtu.ac.in',
      name: 'Legitimate Owner',
    });
    mockGetPaymentDetails.mockResolvedValue({
      paymentId: 'pay_own',
      studentUid: ownStudentUid,
      studentName: 'Legitimate Owner',
      studentId: 'STUD001',
      amount: 15000,
      method: 'Online',
      status: 'Completed',
      durationYears: 1,
      sessionStartYear: 2026,
      sessionEndYear: 2027,
      validUntil: new Date('2027-06-30T00:00:00Z'),
      createdAt: new Date('2026-07-01T10:00:00Z'),
      updatedAt: new Date('2026-07-01T10:00:00Z'),
    });

    const req = makeRequest('owner_token_12345');
    const res = await GET(req, makeParams('pay_own'));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.paymentId).toBe('pay_own');
    expect(body.data.studentUid).toBe(ownStudentUid);
    expect(body.data.validUntil).toBe('2027-06-30T00:00:00.000Z');
  });

  it('8. Allows admin to view any payment record (including Duplicate_Pending_Refund)', async () => {
    mockVerifyApiAuth.mockResolvedValue({
      authenticated: true,
      uid: 'admin_uid',
      role: 'admin',
      email: 'admin@adtu.ac.in',
      name: 'Admin',
    });
    mockGetPaymentDetails.mockResolvedValue({
      paymentId: 'pay_duplicate_123',
      studentUid: 'student_abc',
      studentName: 'Commuter Student',
      studentId: 'COMMUTER001',
      amount: 15000,
      method: 'Online',
      status: 'Duplicate_Pending_Refund',
      durationYears: 1,
      sessionStartYear: 2026,
      sessionEndYear: 2027,
      validUntil: new Date('2027-06-30T00:00:00Z'),
      createdAt: new Date('2026-07-01T10:00:00Z'),
      updatedAt: new Date('2026-07-01T10:00:00Z'),
    });

    const req = makeRequest('admin_token_12345');
    const res = await GET(req, makeParams('pay_duplicate_123'));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.status).toBe('Duplicate_Pending_Refund');
    expect(body.data.amount).toBe(15000);
  });

  it('9. Allows permitted moderator to view any payment record with approver info', async () => {
    mockVerifyApiAuth.mockResolvedValue({
      authenticated: true,
      uid: 'mod_uid',
      role: 'moderator',
      email: 'mod@adtu.ac.in',
      name: 'Staff Moderator',
    });
    mockGetPaymentDetails.mockResolvedValue({
      paymentId: 'pay_offline_approved',
      studentUid: 'student_xyz',
      studentName: 'Offline Commuter',
      studentId: 'COMMUTER002',
      amount: 12000,
      method: 'Offline',
      status: 'Completed',
      durationYears: 1,
      sessionStartYear: 2026,
      sessionEndYear: 2027,
      validUntil: new Date('2027-06-30T00:00:00Z'),
      createdAt: new Date('2026-07-01T10:00:00Z'),
      updatedAt: new Date('2026-07-01T10:00:00Z'),
      approver: {
        userId: 'mod_uid',
        name: 'Staff Moderator',
        empId: 'MOD01',
        role: 'moderator',
        approvedAt: new Date('2026-07-01T12:00:00Z'),
      },
    });

    const req = makeRequest('mod_token_12345');
    const res = await GET(req, makeParams('pay_offline_approved'));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.approver.name).toBe('Staff Moderator');
    expect(body.data.approver.approvedAt).toBe('2026-07-01T12:00:00.000Z');
  });
});
