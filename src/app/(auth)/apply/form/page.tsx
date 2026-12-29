"use client";

import dynamic from 'next/dynamic';
import FormStepper from './components/FormStepper';
import Step1Personal from './steps/Step1Personal';

import { trackEvent } from '@/components/Analytics';
import ApplyFormNavbar from '@/components/ApplyFormNavbar';
import ErrorBoundary from '@/components/ErrorBoundary';
import StudentAccessBlockScreen from '@/components/StudentAccessBlockScreen';
import { Button } from '@/components/ui/button';

// Code-split non-initial wizard steps and heavy modals so Step 1 or Application Received paints immediately
const StepSkeleton = () => (
  <div className="space-y-4 py-4 animate-pulse">
    <div className="h-6 w-48 rounded-lg bg-slate-200/70 dark:bg-slate-800/70" />
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div className="h-11 rounded-xl bg-slate-200/50 dark:bg-slate-800/50" />
      <div className="h-11 rounded-xl bg-slate-200/50 dark:bg-slate-800/50" />
      <div className="h-11 rounded-xl bg-slate-200/50 dark:bg-slate-800/50" />
      <div className="h-11 rounded-xl bg-slate-200/50 dark:bg-slate-800/50" />
    </div>
  </div>
);
const Step2Academic = dynamic(() => import('./steps/Step2Academic'), { ssr: false, loading: StepSkeleton });
const Step3Bus = dynamic(() => import('./steps/Step3Bus'), { ssr: false, loading: StepSkeleton });
const Step4ServicePayment = dynamic(() => import('./steps/Step4ServicePayment'), { ssr: false, loading: StepSkeleton });
const Step5Review = dynamic(() => import('./steps/Step5Review'), { ssr: false, loading: StepSkeleton });
const ProfileImageAddModal = dynamic(() => import('@/components/ProfileImageAddModal'), { ssr: false });
const ContactSupportSection = dynamic(() => import('@/components/ContactSupportSection'), { ssr: false });
import { Dialog,DialogContent,DialogDescription,DialogFooter,DialogHeader,DialogTitle } from '@/components/ui/dialog';
import { useAuth } from '@/contexts/auth-context';
import { useAppName } from '@/hooks/useAppName';
import { useToast } from '@/contexts/toast-context';
import { useDebouncedStorage } from '@/hooks/useDebouncedStorage';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import {
	type CapacityCheckResult
} from '@/lib/bus-capacity-checker';
import { getAllBuses,getAllRoutes } from '@/lib/dataService';
import { compressImageForMobile,isMobileDevice } from '@/lib/mobile-utils';
import {
	calculateSessionDates,
	clearPaymentSession,
	getCurrentPaymentSession,
	hasCompletedPayment
} from '@/lib/payment/application-payment.service';
import { Route } from '@/lib/types';
import { ApplicationFormData,ApplicationState } from '@/lib/types/application';
import { uploadImage } from '@/lib/upload';
import { getSafeIdToken } from '@/lib/user-service';
import {
	CheckCircle,
	Clock,
	Info,
	RefreshCw,
	RotateCcw,
	X
} from 'lucide-react';
import Link from 'next/link';
import { usePathname,useRouter } from 'next/navigation';
import { useCallback,useEffect,useMemo,useRef,useState } from 'react';

const STEP_LABELS = [
  { num: 1, title: "Personal Information" },
  { num: 2, title: "Academic Information" },
  { num: 3, title: "Bus Information" },
  { num: 4, title: "Payment Information" },
  { num: 5, title: "Review Information" }
];

const APPLICATION_DRAFT_EXCLUDED_FIELDS: string[] = [];

const SUBMITTED_APP_STATES = [
  'submitted',
  'pending',
  'awaiting_verification',
  'verified_upcoming',
  'pending_seat_allocation',
];

const PENDING_APP_HINT_KEY = 'adtu_bus_pending_app';

const revokeBlobUrl = (url?: string | null) => {
  if (url?.startsWith('blob:')) {
    URL.revokeObjectURL(url);
  }
};

/**
 * Convert a base64 data: URL to a File without using fetch().
 * fetch('data:...') is blocked by strict CSP connect-src policies.
 */
const dataUrlToFile = (dataUrl: string, fallbackName: string): File => {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    throw new Error('Invalid image data');
  }
  const header = dataUrl.slice(0, commaIdx);
  const base64 = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/data:([^;]+);base64/i);
  const mime = mimeMatch ? mimeMatch[1].trim() : 'image/jpeg';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], fallbackName, { type: mime });
};

