/**
 * useRazorpay Hook
 * Custom React hook for handling Razorpay payments
 */

import { useAuth } from '@/contexts/auth-context';
import { mapRazorpayErrorToState,type PaymentFrontendStatus } from '@/lib/payment/payment-state';
import { useEffect,useRef,useState } from 'react';
import { toast } from 'sonner';

const CHECKOUT_API_TIMEOUT_MS = 20_000;

async function fetchWithTimeout(input: string, init: RequestInit, timeoutMs = CHECKOUT_API_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Types
export interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: {
    name?: string;
    email?: string;
    contact?: string;
  };
  theme?: {
    color?: string;
  };
  handler: (response: RazorpayResponse) => void;
  modal?: {
    ondismiss?: () => void;
    confirm_close?: boolean;
  };
  readonly?: {
    email?: boolean;
    contact?: boolean;
  };
  config?: {
    display?: {
      language?: string;
    };
  };
}

export interface RazorpayResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

export interface PaymentConfig {
  amount: number;
  userId?: string;
  userName?: string;
  userEmail?: string;
  userPhone?: string;
  enrollmentId?: string;
  durationYears: number;
  purpose?: string;
  notes?: Record<string, any>;
  onOrderCreated?: (orderId: string) => void;
}

export interface PaymentResult {
  success: boolean;
  paymentId?: string;
  orderId?: string;
  signature?: string;
  error?: string;
  /** Internal raw Razorpay error code — do NOT display to students */
  errorCode?: string;
  /** Internal raw Razorpay error reason — do NOT display to students */
  errorReason?: string;
  details?: any;
  /** Canonical frontend state — use this to drive UI */
  frontendStatus?: PaymentFrontendStatus;
}

declare global {
  interface Window {
    Razorpay: any;
  }
}

/**
 * Custom hook for Razorpay payment integration
 */
