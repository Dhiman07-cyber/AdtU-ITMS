import { describe, expect, it } from 'vitest';
import {
  expandRazorpayOrderNotes,
  normalizeRazorpayOrderNotes,
} from '../razorpay-order-notes';

describe('razorpay-order-notes normalization', () => {
  it('reads canonical snake_case notes produced by create-order', () => {
    const res = normalizeRazorpayOrderNotes({
      user_id: 'uid-123',
      order_type: 'renewal',
      duration_years: '2',
      session_start_year: '2026',
      session_end_year: '2028',
      fee_revision_id: 'fee-rev-1',
      academic_policy_revision_id: 'pol-rev-9',
    });

    expect(res.userId).toBe('uid-123');
    expect(res.orderType).toBe('renewal');
    expect(res.rawPurpose).toBe('renewal');
    expect(res.durationYears).toBe(2);
    expect(res.sessionStartYear).toBe(2026);
    expect(res.sessionEndYear).toBe(2028);
    expect(res.feeRevisionId).toBe('fee-rev-1');
    expect(res.academicPolicyRevisionId).toBe('pol-rev-9');
  });

  it('maintains backward compatibility for historical camelCase notes', () => {
    const res = normalizeRazorpayOrderNotes({
      userId: 'legacy-uid',
      type: 'new_registration',
      durationYears: 1,
      sessionStartYear: 2025,
      sessionEndYear: 2026,
      enrollmentId: 'ADTU-001',
      studentName: 'Test Student',
    });

    expect(res.userId).toBe('legacy-uid');
    expect(res.orderType).toBe('new_registration');
    expect(res.durationYears).toBe(1);
    expect(res.sessionStartYear).toBe(2025);
    expect(res.sessionEndYear).toBe(2026);
    expect(res.enrollmentId).toBe('ADTU-001');
    expect(res.studentName).toBe('Test Student');
  });

  it('never fabricates missing fields', () => {
    const res = normalizeRazorpayOrderNotes({});
    expect(res.userId).toBe('');
    expect(res.orderType).toBe('');
    expect(res.durationYears).toBeUndefined();
    expect(res.sessionStartYear).toBeUndefined();
    expect(res.sessionEndYear).toBeUndefined();

    const expanded = expandRazorpayOrderNotes({ user_id: 'u1' });
    expect(expanded.userId).toBe('u1');
    expect(expanded.durationYears).toBeUndefined();
    expect(expanded.type).toBeUndefined();
  });

  it('expands snake_case notes with camelCase aliases while preserving originals', () => {
    const expanded = expandRazorpayOrderNotes({
      user_id: 'uid-99',
      order_type: 'renewal',
      duration_years: '1',
      session_start_year: '2026',
      session_end_year: '2027',
    });

    expect(expanded.user_id).toBe('uid-99');
    expect(expanded.userId).toBe('uid-99');
    expect(expanded.type).toBe('renewal');
    expect(expanded.purpose).toBe('renewal');
    expect(expanded.durationYears).toBe(1);
    expect(expanded.sessionStartYear).toBe(2026);
    expect(expanded.sessionEndYear).toBe(2027);
  });
});
