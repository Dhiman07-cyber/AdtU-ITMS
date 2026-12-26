import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  getById,
  getByRazorpayId,
  getByOrderId,
  updateMetadata,
  upsertPayment,
} = vi.hoisted(() => ({
  getById: vi.fn(),
  getByRazorpayId: vi.fn(),
  getByOrderId: vi.fn(),
  updateMetadata: vi.fn(),
  upsertPayment: vi.fn(),
}));

vi.mock('@/lib/services/payments-supabase', () => ({
  paymentsSupabaseService: {
    getPaymentById: getById,
    getPaymentByRazorpayId: getByRazorpayId,
    getPaymentByRazorpayOrderId: getByOrderId,
    updatePaymentMetadata: updateMetadata,
    upsertPayment,
  },
}));

vi.mock('@/lib/payment/payment.service', () => ({
  approveOfflinePayment: vi.fn(),
  createOfflinePaymentAtApproval: vi.fn(),
  createOnlinePayment: vi.fn(),
  getAllPayments: vi.fn(),
  getPaymentById: vi.fn(),
  getPaymentDetails: vi.fn(),
  getPaymentsByStudent: vi.fn(),
  getPendingPayments: vi.fn(),
  isPaymentProcessed: vi.fn(),
  processCapturedPayment: vi.fn(),
  rejectOfflinePayment: vi.fn(),
}));

import { getVerifiedOnlinePayment, markVerifiedOnlineEntitlementActive, upsertApprovalPayment } from '../services/payment.service';

const capturedPayment = {
  id: 'db-1',
  payment_id: 'order_1',
  student_uid: 'student-1',
  amount: 6000,
  currency: 'INR',
  method: 'Online' as const,
  status: 'Completed' as const,
  session_start_year: 2026,
  session_end_year: 2027,
  duration_years: 1,
  razorpay_payment_id: 'pay_1',
  razorpay_order_id: 'order_1',
};

describe('provider-confirmed payment binding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getById.mockResolvedValue(null);
    getByRazorpayId.mockResolvedValue(null);
    getByOrderId.mockResolvedValue(null);
    updateMetadata.mockResolvedValue(true);
  });

  it('requires a single completed, positive payment owned by the student and exact session', async () => {
    getById.mockResolvedValue(capturedPayment);
    getByOrderId.mockResolvedValue(capturedPayment);

    await expect(getVerifiedOnlinePayment({
      paymentId: 'pay_1',
      orderId: 'order_1',
      studentUid: 'student-1',
      sessionStartYear: 2026,
      sessionEndYear: 2027,
      durationYears: 1,
    })).resolves.toEqual(capturedPayment);

    await expect(getVerifiedOnlinePayment({ paymentId: 'pay_1', studentUid: 'other-student' })).resolves.toBeNull();
    await expect(getVerifiedOnlinePayment({ paymentId: 'pay_1', studentUid: 'student-1', sessionStartYear: 2025 })).resolves.toBeNull();
  });

  it('rejects zero-value completed records and refuses to create online completion from approval', async () => {
    getById.mockResolvedValue({ ...capturedPayment, amount: 0 });
    await expect(getVerifiedOnlinePayment({ paymentId: 'pay_1', studentUid: 'student-1' })).resolves.toBeNull();

    await expect(upsertApprovalPayment({
      paymentId: 'pay_1',
      studentUid: 'student-1',
      amount: 6000,
      method: 'Online',
      status: 'Completed',
    })).rejects.toThrow('provider capture evidence');
    expect(upsertPayment).not.toHaveBeenCalled();
  });

  it('marks entitlement only through a verified completed ledger row', async () => {
    getById.mockResolvedValue(capturedPayment);
    await expect(markVerifiedOnlineEntitlementActive({
      paymentId: 'order_1',
      studentUid: 'student-1',
      metadata: { application_id: 'app-1' },
    })).resolves.toBe(true);
    expect(updateMetadata).toHaveBeenCalledWith('order_1', expect.objectContaining({
      application_id: 'app-1',
      entitlement_status: 'active',
    }));
  });
});
