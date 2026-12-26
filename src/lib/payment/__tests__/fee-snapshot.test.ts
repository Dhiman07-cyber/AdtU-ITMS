import { describe, expect, it } from 'vitest';
import { createAuthoritativeFeeSnapshot, readAuthoritativeFeeSnapshot, rupeesToPaise } from '../fee-snapshot';

describe('authoritative fee snapshots', () => {
  it('converts only positive INR rupee amounts with at most two decimal places', () => {
    expect(rupeesToPaise(6000)).toBe(600000);
    expect(rupeesToPaise(1.25)).toBe(125);
    expect(rupeesToPaise(0)).toBeNull();
    expect(rupeesToPaise(-1)).toBeNull();
    expect(rupeesToPaise(1.001)).toBeNull();
    expect(rupeesToPaise(Number.MAX_SAFE_INTEGER)).toBeNull();
  });

  it('creates a versioned snapshot and rejects mismatched or invalid stored facts', () => {
    const snapshot = createAuthoritativeFeeSnapshot({
      amountPerYearRupees: 6000,
      academicCycleStartYear: 2026,
      purpose: 'new_registration',
      feeRevisionId: 'fee-revision-3',
      durationYears: 2,
      feeVersion: 3,
      feeUpdatedAt: '2026-02-01T00:00:00.000Z',
      capturedAt: '2026-03-01T00:00:00.000Z',
    });

    expect(snapshot).toMatchObject({
      currency: 'INR',
      amountPerYearPaise: 600000,
      totalAmountPaise: 1200000,
      durationYears: 2,
      feeVersion: 3,
    });
    expect(readAuthoritativeFeeSnapshot(snapshot)).toEqual(snapshot);
    expect(readAuthoritativeFeeSnapshot({ ...snapshot!, totalAmountPaise: 1 })).toBeNull();
    expect(createAuthoritativeFeeSnapshot({
      amountPerYearRupees: 6000,
      academicCycleStartYear: 2026,
      purpose: 'new_registration',
      feeRevisionId: 'fee-revision-3',
      durationYears: 0,
      feeVersion: 3,
      feeUpdatedAt: '2026-02-01T00:00:00.000Z',
    })).toBeNull();
    expect(createAuthoritativeFeeSnapshot({
      amountPerYearRupees: 6000,
      academicCycleStartYear: 2026,
      purpose: 'renewal',
      feeRevisionId: 'fee-revision-3',
      durationYears: 1,
      feeVersion: 3,
      feeUpdatedAt: '2026-02-01T00:00:00.000Z',
      capturedAt: 'invalid',
    })).toBeNull();
    expect(readAuthoritativeFeeSnapshot({ ...snapshot!, capturedAt: '' })).toBeNull();
  });
});
