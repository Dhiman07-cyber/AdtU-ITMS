export type AuthoritativeFeeSnapshot = {
  currency: 'INR';
  academicCycleStartYear: number;
  purpose: 'new_registration' | 'renewal';
  feeRevisionId: string;
  amountPerYearPaise: number;
  totalAmountPaise: number;
  durationYears: number;
  feeVersion: number;
  feeUpdatedAt: string;
  capturedAt: string;
};

export function rupeesToPaise(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const scaled = value * 100;
  const rounded = Math.round(scaled);
  if (!Number.isSafeInteger(rounded) || rounded <= 0 || Math.abs(scaled - rounded) > 1e-7) return null;
  return rounded;
}

export function createAuthoritativeFeeSnapshot(input: {
  amountPerYearRupees: unknown;
  academicCycleStartYear: number;
  purpose: 'new_registration' | 'renewal';
  feeRevisionId: string;
  durationYears: number;
  feeVersion: number;
  feeUpdatedAt: string;
  capturedAt?: string;
}): AuthoritativeFeeSnapshot | null {
  const amountPerYearPaise = rupeesToPaise(input.amountPerYearRupees);
  const capturedAt = input.capturedAt ?? new Date().toISOString();
  if (
    amountPerYearPaise === null ||
    !Number.isInteger(input.academicCycleStartYear) || input.academicCycleStartYear < 2000 || input.academicCycleStartYear > 2200 ||
    (input.purpose !== 'new_registration' && input.purpose !== 'renewal') ||
    typeof input.feeRevisionId !== 'string' || input.feeRevisionId.length < 1 ||
    !Number.isInteger(input.durationYears) || input.durationYears < 1 || input.durationYears > 10 ||
    !Number.isSafeInteger(input.feeVersion) || input.feeVersion < 1 ||
    !Number.isFinite(Date.parse(input.feeUpdatedAt)) ||
    !Number.isFinite(Date.parse(capturedAt))
  ) return null;

  const totalAmountPaise = amountPerYearPaise * input.durationYears;
  if (!Number.isSafeInteger(totalAmountPaise) || totalAmountPaise <= 0) return null;

  return {
    currency: 'INR',
    academicCycleStartYear: input.academicCycleStartYear,
    purpose: input.purpose,
    feeRevisionId: input.feeRevisionId,
    amountPerYearPaise,
    totalAmountPaise,
    durationYears: input.durationYears,
    feeVersion: input.feeVersion,
    feeUpdatedAt: input.feeUpdatedAt,
    capturedAt,
  };
}

export function readAuthoritativeFeeSnapshot(value: unknown): AuthoritativeFeeSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<AuthoritativeFeeSnapshot>;
  if (
    candidate.currency !== 'INR' ||
    !Number.isInteger(candidate.academicCycleStartYear) ||
    (candidate.purpose !== 'new_registration' && candidate.purpose !== 'renewal') ||
    typeof candidate.feeRevisionId !== 'string' || candidate.feeRevisionId.length < 1 ||
    typeof candidate.capturedAt !== 'string' ||
    !Number.isFinite(Date.parse(candidate.capturedAt))
  ) return null;
  const expected = createAuthoritativeFeeSnapshot({
    amountPerYearRupees: typeof candidate.amountPerYearPaise === 'number' ? candidate.amountPerYearPaise / 100 : null,
    academicCycleStartYear: Number(candidate.academicCycleStartYear),
    purpose: candidate.purpose,
    feeRevisionId: candidate.feeRevisionId,
    durationYears: Number(candidate.durationYears),
    feeVersion: Number(candidate.feeVersion),
    feeUpdatedAt: String(candidate.feeUpdatedAt || ''),
    capturedAt: String(candidate.capturedAt || ''),
  });
  if (!expected || expected.amountPerYearPaise !== candidate.amountPerYearPaise || expected.totalAmountPaise !== candidate.totalAmountPaise) return null;
  return expected;
}
