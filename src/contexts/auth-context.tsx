"use client";

import { auth } from '@/lib/firebase';
import { setSigningOut } from '@/lib/firestore-error-handler';
import { User, signInWithGoogle, getSafeIdToken } from '@/lib/user-service';
import { User as FirebaseUser,onAuthStateChanged } from 'firebase/auth';
import { ReactNode,createContext,useCallback,useContext,useEffect,useMemo,useRef,useState } from 'react';

interface AuthContextType {
  currentUser: FirebaseUser | null;
  userData: User | null;
  loading: boolean;
  needsApplication: boolean;
  hasPendingApp: boolean;
  isExpired: boolean; // Derived from validUntil - no Firestore writes!
  signInWithGoogle: () => Promise<{ success: boolean; error?: string; user?: FirebaseUser; needsApplication?: boolean }>;
  signOut: () => Promise<{ success: boolean; error?: string }>;
  refreshUserData: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

// Local storage keys
const CACHE_KEY = 'adtu_bus_user_data';
const CACHE_EXPIRY_KEY = 'adtu_bus_cache_expiry';
const SESSION_HINT_KEY = 'adtu_bus_session_hint';
const PENDING_APP_HINT_KEY = 'adtu_bus_pending_app';
const NEEDS_APP_HINT_KEY = 'adtu_bus_needs_app';
const PENDING_APP_STATES = new Set([
  'submitted',
  'pending',
  'awaiting_verification',
  'verified_upcoming',
  'pending_seat_allocation',
]);

// Stale-while-revalidate cache duration: 24 hours for instant cold-open UI paint.
// AuthProvider ALWAYS revalidates in the background against /api/auth/user on every boot,
// and every API call independently verifies the live Firebase Bearer token server-side.
const CACHE_DURATION = 24 * 60 * 60 * 1000; // 24 hours

function setSessionHint(hint: 'student' | 'driver' | 'admin' | 'moderator' | 'apply' | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (hint) {
      localStorage.setItem(SESSION_HINT_KEY, hint);
    } else {
      localStorage.removeItem(SESSION_HINT_KEY);
    }
  } catch {}
}

/**
 * Get cached user data from localStorage
 * Used for instant UI on page load; real-time listeners update afterwards.
 * Also sanitizes any legacy pre-hardening cache entries containing raw PII on read.
 */
function getCachedUserData(): User | null {
  try {
    if (typeof window === 'undefined') return null;

    const cached = localStorage.getItem(CACHE_KEY);
    const expiry = localStorage.getItem(CACHE_EXPIRY_KEY);

    if (!cached || !expiry) return null;

    // Check if cache is expired
    if (Date.now() > parseInt(expiry)) {
      localStorage.removeItem(CACHE_KEY);
      localStorage.removeItem(CACHE_EXPIRY_KEY);
      return null;
    }

    const parsed = JSON.parse(cached) as User;
    if (parsed && typeof parsed === 'object') {
      const sanitized = sanitizeUserDataForCache(parsed);
      const rawKeys = Object.keys(parsed as unknown as Record<string, unknown>);
      const sanitizedKeys = Object.keys(sanitized);
      if (rawKeys.length !== sanitizedKeys.length || (!('isMinor' in (parsed as any)) && 'isMinor' in sanitized)) {
        localStorage.setItem(CACHE_KEY, JSON.stringify(sanitized));
      }
      return sanitized as unknown as User;
    }
    return null;
  } catch (error) {

    return null;
  }
}

/**
 * Strip high-sensitivity PII before persisting instant-render shell cache to localStorage.
 * Computes a non-PII `isMinor` boolean so analytics stay disabled for under-18 students
 * without storing their actual date of birth in browser storage.
 */
