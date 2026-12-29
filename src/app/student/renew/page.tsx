"use client";

import PaymentModeSelector from '@/components/PaymentModeSelector';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card,CardContent } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select,SelectContent,SelectItem,SelectTrigger,SelectValue } from '@/components/ui/select';
import { useAuth } from '@/contexts/auth-context';
import {
	calculateSessionDates,
	clearPaymentSession,
    getPaymentSession,
	hasCompletedPayment
} from '@/lib/payment/application-payment.service';
import { daysUntil,isDateExpired,parseFirestoreDate } from '@/lib/utils/date-utils';
import {
	AlertCircle,
	AlertTriangle,
	ArrowLeft,
	Bus,
	Calendar,
	CheckCircle,
	Clock,
	Copy,
	Download,
	History,
	IndianRupee,
	Info,
	Loader2,
	Receipt,
	RefreshCw,
	ShieldCheck,
	Sparkles,
	TrendingUp,
	User,
	Zap,
	XCircle
} from 'lucide-react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import React,{ useEffect,useState } from 'react';
import { toast } from 'sonner';
// Migrated: Server-side API → PostgreSQL (no Firestore client reads)
import ErrorBoundary from '@/components/ErrorBoundary';
import { useApiCollection } from '@/hooks/useApiCollection';
import { safeImageSrc } from '@/lib/security/url-sanitizer';

interface Transaction {
  studentId: string;
  studentName: string;
  amount: number;
  paymentMethod: 'online' | 'offline';
  paymentId: string;
  timestamp: string;
  durationYears: number;
  validUntil: string;
  approvedBy?: string;
  status?: 'completed' | 'pending' | 'failed';
}

function formatOrdinalDate(dateVal: any) {
  if (!dateVal) return null;
  const d = dateVal?.toDate ? dateVal.toDate() : new Date(dateVal);
  if (isNaN(d.getTime())) return null;
  const day = d.getDate();
  const months = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
  ];
  const month = months[d.getMonth()];
  const year = d.getFullYear();
  const suffix =
    day === 1 || day === 21 || day === 31
      ? "st"
      : day === 2 || day === 22
      ? "nd"
      : day === 3 || day === 23
      ? "rd"
      : "th";
  return (
    <span>
      {day}
      <sup className="text-[10px] sm:text-xs font-semibold">{suffix}</sup> {month}, {year}
    </span>
  );
}

