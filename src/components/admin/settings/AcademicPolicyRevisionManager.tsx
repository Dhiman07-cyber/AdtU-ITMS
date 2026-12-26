'use client';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/auth-context';
import { useToast } from '@/contexts/toast-context';
import { useEffect, useMemo, useState } from 'react';

type Revision = {
  id: string;
  academic_cycle_start_year: number;
  revision: number;
  status: 'draft' | 'published';
  effective_from: string;
  policy: Record<string, unknown>;
  created_by?: string;
  draft_version?: number;
  published_by?: string | null;
  inProgressApplicationCount?: number;
};
type UnboundApplication = {
  application_id: string;
  applicant_uid: string;
  state: string;
  created_at: string;
  session_start_year: number;
};
type BoundApplication = {
  application_id: string;
  state: string;
  created_at: string;
  academic_policy_revision_id: string;
  policyRevision: number | null;
  usesEarlierRevision: boolean;
};

function futureLocalDateTime() {
  const date = new Date(Date.now() + 10 * 60 * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export default function AcademicPolicyRevisionManager() {
  const { currentUser } = useAuth();
  const { showToast } = useToast();
  const [cycleStartYear, setCycleStartYear] = useState(new Date().getUTCFullYear());
  const [effectiveFrom, setEffectiveFrom] = useState(futureLocalDateTime);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [activePolicy, setActivePolicy] = useState<Revision | null>(null);
  const [expectedCurrentRevision, setExpectedCurrentRevision] = useState(0);
  const [unboundApplications, setUnboundApplications] = useState<UnboundApplication[]>([]);
  const [earlierRevisionApplications, setEarlierRevisionApplications] = useState<BoundApplication[]>([]);
  const [reconcileRevisionId, setReconcileRevisionId] = useState('');
  const [reconcileReason, setReconcileReason] = useState('');
  const [draftId, setDraftId] = useState('');
  const [draftVersion, setDraftVersion] = useState(1);
  const [policyText, setPolicyText] = useState('');
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const latestDraft = useMemo(() => revisions.find((revision) => revision.status === 'draft') || null, [revisions]);

  const load = async () => {
    setLoading(true);
    try {
      const token = await currentUser?.getIdToken();
      const response = await fetch(`/api/admin/academic-policy-revisions?cycleStartYear=${cycleStartYear}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        cache: 'no-store',
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to load academic policy revisions');
      const items = Array.isArray(data.revisions) ? data.revisions : [];
      setRevisions(items);
      setActivePolicy(data.activePolicy || null);
      setExpectedCurrentRevision(Number(data.currentRevision || 0));
      const unbound = Array.isArray(data.unboundApplications) ? data.unboundApplications : [];
      setUnboundApplications(unbound);
      setEarlierRevisionApplications(Array.isArray(data.earlierRevisionApplications) ? data.earlierRevisionApplications : []);

      const draft = items.find((revision: Revision) => revision.status === 'draft') || null;
      const source = draft || data.activePolicy;
      if (source) {
        setPolicyText(JSON.stringify(source.policy, null, 2));
        setEffectiveFrom(new Date(new Date(source.effective_from).getTime() - new Date(source.effective_from).getTimezoneOffset() * 60000).toISOString().slice(0, 16));
      } else {
        // The legacy global value is used only as a visible draft template.
        // It never authorizes eligibility or payment until explicitly published.
        const legacyResponse = await fetch('/api/settings/deadline-config', { cache: 'no-store' });
        const legacyData = await legacyResponse.json();
        if (!legacyResponse.ok || !legacyData.config) throw new Error('No policy template is available. Reconcile configuration before publishing this cycle.');
        setPolicyText(JSON.stringify(legacyData.config, null, 2));
        setEffectiveFrom(futureLocalDateTime());
      }
      setDraftId(draft?.id || '');
      setDraftVersion(Number(draft?.draft_version || 1));
      const activePublished = items.find((revision: Revision) => revision.id === data.activePolicy?.id);
      const latestPublished = items.find((revision: Revision) => revision.status === 'published');
      setReconcileRevisionId(activePublished?.id || latestPublished?.id || '');
      setDirty(false);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Failed to load policy revisions', 'error');
      setRevisions([]);
      setActivePolicy(null);
      setDraftId('');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (currentUser) void load();
  }, [currentUser, cycleStartYear]);

  const mutate = async (payload: Record<string, unknown>) => {
    const token = await currentUser?.getIdToken();
    const response = await fetch('/api/admin/academic-policy-revisions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok || data.success !== true) throw new Error(data.code || data.error || 'Academic policy action failed');
    return data;
  };

  const saveDraft = async () => {
    let policy: Record<string, unknown>;
    try {
      policy = JSON.parse(policyText);
    } catch {
      showToast('Policy JSON is not valid.', 'error');
      return;
    }
    setSaving(true);
    try {
      const effective = new Date(effectiveFrom).toISOString();
      if (draftId) {
        const result = await mutate({ action: 'update-draft', revisionId: draftId, expectedDraftVersion: draftVersion, effectiveFrom: effective, policy });
        setDraftVersion(Number(result.draftVersion || draftVersion + 1));
      } else {
        const result = await mutate({ action: 'create-draft', cycleStartYear, effectiveFrom: effective, policy });
        setDraftId(String(result.id));
        setDraftVersion(Number(result.draftVersion || 1));
      }
      setDirty(false);
      showToast('Academic policy draft saved.', 'success');
      await load();
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Academic policy draft could not be saved.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const publishDraft = async () => {
    if (!draftId || dirty) {
      showToast('Save the draft before publishing it.', 'error');
      return;
    }
    setSaving(true);
    try {
      await mutate({ action: 'publish', revisionId: draftId, expectedCurrentRevision, expectedDraftVersion: draftVersion });
      showToast('Academic policy revision published.', 'success');
      await load();
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Academic policy revision could not be published.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const reconcileApplication = async (applicationId: string) => {
    if (!reconcileRevisionId || reconcileReason.trim().length < 10) {
      showToast('Select a published revision and enter a reconciliation reason of at least 10 characters.', 'error');
      return;
    }
    setSaving(true);
    try {
      await mutate({ action: 'reconcile-application', applicationId, revisionId: reconcileRevisionId, reason: reconcileReason.trim() });
      showToast(`Application ${applicationId} was reconciled and audited.`, 'success');
      await load();
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Application reconciliation failed.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Academic Policy Revisions</CardTitle>
        <CardDescription>Prepare and publish immutable policy snapshots for one academic cycle. Existing bound applications keep their revision.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <Label htmlFor="academicCycle">Academic cycle start year</Label>
            <Input id="academicCycle" type="number" min="2000" max="2200" value={cycleStartYear}
              onChange={(event) => setCycleStartYear(Number(event.target.value))} />
          </div>
          <div>
            <Label htmlFor="academicEffectiveFrom">Effective from</Label>
            <Input id="academicEffectiveFrom" type="datetime-local" value={effectiveFrom}
              onChange={(event) => { setEffectiveFrom(event.target.value); setDirty(true); }} />
          </div>
          <div className="rounded-md border p-3 text-sm">
            <div>Latest published revision: {expectedCurrentRevision}</div>
            <div>Unbound applications: {unboundApplications.length}</div>
            <div>Active revision: {activePolicy?.revision ?? 'none'}</div>
          </div>
        </div>

        <div>
          <Label htmlFor="academicPolicyJson">Proposed policy snapshot (JSON)</Label>
          <textarea id="academicPolicyJson" value={policyText}
            onChange={(event) => { setPolicyText(event.target.value); setDirty(true); }}
            className="mt-1 min-h-[280px] w-full rounded-md border border-input bg-background p-3 font-mono text-xs"
            spellCheck={false} />
          <p className="mt-1 text-xs text-muted-foreground">Review the full cycle policy values before saving and publishing. Publication requires a future effective time.</p>
        </div>

        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={loading || saving} onClick={() => void load()}>{loading ? 'Loading…' : 'Reload'}</Button>
          <Button variant="outline" disabled={loading || saving} onClick={() => void saveDraft()}>{saving ? 'Saving…' : draftId ? 'Save Draft' : 'Create Draft'}</Button>
          <Button disabled={loading || saving || !latestDraft || dirty} onClick={() => void publishDraft()}>{saving ? 'Publishing…' : 'Publish Revision'}</Button>
        </div>

        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-left text-sm">
            <thead><tr className="border-b bg-muted/50"><th className="p-2">Revision</th><th className="p-2">Status</th><th className="p-2">Effective</th><th className="p-2">In-progress apps</th><th className="p-2">Publisher</th></tr></thead>
            <tbody>
              {revisions.map((revision) => (
                <tr key={revision.id} className="border-b last:border-0">
                  <td className="p-2">{revision.revision}</td>
                  <td className="p-2">{revision.status}</td>
                  <td className="p-2">{new Date(revision.effective_from).toLocaleString()}</td>
                  <td className="p-2">{revision.inProgressApplicationCount ?? 0}</td>
                  <td className="p-2">{revision.published_by || revision.created_by || '—'}</td>
                </tr>
              ))}
              {!revisions.length && <tr><td colSpan={5} className="p-4 text-center text-muted-foreground">No revisions are published for this cycle.</td></tr>}
            </tbody>
          </table>
        </div>
        {earlierRevisionApplications.length > 0 && (
          <section className="space-y-2 rounded-md border border-blue-500/40 p-3">
            <div>
              <h3 className="font-semibold">In-progress applications using earlier revisions</h3>
              <p className="text-xs text-muted-foreground">These applications stay bound to the revision recorded when they began. Review before publishing a replacement for this cycle.</p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead><tr className="border-b"><th className="p-2">Application</th><th className="p-2">State</th><th className="p-2">Bound revision</th><th className="p-2">Created</th></tr></thead>
                <tbody>{earlierRevisionApplications.map((application) => (
                  <tr key={application.application_id} className="border-b last:border-0">
                    <td className="p-2">{application.application_id}</td>
                    <td className="p-2">{application.state}</td>
                    <td className="p-2">{application.policyRevision ?? 'Unknown'}</td>
                    <td className="p-2">{new Date(application.created_at).toLocaleDateString()}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </section>
        )}
        {unboundApplications.length > 0 && (
          <section className="space-y-3 rounded-md border border-amber-500/40 p-3">
            <div>
              <h3 className="font-semibold">Legacy application reconciliation</h3>
              <p className="text-xs text-muted-foreground">These applications predate policy binding. Review each record and select a revision from documented evidence. Reconciliation is audited and cannot be undone.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="reconcileRevision">Published revision</Label>
                <select id="reconcileRevision" className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={reconcileRevisionId} onChange={(event) => setReconcileRevisionId(event.target.value)}>
                  <option value="">Select revision</option>
                  {revisions.filter((revision) => revision.status === 'published').map((revision) => (
                    <option key={revision.id} value={revision.id}>Revision {revision.revision} · {new Date(revision.effective_from).toLocaleString()}</option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor="reconcileReason">Audit reason</Label>
                <Input id="reconcileReason" value={reconcileReason} onChange={(event) => setReconcileReason(event.target.value)} minLength={10} />
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead><tr className="border-b"><th className="p-2">Application</th><th className="p-2">State</th><th className="p-2">Created</th><th className="p-2">Action</th></tr></thead>
                <tbody>{unboundApplications.map((application) => (
                  <tr key={application.application_id} className="border-b last:border-0">
                    <td className="p-2">{application.application_id}</td>
                    <td className="p-2">{application.state}</td>
                    <td className="p-2">{new Date(application.created_at).toLocaleDateString()}</td>
                    <td className="p-2"><Button size="sm" variant="outline" disabled={saving || !reconcileRevisionId || reconcileReason.trim().length < 10}
                      onClick={() => void reconcileApplication(application.application_id)}>Reconcile</Button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </section>
        )}
      </CardContent>
    </Card>
  );
}