function sanitizeUserDataForCache(data: User): Record<string, unknown> {
  const raw = { ...(data as unknown as Record<string, unknown>) };
  const dob = raw.dob || raw.dateOfBirth;
  if (typeof dob === 'string' && dob.trim()) {
    const birth = new Date(dob);
    if (!Number.isNaN(birth.getTime())) {
      const today = new Date();
      let age = today.getFullYear() - birth.getFullYear();
      const m = today.getMonth() - birth.getMonth();
      if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) age--;
      raw.isMinor = age < 18;
    }
  }

  const SENSITIVE_PII_FIELDS = [
    'aadharNumber',
    'aadhaarNumber',
    'licenseNumber',
    'dob',
    'dateOfBirth',
    'phone',
    'phoneNumber',
    'alternatePhone',
    'altPhone',
    'parentPhone',
    'address',
  ];
  for (const key of SENSITIVE_PII_FIELDS) {
    delete raw[key];
  }
  return raw;
}

/**
 * Save user data to localStorage cache (with sensitive PII stripped)
 */
function setCachedUserData(data: User | null): void {
  try {
    if (data) {
      localStorage.setItem(CACHE_KEY, JSON.stringify(sanitizeUserDataForCache(data)));
      localStorage.setItem(CACHE_EXPIRY_KEY, (Date.now() + CACHE_DURATION).toString());
    } else {
      localStorage.removeItem(CACHE_KEY);
      localStorage.removeItem(CACHE_EXPIRY_KEY);
    }
  } catch (error) {

  }
}

/**
 * Check if service is expired based on validUntil
 * FIX 87: Prevent false positives when validUntil is missing or user is non-student
 */
function checkIfExpired(userDataOrValidUntil: any): boolean {
  if (!userDataOrValidUntil) return false;

  // If user object passed
  if (typeof userDataOrValidUntil === 'object' && 'role' in userDataOrValidUntil) {
    if (userDataOrValidUntil.role && userDataOrValidUntil.role !== 'student') return false;
    const rawExpiry = userDataOrValidUntil.validUntil ?? userDataOrValidUntil.valid_until;
    if (!rawExpiry) return false;
    return checkDateExpired(rawExpiry);
  }

  // If validUntil timestamp passed directly
  return checkDateExpired(userDataOrValidUntil);
}