export default function StudentRenewalPage() {
  const { currentUser, userData, loading } = useAuth();
  const router = useRouter();

  const [activeTab, setActiveTab] = useState<'renewal' | 'history'>('renewal');
  const [studentData, setStudentData] = useState<any>(null);
  const [loadingStudent, setLoadingStudent] = useState(true);
  const [selectedDuration, setSelectedDuration] = useState<number>(1);
  const [sessionInfo, setSessionInfo] = useState<any>(null);
  const [showPaymentSection, setShowPaymentSection] = useState(false);
  const [renewalCompleted, setRenewalCompleted] = useState(false);
  const [processingRenewal, setProcessingRenewal] = useState(false);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loadingTransactions, setLoadingTransactions] = useState(false);
  const [isProceedingToPayment, setIsProceedingToPayment] = useState(false);
  const [baseFee, setBaseFee] = useState<number>(0);
  const [loadingFee, setLoadingFee] = useState(true);
  const [feeError, setFeeError] = useState(false);
  const [downloadingReceiptId, setDownloadingReceiptId] = useState<string | null>(null);
  const [deadlineConfig, setDeadlineConfig] = useState<any>(null);
  const [deadlineConfigError, setDeadlineConfigError] = useState(false);
  const [retryingRenewalData, setRetryingRenewalData] = useState(false);

  const getStudentCycleStartYear = (student: any): number | null => {
    const raw = student?.sessionEndYear ?? student?.session_end_year;
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 2000 && parsed <= 2200) {
      return parsed;
    }
    const validUntil = parseFirestoreDate(student?.validUntil ?? student?.valid_until);
    if (validUntil && !Number.isNaN(validUntil.getTime())) {
      const year = validUntil.getFullYear();
      if (year >= 2000 && year <= 2200) return year;
    }
    return null;
  };

  // Fetch deadline config (stale-while-revalidate via session cache)
  const fetchDeadlineConfig = async () => {
    setDeadlineConfigError(false);
    const cycleStartYear = getStudentCycleStartYear(studentData);
    if (!cycleStartYear) {
      setDeadlineConfig(null);
      setDeadlineConfigError(true);
      return;
    }
    try {
      const response = await fetch(`/api/academic-policy?cycleStartYear=${cycleStartYear}`, { cache: 'no-store' });
      if (response.ok) {
        const data = await response.json();
        setDeadlineConfig(data.policy);
      } else {
        setDeadlineConfig(null);
        setDeadlineConfigError(true);
      }
    } catch (error) {
      console.error('Error resolving academic policy:', error);
      setDeadlineConfig(null);
      setDeadlineConfigError(true);
    }
  };

  // Fetch buses data from PostgreSQL via API
  const { data: buses, refresh: refreshBuses } = useApiCollection('buses', {
    pageSize: 50, orderByField: 'busNumber', orderDirection: 'asc', autoRefresh: false,
  });

  // Find bus data based on student's busId
  const studentBusId = studentData?.busId;
  const busData = (studentData && buses.length && studentBusId)
    ? buses.find((bus: any) => bus.busId === studentBusId || bus.id === studentBusId) || null
    : null;

  // Resolve fees for the exact renewal cycle; do not reuse a cached global fee.
  const fetchBusFee = async () => {
    const cycleStartYear = getStudentCycleStartYear(studentData);
    if (!cycleStartYear) {
      setBaseFee(0);
      setFeeError(true);
      setLoadingFee(false);
      return;
    }
    setLoadingFee(true);
    setFeeError(false);
    try {
      const response = await fetch(`/api/settings/bus-fees?cycleStartYear=${cycleStartYear}&purpose=renewal`, { cache: 'no-store' });
      if (response.ok) {
        const result = await response.json();
        if (result.success && typeof result.amount === 'number' && result.amount > 0) {
          setBaseFee(result.amount);
        } else {
          setBaseFee(0);
          setFeeError(true);
        }
      } else {
        console.warn('Failed to fetch bus fee from API');
        setBaseFee(0);
        setFeeError(true);
      }
    } catch (error) {
      console.error('Error fetching bus fee:', error);
      setBaseFee(0);
      setFeeError(true);
    } finally {
      setLoadingFee(false);
    }
  };

  const resolvedCycleStartYear = getStudentCycleStartYear(studentData);
  useEffect(() => {
    if (!resolvedCycleStartYear) return;
    void Promise.all([fetchDeadlineConfig(), fetchBusFee()]);
  }, [resolvedCycleStartYear]);

  const handleRetryRenewalData = async () => {
    setRetryingRenewalData(true);
    try {
      await Promise.all([fetchDeadlineConfig(), fetchBusFee()]);
    } finally {
      setRetryingRenewalData(false);
    }
  };

  // Fetch student data
  useEffect(() => {
    if (loading) return; // Wait until auth state settles

    if (!currentUser || !userData) {
      setLoadingStudent(false);
      return;
    }

    // Optimization: Use userData from context instead of re-fetching student doc
    setStudentData(userData);

    if (userData.validUntil) {
      if (hasCompletedPayment(currentUser.uid, 'renewal')) {
        setRenewalCompleted(true);
      }
    }
    setLoadingStudent(false);
  }, [currentUser, userData, loading]);

  // Automatic Payment Recovery Trigger (Phase 4)
  useEffect(() => {
    if (!currentUser || !studentData || renewalCompleted) return;

    const session = getPaymentSession(currentUser.uid, 'renewal');
    if (session?.status !== 'processing' || !session.razorpayOrderId) return;
    const orderId = session.razorpayOrderId;
    const triggerRecovery = async () => {
      try {
        const token = await currentUser.getIdToken();
        const response = await fetch(`/api/payment/recover?orderId=${encodeURIComponent(orderId)}`, {
          headers: {
            'Authorization': `Bearer ${token}`
          }
        });
        if (response.ok) {
          const data = await response.json();
          const { status } = data;
          if (data.orderId === orderId && data.paymentId && (status === 'success' || status === 'pending_approval')) {
            console.log('✅ Renewal recovered successfully!');
            toast.success('Your online payment was verified successfully!');
            setRenewalCompleted(true);
            setActiveTab('history');
          } else if (status === 'processing' || status === 'verification_pending') {
            // Silent — PaymentModeSelector is the active recovery surface
            console.log(`[Renewal Recovery] status=${status} — silent`);
          } else {
            // failed / not_found — do nothing
            console.log(`[Renewal Recovery] status=${status} — no action`);
          }
        }
      } catch (err) {
        console.error('[Renewal Recovery] failed:', err);
      }
    };

    triggerRecovery();
  }, [currentUser, studentData, renewalCompleted]);

  // Fetch transaction history
  useEffect(() => {
    const fetchTransactions = async () => {
      if (!currentUser || activeTab !== 'history') return;

      setLoadingTransactions(true);
      try {
        const token = await currentUser.getIdToken();
        const response = await fetch('/api/payment/transactions', {
          headers: {
            'Authorization': `Bearer ${token}`
          }
        });

        if (response.ok) {
          const data = await response.json();
          setTransactions(data.transactions || []);
        }
      } catch (error) {
        console.error('Error fetching transactions:', error);
        toast.error('Failed to load transaction history');
      } finally {
        setLoadingTransactions(false);
      }
    };

    fetchTransactions();
  }, [currentUser, activeTab]);

  // Calculate session info synchronously via useMemo (no extra render lag / error flash)
  // Note: sessionInfo is already declared above via useState; we sync it cleanly whenever inputs change.
  useEffect(() => {
    if (selectedDuration && studentData && baseFee) {
      const baseYear = getStudentCycleStartYear(studentData);
      if (!baseYear) {
        setSessionInfo(null);
        return;
      }

      // Calculate the NEW session they're paying for
      // Only calculate if deadlineConfig is loaded
      const info = deadlineConfig ? calculateSessionDates(baseYear, selectedDuration, deadlineConfig) : null;
      const fee = baseFee * selectedDuration;

      if (info) {
        console.log('📊 Renewal Summary Calculated:');
        console.log('- Duration:', selectedDuration, 'years');
        console.log('- Session:', info.sessionStartYear, '-', info.sessionEndYear);
        console.log('- Valid Until:', new Date(info.validUntil).toLocaleDateString());
        console.log('- Fee:', fee);

        setSessionInfo({
          ...info,
          fee,
          duration: selectedDuration
        });
      }
    }
  }, [selectedDuration, studentData, baseFee, deadlineConfig]);

  const handlePaymentComplete = async (paymentDetails: any) => {
    setProcessingRenewal(true);

    try {
      clearPaymentSession(currentUser!.uid, 'renewal');
      setRenewalCompleted(true);
      toast.success('Renewal payment received. Check your dashboard for approval status.');
      setActiveTab('history');

      setTimeout(() => {
        router.push('/student');
      }, 2000);
    } catch (error) {
      console.error('Error processing renewal:', error);
      toast.error('Failed to complete renewal. Please contact support.');
    } finally {
      setProcessingRenewal(false);
    }
  };

  const handleDownloadReceipt = async (paymentId: string) => {
    if (!paymentId) {
      toast.error('Payment ID not found');
      return;
    }

    setDownloadingReceiptId(paymentId);
    const loadingToastId = toast.loading('Preparing your receipt...');
    try {
      if (!currentUser) {
        toast.dismiss(loadingToastId);
        toast.error('Authentication required');
        setDownloadingReceiptId(null);
        return;
      }

      const token = await currentUser.getIdToken();
      const response = await fetch(`/api/payment/receipt/${paymentId}`, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });

      if (!response.ok) throw new Error('Failed to generate receipt');

      const contentDisposition = response.headers.get('Content-Disposition') || '';
      const filenameMatch = contentDisposition.match(/filename="?([^";]+)"?/i);
      const downloadFilename = filenameMatch?.[1] || `Receipt_${paymentId}.pdf`;

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = downloadFilename;
      // For mobile compatibility: append to body, click, and cleanup
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();

      // Increased delay for mobile browsers to successfully trigger the download
      setTimeout(() => {
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
      }, 500);

      toast.dismiss(loadingToastId);
      toast.success('Receipt downloaded successfully');
    } catch (error) {
      console.error('Error downloading receipt:', error);
      toast.dismiss(loadingToastId);
      toast.error('Failed to download receipt');
    } finally {
      setDownloadingReceiptId(null);
    }
  };

  const handleOfflinePayment = async (data?: { paymentId?: string; receiptUrl?: string; paidAt?: string }) => {
    if (!sessionInfo) {
      toast.error('Session information not ready. Please try again.');
      return;
    }

    try {
      const response = await fetch('/api/student/renew-service-v2', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${await currentUser?.getIdToken()}`
        },
        body: JSON.stringify({
          durationYears: selectedDuration,
          totalFee: sessionInfo.fee,
          paymentMode: 'offline',
          transactionId: data?.paymentId || '',
          receiptImageUrl: data?.receiptUrl || '',
          paidAt: data?.paidAt || undefined,
        })
      });

      if (response.ok) {
        toast.success('Renewal application submitted. Please complete payment at the bus office.');
        return true;
      } else {
        const errData = await response.json().catch(() => null);
        throw new Error(errData?.error || 'Failed to submit renewal application');
      }
    } catch (error: any) {
      console.error('Error submitting renewal:', error);
      toast.error(error?.message || 'Failed to submit renewal application');
      return false;
    }
  };

  if (loading && !currentUser) {
    return (
      <div className="min-h-screen p-6 max-w-4xl mx-auto space-y-6 animate-pulse mt-12">
        <div className="h-10 w-48 bg-slate-200 dark:bg-zinc-800 rounded-md" />
        <div className="h-64 bg-slate-100 dark:bg-zinc-900 rounded-xl border border-slate-200 dark:border-zinc-800" />
      </div>
    );
  }

  if (!currentUser || userData?.role !== 'student') {
    router.push('/login');
    return null;
  }

  const validUntilDate = parseFirestoreDate(studentData?.validUntil);
  const isExpired = isDateExpired(validUntilDate);
  const daysUntilExpiry = daysUntil(validUntilDate);

  const isRenewalDataValid = Boolean(
    sessionInfo &&
    sessionInfo.validUntil &&
    sessionInfo.sessionStartYear &&
    sessionInfo.sessionEndYear &&
    sessionInfo.fee > 0 &&
    studentData &&
    baseFee > 0
  );
  const isRenewalDataLoading = loadingStudent || loadingFee || (!deadlineConfig && !deadlineConfigError);
  const isRenewalDataError = Boolean(!isRenewalDataLoading && !retryingRenewalData && (deadlineConfigError || feeError || !isRenewalDataValid));

  return (
    <ErrorBoundary>
    <div className="relative flex-1 w-full max-w-full min-w-0 overflow-x-clip min-h-screen bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-white transition-colors duration-200">
      {/* Static ambient gradient — zero blur filter, zero per-frame animation */}
      <div
        className="fixed inset-0 pointer-events-none -z-10"
        style={{
          background:
            'radial-gradient(600px circle at 15% 10%, rgba(251,113,133,0.10), transparent 60%), radial-gradient(600px circle at 85% 25%, rgba(251,191,36,0.08), transparent 60%)',
        }}
      />
      <div className="w-full max-w-7xl mx-auto min-w-0 px-4 sm:px-6 lg:px-8 pt-20 sm:pt-24 pb-20">
        {/* Main Content Grid */}
        {loadingStudent ? (
          <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-6 lg:gap-8 items-start animate-pulse min-w-0">
            <Card className="w-full min-w-0 h-96 bg-white dark:bg-gray-900 rounded-[2rem] border border-gray-200 dark:border-white/10 p-6 flex flex-col items-center justify-center space-y-4">
              <div className="w-20 h-20 rounded-full bg-slate-200 dark:bg-white/10" />
              <div className="w-32 h-6 rounded bg-slate-200 dark:bg-white/10" />
              <div className="w-24 h-4 rounded bg-slate-100 dark:bg-white/5" />
            </Card>
            <Card className="w-full min-w-0 h-96 bg-white dark:bg-gray-900 rounded-[2rem] border border-gray-200 dark:border-white/10 p-6 space-y-4">
              <div className="w-48 h-6 rounded bg-slate-200 dark:bg-white/10" />
              <div className="w-full h-20 rounded bg-slate-100 dark:bg-white/5" />
              <div className="w-full h-20 rounded bg-slate-100 dark:bg-white/5" />
            </Card>
          </div>
        ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-6 lg:gap-8 items-start min-w-0">

          {/* Left Column - Redesigned Student Identity Sidebar matching Bus Pass */}
          <div className="w-full min-w-0 h-full flex flex-col">
            <Card className="flex-1 border border-rose-100/70 dark:border-white/10 shadow-xl overflow-hidden bg-white dark:bg-gray-900 text-slate-900 dark:text-white rounded-[2rem] flex flex-col relative">
              <CardContent className="relative p-0 flex flex-col">
                {/* Hero Section */}
                <div className="pt-6 pb-4 px-4 sm:px-6 text-center border-b border-rose-100/60 dark:border-white/5">
                  <div className="relative mx-auto mb-3 w-20 h-20 sm:w-24 sm:h-24">
                    <div className="w-full h-full rounded-full p-0.5 bg-gradient-to-tr from-rose-400 via-amber-300 to-rose-500 shadow-md">
                      <div className="w-full h-full rounded-full overflow-hidden bg-rose-50 dark:bg-slate-800 flex items-center justify-center">
                        {studentData?.profilePhotoUrl ? (
                          <Image src={safeImageSrc(studentData.profilePhotoUrl)} alt="Profile" width={96} height={96} priority loading="eager" className="w-full h-full object-cover rounded-full" />
                        ) : (
                          <User className="w-8 h-8 sm:w-10 sm:h-10 text-rose-400 dark:text-slate-400" />
                        )}
                      </div>
                    </div>

                    <div className={`absolute -bottom-0.5 -right-0.5 w-6 h-6 sm:w-7 sm:h-7 rounded-full border-2 border-white dark:border-slate-900 flex items-center justify-center shadow-md ${isExpired ? 'bg-gradient-to-br from-red-500 to-rose-600' : 'bg-gradient-to-br from-emerald-400 to-teal-500'}`}>
                      {isExpired ? <AlertTriangle className="w-3 h-3 text-white" /> : <ShieldCheck className="w-3.5 h-3.5 text-white" />}
                    </div>
                  </div>

                  <h2 className="text-xl sm:text-2xl font-black tracking-tight text-slate-900 dark:text-white mb-1 uppercase">
                    {studentData?.fullName?.split(' ')[0] || userData?.name?.split(' ')[0]}
                  </h2>
                  <div className="inline-flex items-center gap-2 px-3 py-1 bg-slate-100 dark:bg-white/10 border border-slate-200/80 dark:border-white/10 rounded-xl group/id cursor-pointer hover:bg-slate-200/70 dark:hover:bg-white/15 transition-all"
                    onClick={() => {
                      navigator.clipboard.writeText(studentData?.enrollmentId || '');
                      toast.success('Enrollment ID copied!');
                    }}>
                    <p className="text-blue-600 dark:text-blue-400 font-mono text-xs tracking-wider font-black uppercase">
                      {studentData?.enrollmentId}
                    </p>
                    <div className="p-0.5 rounded-md text-slate-500 dark:text-blue-400">
                      <Copy className="h-3 w-3" />
                    </div>
                  </div>
                </div>

                {/* Service Details Group */}
                <div className="px-4 py-3 sm:p-4">
                  <div className="grid grid-cols-2 gap-2 sm:gap-3">
                    <div className="p-2.5 sm:p-3 rounded-xl sm:rounded-2xl bg-slate-50 dark:bg-white/[0.05] border border-slate-200/90 dark:border-white/10 shadow-xs flex flex-col items-center justify-center text-center">
                      <div className="p-1.5 rounded-lg bg-blue-500/10 mb-1">
                        <Bus className="h-4 w-4 text-blue-500" />
                      </div>
                      <p className="text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-0.5">Bus ID</p>
                      <p className="text-sm font-bold text-slate-900 dark:text-white">
                        {busData ? `Bus-${busData.busId?.replace('bus_', '') || 'X'}` : (studentData?.busId ? `Bus-${studentData.busId.replace('bus_', '')}` : 'N/A')}
                      </p>
                    </div>
                    <div className="p-2.5 sm:p-3 rounded-xl sm:rounded-2xl bg-slate-50 dark:bg-white/[0.05] border border-slate-200/90 dark:border-white/10 shadow-xs flex flex-col items-center justify-center text-center">
                      <div className="p-1.5 rounded-lg bg-purple-500/10 mb-1">
                        <TrendingUp className="h-4 w-4 text-purple-500" />
                      </div>
                      <p className="text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-0.5">Shift</p>
                      <p className="text-sm font-bold text-slate-900 dark:text-white capitalize">{studentData?.shift || 'Morning'}</p>
                    </div>
                  </div>
                </div>

                {/* Validity Information */}
                <div className="p-4 sm:p-5 space-y-3">
                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-white/[0.05] border border-slate-200/90 dark:border-white/10 shadow-xs flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className={`p-2.5 rounded-xl ${isExpired ? 'bg-red-500/10 text-red-500' : 'bg-emerald-500/10 text-emerald-500'}`}>
                        {isExpired ? <AlertTriangle className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />}
                      </div>
                      <div>
                        <p className="text-[11px] font-medium text-slate-600 dark:text-slate-400">Pass Status</p>
                        <p className="text-sm font-bold text-slate-900 dark:text-white capitalize">{isExpired ? 'Expired' : 'Active'}</p>
                      </div>
                    </div>
                  </div>

                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-white/[0.05] border border-slate-200/90 dark:border-white/10 shadow-xs flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="p-2.5 rounded-xl bg-blue-500/10 text-blue-500">
                        <Calendar className="h-4 w-4" />
                      </div>
                      <div>
                        <p className="text-[11px] font-medium text-slate-600 dark:text-slate-400">Valid Until</p>
                        <p className="text-sm font-bold text-slate-900 dark:text-white">
                          {(() => {
                            if (!validUntilDate) return 'Not Set';
                            const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
                            const day = validUntilDate.getDate();
                            const mod100 = day % 100;
                            const suffix =
                              mod100 >= 11 && mod100 <= 13
                                ? 'th'
                                : day % 10 === 1
                                ? 'st'
                                : day % 10 === 2
                                ? 'nd'
                                : day % 10 === 3
                                ? 'rd'
                                : 'th';
                            return `${day}${suffix} ${months[validUntilDate.getMonth()]} ${validUntilDate.getFullYear()}`;
                          })()}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Desktop-only Days Remaining Circular Progress Timer */}
                  {(() => {
                    const remainingDays = Math.max(0, daysUntilExpiry ?? 0);
                    const totalDays = Math.max(365, remainingDays || 365);
                    const progress = Math.max(0, Math.min(1, remainingDays / totalDays));
                    const radius = 56;
                    const circumference = 2 * Math.PI * radius;
                    const strokeDashoffset = circumference * (1 - progress);

                    return (
                      <div className="hidden lg:flex flex-col items-center justify-center rounded-2xl border border-emerald-200/70 dark:border-emerald-500/20 bg-gradient-to-br from-emerald-50/80 via-white to-teal-50/60 dark:from-emerald-950/30 dark:via-slate-900/40 dark:to-teal-950/20 px-5 pt-5 pb-4 mt-4">
                        <div className="relative flex items-center justify-center w-36 h-36">
                          <svg className="w-full h-full -rotate-90" viewBox="0 0 140 140" aria-hidden="true">
                            <defs>
                              <linearGradient id="daysRemainingGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                                <stop offset="0%" stopColor={isExpired ? '#f43f5e' : '#10b981'} />
                                <stop offset="100%" stopColor={isExpired ? '#fb7185' : '#14b8a6'} />
                              </linearGradient>
                            </defs>
                            <circle
                              cx="70"
                              cy="70"
                              r={radius}
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="10"
                              className="text-emerald-200/60 dark:text-white/10"
                            />
                            <circle
                              cx="70"
                              cy="70"
                              r={radius}
                              fill="none"
                              stroke="url(#daysRemainingGrad)"
                              strokeWidth="10"
                              strokeLinecap="round"
                              strokeDasharray={circumference}
                              strokeDashoffset={strokeDashoffset}
                              className="transition-all duration-700"
                            />
                          </svg>
                          <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                            <span className={`text-3xl font-black leading-none ${isExpired ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-300'}`}>
                              {isExpired ? 0 : remainingDays}
                            </span>
                            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mt-1">
                              {remainingDays === 1 ? 'Day Left' : 'Days Left'}
                            </span>
                          </div>
                        </div>
                        <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mt-3 text-center">
                          {isExpired
                            ? 'Your bus pass has expired'
                            : 'Remaining in your current pass'}
                        </p>
                      </div>
                    );
                  })()}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Right Column - Renewal Content */}
          <div className="w-full min-w-0 gap-6 sm:gap-8 h-full flex flex-col">
            {/* Redesigned Tab Selector - Integrated with page background */}
            <div className="flex p-1 bg-slate-200/80 dark:bg-white/5 border border-slate-200 dark:border-white/5 rounded-2xl sm:rounded-[1.5rem] shadow-inner">
              <button
                onClick={() => setActiveTab('renewal')}
                className={`flex-1 flex items-center justify-center gap-2 py-2 sm:py-4 rounded-xl sm:rounded-[1.2rem] font-bold text-xs sm:text-sm cursor-pointer transition-all duration-300 ${activeTab === 'renewal'
                  ? 'bg-white dark:bg-blue-600/20 text-blue-600 dark:text-blue-300 shadow-lg scale-100 ring-1 ring-blue-500/30'
                  : 'text-slate-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-gray-200 hover:bg-white/50 dark:hover:bg-white/10'
                  }`}
              >
                <RefreshCw className={`h-3 w-3 sm:h-4 sm:w-4`} />
                Renewal
              </button>
              <button
                onClick={() => setActiveTab('history')}
                className={`flex-1 flex items-center justify-center gap-2 py-2 sm:py-4 rounded-xl sm:rounded-[1.2rem] font-bold text-xs sm:text-sm cursor-pointer transition-all duration-300 ${activeTab === 'history'
                  ? 'bg-white dark:bg-blue-600/20 text-blue-600 dark:text-blue-300 shadow-lg scale-100 ring-1 ring-blue-500/30'
                  : 'text-slate-600 dark:text-gray-400 hover:text-slate-900 dark:hover:text-gray-200 hover:bg-white/50 dark:hover:bg-white/10'
                  }`}
              >
                <History className="h-3 w-3 sm:h-4 sm:w-4" />
                History
              </button>
            </div>

            {/* Renewal Tab Content */}
            {activeTab === 'renewal' && (
              <>
                {renewalCompleted ? (
                  <Card className="flex-1 border shadow-lg sm:shadow-xl bg-gradient-to-br from-green-50 to-emerald-50 dark:from-green-950/20 dark:to-emerald-950/20 border-emerald-200 dark:border-emerald-500/20 overflow-hidden flex flex-col items-center justify-center p-8 text-center min-h-[400px]">
                    <CardContent className="pt-6 sm:pt-8 px-4 sm:px-6 pb-6 sm:pb-8 text-center">
                      <div className="inline-flex items-center justify-center w-14 h-14 sm:w-20 sm:h-20 bg-green-500 rounded-full mb-4 sm:mb-6 shadow-xl">
                        <CheckCircle className="h-7 w-7 sm:h-10 sm:w-10 text-white" />
                      </div>
                      <h2 className="text-xl sm:text-2xl font-bold text-green-900 dark:text-green-100 mb-1 sm:mb-2 text-center">
                        Renewal payment received
                      </h2>
                      <p className="text-sm sm:text-base text-green-700 dark:text-green-300 mb-4 sm:mb-6 text-center">
                        Your dashboard shows the approval status of your bus service.
                      </p>
                      <Button
                        onClick={() => router.push('/student')}
                        className="bg-gradient-to-r from-green-600 to-emerald-600 hover:from-green-700 hover:to-emerald-700 text-white shadow-lg px-6 sm:px-8 text-sm sm:text-base h-10 sm:h-11"
                      >
                        Go to Dashboard
                      </Button>
                    </CardContent>
                  </Card>
                ) : (
                  <>
                    {!showPaymentSection ? (
                      <Card className="flex-1 p-0 py-0 gap-0 border border-slate-200/80 dark:border-white/10 shadow-xl bg-white dark:bg-gray-900 rounded-[2rem] overflow-hidden">
                        {/* Premium Header */}
                        <div className="relative px-5 py-4 sm:px-6 sm:py-5 border-b border-blue-100 dark:border-white/5 bg-gradient-to-r from-blue-50 via-sky-50/80 to-cyan-50/70 dark:from-blue-600/15 dark:via-blue-600/10 dark:to-cyan-600/15 overflow-hidden">
                          <div className="relative flex items-center gap-3 sm:gap-5">
                            <div className="p-3 sm:p-4 bg-gradient-to-br from-blue-600 to-cyan-600 rounded-xl sm:rounded-2xl shadow-xl shadow-blue-500/20">
                              <Calendar className="h-5 w-5 sm:h-7 sm:w-7 text-white" />
                            </div>
                            <div>
                              <h3 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white tracking-tight">Renewal Plan</h3>
                              <p className="text-xs sm:text-sm font-medium text-slate-600 dark:text-gray-300">Choose how long to renew your bus pass</p>
                            </div>
                          </div>
                        </div>

                        <CardContent className="p-4 sm:p-6 space-y-6 sm:space-y-8">
                          {/* Duration Selector */}
                          <div className="space-y-3 sm:space-y-4">
                            <div className="flex items-center justify-between">
                              <Label className="text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300 tracking-wide">
                                1. Select Duration
                              </Label>
                            </div>

                            <Select
                              value={selectedDuration.toString()}
                              onValueChange={(value) => {
                                setSelectedDuration(parseInt(value));
                                setShowPaymentSection(false);
                              }}
                            >
                              <SelectTrigger className="h-11 sm:h-12 border border-slate-200 dark:border-white/10 bg-white dark:bg-white/[0.04] text-sm sm:text-base font-semibold rounded-xl sm:rounded-2xl focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all px-4 sm:px-6 cursor-pointer text-slate-900 dark:text-white">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent className="bg-white dark:bg-[#12141C] border-slate-200 dark:border-white/10 shadow-2xl rounded-xl sm:rounded-2xl p-1 sm:p-2 text-slate-900 dark:text-white">
                                {[1, 2, 3, 4].map((year) => (
                                  <SelectItem
                                    key={year}
                                    value={year.toString()}
                                    className="text-xs sm:text-base font-medium py-2.5 sm:py-3 rounded-lg sm:rounded-xl cursor-pointer focus:bg-blue-50 dark:focus:bg-blue-500/10 focus:text-blue-600 dark:focus:text-blue-400 text-slate-900 dark:text-white hover:bg-slate-100 dark:hover:bg-white/10"
                                  >
                                    <div className="flex items-center gap-2 sm:gap-3">
                                      <Calendar className="h-3.5 w-3.5 sm:h-5 sm:w-5 opacity-50" />
                                      {year} {year === 1 ? 'Year' : 'Years'}
                                    </div>
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 pl-1">Select a 1 to 4-year renewal; your total updates automatically.</p>
                          </div>

                          {/* Summary Grid - Unified Cohesive Card */}
                          <div className="space-y-3 sm:space-y-4">
                            <Label className="text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300 tracking-wide">
                              2. Review Summary
                            </Label>

                            {(isRenewalDataLoading || retryingRenewalData) ? (
                              <div
                                className="space-y-3"
                                role="status"
                                aria-live="polite"
                                aria-label="Loading renewal summary"
                              >
                                <div className="rounded-2xl bg-white/90 dark:bg-white/[0.03] border border-slate-200/90 dark:border-white/10 shadow-xs overflow-hidden divide-y divide-slate-100 dark:divide-white/5">
                                  {/* Duration Row Skeleton */}
                                  <div className="flex items-center justify-between p-3.5 sm:p-4">
                                    <div className="flex items-center gap-3 w-full">
                                      <div className="p-2 sm:p-2.5 bg-blue-500/10 rounded-xl text-blue-600/40 dark:text-blue-400/40 animate-pulse">
                                        <Clock className="h-4 w-4 sm:h-5 sm:w-5" />
                                      </div>
                                      <div className="space-y-1.5 flex-1">
                                        <div className="h-2.5 w-24 rounded bg-slate-200/80 dark:bg-white/10 animate-pulse" />
                                        <div className="h-4 w-20 rounded bg-slate-200 dark:bg-white/15 animate-pulse" />
                                      </div>
                                    </div>
                                  </div>

                                  {/* Session Row Skeleton */}
                                  <div className="flex items-center justify-between p-3.5 sm:p-4">
                                    <div className="flex items-center gap-3 w-full">
                                      <div className="p-2 sm:p-2.5 bg-blue-500/10 rounded-xl text-blue-600/40 dark:text-blue-400/40 animate-pulse">
                                        <Calendar className="h-4 w-4 sm:h-5 sm:w-5" />
                                      </div>
                                      <div className="space-y-1.5 flex-1">
                                        <div className="h-2.5 w-28 rounded bg-slate-200/80 dark:bg-white/10 animate-pulse" />
                                        <div className="h-4 w-28 rounded bg-slate-200 dark:bg-white/15 animate-pulse" />
                                      </div>
                                    </div>
                                  </div>

                                  {/* Validity Row Skeleton */}
                                  <div className="flex items-center justify-between p-3.5 sm:p-4">
                                    <div className="flex items-center gap-3 w-full">
                                      <div className="p-2 sm:p-2.5 bg-blue-500/10 rounded-xl text-blue-600/40 dark:text-blue-400/40 animate-pulse">
                                        <ShieldCheck className="h-4 w-4 sm:h-5 sm:w-5" />
                                      </div>
                                      <div className="space-y-1.5 flex-1">
                                        <div className="h-2.5 w-20 rounded bg-slate-200/80 dark:bg-white/10 animate-pulse" />
                                        <div className="h-4 w-36 rounded bg-slate-200 dark:bg-white/15 animate-pulse" />
                                      </div>
                                    </div>
                                  </div>
                                </div>

                                {/* Detached Applicable Renewal Fee Card Skeleton */}
                                <div className="rounded-2xl p-4 sm:p-5 bg-emerald-500/[0.06] dark:bg-emerald-500/[0.08] border border-emerald-500/25 flex items-center justify-between gap-4">
                                  <div className="flex items-center gap-3 min-w-0 flex-1">
                                    <div className="p-2 sm:p-2.5 bg-emerald-600/60 text-white rounded-xl shadow-md shadow-emerald-500/10 shrink-0 animate-pulse">
                                      <IndianRupee className="h-4 w-4 sm:h-5 sm:w-5" />
                                    </div>
                                    <div className="space-y-1.5 min-w-0 flex-1">
                                      <div className="h-3 w-36 rounded bg-emerald-500/20 animate-pulse" />
                                      <div className="h-2.5 w-44 max-w-full rounded bg-slate-200/80 dark:bg-white/10 animate-pulse" />
                                    </div>
                                  </div>
                                  <div className="h-7 w-24 rounded-lg bg-slate-200 dark:bg-white/15 animate-pulse shrink-0" />
                                </div>
                              </div>
                            ) : isRenewalDataValid ? (
                              <div className="space-y-3 animate-in fade-in duration-300 motion-reduce:animate-none">
                                <div className="rounded-2xl bg-white/90 dark:bg-white/[0.03] border border-slate-200/90 dark:border-white/10 shadow-xs overflow-hidden divide-y divide-slate-100 dark:divide-white/5">
                                  {/* Duration Row */}
                                  <div className="flex items-center justify-between p-3.5 sm:p-4">
                                    <div className="flex items-center gap-3">
                                      <div className="p-2 sm:p-2.5 bg-blue-500/10 rounded-xl text-blue-600 dark:text-blue-400">
                                        <Clock className="h-4 w-4 sm:h-5 sm:w-5" />
                                      </div>
                                      <div>
                                        <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Renewal Duration</p>
                                        <p className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">{sessionInfo.duration} Year{sessionInfo.duration > 1 ? 's' : ''}</p>
                                      </div>
                                    </div>
                                  </div>

                                  {/* Session Row */}
                                  <div className="flex items-center justify-between p-3.5 sm:p-4">
                                    <div className="flex items-center gap-3">
                                      <div className="p-2 sm:p-2.5 bg-blue-500/10 rounded-xl text-blue-600 dark:text-blue-400">
                                        <Calendar className="h-4 w-4 sm:h-5 sm:w-5" />
                                      </div>
                                      <div>
                                        <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Academic Session</p>
                                        <p className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">{sessionInfo.sessionStartYear}–{sessionInfo.sessionEndYear}</p>
                                      </div>
                                    </div>
                                  </div>

                                  {/* Validity Row */}
                                  <div className="flex items-center justify-between p-3.5 sm:p-4">
                                    <div className="flex items-center gap-3">
                                      <div className="p-2 sm:p-2.5 bg-blue-500/10 rounded-xl text-blue-600 dark:text-blue-400">
                                        <ShieldCheck className="h-4 w-4 sm:h-5 sm:w-5" />
                                      </div>
                                      <div>
                                        <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Valid Until</p>
                                        <p className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">{formatOrdinalDate(sessionInfo.validUntil)}</p>
                                      </div>
                                    </div>
                                  </div>
                                </div>

                                {/* Detached Applicable Renewal Fee Card */}
                                <div className="rounded-2xl p-4 sm:p-5 bg-emerald-500/[0.06] dark:bg-emerald-500/[0.08] border border-emerald-500/25 flex items-center justify-between gap-4">
                                  <div className="flex items-center gap-3 min-w-0">
                                    <div className="p-2 sm:p-2.5 bg-emerald-600 text-white rounded-xl shadow-md shadow-emerald-500/20 shrink-0">
                                      <IndianRupee className="h-4 w-4 sm:h-5 sm:w-5" />
                                    </div>
                                    <div className="min-w-0">
                                      <p className="text-[11px] font-bold text-emerald-800 dark:text-emerald-400 tracking-wide">
                                        Applicable renewal fee
                                      </p>
                                      <p className="text-xs text-slate-500 dark:text-slate-400">
                                        Includes your campus bus pass
                                      </p>
                                    </div>
                                  </div>
                                  <span className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white shrink-0">
                                    ₹{sessionInfo.fee.toLocaleString()}
                                  </span>
                                </div>
                              </div>
                            ) : isRenewalDataError ? (
                              <div className="p-6 sm:p-8 rounded-xl sm:rounded-2xl border border-blue-200/80 dark:border-blue-500/20 bg-blue-50/60 dark:bg-blue-500/5 flex flex-col items-center justify-center text-center space-y-3 animate-in fade-in duration-300 motion-reduce:animate-none">
                                <div className="p-2.5 bg-blue-500/10 text-blue-600 dark:text-blue-400 rounded-full">
                                  <Clock className="h-5 w-5 sm:h-6 sm:w-6" />
                                </div>
                                <div className="space-y-1">
                                  <h4 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                                    Renewal Service Under Maintenance
                                  </h4>
                                  <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 max-w-sm">
                                    These services are currently under maintenance. Please visit again shortly, or contact the ADTU administrative office if you need urgent assistance.
                                  </p>
                                </div>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    void handleRetryRenewalData();
                                  }}
                                  disabled={retryingRenewalData}
                                  className="h-9 px-4 text-xs font-bold rounded-xl bg-white dark:bg-slate-800 border-blue-200 dark:border-blue-500/30 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-slate-700 cursor-pointer shadow-xs"
                                >
                                  <RefreshCw className={`h-3.5 w-3.5 mr-2 ${retryingRenewalData ? 'animate-spin' : ''}`} />
                                  {retryingRenewalData ? 'Refreshing...' : 'Refresh'}
                                </Button>
                              </div>
                            ) : null}
                          </div>

                          {/* Proceed Button */}
                          <Button
                            onClick={() => {
                              if (!isRenewalDataValid) return;
                              setIsProceedingToPayment(true);
                              setTimeout(() => {
                                setShowPaymentSection(true);
                                setIsProceedingToPayment(false);
                              }, 300);
                            }}
                            disabled={isProceedingToPayment || !isRenewalDataValid}
                            className="w-full h-11 sm:h-13 bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm shadow-lg shadow-blue-600/30 transition-all group rounded-xl sm:rounded-2xl border-0 cursor-pointer active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed disabled:pointer-events-none"
                          >
                            {isProceedingToPayment ? (
                              <div className="flex items-center gap-2">
                                <Loader2 className="h-4 w-4 animate-spin" />
                                <span>Verifying...</span>
                              </div>
                            ) : isRenewalDataLoading ? (
                              <div className="flex items-center gap-2">
                                <Loader2 className="h-4 w-4 animate-spin opacity-50" />
                                <span>Synchronizing...</span>
                              </div>
                            ) : !isRenewalDataValid ? (
                              <div className="flex items-center gap-2">
                                <AlertTriangle className="h-4 w-4 text-amber-300" />
                                <span>Renewal Details Unavailable</span>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2">
                                <span>Proceed to Payment</span>
                                <Zap className="h-4 w-4 fill-white" />
                              </div>
                            )}
                          </Button>
                        </CardContent>
                      </Card>
                    ) : (
                      <div className="flex-1 flex flex-col">
                        <div className="h-full">


                          <PaymentModeSelector
                            amount={sessionInfo.fee}
                            duration={sessionInfo.duration}
                            sessionStartYear={sessionInfo.sessionStartYear}
                            sessionEndYear={sessionInfo.sessionEndYear}
                            validUntil={sessionInfo.validUntil}
                            userId={currentUser!.uid}
                            userName={studentData?.fullName || userData?.name || ''}
                            userEmail={currentUser?.email || ''}
                            userPhone={studentData?.phoneNumber || ''}
                            enrollmentId={studentData?.enrollmentId}
                            purpose="renewal"
                            onPaymentComplete={handlePaymentComplete}
                            onOfflineSelected={handleOfflinePayment}
                            onBack={() => setShowPaymentSection(false)}
                          />
                        </div>
                      </div>
                    )}
                  </>
                )}
              </>
            )}

            {/* Transaction History Tab Content */}
            {activeTab === 'history' && (
              <div className="flex-1 space-y-4 sm:space-y-6 flex flex-col min-h-0 lg:min-h-[540px]">
                {loadingTransactions ? (
                  <Card className="flex-1 border shadow-xl bg-white dark:bg-gray-900 border-slate-200/80 dark:border-white/10 rounded-2xl sm:rounded-[2rem] p-8 sm:p-12 flex flex-col items-center justify-center">
                    <Loader2 className="h-8 w-8 animate-spin text-blue-500 mb-4" />
                    <p className="text-slate-500 dark:text-gray-400 font-bold uppercase tracking-widest text-[10px] sm:text-xs">Fetching records...</p>
                  </Card>
                ) : transactions.length === 0 ? (
                  <Card className="flex-1 border shadow-xl bg-white dark:bg-gray-900 border-slate-200/80 dark:border-white/10 rounded-2xl sm:rounded-[2rem] p-8 sm:p-12 flex flex-col items-center justify-center">
                    <Receipt className="h-12 w-12 sm:h-16 sm:w-16 text-slate-300 dark:text-gray-800 mx-auto mb-4 sm:mb-6 opacity-40 dark:opacity-20" />
                    <h3 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white mb-1.5 sm:mb-2 uppercase tracking-tight">No records found</h3>
                    <p className="text-slate-500 dark:text-gray-500 text-xs sm:text-sm font-medium">Your renewal history will appear here once you make a payment.</p>
                  </Card>
                ) : (
                  <Card className="flex-1 border shadow-xl bg-white dark:bg-gray-900 border-slate-200/80 dark:border-white/10 rounded-2xl sm:rounded-[2rem] p-2 sm:p-6 overflow-hidden flex flex-col">
                    <div className="flex-1 overflow-y-auto divide-y divide-rose-100/70 dark:divide-white/10 sm:divide-y-0 sm:space-y-4 pr-0 sm:pr-2 scrollbar-thin scrollbar-track-slate-100 dark:scrollbar-track-white/5 scrollbar-thumb-slate-300 dark:scrollbar-thumb-white/20 px-1 sm:px-2 pb-2 sm:pb-4">
                      {transactions.map((transaction: any) => {
                        const statusLower = String(transaction.status || '').toLowerCase();
                        const paidDateRaw = transaction.paidAt || transaction.timestamp;
                        const paidDateFormatted = (() => {
                          try {
                            const d = new Date(paidDateRaw);
                            if (isNaN(d.getTime())) return 'N/A';
                            return d.toLocaleString('en-IN', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            });
                          } catch {
                            return 'N/A';
                          }
                        })();
                        const vDate = parseFirestoreDate(transaction.validUntil);
                        const validUntilFormatted = vDate
                          ? vDate.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
                          : null;

                        const statusBadge = (() => {
                          if (statusLower === 'pending') {
                            return (
                              <Badge className="w-fit bg-yellow-500/15 text-yellow-600 dark:text-yellow-400 border border-yellow-500/30 px-2.5 py-0.5 text-[10px] font-semibold">
                                Pending
                              </Badge>
                            );
                          }
                          if (statusLower === 'rejected') {
                            return (
                              <Badge className="w-fit bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/30 px-2.5 py-0.5 text-[10px] font-semibold">
                                Rejected
                              </Badge>
                            );
                          }
                          if (statusLower === 'failed') {
                            return (
                              <Badge className="w-fit bg-red-500/15 text-red-600 dark:text-red-400 border border-red-500/30 px-2.5 py-0.5 text-[10px] font-semibold">
                                Failed
                              </Badge>
                            );
                          }
                          if (statusLower === 'refunded') {
                            return (
                              <Badge className="w-fit bg-slate-500/15 text-slate-600 dark:text-slate-400 border border-slate-500/30 px-2.5 py-0.5 text-[10px] font-semibold">
                                Refunded
                              </Badge>
                            );
                          }
                          return (
                            <Badge className="w-fit bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 px-2.5 py-0.5 text-[10px] font-semibold">
                              Completed
                            </Badge>
                          );
                        })();
                        const paymentModeLabel =
                          String(transaction.paymentMethod || '').toLowerCase() === 'online'
                            ? 'Online'
                            : 'Offline';

                        return (
                          <div key={transaction.paymentId} className="bg-transparent sm:bg-slate-50/70 dark:sm:bg-white/[0.03] sm:border sm:border-slate-200/80 dark:sm:border-white/10 sm:rounded-2xl sm:hover:bg-white dark:sm:hover:bg-white/[0.06] sm:hover:border-blue-200/80 dark:sm:hover:border-blue-500/30 sm:shadow-sm sm:hover:shadow-md transition-all py-4 px-2 sm:p-5 w-full min-w-0">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3.5">
                              <div className="flex items-start gap-3 min-w-0">
                                <div className="p-2.5 rounded-xl shrink-0 bg-emerald-500/10 text-emerald-500 border border-emerald-500/20">
                                  <IndianRupee className="h-4 w-4" />
                                </div>
                                <div className="min-w-0 space-y-1.5 flex-1">
                                  <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-start">
                                    <h4 className="font-bold text-lg sm:text-xl text-slate-900 dark:text-white tracking-tight">
                                      ₹{transaction.amount?.toLocaleString()}
                                    </h4>
                                    <div className="sm:hidden">{statusBadge}</div>
                                  </div>

                                  <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-1.5 sm:gap-x-4 text-xs text-slate-500 dark:text-slate-400">
                                    <span className="inline-flex items-center gap-1.5">
                                      <Calendar className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                                      <span>{paidDateFormatted}</span>
                                    </span>
                                    {validUntilFormatted && (
                                      <span className="inline-flex items-center gap-1.5">
                                        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-purple-500 dark:text-purple-400" />
                                        <span>Valid until {validUntilFormatted}</span>
                                      </span>
                                    )}
                                    <span className="inline-flex items-center gap-1.5">
                                      <Receipt className="h-3.5 w-3.5 shrink-0 text-blue-500 dark:text-blue-400" />
                                      <span>Payment Mode: {paymentModeLabel}</span>
                                    </span>
                                  </div>
                                </div>
                              </div>

                              <div className="flex flex-col sm:items-end gap-2 shrink-0">
                                <div className="hidden sm:block">{statusBadge}</div>
                                {statusLower === 'completed' && transaction.paymentId && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => handleDownloadReceipt(transaction.paymentId)}
                                  disabled={downloadingReceiptId === transaction.paymentId}
                                  className="w-full sm:w-auto justify-center h-9 px-3.5 gap-1.5 text-xs font-semibold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/10 hover:bg-blue-100 dark:hover:bg-blue-500/20 border border-blue-200 dark:border-blue-500/20 rounded-xl shrink-0 cursor-pointer"
                                >
                                  {downloadingReceiptId === transaction.paymentId ? (
                                    <>
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      <span>Loading</span>
                                    </>
                                  ) : (
                                    <>
                                      <Download className="h-3.5 w-3.5" />
                                      <span>Download Receipt</span>
                                    </>
                                  )}
                                </Button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </Card>
                )}
              </div>
            )}
          </div>
        </div>
        )}
      </div>
    </div>
    </ErrorBoundary>
  );
}