export function useRazorpay() {
  const { currentUser } = useAuth();
  const [isScriptLoaded, setIsScriptLoaded] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const processingRef = useRef(false);

  // Load Razorpay script with mobile-specific handling and zombie script recovery
  useEffect(() => {
    if (window.Razorpay) {
      setIsScriptLoaded(true);
      return;
    }

    const existingScript = document.querySelector('script[src="https://checkout.razorpay.com/v1/checkout.js"]') as HTMLScriptElement | null;
    if (existingScript) {
      if (window.Razorpay) {
        setIsScriptLoaded(true);
      } else {
        existingScript.addEventListener('load', () => setIsScriptLoaded(true));
        existingScript.addEventListener('error', () => setError('Failed to load payment gateway'));
      }
      return;
    }

    const script = document.createElement('script');
    script.setAttribute('src', 'https://checkout.razorpay.com/v1/checkout.js');
    script.async = true;

    script.onload = () => {
      setIsScriptLoaded(true);
    };

    script.onerror = () => {
      setError('Failed to load payment gateway');
    };

    document.body.appendChild(script);

    // Keep script mounted across step navigation (Fix 67)
    return () => {};
  }, []);

  /**
   * Create a payment order
   */
  const createOrder = async (config: PaymentConfig) => {
    try {
      if (!Number.isInteger(config.durationYears) || config.durationYears < 1 || config.durationYears > 5) {
        throw new Error('Choose a valid payment duration before starting checkout.');
      }
      const token = await currentUser?.getIdToken();
      const response = await fetchWithTimeout('/api/payment/razorpay/create-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          amount: config.amount,
          userId: config.userId || 'anonymous',
          userName: config.userName || 'Guest User',
          enrollmentId: config.enrollmentId,
          durationYears: config.durationYears,
          purpose: config.purpose || 'Bus Service Payment',
          notes: {
            ...config.notes,
            email: config.userEmail || '',
            phone: config.userPhone || '',
            enrollmentId: config.enrollmentId || '',
            durationYears: String(config.durationYears),
            // Ensure all note values are strings to satisfy Zod schema
            description: config.purpose || 'Bus Service Payment'
          },
        }),
      });

      const data = await response.json();

      if (!data.success) {
        throw new Error(data.error || 'Failed to create order');
      }

      return data;
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        throw new Error('Request timed out on a slow network. Please check your connection and try again.');
      }
      throw error;
    }
  };

  /**
   * Verify payment after successful transaction
   */
  const verifyPayment = async (
    response: RazorpayResponse,
    config: PaymentConfig
  ): Promise<PaymentResult> => {


    try {

      const token = await currentUser?.getIdToken();

      const requestBody = {
        razorpay_payment_id: response.razorpay_payment_id,
        razorpay_order_id: response.razorpay_order_id,
        razorpay_signature: response.razorpay_signature,
        userId: config.userId,
        userName: config.userName,
        enrollmentId: config.enrollmentId,
        durationYears: config.durationYears,
        purpose: config.purpose,
        amount: config.amount,
      };



      // Idempotent endpoint: retry once automatically on transient network/5xx error so
      // flaky campus 4G drops right after Razorpay capture resolve cleanly on the spot.
      let verifyResponse: Response | null = null;
      let lastFetchError: any = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          if (attempt > 0) {
            await new Promise((r) => setTimeout(r, 1200));
          }
          const res = await fetchWithTimeout('/api/payment/razorpay/verify-payment', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify(requestBody),
          });
          verifyResponse = res;
          if (res.status < 500) break;
        } catch (err) {
          lastFetchError = err;
        }
      }

      if (!verifyResponse) {
        throw lastFetchError || new Error('Payment verification timed out');
      }

      const data = await verifyResponse.json();

      if (data.duplicatePayment || data.pendingReview) {
        return {
          success: false,
          paymentId: response.razorpay_payment_id,
          orderId: response.razorpay_order_id,
          frontendStatus: data.duplicatePayment ? 'duplicate_pending_refund' : 'captured_pending_review',
        };
      }
      if (data.success) {
        return {
          success: true,
          paymentId: response.razorpay_payment_id,
          orderId: response.razorpay_order_id,
          signature: response.razorpay_signature,
          details: data.payment,
        };
      } else {
        return {
          success: false,
          error: data.error || 'Payment verification failed',
          paymentId: response.razorpay_payment_id,
          orderId: response.razorpay_order_id,
          frontendStatus: 'verification_pending',
        };
      }
    } catch (error: any) {
      return {
        success: false,
        paymentId: response.razorpay_payment_id,
        orderId: response.razorpay_order_id,
        error: error.message || 'Payment verification failed',
        frontendStatus: 'verification_pending',
      };
    }
  };

  /**
   * Process payment
   */
  const processPayment = async (
    config: PaymentConfig
  ): Promise<PaymentResult> => {
    if (processingRef.current) {
      return { success: false, error: 'A payment is already in progress', frontendStatus: 'processing' };
    }
    // Reset error state
    setError(null);

    // Validate script loaded
    if (!isScriptLoaded) {
      const errorMsg = 'Payment gateway not loaded. Please refresh the page.';
      setError(errorMsg);
      toast.error(errorMsg);
      return { success: false, error: errorMsg, frontendStatus: 'failed' };
    }

    // Validate amount
    if (!config.amount || config.amount <= 0) {
      const errorMsg = 'Invalid amount';
      setError(errorMsg);
      toast.error(errorMsg);
      return { success: false, error: errorMsg, frontendStatus: 'failed' };
    }

    processingRef.current = true;
    setIsProcessing(true);

    try {
      // Step 1: Create order
      toast.loading('Creating payment order...');

      const orderData = await createOrder(config);
      config.onOrderCreated?.(orderData.order.id);

      toast.dismiss();

      // Step 2: Open Razorpay checkout
      return new Promise<PaymentResult>((resolve) => {
        if (!window.Razorpay) {
          const errorMsg = 'Payment gateway not available. Please refresh the page.';
          setError(errorMsg);
          processingRef.current = false;
          setIsProcessing(false);
          toast.dismiss();
          toast.error(errorMsg);
          resolve({ success: false, error: errorMsg, frontendStatus: 'failed' });
          return;
        }

        // ─── Checkout Session State Machine ───────────────────────────────
        //
        // ONE checkout session = potentially MANY payment.failed events.
        // payment.failed is INTERMEDIATE. The session outcome is determined
        // only when the checkout closes (handler = success, ondismiss = close).
        //
        // Priority (higher may never be overwritten by lower):
        //   success > verification_pending > processing > failed > cancelled
        //
        // checkoutSessionId guards against stale callbacks from old sessions.

        const checkoutSessionId = `checkout-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

        // Latest buffered failure from intermediate payment.failed events.
        // Discarded entirely if success arrives.
        let pendingFailure: PaymentResult | null = null;

        // Terminal lock: once set to 'success', no further state change is allowed.
        // Prevents ondismiss or late payment.failed from overwriting a win.
        let terminalResult: PaymentResult | null = null;

        // Single-use gate — the Promise resolves exactly once.
        let resolved = false;

        const safeResolve = (sessionId: string, result: PaymentResult) => {
          // Ignore callbacks from stale sessions
          if (sessionId !== checkoutSessionId) return;
          // Already resolved — ignore
          if (resolved) return;
          resolved = true;
          processingRef.current = false;
          setIsProcessing(false);
          resolve(result);
        };

        const options: RazorpayOptions = {
          key: orderData.key_id || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || '',
          amount: orderData.order.amount,
          currency: orderData.order.currency,
          name: 'ADTU Bus Service',
          description: config.purpose || 'Bus Service Payment',
          order_id: orderData.order.id,
          prefill: {
            name: config.userName,
            email: config.userEmail,
            contact: config.userPhone,
          },
          theme: { color: '#3B82F6' },
          readonly: {
            email: !!config.userEmail,
            contact: !!config.userPhone,
          },
          config: { display: { language: 'en' } },

          // ── SUCCESS handler ─────────────────────────────────────────────
          // Called by Razorpay after a payment is captured.
          // SUCCESS is ALWAYS the highest-priority terminal state.
          handler: async (response: RazorpayResponse) => {
            // ⚠️  SYNCHRONOUS section — runs before any await.
            // Razorpay fires ondismiss immediately after invoking the handler
            // (because it closes the modal). Setting terminalResult here — before
            // the first await — ensures ondismiss sees a non-null terminalResult
            // and exits without resolving the Promise as failed.
            pendingFailure = null;
            terminalResult = { success: true, frontendStatus: undefined } as PaymentResult;

            toast.loading('Verifying payment...');

            const result = await verifyPayment(response, config);

            toast.dismiss();
            if (result.success) {
              toast.success('Payment completed successfully!');
            } else {
              // Verification pending — recovery will handle it
              toast.info('Check your payment status below.');
            }

            // Overwrite sentinel with real result, then resolve.
            terminalResult = result;
            safeResolve(checkoutSessionId, result);
          },

          modal: {
            confirm_close: true,

            // ── ONDISMISS handler ────────────────────────────────────────
            // Razorpay fires ondismiss when the checkout modal is closed.
            // This fires AFTER handler on success path too, so we must guard.
            ondismiss: () => {
              toast.dismiss();

              // Case A: Success already resolved — ondismiss is a no-op.
              if (terminalResult !== null) {
                return;
              }

              // Case B / C: Checkout closed without a successful payment.
              // Use the buffered failure if one exists (user tried and failed),
              // otherwise treat as a plain cancellation (user just closed).
              const finalResult: PaymentResult = pendingFailure ?? {
                success: false,
                error: 'failed',
                errorCode: 'USER_CANCELLED',
                errorReason: 'payment_cancelled',
                frontendStatus: 'failed',
              };
              safeResolve(checkoutSessionId, finalResult);
            },
          },
        };

        // ── Mobile back-button protection ───────────────────────────────
        const historyState = { isRazorpayOpen: true, sessionId: checkoutSessionId, orderId: orderData.order.id };
        let historyCleanedUp = false;

        const cleanupHistory = () => {
          if (historyCleanedUp) return;
          historyCleanedUp = true;
          window.removeEventListener('popstate', handlePopState);
          if (
            window.history.state?.isRazorpayOpen &&
            window.history.state?.sessionId === checkoutSessionId
          ) {
            window.history.back();
          }
        };

        const handlePopState = (_event: PopStateEvent) => {
          cleanupHistory();
        };
        // ────────────────────────────────────────────────────────────────

        // Wrap success handler to also clean up history
        const originalHandler = options.handler;
        options.handler = async (response: RazorpayResponse) => {
          cleanupHistory();
          await originalHandler(response);
        };

        // Wrap ondismiss to also clean up history
        const originalOnDismiss = options.modal?.ondismiss;
        if (options.modal) {
          options.modal.ondismiss = () => {
            cleanupHistory();
            if (originalOnDismiss) {
              originalOnDismiss();
            }
          };
        }

        // Create Razorpay instance
        let razorpay: any;
        try {
          razorpay = new window.Razorpay(options);
        } catch (err: any) {
          const errorMsg = 'Failed to initialize payment gateway. Please try again.';
          setError(errorMsg);
          processingRef.current = false;
          setIsProcessing(false);
          toast.dismiss();
          toast.error(errorMsg);
          resolve({ success: false, error: errorMsg, frontendStatus: 'failed' });
          return;
        }

        // ── payment.failed — INTERMEDIATE, NEVER resolves the session ────
        //
        // Razorpay fires this while the checkout is still open.
        // The user can retry inside the same modal.
        // We ONLY buffer the failure. We never call safeResolve here.
        // Final resolution happens in ondismiss (user closes) or handler (success).
        razorpay.on('payment.failed', (response: any) => {
          // Guard: if success already locked in, ignore all subsequent events
          if (terminalResult !== null) {
            return;
          }

          const errorObj = response?.error || response || {};
          const rawCode: string = errorObj.code || '';
          const rawReason: string = errorObj.reason || '';
          const rawDesc: string = errorObj.description || '';
          const rawSource: string = errorObj.source || '';

          if (process.env.NODE_ENV === 'development') {
            console.info(
              `[useRazorpay][${checkoutSessionId}] payment.failed buffered ` +
              `(checkout still open): code=${rawCode}, reason=${rawReason}, ` +
              `description=${rawDesc}, source=${rawSource}`
            );
          }

          const frontendStatus = mapRazorpayErrorToState(rawCode, rawReason);

          // Overwrite with the latest failure — earlier ones are irrelevant
          pendingFailure = {
            success: false,
            orderId: orderData.order.id,
            error: frontendStatus,
            errorCode: rawCode,
            errorReason: rawReason,
            frontendStatus,
          };

          // DO NOT call safeResolve — checkout is still open, user can retry.
        });
        // ────────────────────────────────────────────────────────────────

        // Open checkout
        try {
          window.history.pushState(historyState, '');
          window.addEventListener('popstate', handlePopState);
          razorpay.open();
        } catch (err: any) {
          cleanupHistory();
          const errorMsg = err.message || 'Failed to open payment checkout. Please try again.';
          setError(errorMsg);
          processingRef.current = false;
          setIsProcessing(false);
          toast.dismiss();
          toast.error(errorMsg);
          resolve({ success: false, error: errorMsg, frontendStatus: 'failed' });
        }
      });

    } catch (error: any) {

      const errorMsg = error.message || 'Failed to process payment';
      setError(errorMsg);
      processingRef.current = false;
      setIsProcessing(false);
      toast.dismiss();
      toast.error(errorMsg);
      return {
        success: false,
        error: errorMsg,
        frontendStatus: 'failed'
      };
    }
  };

  return {
    isScriptLoaded,
    isProcessing,
    error,
    processPayment,
    createOrder,
    verifyPayment,
  };
}
