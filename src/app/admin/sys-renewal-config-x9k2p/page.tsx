"use client";

import BusFeeConfigCard from '@/components/admin/settings/BusFeeConfigCard';
import { useSidebar } from '@/components/AppShell';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import MonthDayPicker,{ MonthDayValue,fromConfigFormat,toConfigFormat } from '@/components/month-day-picker';
import TimePicker,{ TimeValue,fromConfigTime } from '@/components/time-picker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/auth-context';
import { useToast } from '@/contexts/toast-context';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { updateSystemConfigCache } from '@/lib/app-config';
import { DeadlineConfig } from '@/lib/types/deadline-config';
import { deriveAcademicLifecycle } from '@/lib/utils/deadline-computation';
import {
	AlertTriangle,
	Bell,
	Calendar,
	CheckCircle2,
	Clock,
	FileText,
	History,
	IndianRupee,
	Info,
	Layers,
	Loader2,
	Lock,
	Plus,
	RotateCcw,
	Save,
	ScrollText,
	Settings2,
	Shield,
	ShieldCheck,
	Sparkles,
	Trash2,
	X,
	XCircle
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';

// ============================================================================
// TYPES
// ============================================================================



// Removed UIConfig since onboarding and landing pages config are removed

interface TermsSection {
    id: string;
    title: string;
    content: string;
}

interface TermsConfig {
    title: string;
    sections: TermsSection[];
}

interface EditableDates {
    academicSessionStart: MonthDayValue | null;
    academicYearEnd: MonthDayValue | null;
    renewalNotificationStart: MonthDayValue | null;
    renewalDeadline: MonthDayValue | null;
    softBlockDate: MonthDayValue | null;
    hardDeleteDate: MonthDayValue | null;
    urgentWarningDays: number;
}

interface EditableTimes {
    renewalNotificationTime: TimeValue | null;
    renewalDeadlineTime: TimeValue | null;
    softBlockTime: TimeValue | null;
    hardDeleteTime: TimeValue | null;
}

// ============================================================================
// UTILITIES
// ============================================================================

const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
];

const getOrdinal = (day: number): string => {
    if (day > 3 && day < 21) return `${day}th`;
    switch (day % 10) {
        case 1: return `${day}st`;
        case 2: return `${day}nd`;
        case 3: return `${day}rd`;
        default: return `${day}th`;
    }
};

type TabType = 'system' | 'deadline';

// ============================================================================
// FIELD COMPONENTS
// ============================================================================