function checkDateExpired(validUntil: any): boolean {
  if (!validUntil) return false;

  try {
    let expiryDate: Date;
    if (validUntil?.toDate && typeof validUntil.toDate === 'function') {
      expiryDate = validUntil.toDate();
    } else if (validUntil?.seconds) {
      expiryDate = new Date(validUntil.seconds * 1000);
    } else if (validUntil instanceof Date) {
      expiryDate = validUntil;
    } else if (typeof validUntil === 'string') {
      expiryDate = new Date(validUntil);
    } else {
      return false;
    }

    if (isNaN(expiryDate.getTime())) return false;
    return expiryDate < new Date();
  } catch {
    return false;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [currentUser, setCurrentUser] = useState<FirebaseUser | null>(null);
  const [userData, setUserData] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsApplication, setNeedsApplication] = useState(false);
  const [hasPendingApp, setHasPendingApp] = useState(false);


  const [isExpired, setIsExpired] = useState(false);
  const signOutTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hadUserRef = useRef(false);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (signOutTimerRef.current) {
        clearTimeout(signOutTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let isMounted = true;
    let authSettled = false;

    const releaseLoading = () => {
      authSettled = true;
      clearTimeout(authInitTimeout);
      try {
        document.documentElement.classList.remove('itms-boot-redirecting');
      } catch {}
      if (isMounted) setLoading(false);
    };

    const getIdTokenWithTimeout = (user: FirebaseUser, timeoutMs = 5000): Promise<string> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([
        getSafeIdToken(user),
        new Promise<string>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Auth token lookup timed out')), timeoutMs);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    };

    const fetchAuthUserWithTimeout = async (token: string, timeoutMs = 5000): Promise<Response> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        return await fetch('/api/auth/user', {
          headers: { 'Authorization': `Bearer ${token}` },
          cache: 'no-store',
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    };

    // Safety net: if IndexedDB persistence or /api/auth/user stalls on cold reopen/refresh,
    // ALWAYS release the loading gate within 5s so no page can hang indefinitely on a skeleton.
    const authInitTimeout = setTimeout(() => {
      if (!authSettled && isMounted) {
        console.warn('⚠️ Auth initialization timed out; releasing loading gate.');
        try {
          document.documentElement.classList.remove('itms-boot-redirecting');
        } catch {}
        setLoading(false);
      }
    }, 5000);

    // Guard against failed Firebase client init (auth === null) so loading never hangs forever.
    if (!auth) {
      releaseLoading();
      return () => {
        isMounted = false;
        clearTimeout(authInitTimeout);
      };
    }

    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = onAuthStateChanged(auth, async (user) => {
        if (!isMounted) return;

        setCurrentUser(user);

        if (user) {
          hadUserRef.current = true;
          // Step 1: Try to load from cache first (INSTANT UI)
          const cachedData = getCachedUserData();
          if (cachedData && cachedData.uid === user.uid) {

            setUserData(cachedData);
            setNeedsApplication(false);
            setHasPendingApp(false);
            if (cachedData.role === 'student' || cachedData.role === 'driver' || cachedData.role === 'admin' || cachedData.role === 'moderator') {
              setSessionHint(cachedData.role);
              try {
                localStorage.removeItem(PENDING_APP_HINT_KEY);
                localStorage.removeItem(NEEDS_APP_HINT_KEY);
              } catch {}
            }
            // Only check expiration for students (they have validUntil field)
            if (cachedData.role === 'student') {
              setIsExpired(checkIfExpired(cachedData.validUntil));
            } else {
              // Non-student users (admin, moderator, driver) are never expired
              setIsExpired(false);
            }
            releaseLoading(); // Show UI immediately with cached data
          } else {
            // If we already know this browser has a submitted pending application or an
            // in-progress application draft, release loading immediately so the user is
            // routed straight back without waiting on a slow network/tunnel response.
            try {
              const storedAppState = localStorage.getItem('applicationState');
              if (storedAppState && PENDING_APP_STATES.has(storedAppState)) {
                setHasPendingApp(true);
                setNeedsApplication(false);
                releaseLoading();
              } else if (
                localStorage.getItem(NEEDS_APP_HINT_KEY) === '1' ||
                Boolean(localStorage.getItem('applicationDraft'))
              ) {
                setNeedsApplication(true);
                setHasPendingApp(false);
                releaseLoading();
              }
            } catch {}
          }

          // Step 2: Fetch user data from PostgreSQL via API
          try {
            const token = await getIdTokenWithTimeout(user, 6000);
            const response = await fetchAuthUserWithTimeout(token, 6000);

            if (!isMounted) return;

            if (response.ok) {
              const result = await response.json();

              if (result.exists && result.user) {
                const data = result.user as User;

                // Update state and cache
                setUserData(data);
                setCachedUserData(data);
                if (data.role === 'student' || data.role === 'driver' || data.role === 'admin' || data.role === 'moderator') {
                  setSessionHint(data.role);
                }
                setNeedsApplication(false);
                setHasPendingApp(false);
                try {
                  localStorage.removeItem(PENDING_APP_HINT_KEY);
                  localStorage.removeItem(NEEDS_APP_HINT_KEY);
                  localStorage.removeItem('applicationState');
                  localStorage.removeItem('applicationDraft');
                } catch {}

                // Only check expiration for students (they have validUntil field)
                if (data.role === 'student') {
                  setIsExpired(checkIfExpired(data.validUntil));
                } else {
                  // Non-student users (admin, moderator, driver) are never expired
                  setIsExpired(false);
                }
                releaseLoading();
              } else if (result.hasPendingApp) {
                setUserData(null);
                setCachedUserData(null);
                setSessionHint('apply');
                setNeedsApplication(false);
                setHasPendingApp(true);
                setIsExpired(false);
                try {
                  localStorage.setItem(PENDING_APP_HINT_KEY, '1');
                  localStorage.removeItem(NEEDS_APP_HINT_KEY);
                  if (result.applicationState) {
                    localStorage.setItem('applicationState', result.applicationState);
                  }
                } catch {}
                releaseLoading();
              } else if (result.exists === false && !result.hasPendingApp) {
                // FIX 24: User confirmed non-existent in database — needs to apply
                setUserData(null);
                setCachedUserData(null);
                setSessionHint('apply');
                setNeedsApplication(true);
                setHasPendingApp(false);
                setIsExpired(false);
                try {
                  localStorage.removeItem(PENDING_APP_HINT_KEY);
                  localStorage.setItem(NEEDS_APP_HINT_KEY, '1');
                } catch {}
                releaseLoading();
              } else {
                // Ambiguous exists flag
                setUserData(null);
                setNeedsApplication(false);
                setIsExpired(false);
                releaseLoading();
              }
            } else {
              // FIX 24: API error (e.g. 500, 502, 503, 429) — keep cached user, do NOT redirect to /apply
              if (cachedData && cachedData.uid === user.uid) {
                setUserData(cachedData);
              }
              setNeedsApplication(false);
              releaseLoading();
            }
          } catch (error: any) {
            if (!isMounted) return;

            // FIX 24: Network/timeout error — use cached data if available, do NOT redirect to /apply
            if (cachedData && cachedData.uid === user.uid) {
              setUserData(cachedData);
            }
            setNeedsApplication(false);
            releaseLoading();
          }
        } else {
          // No user logged in
          if (hadUserRef.current) {
            hadUserRef.current = false;
            setSigningOut(true);
            if (signOutTimerRef.current) clearTimeout(signOutTimerRef.current);
            signOutTimerRef.current = setTimeout(() => {
              setSigningOut(false);
              signOutTimerRef.current = null;
            }, 3000);
          }
          setUserData(null);
          setCachedUserData(null);
          setSessionHint(null);
          setNeedsApplication(false);
          setHasPendingApp(false);
          setIsExpired(false);
          try {
            localStorage.removeItem(PENDING_APP_HINT_KEY);
            localStorage.removeItem(NEEDS_APP_HINT_KEY);
            localStorage.removeItem('applicationState');
          } catch {}
          releaseLoading();
        }
      }, (authError) => {
        console.error('Firebase onAuthStateChanged error:', authError);
        releaseLoading();
      });
    } catch (error) {
      console.error('Failed to subscribe to Firebase auth state:', error);
      releaseLoading();
    }

    return () => {
      isMounted = false;
      clearTimeout(authInitTimeout);
      unsubscribe?.();
    };
  }, []);

  const signInWithGoogleContext = useCallback(async () => {
    try {
      const response = await signInWithGoogle();

      if (response.success && response.user) {
        // Check if user needs to apply for service
        if (response.needsApplication) {
          setNeedsApplication(true);
          setSessionHint('apply');
          try {
            localStorage.setItem(NEEDS_APP_HINT_KEY, '1');
          } catch {}
          return { success: true, user: response.user, needsApplication: true };
        }
        if ((response as any).userData?.role) {
          const r = (response as any).userData.role;
          if (r === 'student' || r === 'driver' || r === 'admin' || r === 'moderator') {
            setSessionHint(r);
          }
          setCachedUserData((response as any).userData);
        }
        // For the first admin, they might not have a user document yet
        // We'll handle this in the calling component
        return { success: true, user: response.user };
      } else {
        // Don't treat "Sign in was cancelled" as an error that should be displayed to the user
        if (response.error === 'Sign in was cancelled') {
          // This is a normal user action, not an error - don't log it

          return { success: false };
        }
        return { success: false, error: response.error || 'Sign in failed' };
      }
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  }, []);

  const signOut = useCallback(async () => {
    try {
      // Set flag to suppress permission errors during sign-out
      setSigningOut(true);

      // Clear state immediately to prevent any more operations
      setUserData(null);
      setNeedsApplication(false);
      setHasPendingApp(false);
      setIsExpired(false);
      setCurrentUser(null);

      // Clear auth, student dashboard, QR pass tokens, passenger rosters, form drafts, and moderator permission caches
      setCachedUserData(null);
      setSessionHint(null);
      try {
        localStorage.removeItem(PENDING_APP_HINT_KEY);
        localStorage.removeItem(NEEDS_APP_HINT_KEY);
        localStorage.removeItem('applicationState');
      } catch {}
      try {
        const { clearStudentCache } = await import('@/lib/student-cache');
        clearStudentCache();
      } catch {}
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          const EXACT_SENSITIVE_KEYS = new Set([
            'adtu_admin_dashboard_cache',
            'adtu_moderator_dashboard_cache',
            'driverFormData',
            'driverEditFormData',
            'adminStudentFormData',
            'moderatorFormData',
            'moderatorEditFormData',
            'applicationDraft',
            'paymentSessions',
            'currentPaymentSession',
            'itms_driver_offline_gps_queue',
          ]);
          const SENSITIVE_PREFIXES = [
            'adtu_mod_perms_',
            'itms_qr_pass_',
            'itms_offline_roster_',
            'adtu_admin_dashboard_',
            'adtu_moderator_dashboard_',
            'payment_receipt_',
            'fcm_token_',
          ];
          const keysToPurge: string[] = [];
          for (let i = 0; i < window.localStorage.length; i++) {
            const k = window.localStorage.key(i);
            if (!k) continue;
            if (EXACT_SENSITIVE_KEYS.has(k) || SENSITIVE_PREFIXES.some((p) => k.startsWith(p))) {
              keysToPurge.push(k);
            }
          }
          keysToPurge.forEach((k) => window.localStorage.removeItem(k));
        }
      } catch {}

      // Now sign out from Firebase
      try {
        const { signOutUser } = await import('@/lib/user-service');
        await signOutUser();
      } catch (signOutError) {
        // Even if Firebase signout fails, we've already cleared local state
      }

      // Reset the flag after a longer delay to allow any pending errors to be suppressed
      if (signOutTimerRef.current) clearTimeout(signOutTimerRef.current);
      signOutTimerRef.current = setTimeout(() => {
        setSigningOut(false);
        signOutTimerRef.current = null;
      }, 2000);

      return { success: true };
    } catch (error) {
      // Reset flag on error
      if (signOutTimerRef.current) clearTimeout(signOutTimerRef.current);
      signOutTimerRef.current = setTimeout(() => {
        setSigningOut(false);
        signOutTimerRef.current = null;
      }, 2000);
      return { success: false, error: (error as Error).message };
    }
  }, []);

  const refreshUserData = useCallback(async () => {
    if (!currentUser) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const token = await getSafeIdToken(currentUser);
      const response = await fetch('/api/auth/user', {
        headers: { 'Authorization': `Bearer ${token}` },
        cache: 'no-store',
        signal: controller.signal,
      });

      if (response.ok) {
        const result = await response.json();
        if (result.exists && result.user) {
          const data = result.user as User;
          setUserData(data);
          setCachedUserData(data);
          setNeedsApplication(false);
          if (data.role === 'student') {
            setIsExpired(checkIfExpired(data.validUntil));
          } else {
            setIsExpired(false);
          }
        }
      }
    } catch (err) {
      console.error('Failed to refresh user data:', err);
    } finally {
      clearTimeout(timer);
    }
  }, [currentUser]);

  const value = useMemo(() => ({
    currentUser,
    userData,
    loading,
    needsApplication,
    hasPendingApp,
    isExpired,
    signInWithGoogle: signInWithGoogleContext,
    signOut,
    refreshUserData
  }), [currentUser, userData, loading, needsApplication, hasPendingApp, isExpired, signInWithGoogleContext, signOut, refreshUserData]);

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}