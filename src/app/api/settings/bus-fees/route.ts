import {
  cancelPendingBusFeeRevision,
  getBusFeeHistory,
  getBusFeeState,
  getCurrentBusFee,
  updateBusFee,
} from '@/lib/bus-fee-service';
import { withSecurity } from '@/lib/security/api-security';
import { RateLimits } from '@/lib/security/rate-limiter';
import { BusFeeUpdateSchema, CancelBusFeeSchema } from '@/lib/security/validation-schemas';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

const querySchema = z.object({
  cycleStartYear: z.coerce.number().int().min(2000).max(2200).optional(),
  purpose: z.enum(['all', 'new_registration', 'renewal']).default('all'),
  history: z.coerce.boolean().default(false),
  exact: z.coerce.boolean().default(false),
});

export async function GET(request: NextRequest) {
  const parsed = querySchema.safeParse({
    cycleStartYear: request.nextUrl.searchParams.get('cycleStartYear') || undefined,
    purpose: request.nextUrl.searchParams.get('purpose') || 'all',
    history: request.nextUrl.searchParams.get('history') === 'true',
    exact: request.nextUrl.searchParams.get('exact') === 'true',
  });
  if (!parsed.success) {
    return NextResponse.json({ message: 'The academic cycle or fee purpose is invalid.' }, { status: 400 });
  }

  try {
    let { cycleStartYear, purpose, history, exact } = parsed.data;
    if (cycleStartYear === undefined) {
      const { resolveCurrentAcademicPolicyRevision } = await import('@/domains/calendar/services/academic-policy.service');
      const currentPolicy = await resolveCurrentAcademicPolicyRevision().catch(() => null);
      if (!currentPolicy) {
        return NextResponse.json({ message: 'No unambiguous published academic policy exists for the current cycle.' }, { status: 409 });
      }
      cycleStartYear = currentPolicy.academic_cycle_start_year;
    }

    const stripCreator = <T extends Record<string, any> | null | undefined>(item: T): T => {
      if (!item || typeof item !== 'object') return item;
      const { createdBy: _c, updatedBy: _u, ...rest } = item;
      return rest as T;
    };

    const state = await getBusFeeState(cycleStartYear, purpose);
    // Match resolve_bus_fee_revision semantics (exact purpose first, fallback to 'all')
    // for consumer lookups so UI fees stay strictly consistent with checkout/renewal APIs.
    // Admin editor requests exact=true so optimistic locking and overrides remain scope-isolated.
    const effectiveActive = (!exact && purpose !== 'all' && !state.active)
      ? await getCurrentBusFee(cycleStartYear, purpose).catch(() => null)
      : state.active;
    const rawHistory = history ? await getBusFeeHistory(cycleStartYear, purpose) : undefined;
    return NextResponse.json(
      {
        success: true,
        cycleStartYear,
        purpose,
        amount: effectiveActive?.amount ?? null,
        fees: effectiveActive?.amount ?? null,
        activeRevision: effectiveActive?.version ?? null,
        activeRevisionId: effectiveActive?.id ?? null,
        activeEffectiveFrom: effectiveActive?.updatedAt ?? null,
        activePurpose: effectiveActive?.purpose ?? null,
        exactActive: stripCreator(state.active as any),
        currentRevision: stripCreator(state.currentRevision as any),
        pendingRevision: stripCreator(state.pending as any),
        backups: Array.isArray(state.backups) ? state.backups.map((b: any) => stripCreator(b)) : state.backups,
        minLeadTimeMinutes: state.minLeadTimeMinutes,
        revisions: Array.isArray(rawHistory) ? rawHistory.map((r: any) => stripCreator(r)) : rawHistory,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    console.error('[bus-fees] Failed to read fee revisions:', error);
    return NextResponse.json({ message: 'Cycle-scoped bus fee revisions are temporarily unavailable.' }, { status: 503 });
  }
}

export const POST = withSecurity(
  async (_request, { auth, body }) => {
    const update = body as z.infer<typeof BusFeeUpdateSchema>;
    const result = await updateBusFee(
      auth.uid,
      update.amount,
      update.cycleStartYear,
      update.expectedVersion,
      update.effectiveFrom,
      update.purpose,
    );
    if (!result.success) {
      const conflictCodes = new Set([
        'STALE_FEE_REVISION',
        'AMBIGUOUS_FEE_EFFECTIVE_DATE',
        'PENDING_FEE_REVISION_EXISTS',
      ]);
      const status = conflictCodes.has(result.code || '') ? 409 : 400;
      return NextResponse.json(
        {
          message: result.error,
          code: result.code,
          pendingRevision: result.pendingRevision,
          minEffectiveFrom: result.minEffectiveFrom,
        },
        { status },
      );
    }

    // Notifications are intentionally NOT sent on schedule — they fire only
    // once effective_from arrives via claim_due_bus_fee_notifications().
    const state = await getBusFeeState(update.cycleStartYear, update.purpose).catch(() => null);
    return NextResponse.json({
      success: true,
      message: 'Bus fee update scheduled. Notifications will be sent automatically once it takes effect.',
      cycleStartYear: update.cycleStartYear,
      purpose: update.purpose,
      revision: result.revision,
      effectiveFrom: update.effectiveFrom,
      notificationScheduled: true,
      pendingRevision: state?.pending ?? null,
      backups: state?.backups ?? [],
    });
  },
  {
    requiredRoles: ['admin'],
    schema: BusFeeUpdateSchema,
    rateLimit: RateLimits.UPDATE,
  },
);

export const DELETE = withSecurity(
  async (_request, { auth, body }) => {
    const payload = body as z.infer<typeof CancelBusFeeSchema>;
    const result = await cancelPendingBusFeeRevision(
      auth.uid,
      payload.revisionId,
      payload.cycleStartYear,
      payload.purpose,
    );
    if (!result.success) {
      const status = result.code === 'FEE_REVISION_ALREADY_ACTIVE' ? 409 : 400;
      return NextResponse.json({ message: result.error, code: result.code }, { status });
    }
    const state = await getBusFeeState(payload.cycleStartYear, payload.purpose).catch(() => null);
    return NextResponse.json({
      success: true,
      message: 'Scheduled fee update cancelled. Previous active fee and backups remain unchanged.',
      cancelledAmount: result.cancelledAmount,
      currentRevision: state?.currentRevision ?? null,
      pendingRevision: state?.pending ?? null,
      backups: state?.backups ?? [],
    });
  },
  {
    requiredRoles: ['admin'],
    schema: CancelBusFeeSchema,
    rateLimit: RateLimits.UPDATE,
  },
);