function ApplicationFormContent() {
  const { currentUser, userData, loading, needsApplication, hasPendingApp, signOut } = useAuth();
  const appName = useAppName();
  const router = useRouter();
  const pathname = usePathname();
  const { showToast } = useToast();

  // Wizard state
  const [currentStep, setCurrentStep] = useState(1);
  const TOTAL_STEPS = 5;

  const scrollToFormTop = useCallback(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    const main = document.querySelector('main');
    if (main) main.scrollTop = 0;
  }, []);

  // Deterministic initial form data so SSR and client initial render always match (no hydration mismatch).
  const getInitialFormData = (): ApplicationFormData => ({
    fullName: '',
    email: '',
    phoneNumber: '',
    alternatePhone: '',
    enrollmentId: '',
    gender: '',
    dob: '',
    age: '',
    profilePhotoUrl: '',
    faculty: '',
    department: '',
    semester: '',
    address: '',
    parentName: '',
    parentPhone: '',
    bloodGroup: '',
    routeId: '',
    stop_name: '',
    busId: '',
    busAssigned: '',
    shift: '',
    sessionInfo: {
      sessionStartYear: 0,
      durationYears: 1,
      sessionEndYear: 0,
      feeEstimate: 0
    },
    paymentInfo: {
      paymentMode: '' as any,
      amountPaid: 0,
      paymentEvidenceProvided: false,
      paymentReference: '',
      paymentEvidenceUrl: ''
    },
    declarationAccepted: false,
    parentalConsentAccepted: false
  });

  // Form state - deterministic on SSR & first client render; hydrated from localStorage in useEffect below.
  const [formData, setFormData] = useState<ApplicationFormData>(getInitialFormData);
  const [draftHydrated, setDraftHydrated] = useState(false);
  const [hasLocalDraft, setHasLocalDraft] = useState(false);
  const [statusResolved, setStatusResolved] = useState(false);

  const goToNextStep = useCallback(() => {
    if (currentStep < TOTAL_STEPS) {
      localStorage.setItem('applicationDraft', JSON.stringify(formData));
      setCurrentStep(prev => prev + 1);
      scrollToFormTop();
    }
  }, [currentStep, formData, scrollToFormTop]);

  const goToPrevStep = useCallback(() => {
    if (currentStep > 1) {
      setCurrentStep(prev => prev - 1);
      scrollToFormTop();
    }
  }, [currentStep, scrollToFormTop]);

  const goToStep = useCallback((step: number) => {
    if (step >= 1 && step <= TOTAL_STEPS) {
      setCurrentStep(step);
      scrollToFormTop();
    }
  }, [scrollToFormTop]);

  // Profile photo state (hydrated from localStorage draft after mount)
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [finalImageUrl, setFinalImageUrl] = useState<string | null>(null);
  const [imagePosition, setImagePosition] = useState({ x: 0, y: 0, scale: 1 });
  const [profilePhotoFile, setProfilePhotoFile] = useState<File | null>(null);
  const [profilePhotoUrl, setProfilePhotoUrl] = useState<string>('');
  const [photoModalMode, setPhotoModalMode] = useState<'add' | 'edit'>('add');
  const cyclePoliciesRef = useRef<Map<number, any>>(new Map());

  const [applicationId, setApplicationId] = useState<string>('');

  // Initialize application state deterministically; hydrated from localStorage after mount.
  const [applicationState, setApplicationState] = useState<ApplicationState>('noDoc');

  const [routes, setRoutes] = useState<Route[]>([]);
  const [buses, setBuses] = useState<any[]>([]);
  const [availableAcademicCycles, setAvailableAcademicCycles] = useState<Array<{ cycleStartYear: number; revision: number }>>([]);
  const [hoveredRoute, setHoveredRoute] = useState<string | null>(null);
  const hoverTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const [facultySelected, setFacultySelected] = useState(false);
  const [declarationAgreed, setDeclarationAgreed] = useState(false);
  const [paymentResetKey, setPaymentResetKey] = useState(0);
  const [busFees, setBusFees] = useState(0);
  const [showSuccessDialog, setShowSuccessDialog] = useState(false);
  const [assignedBusInfo, setAssignedBusInfo] = useState<any>(null);
  const [deadlineConfig, setDeadlineConfig] = useState<any>(null);

  // UI state
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [loadingResources, setLoadingResources] = useState(true);
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [receiptPreview, setReceiptPreview] = useState<string>('');
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [paymentCompleted, setPaymentCompleted] = useState(false);
  const [paymentDetails, setPaymentDetails] = useState<any>(null);
  const [useOnlinePayment, setUseOnlinePayment] = useState(false);
  const [uploadingProfilePhoto, setUploadingProfilePhoto] = useState(false);
  const [showProfileUpdateModal, setShowProfileUpdateModal] = useState(false);
  const [isMobile, setIsMobile] = useState(false);

  const toastShownRef = useRef(false);

  // Toggle .no-global-scrollbar class on HTML element for Apply Form page to prevent scrollbar shifting/shaking
  useEffect(() => {
    document.documentElement.classList.add('no-global-scrollbar');
    return () => {
      document.documentElement.classList.remove('no-global-scrollbar');
    };
  }, []);

  useEffect(() => {
    return () => revokeBlobUrl(profilePhotoUrl);
  }, [profilePhotoUrl]);

  useEffect(() => {
    return () => revokeBlobUrl(receiptPreview);
  }, [receiptPreview]);

  // Debounced auto-save to prevent excessive localStorage writes
  const debouncedAutoSave = useRef<NodeJS.Timeout | null>(null);

  // Import debounced storage hook
  const storage = useDebouncedStorage<ApplicationFormData>('applicationDraft', {
    debounceMs: 500,
    excludeFields: APPLICATION_DRAFT_EXCLUDED_FIELDS,
  });

  // Auto-save formData changes (debounced) - ONLY save, don't read
  const lastSavedData = useRef<string>('');

  // Hydrate saved draft and application state from localStorage after mount (prevents SSR hydration mismatch)
  useEffect(() => {
    try {
      const storedState = localStorage.getItem('applicationState');
      if (storedState) {
        setApplicationState(storedState as ApplicationState);
        if (SUBMITTED_APP_STATES.includes(storedState)) {
          setIsSubmitted(true);
          setStatusResolved(true);
        }
      }

      const stored = localStorage.getItem('applicationDraft');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && (parsed.fullName || parsed.enrollmentId || parsed.phoneNumber)) {
          setHasLocalDraft(true);
        }
        const defaultData = getInitialFormData();
        const hydrated: ApplicationFormData = {
          ...defaultData,
          ...parsed,
          declarationAccepted: false,
          parentalConsentAccepted: false,
          email: currentUser?.email || parsed.email || '',
          sessionInfo: {
            ...defaultData.sessionInfo,
            ...(parsed.sessionInfo || {}),
            durationYears: Number(parsed.sessionInfo?.durationYears) || 1,
            sessionStartYear: Number(parsed.sessionInfo?.sessionStartYear) || 0,
            sessionEndYear: Number(parsed.sessionInfo?.sessionEndYear) || 0,
          }
        };
        setFormData(hydrated);
        lastSavedData.current = JSON.stringify(hydrated);

        const persistedPhoto =
          hydrated.profilePhotoUrl && !hydrated.profilePhotoUrl.startsWith('blob:')
            ? hydrated.profilePhotoUrl
            : '';
        if (persistedPhoto) {
          setProfilePhotoUrl(persistedPhoto);
          setFinalImageUrl(persistedPhoto);
        }

        const persistedReceipt =
          hydrated.paymentInfo?.paymentEvidenceUrl && !hydrated.paymentInfo.paymentEvidenceUrl.startsWith('blob:')
            ? hydrated.paymentInfo.paymentEvidenceUrl
            : '';
        if (persistedReceipt) {
          setReceiptPreview(persistedReceipt);
        }
      }
    } catch (error) {
      console.error('❌ [Apply Form] Error hydrating draft from localStorage:', error);
    } finally {
      setDraftHydrated(true);
    }
  }, []);

  useEffect(() => {
    if (!draftHydrated) return;
    const dataString = JSON.stringify(formData);
    // Only save if data actually changed
    if (dataString !== lastSavedData.current) {
      storage.save(formData);
      lastSavedData.current = dataString;
    }
  }, [formData, storage, draftHydrated]);

  // Mobile detection
  useEffect(() => {
    setIsMobile(isMobileDevice());
  }, []);


  const [isSubmitted, setIsSubmitted] = useState(false);

  // Warn before tab close when un-uploaded files or active submission would be lost
  useUnsavedChangesWarning(!isSubmitted && Boolean(profilePhotoFile || receiptFile || submitting));
  const [existingApplication, setExistingApplication] = useState<any>(null);
  const [rejectedNotice, setRejectedNotice] = useState<{ reason: string; rejectedAt?: string | null } | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshCooldown, setRefreshCooldown] = useState(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (refreshCooldown <= 0) return;
    const timer = setInterval(() => {
      setRefreshCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [refreshCooldown]);

  const handleRefreshStatus = async () => {
    if (!currentUser || isRefreshing || refreshCooldown > 0) return;
    setIsRefreshing(true);
    const startedAt = Date.now();
    const MIN_REFRESH_DURATION_MS = 5000;
    let shouldRedirectToStudent = false;
    let nextState: ApplicationState | null = null;
    let released = false;

    const finishRefresh = () => {
      if (released) return;
      released = true;
      clearTimeout(hardStopTimer);
      if (shouldRedirectToStudent) {
        try {
          localStorage.removeItem('applicationState');
          localStorage.removeItem('adtu_bus_needs_app');
          localStorage.removeItem(PENDING_APP_HINT_KEY);
          localStorage.setItem('adtu_bus_session_hint', 'student');
        } catch {
          // ignore storage errors
        }
        window.location.replace('/student');
        return;
      }
      if (!isMountedRef.current) return;
      if (nextState) {
        setApplicationState(nextState);
      }
      setRefreshCooldown(25);
      setIsRefreshing(false);
    };

    // Hard safety net: never leave the card stuck in refreshing state
    const hardStopTimer = setTimeout(finishRefresh, 9000);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      let tokenTimer: ReturnType<typeof setTimeout> | undefined;
      const token = await Promise.race([
        getSafeIdToken(currentUser),
        new Promise<string>((_, reject) => {
          tokenTimer = setTimeout(() => reject(new Error('Token lookup timed out')), 4500);
        }),
      ]).finally(() => {
        if (tokenTimer) clearTimeout(tokenTimer);
      });

      const response = await fetch('/api/applications/check', {
        headers: {
          'Authorization': `Bearer ${token}`
        },
        cache: 'no-store',
        signal: controller.signal,
      });
      if (response.ok) {
        const data = await response.json();
        if (data.authenticated === true) {
          if (data.isActiveStudent || data.state === 'approved') {
            shouldRedirectToStudent = true;
            // Redirect immediately on approval instead of forcing a 5s wait
            finishRefresh();
            return;
          } else if (data.hasApplication && data.state) {
            nextState = data.state as ApplicationState;
            if (SUBMITTED_APP_STATES.includes(data.state)) {
              localStorage.setItem('applicationState', data.state);
              localStorage.setItem(PENDING_APP_HINT_KEY, '1');
            }
          }
        }
      }
    } catch (error) {
      console.error('Error refreshing status:', error);
    } finally {
      clearTimeout(timer);
      const elapsed = Date.now() - startedAt;
      if (elapsed < MIN_REFRESH_DURATION_MS && !released) {
        await new Promise((resolve) => setTimeout(resolve, MIN_REFRESH_DURATION_MS - elapsed));
      }
      finishRefresh();
    }
  };

  // Persistence for application state and verification state
  useEffect(() => {
    if (applicationState !== 'noDoc') {
      localStorage.setItem('applicationState', applicationState);
    }
  }, [applicationState]);



  // Bus capacity check state
  const [capacityCheckResult, setCapacityCheckResult] = useState<CapacityCheckResult | null>(null);
  const [checkingCapacity, setCheckingCapacity] = useState(false);
  const [showCapacityWarning, setShowCapacityWarning] = useState(false);





  // Cleanup function - CRITICAL for mobile
  useEffect(() => {
    return () => {
      if (debouncedAutoSave.current) {
        clearTimeout(debouncedAutoSave.current);
        debouncedAutoSave.current = null;
      }
    };
  }, []);

  // Step validation logic used by the always-mounted steppers.
  const completedSteps = useMemo(() => ({
    1: !!(formData.fullName && formData.gender && formData.dob &&
      formData.phoneNumber && formData.parentName && formData.parentPhone &&
      formData.address && (finalImageUrl || profilePhotoUrl)),
    2: !!(formData.faculty && formData.department && formData.semester && formData.enrollmentId),
    3: !!(formData.routeId && formData.stop_name && formData.shift),
    4: paymentCompleted || Boolean(
      formData.paymentInfo?.paymentMode === 'online' && formData.paymentInfo?.razorpayPaymentId
    ) || Boolean(
      formData.paymentInfo?.paymentMode === 'offline' &&
      (receiptPreview || formData.paymentInfo?.paymentEvidenceUrl)
    ),
  }), [
    formData.fullName,
    formData.gender,
    formData.dob,
    formData.phoneNumber,
    formData.parentName,
    formData.parentPhone,
    formData.address,
    formData.faculty,
    formData.department,
    formData.semester,
    formData.enrollmentId,
    formData.routeId,
    formData.stop_name,
    formData.shift,
    formData.paymentInfo?.paymentMode,
    formData.paymentInfo?.razorpayPaymentId,
    formData.paymentInfo?.paymentEvidenceUrl,
    receiptPreview,
    finalImageUrl,
    profilePhotoUrl,
    paymentCompleted,
  ]);

  const [visitedSteps, setVisitedSteps] = useState<number[]>([1]);
  const initializedUidRef = useRef<string | null>(null);

  useEffect(() => {
    setVisitedSteps(prev => {
      const nextVisited = [...prev];
      for (let i = 1; i <= currentStep; i++) {
        if (!nextVisited.includes(i)) {
          nextVisited.push(i);
        }
      }
      return nextVisited;
    });
  }, [currentStep]);


  // If AuthContext already confirmed a pending application, switch immediately to
  // the Application Received view without waiting for /api/applications/check.
  useEffect(() => {
    if (hasPendingApp) {
      setIsSubmitted(true);
      setStatusResolved(true);
      setLoadingResources(false);
    }
  }, [hasPendingApp]);

  // Auth check & redirection effect (stable dependencies)
  useEffect(() => {
    if (!loading && !currentUser) {
      router.replace('/login');
      return;
    }

    if (userData && userData.role) {
      router.replace(`/${userData.role}`);
      return;
    }

    // Stamp the lightweight applicant hint ONLY when auth confirmed the user
    // needs to apply or has a pending application (never on transient null userData).
    if (currentUser && !userData?.role && !isSubmitted && (needsApplication || hasPendingApp)) {
      try {
        localStorage.setItem('adtu_bus_needs_app', '1');
        localStorage.setItem('adtu_bus_session_hint', 'apply');
      } catch {}
    }
  }, [loading, currentUser, userData, router, isSubmitted, needsApplication, hasPendingApp]);

  // Safety net: never leave the page stuck on the status-checking skeleton
  // even if Firebase Auth / IndexedDB or getIdToken stalls after pull-to-refresh.
  useEffect(() => {
    if (statusResolved || isSubmitted) return;
    const timer = setTimeout(() => {
      setStatusResolved(true);
    }, 1800);
    return () => clearTimeout(timer);
  }, [statusResolved, isSubmitted]);

  // Form initialization effect (parallelized for fast load, guaranteed once per user uid)
  useEffect(() => {
    const checkExistingApplication = async () => {
      if (!currentUser || loading || userData?.role || initializedUidRef.current === currentUser.uid) return;
      initializedUidRef.current = currentUser.uid;

      const localStateBeforeCheck = (() => {
        try { return localStorage.getItem('applicationState'); } catch { return null; }
      })();
      const likelySubmitted = Boolean(
        hasPendingApp || (localStateBeforeCheck && SUBMITTED_APP_STATES.includes(localStateBeforeCheck))
      );

      // Only kick off heavy form resources (routes, buses, academic policy) immediately
      // when the user is NOT already in a submitted state.
      let resourcesPromise: Promise<void> | null = likelySubmitted ? null : loadResources();
      let isAlreadySubmitted = false;

      const checkController = new AbortController();
      const checkTimer = setTimeout(() => checkController.abort(), 8000);
      try {
        let tokenTimer: ReturnType<typeof setTimeout> | undefined;
        const token = await Promise.race([
          getSafeIdToken(currentUser),
          new Promise<string>((_, reject) => {
            tokenTimer = setTimeout(() => reject(new Error('Token lookup timed out')), 5000);
          }),
        ]).finally(() => {
          if (tokenTimer) clearTimeout(tokenTimer);
        });

        // When not already submitted, fetch check & my-application in PARALLEL (eliminates sequential roundtrip)
        const [response, draftPromiseResult] = await Promise.all([
          fetch('/api/applications/check', {
            headers: { 'Authorization': `Bearer ${token}` },
            cache: 'no-store',
            signal: checkController.signal,
          }),
          likelySubmitted ? Promise.resolve(null) : loadDraftOrExisting(token),
        ]);
        void draftPromiseResult;

        if (response.ok) {
          const data = await response.json();
          // Only trust server answers when authentication actually succeeded.
          // Never wipe local submitted state on an unauthenticated or failed check.
          if (data.authenticated === true) {
            if (data.isActiveStudent || data.state === 'approved') {
              localStorage.removeItem('applicationState');
              localStorage.removeItem(PENDING_APP_HINT_KEY);
              localStorage.removeItem('applicationDraft');
              storage.clear();
              router.replace('/student');
              return;
            }
            if (data.hasApplication && SUBMITTED_APP_STATES.includes(data.state)) {
              isAlreadySubmitted = true;
              setApplicationId(data.applicationId);
              setApplicationState(data.state);
              setIsSubmitted(true);
              storage.clear();
              try {
                localStorage.setItem('applicationState', data.state);
                localStorage.setItem(PENDING_APP_HINT_KEY, '1');
                localStorage.setItem('adtu_bus_session_hint', 'apply');
                localStorage.removeItem('applicationDraft');
              } catch {}
              setLoadingResources(false);
              return;
            }
            // Server positively confirmed this authenticated user has NO live submitted application
            const localState = localStorage.getItem('applicationState');
            if (localState && SUBMITTED_APP_STATES.includes(localState)) {
              localStorage.removeItem('applicationState');
              localStorage.removeItem(PENDING_APP_HINT_KEY);
              setIsSubmitted(false);
              setApplicationState('noDoc');
            }
            // If we skipped resources/draft because we thought it was submitted, load them now
            if (likelySubmitted) {
              resourcesPromise = loadResources();
              await Promise.allSettled([resourcesPromise, loadDraftOrExisting(token)]);
            }
          }
        }
      } catch (error) {
        console.error('Error checking existing application:', error);
      } finally {
        clearTimeout(checkTimer);
        setStatusResolved(true);
      }

      if (!isAlreadySubmitted && resourcesPromise) {
        await resourcesPromise;
      }
    };

    checkExistingApplication();
  }, [loading, currentUser, userData, hasPendingApp, router, storage]);



  const loadResources = async () => {
    try {
      // Load routes, buses and published cycle policies in parallel.
      const [routesData, busesData, deadlineRes] = await Promise.all([
        getAllRoutes(),
        getAllBuses(),
        fetch('/api/academic-policy?available=true', { cache: 'no-store' })
      ]);

      console.log('🛣️ Loaded routes:', routesData);
      setRoutes(routesData);
      setBuses(busesData);

      if (deadlineRes.ok) {
        const deadlineData = await deadlineRes.json();
        const rawCycles = Array.isArray(deadlineData.cycles) ? deadlineData.cycles : [];
        const currentCycleYear = Number(deadlineData.currentCycleStartYear);
        // Exclude already-expired past cycles from fresh applicant selection so new students
        // cannot accidentally pay for an expired session.
        const cycles = Number.isInteger(currentCycleYear)
          ? rawCycles.filter((cycle: any) => Number(cycle.cycleStartYear) >= currentCycleYear)
          : rawCycles;
        cyclePoliciesRef.current.clear();
        cycles.forEach((cycle: any) => {
          cyclePoliciesRef.current.set(Number(cycle.cycleStartYear), cycle.policy);
        });
        setAvailableAcademicCycles(cycles.map((cycle: any) => ({
          cycleStartYear: Number(cycle.cycleStartYear), revision: Number(cycle.revision),
        })));
        const current = cycles.find((cycle: any) => Number(cycle.cycleStartYear) === currentCycleYear);
        if (current) {
          setDeadlineConfig(current.policy);
          setFormData((previous) => {
            const selectedCycle = Number(previous.sessionInfo.sessionStartYear);
            const selectedIsAvailable = cycles.some((cycle: any) => Number(cycle.cycleStartYear) === selectedCycle);
            if (applicationId || selectedIsAvailable) return previous;
            return {
              ...previous,
              sessionInfo: {
                ...previous.sessionInfo,
                sessionStartYear: current.cycleStartYear,
                sessionEndYear: current.cycleStartYear + previous.sessionInfo.durationYears,
              },
            };
          });
        } else {
          setDeadlineConfig(null);
        }
      } else {
        setDeadlineConfig(null);
      }

    } catch (error) {
      console.error('Error loading resources:', error);
      showToast('Failed to load form resources', 'error');
    } finally {
      setLoadingResources(false);
    }
  };

  useEffect(() => {
    const cycleStartYear = Number(formData.sessionInfo.sessionStartYear);
    if (!Number.isInteger(cycleStartYear) || cycleStartYear < 2000 || cycleStartYear > 2200) {
      setBusFees(0);
      setDeadlineConfig(null);
      return;
    }
    let cancelled = false;
    const cachedPolicy = cyclePoliciesRef.current.get(cycleStartYear);
    if (cachedPolicy) {
      setDeadlineConfig(cachedPolicy);
    }
    void Promise.all([
      fetch(`/api/settings/bus-fees?cycleStartYear=${cycleStartYear}&purpose=new_registration`, { cache: 'no-store' }),
      cachedPolicy
        ? Promise.resolve(null)
        : fetch(`/api/academic-policy?cycleStartYear=${cycleStartYear}`, { cache: 'no-store' }),
    ]).then(async ([feeResponse, policyResponse]) => {
      const [feeData, policyData] = await Promise.all([
        feeResponse.ok ? feeResponse.json() : Promise.resolve(null),
        policyResponse && policyResponse.ok ? policyResponse.json() : Promise.resolve(null),
      ]);
      if (cancelled) return;
      setBusFees(typeof feeData?.amount === 'number' ? feeData.amount : 0);
      if (!cachedPolicy) {
        setDeadlineConfig(policyData?.policy || null);
      }
    }).catch((error) => {
      if (cancelled) return;
      console.error('Failed to resolve the selected cycle policy and fee:', error);
      setBusFees(0);
      setDeadlineConfig(null);
    });
    return () => { cancelled = true; };
  }, [formData.sessionInfo.sessionStartYear]);

  const loadDraftOrExisting = async (preFetchedToken?: string) => {
    try {
      // Check for existing application in database
      const token = preFetchedToken || await currentUser?.getIdToken();
      if (!token) return;
      const response = await fetch('/api/applications/my-application', {
        headers: { 'Authorization': `Bearer ${token}` }
      });

      if (response.ok) {
        const data = await response.json();
        if (data.application) {
          console.log('“‹ Loading existing application from database');
          setApplicationId(data.application.applicationId);
          setApplicationState(data.application.state);

          if (data.application.state !== 'noDoc') {
            const loaded = { ...data.application.formData };
            if (!loaded.age && loaded.dob) {
              const dobDate = new Date(loaded.dob);
              if (!Number.isNaN(dobDate.getTime())) {
                const diffMs = Date.now() - dobDate.getTime();
                const computedAge = Math.floor(diffMs / (365.25 * 24 * 60 * 60 * 1000));
                if (computedAge > 0 && computedAge < 120) {
                  loaded.age = String(computedAge);
                }
              }
            }
            setFormData(loaded);
            setReceiptPreview(loaded.paymentInfo?.paymentEvidenceUrl || '');
            setReceiptFile(null);
            setProfilePhotoUrl(loaded.profilePhotoUrl || '');
            setFinalImageUrl(loaded.profilePhotoUrl || null);



            if (data.application.state === 'verified' || data.application.state === 'submitted') {
              return;
            }
          }
        } else if (data.rejectedApplication?.formData) {
          const isExplicitReapply =
            typeof window !== 'undefined' &&
            new URLSearchParams(window.location.search).get('reapply') === 'true';

          let hasActiveLocalDraft = false;
          try {
            const rawDraft = localStorage.getItem('applicationDraft');
            if (rawDraft) {
              const parsed = JSON.parse(rawDraft);
              hasActiveLocalDraft = Boolean(parsed?.fullName || parsed?.enrollmentId || parsed?.phoneNumber);
            }
          } catch {
            hasActiveLocalDraft = false;
          }

          if (isExplicitReapply || !hasActiveLocalDraft) {
            const base = getInitialFormData();
            const raw = data.rejectedApplication.formData;
            const rawPi = raw.paymentInfo && typeof raw.paymentInfo === 'object' ? raw.paymentInfo : {};
            const rawMode = String(rawPi.paymentMode || raw.paymentMode || '').toLowerCase();
            const rawRazorpayId = String(rawPi.razorpayPaymentId || raw.razorpayPaymentId || '').trim();
            const isOnlineRestored = rawMode === 'online' && Boolean(rawRazorpayId);
            const restoredOfflineRef = String(rawPi.paymentReference || raw.transactionId || '').trim();
            const restoredPaidAt = rawPi.paidAt || raw.paidAt || '';

            const merged: ApplicationFormData = {
              ...base,
              ...raw,
              profilePhotoUrl: '',
              sessionInfo: {
                ...base.sessionInfo,
                ...(raw.sessionInfo || {}),
              },
              paymentInfo: isOnlineRestored
                ? {
                    ...base.paymentInfo,
                    ...rawPi,
                    paymentMode: 'online',
                    razorpayPaymentId: rawRazorpayId,
                    razorpayOrderId: rawPi.razorpayOrderId || raw.razorpayOrderId || '',
                    paymentEvidenceProvided: true,
                    paymentEvidenceUrl: '',
                    paymentStatus: rawPi.paymentStatus || 'paid',
                  }
                : {
                    ...base.paymentInfo,
                    paymentMode: (rawMode === 'offline' ? 'offline' : '') as any,
                    amountPaid: 0,
                    paymentEvidenceProvided: false,
                    paymentReference: restoredOfflineRef,
                    paymentEvidenceUrl: '',
                    ...(restoredPaidAt ? { paidAt: restoredPaidAt } : {}),
                  },
              declarationAccepted: false,
            };

            if (!merged.age && merged.dob) {
              const dobDate = new Date(merged.dob);
              if (!Number.isNaN(dobDate.getTime())) {
                const diffMs = Date.now() - dobDate.getTime();
                const computedAge = Math.floor(diffMs / (365.25 * 24 * 60 * 60 * 1000));
                if (computedAge > 0 && computedAge < 120) {
                  merged.age = String(computedAge);
                }
              }
            }

            setFormData(merged);
            setReceiptPreview('');
            setReceiptFile(null);
            setProfilePhotoUrl('');
            setFinalImageUrl(null);
            setProfilePhotoFile(null);

            if (isOnlineRestored) {
              setUseOnlinePayment(true);
              setPaymentCompleted(true);
              setApplicationState('verified');
              setPaymentDetails({
                razorpayPaymentId: rawRazorpayId,
                razorpayOrderId: rawPi.razorpayOrderId || raw.razorpayOrderId || '',
                amount: rawPi.amountPaid || raw.totalFee || 0,
                paymentStatus: rawPi.paymentStatus || 'paid',
                paymentMethod: rawPi.paymentMethod || 'online',
                paymentTime: rawPi.paymentTime || '',
              });
            } else {
              setUseOnlinePayment(false);
              setPaymentCompleted(false);
              setPaymentDetails(null);
            }
            storage.save(merged);
            showToast('Previous application details have been pre-filled. Please review and update before re-applying.', 'info');
          }

          setRejectedNotice({
            reason: data.rejectedApplication.reason || 'Please review your details and submit again.',
            rejectedAt: data.rejectedApplication.rejectedAt || null,
          });
        }
      }
    } catch (error) {
      console.error('Error loading application:', error);
    }
  };

  // Optimized input change handler - immediate update, no batching
  const handleInputChange = useCallback((field: string, value: any) => {
    setFormData(prev => {
      const updated = { ...prev };
      const keys = field.split('.');
      let current: any = updated;

      for (let i = 0; i < keys.length - 1; i++) {
        current = current[keys[i]];
      }
      current[keys[keys.length - 1]] = value;

      return updated;
    });
  }, []);

  const handleFacultySelect = useCallback((faculty: string) => {
    setFormData(prev => ({ ...prev, faculty }));
    setFacultySelected(true);
  }, []);

  const handleDepartmentSelect = useCallback((department: string) => {
    setFormData(prev => ({ ...prev, department }));
  }, []);

  const handleProfileImageUpdate = async (newImageUrl: string, file?: File) => {
    setProfilePhotoUrl(newImageUrl);
    setFinalImageUrl(newImageUrl);

    if (file) {
      setProfilePhotoFile(file);
    } else {
      setProfilePhotoFile(null);
    }

    setFormData(prev => {
      const next = { ...prev, profilePhotoUrl: newImageUrl };
      if (typeof window !== 'undefined' && newImageUrl && !newImageUrl.startsWith('blob:')) {
        try {
          storage.save(next);
        } catch {
          // ignore localStorage write errors
        }
      }
      return next;
    });
  };

  const handleImageRemove = () => {
    // Clean up the object URL to prevent memory leaks
    revokeBlobUrl(profilePhotoUrl);
    setProfilePhotoUrl('');
    setFinalImageUrl(null);
    setProfilePhotoFile(null);
    setImagePosition({ x: 0, y: 0, scale: 1 });
    setFormData(prev => ({ ...prev, profilePhotoUrl: '' }));
  };

  const handleRefChange = useCallback((field: string, value: any) => {
    setFormData(prev => {
      const updated = { ...prev };
      const keys = field.split('.');
      let current: any = updated;

      for (let i = 0; i < keys.length - 1; i++) {
        current = current[keys[i]];
      }
      current[keys[keys.length - 1]] = value;

      return updated;
    });
  }, []);

  const handleReceiptUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Validate file
    if (file.size > 5 * 1024 * 1024) {
      showToast('File size must be less than 5MB', 'error');
      return;
    }

    if (!file.type.startsWith('image/')) {
      showToast('Please upload an image file', 'error');
      return;
    }

    // Clean up previous object URL if it exists
    revokeBlobUrl(receiptPreview);

    try {
      // Mobile optimization: Compress image if on mobile device
      let processedFile = file;
      if (isMobileDevice() && file.size > 1 * 1024 * 1024) { // 1MB threshold for mobile
        console.log('“± Mobile device detected, compressing image...');
        showToast('Optimizing image for mobile...', 'info');
        processedFile = await compressImageForMobile(file, 2);
        console.log(`“± Image compressed: ${(file.size / 1024 / 1024).toFixed(2)}MB  ${(processedFile.size / 1024 / 1024).toFixed(2)}MB`);
      }

      // Create local preview URL
      const previewUrl = URL.createObjectURL(processedFile);

      // Store file and preview
      setReceiptFile(processedFile);
      setReceiptPreview(previewUrl);
      setFormData(prev => ({
        ...prev,
        paymentInfo: { ...prev.paymentInfo, paymentEvidenceProvided: true }
      }));

      showToast('Receipt selected successfully', 'success');
    } catch (error) {
      console.error('Error processing receipt:', error);
      showToast('Error processing image. Please try again.', 'error');
    }
  };

  const handleSessionDurationChange = (duration: string) => {
    const durationNum = 1;
    const startYear = formData.sessionInfo.sessionStartYear;
    const endYear = startYear + durationNum;

    setFormData(prev => ({
      ...prev,
      sessionInfo: {
        ...prev.sessionInfo,
        durationYears: durationNum,
        sessionEndYear: endYear,
        feeEstimate: calculateTotalFee(durationNum, prev.shift)
      }
    }));

    // Also update the amount to be paid
    const newFee = calculateTotalFee(durationNum, formData.shift);
    setFormData(prev => ({
      ...prev,
      paymentInfo: { ...prev.paymentInfo, amountPaid: newFee }
    }));
  };

  const calculateTotalFee = (duration?: number, shift?: string) => {
    const dur = duration || formData.sessionInfo.durationYears;
    if (dur === 0) return 0; // No fee if no duration selected
    const shiftMultiplier = 1; // All shifts have the same fee now
    return busFees * dur * shiftMultiplier;
  };

  // Optimized fee sync effect with memoization to prevent excessive re-renders
  const previousFeeRef = useRef({ estimate: 0, paid: 0 });

  useEffect(() => {
    // Always calculate fee when busFees is available and durationYears is set (including 1)
    if (busFees > 0 && formData.sessionInfo.durationYears > 0) {
      const newFee = calculateTotalFee(formData.sessionInfo.durationYears, formData.shift);

      // Only update if changed to avoid loops and excessive re-renders
      if (newFee !== previousFeeRef.current.estimate || newFee !== previousFeeRef.current.paid) {
        console.log(`° Syncing fee: ${newFee} (was Est: ${previousFeeRef.current.estimate}, Paid: ${previousFeeRef.current.paid})`);

        previousFeeRef.current = { estimate: newFee, paid: newFee };

        setFormData(prev => ({
          ...prev,
          sessionInfo: {
            ...prev.sessionInfo,
            feeEstimate: newFee
          },
          paymentInfo: {
            ...prev.paymentInfo,
            amountPaid: newFee
          }
        }));
      }
    }
  }, [busFees, formData.sessionInfo.durationYears, formData.shift]);

  // Sync validUntil dynamically from academic calendar system config
  useEffect(() => {
    if (deadlineConfig && formData.sessionInfo.sessionStartYear && formData.sessionInfo.durationYears) {
      const dates = calculateSessionDates(
        formData.sessionInfo.sessionStartYear,
        formData.sessionInfo.durationYears,
        deadlineConfig
      );
      if (formData.sessionInfo.validUntil !== dates.validUntil) {
        setFormData(prev => ({
          ...prev,
          sessionInfo: {
            ...prev.sessionInfo,
            validUntil: dates.validUntil
          }
        }));
      }
    }
  }, [deadlineConfig, formData.sessionInfo.sessionStartYear, formData.sessionInfo.durationYears, formData.sessionInfo.validUntil]);

  const validateForm = useCallback(() => {
    // Personal Information validation
    if (!formData.fullName || !formData.phoneNumber || !formData.enrollmentId) {
      showToast('Please fill all required personal details', 'error');
      return false;
    }
    if (!formData.gender || !formData.dob || !formData.age) {
      showToast('Please fill all personal information fields', 'error');
      return false;
    }

    // Academic Information validation
    if (!formData.faculty || !formData.department || !formData.semester) {
      showToast('Please fill all academic information', 'error');
      return false;
    }

    // Contact Information validation
    if (!formData.address || !formData.parentName || !formData.parentPhone) {
      showToast('Please fill all contact information', 'error');
      return false;
    }

    // Medical Information validation
    if (!formData.bloodGroup) {
      showToast('Please select blood group', 'error');
      return false;
    }

    // Service Selection validation
    if (!formData.shift) {
      showToast('Please select a shift', 'error');
      return false;
    }
    if (!formData.routeId) {
      showToast('Please select a route', 'error');
      return false;
    }
    if (!formData.busId || !formData.busAssigned) {
      showToast('Please select a bus', 'error');
      return false;
    }
    if (!formData.stop_name) {
      showToast('Please select a pickup point / stop', 'error');
      return false;
    }

    // Session Duration validation
    if (!formData.sessionInfo.durationYears || formData.sessionInfo.durationYears === 0) {
      showToast('Please select session duration', 'error');
      return false;
    }

    // Profile Photo validation
    // Robust check: Check nested formData, standalone state, AND the raw file object
    const hasPhoto = formData.profilePhotoUrl || profilePhotoUrl || profilePhotoFile;
    if (!hasPhoto) {
      showToast('Please upload a profile photo', 'error');
      return false;
    }

    return true;
  }, [formData, profilePhotoUrl, profilePhotoFile, showToast]);

  const checkFormCompletion = useCallback(() => {
    // Personal Information
    if (!formData.fullName || !formData.phoneNumber || !formData.enrollmentId) return false;
    if (!formData.gender || !formData.dob || !formData.age) return false;

    // Academic Information
    if (!formData.faculty || !formData.department || !formData.semester) return false;

    // Contact Information
    if (!formData.address || !formData.parentName || !formData.parentPhone) return false;

    // Medical Information
    if (!formData.bloodGroup) return false;

    // Service Selection
    if (!formData.shift) return false;
    if (!formData.routeId) return false;
    if (!formData.busId) return false;
    if (!formData.stop_name) return false;

    // Session Duration
    if (!formData.sessionInfo.durationYears || formData.sessionInfo.durationYears === 0) return false;

    // Profile Photo
    if (!formData.profilePhotoUrl && !profilePhotoUrl && !profilePhotoFile) return false;

    return true;
  }, [formData, profilePhotoUrl, profilePhotoFile]);

  const handleSaveDraft = async () => {
    setSaving(true);
    try {
      await new Promise(resolve => setTimeout(resolve, 800));

      const hasData = formData.fullName || formData.phoneNumber || formData.enrollmentId || formData.faculty;
      if (hasData) {
        showToast('œ… Draft auto-saved successfully!', 'success');
      } else {
        showToast('“  No data to save yet.', 'info');
      }
    } catch (error) {
      console.error('Error in save draft animation:', error);
      showToast('Draft save animation failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  const [showClearPaymentConfirm, setShowClearPaymentConfirm] = useState(false);
  const [clearPaymentCountdown, setClearPaymentCountdown] = useState(7);
  const countdownIntervalRef = useRef<NodeJS.Timeout | null>(null);

  const handleClearStep = (stepNum: number) => {
    // Reset declaration status on any clear
    setDeclarationAgreed(false);

    // Reset application state to draft since form details are being cleared
    setApplicationState('draft');
    localStorage.setItem('applicationState', 'draft');

    // Remove verification flags if NOT a completed online payment
    const isOnlinePaymentCompleted = paymentCompleted && formData.paymentInfo?.paymentMode === 'online';
    if (!isOnlinePaymentCompleted) {
      localStorage.removeItem('verificationCompleted');
      localStorage.removeItem('backup_verification_state');
      localStorage.removeItem('verificationCompletedAt');
    }

    switch (stepNum) {
      case 1:
        setFormData(prev => ({
          ...prev,
          declarationAccepted: false,
          parentalConsentAccepted: false,
          fullName: '',
          gender: '',
          dob: '',
          age: '',
          profilePhotoUrl: '',
          bloodGroup: '',
          phoneNumber: '',
          alternatePhone: '',
          parentName: '',
          parentPhone: '',
          address: ''
        }));
        setProfilePhotoUrl('');
        setFinalImageUrl(null);
        setProfilePhotoFile(null);
        showToast('Step 1 (Personal Information) cleared.', 'info');
        break;

      case 2:
        setFormData(prev => ({
          ...prev,
          declarationAccepted: false,
          faculty: '',
          department: '',
          semester: '',
          enrollmentId: ''
        }));
        setFacultySelected(false);
        showToast('Step 2 (Academic Information) cleared.', 'info');
        break;

      case 3:
        setFormData(prev => ({
          ...prev,
          declarationAccepted: false,
          routeId: '',
          stop_name: '',
          busId: '',
          busAssigned: '',
          shift: ''
        }));
        showToast('Step 3 (Bus Information) cleared.', 'info');
        break;

      case 4:
        if (isOnlinePaymentCompleted) {
          setClearPaymentCountdown(7);
          setShowClearPaymentConfirm(true);

          if (countdownIntervalRef.current) {
            clearInterval(countdownIntervalRef.current);
          }

          countdownIntervalRef.current = setInterval(() => {
            setClearPaymentCountdown(prev => {
              if (prev <= 1) {
                if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
                return 0;
              }
              return prev - 1;
            });
          }, 1000);
        } else {
          setPaymentCompleted(false);
          setPaymentDetails(null);
          setUseOnlinePayment(false);
          setReceiptPreview('');
          setReceiptFile(null);
          setPaymentResetKey(prev => prev + 1);

          // Clear all payment/verification related localStorage keys for offline clear
          localStorage.removeItem('verificationCompleted');
          localStorage.removeItem('backup_verification_state');
          localStorage.removeItem('verificationCompletedAt');
          if (currentUser?.uid) {
            localStorage.removeItem(`payment_receipt_${currentUser.uid}_new_registration`);
            clearPaymentSession(currentUser.uid, 'new_registration');
          }

          const keysToRemove: string[] = [];
          for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && (key.toLowerCase().includes('payment') || key.toLowerCase().includes('verification'))) {
              if (key !== 'paymentSessions') {
                keysToRemove.push(key);
              }
            }
          }
          keysToRemove.forEach(key => localStorage.removeItem(key));

          setFormData(prev => ({
            ...prev,
            declarationAccepted: false,
            paymentInfo: {
              paymentMode: 'offline',
              amountPaid: 0,
              paymentEvidenceProvided: false,
              paymentReference: '',
              paymentEvidenceUrl: ''
            }
          }));
          showToast('Step 4 (Payment Information) cleared.', 'info');
        }
        break;
    }
  };

  const performClearPayment = () => {
    setPaymentCompleted(false);
    setPaymentDetails(null);
    setUseOnlinePayment(false);
    setReceiptPreview('');
    setReceiptFile(null);
    setDeclarationAgreed(false);
    setPaymentResetKey(prev => prev + 1);

    setFormData(prev => ({
      ...prev,
      declarationAccepted: false,
      paymentInfo: {
        paymentMode: 'offline',
        amountPaid: 0,
        paymentEvidenceProvided: false,
        paymentReference: '',
        paymentEvidenceUrl: ''
      }
    }));

    localStorage.removeItem('verificationCompleted');
    localStorage.removeItem('applicationState');
    localStorage.removeItem('backup_verification_state');
    localStorage.removeItem('verificationCompletedAt');

    if (currentUser?.uid) {
      localStorage.removeItem(`payment_receipt_${currentUser.uid}_new_registration`);
      clearPaymentSession(currentUser.uid, 'new_registration');
    }

    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && (key.toLowerCase().includes('payment') || key.toLowerCase().includes('verification'))) {
        if (key !== 'paymentSessions') {
          keysToRemove.push(key);
        }
      }
    }
    keysToRemove.forEach(key => localStorage.removeItem(key));

    setApplicationState('draft');
    setShowClearPaymentConfirm(false);
    showToast('Online payment information cleared successfully.', 'success');
  };

  useEffect(() => {
    return () => {
      if (countdownIntervalRef.current) {
        clearInterval(countdownIntervalRef.current);
      }
    };
  }, []);

  const [showDeletePaymentDialog, setShowDeletePaymentDialog] = useState(false);

  const performFullReset = () => {
    // Clear form data
    setFormData({
      fullName: '',
      email: currentUser?.email || '',
      phoneNumber: '',
      alternatePhone: '',
      enrollmentId: '',
      gender: '',
      dob: '',
      age: '',
      profilePhotoUrl: '',
      faculty: '',
      department: '',
      semester: '',
      address: '',
      parentName: '',
      parentPhone: '',
      bloodGroup: '',
      routeId: '',
      stop_name: '',
      busId: '',
      busAssigned: '',
      shift: 'Morning',
      sessionInfo: {
        sessionStartYear: 0,
        durationYears: 1,
        sessionEndYear: 0,
        feeEstimate: 0
      },
      paymentInfo: {
        paymentMode: 'offline',
        amountPaid: 0,
        paymentEvidenceProvided: false,
        paymentEvidenceUrl: '',
        paymentReference: ''
      },
      declarationAccepted: false,
      parentalConsentAccepted: false
    });

    // Clear all related state
    setPreviewUrl('');
    setFinalImageUrl(null);
    setImagePosition({ x: 0, y: 0, scale: 1 });
    setProfilePhotoFile(null);
    setProfilePhotoUrl('');
    setApplicationId('');
    setFacultySelected(false);
    setDeclarationAgreed(false);
    setPaymentCompleted(false);
    setPaymentDetails(null);
    setUseOnlinePayment(false);
    setReceiptPreview('');
    setReceiptFile(null);
    setPaymentResetKey(prev => prev + 1);

    localStorage.removeItem('applicationDraft');
    localStorage.removeItem('receiptPreview');
    localStorage.removeItem('profilePhotoPreview');

    // CRITICAL FIX: Never delete payment sessions on form reset
    // localStorage.removeItem('paymentSessions');
    // localStorage.removeItem('currentPaymentSession');

    if (currentUser?.uid) {
      localStorage.removeItem(`payment_receipt_${currentUser.uid}_new_registration`);
    }

    showToast('Form reset successfully', 'success');
    setShowDeletePaymentDialog(false);
  };

  const handleResetForm = () => {
    // Check if online payment is active/completed
    const isOnlinePaymentActive = paymentCompleted && formData.paymentInfo?.paymentMode === 'online';

    if (isOnlinePaymentActive) {
      // If payment exists, execute Partial Reset (preserve payment) regardless of dirty state
      const currentPaymentInfo = { ...formData.paymentInfo };

      setFormData({
        fullName: '',
        email: currentUser?.email || '',
        phoneNumber: '',
        alternatePhone: '',
        enrollmentId: '',
        gender: '',
        dob: '',
        age: '',
        profilePhotoUrl: '',
        faculty: '',
        department: '',
        semester: '',
        address: '',
        parentName: '',
        parentPhone: '',
        bloodGroup: '',
        routeId: '',
        stop_name: '',
        busId: '',
        busAssigned: '',
        shift: '',
        sessionInfo: {
          sessionStartYear: 0,
          durationYears: 1,
          sessionEndYear: 0,
          feeEstimate: 0
        },
        paymentInfo: currentPaymentInfo, // Key: Preserve this!
        declarationAccepted: false,
        parentalConsentAccepted: false
      });

      // Reset most state, but KEEP payment state
      setPreviewUrl('');
      setFinalImageUrl(null);
      setImagePosition({ x: 0, y: 0, scale: 1 });
      setProfilePhotoFile(null);
      setProfilePhotoUrl('');

      // Force state to 'draft' so user can edit the form again
      setApplicationState('draft');

      setFacultySelected(false);
      setDeclarationAgreed(false);

      setReceiptPreview('');
      setReceiptFile(null);

      // Clear localStorage BUT preserve payment keys
      localStorage.removeItem('applicationDraft');
      localStorage.removeItem('formData');
      localStorage.removeItem('verificationExpiry');
      localStorage.removeItem('profilePhotoPreview');

      // Do NOT remove paymentSessions, currentPaymentSession, etc.

      showToast('Form reset successful.', 'info');
    } else {
      // Case 3: No online payment -> Full Reset
      performFullReset();
    }
  };

  const handleSubmitApplication = async () => {
    if (submitting) return;
    console.log('š€ Starting application submission...');
    console.log('“‹ Current state:', {
      applicationState,
      hasReceiptFile: !!receiptFile,
      receiptFileName: receiptFile?.name,
      hasReceiptUrl: !!formData.paymentInfo?.paymentEvidenceUrl,
      receiptUrl: formData.paymentInfo?.paymentEvidenceUrl,
      hasProfilePhotoFile: !!profilePhotoFile,
      profilePhotoFileName: profilePhotoFile?.name,
      hasProfilePhotoUrl: !!formData.profilePhotoUrl,
      paymentMode: formData.paymentInfo?.paymentMode
    });

    if (!formData.declarationAccepted) {
      showToast('Please accept the declaration first', 'error');
      return;
    }

    // DPDP Act 2023 § 9: Client preflight for minor (<18) parental consent
    if (formData.dob) {
      const birth = new Date(formData.dob);
      if (!Number.isNaN(birth.getTime())) {
        const today = new Date();
        let years = today.getFullYear() - birth.getFullYear();
        const mDiff = today.getMonth() - birth.getMonth();
        if (mDiff < 0 || (mDiff === 0 && today.getDate() < birth.getDate())) {
          years--;
        }
        if (years < 18 && !formData.parentalConsentAccepted) {
          showToast('Parent / Guardian Consent is required for applicants under 18 (DPDP Act).', 'error');
          return;
        }
      }
    }

    // CRITICAL: Re-validate form data before final submission
    // Even if verified (via online payment), we must ensure all fields are filled
    if (!validateForm()) {
      return;
    }

    setSubmitting(true);
    try {
      // First, handle profile photo upload if we have a file waiting
      // Uses priority: 1. Raw file (new upload), 2. Nested state, 3. Standalone state
      let finalProfilePhotoUrl = formData.profilePhotoUrl || profilePhotoUrl;
      let photoFileToUpload = profilePhotoFile;

      if (!photoFileToUpload && finalProfilePhotoUrl && finalProfilePhotoUrl.startsWith('data:')) {
        try {
          photoFileToUpload = dataUrlToFile(finalProfilePhotoUrl, 'profile-photo.jpg');
        } catch (err) {
          console.error('Failed to decode persisted profile photo:', err);
          showToast('Could not read your saved profile photo. Please re-select it and try again.', 'error');
          setSubmitting(false);
          return;
        }
      }

      if (photoFileToUpload) {
        // Show uploading toast - REMOVED per user request
        // const uploadToast = showToast('Uploading profile photo...', 'info');

        try {
          const uploadedUrl = await uploadImage(photoFileToUpload);
          if (uploadedUrl) {
            finalProfilePhotoUrl = uploadedUrl;
            console.log('œ… Profile photo uploaded successfully:', finalProfilePhotoUrl);
          } else {
            throw new Error('Upload returned empty URL');
          }
        } catch (uploadError) {
          console.error('Failed to upload profile photo:', uploadError);
          showToast('Failed to upload profile photo. Please try again.', 'error');
          setSubmitting(false);
          return;
        }
      }

      // Safety check: Ensure we never submit a blob/data URL (must be an uploaded Cloudinary URL)
      if (finalProfilePhotoUrl && (finalProfilePhotoUrl.startsWith('blob:') || finalProfilePhotoUrl.startsWith('data:'))) {
        console.error('Attempted to submit non-uploaded URL for profile photo');
        showToast('Profile photo upload invalid. Please re-select your photo.', 'error');
        setSubmitting(false);
        return;
      }

      const applicationData = {
        ...formData,
        profilePhotoUrl: finalProfilePhotoUrl, // Use the uploaded URL, not the blob
        paymentInfo: {
          ...formData.paymentInfo,
          // Ensure payment status matches mode
          paymentStatus: formData.paymentInfo.paymentMode === 'online' ? 'completed' : 'pending'
        }
      };
      console.log('š€ Starting application submission process...');

      // Force token refresh to ensure authentication is valid (handles case where phone screen was off)
      let token;
      try {
        console.log('”„ Refreshing auth token...');
        token = await currentUser?.getIdToken(true);
      } catch (authError) {
        console.error('Failed to refresh auth token:', authError);
        // Fallback to existing token if refresh fails
        token = await currentUser?.getIdToken();
      }

      if (!token) {
        console.error('Failed to get auth token');
        throw new Error('Authentication session expired. Please refresh the page and sign in again.');
      }
      console.log('Auth token retrieved successfully');

      // Upload receipt file if there's one (using same /api/upload as profile photo)
      let receiptUrl = formData.paymentInfo.paymentEvidenceUrl || '';
      let receiptProvided = formData.paymentInfo.paymentEvidenceProvided;

      // If receiptPreview is a persisted data URL (after refresh/reopen) and receiptFile is gone,
      // convert it to a File so we upload it normally instead of sending a giant base64 JSON body.
      let fileToUpload = receiptFile;
      if (!fileToUpload && receiptUrl.startsWith('data:')) {
        try {
          fileToUpload = dataUrlToFile(receiptUrl, 'payment-receipt.jpg');
        } catch (err) {
          console.error('Failed to decode persisted payment receipt:', err);
          showToast('Could not read your saved payment receipt. Please re-upload it and try again.', 'error');
          setSubmitting(false);
          return;
        }
      }

      if (fileToUpload) {
        console.log('“¤ Uploading receipt during form submission...');

        // Mobile optimization: Check file size and compress if needed
        if (fileToUpload.size > 2 * 1024 * 1024) { // 2MB threshold for mobile
          console.log('š ï¸  Large file detected on mobile, this might cause issues');
          showToast('Large file detected. Upload may take longer on mobile.', 'info');
        }

        const formDataUpload = new FormData();
        formDataUpload.append('file', fileToUpload);

        // Mobile-specific retry logic
        let uploadSuccess = false;
        let lastError: Error | null = null;
        const maxRetries = isMobileDevice() ? 2 : 1; // More retries on mobile

        for (let attempt = 1; attempt <= maxRetries && !uploadSuccess; attempt++) {
          try {
            console.log(`“¤ Upload attempt ${attempt}/${maxRetries}`);

            if (attempt > 1) {
              showToast(`Retrying upload (${attempt}/${maxRetries})...`, 'info');
              // Wait before retry
              await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
            }

            // Mobile-specific timeout and retry logic
            const uploadResponse = await Promise.race([
              fetch('/api/upload', {
                method: 'POST',
                headers: token ? { 'Authorization': `Bearer ${token}` } : {},
                body: formDataUpload
              }),
              new Promise((_, reject) =>
                setTimeout(() => reject(new Error('Upload timeout')), 30000) // 30 second timeout
              )
            ]) as Response;

            if (uploadResponse.ok) {
              const uploadData = await uploadResponse.json();
              receiptUrl = uploadData.url;
              receiptProvided = true; // Mark as provided when receipt is uploaded
              console.log('œ… Receipt uploaded successfully:', receiptUrl);
              uploadSuccess = true;
            } else {
              let errorMsg = `Upload failed with status ${uploadResponse.status}`;
              try {
                const errorData = await uploadResponse.json();
                if (errorData?.error) {
                  errorMsg = errorData.error;
                }
              } catch {
                // Ignore parsing error, fallback to status code
              }
              console.error(`Receipt upload failed (attempt ${attempt}):`, errorMsg);
              lastError = new Error(errorMsg);
            }
          } catch (uploadError: any) {
            console.error(`Receipt upload error (attempt ${attempt}):`, uploadError);
            lastError = uploadError;

            if (uploadError.message === 'Upload timeout') {
              lastError = new Error('Upload timed out. Please try with a smaller image or better network connection.');
            } else if (uploadError.name === 'TypeError' && uploadError.message.includes('fetch')) {
              lastError = new Error('Network error during upload. Please check your internet connection and try again.');
            }
          }
        }

        if (!uploadSuccess && lastError) {
          throw lastError;
        }
      }

      // Submit application with verification code ID (30s timeout so UI never spins forever)
      const submitController = new AbortController();
      const submitTimeoutId = setTimeout(() => submitController.abort(), 30000);
      let response: Response;
      try {
        response = await fetch('/api/applications/submit-final', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          signal: submitController.signal,
          body: JSON.stringify({
            ...(applicationId ? { applicationId } : {}),
            formData: {
              ...formData,
              sessionInfo: {
                ...formData.sessionInfo,
                durationYears: Number(formData.sessionInfo?.durationYears) || 1,
                sessionStartYear:
                  Number(formData.sessionInfo?.sessionStartYear) ||
                  availableAcademicCycles[0]?.cycleStartYear ||
                  new Date().getFullYear(),
                sessionEndYear:
                  Number(formData.sessionInfo?.sessionEndYear) ||
                  ((Number(formData.sessionInfo?.sessionStartYear) ||
                    availableAcademicCycles[0]?.cycleStartYear ||
                    new Date().getFullYear()) + (Number(formData.sessionInfo?.durationYears) || 1)),
              },
              profilePhotoUrl: finalProfilePhotoUrl,
              paymentInfo: {
                ...formData.paymentInfo,
                paymentEvidenceUrl: receiptUrl.startsWith('data:') ? '' : receiptUrl,
                paymentEvidenceProvided: receiptProvided
              }
            },
            needsCapacityReview: capacityCheckResult?.needsCapacityReview || false
          })
        });
      } catch (fetchErr: any) {
        if (fetchErr?.name === 'AbortError') {
          throw new Error('Submission timed out. Please check your connection and try again.');
        }
        throw fetchErr;
      } finally {
        clearTimeout(submitTimeoutId);
      }

      console.log('“¥ Response received from submit-final:', {
        status: response.status,
        ok: response.ok,
        statusText: response.statusText
      });

      if (response.ok) {
        const data = await response.json();
        console.log('œ… Application submission confirmed by server');

        trackEvent('student_added');
        showToast('Application submitted successfully! Waiting for approval from the Managing Team.', 'success');

        // Clean up all localStorage data related to the application
        const cleanupKeys = [
          'applicationDraft', 'applicationState',
          'receiptPreview', 'profilePhotoPreview',
          'lastFormStep', 'form_start_time'
        ];

        cleanupKeys.forEach(key => localStorage.removeItem(key));

        // Use service to safely clear current user's payment data
        if (currentUser?.uid) {
          clearPaymentSession(currentUser.uid, 'new_registration');
          localStorage.removeItem(`payment_receipt_${currentUser.uid}_new_registration`);
        }

        // Deep cleanup of dynamic keys (excluding shared payment sessions)
        // Correctly collect keys FIRST before removing to avoid indexing issues
        const keysToRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (!key) continue;

          // Skip important cross-user data
          if (key === 'paymentSessions') continue;

          // Target application, form, draft, and payment related keys
          const lowerKey = key.toLowerCase();
          if (lowerKey.includes('application') ||
            lowerKey.includes('form') ||
            lowerKey.includes('draft') ||
            lowerKey.includes('payment')) {

            // Final safety check for shared storage
            if (key !== 'paymentSessions') {
              keysToRemove.push(key);
            }
          }
        }

        // Cancel any pending debounced draft write so unmount/refresh cannot resurrect the draft
        storage.clear();

        // Final execution of key removal
        keysToRemove.forEach(key => localStorage.removeItem(key));
        console.log(`Cleared ${keysToRemove.length} application-related localStorage keys.`);

        // Clean up the object URLs if they were local previews
        if (formData.profilePhotoUrl && formData.profilePhotoUrl.startsWith('blob:')) {
          URL.revokeObjectURL(formData.profilePhotoUrl);
        }
        if (receiptPreview && receiptPreview.startsWith('blob:')) {
          URL.revokeObjectURL(receiptPreview);
        }

        // Persist submitted state immediately and switch straight to the Application Received view
        // (avoids bouncing through /apply/status -> /apply/form which flashed Step 1 on refresh).
        if (data?.applicationId) {
          setApplicationId(data.applicationId);
        }
        setApplicationState('submitted');
        setIsSubmitted(true);
        try {
          localStorage.setItem('applicationState', 'submitted');
          localStorage.setItem(PENDING_APP_HINT_KEY, '1');
          localStorage.removeItem('applicationDraft');
        } catch {}
        scrollToFormTop();
      } else {
        let errorData;
        try {
          const text = await response.text();
          try {
            errorData = JSON.parse(text);
          } catch (e) {
            console.error('Failed to parse error response as JSON:', text);
            errorData = { message: `Server error (${response.status}): ${text.substring(0, 100)}...` };
          }
        } catch (readError) {
          errorData = { message: `Critical server error (${response.status})` };
        }
        throw new Error(errorData.message || errorData.error || 'Failed to submit application');
      }
    } catch (error: any) {
      console.error('CRITICAL: Error submitting application:', error);
      console.error('Diagnostic Info:', {
        name: error.name,
        message: error.message,
        isTypeError: error instanceof TypeError,
        url: typeof window !== 'undefined' ? window.location.href : 'unknown',
        stack: error.stack
      });

      // Provide user-friendly error messages
      let errorMessage = 'Failed to submit application';

      if (error.message.includes('Cloudinary')) {
        errorMessage = 'Failed to upload payment receipt. Please check your internet connection and try again.';
      } else if (error.message.includes('profile photo')) {
        errorMessage = 'Failed to upload profile photo. Please try again or choose a different image.';
      } else if (error.message.includes('Failed to fetch')) {
        errorMessage = 'Network error. Please check your internet connection and try again.';
      } else if (error.message.includes('verification')) {
        errorMessage = error.message; // Use the specific verification error message
      } else {
        errorMessage = error.message || 'Failed to submit application. Please try again.';
      }

      showToast(errorMessage, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    // Do not revert a submitted/pending application back to 'verified' from stale localStorage flags.
    if (isSubmitted || SUBMITTED_APP_STATES.includes(applicationState)) {
      return;
    }

    console.log('CHECKING VERIFICATION STATE ON LOAD...');

    // Check for completed payment (both online and offline) and verification state
    if (currentUser) {
      console.log('Current user found, checking verification state...');

      // Log all relevant localStorage keys
      const verificationCompleted = localStorage.getItem('verificationCompleted');
      const savedApplicationState = localStorage.getItem('applicationState');
      const backupVerificationState = localStorage.getItem('backup_verification_state');
      const verificationCompletedAt = localStorage.getItem('verificationCompletedAt');

      console.log('localStorage verification data:', {
        verificationCompleted,
        savedApplicationState,
        backupVerificationState,
        verificationCompletedAt,
        allKeys: Object.keys(localStorage).filter(key =>
          key.includes('verification') || key.includes('application')
        )
      });

      // Check verification flags (do NOT return early — always sync paymentInfo from payment session!)
      if (verificationCompleted === 'true' && savedApplicationState === 'verified') {
        console.log('œ… RESTORING VERIFICATION STATE from localStorage flags');
        setApplicationState('verified');
        setPaymentCompleted(true);
      } else if (backupVerificationState) {
        try {
          const backupData = JSON.parse(backupVerificationState);
          if (backupData.verified && backupData.userId === currentUser.uid) {
            console.log('œ… RESTORING VERIFICATION STATE from backup data');
            setApplicationState('verified');
            setPaymentCompleted(true);
            localStorage.setItem('verificationCompleted', 'true');
            localStorage.setItem('applicationState', 'verified');
          }
        } catch (e) {
          console.warn('š ï¸  Failed to parse backup verification state:', e);
        }
      }

      // Always sync formData.paymentInfo from the payment session so Step 5 and submission
      // never remain stuck on a stale/default 'offline' mode after a completed online payment.
      const completedPayment = hasCompletedPayment(currentUser.uid, 'new_registration');
      const session = getCurrentPaymentSession();
      if (completedPayment || (session && session.userId === currentUser.uid && session.purpose === 'new_registration' && session.status === 'completed')) {
        setPaymentCompleted(true);
        if (session) {
          console.log('“¦ Payment session found:', session);
          // Handle online payment — sync BOTH UI state AND formData.paymentInfo
          if (session.paymentMode === 'online' && session.razorpayPaymentId) {
            setPaymentDetails({
              paymentId: session.razorpayPaymentId,
              orderId: session.razorpayOrderId,
              amount: session.amount
            });
            setUseOnlinePayment(true);
            setApplicationState('verified');
            setFormData(prev => ({
              ...prev,
              paymentInfo: {
                ...prev.paymentInfo,
                paymentMode: 'online',
                amountPaid: prev.paymentInfo?.amountPaid || session.amount || 0,
                paymentEvidenceProvided: true,
                razorpayPaymentId: session.razorpayPaymentId,
                razorpayOrderId: session.razorpayOrderId,
                paymentStatus: 'success',
                paymentTime: (prev.paymentInfo as any)?.paymentTime || session.updatedAt || session.createdAt,
              }
            }));
            console.log('œ… Restored online payment verification from localStorage');
          }
          // Handle offline payment — sync BOTH UI state AND formData.paymentInfo
          else if (session.paymentMode === 'offline' && session.offlinePaymentId) {
            setUseOnlinePayment(false);
            setApplicationState('verified');
            setFormData(prev => ({
              ...prev,
              paymentInfo: {
                ...prev.paymentInfo,
                paymentMode: 'offline',
                amountPaid: prev.paymentInfo?.amountPaid || session.amount || 0,
                paymentReference: prev.paymentInfo?.paymentReference || session.offlinePaymentId || '',
                paidAt: prev.paymentInfo?.paidAt || session.paidAt || '',
              }
            }));
            console.log('œ… Restored offline payment verification from localStorage');
          }
        } else {
          console.log('š ï¸  No payment session found despite completed payment flag');
        }
      } else {
        console.log('„¹ï¸  No completed payment found');
      }
    } else {
      console.log('⚠️ No current user found');
    }

    console.log('🔄 VERIFICATION STATE CHECK COMPLETED');
  }, [currentUser, isSubmitted, applicationState]);

  if (isSubmitted) {
    if (applicationState === 'verified_upcoming' || applicationState === 'pending_seat_allocation') {
      const isUpcoming = applicationState === 'verified_upcoming';
      const studentFirstName = (formData?.fullName || currentUser?.displayName || 'Student').trim().split(/\s+/)[0];
      return (
        <div className="min-h-screen bg-[#FFF6F3] dark:bg-[#05060e] text-slate-900 dark:text-white overflow-x-hidden transition-colors duration-200">
          <ApplyFormNavbar isSubmitted={true} />
          <div className="apply-received-container relative z-10 pt-14 flex flex-col items-center w-full">
            <div className="w-full min-h-[calc(100dvh-56px)] flex items-center justify-center px-4 py-6 sm:py-8">
              <div className="w-full max-w-[440px] mx-auto">
                <div className={`apply-received-shell ${isRefreshing ? 'is-refreshing' : ''}`}>
                <div className="apply-received-card bg-white dark:bg-[#0c0e1a] border border-slate-200 dark:border-slate-800 rounded-[2rem] p-6 sm:p-8 shadow-sm flex flex-col justify-between gap-5 overflow-hidden">
                  {/* Header */}
                  <div className="flex flex-col items-center text-center">
                    <div className="apply-received-icon-container mb-4">
                      <div className={`h-14 w-14 rounded-2xl flex items-center justify-center border shadow-sm ${
                        isUpcoming
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-500/30'
                          : 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-500/30'
                      }`}>
                        {isUpcoming ? (
                          <CheckCircle className="h-7 w-7 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Clock className="h-7 w-7 text-amber-600 dark:text-amber-400" />
                        )}
                      </div>
                    </div>

                    <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight mb-1.5">
                      {isUpcoming ? 'Application Verified' : 'Seat Queue Active'}
                    </h1>
                    <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed max-w-sm">
                      {isUpcoming
                        ? `Great news, ${studentFirstName}! Your application is approved for the upcoming session.`
                        : `Your application is approved and waiting for a seat to open up.`}
                    </p>
                  </div>

                  {/* Status Info Box */}
                  <div className={`w-full rounded-2xl p-4 border text-xs sm:text-sm leading-relaxed ${
                    isUpcoming
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800/50 text-emerald-900 dark:text-emerald-200'
                      : 'bg-amber-50/70 dark:bg-amber-950/20 border-amber-200 dark:border-amber-800/50 text-amber-900 dark:text-amber-200'
                  }`}>
                    {isUpcoming
                      ? 'Your payment is saved and verified. Transport access and your bus pass will activate automatically when the upcoming session begins.'
                      : 'Your payment remains valid. You will be assigned a seat automatically once capacity becomes available on your route.'}
                  </div>

                  {/* Progress Timeline */}
                  <div className="w-full bg-slate-50 dark:bg-[#080a13] border border-slate-200/80 dark:border-slate-900 rounded-2xl p-4">
                    <div className="flex items-center justify-between relative px-2">
                      <div className="absolute top-[15px] left-8 right-8 h-[2px] bg-slate-200 dark:bg-slate-800 z-0" />
                      <div className="absolute top-[15px] left-8 right-1/2 h-[2px] bg-emerald-500 z-0" />

                      <div className="relative z-10 flex flex-col items-start gap-1.5">
                        <div className="w-8 h-8 rounded-full bg-emerald-100 dark:bg-emerald-950/80 border-2 border-emerald-500 flex items-center justify-center">
                          <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                        </div>
                        <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 tracking-wider uppercase">Submitted</span>
                      </div>

                      <div className="relative z-10 flex flex-col items-center gap-1.5">
                        <div className="w-8 h-8 rounded-full bg-emerald-100 dark:bg-emerald-950/80 border-2 border-emerald-500 flex items-center justify-center">
                          <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                        </div>
                        <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 tracking-wider uppercase">Verified</span>
                      </div>

                      <div className="relative z-10 flex flex-col items-end gap-1.5">
                        <div className={`w-8 h-8 rounded-full border-2 flex items-center justify-center ${
                          isUpcoming
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-400 animate-pulse'
                            : 'bg-amber-50 dark:bg-amber-950/40 border-amber-400 animate-pulse'
                        }`}>
                          <div className={`w-2.5 h-2.5 rounded-full ${isUpcoming ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                        </div>
                        <span className={`text-[10px] font-bold tracking-wider uppercase ${isUpcoming ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
                          {isUpcoming ? 'Activation' : 'Seat Queue'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Refresh Status Button (matches Application Received) */}
                  <div className="flex justify-center pt-1">
                    <button
                      type="button"
                      onClick={handleRefreshStatus}
                      disabled={isRefreshing || refreshCooldown > 0}
                      className={`flex items-center gap-2 px-5 py-2.5 text-xs font-medium rounded-full border transition-all duration-200 cursor-pointer ${
                        isRefreshing
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-blue-950/40 dark:border-blue-500/40 dark:text-blue-300'
                          : refreshCooldown > 0
                          ? 'bg-slate-100 border-slate-200 text-slate-400 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-500 cursor-not-allowed'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 dark:bg-slate-900 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'
                      }`}
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                      <span>
                        {isRefreshing
                          ? 'Checking status...'
                          : refreshCooldown > 0
                          ? `Refresh in ${refreshCooldown}s`
                          : 'Refresh Status'}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
              </div>
            </div>

            {/* Embedded Contact & Support Section (below fold on scroll, matching Application Received) */}
            <div className="w-full px-4 pb-10">
              <ContactSupportSection compact />
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-screen bg-[#FFF6F3] dark:bg-[#05060e] text-slate-900 dark:text-white overflow-x-hidden transition-colors duration-200">
        <ApplyFormNavbar isSubmitted={true} />
        <div className="apply-received-container relative z-10 pt-14 flex flex-col items-center w-full">
          <div className="w-full min-h-[calc(100dvh-56px)] flex items-center justify-center px-4 py-6 sm:py-8">
            <div className="w-full max-w-[440px] mx-auto">
            <div className={`apply-received-shell ${isRefreshing ? 'is-refreshing' : ''}`}>
            <div className="apply-received-card bg-white dark:bg-[#0c0e1a] border border-slate-200 dark:border-slate-800 rounded-[2rem] p-7 sm:p-10 shadow-sm min-h-[560px] flex flex-col justify-between overflow-hidden">

              {/* Header Container */}
              <div className="flex flex-col items-center text-center pt-2">
                <div className="apply-received-icon-container mb-6">
                  <div className="apply-received-icon-box h-16 w-16 bg-emerald-50 dark:bg-[#161a30] border border-emerald-200 dark:border-emerald-500/20 rounded-2xl flex items-center justify-center shadow-sm">
                    <CheckCircle className="h-8 w-8 text-emerald-600 dark:text-emerald-400" />
                  </div>
                </div>

                <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight mb-2">
                  Application Received
                </h1>

                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed max-w-sm px-2">
                  Your registration has been securely submitted to the <span className="text-slate-900 dark:text-white font-semibold">{appName}</span> team.
                </p>
              </div>

              {/* Status Progress Timeline */}
              <div className="apply-received-timeline w-full bg-rose-50/50 dark:bg-[#080a13] border border-rose-200/60 dark:border-slate-900 rounded-2xl p-5 my-5">
                <div className="flex items-center justify-between relative px-2">
                  <div className="absolute top-[15px] left-8 right-8 h-[2px] bg-rose-200 dark:bg-slate-800 z-0"></div>
                  <div className="absolute top-[15px] left-8 right-1/2 h-[2px] bg-gradient-to-r from-emerald-500 to-rose-500 dark:to-blue-500 z-0"></div>

                  <div className="relative z-10 flex flex-col items-start gap-1.5">
                    <div className="w-8 h-8 rounded-full bg-emerald-100 dark:bg-emerald-950/80 border-2 border-emerald-500 flex items-center justify-center">
                      <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    </div>
                    <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 tracking-wider uppercase">Submitted</span>
                  </div>

                  <div className="relative z-10 flex flex-col items-center gap-1.5">
                    <div className="w-8 h-8 rounded-full bg-rose-100 dark:bg-blue-950/80 border-2 border-rose-500 dark:border-blue-500/80 flex items-center justify-center animate-pulse">
                      <div className="w-2.5 h-2.5 rounded-full bg-rose-600 dark:bg-blue-400"></div>
                    </div>
                    <span className="text-[10px] font-bold text-rose-700 dark:text-blue-300 tracking-wider uppercase">Review</span>
                  </div>

                  <div className="relative z-10 flex flex-col items-end gap-1.5">
                    <div className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#111322] border-2 border-slate-300 dark:border-slate-800 flex items-center justify-center">
                      <div className="w-2 h-2 rounded-full bg-slate-400 dark:bg-slate-700"></div>
                    </div>
                    <span className="text-[10px] font-bold text-slate-500 tracking-wider uppercase">Approved</span>
                  </div>
                </div>
              </div>

              {/* Next Steps Section */}
              <div className="apply-received-steps w-full bg-rose-50/40 dark:bg-blue-950/20 border border-rose-200/60 dark:border-blue-900/50 rounded-xl p-5 flex gap-3.5 items-start mb-5">
                <div className="p-2 bg-rose-100 dark:bg-blue-500/10 rounded-xl shrink-0 border border-rose-200 dark:border-blue-500/20 mt-0.5">
                  <Info className="w-4 h-4 text-rose-600 dark:text-blue-400" />
                </div>
                <div className="text-left">
                  <h4 className="text-[10px] font-bold text-rose-700 dark:text-blue-300 tracking-wider uppercase mb-1">Next Steps</h4>
                  <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-400 leading-relaxed">
                    Our team has received your application, and will review and verify it in the next <span className="text-slate-900 dark:text-blue-200 font-semibold">2-3 business working days</span>. Once approved, you will get access to your student dashboard.
                  </p>
                </div>
              </div>

              {/* Clickable Refresh Footer */}
              <div className="flex justify-center pb-1">
                <button
                  type="button"
                  onClick={handleRefreshStatus}
                  disabled={isRefreshing || refreshCooldown > 0}
                  className={`flex items-center gap-2 px-5 py-2.5 text-xs font-medium rounded-full border transition-all duration-200 ${
                    isRefreshing
                      ? 'bg-rose-50 border-rose-200 text-rose-700 dark:bg-blue-950/40 dark:border-blue-500/40 dark:text-blue-300'
                      : 'bg-slate-50 dark:bg-[#080a13] hover:bg-slate-100 dark:hover:bg-[#121528] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                  } ${refreshCooldown > 0 ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer active:scale-[0.98]'}`}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                  <span>
                    {isRefreshing
                      ? 'Refreshing...'
                      : refreshCooldown > 0
                        ? `Refresh in ${refreshCooldown}s`
                        : 'Refresh Status'}
                  </span>
                </button>
              </div>

            </div>
            </div>
            </div>
          </div>

          {/* Embedded Contact & Support Section */}
          <div className="w-full px-4 pb-10">
            <ContactSupportSection compact />
          </div>
        </div>
      </div>
    );
  }

  // Before localStorage hydrates (or on a fresh device with no local draft while
  // checking if the user already submitted), show a minimal neutral loader so
  // submitted users never flash Step 1 of a blank form.
  if (!draftHydrated || (!hasLocalDraft && !statusResolved)) {
    return (
      <div className="min-h-screen bg-[#FFF6F3] dark:bg-[#05060e] text-slate-900 dark:text-white overflow-x-hidden transition-colors duration-200">
        <ApplyFormNavbar />
        <div
          className="min-h-[calc(100dvh-56px)] pt-14 flex items-center justify-center px-4"
          role="status"
          aria-label="Loading"
        >
          <img
            src="/adtu-new-logo.svg"
            alt="Assam down town University"
            className="h-14 sm:h-16 w-auto animate-pulse motion-reduce:animate-none"
          />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FFF6F3] dark:bg-[#05060e] text-slate-900 dark:text-white overflow-x-hidden transition-colors duration-200">
      <ApplyFormNavbar />



      <div className="relative z-10 pt-16 sm:pt-20 pb-16 min-h-screen">
        <div className="flex flex-col md:flex-row justify-start px-4 sm:px-12 max-w-[1600px] mx-auto">
          {/* Left Sidebar - Fixed Vertical Navigation (Desktop) */}
          <div className="hidden md:flex fixed left-10 top-[calc(50%+28px)] -translate-y-1/2 w-72 flex-col gap-4 z-40">
            <div className="bg-white dark:bg-[#0c0e1a]/90 border border-slate-200 dark:border-slate-800/70 rounded-3xl p-5 shadow-xl shadow-slate-900/5 dark:shadow-black/30 [contain:layout_paint]">
              <FormStepper
                steps={STEP_LABELS}
                currentStep={currentStep}
                onStepClick={goToStep}
                vertical={true}
                completedSteps={completedSteps}
                visitedSteps={visitedSteps}
              />
            </div>
          </div>

          {/* Mobile Stepper - Horizontal */}
          <div className="w-full md:hidden mb-6">
            <div className="bg-white dark:bg-[#0c0e1a] border border-slate-200 dark:border-slate-800/60 rounded-2xl px-4 py-5 shadow-sm">
              <FormStepper
                steps={STEP_LABELS}
                currentStep={currentStep}
                onStepClick={goToStep}
                completedSteps={completedSteps}
                visitedSteps={visitedSteps}
              />
            </div>
          </div>

          {/* Right Side - Form Content */}
          <div className="flex-1 w-full max-w-4xl lg:max-w-6xl ml-0 md:ml-[300px] lg:ml-[340px] flex flex-col gap-6">
            {rejectedNotice && (
              <div
                role="status"
                aria-live="polite"
                className="relative rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-950/30 px-5 py-4 shadow-sm"
              >
                <div className="space-y-1 min-w-0 pr-8">
                  <p className="text-sm font-semibold text-rose-900 dark:text-rose-200">
                    Previous application was not approved
                  </p>
                  <p className="text-xs sm:text-sm text-rose-800 dark:text-rose-300/90 leading-relaxed">
                    <span className="font-semibold">Reason: </span>
                    {rejectedNotice.reason}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setRejectedNotice(null)}
                  aria-label="Dismiss rejection notice"
                  className="absolute top-3 right-3 rounded-lg p-1.5 text-rose-700 hover:bg-rose-100 dark:text-rose-300 dark:hover:bg-rose-900/40 transition-colors cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}
            <div className="bg-white dark:bg-[#0c0e1a] border border-slate-200 dark:border-slate-800/60 rounded-3xl shadow-sm md:shadow-lg overflow-hidden p-0 sm:p-8 flex flex-col md:min-h-[600px]">
              <div className="p-6 sm:p-2 flex-1 flex flex-col">
                {currentStep === 1 && (
                  <Step1Personal
                    formData={formData}
                    handleInputChange={handleInputChange}
                    onNext={goToNextStep}
                    currentUser={currentUser}
                    profilePhotoUrl={profilePhotoUrl}
                    finalImageUrl={finalImageUrl}
                    setShowProfileUpdateModal={(open) => {
                      setPhotoModalMode('add');
                      setShowProfileUpdateModal(open);
                    }}
                    openPhotoEditor={() => {
                      setPhotoModalMode('edit');
                      setShowProfileUpdateModal(true);
                    }}
                    handleImageRemove={handleImageRemove}
                    onClear={() => handleClearStep(1)}
                  />
                )}

                {currentStep === 2 && (
                  <Step2Academic
                    formData={formData}
                    handleInputChange={handleInputChange}
                    onNext={goToNextStep}
                    onPrev={goToPrevStep}
                    handleFacultySelect={handleFacultySelect}
                    handleDepartmentSelect={handleDepartmentSelect}
                    onClear={() => handleClearStep(2)}
                  />
                )}

                {currentStep === 3 && (
                  <Step3Bus
                    formData={formData}
                    handleInputChange={handleInputChange}
                    onNext={goToNextStep}
                    onPrev={goToPrevStep}
                    routes={routes}
                    buses={buses}
                    setCapacityCheckResult={setCapacityCheckResult}
                    handleRefChange={handleRefChange}
                    applicationState={applicationState}
                    onClear={() => handleClearStep(3)}
                  />
                )}

                {currentStep === 4 && (
                  <Step4ServicePayment
                    key={paymentResetKey}
                    formData={formData}
                    handleInputChange={handleInputChange}
                    onNext={goToNextStep}
                    onPrev={goToPrevStep}
                    currentUser={currentUser}
                    calculateTotalFee={calculateTotalFee}
                    handleSessionDurationChange={handleSessionDurationChange}
                    deadlineConfig={deadlineConfig}
                    availableAcademicCycles={availableAcademicCycles}
                    applicationState={applicationState}
                    checkFormCompletion={checkFormCompletion}
                    setPaymentCompleted={setPaymentCompleted}
                    setPaymentDetails={setPaymentDetails}
                    setUseOnlinePayment={setUseOnlinePayment}
                    setApplicationState={setApplicationState}
                    setReceiptFile={setReceiptFile}
                    setReceiptPreview={setReceiptPreview}
                    showToast={showToast}
                    onClear={() => handleClearStep(4)}
                    receiptPreview={receiptPreview}
                  />
                )}

                {currentStep === 5 && (
                  <Step5Review
                    formData={formData}
                    handleInputChange={handleInputChange}
                    onPrev={goToPrevStep}
                    onNext={() => { }}
                    applicationState={applicationState}
                    handleSubmitApplication={handleSubmitApplication}
                    declarationAgreed={declarationAgreed}
                    setDeclarationAgreed={setDeclarationAgreed}
                    validateForm={validateForm}
                    saving={saving}
                    handleSaveDraft={handleSaveDraft}
                    submitting={submitting}
                    useOnlinePayment={useOnlinePayment}
                    finalImageUrl={finalImageUrl}
                  />
                )}
              </div>
            </div>

            {/* Actions area: Back to top + Contact Support */}
            <div className="flex flex-col items-center justify-center gap-1.5 mt-4 text-center">
              <Button variant="ghost" size="sm" onClick={scrollToFormTop} className="text-[11px] text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white">
                Back to top
              </Button>
              <Link
                href="/contact"
                className="inline-flex items-center justify-center h-8 px-3 rounded-md text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-rose-50 dark:hover:bg-slate-800/60 transition-colors"
              >
                Contact Support
              </Link>
            </div>
          </div>
        </div>
      </div>

      <Dialog open={showDeletePaymentDialog} onOpenChange={setShowDeletePaymentDialog}>
        <DialogContent className="bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-900 max-w-sm rounded-xl py-8">
          <div className="text-center space-y-4">
            <div className="w-16 h-16 bg-red-50 dark:bg-red-500/10 rounded-full flex items-center justify-center mx-auto">
              <RotateCcw className="w-8 h-8 text-red-600 dark:text-red-500" />
            </div>
            <DialogHeader>
              <DialogTitle className="text-xl font-bold text-slate-900 dark:text-white mb-2 text-center">Reset Application?</DialogTitle>
              <DialogDescription className="text-slate-600 dark:text-slate-400 text-sm text-center">
                This will delete all current payment data and reset your application progress. This action cannot be undone.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="justify-center gap-3 pt-6 flex-row">
              <Button variant="outline" onClick={() => setShowDeletePaymentDialog(false)} className="flex-1 bg-white dark:bg-transparent border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-900 h-11">Cancel</Button>
              <Button variant="destructive" onClick={performFullReset} className="flex-1 bg-red-600 hover:bg-red-700 text-white font-bold h-11">Reset All</Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showClearPaymentConfirm} onOpenChange={setShowClearPaymentConfirm}>
        <DialogContent className="bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-900 max-w-sm rounded-xl py-8">
          <div className="text-center space-y-4">
            <div className="w-16 h-16 bg-red-50 dark:bg-red-500/10 rounded-full flex items-center justify-center mx-auto">
              <RotateCcw className="w-8 h-8 text-red-600 dark:text-red-500" />
            </div>
            <DialogHeader>
              <DialogTitle className="text-xl font-bold text-slate-900 dark:text-white mb-2 text-center">Clear payment information?</DialogTitle>
              <DialogDescription className="text-slate-600 dark:text-slate-400 text-sm text-center">
                This action can never be undone. Your completed online payment details will be cleared from this registration.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="justify-center gap-3 pt-6 flex-row">
              <Button variant="outline" onClick={() => setShowClearPaymentConfirm(false)} className="flex-1 bg-white dark:bg-transparent border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-900 h-11">Cancel</Button>
              <Button
                variant="destructive"
                onClick={performClearPayment}
                disabled={clearPaymentCountdown > 0}
                className="flex-1 bg-red-600 hover:bg-red-700 text-white font-bold h-11 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {clearPaymentCountdown > 0 ? `Clear (${clearPaymentCountdown}s)` : 'Clear'}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      {showProfileUpdateModal && (
        <ProfileImageAddModal
          isOpen={showProfileUpdateModal}
          onClose={() => setShowProfileUpdateModal(false)}
          onConfirm={handleProfileImageUpdate}
          immediateUpload={false}
          initialImageUrl={photoModalMode === 'edit' ? finalImageUrl : null}
        />
      )}
    </div>
  );
}

export default function ApplicationFormPage() {
  return (
    <ErrorBoundary>
      <ApplicationFormContent />
    </ErrorBoundary>
  );
}


