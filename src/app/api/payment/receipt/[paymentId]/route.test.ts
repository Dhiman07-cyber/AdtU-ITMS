import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { paymentsSupabaseService, type PaymentRecord } from '@/lib/services/payments-supabase';
import { generateReceiptPdf } from '@/lib/services/receipt.service';
import { GET } from './route';

vi.mock('@/lib/security/api-auth', () => ({ verifyApiAuth: vi.fn() }));
vi.mock('@/lib/security/moderator-permissions', () => ({ getModeratorPermissions: vi.fn() }));
vi.mock('@/lib/security/rate-limiter', () => ({
  checkRateLimit: () => ({ allowed: true }),
  createRateLimitId: () => 'fixture-receipt-limit',
}));
vi.mock('@/lib/services/payments-supabase', () => ({
  paymentsSupabaseService: { getPaymentById: vi.fn() },
}));
vi.mock('@/lib/services/receipt.service', () => ({
  generateReceiptPdf: vi.fn(),
  formatReceiptCode: (p: PaymentRecord) => `ADTU-${p.payment_id}`,
}));

const payment: PaymentRecord = {
  id: 'record-one',
  payment_id: 'receipt-one',
  student_uid: 'owner-uid',
  student_id: 'enrollment-one',
  status: 'Completed',
};

function requestReceipt() {
  return GET(new NextRequest('http://localhost/api/payment/receipt/receipt-one'), {
    params: Promise.resolve({ paymentId: payment.payment_id }),
  });
}

describe('receipt download ownership', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(verifyApiAuth).mockResolvedValue({
      authenticated: true, uid: 'owner-uid', role: 'student', email: 'fixture@example.test', name: 'Fixture',
    });
    vi.mocked(paymentsSupabaseService.getPaymentById).mockResolvedValue(payment);
    vi.mocked(generateReceiptPdf).mockResolvedValue(Buffer.from('%PDF fixture'));
  });

  it('serves a completed receipt to the ledger owner', async () => {
    const response = await requestReceipt();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(generateReceiptPdf).toHaveBeenCalledWith(payment);
  });

  it('denies a different student before revealing payment status or generating a document', async () => {
    vi.mocked(verifyApiAuth).mockResolvedValue({
      authenticated: true, uid: 'other-uid', role: 'student', email: 'other@example.test', name: 'Other',
    });
    vi.mocked(paymentsSupabaseService.getPaymentById).mockResolvedValue({ ...payment, status: 'Pending' });
    const response = await requestReceipt();
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'Forbidden' });
    expect(generateReceiptPdf).not.toHaveBeenCalled();
  });

  it('requires a stored owner for student self-service on a historical receipt', async () => {
    vi.mocked(paymentsSupabaseService.getPaymentById).mockResolvedValue({ ...payment, student_uid: '' });
    expect((await requestReceipt()).status).toBe(403);
    expect(generateReceiptPdf).not.toHaveBeenCalled();
  });

  it('allows an administrator to retrieve a completed historical receipt without an owner', async () => {
    vi.mocked(verifyApiAuth).mockResolvedValue({
      authenticated: true, uid: 'admin-uid', role: 'admin', email: 'staff@example.test', name: 'Staff',
    });
    vi.mocked(paymentsSupabaseService.getPaymentById).mockResolvedValue({ ...payment, student_uid: '' });
    expect((await requestReceipt()).status).toBe(200);
  });
});
