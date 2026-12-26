import { listAvailableAcademicPolicyCycles, resolveAcademicPolicyRevision, resolveCurrentAcademicPolicyRevision } from '@/domains/calendar/services/academic-policy.service';
import { NextRequest, NextResponse } from 'next/server';

export async function GET(request: NextRequest) {
  const rawCycle = request.nextUrl.searchParams.get('cycleStartYear');
  try {
    if (request.nextUrl.searchParams.get('available') === 'true') {
      const cycles = await listAvailableAcademicPolicyCycles();
      const current = await resolveCurrentAcademicPolicyRevision();
      return NextResponse.json({ cycles, currentCycleStartYear: current?.academic_cycle_start_year ?? null }, {
        headers: { 'Cache-Control': 'no-store' },
      });
    }
    const cycleStartYear = rawCycle === null ? undefined : Number(rawCycle);
    if (cycleStartYear !== undefined && (!Number.isInteger(cycleStartYear) || cycleStartYear < 2000 || cycleStartYear > 2200)) {
      return NextResponse.json({ error: 'Academic cycle start year is invalid.' }, { status: 400 });
    }
    const revision = cycleStartYear === undefined
      ? await resolveCurrentAcademicPolicyRevision()
      : await resolveAcademicPolicyRevision(cycleStartYear);
    if (!revision) return NextResponse.json({ error: 'No applicable published academic policy exists.' }, { status: 409 });
    return NextResponse.json({
      cycleStartYear: revision.academic_cycle_start_year,
      revisionId: revision.id,
      revision: revision.revision,
      effectiveFrom: revision.effective_from,
      policy: revision.policy,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[academic-policy] Resolution failed:', error);
    return NextResponse.json({ error: 'Academic policy resolution is temporarily unavailable.' }, { status: 503 });
  }
}
