import {
  cancelPendingAcademicPolicyRevision,
  createAcademicPolicyDraft,
  dispatchDueAcademicPolicyNotifications,
  MIN_POLICY_LEAD_TIME_MINUTES,
  publishAcademicPolicyImmediate,
  publishAcademicPolicyRevision,
  reconcileApplicationAcademicPolicy,
  updateAcademicPolicyDraft,
  validateAcademicPolicy,
} from '@/domains/calendar/services/academic-policy.service';
import { verifyApiAuth } from '@/lib/security/api-auth';
import { applyRateLimit, createRateLimitId, RateLimits } from '@/lib/security/rate-limiter';
import { getSupabaseServer } from '@/lib/supabase-server';
import { NextRequest, NextResponse } from 'next/server';

export async function GET(request: NextRequest) {
  const auth = await verifyApiAuth(request, ['admin']);
  if (!auth.authenticated) return auth.response;
  const rl = await applyRateLimit(createRateLimitId(auth.uid, 'academic-policy-revisions-get'), RateLimits.ADMIN);
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests.' }, { status: 429, headers: rl.headers });
  }
  const cycleStartYear = Number(request.nextUrl.searchParams.get('cycleStartYear'));
  if (!Number.isInteger(cycleStartYear) || cycleStartYear < 2000 || cycleStartYear > 2200) {
    return NextResponse.json({ error: 'A valid academic cycle start year is required.' }, { status: 400 });
  }

  try {
    // M5 FIX: Keep GET read-only (promotion & notification dispatch are driven by /api/cron/config-activation).
    const db = getSupabaseServer();
    const [{ data: revisions, error }, { data: unbound, count, error: reconciliationError }, { data: boundApps, error: boundError }] = await Promise.all([
      db.from('academic_policy_revisions')
        .select('id,academic_cycle_start_year,revision,status,effective_from,policy,created_by,created_at,published_by,published_at,draft_version,updated_at,notified_at')
        .eq('academic_cycle_start_year', cycleStartYear)
        .order('effective_from', { ascending: false })
        .order('revision', { ascending: false }),
      db.from('applications').select('application_id,applicant_uid,state,created_at,submitted_at,session_start_year', { count: 'exact' })
        .eq('session_start_year', cycleStartYear).is('academic_policy_revision_id', null)
        .order('created_at', { ascending: false }).limit(100),
      db.from('applications').select('application_id,state,created_at,academic_policy_revision_id')
        .eq('session_start_year', cycleStartYear).not('academic_policy_revision_id', 'is', null)
        .not('state', 'in', '(approved,rejected,expired)').order('created_at', { ascending: false }).limit(1000),
    ]);
    if (error) throw error;
    if (reconciliationError) throw reconciliationError;
    if (boundError) throw boundError;

    const nowMs = Date.now();
    const published = (revisions || []).filter((revision: any) => revision.status === 'published');
    const pendingPolicy = published.find((revision: any) => Date.parse(revision.effective_from) > nowMs) || null;
    const effectivePublished = published.filter((revision: any) => Date.parse(revision.effective_from) <= nowMs);
    const active = effectivePublished[0] || null;
    const backups = effectivePublished.slice(1, 3);
    const latestPublishedRevision = published.reduce((max: number, revision: any) => Math.max(max, Number(revision.revision) || 0), 0);
    const latestPublished = published.find((revision: any) => Number(revision.revision) === latestPublishedRevision);
    const revisionNumbers = new Map((revisions || []).map((revision: any) => [String(revision.id), Number(revision.revision)]));
    const boundApplications = (boundApps || []).map((application: any) => ({
      ...application,
      policyRevision: revisionNumbers.get(String(application.academic_policy_revision_id)) || null,
      usesEarlierRevision: Boolean(latestPublished && application.academic_policy_revision_id !== latestPublished.id),
    }));
    const revisionsWithUsage = (revisions || []).map((revision: any) => ({
      ...revision,
      inProgressApplicationCount: boundApplications.filter((application: any) => application.academic_policy_revision_id === revision.id).length,
    }));
    return NextResponse.json({
      revisions: revisionsWithUsage,
      activePolicy: active,
      pendingPolicy,
      backups,
      currentRevision: latestPublishedRevision,
      minLeadTimeMinutes: MIN_POLICY_LEAD_TIME_MINUTES,
      unboundApplications: unbound || [],
      unboundApplicationCount: count || 0,
      boundApplications,
      earlierRevisionApplications: boundApplications.filter((application: any) => application.usesEarlierRevision),
    });
  } catch (error) {
    console.error('[academic-policy-revisions] Failed to read cycle:', error);
    return NextResponse.json({ error: 'Academic policy revisions are temporarily unavailable.' }, { status: 503 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await verifyApiAuth(request, ['admin']);
  if (!auth.authenticated) return auth.response;
  const rl = await applyRateLimit(createRateLimitId(auth.uid, 'academic-policy-revisions-post'), RateLimits.CREATE);
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests.' }, { status: 429, headers: rl.headers });
  }

  try {
    const body = await request.json();
    if (body.action === 'schedule-policy') {
      if (!validateAcademicPolicy(body.policy)) {
        return NextResponse.json({ success: false, code: 'INVALID_ACADEMIC_POLICY', error: 'Policy values are invalid or incomplete.' }, { status: 400 });
      }
      const result = await publishAcademicPolicyImmediate({
        cycleStartYear: Number(body.cycleStartYear),
        expectedCurrentRevision: Number(body.expectedCurrentRevision),
        effectiveFrom: String(body.effectiveFrom || ''),
        policy: body.policy,
        actor: auth.uid,
      });
      const conflictCodes = ['STALE_ACADEMIC_POLICY', 'AMBIGUOUS_ACADEMIC_EFFECTIVE_DATE', 'PENDING_ACADEMIC_POLICY_EXISTS'];
      return NextResponse.json(
        result,
        { status: result?.success ? 201 : conflictCodes.includes(result?.code) ? 409 : 400 },
      );
    }
    if (body.action === 'cancel-pending') {
      const result = await cancelPendingAcademicPolicyRevision({
        revisionId: String(body.revisionId || ''),
        cycleStartYear: Number(body.cycleStartYear),
        actor: auth.uid,
      });
      const conflictCodes = ['ACADEMIC_POLICY_ALREADY_ACTIVE', 'ACADEMIC_POLICY_REFERENCED'];
      return NextResponse.json(
        result,
        { status: result?.success ? 200 : conflictCodes.includes(result?.code) ? 409 : 400 },
      );
    }
    if (body.action === 'create-draft') {
      if (!validateAcademicPolicy(body.policy)) {
        return NextResponse.json({ error: 'Policy values are invalid or incomplete.' }, { status: 400 });
      }
      const result = await createAcademicPolicyDraft({
        cycleStartYear: Number(body.cycleStartYear),
        effectiveFrom: String(body.effectiveFrom || ''),
        policy: body.policy,
        actor: auth.uid,
      });
      return NextResponse.json(result, { status: result?.success ? 201 : 400 });
    }
    if (body.action === 'publish') {
      const result = await publishAcademicPolicyRevision({
        revisionId: String(body.revisionId || ''),
        expectedCurrentRevision: Number(body.expectedCurrentRevision),
        expectedDraftVersion: Number(body.expectedDraftVersion),
        actor: auth.uid,
      });
      return NextResponse.json(result, { status: result?.success ? 200 : ['STALE_ACADEMIC_POLICY', 'STALE_ACADEMIC_DRAFT'].includes(result?.code) ? 409 : 400 });
    }
    if (body.action === 'update-draft') {
      if (!validateAcademicPolicy(body.policy)) {
        return NextResponse.json({ error: 'Policy values are invalid or incomplete.' }, { status: 400 });
      }
      const result = await updateAcademicPolicyDraft({
        revisionId: String(body.revisionId || ''),
        expectedDraftVersion: Number(body.expectedDraftVersion),
        effectiveFrom: String(body.effectiveFrom || ''),
        policy: body.policy,
      });
      return NextResponse.json(result, { status: result?.success ? 200 : result?.code === 'STALE_ACADEMIC_DRAFT' ? 409 : 400 });
    }
    if (body.action === 'reconcile-application') {
      const result = await reconcileApplicationAcademicPolicy({
        applicationId: String(body.applicationId || ''),
        revisionId: String(body.revisionId || ''),
        actor: auth.uid,
        reason: String(body.reason || ''),
      });
      return NextResponse.json(result, { status: result?.success ? 200 : 409 });
    }
    return NextResponse.json({ error: 'Unsupported academic policy action.' }, { status: 400 });
  } catch (error) {
    console.error('[academic-policy-revisions] Mutation failed:', error);
    return NextResponse.json({ error: 'Academic policy action could not be completed.' }, { status: 503 });
  }
}