function DateTimeField({
    id,
    label,
    dateValue,
    timeValue,
    originalDateValue,
    originalTimeValue,
    onDateChange,
    onTimeChange
}: {
    id: string;
    label: string;
    dateValue: MonthDayValue | null;
    timeValue: TimeValue | null;
    originalDateValue: MonthDayValue | null;
    originalTimeValue: TimeValue | null;
    onDateChange: (value: MonthDayValue) => void;
    onTimeChange: (value: TimeValue) => void;
}) {
    const dateChanged = dateValue?.month !== originalDateValue?.month || dateValue?.day !== originalDateValue?.day;
    const timeChanged = timeValue?.hour !== originalTimeValue?.hour || timeValue?.minute !== originalTimeValue?.minute;
    const hasChanged = dateChanged || timeChanged;

    return (
        <div className="space-y-3">
            <div className="flex items-center justify-between">
                <Label className="text-sm font-medium text-slate-700 dark:text-gray-300">{label}</Label>
                <div className="flex items-center h-6">
                    <span className={`px-2 py-0.5 text-[10px] font-medium bg-amber-500/20 text-amber-700 dark:text-amber-400 rounded transition-opacity duration-200 ${hasChanged ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}>
                        Modified
                    </span>
                </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
                <MonthDayPicker
                    id={`${id}-date`}
                    value={dateValue}
                    onChange={onDateChange}
                    placeholder="Date..."
                    showHelperText={false}
                    className="!bg-white dark:!bg-[#0A0B10] !border-slate-200 dark:!border-white/10"
                />
                <TimePicker
                    id={`${id}-time`}
                    value={timeValue}
                    onChange={onTimeChange}
                    placeholder="Time..."
                    showHelperText={false}
                    className="!bg-white dark:!bg-[#0A0B10] !border-slate-200 dark:!border-white/10"
                />
            </div>
        </div>
    );
}

function TextField({
    id,
    label,
    value,
    originalValue,
    onChange,
    type = 'text',
    placeholder,
    prefix,
    multiline = false
}: {
    id: string;
    label: string;
    value: string | number;
    originalValue: string | number;
    onChange: (value: string | number) => void;
    type?: 'text' | 'number' | 'tel' | 'email';
    placeholder?: string;
    prefix?: string;
    multiline?: boolean;
}) {
    const hasChanged = String(value) !== String(originalValue);

    return (
        <div className="space-y-2">
            <div className="flex items-center justify-between">
                <Label htmlFor={id} className="text-sm font-medium text-slate-700 dark:text-gray-300">{label}</Label>
                <div className="flex items-center gap-2 h-6">
                    <span className={`px-2 py-0.5 text-[10px] font-medium bg-amber-500/20 text-amber-700 dark:text-amber-400 rounded transition-opacity duration-200 ${hasChanged ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}>
                        Modified
                    </span>
                    <button
                        type="button"
                        onClick={() => onChange(originalValue)}
                        className={`p-1 text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-gray-500 dark:hover:text-white dark:hover:bg-white/10 rounded transition-all duration-200 ${hasChanged ? 'opacity-100 scale-100' : 'opacity-0 scale-95 pointer-events-none'}`}
                        title="Restore"
                        disabled={!hasChanged}
                    >
                        <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                </div>
            </div>
            <div className="relative">
                {prefix && (
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 dark:text-gray-400 font-medium">{prefix}</span>
                )}
                {multiline ? (
                    <Textarea
                        id={id}
                        value={String(value)}
                        onChange={(e) => onChange(e.target.value)}
                        placeholder={placeholder}
                        className="bg-white dark:bg-[#0A0B10] border-slate-200 dark:border-white/10 text-slate-900 dark:text-white min-h-[80px] resize-none focus:border-blue-500 dark:focus:border-indigo-500"
                    />
                ) : (
                    <Input
                        id={id}
                        type={type}
                        value={String(value)}
                        onChange={(e) => onChange(type === 'number' ? Number(e.target.value) : e.target.value)}
                        placeholder={placeholder}
                        className={`bg-white dark:bg-[#0A0B10] border-slate-200 dark:border-white/10 text-slate-900 dark:text-white focus:border-blue-500 dark:focus:border-indigo-500 h-11 ${prefix ? 'pl-8' : ''}`}
                    />
                )}
            </div>
        </div>
    );
}

function SectionHeader({ icon, title, badge }: { icon: React.ReactNode; title: string; badge?: string }) {
    return (
        <div className="flex items-center gap-3 mb-4">
            <div className="p-2 bg-slate-100 dark:bg-white/5 rounded-lg">
                {icon}
            </div>
            <h2 className="text-slate-900 dark:text-slate-900 dark:text-white font-semibold text-lg">{title}</h2>
            {badge && (
                <span className="px-2 py-0.5 text-[10px] font-bold bg-red-500/15 dark:bg-red-500/20 text-red-600 dark:text-red-400 rounded uppercase">
                    {badge}
                </span>
            )}
        </div>
    );
}

// ============================================================================
// TAB COMPONENTS
// ============================================================================

function TabButton({
    active,
    onClick,
    icon,
    label,
    badge
}: {
    active: boolean;
    onClick: () => void;
    icon: React.ReactNode;
    label: string;
    badge?: string;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            className={`flex-1 flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-sm font-medium transition-all duration-200 min-w-fit cursor-pointer ${active
                ? 'bg-blue-600 dark:bg-indigo-600 text-white shadow-sm dark:shadow-lg dark:shadow-indigo-500/25'
                : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-transparent dark:bg-white/5 dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-white'
                }`}
        >
            {icon}
            <span>{label}</span>
            {badge && (
                <span className={`px-1.5 py-0.5 text-[10px] font-bold rounded ${active ? 'bg-white/20' : 'bg-red-500/20 text-red-400'
                    }`}>
                    {badge}
                </span>
            )}
        </button>
    );
}

// ============================================================================
// MAIN PAGE
// ============================================================================

export default function SystemRenewalConfigPage() {
    const { currentUser, userData, loading: authLoading } = useAuth();
    const { showToast } = useToast();
    const router = useRouter();
    const sidebarContext = useSidebar();
    const isCollapsed = sidebarContext?.collapsed ?? false;

    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [showConfirmDialog, setShowConfirmDialog] = useState(false);
    const [activeTab, setActiveTab] = useState<TabType>('system');

    // System Config State
    const [systemConfig, setSystemConfig] = useState<{
        appName: string;
        busFee: number;
        paymentExport: { startYear: number; interval: number };
        version?: string;
        mapProvider?: 'guwahati';
    }>({
        appName: 'AdtU Bus Services',
        busFee: 0,
        paymentExport: { startYear: new Date().getFullYear(), interval: 1 },
        version: '',
        mapProvider: 'guwahati'
    });
    const [originalSystemConfig, setOriginalSystemConfig] = useState<{
        appName: string;
        busFee: number;
        paymentExport: { startYear: number; interval: number };
        version?: string;
        mapProvider?: 'guwahati';
    }>({
        appName: 'AdtU Bus Services',
        busFee: 0,
        paymentExport: { startYear: new Date().getFullYear(), interval: 1 },
        version: '',
        mapProvider: 'guwahati'
    });

    // Deadline Config State
    const [originalDeadlineConfig, setOriginalDeadlineConfig] = useState<DeadlineConfig | null>(null);
    const [dates, setDates] = useState<EditableDates>({
        academicSessionStart: null,
        academicYearEnd: null,
        renewalNotificationStart: null,
        renewalDeadline: null,
        softBlockDate: null,
        hardDeleteDate: null,
        urgentWarningDays: 15
    });
    const [originalDates, setOriginalDates] = useState<EditableDates>({
        academicSessionStart: null,
        academicYearEnd: null,
        renewalNotificationStart: null,
        renewalDeadline: null,
        softBlockDate: null,
        hardDeleteDate: null,
        urgentWarningDays: 15
    });
    const [hasDependencies, setHasDependencies] = useState<boolean>(false);

    // Cycle-scoped Academic Policy revision state (10-min grace window + 1 pending + 2 backups)
    const [policyCycleYear, setPolicyCycleYear] = useState<number>(new Date().getUTCFullYear());
    const [policyCycleInitialized, setPolicyCycleInitialized] = useState<boolean>(false);
    const [policyEffectiveFrom, setPolicyEffectiveFrom] = useState<string>(() => {
        const d = new Date(Date.now() + 15 * 60 * 1000);
        return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    });
    const [activePolicyRev, setActivePolicyRev] = useState<any | null>(null);
    const [pendingPolicyRev, setPendingPolicyRev] = useState<any | null>(null);
    const [policyBackups, setPolicyBackups] = useState<any[]>([]);
    const [policyCurrentRevision, setPolicyCurrentRevision] = useState<number>(0);
    const [policyNotice, setPolicyNotice] = useState<{
        tone: 'warning' | 'info' | 'success';
        title: string;
        message: string;
        hint?: string;
    } | null>(null);
    const [cancellingPolicy, setCancellingPolicy] = useState(false);
    const [confirmCancelPolicy, setConfirmCancelPolicy] = useState(false);
    const [policyNowMs, setPolicyNowMs] = useState<number>(() => Date.now());

    const formatPolicyDateTime = (iso: string) => {
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return 'Unknown';
        return d.toLocaleString('en-IN', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        });
    };

    const formatPolicyCountdown = (targetIso: string) => {
        const diffSec = Math.max(0, Math.floor((Date.parse(targetIso) - policyNowMs) / 1000));
        if (diffSec === 0) return 'Activating now...';
        const days = Math.floor(diffSec / 86400);
        const hours = Math.floor((diffSec % 86400) / 3600);
        const mins = Math.floor((diffSec % 3600) / 60);
        const secs = diffSec % 60;
        if (days > 0) return `${days}d ${hours}h ${mins}m`;
        if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
        return `${mins}m ${secs}s`;
    };

    const calculateDerivedMilestones = useCallback((sessionStart: MonthDayValue) => {
        const startMonth = Math.max(0, Math.min(11, sessionStart.month - 1));
        const startDay = sessionStart.day;
        const referenceYear = new Date().getFullYear();

        const lifecycle = deriveAcademicLifecycle(startMonth, startDay, referenceYear);

        return {
            academicYearEnd: { month: lifecycle.expiry.getUTCMonth() + 1, day: lifecycle.expiry.getUTCDate() },
            renewalNotificationStart: { month: lifecycle.reminder1.getUTCMonth() + 1, day: lifecycle.reminder1.getUTCDate() },
            renewalDeadline: { month: lifecycle.deadline.getUTCMonth() + 1, day: lifecycle.deadline.getUTCDate() },
            softBlockDate: { month: lifecycle.softBlock.getUTCMonth() + 1, day: lifecycle.softBlock.getUTCDate() },
            hardDeleteDate: { month: lifecycle.hardDelete.getUTCMonth() + 1, day: lifecycle.hardDelete.getUTCDate() }
        };
    }, []);

    const applyPolicyToForm = useCallback((policy: DeadlineConfig | null | undefined) => {
        if (!policy?.academicSessionStart) return;
        const startVal = fromConfigFormat(policy.academicSessionStart);
        const derived = calculateDerivedMilestones(startVal);
        const editableDates: EditableDates = {
            academicSessionStart: startVal,
            academicYearEnd: derived.academicYearEnd,
            renewalNotificationStart: derived.renewalNotificationStart,
            renewalDeadline: derived.renewalDeadline,
            softBlockDate: derived.softBlockDate,
            hardDeleteDate: derived.hardDeleteDate,
            urgentWarningDays: policy.urgentWarningThreshold?.days ?? 15,
        };
        setOriginalDeadlineConfig(policy);
        setDates(editableDates);
        setOriginalDates({ ...editableDates });
    }, [calculateDerivedMilestones]);

    const loadPolicyState = useCallback(async (cycleYear: number) => {
        if (!currentUser) return;
        try {
            const token = await currentUser.getIdToken();
            const res = await fetch(`/api/admin/academic-policy-revisions?cycleStartYear=${cycleYear}`, {
                headers: { Authorization: `Bearer ${token}` },
                cache: 'no-store',
            });
            if (!res.ok) return;
            const data = await res.json();
            const active = data.activePolicy || null;
            setActivePolicyRev(active);
            setPendingPolicyRev(data.pendingPolicy || null);
            setPolicyBackups(Array.isArray(data.backups) ? data.backups : []);
            setPolicyCurrentRevision(Number(data.currentRevision || 0));
            setConfirmCancelPolicy(false);
            if (active?.policy) {
                applyPolicyToForm(active.policy as DeadlineConfig);
            }
        } catch {
            // Non-blocking — main config still loads.
        }
    }, [currentUser, applyPolicyToForm]);

    useEffect(() => {
        if (!currentUser || userData?.role !== 'admin' || policyCycleInitialized) return;
        let cancelled = false;
        (async () => {
            try {
                const res = await fetch('/api/academic-policy', { cache: 'no-store' });
                if (res.ok) {
                    const data = await res.json();
                    if (!cancelled && Number.isInteger(data?.cycleStartYear)) {
                        setPolicyCycleYear(Number(data.cycleStartYear));
                    }
                }
            } catch {
                // Keep default UTC year if lookup fails
            } finally {
                if (!cancelled) setPolicyCycleInitialized(true);
            }
        })();
        return () => { cancelled = true; };
    }, [currentUser, userData?.role, policyCycleInitialized]);

    useEffect(() => {
        if (currentUser && userData?.role === 'admin' && policyCycleInitialized) {
            void loadPolicyState(policyCycleYear);
        }
    }, [currentUser, userData?.role, policyCycleYear, policyCycleInitialized, loadPolicyState]);

    useEffect(() => {
        if (!pendingPolicyRev) return;
        const timer = setInterval(() => {
            const now = Date.now();
            setPolicyNowMs(now);
            if (now >= Date.parse(pendingPolicyRev.effective_from) + 1000) {
                clearInterval(timer);
                void loadPolicyState(policyCycleYear);
                void loadConfigs();
                setPolicyNotice({
                    tone: 'success',
                    title: 'Scheduled deadline policy is now active',
                    message: `Academic cycle ${policyCycleYear} has switched to the new schedule and the system lifecycle timeline has been updated.`,
                });
            }
        }, 1000);
        return () => clearInterval(timer);
    }, [pendingPolicyRev, policyCycleYear, loadPolicyState]);

    const handleCancelPendingPolicy = async () => {
        if (!pendingPolicyRev || !currentUser) return;
        setCancellingPolicy(true);
        setPolicyNotice(null);
        try {
            const token = await currentUser.getIdToken();
            const res = await fetch('/api/admin/academic-policy-revisions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                    action: 'cancel-pending',
                    revisionId: pendingPolicyRev.id,
                    cycleStartYear: policyCycleYear,
                }),
            });
            const data = await res.json();
            if (!res.ok || !data?.success) {
                setPolicyNotice({
                    tone: 'warning',
                    title: 'Could not cancel scheduled schedule update',
                    message:
                        data?.code === 'ACADEMIC_POLICY_ALREADY_ACTIVE'
                            ? 'This schedule update has already become active and cannot be cancelled.'
                            : data?.code === 'ACADEMIC_POLICY_REFERENCED'
                            ? 'This policy is already linked to student records or applications and cannot be deleted.'
                            : 'Something prevented cancelling this update right now.',
                });
                await loadPolicyState(policyCycleYear);
                return;
            }
            const nextDefault = new Date(Date.now() + 15 * 60 * 1000);
            setPolicyEffectiveFrom(new Date(nextDefault.getTime() - nextDefault.getTimezoneOffset() * 60000).toISOString().slice(0, 16));
            setConfirmCancelPolicy(false);
            setPolicyNotice({
                tone: 'info',
                title: 'Scheduled academic policy cancelled',
                message: 'Your active schedule and backups remain completely unchanged, and no notifications were sent.',
            });
            showToast('Scheduled academic policy cancelled.', 'info');
            await loadPolicyState(policyCycleYear);
        } finally {
            setCancellingPolicy(false);
        }
    };

    const handlePrefillPolicyBackup = (backup: any) => {
        if (pendingPolicyRev) {
            setPolicyNotice({
                tone: 'warning',
                title: 'A schedule update is already pending',
                message: 'Cancel the pending schedule update before reverting to a backup.',
            });
            return;
        }
        const startCfg = backup?.policy?.academicSessionStart;
        if (startCfg) {
            const val = fromConfigFormat(startCfg);
            const derived = calculateDerivedMilestones(val);
            setDates(prev => ({
                ...prev,
                academicSessionStart: val,
                academicYearEnd: derived.academicYearEnd,
                renewalNotificationStart: derived.renewalNotificationStart,
                renewalDeadline: derived.renewalDeadline,
                softBlockDate: derived.softBlockDate,
                hardDeleteDate: derived.hardDeleteDate,
                urgentWarningDays: backup?.policy?.urgentWarningThreshold?.days ?? prev.urgentWarningDays,
            }));
        }
        const nextDefault = new Date(Date.now() + 15 * 60 * 1000);
        setPolicyEffectiveFrom(new Date(nextDefault.getTime() - nextDefault.getTimezoneOffset() * 60000).toISOString().slice(0, 16));
        setPolicyNotice({
            tone: 'info',
            title: `Ready to revert to backup revision v${backup.revision}`,
            message: 'We loaded the backup dates into the form and set Effective From to 15 minutes ahead.',
            hint: 'Review the timeline below and click "Save Configuration" to schedule the revert.',
        });
    };

    const handleSessionStartChange = (val: MonthDayValue) => {
        if (pendingPolicyRev) return; // Lock only while a pending future revision awaits activation
        const derived = calculateDerivedMilestones(val);
        setDates(prev => ({
            ...prev,
            academicSessionStart: val,
            academicYearEnd: derived.academicYearEnd,
            renewalNotificationStart: derived.renewalNotificationStart,
            renewalDeadline: derived.renewalDeadline,
            softBlockDate: derived.softBlockDate,
            hardDeleteDate: derived.hardDeleteDate
        }));
    };
    const [times, setTimes] = useState<EditableTimes>({
        renewalNotificationTime: null,
        renewalDeadlineTime: null,
        softBlockTime: null,
        hardDeleteTime: null
    });
    const [originalTimes, setOriginalTimes] = useState<EditableTimes>({
        renewalNotificationTime: null,
        renewalDeadlineTime: null,
        softBlockTime: null,
        hardDeleteTime: null
    });
    // Warning and UI config states removed since they are no longer editable or used

    // Terms Config State
    const [termsConfig, setTermsConfig] = useState<TermsConfig>({
        title: '',
        sections: []
    });
    const [originalTermsConfig, setOriginalTermsConfig] = useState<TermsConfig | null>(null);

    // Privacy Config State
    const [privacyConfig, setPrivacyConfig] = useState<TermsConfig>({
        title: '',
        sections: []
    });
    const [originalPrivacyConfig, setOriginalPrivacyConfig] = useState<TermsConfig | null>(null);

    // Timestamp metadata from PostgreSQL (replaces JSON-level lastUpdated)
    const [termsUpdatedAt, setTermsUpdatedAt] = useState<string | null>(null);
    const [privacyUpdatedAt, setPrivacyUpdatedAt] = useState<string | null>(null);

    // Load configurations
    const loadConfigs = async () => {
        try {
            setLoading(true);

            // Fetch all configs in parallel to drastically improve load time
            const [deadlineResponse, systemResponse, termsResponse, privacyResponse] = await Promise.all([
                fetch('/api/settings/deadline-config', { cache: 'no-store' }),
                fetch('/api/settings/system-config', { cache: 'no-store' }),
                fetch('/api/settings/terms-config'),
                fetch('/api/settings/privacy-config')
            ]);

            // Process deadline config
            if (deadlineResponse.ok) {
                const data = await deadlineResponse.json();
                const config = data.config as DeadlineConfig;
                setOriginalDeadlineConfig(config);
                setHasDependencies(Boolean(data.globalWritesDisabled));

                const startConfig = config.academicSessionStart || { month: 6, day: 1 };

                // Set dates
                const editableDates: EditableDates = {
                    academicSessionStart: fromConfigFormat(startConfig),
                    academicYearEnd: fromConfigFormat({ month: config.academicYear.anchorMonth, day: config.academicYear.anchorDay }),
                    renewalNotificationStart: fromConfigFormat({ month: config.renewalNotification.month, day: config.renewalNotification.day }),
                    renewalDeadline: fromConfigFormat({ month: config.renewalDeadline.month, day: config.renewalDeadline.day }),
                    softBlockDate: fromConfigFormat({ month: config.softBlock.month, day: config.softBlock.day }),
                    hardDeleteDate: fromConfigFormat({ month: config.hardDelete.month, day: config.hardDelete.day }),
                    urgentWarningDays: config.urgentWarningThreshold.days
                };
                setDates(editableDates);
                setOriginalDates({ ...editableDates });

                // Set times
                const editableTimes: EditableTimes = {
                    renewalNotificationTime: fromConfigTime({ hour: config.renewalNotification.hour, minute: config.renewalNotification.minute }),
                    renewalDeadlineTime: fromConfigTime({ hour: config.renewalDeadline.hour, minute: config.renewalDeadline.minute }),
                    softBlockTime: fromConfigTime({ hour: config.softBlock.hour, minute: config.softBlock.minute }),
                    hardDeleteTime: fromConfigTime({ hour: config.hardDelete.hour, minute: config.hardDelete.minute })
                };
                setTimes(editableTimes);
                setOriginalTimes({ ...editableTimes });
            }

            // Process system config
            if (systemResponse.ok) {
                const data = await systemResponse.json();
                const config = data.config;
                const newSystemConfig = {
                    appName: config.appName || 'AdtU Bus Services',
                    busFee: config.busFee?.amount ?? 0,
                    paymentExport: {
                        startYear: config.paymentExport?.startYear || new Date().getFullYear(),
                        interval: config.paymentExport?.interval || 1
                    },
                    version: typeof config.version === 'string' ? config.version : '',
                    mapProvider: 'guwahati' as const
                };
                setSystemConfig(newSystemConfig);
                setOriginalSystemConfig(newSystemConfig);
            }

            // Process Terms config
            if (termsResponse.ok) {
                const termsData = await termsResponse.json();
                const config = termsData.config as TermsConfig;
                setTermsConfig(config);
                setOriginalTermsConfig(JSON.parse(JSON.stringify(config)));
                setTermsUpdatedAt(termsData.updatedAt);
            }

            // Process Privacy config
            if (privacyResponse.ok) {
                const privacyData = await privacyResponse.json();
                const config = privacyData.config as TermsConfig;
                setPrivacyConfig(config);
                setOriginalPrivacyConfig(JSON.parse(JSON.stringify(config)));
                setPrivacyUpdatedAt(privacyData.updatedAt);
            }

        } catch (error) {
            console.error('Error loading configs:', error);
            showToast('Failed to load configuration', 'error');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        loadConfigs();
    }, []);

    // Check for unsaved changes
    const hasSystemChanges = () => {
        return JSON.stringify(systemConfig) !== JSON.stringify(originalSystemConfig);
    };

    const hasDeadlineChanges = () => {
        if (policyCycleInitialized && !activePolicyRev && !pendingPolicyRev && dates.academicSessionStart) {
            return true;
        }
        return dates.academicSessionStart?.month !== originalDates.academicSessionStart?.month ||
            dates.academicSessionStart?.day !== originalDates.academicSessionStart?.day ||
            dates.urgentWarningDays !== originalDates.urgentWarningDays;
    };

    const hasTermsChanges = () => {
        return JSON.stringify(termsConfig) !== JSON.stringify(originalTermsConfig);
    };

    const hasPrivacyChanges = () => {
        return JSON.stringify(privacyConfig) !== JSON.stringify(originalPrivacyConfig);
    };

    const hasChanges = hasSystemChanges() || hasDeadlineChanges() || hasTermsChanges() || hasPrivacyChanges();
    useUnsavedChangesWarning(hasChanges && !saving);

    const handleSave = async () => {
        if (!currentUser) return;

        setSaving(true);
        try {
            const token = await currentUser.getIdToken();

            // Save system config if changed
            if (hasSystemChanges()) {
                const updatedSystemConfig = {
                    appName: systemConfig.appName,
                    paymentExport: systemConfig.paymentExport,
                    version: systemConfig.version,
                    mapProvider: 'guwahati' as const
                };

                const systemResponse = await fetch('/api/settings/system-config', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                    body: JSON.stringify({ config: updatedSystemConfig })
                });

                if (!systemResponse.ok) throw new Error('Failed to save system configuration');
                setOriginalSystemConfig({ ...systemConfig });
                updateSystemConfigCache({
                    appName: updatedSystemConfig.appName,
                    version: updatedSystemConfig.version,
                    paymentExport: updatedSystemConfig.paymentExport,
                });
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('system-config-updated', { detail: { appName: updatedSystemConfig.appName, version: updatedSystemConfig.version } }));
                }
            }

            // Schedule deadline / academic policy revision if changed
            if (hasDeadlineChanges() && originalDeadlineConfig && dates.academicSessionStart) {
                if (pendingPolicyRev) {
                    setPolicyNotice({
                        tone: 'warning',
                        title: 'A schedule update is already pending',
                        message: 'Only one upcoming academic policy change is allowed at a time.',
                        hint: 'Cancel the pending change in Deadline Config or wait for it to activate before saving a new one.',
                    });
                    setShowConfirmDialog(false);
                    setSaving(false);
                    return;
                }

                const effMs = new Date(policyEffectiveFrom).getTime();
                if (!Number.isFinite(effMs) || effMs < Date.now() + 10 * 60 * 1000) {
                    setPolicyNotice({
                        tone: 'warning',
                        title: 'Effective time must be at least 10 minutes ahead',
                        message: 'This rollback grace window ensures you can cancel a wrong academic schedule before students are affected or notified.',
                        hint: 'Set "Effective from" in Deadline Config to at least 10 minutes from now and click Save again.',
                    });
                    setShowConfirmDialog(false);
                    setSaving(false);
                    return;
                }

                const startConfig = toConfigFormat(dates.academicSessionStart);
                const derivedLifecycle = deriveAcademicLifecycle(startConfig.month, startConfig.day, policyCycleYear + 1);

                const updatedDeadlineConfig: DeadlineConfig = {
                    ...originalDeadlineConfig,
                    academicSessionStart: startConfig,
                    academicYear: {
                        ...originalDeadlineConfig.academicYear,
                        anchorMonth: derivedLifecycle.expiry.getUTCMonth(),
                        anchorMonthName: MONTH_NAMES[derivedLifecycle.expiry.getUTCMonth()],
                        anchorDay: derivedLifecycle.expiry.getUTCDate(),
                        anchorDayOrdinal: getOrdinal(derivedLifecycle.expiry.getUTCDate()),
                    },
                    renewalNotification: {
                        ...originalDeadlineConfig.renewalNotification,
                        month: derivedLifecycle.reminder1.getUTCMonth(),
                        monthName: MONTH_NAMES[derivedLifecycle.reminder1.getUTCMonth()],
                        day: derivedLifecycle.reminder1.getUTCDate(),
                        dayOrdinal: getOrdinal(derivedLifecycle.reminder1.getUTCDate()),
                    },
                    renewalDeadline: {
                        ...originalDeadlineConfig.renewalDeadline,
                        month: derivedLifecycle.deadline.getUTCMonth(),
                        monthName: MONTH_NAMES[derivedLifecycle.deadline.getUTCMonth()],
                        day: derivedLifecycle.deadline.getUTCDate(),
                        dayOrdinal: getOrdinal(derivedLifecycle.deadline.getUTCDate()),
                    },
                    softBlock: {
                        ...originalDeadlineConfig.softBlock,
                        month: derivedLifecycle.softBlock.getUTCMonth(),
                        monthName: MONTH_NAMES[derivedLifecycle.softBlock.getUTCMonth()],
                        day: derivedLifecycle.softBlock.getUTCDate(),
                        dayOrdinal: getOrdinal(derivedLifecycle.softBlock.getUTCDate()),
                        warningText: originalDeadlineConfig.softBlock?.warningText || "Your bus service has expired. Please renew."
                    },
                    hardDelete: {
                        ...originalDeadlineConfig.hardDelete,
                        month: derivedLifecycle.hardDelete.getUTCMonth(),
                        monthName: MONTH_NAMES[derivedLifecycle.hardDelete.getUTCMonth()],
                        day: derivedLifecycle.hardDelete.getUTCDate(),
                        dayOrdinal: getOrdinal(derivedLifecycle.hardDelete.getUTCDate()),
                        criticalWarningText: originalDeadlineConfig.hardDelete?.criticalWarningText || "Warning: Account will be permanently deleted."
                    },
                    urgentWarningThreshold: {
                        ...originalDeadlineConfig.urgentWarningThreshold,
                        days: dates.urgentWarningDays
                    }
                };

                // Explicitly remove legacy testingMode if it exists in original (sanitization)
                if ('testingMode' in updatedDeadlineConfig) {
                    delete (updatedDeadlineConfig as any).testingMode;
                }

                const policyResponse = await fetch('/api/admin/academic-policy-revisions', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                    body: JSON.stringify({
                        action: 'schedule-policy',
                        cycleStartYear: policyCycleYear,
                        expectedCurrentRevision: policyCurrentRevision,
                        effectiveFrom: new Date(policyEffectiveFrom).toISOString(),
                        policy: updatedDeadlineConfig,
                    })
                });
                const policyResult = await policyResponse.json().catch(() => ({}));
                if (!policyResponse.ok || !policyResult?.success) {
                    setPolicyNotice({
                        tone: 'warning',
                        title:
                            policyResult?.code === 'PENDING_ACADEMIC_POLICY_EXISTS'
                                ? 'A schedule update is already pending'
                                : policyResult?.code === 'MIN_LEAD_TIME_REQUIRED'
                                ? 'Effective time must be at least 10 minutes ahead'
                                : 'Could not schedule academic policy update',
                        message:
                            policyResult?.code === 'PENDING_ACADEMIC_POLICY_EXISTS'
                                ? 'Cancel the pending schedule update before submitting another one.'
                                : policyResult?.code === 'MIN_LEAD_TIME_REQUIRED'
                                ? 'Choose an Effective From time at least 10 minutes from now so you can cancel if needed.'
                                : policyResult?.code === 'STALE_ACADEMIC_POLICY'
                                ? 'Another admin updated the policy while this page was open. Please reload and try again.'
                                : policyResult?.error || 'Double-check your session start date and effective time.',
                    });
                    await loadPolicyState(policyCycleYear);
                    setShowConfirmDialog(false);
                    setSaving(false);
                    return;
                }

                setOriginalDates({ ...dates });
                setOriginalTimes({ ...times });
                setPolicyNotice({
                    tone: 'success',
                    title: `Academic schedule update scheduled for cycle ${policyCycleYear}`,
                    message: `Changes will become active on ${formatPolicyDateTime(policyEffectiveFrom)}. No notifications have been sent yet and your backups remain untouched.`,
                    hint: 'You can cancel this update before that time if needed.',
                });
                await loadPolicyState(policyCycleYear);
            }

            // Save Terms config if changed
            if (hasTermsChanges()) {
                const termsResponse = await fetch('/api/settings/terms-config', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                    body: JSON.stringify({ config: termsConfig })
                });
                if (!termsResponse.ok) throw new Error('Failed to save Terms configuration');
                setOriginalTermsConfig(JSON.parse(JSON.stringify(termsConfig)));
            }

            // Save Privacy config if changed
            if (hasPrivacyChanges()) {
                const privacyResponse = await fetch('/api/settings/privacy-config', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                    body: JSON.stringify({ config: privacyConfig })
                });
                if (!privacyResponse.ok) throw new Error('Failed to save Privacy configuration');
                setOriginalPrivacyConfig(JSON.parse(JSON.stringify(privacyConfig)));
            }

            showToast('Configuration saved successfully!', 'success');
            setShowConfirmDialog(false);
        } catch (error: any) {
            console.error('Error saving:', error);
            showToast(error.message || 'Failed to save', 'error');
        } finally {
            setSaving(false);
        }
    };

    const handleRestoreAll = () => {
        setSystemConfig({ ...originalSystemConfig });
        setDates({ ...originalDates });
        setTimes({ ...originalTimes });
        if (originalTermsConfig) {
            setTermsConfig(JSON.parse(JSON.stringify(originalTermsConfig)));
        }
        if (originalPrivacyConfig) {
            setPrivacyConfig(JSON.parse(JSON.stringify(originalPrivacyConfig)));
        }
        showToast('All changes reverted', 'info');
    };

    // Auth check
    if (authLoading && !currentUser) {
        return (
            <div className="itms-admin-container space-y-6 animate-pulse p-4">
                <div className="h-10 w-48 bg-slate-200 dark:bg-zinc-800 rounded-md" />
                <div className="h-64 bg-slate-100 dark:bg-zinc-900 rounded-xl border border-slate-200 dark:border-zinc-800" />
            </div>
        );
    }

    if (!currentUser || userData?.role !== 'admin') {
        return (
            <div className="min-h-screen bg-card flex items-center justify-center">
                <div className="text-center">
                    <XCircle className="h-12 w-12 text-red-500 mx-auto mb-4" />
                    <p className="text-white mb-4">Admin access required</p>
                    <Button onClick={() => router.push('/admin')}>Go to Dashboard</Button>
                </div>
            </div>
        );
    }
    return (
        <div className="min-h-screen bg-[#E8EBED] dark:bg-[#060914]">
            <div className="itms-admin-container space-y-6">
                <div className="max-w-5xl mx-auto">
                    {/* Header */}
                    <div className="itms-page-header-container flex items-center gap-4 mb-6">
                        <div className="p-3 bg-gradient-to-br from-blue-600 to-indigo-600 rounded-2xl">
                            <Settings2 className="h-7 w-7 text-white" />
                        </div>
                        <div>
                            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white leading-tight pb-1">System Configuration</h1>
                            <p className="text-slate-600 dark:text-gray-400 text-sm sm:text-base">Manage deadlines, UI content, and application settings</p>
                        </div>
                    </div>

                    {/* Desktop Tab Navigation (Hidden on Mobile) */}
                    <div className="hidden md:flex flex-wrap items-stretch gap-2 mb-6">
                        <TabButton
                            active={activeTab === 'system'}
                            onClick={() => setActiveTab('system')}
                            icon={<Settings2 className="h-4 w-4" />}
                            label="System Config"
                            badge={hasSystemChanges() ? '•' : undefined}
                        />
                        <TabButton
                            active={activeTab === 'deadline'}
                            onClick={() => setActiveTab('deadline')}
                            icon={<Calendar className="h-4 w-4" />}
                            label="Deadline Config"
                            badge={hasDeadlineChanges() ? '•' : undefined}
                        />
                    </div>

                    {/* Mobile Navigation Removed as requested */}
                    <div className="md:hidden"></div>

                    {/* Content Area */}
                    <div className="bg-transparent md:bg-transparent md:dark:bg-[#12131A] rounded-3xl md:border-none md:dark:border md:dark:border-white/5 md:shadow-none md:dark:shadow-2xl">
                        {loading ? (
                            <div className="p-6 md:p-8 space-y-6 animate-pulse">
                                <div className="h-10 bg-slate-200 dark:bg-white/5 rounded-xl w-1/3" />
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                    <div className="h-44 bg-slate-200/80 dark:bg-white/5 rounded-2xl" />
                                    <div className="h-44 bg-slate-200/80 dark:bg-white/5 rounded-2xl" />
                                </div>
                                <div className="h-64 bg-slate-200/80 dark:bg-white/5 rounded-2xl" />
                            </div>
                        ) : (
                            <div className="p-0 space-y-16 md:space-y-0">

                            {/* SYSTEM CONFIG SECTION */}
                            <div id="system-section" style={{ contentVisibility: 'auto', containIntrinsicSize: '0 600px' }} className={`${activeTab === 'system' ? 'block' : 'block md:hidden'} animate-in fade-in duration-300`}>
                                <div className="md:hidden flex items-center gap-2 mb-4 px-4 py-3 bg-white dark:bg-white/5 rounded-xl border border-slate-200 dark:border-white/10">
                                    <Settings2 className="h-4 w-4 text-blue-600 dark:text-indigo-400" />
                                    <h2 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">System Config</h2>
                                </div>
                                <div className="bg-white border border-slate-200 rounded-2xl p-5 md:bg-transparent md:border-none md:p-0 md:rounded-none dark:bg-[#0E0F12] dark:border-white/10 md:dark:bg-[#0E0F12] md:dark:border md:dark:border-white/10 md:dark:rounded-2xl md:dark:p-6">
                                    <div className="space-y-6 md:space-y-0 md:grid md:grid-cols-1 lg:grid-cols-2 md:gap-6">
                                        <BusFeeConfigCard />

                                        {/* Payment Export Config */}
                                        <section className="col-span-1 lg:col-span-2 space-y-4 md:space-y-0 md:p-6 md:bg-white md:dark:bg-[#14171F] md:rounded-2xl md:border md:border-slate-300/90 md:dark:border-white/10 md:shadow-sm">
                                            <div className="flex items-center gap-3 mb-4">
                                                <div className="p-2 bg-slate-100 dark:bg-white/5 rounded-lg">
                                                    <IndianRupee className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                                                </div>
                                                <h2 className="text-slate-900 dark:text-white font-semibold text-lg">Payment Export</h2>
                                                <div className="relative group inline-flex items-center">
                                                    <button
                                                        type="button"
                                                        className="inline-flex items-center justify-center h-6 w-6 rounded-full text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/10 cursor-pointer transition-colors"
                                                        aria-label="About Payment Export"
                                                    >
                                                        <Info className="h-4 w-4" />
                                                    </button>
                                                    <div className="pointer-events-none invisible opacity-0 group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100 transition-opacity duration-150 absolute left-0 sm:left-1/2 sm:-translate-x-1/2 top-full mt-2 w-64 p-3 rounded-xl bg-white dark:bg-[#161822] border border-slate-200 dark:border-white/15 shadow-lg z-30">
                                                        <p className="text-xs font-semibold text-slate-900 dark:text-white mb-1">Scheduled Payment Export</p>
                                                        <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                                                            Controls automatic exports of payment records. Reports are generated starting from the Start Year at the configured Interval (in years).
                                                        </p>
                                                    </div>
                                                </div>
                                            </div>
                                            <div className="pt-4 md:pt-0">
                                                <div className="grid grid-cols-2 gap-4">
                                                    <TextField
                                                        id="exportStartYear"
                                                        label="Start Year"
                                                        type="number"
                                                        value={systemConfig.paymentExport.startYear}
                                                        originalValue={originalSystemConfig.paymentExport.startYear}
                                                        onChange={(v) => setSystemConfig(prev => ({ ...prev, paymentExport: { ...prev.paymentExport, startYear: Number(v) } }))}
                                                    />
                                                    <TextField
                                                        id="exportInterval"
                                                        label="Interval (Years)"
                                                        type="number"
                                                        value={systemConfig.paymentExport.interval}
                                                        originalValue={originalSystemConfig.paymentExport.interval}
                                                        onChange={(v) => setSystemConfig(prev => ({ ...prev, paymentExport: { ...prev.paymentExport, interval: Number(v) } }))}
                                                    />
                                                </div>
                                                <div className="mt-4 text-xs text-slate-600 dark:text-slate-500">
                                                    Next export scheduled for: <span className="text-slate-900 dark:text-white font-medium">{systemConfig.paymentExport.startYear + systemConfig.paymentExport.interval}</span>
                                                </div>
                                            </div>
                                        </section>

                                        {/* App Name Config - Occupies full width on desktop if not in grid */}
                                        <section className="col-span-1 md:col-span-2 space-y-4 md:space-y-0 md:p-6 md:bg-white md:dark:bg-[#14171F] md:rounded-2xl md:border md:border-slate-300/90 md:dark:border-white/10 md:shadow-sm">
                                            <SectionHeader icon={<Settings2 className="h-5 w-5 text-blue-600 dark:text-blue-400" />} title="Application Settings" />
                                            <div className="space-y-4 pt-4 md:pt-0">
                                                <TextField
                                                    id="appName"
                                                    label="Application Name"
                                                    value={systemConfig.appName}
                                                    originalValue={originalSystemConfig.appName}
                                                    onChange={(v) => setSystemConfig(prev => ({ ...prev, appName: String(v) }))}
                                                    placeholder="AdtU Bus Services"
                                                />
                                                <TextField
                                                    id="version"
                                                    label="System Version"
                                                    value={systemConfig.version || ''}
                                                    originalValue={originalSystemConfig.version || ''}
                                                    onChange={(v) => setSystemConfig(prev => ({ ...prev, version: String(v) }))}
                                                    placeholder="e.g. v1.0.0"
                                                />
                                                <p className="text-xs text-gray-500 mb-4">
                                                    This name appears in the navbar, page titles, and system emails.
                                                </p>
                                                {/* Map provider is locked to guwahati.pmtiles vector map */}
                                            </div>
                                        </section>
                                    </div>
                                </div>
                            </div>

                            {/* DEADLINE CONFIG SECTION */}
                            <div id="deadline-section" style={{ contentVisibility: 'auto', containIntrinsicSize: '0 600px' }} className={`${activeTab === 'deadline' ? 'block' : 'block md:hidden'} pt-10 md:pt-0`}>
                                <div className="md:hidden flex items-center gap-2 mb-4 px-4 py-3 bg-white dark:bg-white/5 rounded-xl border border-slate-200 dark:border-white/10">
                                    <Calendar className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                                    <h2 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">Deadline Config</h2>
                                </div>

                                {(() => {
                                    const startVal = dates.academicSessionStart || { month: 7, day: 1 };
                                    const lifecycle = deriveAcademicLifecycle(startVal.month - 1, startVal.day, policyCycleYear + 1);
                                    const fmtOrdinal = (d: Date) => `${getOrdinal(d.getUTCDate())} ${MONTH_NAMES[d.getUTCMonth()]}`;
                                    const fmtShort = (d: Date) => `${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()].slice(0, 3)}`;

                                    const displaySessionStart = fmtOrdinal(lifecycle.sessionStart);
                                    const displaySessionInterval = `${fmtShort(lifecycle.sessionStart)} ${lifecycle.sessionStart.getUTCFullYear()} → ${fmtShort(lifecycle.expiry)} ${lifecycle.expiry.getUTCFullYear()}`;
                                    const displayReminder1 = fmtOrdinal(lifecycle.reminder1);
                                    const displayReminder2 = fmtOrdinal(lifecycle.reminder2);
                                    const displayFinalReminder = fmtOrdinal(lifecycle.finalReminder);
                                    const displayDeadline = fmtOrdinal(lifecycle.deadline);
                                    const displaySoftBlock = fmtOrdinal(lifecycle.softBlock);
                                    const displayActivation = fmtOrdinal(lifecycle.activation);
                                    const displayHardDelete = `${fmtOrdinal(lifecycle.hardDelete)} ${lifecycle.hardDelete.getUTCFullYear()}`;
                                    const displayHardDeleteShort = `${fmtShort(lifecycle.hardDelete)} ${lifecycle.hardDelete.getUTCFullYear()}`;

                                    const minPolicyDt = (() => {
                                        const d = new Date(Date.now() + 10 * 60 * 1000);
                                        return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
                                    })();

                                    return (
                                        <div className="bg-white border border-slate-200 rounded-2xl p-5 md:bg-transparent md:border-none md:p-0 md:rounded-none dark:bg-[#0E0F12] dark:border-white/10 md:dark:bg-[#0E0F12] md:dark:border md:dark:border-white/10 md:dark:rounded-2xl md:dark:p-6 space-y-6">

                                            {/* Cycle Policy Status Strip */}
                                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-slate-50 dark:bg-[#14171F] border border-slate-200/90 dark:border-white/10">
                                                <div className="flex items-center gap-3">
                                                    <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                                                        <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                                                    </div>
                                                    <div>
                                                        <p className="text-xs font-bold text-slate-900 dark:text-white">
                                                            Cycle {policyCycleYear}–{policyCycleYear + 1} Policy
                                                            {activePolicyRev && (
                                                                <span className="ml-2 px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold">
                                                                    Active v{activePolicyRev.revision}
                                                                </span>
                                                            )}
                                                        </p>
                                                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                                            10-minute rollback grace window • Keeps 1 active + up to 2 recent backups
                                                        </p>
                                                    </div>
                                                </div>
                                                <div className="flex items-center gap-2">
                                                    <Label htmlFor="policyCycleYear" className="text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                                        Cycle Year:
                                                    </Label>
                                                    <Input
                                                        id="policyCycleYear"
                                                        type="number"
                                                        min="2000"
                                                        max="2200"
                                                        step="1"
                                                        value={policyCycleYear}
                                                        onChange={(e) => setPolicyCycleYear(Number(e.target.value) || new Date().getUTCFullYear())}
                                                        className="w-24 h-9 bg-white dark:bg-[#0B0D12] border-slate-200 dark:border-white/10 text-slate-900 dark:text-white text-xs font-semibold"
                                                    />
                                                </div>
                                            </div>

                                            {/* Pending Scheduled Policy Banner */}
                                            {pendingPolicyRev && (
                                                <div role="status" className="rounded-xl border border-amber-300/85 dark:border-amber-500/35 bg-amber-50/90 dark:bg-amber-950/25 p-4 space-y-3">
                                                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                                                        <div className="flex items-start gap-3">
                                                            <div className="p-2 rounded-lg bg-amber-500/15 border border-amber-500/25 shrink-0">
                                                                <Clock className="h-4 w-4 text-amber-700 dark:text-amber-300" />
                                                            </div>
                                                            <div className="space-y-1">
                                                                <div className="flex flex-wrap items-center gap-2">
                                                                    <p className="text-sm font-bold text-amber-950 dark:text-amber-100">
                                                                        Scheduled Schedule Update (v{pendingPolicyRev.revision})
                                                                    </p>
                                                                    <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-800 dark:text-amber-200 border border-amber-500/25 font-mono">
                                                                        {formatPolicyCountdown(pendingPolicyRev.effective_from)}
                                                                    </span>
                                                                </div>
                                                                <p className="text-xs text-amber-900/90 dark:text-amber-200/90">
                                                                    Takes effect on <strong>{formatPolicyDateTime(pendingPolicyRev.effective_from)}</strong>.
                                                                    No notifications have been sent yet and your backups remain untouched.
                                                                </p>
                                                            </div>
                                                        </div>
                                                        <div className="flex items-center gap-2 shrink-0">
                                                            {!confirmCancelPolicy ? (
                                                                <Button
                                                                    type="button"
                                                                    size="sm"
                                                                    variant="outline"
                                                                    onClick={() => setConfirmCancelPolicy(true)}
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
                                                                        onClick={handleCancelPendingPolicy}
                                                                        disabled={cancellingPolicy}
                                                                        className="bg-rose-600 hover:bg-rose-700 text-white h-8 text-xs font-semibold cursor-pointer"
                                                                    >
                                                                        {cancellingPolicy ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : null}
                                                                        Yes, Cancel
                                                                    </Button>
                                                                    <Button
                                                                        type="button"
                                                                        size="sm"
                                                                        variant="ghost"
                                                                        onClick={() => setConfirmCancelPolicy(false)}
                                                                        disabled={cancellingPolicy}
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
                                                        Editing academic dates is locked until this scheduled update activates or is cancelled.
                                                    </p>
                                                </div>
                                            )}

                                            {/* Inline Policy Notice Card */}
                                            {policyNotice && (
                                                <div
                                                    role={policyNotice.tone === 'warning' ? 'alert' : 'status'}
                                                    className={`rounded-xl border p-4 flex items-start gap-3 ${
                                                        policyNotice.tone === 'warning'
                                                            ? 'bg-amber-50/80 dark:bg-amber-950/25 border-amber-300/80 dark:border-amber-500/30 text-amber-900 dark:text-amber-100'
                                                            : policyNotice.tone === 'success'
                                                            ? 'bg-emerald-50/80 dark:bg-emerald-950/25 border-emerald-300/80 dark:border-emerald-500/30 text-emerald-900 dark:text-emerald-100'
                                                            : 'bg-blue-50/80 dark:bg-blue-950/25 border-blue-300/80 dark:border-blue-500/30 text-blue-900 dark:text-blue-100'
                                                    }`}
                                                >
                                                    <div className="shrink-0 mt-0.5">
                                                        {policyNotice.tone === 'warning' ? (
                                                            <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400" />
                                                        ) : policyNotice.tone === 'success' ? (
                                                            <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                                                        ) : (
                                                            <Info className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                                                        )}
                                                    </div>
                                                    <div className="flex-1 min-w-0 space-y-1">
                                                        <p className="text-sm font-semibold">{policyNotice.title}</p>
                                                        <p className="text-xs leading-relaxed opacity-90">{policyNotice.message}</p>
                                                        {policyNotice.hint && <p className="text-xs font-medium pt-0.5 opacity-85">What to do: {policyNotice.hint}</p>}
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={() => setPolicyNotice(null)}
                                                        aria-label="Dismiss message"
                                                        className="shrink-0 p-1 rounded-md opacity-70 hover:opacity-100 cursor-pointer"
                                                    >
                                                        <X className="h-4 w-4" />
                                                    </button>
                                                </div>
                                            )}

                                            <div className="space-y-6 md:space-y-0 md:grid md:grid-cols-1 lg:grid-cols-2 md:gap-6">

                                                {/* Card 1: Academic Session */}
                                                <section className="space-y-4 md:space-y-0 md:p-6 md:bg-white md:dark:bg-[#14171F] md:rounded-2xl md:border md:border-slate-300/90 md:dark:border-white/10 md:shadow-sm flex flex-col justify-between">
                                                    <div>
                                                        <SectionHeader icon={<Calendar className="h-5 w-5 text-emerald-400" />} title="Academic Session" />

                                                        {/* Center-aligned Interval Card within the section */}
                                                        <div className="mb-4 p-3 bg-slate-100 dark:bg-white/5 rounded-xl border border-slate-300/80 dark:border-white/5 flex flex-col items-center justify-center text-center">
                                                            <span className="text-xs text-gray-500 dark:text-gray-400">Current Academic Session Interval</span>
                                                            <p className="text-lg font-bold text-slate-900 dark:text-white mt-1">
                                                                {displaySessionInterval}
                                                            </p>
                                                        </div>

                                                        <div className="pt-4 md:pt-0 space-y-4">
                                                            <div className={pendingPolicyRev ? 'pointer-events-none opacity-65' : undefined} aria-disabled={Boolean(pendingPolicyRev)}>
                                                                <MonthDayPicker
                                                                    id="academicSessionStart"
                                                                    value={dates.academicSessionStart}
                                                                    onChange={(v) => handleSessionStartChange(v)}
                                                                    label="Academic Session Start"
                                                                    showHelperText={true}
                                                                />
                                                            </div>
                                                            <div className="space-y-1.5">
                                                                <Label htmlFor="academicEffectiveFrom" className="text-xs font-medium text-slate-700 dark:text-gray-300">
                                                                    Effective from
                                                                </Label>
                                                                <Input
                                                                    id="academicEffectiveFrom"
                                                                    type="datetime-local"
                                                                    min={minPolicyDt}
                                                                    disabled={Boolean(pendingPolicyRev)}
                                                                    value={policyEffectiveFrom}
                                                                    onChange={(e) => setPolicyEffectiveFrom(e.target.value)}
                                                                    className="bg-white dark:bg-[#0B0D12] border-slate-200 dark:border-white/10 text-slate-900 dark:text-white h-10 cursor-pointer disabled:opacity-65"
                                                                />
                                                                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                                                    Minimum 10 minutes ahead so you can cancel if needed.
                                                                </p>
                                                            </div>
                                                        </div>
                                                    </div>
                                                </section>

                                                {/* Card 2: Renewal Timeline */}
                                                <section className="space-y-4 md:space-y-0 md:p-6 md:bg-white md:dark:bg-[#14171F] md:rounded-2xl md:border md:border-slate-300/90 md:dark:border-white/10 md:shadow-sm flex flex-col justify-between">
                                                    <div>
                                                        <SectionHeader icon={<Bell className="h-5 w-5 text-blue-400" />} title="Renewal Reminder" />
                                                        <div className="pt-4 space-y-3">
                                                            <div className="flex items-center justify-between p-2.5 bg-slate-100 dark:bg-white/5 rounded-xl border border-slate-300/80 dark:border-white/5">
                                                                <div>
                                                                    <p className="text-xs font-semibold text-slate-900 dark:text-white">Renewal Reminder 1</p>
                                                                    <p className="text-[10px] text-gray-500">Auto Calculated (3 months prior)</p>
                                                                </div>
                                                                <span className="text-xs font-bold text-blue-600 dark:text-blue-400">{displayReminder1}</span>
                                                            </div>
                                                            <div className="flex items-center justify-between p-2.5 bg-slate-100 dark:bg-white/5 rounded-xl border border-slate-300/80 dark:border-white/5">
                                                                <div>
                                                                    <p className="text-xs font-semibold text-slate-900 dark:text-white">Renewal Reminder 2</p>
                                                                    <p className="text-[10px] text-gray-500">Auto Calculated (2 months prior)</p>
                                                                </div>
                                                                <span className="text-xs font-bold text-blue-600 dark:text-blue-400">{displayReminder2}</span>
                                                            </div>
                                                            <div className="flex items-center justify-between p-2.5 bg-slate-100 dark:bg-white/5 rounded-xl border border-slate-300/80 dark:border-white/5">
                                                                <div>
                                                                    <p className="text-xs font-semibold text-slate-900 dark:text-white">Final Reminder</p>
                                                                    <p className="text-[10px] text-gray-500">Auto Calculated (15 days prior)</p>
                                                                </div>
                                                                <span className="text-xs font-bold text-blue-600 dark:text-blue-400">{displayFinalReminder}</span>
                                                            </div>
                                                        </div>
                                                    </div>
                                                </section>

                                                {/* Card 3: Renewal Deadline */}
                                                <section className="space-y-4 md:space-y-0 md:p-6 md:bg-white md:dark:bg-[#14171F] md:rounded-2xl md:border md:border-slate-300/90 md:dark:border-white/10 md:shadow-sm flex flex-col justify-between">
                                                    <div>
                                                        <SectionHeader icon={<Calendar className="h-5 w-5 text-amber-400" />} title="Renewal Deadline" />
                                                        <div className="pt-4 space-y-4">
                                                            <div className="p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl flex items-center justify-between">
                                                                <div>
                                                                    <p className="text-sm font-bold text-amber-600 dark:text-amber-400">{displayDeadline}</p>
                                                                    <p className="text-xs text-amber-600/80 dark:text-amber-500/70 font-semibold">11:59 PM</p>
                                                                </div>
                                                                <span className="text-xs text-amber-600 dark:text-amber-400 flex items-center gap-1 font-medium bg-amber-500/10 px-2.5 py-1 rounded-full">
                                                                    <Lock className="h-3 w-3" /> Auto Calculated
                                                                </span>
                                                            </div>
                                                            <div className="bg-slate-100 dark:bg-white/5 p-3 rounded-xl border border-slate-200 dark:border-white/5 space-y-1">
                                                                <p className="text-[10px] text-slate-600 dark:text-gray-400 font-semibold uppercase tracking-wider">At this deadline:</p>
                                                                <ul className="text-xs text-slate-700 dark:text-gray-300 space-y-1 list-disc pl-4">
                                                                    <li>Final date for students to renew current bus services</li>
                                                                    <li>Automatic reminders are sent to all unrenewed students</li>
                                                                    <li>After 11:59 PM, the Soft Block phase begins immediately</li>
                                                                </ul>
                                                            </div>
                                                        </div>
                                                    </div>
                                                </section>

                                                {/* Card 4: Soft Block */}
                                                <section className="space-y-4 md:space-y-0 md:p-6 md:bg-white md:dark:bg-[#14171F] md:rounded-2xl md:border md:border-slate-300/90 md:dark:border-white/10 md:shadow-sm">
                                                    <SectionHeader icon={<Lock className="h-5 w-5 text-orange-400" />} title="Soft Block" />
                                                    <div className="space-y-4 pt-4">
                                                        <div className="p-3 bg-orange-500/10 border border-orange-500/20 rounded-xl flex items-center justify-between">
                                                            <div>
                                                                <p className="text-sm font-bold text-orange-600 dark:text-orange-400">{displaySoftBlock}</p>
                                                                <p className="text-xs text-orange-600/80 dark:text-orange-500/70 font-semibold">12:00 AM</p>
                                                            </div>
                                                            <span className="text-xs text-orange-600 dark:text-orange-400 flex items-center gap-1 font-medium bg-orange-500/10 px-2.5 py-1 rounded-full">
                                                                <Lock className="h-3 w-3" /> Auto Calculated
                                                            </span>
                                                        </div>
                                                        <div className="bg-slate-100 dark:bg-white/5 p-3 rounded-xl border border-slate-200 dark:border-white/5 space-y-1">
                                                            <p className="text-[10px] text-slate-600 dark:text-gray-400 font-semibold uppercase tracking-wider">At this point:</p>
                                                            <ul className="text-xs text-slate-700 dark:text-gray-300 space-y-1 list-disc pl-4">
                                                                <li>Student becomes Soft Blocked</li>
                                                                <li>Seat is released & bus capacity updated</li>
                                                                <li>Transport entitlement is removed</li>
                                                            </ul>
                                                        </div>
                                                    </div>
                                                </section>

                                                {/* Card 5: Future Session Activation */}
                                                <section className="space-y-4 md:space-y-0 md:p-6 md:bg-white md:dark:bg-[#14171F] md:rounded-2xl md:border md:border-slate-300/90 md:dark:border-white/10 md:shadow-sm flex flex-col justify-between">
                                                    <div>
                                                        <SectionHeader icon={<Sparkles className="h-5 w-5 text-indigo-400" />} title="Future Session Activation" />
                                                        <div className="space-y-4 pt-4">
                                                            <div className="p-3 bg-indigo-500/10 border border-indigo-500/20 rounded-xl flex items-center justify-between">
                                                                <div>
                                                                    <p className="text-sm font-bold text-indigo-600 dark:text-indigo-400">{displayActivation}</p>
                                                                    <p className="text-xs text-indigo-600/80 dark:text-indigo-500/70 font-semibold">Only after successful Soft Block</p>
                                                                </div>
                                                                <span className="text-xs text-indigo-600 dark:text-indigo-400 flex items-center gap-1 font-medium bg-indigo-500/10 px-2.5 py-1 rounded-full">
                                                                    <Lock className="h-3 w-3" /> Auto Calculated
                                                                </span>
                                                            </div>
                                                            <div className="bg-slate-100 dark:bg-white/5 p-3 rounded-xl border border-slate-200 dark:border-white/5 space-y-1">
                                                                <p className="text-[10px] text-indigo-700 dark:text-indigo-400 font-semibold uppercase tracking-wider">Activation Process Flow:</p>
                                                                <div className="text-xs text-slate-700 dark:text-gray-300 space-y-2 mt-1">
                                                                    <div className="flex items-center gap-2">
                                                                        <span className="h-4 w-4 rounded-full bg-indigo-500/20 text-indigo-400 text-[10px] flex items-center justify-center font-bold">1</span>
                                                                        <span>Verified upcoming students processed</span>
                                                                    </div>
                                                                    <div className="flex items-center gap-2">
                                                                        <span className="h-4 w-4 rounded-full bg-indigo-500/20 text-indigo-400 text-[10px] flex items-center justify-center font-bold">2</span>
                                                                        <span>Automatic seat allocation runs</span>
                                                                    </div>
                                                                    <div className="flex items-center gap-2">
                                                                        <span className="h-4 w-4 rounded-full bg-indigo-500/20 text-indigo-400 text-[10px] flex items-center justify-center font-bold">3</span>
                                                                        <span>Alternative bus search if full</span>
                                                                    </div>
                                                                    <div className="flex items-center gap-2">
                                                                        <span className="h-4 w-4 rounded-full bg-indigo-500/20 text-indigo-400 text-[10px] flex items-center justify-center font-bold">4</span>
                                                                        <span>Push to pending_seat_allocation if no space</span>
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    </div>
                                                </section>

                                                {/* Card 6: Hard Delete */}
                                                <section className="space-y-4 md:space-y-0 md:p-6 md:bg-white md:dark:bg-[#14171F] md:rounded-2xl md:border md:border-slate-300/90 md:dark:border-white/10 md:shadow-sm">
                                                    <SectionHeader icon={<Trash2 className="h-5 w-5 text-red-400" />} title="Hard Delete" badge="CRITICAL" />
                                                    <div className="space-y-4 pt-4">
                                                        <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-xl flex items-center justify-between">
                                                            <div>
                                                                <p className="text-sm font-bold text-red-600 dark:text-red-400">{displayHardDelete}</p>
                                                                <p className="text-[10px] text-red-600/80 dark:text-red-500/70 font-semibold">Permanently deletes inactive records</p>
                                                            </div>
                                                            <span className="text-xs text-red-600 dark:text-red-400 flex items-center gap-1 font-medium bg-red-500/10 px-2.5 py-1 rounded-full">
                                                                <Lock className="h-3 w-3" /> Auto Calculated
                                                            </span>
                                                        </div>
                                                        <div className="grid grid-cols-1 gap-4">
                                                            <TextField
                                                                id="urgentWarningDays"
                                                                label="Critical Warning Days (Before Delete)"
                                                                type="number"
                                                                value={dates.urgentWarningDays}
                                                                originalValue={originalDates.urgentWarningDays}
                                                                onChange={(v) => setDates(prev => ({ ...prev, urgentWarningDays: Number(v) }))}
                                                            />
                                                        </div>
                                                        <div className="bg-slate-100 dark:bg-white/5 p-3 rounded-xl border border-slate-200 dark:border-white/5">
                                                            <p className="text-xs text-slate-700 dark:text-gray-300">
                                                                Students still inactive after two complete academic sessions are permanently removed. Warning notices begin {dates.urgentWarningDays} days prior.
                                                            </p>
                                                        </div>
                                                    </div>
                                                </section>

                                            </div>

                                            {/* Policy Backups (Max 2 unreferenced) */}
                                            {policyBackups.length > 0 && (
                                                <div className="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50/80 dark:bg-[#14171F] p-4 space-y-2.5">
                                                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                                                        <History className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
                                                        <span>Previous Schedule Backups ({policyBackups.length}/2 kept)</span>
                                                    </div>
                                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                                        {policyBackups.map((bk: any, idx: number) => {
                                                            const s = bk?.policy?.academicSessionStart;
                                                            const label = s ? `${getOrdinal(s.day)} ${MONTH_NAMES[s.month]}` : 'Unknown';
                                                            return (
                                                                <div key={bk.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200/80 dark:border-white/10 bg-white dark:bg-[#0B0D12] px-3 py-2">
                                                                    <div className="min-w-0">
                                                                        <p className="text-xs font-bold text-slate-900 dark:text-white">
                                                                            Starts {label} <span className="font-normal text-[10px] text-slate-500 dark:text-slate-400">(v{bk.revision} • Backup {idx + 1})</span>
                                                                        </p>
                                                                        <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                                                                            Effective {formatPolicyDateTime(bk.effective_from)}
                                                                        </p>
                                                                    </div>
                                                                    <Button
                                                                        type="button"
                                                                        size="sm"
                                                                        variant="ghost"
                                                                        disabled={Boolean(pendingPolicyRev)}
                                                                        onClick={() => handlePrefillPolicyBackup(bk)}
                                                                        className="h-7 px-2.5 text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-500/10 shrink-0 cursor-pointer disabled:opacity-50"
                                                                    >
                                                                        <RotateCcw className="h-3 w-3 mr-1" />
                                                                        Revert
                                                                    </Button>
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            )}

                                            {/* Visual System Lifecycle Timeline at bottom */}
                                            <div className="mt-2 p-6 bg-white dark:bg-[#14171F] rounded-2xl border border-slate-300/90 dark:border-white/10 shadow-sm space-y-6">
                                                <h3 className="text-sm font-bold text-slate-900 dark:text-white tracking-wide flex items-center gap-2">
                                                    <Layers className="h-4 w-4 text-blue-600 dark:text-blue-400" /> Complete System Lifecycle Timeline
                                                </h3>
                                                <div className="relative pl-6 sm:pl-0 sm:grid sm:grid-cols-8 sm:gap-2 space-y-6 sm:space-y-0 pb-2">
                                                    {/* Line for desktop — starts exactly at circle 1 center and ends at circle 8 center */}
                                                    <div className="hidden sm:block absolute top-4 left-[6.25%] right-[6.25%] h-0.5 bg-slate-300 dark:bg-white/20 z-0" />
                                                    {/* Line for mobile */}
                                                    <div className="sm:hidden absolute top-4 bottom-4 left-[39px] w-0.5 bg-slate-300 dark:bg-white/20 z-0" />

                                                    {[
                                                        { label: 'Session Starts', date: displaySessionStart },
                                                        { label: 'Reminder 1', date: displayReminder1 },
                                                        { label: 'Reminder 2', date: displayReminder2 },
                                                        { label: 'Final Reminder', date: displayFinalReminder },
                                                        { label: 'Renewal Deadline', date: displayDeadline },
                                                        { label: 'Soft Block', date: displaySoftBlock },
                                                        { label: 'Activation', date: displayActivation },
                                                        { label: 'Hard Delete', date: displayHardDeleteShort }
                                                    ].map((item, idx) => (
                                                        <div key={idx} className="relative z-10 flex sm:flex-col items-center gap-4 sm:gap-2 sm:text-center">
                                                            <div className="h-8 w-8 rounded-full border-2 border-blue-500 bg-blue-50 dark:bg-[#0E172A] flex items-center justify-center text-xs font-bold text-blue-700 dark:text-blue-200 shrink-0">
                                                                {idx + 1}
                                                            </div>
                                                            <div>
                                                                <p className="text-xs font-semibold text-slate-900 dark:text-white leading-tight">{item.label}</p>
                                                                <p className="text-[10px] text-blue-600 dark:text-blue-400 font-medium mt-0.5">{item.date}</p>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>

                                        </div>
                                    );
                                })()}
                            </div>

                            {/* TERMS & CONDITIONS SECTION (hidden — removed from System Configuration) */}
                            <div id="terms-section" className="hidden">
                                <div className="md:hidden flex items-center gap-2 mb-4 px-4 py-3 bg-white dark:bg-white/5 rounded-xl border border-slate-200 dark:border-white/10">
                                    <ScrollText className="h-4 w-4 text-indigo-400" />
                                    <h2 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">Terms & Conditions</h2>
                                </div>
                                <div className="bg-white dark:bg-[#0E0F12] border border-slate-200 dark:border-white/10 rounded-2xl p-5 md:bg-transparent md:dark:bg-transparent md:border-none md:dark:border-none md:p-0 md:rounded-none">
                                    <div className="space-y-6 animate-in fade-in duration-300">
                                        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
                                            {/* Page Header Edit */}
                                            <div className="lg:col-span-2 p-6 rounded-2xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/5 md:bg-slate-50 md:dark:bg-[#0E0F12] md:border-slate-200 md:dark:border-white/10 flex flex-col">
                                                <SectionHeader icon={<FileText className="h-5 w-5 text-indigo-400" />} title="Page Header" />
                                                <div className="mt-2">
                                                    <TextField
                                                        id="terms-title"
                                                        label="Document Title"
                                                        value={termsConfig.title}
                                                        originalValue={originalTermsConfig?.title || ''}
                                                        onChange={(val) => setTermsConfig(prev => ({ ...prev, title: String(val) }))}
                                                        placeholder="e.g. Terms & Conditions"
                                                    />
                                                </div>
                                            </div>

                                            {/* Preview Card */}
                                            <div className="p-6 rounded-2xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/5 md:bg-slate-50 md:dark:bg-[#0E0F12] md:border-slate-200 md:dark:border-white/10 flex flex-col justify-between">
                                                <div>
                                                    <SectionHeader icon={<Info className="h-5 w-5 text-blue-400" />} title="Quick Information" />
                                                    <div className="space-y-4 text-sm text-gray-400 mt-2">
                                                        <p>
                                                            The Terms & Conditions page is a public page accessible to all users.
                                                            Currently, it has <strong>{termsConfig.sections.length}</strong> sections.
                                                        </p>
                                                        <p>
                                                            Last Updated: <span className="text-white">{termsUpdatedAt || 'Not set'}</span>
                                                        </p>
                                                    </div>
                                                </div>
                                                <Button
                                                    variant="outline"
                                                    className="w-full mt-4 border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:text-white dark:hover:bg-white/5"
                                                    onClick={() => window.open('/terms-and-conditions', '_blank')}
                                                >
                                                    View Live Page
                                                </Button>
                                            </div>
                                        </div>

                                        {/* Sections Editor */}
                                        <div className="space-y-4">
                                            <div className="flex items-center justify-between px-2">
                                                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Content Sections</h3>
                                                <span className="text-xs text-slate-600 dark:text-gray-500 bg-slate-200/70 dark:bg-white/5 px-2 py-1 rounded-md">
                                                    Total Sections: {termsConfig.sections.length}
                                                </span>
                                            </div>

                                            <div className="grid grid-cols-1 gap-4">
                                                {termsConfig.sections.map((section, index) => (
                                                    <div key={index} className="p-6 rounded-2xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/5 md:bg-slate-50 md:dark:bg-[#0E0F12] md:border-slate-200 md:dark:border-white/10 space-y-4 relative group">
                                                        <div className="absolute top-4 right-4 z-10">
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                onClick={() => {
                                                                    const newSections = [...termsConfig.sections];
                                                                    newSections.splice(index, 1);
                                                                    setTermsConfig(prev => ({ ...prev, sections: newSections }));
                                                                }}
                                                                className="h-8 w-8 text-red-500 hover:text-red-400 hover:bg-red-500/10"
                                                                title="Delete Section"
                                                            >
                                                                <Trash2 className="h-4 w-4" />
                                                            </Button>
                                                        </div>

                                                        <TextField
                                                            id={`section-title-${index}`}
                                                            label="Section Title"
                                                            value={section.title}
                                                            originalValue={originalTermsConfig?.sections[index]?.title || ''}
                                                            onChange={(val) => {
                                                                const newSections = [...termsConfig.sections];
                                                                newSections[index].title = String(val);
                                                                setTermsConfig(prev => ({ ...prev, sections: newSections }));
                                                            }}
                                                            placeholder="e.g. 1. Introduction"
                                                        />

                                                        <div className="space-y-2">
                                                            <span className="text-sm font-medium text-gray-400">Content</span>
                                                            <Textarea
                                                                value={section.content}
                                                                onChange={(e) => {
                                                                    const newSections = [...termsConfig.sections];
                                                                    newSections[index].content = e.target.value;
                                                                    setTermsConfig(prev => ({ ...prev, sections: newSections }));
                                                                }}
                                                                className="bg-white dark:bg-black/40 border-slate-200 dark:border-white/5 text-slate-900 dark:text-slate-300 min-h-[140px] resize-y focus:border-indigo-500/50 font-sans text-sm leading-relaxed"
                                                                placeholder="Enter section content..."
                                                            />
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>

                                            <Button
                                                variant="outline"
                                                onClick={() => {
                                                    setTermsConfig(prev => ({
                                                        ...prev,
                                                        sections: [
                                                            ...prev.sections,
                                                            { id: `section-${Date.now()}`, title: `${prev.sections.length + 1}. New Section`, content: '' }
                                                        ]
                                                    }));
                                                }}
                                                className="w-full border-dashed border-slate-300 hover:border-blue-500/60 hover:bg-blue-50 text-slate-600 hover:text-blue-700 dark:border-white/10 dark:hover:border-indigo-500/50 dark:hover:bg-indigo-500/5 dark:text-gray-400 dark:hover:text-indigo-400 py-8"
                                            >
                                                <Plus className="h-4 w-4 mr-2" />
                                                Add New Content Section
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            </div>


                            {/* PRIVACY SECTION (hidden — removed from System Configuration) */}
                            <div id="privacy-section" className="hidden">
                                <div className="md:hidden flex items-center gap-2 mb-4 px-4 py-3 bg-white dark:bg-white/5 rounded-xl border border-slate-200 dark:border-white/10">
                                    <Shield className="h-4 w-4 text-emerald-400" />
                                    <h2 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">Privacy Policy</h2>
                                </div>

                                <div className="bg-white dark:bg-[#0E0F12] border border-slate-200 dark:border-white/10 rounded-2xl p-5 md:bg-transparent md:dark:bg-transparent md:border-none md:dark:border-none md:p-0 md:rounded-none">
                                    <div className="space-y-6 animate-in fade-in duration-300">
                                        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
                                            {/* Page Header Edit */}
                                            <div className="lg:col-span-2 p-6 rounded-2xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/5 md:bg-slate-50 md:dark:bg-[#0E0F12] md:border-slate-200 md:dark:border-white/10 flex flex-col">
                                                <SectionHeader icon={<Shield className="h-5 w-5 text-emerald-400" />} title="Page Header" />
                                                <div className="mt-2">
                                                    <TextField
                                                        id="privacy-title"
                                                        label="Document Title"
                                                        value={privacyConfig.title}
                                                        originalValue={originalPrivacyConfig?.title || ''}
                                                        onChange={(val) => setPrivacyConfig(prev => ({ ...prev, title: String(val) }))}
                                                        placeholder="e.g. Privacy Policy"
                                                    />
                                                </div>
                                            </div>

                                            {/* Preview Card */}
                                            <div className="p-6 rounded-2xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/5 md:bg-slate-50 md:dark:bg-[#0E0F12] md:border-slate-200 md:dark:border-white/10 flex flex-col justify-between">
                                                <div>
                                                    <SectionHeader icon={<Info className="h-5 w-5 text-blue-400" />} title="Quick Information" />
                                                    <div className="space-y-4 text-sm text-gray-400 mt-2">
                                                        <p>
                                                            The Privacy Policy is a public document outlining how user data is handled.
                                                            Currently, it has <strong>{privacyConfig.sections.length}</strong> sections.
                                                        </p>
                                                        <p>
                                                            Last Updated: <span className="text-white">{privacyUpdatedAt || 'Not set'}</span>
                                                        </p>
                                                    </div>
                                                </div>
                                                <Button
                                                    variant="outline"
                                                    className="w-full mt-4 border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:text-white dark:hover:bg-white/5"
                                                    onClick={() => window.open('/privacy-policy', '_blank')}
                                                >
                                                    View Live Page
                                                </Button>
                                            </div>
                                        </div>

                                        {/* Sections Editor */}
                                        <div className="space-y-4">
                                            <div className="flex items-center justify-between px-2">
                                                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Content Sections</h3>
                                                <span className="text-xs text-slate-600 dark:text-gray-500 bg-slate-200/70 dark:bg-white/5 px-2 py-1 rounded-md">
                                                    Total Sections: {privacyConfig.sections.length}
                                                </span>
                                            </div>

                                            <div className="grid grid-cols-1 gap-4">
                                                {privacyConfig.sections.map((section, index) => (
                                                    <div key={index} className="p-6 rounded-2xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/5 md:bg-slate-50 md:dark:bg-[#0E0F12] md:border-slate-200 md:dark:border-white/10 space-y-4 relative group">
                                                        <div className="absolute top-4 right-4 z-10">
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                onClick={() => {
                                                                    const newSections = [...privacyConfig.sections];
                                                                    newSections.splice(index, 1);
                                                                    setPrivacyConfig(prev => ({ ...prev, sections: newSections }));
                                                                }}
                                                                className="h-8 w-8 text-red-500 hover:text-red-400 hover:bg-red-500/10"
                                                                title="Delete Section"
                                                            >
                                                                <Trash2 className="h-4 w-4" />
                                                            </Button>
                                                        </div>

                                                        <TextField
                                                            id={`privacy-section-title-${index}`}
                                                            label="Section Title"
                                                            value={section.title}
                                                            originalValue={originalPrivacyConfig?.sections[index]?.title || ''}
                                                            onChange={(val) => {
                                                                const newSections = [...privacyConfig.sections];
                                                                newSections[index].title = String(val);
                                                                setPrivacyConfig(prev => ({ ...prev, sections: newSections }));
                                                            }}
                                                            placeholder="e.g. 1. Introduction"
                                                        />

                                                        <div className="space-y-2">
                                                            <span className="text-sm font-medium text-gray-400">Content</span>
                                                            <Textarea
                                                                value={section.content}
                                                                onChange={(e) => {
                                                                    const newSections = [...privacyConfig.sections];
                                                                    newSections[index].content = e.target.value;
                                                                    setPrivacyConfig(prev => ({ ...prev, sections: newSections }));
                                                                }}
                                                                className="bg-white dark:bg-black/40 border-slate-200 dark:border-white/5 text-slate-900 dark:text-slate-300 min-h-[140px] resize-y focus:border-indigo-500/50 font-sans text-sm leading-relaxed"
                                                                placeholder="Enter section content..."
                                                            />
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>

                                            <Button
                                                variant="outline"
                                                onClick={() => {
                                                    setPrivacyConfig(prev => ({
                                                        ...prev,
                                                        sections: [
                                                            ...prev.sections,
                                                            { id: `section-${Date.now()}`, title: `${prev.sections.length + 1}. New Section`, content: '' }
                                                        ]
                                                    }));
                                                }}
                                                className="w-full border-dashed border-slate-300 hover:border-blue-500/60 hover:bg-blue-50 text-slate-600 hover:text-blue-700 dark:border-white/10 dark:hover:border-indigo-500/50 dark:hover:bg-indigo-500/5 dark:text-gray-400 dark:hover:text-indigo-400 py-8"
                                            >
                                                <Plus className="h-4 w-4 mr-2" />
                                                Add New Content Section
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                    </div>
                </div>
            </div>

            {/* Floating Save Bar */}
            {hasChanges && (
                <div 
                    className="fixed bottom-0 left-0 right-0 md:left-[var(--save-bar-left)] bg-white/95 dark:bg-[#12131A]/95 backdrop-blur-xl border-t border-slate-200 dark:border-white/10 p-4 z-50 transition-all duration-300"
                    style={{
                        '--save-bar-left': isCollapsed ? 'var(--sidebar-width-collapsed)' : 'var(--sidebar-width-expanded)'
                    } as React.CSSProperties}
                >
                    <div className="max-w-5xl mx-auto flex items-center justify-between">
                        <div className="flex items-center gap-3">
                            <div className="h-2 w-2 rounded-full bg-amber-500 animate-pulse" />
                            <span className="text-slate-900 dark:text-white font-medium">Unsaved Changes</span>
                        </div>
                        <div className="flex gap-3">
                            <Button variant="outline" onClick={handleRestoreAll} className="border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-white/20 dark:text-white dark:hover:bg-white/10">
                                <RotateCcw className="h-4 w-4 mr-2" />Restore
                            </Button>
                            <Button
                                onClick={() => setShowConfirmDialog(true)}
                                disabled={saving}
                                className="bg-blue-600 hover:bg-blue-700 dark:bg-indigo-600 dark:hover:bg-indigo-700 text-white"
                            >
                                {saving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
                                Save Configuration
                            </Button>
                        </div>
                    </div>
                </div>
            )}

            {/* Confirm Dialog */}
            <ConfirmDialog
                open={showConfirmDialog}
                onOpenChange={setShowConfirmDialog}
                onConfirm={handleSave}
                title="Save Configuration"
                description="Are you sure you want to save these changes? This will update the system configuration immediately."
                confirmLabel={saving ? 'Saving...' : 'Save'}
                cancelLabel="Cancel"
                variant="warning"
            />
        </div >
    );
}
