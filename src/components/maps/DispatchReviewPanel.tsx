"use client";

import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/auth-context";
import { authApiFetch } from "@/lib/secure-api-client";
import { RefreshCw, ShieldAlert } from "lucide-react";
import React, { useCallback, useEffect, useState } from "react";

interface DispatchReviewPanelProps {
  role: "admin" | "moderator";
}

export default function DispatchReviewPanel({ role }: DispatchReviewPanelProps) {
  const { currentUser } = useAuth();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [reviewFlags, setReviewFlags] = useState<any[]>([]);
  const [activeBlocks, setActiveBlocks] = useState<any[]>([]);
  const [auditHistory, setAuditHistory] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!currentUser) return;
    setLoading(true);
    setError(null);
    try {
      const res = await authApiFetch(currentUser, "/api/dispatch/pickup-review");
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      const json = await res.json();
      setReviewFlags(json.data?.reviewFlags || []);
      setActiveBlocks(json.data?.activeBlocks || []);
      setAuditHistory(json.data?.auditHistory || []);
    } catch (e: any) {
      setError(e?.message || "Failed to load dispatch review");
    } finally {
      setLoading(false);
    }
  }, [currentUser]);

  useEffect(() => {
    if (currentUser) loadData();
  }, [currentUser, loadData]);

  useEffect(() => {
    if (!open || !currentUser) return;
    const t = setInterval(loadData, 15000);
    return () => clearInterval(t);
  }, [open, currentUser, loadData]);

  const handleResolveFlag = async (flagId: string, resolution: "approve" | "dismiss") => {
    if (!currentUser) return;
    try {
      const res = await authApiFetch(currentUser, "/api/dispatch/pickup-review", {
        method: "POST",
        body: JSON.stringify({ action: "resolve_flag", flagId, resolution, reason: `${role} ${resolution}` }),
      });
      if (!res.ok) {
        const result = await res.json().catch(() => null);
        setError(result?.error || "Could not update the pickup request");
        return;
      }
      await loadData();
    } catch {
      setError("Could not reach dispatch. Refresh before retrying.");
    }
  };

  const handleUnblock = async (driverUid: string, studentUid: string) => {
    if (!currentUser) return;
    setError(null);
    try {
      const res = await authApiFetch(currentUser, "/api/dispatch/pickup-review", {
        method: "POST",
        body: JSON.stringify({
          action: "unblock_student",
          driverUid,
          studentUid,
          reason: `Unblocked by ${role} dispatch oversight`,
        }),
      });
      if (res.ok) await loadData();
      else {
        const result = await res.json().catch(() => null);
        setError(result?.error || "Could not unblock the student");
      }
    } catch {
      setError("Could not reach dispatch. Refresh before retrying.");
    }
  };

  const badgeCount = reviewFlags.length + activeBlocks.length;

  return (
    <div className="mt-2 rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111520] p-3 shadow-sm shrink-0">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-100 cursor-pointer"
        >
          <ShieldAlert className="h-4 w-4 text-amber-500" />
          <span>Dispatch Review &amp; Pickup Blocks</span>
          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-600 dark:text-amber-300">
            {badgeCount}
          </span>
        </button>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={loadData} disabled={loading} className="h-7 px-2 text-[11px]">
            <RefreshCw className={`h-3 w-3 mr-1 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setOpen((v) => !v)} className="h-7 px-2 text-[11px]">
            {open ? "Hide" : "Open"}
          </Button>
        </div>
      </div>

      {open && (
        <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          {error && <div className="md:col-span-3 text-rose-500 font-semibold">{error}</div>}

          <div className="rounded-xl border border-slate-200 dark:border-white/10 p-2.5 space-y-2 max-h-52 overflow-y-auto">
            <p className="font-bold text-slate-700 dark:text-slate-200">Held Requests ({reviewFlags.length})</p>
            {reviewFlags.length === 0 ? (
              <p className="text-slate-400 text-[11px]">No requests awaiting dispatch review.</p>
            ) : (
              reviewFlags.map((f) => (
                <div key={f.id} className="p-2 rounded-lg bg-slate-50 dark:bg-white/5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold truncate">{f.student_name || f.student_uid}</p>
                    <p className="text-[11px] text-slate-400 truncate">Bus: {f.bus_id} • {f.status}</p>
                  </div>
                  <div className="flex gap-1 shrink-0">
                    <Button type="button" size="sm" onClick={() => handleResolveFlag(f.id, "approve")} className="h-7 px-2 text-[10px] bg-emerald-600 text-white">
                      Approve
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => handleResolveFlag(f.id, "dismiss")} className="h-7 px-2 text-[10px]">
                      Dismiss
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-white/10 p-2.5 space-y-2 max-h-52 overflow-y-auto">
            <p className="font-bold text-slate-700 dark:text-slate-200">Active Driver Blocks ({activeBlocks.length})</p>
            {activeBlocks.length === 0 ? (
              <p className="text-slate-400 text-[11px]">No active driver-student blocks.</p>
            ) : (
              activeBlocks.map((b) => (
                <div key={`${b.driver_uid}:${b.student_uid}`} className="p-2 rounded-lg bg-slate-50 dark:bg-white/5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold truncate">{b.studentName} (by {b.driverName})</p>
                    <p className="text-[11px] text-slate-400 truncate">{b.reason}</p>
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={() => handleUnblock(b.driver_uid, b.student_uid)} className="h-7 px-2 text-[10px] shrink-0">
                    Unblock
                  </Button>
                </div>
              ))
            )}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-white/10 p-2.5 space-y-1.5 max-h-52 overflow-y-auto">
            <p className="font-bold text-slate-700 dark:text-slate-200">Block Audit History ({auditHistory.length})</p>
            {auditHistory.length === 0 ? (
              <p className="text-slate-400 text-[11px]">No block audit events recorded.</p>
            ) : (
              auditHistory.slice(0, 15).map((a) => (
                <div key={a.id} className="p-1.5 rounded bg-slate-50 dark:bg-white/5 text-[11px]">
                  <span className="font-bold uppercase">{a.action}</span> • {a.studentName} • {a.reason}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
