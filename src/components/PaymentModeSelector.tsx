"use client";

import { useRouter } from 'next/navigation';
import { OptimizedInput } from '@/components/forms';
import { PaymentStatusPanel } from '@/components/PaymentStatusPanel';
import { Alert,AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card,CardContent,CardDescription,CardHeader,CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/auth-context';
import { usePaymentRecovery } from '@/hooks/usePaymentRecovery';
import { useRazorpay } from '@/hooks/useRazorpay';
import { isMobileDevice } from '@/lib/mobile-utils';
import {
	getPaymentSession,
	PaymentSession,
	savePaymentSession,
	storePaymentReceipt,
	updatePaymentSessionStatus
} from '@/lib/payment/application-payment.service';
import type { PaymentFrontendStatus } from '@/lib/payment/payment-state';
import { uploadImage } from '@/lib/upload';
import { AnimatePresence,motion } from "motion/react";
import {
	AlertCircle,
	ArrowLeft,
	Building2,
	Calendar,
	CheckCircle,
	Clock,
	CreditCard,
	FileText,
	IndianRupee,
	Info,
	Loader2,
	Lock,
	Receipt,
	ShieldCheck,
	Upload,
	Wallet,
	X,
	Zap
} from 'lucide-react';
import React,{ useEffect,useRef,useState } from 'react';
import { toast } from 'sonner';

interface PaymentModeSelectorProps {
  amount: number;
  duration: number;
  sessionStartYear: number;
  sessionEndYear: number;
  validUntil: string;
  userId: string;
  userName: string;
  userEmail: string;
  userPhone: string;
  enrollmentId?: string;
  purpose: 'new_registration' | 'renewal';
  showHeader?: boolean;
  initialPaymentId?: string;
  initialReceiptPreview?: string;
  initialPaidAt?: string;
  onPaymentComplete?: (paymentDetails: any) => void;
  onOfflineSelected?: (data: { paymentId?: string; receiptUrl?: string; paidAt?: string }) => void;
  onReceiptFileSelect?: (file: File) => void;
  onReceiptRemove?: () => void;
  onBack?: () => void;
  isFormComplete?: boolean;
  isReadOnly?: boolean;
  isVerified?: boolean;
}

export default function PaymentModeSelector({
  amount,
  duration,
  sessionStartYear,
  sessionEndYear,
  validUntil,
  userId,
  userName,
  userEmail,
  userPhone,
  enrollmentId,
  purpose,
  showHeader = true,
  initialPaymentId = '',
  initialReceiptPreview = '',
  initialPaidAt = '',
  onPaymentComplete,
  onOfflineSelected,
  onReceiptFileSelect,
  onReceiptRemove,
  onBack,
  isFormComplete = true,
  isReadOnly = false,
  isVerified = false
}: PaymentModeSelectorProps) {
  const router = useRouter();
  const { currentUser } = useAuth();
  const [paymentMode, setPaymentMode] = useState<'online' | 'offline'>('online');
  const [isProcessingPayment, _setIsProcessingPayment] = useState(false);
  const setIsProcessingPayment = (val: boolean | ((prev: boolean) => boolean)) => {
    const stack = new Error().stack;
    const stackLine = stack ? stack.split('\n')[2] : 'unknown';
    _setIsProcessingPayment((prev) => {
      const nextVal = typeof val === 'function' ? val(prev) : val;
      console.log(`[PAYMENT_TRACE] [${new Date().toISOString()}] setIsProcessingPayment changed: old=${prev} new=${nextVal} | source=${stackLine}`);
      return nextVal;
    });
  };

  const [isProcessingOffline, setIsProcessingOffline] = useState(false);
  
  const [paymentCompleted, _setPaymentCompleted] = useState(false);
  const setPaymentCompleted = (val: boolean | ((prev: boolean) => boolean)) => {
    const stack = new Error().stack;
    const stackLine = stack ? stack.split('\n')[2] : 'unknown';
    _setPaymentCompleted((prev) => {
      const nextVal = typeof val === 'function' ? val(prev) : val;
      console.log(`[PAYMENT_TRACE] [${new Date().toISOString()}] setPaymentCompleted changed: old=${prev} new=${nextVal} | source=${stackLine}`);
      return nextVal;
    });
  };

  const [paymentDetails, setPaymentDetails] = useState<any>(null);

  // Canonical payment status for the online-payment UI panel
  const [onlinePaymentStatus, _setOnlinePaymentStatus] = useState<PaymentFrontendStatus | null>(null);
  const setOnlinePaymentStatus = (val: PaymentFrontendStatus | null | ((prev: PaymentFrontendStatus | null) => PaymentFrontendStatus | null)) => {
    const stack = new Error().stack;
    const stackLine = stack ? stack.split('\n')[2] : 'unknown';
    _setOnlinePaymentStatus((prev) => {
      const nextVal = typeof val === 'function' ? val(prev) : val;
      console.log(`[PAYMENT_TRACE] [${new Date().toISOString()}] setOnlinePaymentStatus changed: old=${prev} new=${nextVal} | source=${stackLine}`);
      return nextVal;
    });
  };
  const [paymentErrorCode, setPaymentErrorCode] = useState<string | undefined>();
  const [paymentErrorReason, setPaymentErrorReason] = useState<string | undefined>();
  // Store IDs from in-progress session so recovery hook can query them
  const [sessionOrderId, setSessionOrderId] = useState<string | undefined>();
  const [sessionPaymentId, setSessionPaymentId] = useState<string | undefined>();

  const dateInputRef = useRef<HTMLInputElement>(null);
  const timeInputRef = useRef<HTMLInputElement>(null);

  // Get max date for input (today in local time)
  const maxDate = new Date(Date.now() - (new Date()).getTimezoneOffset() * 60000).toISOString().slice(0, 10);

  useEffect(() => {
    // Only attach programmatic click/focus showPicker on desktop to prevent mobile picker conflicts
    if (isMobileDevice()) return;
    if (paymentMode !== 'offline') return;

    const dateEl = dateInputRef.current;
    const timeEl = timeInputRef.current;

    const triggerDatePicker = () => {
      if (!dateEl || dateEl.disabled || dateEl.readOnly) return;
      try {
        if (typeof dateEl.showPicker === 'function') dateEl.showPicker();
      } catch (err) {}
    };

    const triggerTimePicker = () => {
      if (!timeEl || timeEl.disabled || timeEl.readOnly) return;
      try {
        if (typeof timeEl.showPicker === 'function') timeEl.showPicker();
      } catch (err) {}
    };

    if (dateEl) {
      dateEl.addEventListener('click', triggerDatePicker);
      dateEl.addEventListener('focus', triggerDatePicker);
    }
    if (timeEl) {
      timeEl.addEventListener('click', triggerTimePicker);
      timeEl.addEventListener('focus', triggerTimePicker);
    }

    return () => {
      if (dateEl) {
        dateEl.removeEventListener('click', triggerDatePicker);
        dateEl.removeEventListener('focus', triggerDatePicker);
      }
      if (timeEl) {
        timeEl.removeEventListener('click', triggerTimePicker);
        timeEl.removeEventListener('focus', triggerTimePicker);
      }
    };
  }, [paymentMode]);

  // Offline payment states
  const [offlinePaymentId, setOfflinePaymentId] = useState(initialPaymentId);
  const [offlinePaidDate, setOfflinePaidDate] = useState('');
  const [offlinePaidTime, setOfflinePaidTime] = useState('');
  const [offlinePaidAt, setOfflinePaidAt] = useState('');
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptPreview, setReceiptPreview] = useState<string>(initialReceiptPreview);
  const [showOfflineSuccess, setShowOfflineSuccess] = useState(false);

  const { processPayment, isProcessing } = useRazorpay();

  // Helper to format ISO to date (YYYY-MM-DD)
  const formatISOToDate = (isoString: string) => {
    if (!isoString) return '';
    try {
      const date = new Date(isoString);
      if (isNaN(date.getTime())) return '';
      const tzoffset = date.getTimezoneOffset() * 60000;
      return new Date(date.getTime() - tzoffset).toISOString().slice(0, 10);
    } catch (e) {
      return '';
    }
  };

  // Helper to format ISO to time (HH:MM)
  const formatISOToTime = (isoString: string) => {
    if (!isoString) return '';
    try {
      const date = new Date(isoString);
      if (isNaN(date.getTime())) return '';
      const tzoffset = date.getTimezoneOffset() * 60000;
      return new Date(date.getTime() - tzoffset).toISOString().slice(11, 16);
    } catch (e) {
      return '';
    }
  };

  // Update local state when initial props change (for draft loading)
  useEffect(() => {
    if (initialPaymentId) {
      setOfflinePaymentId(initialPaymentId);
      // If we have data, switch to offline mode automatically
      setPaymentMode('offline');
    }
  }, [initialPaymentId]);

  useEffect(() => {
    if (initialPaidAt) {
      setOfflinePaidDate(formatISOToDate(initialPaidAt));
      setOfflinePaidTime(formatISOToTime(initialPaidAt));
    } else {
      // Default to current date & time formatted
      const tzoffset = (new Date()).getTimezoneOffset() * 60000;
      const currentLocal = new Date(Date.now() - tzoffset).toISOString();
      setOfflinePaidDate(currentLocal.slice(0, 10));
      setOfflinePaidTime(currentLocal.slice(11, 16));
    }
  }, [initialPaidAt]);

  // Sync date/time to offlinePaidAt state
  useEffect(() => {
    if (offlinePaidDate && offlinePaidTime) {
      setOfflinePaidAt(`${offlinePaidDate}T${offlinePaidTime}`);
    } else {
      setOfflinePaidAt('');
    }
  }, [offlinePaidDate, offlinePaidTime]);

  useEffect(() => {
    if (initialReceiptPreview) {
      setReceiptPreview(initialReceiptPreview);
      if (initialReceiptPreview && !paymentCompleted) {
        setPaymentMode('offline');
      }
    } else {
      setReceiptPreview('');
    }
  }, [initialReceiptPreview, paymentCompleted]);

  // ── Recovery hook (drives automatic polling & manual check) ──────────────
  const getToken = async (): Promise<string | null> => {
    try {
      return (await currentUser?.getIdToken()) ?? null;
    } catch {
      return null;
    }
  };

  const handleRecoverySuccess = (payment: { paymentId: string; orderId?: string }) => {
    const session = getPaymentSession(userId, purpose);
    if (!session || session.status !== 'processing' ||
        (session.razorpayOrderId && session.razorpayOrderId !== payment.orderId)) return;
    const verifiedDetails = {
      paymentId: payment.paymentId,
      orderId: payment.orderId,
      razorpayPaymentId: payment.paymentId,
      razorpayOrderId: payment.orderId,
      amount: session?.amount || amount,
      paymentStatus: 'success',
      paymentMethod: 'online',
      paymentTime: new Date().toISOString(),
    };
    updatePaymentSessionStatus(userId, purpose, 'completed', {
      razorpayOrderId: payment.orderId, razorpayPaymentId: payment.paymentId,
    });
    setPaymentCompleted(true);
    setPaymentDetails(verifiedDetails);
    setOnlinePaymentStatus('success');
    if (onPaymentComplete) onPaymentComplete(verifiedDetails);
  };

  // Determine whether there is an unfinished online session that warrants polling
  const [hasOnlineSession, setHasOnlineSession] = useState(false);

  // ── Check for existing payment session on mount ───────────────────────────
  useEffect(() => {
    const session = getPaymentSession(userId, purpose);
    const completed = session?.status === 'completed';
    const recovering = session?.paymentMode === 'online' && session.status === 'processing';
    setPaymentCompleted(completed);
    setHasOnlineSession(recovering);
    setSessionOrderId(session?.razorpayOrderId);
    setSessionPaymentId(session?.razorpayPaymentId);
    setPaymentDetails(completed && session ? {
      paymentId: session.razorpayPaymentId, orderId: session.razorpayOrderId, amount: session.amount,
    } : null);
    setOnlinePaymentStatus(recovering ? 'processing' : null);
    if (recovering) setPaymentMode('online');
  }, [userId, purpose]); // run once on mount

  // ── Recovery hook — auto-polls when session is unfinished ─────────────────
  const { state: recoveryState, triggerManualCheck } = usePaymentRecovery({
    getToken,
    onSuccess: handleRecoverySuccess,
    autoStart: hasOnlineSession && !isProcessingPayment && !paymentCompleted,
    sessionKey: JSON.stringify([userId, purpose]),
    orderId: sessionOrderId,
    paymentId: sessionPaymentId,
  });

  // Sync recoveryState.status → onlinePaymentStatus when it changes.
  // GUARD: never overwrite the status while a live checkout is in progress —
  // the recovery hook may fire during that window (e.g. on a previous session)
  // and must not clobber the active checkout's 'processing' state.
  useEffect(() => {
    if (recoveryState.status && hasOnlineSession && !paymentCompleted && !isProcessingPayment) {
      setOnlinePaymentStatus(recoveryState.status);
    }
  }, [recoveryState.status, hasOnlineSession, paymentCompleted, isProcessingPayment]);

  const awaitingResolution = onlinePaymentStatus === 'verification_pending' ||
    onlinePaymentStatus === 'processing' || onlinePaymentStatus === 'duplicate_pending_refund' ||
    onlinePaymentStatus === 'captured_pending_review' || onlinePaymentStatus === 'refund_denied';
  const isAmountValid = Number.isFinite(amount) && amount > 0;

  const handleOnlinePayment = async () => {
    if (isProcessingPayment || awaitingResolution || isReadOnly) return;
    if (!isAmountValid) {
      toast.error('Unable to process payment right now. Please try again later.');
      return;
    }
    if (paymentCompleted) {
      toast.warning('Payment already completed');
      return;
    }

    setIsProcessingPayment(true);
    // Show processing state while modal is open (resilient to browser close)
    setOnlinePaymentStatus('processing');

    try {
      const session: PaymentSession = {
        userId,
        userName,
        userEmail,
        userPhone,
        enrollmentId,
        amount,
        purpose,
        duration,
        sessionStartYear,
        sessionEndYear,
        validUntil,
        paymentMode: 'online',
        status: 'processing',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      savePaymentSession(session);
      setHasOnlineSession(false);
      setSessionOrderId(undefined);
      setSessionPaymentId(undefined);

      const result = await processPayment({
        onOrderCreated: (orderId) => {
          updatePaymentSessionStatus(userId, purpose, 'processing', { razorpayOrderId: orderId });
          setSessionOrderId(orderId);
        },
        amount,
        userId,
        userName,
        userEmail,
        userPhone,
        enrollmentId,
        durationYears: duration,
        purpose,
        notes: {
          enrollmentId: enrollmentId || 'N/A',
          sessionStartYear: String(sessionStartYear),
          sessionEndYear: String(sessionEndYear),
          duration: String(duration),
          durationYears: String(duration),
          purpose,
          type: purpose
        }
      });

      if (result.success) {
        updatePaymentSessionStatus(userId, purpose, 'completed', {
          razorpayOrderId: result.orderId,
          razorpayPaymentId: result.paymentId,
          paymentReceipt: result.signature
        });
        storePaymentReceipt(userId, purpose, {
          orderId: result.orderId!,
          paymentId: result.paymentId!,
          signature: result.signature!,
          amount,
          timestamp: new Date().toISOString()
        });
        setPaymentCompleted(true);
        setOnlinePaymentStatus('success');
        setPaymentDetails({
          paymentId: result.paymentId,
          orderId: result.orderId,
          amount,
          status: 'success',
          method: result.details?.method || 'card',
          time: new Date().toISOString()
        });
        if (onPaymentComplete) {
          onPaymentComplete({
            razorpayPaymentId: result.paymentId,
            razorpayOrderId: result.orderId,
            amount,
            paymentStatus: 'success',
            paymentMethod: result.details?.method || 'card',
            paymentTime: new Date().toISOString(),
            sessionInfo: { sessionStartYear, sessionEndYear, duration, validUntil }
          });
        }
      } else {
        // Checkout closed without success — the Promise resolved via ondismiss
        // with either the buffered pendingFailure or USER_CANCELLED.
        // Only finalize if we haven't already completed (race-safety).
        if (!paymentCompleted) {
          const mapped = result.frontendStatus || 'failed';
          setOnlinePaymentStatus(mapped);
          setPaymentErrorCode(result.errorCode);
          setPaymentErrorReason(result.errorReason);
          if (mapped === 'failed') {
            updatePaymentSessionStatus(userId, purpose, 'failed');
          } else {
            updatePaymentSessionStatus(userId, purpose, 'processing', {
              razorpayOrderId: result.orderId,
              razorpayPaymentId: result.paymentId,
            });
            setSessionPaymentId(result.paymentId);
            setHasOnlineSession(mapped === 'verification_pending' || mapped === 'processing' || mapped === 'banking_issue');
          }
          if (process.env.NODE_ENV === 'development') {
            console.info(
              `[PaymentModeSelector] payment outcome: status=${mapped}, ` +
              `code=${result.errorCode || ''}, reason=${result.errorReason || ''}`
            );
          }
        }
      }
    } catch (error: any) {
      console.error('[PaymentModeSelector] unexpected error:', error);
      setOnlinePaymentStatus('verification_pending');
      setHasOnlineSession(true);
    } finally {
      setIsProcessingPayment(false);
    }
  };

  const handleReceiptUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Validate file type
    const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
    if (!allowedTypes.includes(file.type)) {
      toast.error('Only PNG, JPG, JPEG, and WebP files are allowed');
      e.target.value = '';
      return;
    }

    console.log('📁 Receipt file selected:', {
      name: file.name,
      size: (file.size / 1024 / 1024).toFixed(2) + ' MB',
      type: file.type
    });

    try {
      // Compress if file size > 1MB (mobile or desktop) to optimize and prevent connection resets
      let processedFile = file;
      if (file.size > 1 * 1024 * 1024) {
        console.log('Optimizing receipt image...');
        toast.info('Optimizing image for upload...', { duration: 2000 });

        // Import mobile utils dynamically to avoid SSR issues
        const { compressImageForMobile } = await import('@/lib/mobile-utils');
        processedFile = await compressImageForMobile(file, 2);
        console.log(`Receipt compressed: ${(file.size / 1024 / 1024).toFixed(2)}MB → ${(processedFile.size / 1024 / 1024).toFixed(2)}MB`);
      }

      // Validate file size on final processed image
      const maxSize = 5 * 1024 * 1024;
      if (processedFile.size > maxSize) {
        toast.error('File size must be less than 5MB');
        e.target.value = '';
        return;
      }

      // Clean up previous object URL if it exists
      if (receiptPreview && receiptPreview.startsWith('blob:')) {
        URL.revokeObjectURL(receiptPreview);
      }

      // Create local preview URL
      const previewUrl = URL.createObjectURL(processedFile);

      setReceiptFile(processedFile);
      setReceiptPreview(previewUrl);

      if (onReceiptFileSelect) {
        onReceiptFileSelect(processedFile);
      }

      if (purpose === 'new_registration') {
        toast.success('✅ Receipt attached to application');
        if (offlinePaymentId && onOfflineSelected) {
          onOfflineSelected({ 
            paymentId: offlinePaymentId,
            receiptUrl: previewUrl,
            paidAt: offlinePaidAt ? new Date(offlinePaidAt).toISOString() : new Date().toISOString()
          });
        }
      } else {
        toast.success('✅ Receipt ready! Click "Complete Offline Payment" below to submit.');
      }
    } catch (error) {
      console.error('Error processing receipt:', error);
      toast.error('Error processing image. Please try again.');
    } finally {
      // Always clear value so that user can select same file again if they remove and re-choose
      e.target.value = '';
    }
  };

  const handleOfflinePayment = async () => {
    if (isProcessingPayment || awaitingResolution || isReadOnly) return;
    if (!isAmountValid) {
      toast.error('Unable to process payment right now. Please try again later.');
      return;
    }
    if (paymentCompleted) {
      toast.warning('Payment already completed');
      return;
    }

    if (!offlinePaymentId.trim()) {
      toast.error('Please enter UPI Transaction ID');
      return;
    }

    if (!offlinePaidDate || !offlinePaidTime) {
      toast.error('Please select both the payment date and time');
      return;
    }

    // Validate that the payment date is not in the future
    const selectedDate = new Date(`${offlinePaidDate}T${offlinePaidTime}`);
    const now = new Date();
    if (selectedDate > now) {
      toast.error('Payment date and time cannot be in the future');
      return;
    }

    if (!receiptFile) {
      toast.error('Please upload payment receipt');
      return;
    }

    setIsProcessingOffline(true);

    try {
      console.log('📤 [Offline] Uploading receipt via mobile-optimized utility...');

      // Mobile optimization: Show progress for large files
      if (receiptFile.size > 2 * 1024 * 1024) {
        toast.info('Large file detected. Upload may take longer on mobile devices.');
      }

      // Use the mobile-optimized uploadImage utility
      const cloudinaryReceiptUrl = await uploadImage(receiptFile, 'receipts');

      if (!cloudinaryReceiptUrl) {
        throw new Error('Failed to upload receipt image. Please check your network or try a smaller file.');
      }

      console.log('✅ [Offline] Receipt uploaded successfully:', cloudinaryReceiptUrl);

      // Create offline payment session
      const session: PaymentSession = {
        userId,
        userName,
        userEmail,
        userPhone,
        enrollmentId,
        amount,
        purpose,
        duration,
        sessionStartYear,
        sessionEndYear,
        validUntil,
        paymentMode: 'offline',
        status: 'pending',
        offlinePaymentId,
        paidAt: offlinePaidAt ? new Date(offlinePaidAt).toISOString() : new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      savePaymentSession(session);

      // Store the Cloudinary URL for the callback
      setReceiptPreview(cloudinaryReceiptUrl);

      // AUTOMATIC SUBMISSION: Ensure parent receives data immediately to create the doc
      if (onOfflineSelected) {
        const result = await onOfflineSelected({
          paymentId: offlinePaymentId,
          receiptUrl: cloudinaryReceiptUrl,
          paidAt: offlinePaidAt ? new Date(offlinePaidAt).toISOString() : new Date().toISOString()
        });
        if ((result as unknown) === false) {
          return;
        }
      }

      // Show the premium success card
      setShowOfflineSuccess(true);

      toast.success('Offline payment request submitted successfully!');
    } catch (error: any) {
      console.error('Offline payment error:', error);
      let errorMessage = 'Failed to submit offline payment request';

      // Enhanced mobile-specific error handling
      if (error instanceof TypeError && error.message.includes('fetch')) {
        errorMessage = 'Network error during upload. Please check your internet connection and try again.';
      } else if (error.message?.includes('timeout')) {
        errorMessage = 'Upload timed out. Please try with a smaller image or better network connection.';
      } else if (error.message?.includes('File size too large')) {
        errorMessage = 'File size too large. Please compress the image or choose a smaller file.';
      } else if (error.message) {
        errorMessage = error.message;
      }

      toast.error(errorMessage);
    } finally {
      setIsProcessingOffline(false);
    }
  };

  const Wrapper: any = showHeader ? Card : 'div';
  const Inner: any = showHeader ? CardContent : 'div';

  return (
    <Wrapper className={showHeader
      ? "w-full border border-slate-200 dark:border-slate-800 shadow-sm bg-white dark:bg-[#0c0e1a] overflow-hidden flex flex-col h-full"
      : "w-full flex flex-col"
    }>
      {showHeader && (
        <CardHeader className="relative py-3.5 sm:py-4 px-4 sm:px-6 bg-blue-50/70 dark:bg-slate-900/40 border-b border-slate-200 dark:border-slate-800">
          <div className="relative">
            <div className="flex items-center justify-between gap-2 sm:gap-3">
              <div className="flex items-center gap-2 sm:gap-3">
                <div className="p-2 sm:p-2.5 rounded-xl bg-blue-600 shadow-sm">
                  <Wallet className="h-4 w-4 sm:h-6 sm:w-6 text-white" />
                </div>
                <div className="min-w-0">
                  <CardTitle className="text-slate-900 dark:text-white font-bold text-sm sm:text-2xl truncate">
                    Payment Information
                  </CardTitle>
                  <CardDescription className="text-[10px] sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                    Complete your transaction securely
                  </CardDescription>
                </div>
              </div>

              {onBack && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onBack}
                  className="h-8 sm:h-10 px-2 sm:px-4 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 rounded-xl transition-colors flex-shrink-0"
                >
                  <ArrowLeft className="h-3 w-3 sm:h-4 sm:w-4 mr-1 sm:mr-2" />
                  <span className="text-[10px] sm:text-xs font-bold uppercase tracking-wider hidden sm:inline">Change Duration</span>
                  <span className="text-[10px] sm:text-xs font-bold uppercase tracking-wider sm:hidden">Change</span>
                </Button>
              )}
            </div>
          </div>
        </CardHeader>
      )}

      <Inner className={showHeader ? "space-y-4 sm:space-y-5 p-4 sm:p-5" : "space-y-5"}>
        {/* Payment Summary - Flat inside Service & Payment container */}
        <div className={showHeader ? "space-y-3" : "space-y-3 pt-4 border-t border-slate-200 dark:border-slate-800"}>
          {/* Header */}
          <div className="flex items-center gap-2">
            <div className="p-1.5 bg-sky-50 dark:bg-teal-500/10 border border-slate-200 dark:border-slate-800 rounded-lg">
              <Receipt className="h-3.5 w-3.5 text-sky-600 dark:text-teal-400" />
            </div>
            <h3 className="font-bold text-xs sm:text-sm text-slate-900 dark:text-white">Payment Summary</h3>
          </div>

          {/* Summary Grid */}
          <div className="grid grid-cols-3 gap-2">
            <div className="p-2 sm:p-2.5 bg-sky-50/50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded-lg">
              <div className="flex items-center gap-1 mb-0.5">
                <Clock className="h-3 w-3 text-sky-600 dark:text-teal-400" />
                <span className="text-[8px] sm:text-[10px] text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wider">Duration</span>
              </div>
              <p className="font-bold text-[10px] sm:text-xs text-slate-900 dark:text-white uppercase">{duration} Year{duration > 1 ? 's' : ''}</p>
            </div>

            <div className="p-2 sm:p-2.5 bg-sky-50/50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded-lg">
              <div className="flex items-center gap-1 mb-0.5">
                <Calendar className="h-3 w-3 text-sky-600 dark:text-teal-400" />
                <span className="text-[8px] sm:text-[10px] text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wider">Session</span>
              </div>
              <p className="font-bold text-[10px] sm:text-xs text-slate-900 dark:text-white">{sessionStartYear && sessionEndYear ? `${sessionStartYear}-${sessionEndYear}` : '—'}</p>
            </div>

            <div className="p-2 sm:p-2.5 bg-sky-50/50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded-lg">
              <div className="flex items-center gap-1 mb-0.5">
                <CheckCircle className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                <span className="text-[8px] sm:text-[10px] text-slate-500 dark:text-slate-400 font-semibold uppercase tracking-wider text-nowrap">Valid Until</span>
              </div>
              <p className="font-bold text-[10px] sm:text-xs text-slate-900 dark:text-white">
                {validUntil && !Number.isNaN(new Date(validUntil).getTime())
                  ? new Date(validUntil).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                  : '—'}
              </p>
            </div>
          </div>

          {/* Total Amount */}
          <div className="p-2.5 sm:p-3 bg-sky-50/50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded-lg flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-lg bg-sky-600 dark:bg-teal-600">
                <IndianRupee className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-white" />
              </div>
              <span className="text-[10px] sm:text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">Total Amount</span>
            </div>
            <div className="flex items-baseline gap-0.5">
              {isAmountValid ? (
                <>
                  <span className="text-xs sm:text-sm font-bold text-slate-500 dark:text-slate-400">₹</span>
                  <span className="text-lg sm:text-2xl font-black text-slate-900 dark:text-white tracking-tight">{amount.toLocaleString()}</span>
                </>
              ) : (
                <span className="text-sm sm:text-base font-bold text-slate-500 dark:text-slate-400">—</span>
              )}
            </div>
          </div>
        </div>

        {/* Payment Completed Status */}
        {paymentCompleted && (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row items-center sm:items-start gap-3 sm:gap-4 text-center sm:text-left">
              <div className="p-2.5 bg-emerald-100 dark:bg-emerald-500/15 rounded-xl border border-emerald-200 dark:border-emerald-500/20">
                <CheckCircle className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div className="flex-1">
                <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white mb-0.5">Payment Successful!</h3>
                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">Your transaction has been completed successfully</p>
              </div>
            </div>

            {paymentDetails && (
              <div className="space-y-3 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-500/20 rounded-xl p-3 sm:p-4">
                <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-1">
                  <span className="text-[10px] sm:text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300/80">Payment ID</span>
                  <span className="font-mono font-medium text-emerald-950 dark:text-emerald-100 break-all text-left sm:text-right text-xs sm:text-sm">{paymentDetails.paymentId}</span>
                </div>
                <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-1">
                  <span className="text-[10px] sm:text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300/80">Order ID</span>
                  <span className="font-mono font-medium text-emerald-950 dark:text-emerald-100 break-all text-left sm:text-right text-xs sm:text-sm">{paymentDetails.orderId}</span>
                </div>
                <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-1">
                  <span className="text-[10px] sm:text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300/80">Amount</span>
                  <span className="font-bold text-emerald-950 dark:text-emerald-100 text-xs sm:text-sm text-left sm:text-right">₹{(paymentDetails.amount || amount).toLocaleString()}</span>
                </div>
                {paymentDetails.method && (
                  <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-1">
                    <span className="text-[10px] sm:text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300/80">Method</span>
                    <span className="capitalize font-semibold text-emerald-950 dark:text-emerald-100 text-xs sm:text-sm text-left sm:text-right">{paymentDetails.method}</span>
                  </div>
                )}
                {paymentDetails.time && (
                  <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-1">
                    <span className="text-[10px] sm:text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300/80">Time</span>
                    <span className="font-semibold text-emerald-950 dark:text-emerald-100 text-xs sm:text-sm text-left sm:text-right">
                      {new Date(paymentDetails.time).toLocaleString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit'
                      })}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {!paymentCompleted && (
          <>
            {/* Payment Mode Selection */}
            <div className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-lg bg-sky-50 dark:bg-teal-500/10 border border-slate-200 dark:border-slate-800">
                  <ShieldCheck className="h-4 w-4 text-sky-600 dark:text-teal-400" />
                </div>
                <h3 className="text-xs md:text-base font-bold text-slate-900 dark:text-gray-100">
                  Choose Payment Method
                </h3>
              </div>

              {/* Payment Method Tabs */}
              <div className="relative p-1 bg-slate-100 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-xl">
                {/* Sliding background indicator */}
                <div
                  className={`absolute top-1 h-[calc(100%-0.5rem)] w-[calc(50%-0.25rem)] rounded-lg bg-sky-600 dark:bg-teal-600 transition-transform duration-150 ease-out pointer-events-none ${paymentMode === 'online'
                    ? 'left-1 translate-x-0'
                    : 'left-1 translate-x-full'
                    }`}
                ></div>

                <div className="relative grid grid-cols-2 gap-1.5 z-10">
                  {/* Online Payment Option */}
                  <button
                    type="button"
                    onClick={() => !isReadOnly && setPaymentMode('online')}
                    disabled={isReadOnly}
                    className={`relative group px-1.5 sm:px-4 py-2.5 sm:py-3.5 rounded-xl transition-all duration-300 select-none touch-manipulation ${isReadOnly ? 'cursor-not-allowed opacity-80' : 'cursor-pointer'}`}
                  >
                    <div className="flex items-center justify-center gap-1.5 sm:gap-2.5">
                      {/* Icon */}
                      <div className="relative">
                        <div className={`p-1.5 rounded-lg transition-all duration-300 ${paymentMode === 'online'
                          ? 'bg-white/[0.12] border border-white/10 shadow-lg'
                          : 'bg-white dark:bg-white/5 border border-slate-200/80 dark:border-transparent'
                          }`}>
                          <CreditCard className={`h-3.5 w-3.5 sm:h-4.5 sm:w-4.5 transition-colors ${paymentMode === 'online' ? 'text-white' : 'text-slate-600 dark:text-gray-400'
                            }`} />
                        </div>
                        {paymentMode === 'online' && (
                          <div className="absolute -top-1 -right-1 w-3.5 h-3.5 bg-green-500 rounded-full border-2 border-white flex items-center justify-center shadow-md">
                            <CheckCircle className="h-2 w-2 text-white fill-green-500" />
                          </div>
                        )}
                      </div>

                      {/* Label */}
                      <div className="text-left">
                        <p className={`font-bold text-[11px] sm:text-sm transition-colors ${paymentMode === 'online' ? 'text-white drop-shadow-sm' : 'text-slate-700 dark:text-gray-300'
                          }`}>
                          Pay Online
                        </p>
                        <div className="flex items-center gap-0.5 mt-0.5">
                          <Zap className={`h-2 w-2 ${paymentMode === 'online' ? 'text-amber-300' : 'text-slate-400 dark:text-gray-500'}`} />
                          <span className={`text-[8px] sm:text-[10px] font-semibold ${paymentMode === 'online' ? 'text-amber-200' : 'text-slate-500 dark:text-gray-500'
                            }`}>Instant</span>
                        </div>
                      </div>
                    </div>
                  </button>

                  {/* Offline Payment Option */}
                  <button
                    type="button"
                    onClick={() => setPaymentMode('offline')}
                    disabled={isReadOnly || awaitingResolution || isProcessingPayment}
                    className={`relative group px-1.5 sm:px-4 py-2.5 sm:py-3.5 rounded-xl transition-all duration-300 select-none touch-manipulation ${isReadOnly ? 'cursor-not-allowed opacity-80' : 'cursor-pointer'}`}
                  >
                    <div className="flex items-center justify-center gap-1.5 sm:gap-2.5">
                      {/* Icon */}
                      <div className="relative">
                        <div className={`p-1.5 rounded-lg transition-all duration-300 ${paymentMode === 'offline'
                          ? 'bg-white/[0.12] border border-white/10 shadow-lg'
                          : 'bg-white dark:bg-white/5 border border-slate-200/80 dark:border-transparent'
                          }`}>
                          <Building2 className={`h-3.5 w-3.5 sm:h-4.5 sm:w-4.5 transition-colors ${paymentMode === 'offline' ? 'text-white' : 'text-slate-600 dark:text-gray-400'
                            }`} />
                        </div>
                        {paymentMode === 'offline' && (
                          <div className="absolute -top-1 -right-1 w-3.5 h-3.5 bg-green-500 rounded-full border-2 border-white flex items-center justify-center shadow-md">
                            <CheckCircle className="h-2 w-2 text-white fill-green-500" />
                          </div>
                        )}
                      </div>

                      {/* Label */}
                      <div className="text-left">
                        <p className={`font-bold text-[11px] sm:text-sm transition-colors ${paymentMode === 'offline' ? 'text-white drop-shadow-sm' : 'text-slate-700 dark:text-gray-300'
                          }`}>
                          Pay Offline
                        </p>
                        <div className="flex items-center gap-0.5 mt-0.5">
                          <Receipt className={`h-2 w-2 ${paymentMode === 'offline' ? 'text-gray-200' : 'text-slate-400 dark:text-gray-500'}`} />
                          <span className={`text-[8px] sm:text-[10px] font-semibold ${paymentMode === 'offline' ? 'text-gray-200' : 'text-slate-500 dark:text-gray-500'
                            }`}>Manual</span>
                        </div>
                      </div>
                    </div>
                  </button>
                </div>
              </div>

            </div>

            {/* Offline Payment Fields */}
            {paymentMode === 'offline' && (
              <div className="space-y-3 sm:space-y-4 p-3 sm:p-4 bg-slate-50/70 dark:bg-white/[0.02] rounded-xl sm:rounded-2xl border border-slate-200/80 dark:border-white/10">
                {/* Payment Amount Display */}
                <div className="space-y-1.5 sm:space-y-2">
                  <Label className="text-xs sm:text-sm font-semibold flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                    <div className="p-1 rounded-md bg-sky-600 dark:bg-teal-600">
                      <IndianRupee className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-white" />
                    </div>
                    Payment Amount
                  </Label>
                  <div className="relative">
                    <Input
                      type="text"
                      value={`₹${amount.toLocaleString()}`}
                      readOnly
                      disabled
                      className="h-10 sm:h-11 bg-white dark:bg-white/5 border border-slate-200 dark:border-slate-800 font-bold text-sm sm:text-base cursor-not-allowed text-slate-900 dark:text-white"
                    />
                  </div>
                </div>

                {/* Transaction ID Input */}
                <div className="space-y-1.5 sm:space-y-2">
                  <Label htmlFor="offlinePaymentId" className="text-xs sm:text-sm font-semibold flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                    <div className="p-1 rounded-md bg-sky-600 dark:bg-teal-600">
                      <FileText className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-white" />
                    </div>
                    UPI Transaction ID <span className="text-red-500 ml-1">*</span>
                  </Label>
                  <OptimizedInput
                    id="offlinePaymentId"
                    type="text"
                    value={offlinePaymentId}
                    onChange={(value) => {
                      setOfflinePaymentId(value);
                      console.log('📝 Transaction ID entered:', value);

                      // For new registration, sync to parent immediately
                      if (purpose === 'new_registration' && onOfflineSelected) {
                        onOfflineSelected({ 
                          paymentId: value,
                          receiptUrl: receiptPreview,
                          paidAt: offlinePaidAt ? new Date(offlinePaidAt).toISOString() : new Date().toISOString()
                        });
                      }
                    }}
                    placeholder="e.g., 234567890123"
                    required
                    className={`h-10 sm:h-11 font-mono text-xs sm:text-sm bg-white dark:bg-white/5 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:border-sky-500 dark:focus:border-teal-500 focus:ring-1 focus:ring-sky-500 dark:focus:ring-teal-500 ${isReadOnly ? 'opacity-60 cursor-not-allowed' : ''}`}
                  />
                </div>

                {/* Split Date & Time Inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                  {/* Date Input */}
                  <div className="space-y-1.5 sm:space-y-2">
                    <Label htmlFor="offlinePaidDate" className="text-xs sm:text-sm font-semibold flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                      <div className="p-1 rounded-md bg-sky-600 dark:bg-teal-600">
                        <Calendar className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-white" />
                      </div>
                      Payment Date <span className="text-red-500 ml-1">*</span>
                    </Label>
                    <input
                      ref={dateInputRef}
                      id="offlinePaidDate"
                      type="date"
                      value={offlinePaidDate}
                      max={maxDate}
                      onChange={(e) => {
                        const val = e.target.value;
                        
                        // Prevent future date
                        let finalVal = val;
                        if (val && val > maxDate) {
                          finalVal = maxDate;
                          toast.error('Payment date cannot be in the future');
                        }

                        setOfflinePaidDate(finalVal);

                        // Sync immediately for new registration
                        if (purpose === 'new_registration' && onOfflineSelected) {
                          const updatedPaidAt = finalVal && offlinePaidTime ? `${finalVal}T${offlinePaidTime}` : '';
                          onOfflineSelected({
                            paymentId: offlinePaymentId,
                            receiptUrl: receiptPreview,
                            paidAt: updatedPaidAt ? new Date(updatedPaidAt).toISOString() : ''
                          });
                        }
                      }}
                      required
                      disabled={isReadOnly}
                      className={`h-10 sm:h-11 w-full min-w-0 rounded-md border border-slate-200 dark:border-slate-800 px-3 py-2 outline-none focus:border-sky-500 dark:focus:border-teal-500 focus:ring-1 focus:ring-sky-500 dark:focus:ring-teal-500 text-xs sm:text-sm bg-white dark:bg-white/5 text-slate-900 dark:text-white ${isReadOnly ? 'opacity-60 cursor-not-allowed' : ''} cursor-pointer`}
                    />
                  </div>

                  {/* Time Input */}
                  <div className="space-y-1.5 sm:space-y-2">
                    <Label htmlFor="offlinePaidTime" className="text-xs sm:text-sm font-semibold flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                      <div className="p-1 rounded-md bg-sky-600 dark:bg-teal-600">
                        <Clock className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-white" />
                      </div>
                      Payment Time <span className="text-red-500 ml-1">*</span>
                    </Label>
                    <input
                      ref={timeInputRef}
                      id="offlinePaidTime"
                      type="time"
                      value={offlinePaidTime}
                      onChange={(e) => {
                        const val = e.target.value;
                        let finalVal = val;
                        
                        // If selected date is today, prevent future time
                        if (offlinePaidDate === maxDate && val) {
                          const currentTime = new Date(Date.now() - (new Date()).getTimezoneOffset() * 60000).toISOString().slice(11, 16);
                          if (val > currentTime) {
                            finalVal = currentTime;
                            toast.error('Payment time cannot be in the future');
                          }
                        }

                        setOfflinePaidTime(finalVal);

                        // Sync immediately for new registration
                        if (purpose === 'new_registration' && onOfflineSelected) {
                          const updatedPaidAt = offlinePaidDate && finalVal ? `${offlinePaidDate}T${finalVal}` : '';
                          onOfflineSelected({
                            paymentId: offlinePaymentId,
                            receiptUrl: receiptPreview,
                            paidAt: updatedPaidAt ? new Date(updatedPaidAt).toISOString() : ''
                          });
                        }
                      }}
                      required
                      disabled={isReadOnly}
                      className={`h-10 sm:h-11 w-full min-w-0 rounded-md border border-slate-200 dark:border-slate-800 px-3 py-2 outline-none focus:border-sky-500 dark:focus:border-teal-500 focus:ring-1 focus:ring-sky-500 dark:focus:ring-teal-500 text-xs sm:text-sm bg-white dark:bg-white/5 text-slate-900 dark:text-white ${isReadOnly ? 'opacity-60 cursor-not-allowed' : ''} cursor-pointer`}
                    />
                  </div>
                </div>

                {/* Receipt Upload */}
                <div className="space-y-1.5 sm:space-y-2">
                  <Label className="text-xs sm:text-sm font-semibold flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                    <div className="p-1 rounded-md bg-sky-600 dark:bg-teal-600">
                      <Upload className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-white" />
                    </div>
                    Upload Payment Receipt <span className="text-red-500 ml-1">*</span>
                  </Label>
                  <div className={`relative border-2 border-dashed rounded-xl p-4 sm:p-6 text-center transition-colors ${receiptPreview
                    ? 'border-emerald-400/60 bg-emerald-50/40 dark:bg-emerald-950/20'
                    : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-white/[0.02]'
                    }`}>
                    {receiptPreview ? (
                      <div className="space-y-3 sm:space-y-4">
                        <div className="relative inline-block group">
                          <img
                            src={receiptPreview}
                            alt="Payment receipt preview"
                            className="max-h-40 sm:max-h-48 rounded-xl object-contain shadow-xl border-2 border-green-500/50 mx-auto"
                          />
                          {!isReadOnly && (
                            <Button
                              size="sm"
                              variant="destructive"
                              className="absolute -top-2 -right-2 h-7 w-7 sm:h-8 sm:w-8 rounded-full shadow-xl opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity"
                              onClick={() => {
                                if (receiptPreview.startsWith('blob:')) {
                                  URL.revokeObjectURL(receiptPreview);
                                }
                                setReceiptPreview('');
                                setReceiptFile(null);
                                // Clear file input element value by ID
                                const input = document.getElementById('receiptUploadOffline') as HTMLInputElement;
                                if (input) {
                                  input.value = '';
                                }
                                if (onReceiptRemove) {
                                  onReceiptRemove();
                                }
                              }}
                            >
                              <X className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                            </Button>
                          )}
                        </div>
                        <div className="flex items-center justify-center gap-2 text-green-700 dark:text-green-300">
                          <CheckCircle className="h-4 w-4 sm:h-5 sm:w-5" />
                          <span className="text-xs sm:text-sm font-semibold">Receipt uploaded successfully</span>
                        </div>
                      </div>
                    ) : (
                      <div>
                        <div className="inline-flex p-3 mb-3 bg-sky-50 dark:bg-teal-500/10 rounded-full">
                          <Upload className="h-8 w-8 sm:h-10 sm:w-10 text-sky-600 dark:text-teal-400" />
                        </div>
                        <div className="flex flex-col items-center space-y-2 sm:space-y-3">
                          {!isReadOnly ? (
                            <>
                              <label
                                htmlFor="receiptUploadOffline"
                                className="cursor-pointer px-4 sm:px-6 py-2 sm:py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 dark:bg-teal-600 dark:hover:bg-teal-500 text-white font-bold text-xs sm:text-sm transition-colors"
                              >
                                Choose Receipt File
                              </label>
                              <input
                                id="receiptUploadOffline"
                                type="file"
                                accept="image/*"
                                onChange={handleReceiptUpload}
                                className="hidden"
                              />
                            </>
                          ) : (
                            <div className="px-4 py-2 rounded-lg bg-slate-100 dark:bg-gray-800 text-slate-600 dark:text-gray-400 text-xs font-semibold flex items-center gap-2">
                              <Lock className="h-3 w-3" />
                              Verification Fixed
                            </div>
                          )}
                          <p className="text-[10px] sm:text-xs text-slate-500 dark:text-slate-400 font-medium">
                            PNG, JPG, JPEG • Max 5MB
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Submit Button for Offline Payment - Only show for renewals */}
                {purpose !== 'new_registration' && (
                  <Button
                    onClick={handleOfflinePayment}
                    disabled={isProcessingOffline || !isAmountValid || !offlinePaymentId.trim() || !receiptFile}
                    className="w-full h-11 sm:h-12 font-bold bg-sky-600 hover:bg-sky-700 dark:bg-teal-600 dark:hover:bg-teal-500 text-white rounded-xl transition-colors mt-2"
                  >
                    {isProcessingOffline ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 sm:h-5 sm:w-5 animate-spin" />
                        SUBMITTING...
                      </>
                    ) : (
                      <>
                        <CheckCircle className="mr-2 h-4 w-4 sm:h-5 sm:w-5" />
                        COMPLETE OFFLINE PAYMENT
                      </>
                    )}
                  </Button>
                )}
              </div>
            )}

            {/* Online Payment Section */}
            {paymentMode === 'online' && (
              <div className="space-y-3 sm:space-y-4">
                {/* Payment Flow info — only show before first attempt */}
                {!onlinePaymentStatus && (
                  <div className="p-3 sm:p-4 bg-sky-50/50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 rounded-xl">
                    <div className="flex items-center gap-2 mb-3">
                      <div className="p-1.5 bg-sky-600 dark:bg-teal-600 rounded-lg">
                        <Info className="h-3.5 w-3.5 text-white" />
                      </div>
                      <h4 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100">How Online Payment Works</h4>
                    </div>
                    <div className="space-y-2">
                      <div className="flex items-start gap-2.5">
                        <div className="flex-shrink-0 w-5 h-5 rounded-full bg-sky-600 dark:bg-teal-600 flex items-center justify-center text-white text-[10px] font-bold">1</div>
                        <p className="text-[11px] sm:text-xs text-slate-600 dark:text-slate-400 font-medium pt-0.5">Click the &quot;Pay Securely&quot; button below</p>
                      </div>
                      <div className="flex items-start gap-2.5">
                        <div className="flex-shrink-0 w-5 h-5 rounded-full bg-sky-600 dark:bg-teal-600 flex items-center justify-center text-white text-[10px] font-bold">2</div>
                        <p className="text-[11px] sm:text-xs text-slate-600 dark:text-slate-400 font-medium pt-0.5">Complete payment via Razorpay</p>
                      </div>
                      <div className="flex items-start gap-2.5">
                        <div className="flex-shrink-0 w-5 h-5 rounded-full bg-sky-600 dark:bg-teal-600 flex items-center justify-center text-white text-[10px] font-bold">3</div>
                        <p className="text-[11px] sm:text-xs text-slate-600 dark:text-slate-400 font-medium pt-0.5">View payment confirmation and application status</p>
                      </div>
                    </div>
                  </div>
                )}

                {/* Canonical Payment Status Panel */}
                {onlinePaymentStatus && onlinePaymentStatus !== 'success' && (
                  <PaymentStatusPanel
                    status={onlinePaymentStatus}
                    isPolling={recoveryState.isPolling}
                    timedOut={recoveryState.timedOut}
                    errorCode={paymentErrorCode}
                    errorReason={paymentErrorReason}
                    onManualCheck={triggerManualCheck}
                    onRetry={() => {
                      setHasOnlineSession(false);
                      setOnlinePaymentStatus(null);
                      setPaymentErrorCode(undefined);
                      setPaymentErrorReason(undefined);
                    }}
                  />
                )}

                {/* Security Info — only show when no status yet and form is complete */}
                {!onlinePaymentStatus && !isAmountValid && (
                  <Alert className="border py-2 sm:py-3 border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/5">
                    <div className="flex items-start gap-2 sm:gap-3">
                      <AlertCircle className="h-4 w-4 sm:h-5 sm:w-5 flex-shrink-0 text-amber-600 dark:text-amber-400" />
                      <AlertDescription className="text-[11px] sm:text-xs text-amber-800 dark:text-amber-300 font-medium">
                        Unable to process payment right now. Please try again later.
                      </AlertDescription>
                    </div>
                  </Alert>
                )}
                {!onlinePaymentStatus && isAmountValid && !isFormComplete && (
                  <Alert className="border py-2 sm:py-3 border-amber-500/30 bg-amber-500/5">
                    <div className="flex items-start gap-2 sm:gap-3">
                      <AlertCircle className="h-4 w-4 sm:h-5 sm:w-5 flex-shrink-0 text-amber-500" />
                      <AlertDescription className="text-[9px] sm:text-sm text-amber-500 font-medium">
                        Please complete the application form (upload photo, fill all details) before making online payment.
                      </AlertDescription>
                    </div>
                  </Alert>
                )}
                {!onlinePaymentStatus && isAmountValid && isFormComplete && (
                  <Alert className="border py-2 sm:py-3 border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-teal-500/5">
                    <div className="flex items-start gap-2 sm:gap-3">
                      <Lock className="h-4 w-4 sm:h-5 sm:w-5 flex-shrink-0 text-sky-600 dark:text-teal-400" />
                      <AlertDescription className="text-[11px] sm:text-xs text-slate-700 dark:text-slate-300">
                        You will be redirected to Razorpay secure payment gateway. Your payment is protected with industry-standard 256-bit encryption and instant confirmation.
                      </AlertDescription>
                    </div>
                  </Alert>
                )}

                {/* Online Payment Button — disabled while processing or success, re-enabled on failed/banking_issue for retry */}
                {(() => {
                  const isTerminalSuccess = onlinePaymentStatus === 'success';
                  const isActivelyProcessing =
                    isProcessingPayment ||
                    isProcessing ||
                    onlinePaymentStatus === 'processing' ||
                    onlinePaymentStatus === 'verification_pending' ||
                    recoveryState.isPolling;
                  const isRetryable =
                    onlinePaymentStatus === 'failed' ||
                    onlinePaymentStatus === 'banking_issue';
                  const disabled = isReadOnly || awaitingResolution || isTerminalSuccess || isProcessingPayment || !isAmountValid || (isActivelyProcessing && !isRetryable);

                  if (isTerminalSuccess || onlinePaymentStatus === 'duplicate_pending_refund' ||
                      onlinePaymentStatus === 'captured_pending_review' || onlinePaymentStatus === 'refund_denied') return null; // Success panel already shown above

                  return (
                    <Button
                      onClick={() => {
                        if (!isAmountValid) {
                          toast.error('Unable to process payment right now. Please try again later.');
                          return;
                        }
                        if (!isFormComplete) {
                          toast.error('Please fill out all required fields in steps 1, 2, and 3 before making payment.');
                          return;
                        }
                        handleOnlinePayment();
                      }}
                      disabled={disabled}
                      className={`w-full h-11 sm:h-12 text-xs sm:text-sm font-bold bg-sky-600 hover:bg-sky-700 dark:bg-teal-600 dark:hover:bg-teal-500 text-white rounded-xl transition-colors cursor-pointer active:scale-[0.98] ${!isFormComplete || !isAmountValid ? 'opacity-50' : ''} ${disabled && !isRetryable ? 'opacity-60 cursor-not-allowed' : ''}`}
                    >
                      {isActivelyProcessing && !isRetryable ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 sm:h-6 sm:w-6 animate-spin" />
                          Processing…
                        </>
                      ) : (
                        <>
                          <Lock className="mr-2 h-4 w-4 sm:h-6 sm:w-6" />
                          {!isAmountValid
                            ? 'Payment Unavailable'
                            : isRetryable
                              ? `Try Again — ₹${amount.toLocaleString()}`
                              : `Pay ₹${amount.toLocaleString()} Securely`}
                        </>
                      )}
                    </Button>
                  );
                })()}
              </div>
            )}
          </>
        )}
      </Inner>

      {/* --- PREMIUM OFFLINE SUCCESS OVERLAY --- */}
      <AnimatePresence>
        {showOfflineSuccess && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] flex items-start justify-center p-4 pt-24 md:items-center md:pt-4 bg-black/80"
          >
            <motion.div
              initial={{ scale: 0.9, y: 20, opacity: 0 }}
              animate={{ scale: 1, y: 0, opacity: 1 }}
              transition={{ type: "spring", damping: 25, stiffness: 300 }}
              className="w-full max-w-[400px] relative"
            >
              {/* Outer Glow Effects */}
              <div className="absolute -inset-1 bg-gradient-to-r from-emerald-600 to-teal-500 rounded-[2.5rem] blur opacity-25 animate-pulse"></div>

              <Card className="relative border-0 shadow-2xl bg-[#161a22] border border-white/10 rounded-[2.5rem] overflow-hidden">
                <CardContent className="p-8 sm:p-12 flex flex-col items-center text-center">

                  {/* Premium Live Tick Animation */}
                  <div className="relative mb-10">
                    <motion.div
                      initial={{ scale: 0 }}
                      animate={{ scale: 1 }}
                      transition={{
                        type: "spring",
                        stiffness: 260,
                        damping: 20,
                        delay: 0.2
                      }}
                      className="w-24 h-24 sm:w-32 sm:h-32 rounded-full border-4 border-emerald-500/20 flex items-center justify-center bg-emerald-500/5 relative"
                    >
                      {/* Pulsing Back Glow */}
                      <motion.div
                        animate={{ scale: [1, 1.2, 1], opacity: [0.3, 0.1, 0.3] }}
                        transition={{ duration: 2, repeat: Infinity }}
                        className="absolute inset-0 rounded-full bg-emerald-500/20 blur-xl"
                      ></motion.div>

                      <svg
                        className="w-12 h-12 sm:w-16 sm:h-16 text-emerald-500"
                        viewBox="0 0 52 52"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <motion.path
                          d="M14.1 27.2l7.1 7.2 16.7-16.8"
                          initial={{ pathLength: 0 }}
                          animate={{ pathLength: 1 }}
                          transition={{
                            duration: 1,
                            ease: "easeInOut",
                            delay: 0.5
                          }}
                        />
                        <motion.circle
                          cx="26"
                          cy="26"
                          r="23"
                          initial={{ pathLength: 0 }}
                          animate={{ pathLength: 1 }}
                          transition={{
                            duration: 1.5,
                            ease: "easeInOut",
                            delay: 0
                          }}
                        />
                      </svg>
                    </motion.div>
                  </div>

                  <motion.div
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 1.5 }}
                  >
                    <h2 className="text-2xl sm:text-3xl font-black text-white mb-4 uppercase tracking-tight">Request Received</h2>
                    <div className="space-y-4">
                      <p className="text-gray-400 text-sm sm:text-base font-medium leading-relaxed max-w-[320px] mx-auto">
                        We have received your payment request. Our team will verify and confirm your payment within <span className="text-emerald-400 font-bold italic text-nowrap">3-4 business working days</span>.
                      </p>

                      <div className="pt-6 space-y-3 w-full max-w-[280px] mx-auto">
                        {purpose === 'new_registration' ? (
                          // No buttons for new registration in success overlay (if ever shown)
                          null
                        ) : (
                          <>
                            <Button
                              onClick={() => {
                                // Navigate to dashboard as submission is already handled
                                router.push('/student');
                              }}
                              className="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-5 rounded-xl shadow-lg shadow-blue-500/20 transform hover:-translate-y-1 transition-all duration-300 text-xs uppercase tracking-wider"
                            >
                              Back to Dashboard
                            </Button>
                            <Button
                              variant="ghost"
                              onClick={() => {
                                setOfflinePaymentId('');
                                setReceiptFile(null);
                                setReceiptPreview('');
                                setShowOfflineSuccess(false);
                              }}
                              className="w-full text-red-500 hover:text-red-600 hover:bg-red-500/10 font-bold py-3 transition-all text-[10px] uppercase tracking-widest"
                            >
                              Cancel / Close
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  </motion.div>
                </CardContent>
              </Card>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </Wrapper>
  );
}
