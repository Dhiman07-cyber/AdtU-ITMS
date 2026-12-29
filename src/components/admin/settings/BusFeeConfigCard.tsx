"use client";

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/auth-context';
import { useToast } from '@/contexts/toast-context';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  History,
  IndianRupee,
  Info,
  Loader2,
  Lock,
  RotateCcw,
  Save,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

interface FeeRevisionSummary {
  id: string;
  amount: number;
  effectiveFrom: string;
  createdBy: string;
  version: number;
  purpose: 'all' | 'new_registration' | 'renewal';
}

interface NoticeState {
  tone: 'warning' | 'info' | 'success';
  title: string;
  message: string;
  hint?: string;
}

const MIN_LEAD_MINUTES = 10;

function formatLocalDateTimeInput(offsetMinutes: number): string {
  const date = new Date(Date.now() + offsetMinutes * 60 * 1000);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

function formatReadableDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unknown';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatCountdown(targetIso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.parse(targetIso) - nowMs) / 1000));
  if (diffSec === 0) return 'Activating now...';
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
  return `${mins}m ${secs}s`;
}

export default function BusFeeConfigCard() {
  const { currentUser, userData } = useAuth();
  const { showToast } = useToast();

  const [cycleStartYear, setCycleStartYear] = useState<number>(new Date().getUTCFullYear());
  const [feePurpose, setFeePurpose] = useState<'all' | 'new_registration' | 'renewal'>('all');
  const [activeAmount, setActiveAmount] = useState<number | null>(null);
  const [activeEffectiveFrom, setActiveEffectiveFrom] = useState<string | null>(null);
  const [pendingRevision, setPendingRevision] = useState<FeeRevisionSummary | null>(null);
  const [backups, setBackups] = useState<FeeRevisionSummary[]>([]);
  const [expectedFeeVersion, setExpectedFeeVersion] = useState<number>(0);

  const [busFees, setBusFees] = useState<number>(0);
  const [effectiveFrom, setEffectiveFrom] = useState<string>(() => formatLocalDateTimeInput(15));
  const [loadingFees, setLoadingFees] = useState(true);
  const [savingFees, setSavingFees] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const mapFeeErrorToNotice = (code?: string, rawMessage?: string, minEffectiveIso?: string): NoticeState => {
    if (code === 'PENDING_FEE_REVISION_EXISTS') {
      return {
        tone: 'warning',
        title: 'A fee update is already scheduled',
        message:
          'Only one upcoming fee update is allowed at a time so students never face conflicting prices.',
        hint: 'Wait for the scheduled update to become active, or cancel it using the button above before scheduling a different amount.',
      };
    }
    if (code === 'MIN_LEAD_TIME_REQUIRED') {
      const earliest = minEffectiveIso
        ? formatReadableDateTime(minEffectiveIso)
        : `at least ${MIN_LEAD_MINUTES} minutes from now`;
      return {
        tone: 'warning',
        title: `Effective time must be at least ${MIN_LEAD_MINUTES} minutes ahead`,
        message:
          'This short safety window ensures admins always have time to double-check and cancel a mistake before students see the new price or receive announcements.',
        hint: `Choose ${earliest} or later, then try again.`,
      };
    }
    if (code === 'AMBIGUOUS_FEE_EFFECTIVE_DATE' || rawMessage?.includes('AMBIGUOUS_FEE_EFFECTIVE_DATE')) {
      return {
        tone: 'warning',
        title: 'Another fee update is already scheduled around this time',
        message:
          'To keep pricing clear and unambiguous, a new fee update cannot overlap or come before an existing revision.',
        hint: 'Choose a later Effective From date and time, or cancel the pending update above first.',
      };
    }
    if (code === 'UNCHANGED_FEE_AMOUNT' || rawMessage?.toLowerCase().includes('already ₹')) {
      return {
        tone: 'info',
        title: 'Fee amount has not changed',
        message: rawMessage || 'The amount you entered is already the active fee for this academic cycle.',
        hint: 'Enter a different annual fee amount if you want to schedule an update.',
      };
    }
    if (code === 'STALE_FEE_REVISION') {
      return {
        tone: 'info',
        title: 'This card was out of date',
        message: 'Another admin session updated the fee configuration since you opened this page.',
        hint: 'We have refreshed the latest values. Please review and try scheduling again.',
      };
    }
    return {
      tone: 'warning',
      title: 'Could not schedule fee update',
      message: rawMessage || 'Something prevented this fee update from being saved right now.',
      hint: 'Double-check your cycle year, fee amount, and Effective From time, then try again.',
    };
  };

  const loadBusFees = useCallback(async (silent = false) => {
    if (!silent) setLoadingFees(true);
    try {
      const response = await fetch(`/api/settings/bus-fees?cycleStartYear=${cycleStartYear}&purpose=${feePurpose}&exact=true`, {
        cache: 'no-store',
      });
      const data = await response.json();
      if (!response.ok) {
        setNotice(mapFeeErrorToNotice(data?.code, data?.message));
        return;
      }
      const nextActive = typeof data.amount === 'number' ? data.amount : null;
      setActiveAmount(nextActive);
      setActiveEffectiveFrom(data.activeEffectiveFrom || null);
      setPendingRevision(data.pendingRevision || null);
      setBackups(Array.isArray(data.backups) ? data.backups : []);
      setExpectedFeeVersion(Number(data.currentRevision || 0));
      setBusFees(nextActive ?? 0);
      setConfirmCancel(false);
    } catch (error) {
      setNotice(mapFeeErrorToNotice(undefined, error instanceof Error ? error.message : undefined));
    } finally {
      if (!silent) setLoadingFees(false);
    }
  }, [cycleStartYear, feePurpose]);

  useEffect(() => {
    if (currentUser && userData?.role === 'admin') {
      void loadBusFees();
    }
  }, [currentUser, userData?.role, loadBusFees]);

  // Live countdown while a pending revision is scheduled; auto-refresh once it matures.
  useEffect(() => {
    if (!pendingRevision) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= Date.parse(pendingRevision.effectiveFrom) + 1000) {
        clearInterval(timer);
        void loadBusFees(true);
        setNotice({
          tone: 'success',
          title: 'Scheduled fee update is now active',
          message: `₹${pendingRevision.amount.toLocaleString('en-IN')} is now the active fee for cycle ${cycleStartYear}. Excess old backups have been pruned and student notifications are queued.`,
        });
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [pendingRevision, cycleStartYear, loadBusFees]);

  const handleUpdateFees = async () => {
    setNotice(null);

    if (pendingRevision) {
      setNotice(mapFeeErrorToNotice('PENDING_FEE_REVISION_EXISTS'));
      return;
    }

    if (
      !Number.isInteger(cycleStartYear) ||
      cycleStartYear < 2000 ||
      cycleStartYear > 2200 ||
      busFees <= 0 ||
      !Number.isFinite(Date.parse(effectiveFrom))
    ) {
      setNotice({
        tone: 'warning',
        title: 'Please check your fee details',
        message: 'One or more fields are missing or invalid.',
        hint: 'Enter a valid academic cycle year, a positive fee amount, and a valid Effective From date and time.',
      });
      return;
    }

    const effectiveMs = new Date(effectiveFrom).getTime();
    if (effectiveMs < Date.now() + MIN_LEAD_MINUTES * 60 * 1000) {
      setNotice(
        mapFeeErrorToNotice(
          'MIN_LEAD_TIME_REQUIRED',
          undefined,
          new Date(Date.now() + MIN_LEAD_MINUTES * 60 * 1000).toISOString(),
        ),
      );
      return;
    }

    if (activeAmount !== null && Number(busFees) === Number(activeAmount)) {
      setNotice(
        mapFeeErrorToNotice(
          'UNCHANGED_FEE_AMOUNT',
          `Bus fee for academic cycle ${cycleStartYear} is already ₹${activeAmount.toLocaleString('en-IN')}.`,
        ),
      );
      return;
    }

    setSavingFees(true);
    try {
      const token = await currentUser?.getIdToken();
      const response = await fetch('/api/settings/bus-fees', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          amount: busFees,
          cycleStartYear,
          purpose: feePurpose,
          expectedVersion: expectedFeeVersion,
          effectiveFrom: new Date(effectiveFrom).toISOString(),
        }),
      });

      const result = await response.json();
      if (!response.ok) {
        if (result?.code === 'STALE_FEE_REVISION') {
          await loadBusFees(true);
        }
        setNotice(mapFeeErrorToNotice(result?.code, result?.message, result?.minEffectiveFrom));
        return;
      }

      const scheduledLabel = formatReadableDateTime(effectiveFrom);
      setNotice({
        tone: 'success',
        title: `Fee update scheduled for cycle ${cycleStartYear}`,
        message: `₹${busFees.toLocaleString('en-IN')} will automatically become active on ${scheduledLabel}. No notifications have been sent yet and your previous backups remain untouched.`,
        hint: 'If you spotted a mistake, click "Cancel Scheduled Update" above before that time arrives.',
      });
      showToast(`Bus fee update scheduled for cycle ${cycleStartYear}.`, 'success');
      await loadBusFees(true);
    } catch (error: any) {
      setNotice(mapFeeErrorToNotice(undefined, error?.message));
    } finally {
      setSavingFees(false);
    }
  };

  const handleCancelPending = async () => {
    if (!pendingRevision) return;
    setCancelling(true);
    setNotice(null);
    try {
      const token = await currentUser?.getIdToken();
      const response = await fetch('/api/settings/bus-fees', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          revisionId: pendingRevision.id,
          cycleStartYear,
          purpose: feePurpose,
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        setNotice(mapFeeErrorToNotice(result?.code, result?.message));
        await loadBusFees(true);
        return;
      }

      setConfirmCancel(false);
      setEffectiveFrom(formatLocalDateTimeInput(15));
      setNotice({
        tone: 'info',
        title: 'Scheduled fee update cancelled',
        message: `The pending change to ₹${pendingRevision.amount.toLocaleString('en-IN')} has been removed. Your active fee and previous backups were not affected, and no notifications were sent.`,
      });
      showToast('Scheduled fee update cancelled.', 'info');
      await loadBusFees(true);
    } catch (error: any) {
      setNotice(mapFeeErrorToNotice(undefined, error?.message));
    } finally {
      setCancelling(false);
    }
  };

  const handlePrefillBackup = (amount: number) => {
    if (pendingRevision) {
      setNotice(mapFeeErrorToNotice('PENDING_FEE_REVISION_EXISTS'));
      return;
    }
    setBusFees(amount);
    setEffectiveFrom(formatLocalDateTimeInput(15));
    setNotice({
      tone: 'info',
      title: `Ready to revert to ₹${amount.toLocaleString('en-IN')}`,
      message: `We pre-filled the backup fee of ₹${amount.toLocaleString('en-IN')} and set Effective From to 15 minutes ahead.`,
      hint: 'Adjust the Effective From time if needed and click "Publish Fee Update" to schedule this rollback.',
    });
  };

  const hasUnchangedAmount = activeAmount !== null && Number(busFees) === Number(activeAmount);
  const isLocked = Boolean(pendingRevision);
  const minDatetimeAttr = formatLocalDateTimeInput(MIN_LEAD_MINUTES);

  return (
    <section className="col-span-1 lg:col-span-2 p-5 md:p-6 bg-white dark:bg-[#14171F] rounded-2xl border border-slate-300/90 dark:border-white/10 shadow-sm space-y-5">
      {/* Header + Active Fee Pill */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-emerald-50 dark:bg-emerald-500/10 rounded-lg border border-emerald-200/70 dark:border-emerald-500/20">
            <IndianRupee className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div>
            <h2 className="text-slate-900 dark:text-white font-semibold text-lg">Bus Fee Configuration</h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Update or schedule annual bus fees. You can revert to your most recent backup anytime.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-500/25 shrink-0">
          <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <div className="leading-tight">
            <p className="text-[11px] font-semibold tracking-wide text-emerald-700 dark:text-emerald-300">
              Active fee
            </p>
            <p className="text-sm font-bold text-slate-900 dark:text-white">
              {loadingFees ? '...' : activeAmount !== null ? `₹${activeAmount.toLocaleString('en-IN')}` : 'Not set'}
              {activeEffectiveFrom && !loadingFees && (
                <span className="ml-1.5 text-[10px] font-normal text-slate-500 dark:text-slate-400">
                  since {formatReadableDateTime(activeEffectiveFrom)}
                </span>
              )}
            </p>
          </div>
        </div>
      </div>

      {/* Pending Scheduled Update Banner (Persists across reloads) */}
      {pendingRevision && (
        <div
          role="status"
          className="rounded-xl border border-amber-300/85 dark:border-amber-500/35 bg-amber-50/90 dark:bg-amber-950/25 p-4 space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-amber-500/15 border border-amber-500/25 shrink-0">
                <Clock className="h-4 w-4 text-amber-700 dark:text-amber-300" />
              </div>
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-bold text-amber-950 dark:text-amber-100">
                    Scheduled Update: ₹{pendingRevision.amount.toLocaleString('en-IN')}
                  </p>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-800 dark:text-amber-200 border border-amber-500/25 font-mono">
                    {formatCountdown(pendingRevision.effectiveFrom, nowMs)}
                  </span>
                </div>
                <p className="text-xs text-amber-900/90 dark:text-amber-200/90">
                  Takes effect on <strong>{formatReadableDateTime(pendingRevision.effectiveFrom)}</strong>.
                  Until then, students still pay{' '}
                  <strong>{activeAmount !== null ? `₹${activeAmount.toLocaleString('en-IN')}` : 'the current fee'}</strong>,
                  no notifications have been sent, and your old backups remain safely preserved.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {!confirmCancel ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setConfirmCancel(true)}
                  className="border-amber-400/80 text-amber-900 hover:bg-amber-100 dark:border-amber-500/40 dark:text-amber-200 dark:hover:bg-amber-500/15 h-8 text-xs font-semibold cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
                  Cancel Scheduled Update
                </Button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleCancelPending}
                    disabled={cancelling}
                    className="bg-rose-600 hover:bg-rose-700 text-white h-8 text-xs font-semibold cursor-pointer"
                  >
                    {cancelling ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : null}
                    Yes, Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirmCancel(false)}
                    disabled={cancelling}
                    className="h-8 text-xs cursor-pointer"
                  >
                    Keep
                  </Button>
                </div>
              )}
            </div>
          </div>

          <p className="flex items-center gap-1.5 text-[11px] font-medium text-amber-800 dark:text-amber-300 border-t border-amber-200/70 dark:border-amber-500/20 pt-2">
            <Lock className="h-3.5 w-3.5 shrink-0" />
            Publishing new fee changes is locked until this update activates or is cancelled.
          </p>
        </div>
      )}

      {/* Inputs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor="feeCycle" className="text-xs font-medium text-slate-700 dark:text-gray-300">
            Academic Cycle Year
          </Label>
          <Input
            id="feeCycle"
            type="number"
            min="2000"
            max="2200"
            step="1"
            value={cycleStartYear}
            onChange={(e) => {
              setNotice(null);
              setCycleStartYear(Number(e.target.value));
            }}
            className="bg-white dark:bg-[#0B0D12] border-slate-200 dark:border-white/10 text-slate-900 dark:text-white h-10 cursor-pointer"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="feePurpose" className="text-xs font-medium text-slate-700 dark:text-gray-300">
            Payment Purpose
          </Label>
          <select
            id="feePurpose"
            value={feePurpose}
            onChange={(e) => {
              setNotice(null);
              setFeePurpose(e.target.value as typeof feePurpose);
            }}
            className="w-full h-10 rounded-md border border-slate-200 dark:border-white/10 bg-white dark:bg-[#0B0D12] text-slate-900 dark:text-white px-3 text-sm cursor-pointer"
          >
            <option value="all">All bus payments</option>
            <option value="new_registration">New registration</option>
            <option value="renewal">Renewal</option>
          </select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="busFees" className="text-xs font-medium text-slate-700 dark:text-gray-300">
            Annual Fee Amount (₹)
          </Label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-sm">₹</span>
            <Input
              id="busFees"
              type="number"
              min="0.01"
              step="0.01"
              disabled={isLocked}
              value={loadingFees ? '' : isLocked && pendingRevision ? pendingRevision.amount : busFees}
              onChange={(e) => setBusFees(Number(e.target.value) || 0)}
              placeholder={loadingFees ? 'Loading...' : 'Enter amount'}
              className="pl-7 bg-white dark:bg-[#0B0D12] border-slate-200 dark:border-white/10 text-slate-900 dark:text-white h-10 disabled:opacity-65 disabled:cursor-not-allowed"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="feeEffectiveFrom" className="text-xs font-medium text-slate-700 dark:text-gray-300">
            Effective From
          </Label>
          <Input
            id="feeEffectiveFrom"
            type="datetime-local"
            min={minDatetimeAttr}
            disabled={isLocked}
            value={
              isLocked && pendingRevision
                ? new Date(Date.parse(pendingRevision.effectiveFrom) - new Date().getTimezoneOffset() * 60000)
                    .toISOString()
                    .slice(0, 16)
                : effectiveFrom
            }
            onChange={(e) => setEffectiveFrom(e.target.value)}
            className="bg-white dark:bg-[#0B0D12] border-slate-200 dark:border-white/10 text-slate-900 dark:text-white h-10 cursor-pointer disabled:opacity-65 disabled:cursor-not-allowed"
          />
        </div>
      </div>

      {/* Inline Caution / Info / Success Card */}
      {notice && (
        <div
          role={notice.tone === 'warning' ? 'alert' : 'status'}
          className={`rounded-xl border p-4 flex items-start gap-3 ${
            notice.tone === 'warning'
              ? 'bg-amber-50/80 dark:bg-amber-950/25 border-amber-300/80 dark:border-amber-500/30 text-amber-900 dark:text-amber-100'
              : notice.tone === 'success'
              ? 'bg-emerald-50/80 dark:bg-emerald-950/25 border-emerald-300/80 dark:border-emerald-500/30 text-emerald-900 dark:text-emerald-100'
              : 'bg-blue-50/80 dark:bg-blue-950/25 border-blue-300/80 dark:border-blue-500/30 text-blue-900 dark:text-blue-100'
          }`}
        >
          <div className="shrink-0 mt-0.5">
            {notice.tone === 'warning' ? (
              <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400" />
            ) : notice.tone === 'success' ? (
              <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Info className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            )}
          </div>
          <div className="flex-1 min-w-0 space-y-1">
            <p className="text-sm font-semibold">{notice.title}</p>
            <p className="text-xs leading-relaxed opacity-90">{notice.message}</p>
            {notice.hint && (
              <p className="text-xs font-medium pt-0.5 opacity-85">
                What to do: {notice.hint}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss message"
            className="shrink-0 p-1 rounded-md opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* History */}
      {backups.length > 0 && (
        <div className="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50/80 dark:bg-white/[0.02] p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-200">
            <History className="h-4 w-4 text-slate-500 dark:text-slate-400" />
            <span>History</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {backups.map((b, idx) => {
              const endedAt = idx === 0 ? activeEffectiveFrom : backups[idx - 1]?.effectiveFrom;
              return (
                <div
                  key={b.id}
                  className="flex items-center justify-between gap-4 rounded-xl border border-slate-200/90 dark:border-white/10 bg-white dark:bg-[#0B0D12] px-4 py-3.5"
                >
                  <div className="min-w-0 space-y-1">
                    <p className="text-base font-bold text-slate-900 dark:text-white">
                      ₹{b.amount.toLocaleString('en-IN')}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-snug">
                      {formatReadableDateTime(b.effectiveFrom)}
                      {endedAt ? ` → ${formatReadableDateTime(endedAt)}` : ''}
                    </p>
                  </div>
                  {idx === 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={isLocked}
                      onClick={() => handlePrefillBackup(b.amount)}
                      className="h-9 px-3.5 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-500/10 shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
                      Revert
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Footer Action */}
      <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-white/10">
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          {isLocked
            ? 'Cancel the scheduled update above if you want to enter a different amount.'
            : 'Notifications are sent only when the scheduled time arrives.'}
        </p>
        <Button
          type="button"
          onClick={handleUpdateFees}
          disabled={savingFees || loadingFees || isLocked || busFees <= 0 || hasUnchangedAmount}
          className="bg-blue-600 hover:bg-blue-700 text-white h-10 px-5 shrink-0 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
        >
          {savingFees ? (
            <>
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              Scheduling...
            </>
          ) : isLocked ? (
            <>
              <Lock className="h-4 w-4 mr-2" />
              Update Locked
            </>
          ) : (
            <>
              <Save className="h-4 w-4 mr-2" />
              Publish Fee Update
            </>
          )}
        </Button>
      </div>
    </section>
  );
}
