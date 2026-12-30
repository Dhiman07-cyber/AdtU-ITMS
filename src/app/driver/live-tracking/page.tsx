"use client";

import { BUS_FIX_MAX_AGE_MS, getDriverGpsStatus, getNearestWaitingDistanceLabel, isFreshBusFix } from "@/lib/maps/location-display-guards";

import ErrorBoundary from "@/components/ErrorBoundary";
import LocationPermissionGate from "@/components/LocationPermissionGate";
import { useTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAuth } from "@/contexts/auth-context";
import { useToast } from "@/contexts/toast-context";
import { WebSocketClient } from '@/domains/realtime/ws-client';
import { getClientWsUrl } from '@/domains/realtime';
import { isProduction } from "@/lib/app-config";
import { readDriverTrip, requestDriverTripStart } from "@/lib/driver-trip-client";
import { authApiFetch } from "@/lib/secure-api-client";
import {
  checkDeviceSession,
  getOrCreateDeviceId,
  heartbeatDeviceSession,
  registerDeviceSession,
  releaseDeviceSession
} from "@/lib/session-device-service";
import { formatBusDisplay, formatIdForDisplay } from "@/lib/utils";
import { normalizeShift } from "@/lib/utils/shift-utils";
import {
  getNativeTrackingStatus,
  isBackgroundTrackingReady,
  isNativeDriverTrackingAvailable,
  promptNativeLocationServices,
  requestNativeBackgroundLocation,
  requestNativeBatteryOptimizationExemption,
  requestNativeNotificationPermission,
  startNativeTripTracking,
  stopNativeTripTracking,
  subscribeNativeTrackingEvents,
  syncNativeAuthToken,
  type NativeDriverTrackingStatus,
} from "@/lib/native/driver-tracking";
import {
  BLOCK_DURATION_OPTIONS,
  DEFAULT_BLOCK_DURATION_HOURS,
  formatBlockRemaining,
} from "@/lib/pickup-blocks";
import { Activity, AlertCircle, Ban, BatteryCharging, Bus, Check, CheckCircle, Clock, Flag, Loader2, MapPin, Moon, Navigation, PlayCircle, Scan, ShieldCheck, StopCircle, Sun, Unlock, Users, X, XCircle } from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";

// Dynamically import components to avoid SSR issues
const BrowserCompatibilityBanner = dynamic(() => import('@/components/BrowserCompatibilityBanner'), {
  ssr: false,
});

const LiveTrackingDriverMap = dynamic(() => import('@/components/maps/LiveTrackingDriverMap'), {
  ssr: false,
  loading: () => <div className="w-full h-full bg-gradient-to-br from-gray-100 to-gray-200 rounded-3xl animate-pulse" />
});

// Dynamically import BusPassScannerModal
const BusPassScannerModal = dynamic(() => import('@/components/BusPassScannerModal'), {
  ssr: false
});


interface WaitingFlag {
  id: string;
  student_uid: string;
  studentUid?: string;
  student_name: string;
  studentName?: string;
  student_profile_photo?: string | null; // Cloudinary profile photo URL
  bus_id: string;
  busId?: string;
  route_id?: string;
  routeId?: string;
  stop_lat?: number | null;  // Supabase / Redis ephemeral coords (may be null)
  stop_lng?: number | null;
  lat?: number | null;
  lng?: number | null;
  accuracy?: number | null;
  location_available?: boolean;
  location_approximate?: boolean;
  stop_name?: string;
  message?: string;
  status: 'waiting' | 'acknowledged' | 'boarded' | 'raised' | 'picked_up';
  created_at: string;
  createdAt?: string;
  queue_number?: number; // Assigned queue number (1, 2, 3, etc.)
  distance?: number; // Distance from bus in km
  ackByDriverUid?: string;
}

interface QueuedGpsPoint {
  tripId: string;
  busId: string;
  routeId: string;
  lat: number;
  lng: number;
  accuracy?: number;
  speed?: number;
  heading?: number;
  timestamp: string;
  createdAtMs: number;
}

const OFFLINE_QUEUE_KEY = 'itms_driver_offline_gps_queue';
const MAX_OFFLINE_QUEUE_POINTS = 20;
const OFFLINE_POINT_TTL_MS = 5 * 60 * 1000; // 5 minutes

function getOfflineQueue(activeTripId?: string | null): QueuedGpsPoint[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY) || localStorage.getItem('itms_offline_gps_queue');
    if (!raw) return [];
    const list: QueuedGpsPoint[] = JSON.parse(raw);
    const now = Date.now();
    return list.filter(p => (now - p.createdAtMs <= OFFLINE_POINT_TTL_MS) && (!activeTripId || p.tripId === activeTripId) && isFreshBusFix(Date.parse(p.timestamp), now));
  } catch {
    return [];
  }
}

function enqueueOfflinePoint(point: QueuedGpsPoint) {
  if (typeof window === 'undefined') return;
  try {
    const queue = getOfflineQueue(point.tripId);
    if (queue.some(p => p.timestamp === point.timestamp)) return;
    queue.push(point);
    while (queue.length > MAX_OFFLINE_QUEUE_POINTS) {
      queue.shift();
    }
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  } catch (err) {
    console.warn('[OfflineGPS] Failed to buffer to localStorage:', err);
  }
}

function clearOfflineQueue() {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(OFFLINE_QUEUE_KEY);
    localStorage.removeItem('itms_offline_gps_queue');
  } catch {}
}

export default function DriverLiveTrackingPage() {
  const { currentUser, userData, loading: authLoading } = useAuth();
  const router = useRouter();
  const { addToast } = useToast();

  // Core data
  const [driverData, setDriverData] = useState<any>(null);
  const [busData, setBusData] = useState<any>(null);
  const [routeData, setRouteData] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  // Trip state
  const [tripActive, setTripActive] = useState(false);
  const [wsClientReady, setWsClientReady] = useState(false);
  const [tripId, setTripId] = useState<string | null>(null);
  const [currentLocation, setCurrentLocation] = useState<{ lat: number; lng: number; accuracy: number; capturedAt?: number; heading?: number; isFallback?: boolean } | null>(null);
  const [speed, setSpeed] = useState(0);
  const [accuracy, setAccuracy] = useState(0);

  // Waiting flags & driver-specific blocks
  const [waitingFlags, setWaitingFlags] = useState<WaitingFlag[]>([]);
  const [blockedStudents, setBlockedStudents] = useState<Array<{ student_uid: string; studentName?: string; reason: string; updated_at?: string; expires_at?: string | null }>>([]);
  const [blockingStudentUid, setBlockingStudentUid] = useState<string | null>(null);
  const [selectedBlockHours, setSelectedBlockHours] = useState<number>(DEFAULT_BLOCK_DURATION_HOURS);
  const [blockActionPendingUid, setBlockActionPendingUid] = useState<string | null>(null);

  // Refs
  const locationIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const watchIdRef = useRef<number | null>(null);
  const wsClientRef = useRef<WebSocketClient | null>(null);
  // Holds the latest broadcast inputs so the broadcast interval can read fresh
  // values without being torn down / recreated on every GPS tick (prevents interval churn).
  const broadcastInputsRef = useRef<any>(null);
  const gpsGeneration = useRef(0);
  const manuallyEndedTripRef = useRef<boolean>(false); // Track if trip was manually ended
  // Ref to track resolved busId so WS subscription can read latest value without stale closure
  const resolvedBusIdRef = useRef<string | null>(null);
  const wakeLockRef = useRef<any>(null); // Screen wake lock to prevent screen from turning off
  const [isNetworkOffline, setIsNetworkOffline] = useState(false);
  const [acceptedFix, setAcceptedFix] = useState<{ tripId: string; timestamp: number } | null>(null);
  const [gpsRejectedTrip, setGpsRejectedTrip] = useState<string | null>(null);
  const [expiredFix, setExpiredFix] = useState<number | null>(null);
  const latestOfflineCoordRef = useRef<QueuedGpsPoint | null>(null);
  const inFlightLocationAbortRef = useRef<AbortController | null>(null);
  const nativeTrackingOwnedRef = useRef<boolean>(false);
  const [nativeStatus, setNativeStatus] = useState<NativeDriverTrackingStatus | null>(null);
  const [configuringNativeBg, setConfiguringNativeBg] = useState(false);
  const isNativeTrackingCapable = isNativeDriverTrackingAvailable();

  // Active Trip View Mode: 'map' or 'cockpit' (summary)
  const [tripViewMode, setTripViewMode] = useState<'cockpit' | 'map'>('map');
  // Auto-accept waiting student requests after 5 seconds when enabled
  const [autoAcceptRequests, setAutoAcceptRequests] = useState(false);
  const autoAcceptTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  // End Trip Confirmation Dialog State
  const [showEndTripConfirm, setShowEndTripConfirm] = useState(false);
  // Map Full Screen State - Automatically syncs with trip status
  const [isFullScreenMap, setIsFullScreenMap] = useState(false);
  const { theme: appTheme } = useTheme();
  const [driverMapTheme, setDriverMapTheme] = useState<'light' | 'dark'>('dark');
  const effectiveOverlayTheme: 'light' | 'dark' = isFullScreenMap
    ? driverMapTheme
    : appTheme === 'light'
      ? 'light'
      : 'dark';
  const fullscreenHistoryPushedRef = useRef(false);

  // Phone back button exits full-screen map to Summary instead of leaving the page
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const activeFullscreen = tripActive && tripViewMode === 'map' && isFullScreenMap;
    if (activeFullscreen && !fullscreenHistoryPushedRef.current) {
      window.history.pushState({ itmsDriverMapFullscreen: true }, '');
      fullscreenHistoryPushedRef.current = true;
    }

    const onPopState = () => {
      if (activeFullscreen) {
        fullscreenHistoryPushedRef.current = false;
        setIsFullScreenMap(false);
        setTripViewMode('cockpit');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
    };
  }, [tripActive, tripViewMode, isFullScreenMap]);

  // Automatically sync with trip status
  useEffect(() => {
    setIsFullScreenMap(tripActive);
    if (tripActive) {
      setTripViewMode('map');
    }
  }, [tripActive]);

  // Scanner Modal State
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  // Track if location channel is subscribed and ready

  // Device Session Management (Multi-device conflict detection)
  const [deviceConflict, setDeviceConflict] = useState<{
    hasConflict: boolean;
    otherDeviceId?: string;
    sessionAge?: number;
  }>({ hasConflict: false });
  const deviceSessionHeartbeatRef = useRef<NodeJS.Timeout | null>(null);
  const currentDeviceId = useRef<string>('');

  // Multi-driver lock state - blocks UI when another driver is operating the bus
  const [busLockedByOther, setBusLockedByOther] = useState(false);
  const [lockInfo, setLockInfo] = useState<{
    lockedByDriver?: string;
    tripId?: string;
    since?: string;
  } | null>(null);
  const lastSentFixRef = useRef<{ tripId: string; timestamp: number } | null>(null);
  const acceptedAt = tripActive && acceptedFix?.tripId === tripId ? acceptedFix?.timestamp : undefined;
  const gpsFailure = isNetworkOffline ? 'offline' : tripId && gpsRejectedTrip === tripId ? 'rejected' : null;
  const gpsStatus = getDriverGpsStatus(acceptedAt, gpsFailure,
    acceptedAt !== undefined && acceptedAt === expiredFix ? acceptedAt + BUS_FIX_MAX_AGE_MS : Date.now());
  const hasLiveGps = gpsStatus === 'live';

  useEffect(() => {
    if (acceptedAt === undefined || !isFreshBusFix(acceptedAt)) return;
    const expire = () => setExpiredFix(acceptedAt);
    const onResume = () => { if (!isFreshBusFix(acceptedAt)) expire(); };
    const timer = window.setTimeout(expire, Math.max(0, acceptedAt + BUS_FIX_MAX_AGE_MS - Date.now()));
    document.addEventListener('visibilitychange', onResume);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [acceptedAt]);

  // Mirror frequently-changing state into refs so the periodic checkActiveTrip effect
  // can read fresh values WITHOUT listing them as deps. Previously currentLocation/
  // tripActive/tripId were effect deps, so the effect tore down + recreated its 10s
  // interval — and fired /api/driver/check-active-trip — on every GPS tick (~1s).
  const tripIdRef = useRef<string | null>(null);
  const busLockedByOtherRef = useRef(false);
  const currentLocationRef = useRef<typeof currentLocation>(null);

  // WAIT REQUEST STATE
  const [activeWaitRequest, setActiveWaitRequest] = useState<{
    studentId: string;
    studentName: string;
    stop_name: string;
    timestamp: number;
  } | null>(null);
  const [waitRequestTimer, setWaitRequestTimer] = useState(10);
  const [sendingResponse, setSendingResponse] = useState(false);

  // START TRIP SELECTION MODAL STATE
  const [showStartTripModal, setShowStartTripModal] = useState(false);
  const [availableBuses, setAvailableBuses] = useState<any[]>([]);
  const [selectedBusId, setSelectedBusId] = useState<string>('');
  const [selectedShift, setSelectedShift] = useState<'Morning' | 'Evening' | 'Both'>(() => {
    const istHour = Number(
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Kolkata',
        hour: 'numeric',
        hour12: false,
      }).format(new Date())
    );
    return (istHour % 24) < 12 ? 'Morning' : 'Evening';
  });
  const [initiatingTrip, setInitiatingTrip] = useState(false);
  const tripMutationPending = useRef(false);
  const [fetchingBuses, setFetchingBuses] = useState(false);

  // Authoritative shift assigned when the driver was created (falls back to bus shift)
  const assignedDriverShift = useMemo(
    () => normalizeShift(driverData?.shift || busData?.shift),
    [driverData?.shift, busData?.shift]
  );
  const isDualShiftDriver = assignedDriverShift === 'Both';

  // Keep selectedShift aligned with the driver's assigned shift
  useEffect(() => {
    if (assignedDriverShift === 'Morning' || assignedDriverShift === 'Evening') {
      setSelectedShift(assignedDriverShift);
    } else if (assignedDriverShift === 'Both') {
      setSelectedShift((prev) => {
        if (prev === 'Morning' || prev === 'Evening') return prev;
        const istHour = Number(
          new Intl.DateTimeFormat('en-US', {
            timeZone: 'Asia/Kolkata',
            hour: 'numeric',
            hour12: false,
          }).format(new Date())
        );
        return (istHour % 24) < 12 ? 'Morning' : 'Evening';
      });
    }
  }, [assignedDriverShift]);

  // Fetch available buses for selection card
  const fetchAvailableBusesForSelection = useCallback(async () => {
    if (!currentUser) return;
    setFetchingBuses(true);
    try {
      const res = await authApiFetch(currentUser, '/api/driver/available-buses');
      if (res.ok) {
        const data = await res.json();
        const list = data.buses || [];
        setAvailableBuses(list);
        if (list.length > 0) {
          // Prioritize driver's own assigned bus first, then first available unoccupied bus
          const assignedId = resolvedBusIdRef.current || busData?.busId || busData?.id || driverData?.busId;
          const assignedMatch = assignedId
            ? list.find((b: any) => b.id === assignedId && b.status !== 'inactive')
            : null;
          const firstAvailable = list.find((b: any) => !b.is_operated_by_other && b.status !== 'inactive');
          setSelectedBusId(assignedMatch ? assignedMatch.id : (firstAvailable ? firstAvailable.id : list[0].id));
        } else {
          const fallbackBusId = resolvedBusIdRef.current || busData?.busId || busData?.id || driverData?.busId || '';
          if (fallbackBusId) setSelectedBusId(fallbackBusId);
        }
      }
    } catch (e) {
      console.error('Failed to fetch available buses for selection:', e);
    } finally {
      setFetchingBuses(false);
    }
  }, [currentUser]);

  // Open modal if URL contains ?initiate=true
  useEffect(() => {
    if (typeof window !== 'undefined' && currentUser && !tripActive) {
      const params = new URLSearchParams(window.location.search);
      if (params.get('initiate') === 'true') {
        setShowStartTripModal(true);
        fetchAvailableBusesForSelection();
      }
    }
  }, [currentUser, tripActive, fetchAvailableBusesForSelection]);

  // Helper to handle wait request response
  const handleRespondToWaitRequest = async (response: 'accepted' | 'rejected') => {
    if (!activeWaitRequest || !currentUser) return;

    setSendingResponse(true);
    try {
      const idToken = await currentUser.getIdToken();

      const res = await fetch('/api/driver/respond-wait', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          idToken,
          studentId: activeWaitRequest.studentId,
          response,
          busId: busData?.busId
        })
      });

      if (!res.ok) throw new Error(`Wait response failed (${res.status})`);
      // Clear request
      setActiveWaitRequest(null);
      setWaitRequestTimer(10);

      if (response === 'accepted') {
        addToast(`Accepted wait request for ${activeWaitRequest.studentName}`, "success");
      } else {
        addToast("Rejected wait request", "info");
      }
    } catch (error) {
      console.error("Error responding to wait request:", error);
      addToast("Failed to send response", "error");
    } finally {
      setSendingResponse(false);
    }
  };

  // Subscribe to wait requests
  useEffect(() => {
    if (!busData?.busId || !currentUser || !wsClientReady) return;

    console.log("👂 Subscribing to wait requests via WS for bus:", busData.busId);

    const wsClient = wsClientRef.current;
    if (wsClient) {
      wsClient.setPresence({ busId: busData.busId });
      wsClient.subscribe(`driver_wait_request_${busData.busId}`, (payload: any) => {
        console.log("📣 Received wait request:", payload);
        setActiveWaitRequest({
          studentId: payload.studentId,
          studentName: payload.studentName,
          stop_name: payload.stop_name,
          timestamp: payload.timestamp,
        });
        setWaitRequestTimer(10);
        try {
          const audio = new Audio('/sounds/notification.mp3');
          audio.play().catch(() => {
            try {
              const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
              const osc = ctx.createOscillator();
              const gain = ctx.createGain();
              osc.connect(gain);
              gain.connect(ctx.destination);
              osc.type = 'sine';
              osc.frequency.setValueAtTime(880, ctx.currentTime);
              gain.gain.setValueAtTime(0.1, ctx.currentTime);
              osc.start();
              osc.stop(ctx.currentTime + 0.2);
            } catch {}
          });
        } catch {
          try {
            const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.type = 'sine';
            osc.frequency.setValueAtTime(880, ctx.currentTime);
            gain.gain.setValueAtTime(0.1, ctx.currentTime);
            osc.start();
            osc.stop(ctx.currentTime + 0.2);
          } catch {}
        }
      });
    }

    return () => {
      if (wsClient) wsClient.unsubscribe(`driver_wait_request_${busData.busId}`);
    };
  }, [busData?.busId, currentUser, wsClientReady]);

  // Handle countdown
  useEffect(() => {
    let interval: NodeJS.Timeout;

    if (activeWaitRequest && waitRequestTimer > 0) {
      interval = setInterval(() => {
        setWaitRequestTimer(prev => prev - 1);
      }, 1000);
    } else if (activeWaitRequest && waitRequestTimer === 0) {
      // Auto-reject on timeout
      console.log("⏱️ Wait request timed out - Auto rejecting");
      handleRespondToWaitRequest('rejected');
    }

    return () => clearInterval(interval);
  }, [activeWaitRequest, waitRequestTimer]);

  // Start location tracking with better error handling and fallback
  const startLocationTracking = useCallback(() => {
    if (nativeTrackingOwnedRef.current) {
      return;
    }
    if (!navigator.geolocation) {
      addToast("Geolocation not supported by your browser", "error");
      return;
    }

    const generation = ++gpsGeneration.current;
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    // Detect if on desktop/laptop for development fallback
    const isDesktop = !(/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent));

    if (isDesktop) {
      console.log("💻 Desktop detected - will use best available location");
    }

    console.log("🌍 Starting GPS tracking...");

    // Try with lower accuracy first if high accuracy fails
    const tryLowerAccuracy = () => {
      console.log("🔄 Trying with lower accuracy settings...");

      navigator.geolocation.getCurrentPosition(
        (position) => {
          if (generation !== gpsGeneration.current) return;
          const { latitude, longitude, speed: gpsSpeed, accuracy: gpsAccuracy } = position.coords;
          const speedKmh = gpsSpeed != null && gpsSpeed >= 0 ? Math.round(gpsSpeed * 3.6 * 10) / 10 : 0;

          setCurrentLocation({ lat: latitude, lng: longitude, accuracy: gpsAccuracy, capturedAt: position.timestamp });
          setSpeed(speedKmh);
          setAccuracy(gpsAccuracy);

          console.log("✅ Location obtained (lower accuracy):", { gpsAccuracy, speedKmh });

          // Start watching with lower accuracy
          watchIdRef.current = navigator.geolocation.watchPosition(
            (position) => {
              if (generation !== gpsGeneration.current) return;
              const { latitude, longitude, speed: gpsSpeed, accuracy: gpsAccuracy } = position.coords;
              const speedKmh = gpsSpeed != null && gpsSpeed >= 0 ? Math.round(gpsSpeed * 3.6 * 10) / 10 : 0;

              setCurrentLocation({ lat: latitude, lng: longitude, accuracy: gpsAccuracy, capturedAt: position.timestamp });
              setSpeed((prev) => (Math.abs(prev - speedKmh) > 0.5 ? speedKmh : prev));
              setAccuracy((prev) => (Math.abs(prev - gpsAccuracy) > 3 ? gpsAccuracy : prev));
            },
            (error) => {
              if (generation !== gpsGeneration.current) return;
              console.warn("⚠️ Watch error (lower accuracy):", error.code, error.message);
            },
            {
              enableHighAccuracy: false,
              maximumAge: 0, // Always get fresh location
              timeout: 15000, // Increased timeout for better accuracy
            }
          );
        },
        (error) => {
          if (generation !== gpsGeneration.current) return;
          console.log("💡 Network location unavailable - using default location");

          // Use default location as last resort (ADTU Campus UI display placeholder)
          const defaultLat = 26.2019;
          const defaultLng = 91.8615;
          setCurrentLocation({ lat: defaultLat, lng: defaultLng, accuracy: 500, isFallback: true } as any);
          setAccuracy(500);
          addToast("⚠️ Location access denied or unavailable. UI showing campus placeholder. Real GPS required to start broadcast.", "warning");
        },
        {
          enableHighAccuracy: false,
          timeout: 60000,
          maximumAge: 10000,
        }
      );
    };

    // First try with high accuracy
    navigator.geolocation.getCurrentPosition(
      (initialPosition) => {
        if (generation !== gpsGeneration.current) return;
        const { latitude, longitude, speed: gpsSpeed, accuracy: gpsAccuracy } = initialPosition.coords;
        const speedKmh = gpsSpeed != null && gpsSpeed >= 0 ? Math.round(gpsSpeed * 3.6 * 10) / 10 : 0;

        // Set initial location (real device GPS)
        setCurrentLocation({ lat: latitude, lng: longitude, accuracy: gpsAccuracy, capturedAt: initialPosition.timestamp });
        setSpeed(speedKmh);
        setAccuracy(gpsAccuracy);

        console.log("✅ Initial location obtained (high accuracy):", { gpsAccuracy, speedKmh });

        // Now start continuous tracking
        watchIdRef.current = navigator.geolocation.watchPosition(
          (position) => {
            if (generation !== gpsGeneration.current) return;
            const { latitude, longitude, speed: gpsSpeed, accuracy: gpsAccuracy, heading: gpsHeading } = position.coords;
            const speedKmh = gpsSpeed != null && gpsSpeed >= 0 ? Math.round(gpsSpeed * 3.6 * 10) / 10 : 0;

            setCurrentLocation({ lat: latitude, lng: longitude, accuracy: gpsAccuracy, heading: gpsHeading ?? 0, capturedAt: position.timestamp });
            setSpeed((prev) => (Math.abs(prev - speedKmh) > 0.5 ? speedKmh : prev));
            setAccuracy((prev) => (Math.abs(prev - gpsAccuracy) > 3 ? gpsAccuracy : prev));
          },
          (error) => {
            if (generation !== gpsGeneration.current) return;
            console.error("❌ Geolocation watch error:", { code: error.code, message: error.message });

            // Handle specific errors
            if (error.code === 1) { // PERMISSION_DENIED
              try { localStorage.removeItem('itms_geo_permission_granted'); } catch {}
              addToast("Location permission denied. Please allow location access.", "error");
            }
            else if (error.code === 2 || error.code === 3) { // POSITION_UNAVAILABLE or TIMEOUT
              console.log("⚠️ High accuracy watch failed, switching to lower accuracy...");

              // Clear the failing watch
              if (watchIdRef.current !== null) {
                navigator.geolocation.clearWatch(watchIdRef.current);
                watchIdRef.current = null;
              }

              // Try fallback
              tryLowerAccuracy();

              // Notify user if it's a persistent issue (optional, maybe skip to avoid spam)
              // addToast("GPS signal weak, switching to network location...", "warning");
            } else {
              console.warn("⚠️ GPS watch transient pause:", error.message);
            }
          },
          {
            enableHighAccuracy: true,
            timeout: 30000,
            maximumAge: 0, // Always get fresh, accurate location
          }
        );
      },
      (error) => {
        if (generation !== gpsGeneration.current) return;
        console.warn("⚠️ High accuracy geolocation unavailable:", error.code, error.message);

        if (error.code === error.PERMISSION_DENIED) {
          // Permission denied - show clear instructions
          try { localStorage.removeItem('itms_geo_permission_granted'); } catch {}
          addToast("Location permission denied. Please enable location access in your browser.", "error");
        } else if (error.code === error.POSITION_UNAVAILABLE || error.code === error.TIMEOUT) {
          // Position unavailable or timeout - try lower accuracy fallback
          console.log(" Trying network-based location...");
          tryLowerAccuracy();
        } else {
          // Use default location (ADTU Campus)
          console.log(" GPS unavailable, using default location");
          const defaultLat = 26.2019;
          const defaultLng = 91.8615;
          setCurrentLocation({ lat: defaultLat, lng: defaultLng, accuracy: 500, isFallback: true } as any);
          setAccuracy(500);
          console.warn("GPS timeout. Map updated to campus default.");
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 30000,
        maximumAge: 0, // Don't use cached location for initial request
      }
    );
  }, [addToast]);


  // Stop location tracking
  const stopLocationTracking = useCallback(() => {
    gpsGeneration.current++;
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
      console.log("🛑 GPS tracking stopped");
    }

    if (locationIntervalRef.current) {
      clearInterval(locationIntervalRef.current);
      locationIntervalRef.current = null;
      console.log("🛑 Location broadcast stopped");
    }
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopLocationTracking();
    };
  }, [stopLocationTracking]);


  // NOTE: Cache clearing removed for production - caching is now enabled

  // Create shared WebSocket client (single connection owner for all subscriptions)
  useEffect(() => {
    if (!currentUser) return;
    let cancelled = false;
    (async () => {
      try {
        const token = await currentUser.getIdToken();
        if (cancelled) return;
        const url = getClientWsUrl();
        const client = new WebSocketClient({
          url,
          token,
          getNewToken: async () => {
            return (await currentUser.getIdToken(true)) || '';
          },
        });
        wsClientRef.current = client;
        setWsClientReady(true);
        client.connect();
      } catch (err) {
        console.warn('[Driver] Failed to create WS client:', err);
      }
    })();
    return () => {
      cancelled = true;
      if (wsClientRef.current) {
        wsClientRef.current.disconnect();
        wsClientRef.current = null;
      }
      setWsClientReady(false);
    };
  }, [currentUser]);

  // Fetch driver, bus, and route data
  useEffect(() => {
    const fetchData = async () => {
      // Wait for auth to load before checking
      if (authLoading) {
        console.log("⏳ Waiting for auth to load...");
        return; // Still loading, don't redirect yet
      }

      // Now check if user is authenticated and is a driver
      if (!currentUser?.uid || userData?.role !== "driver") {
        console.log("🚫 Not authenticated or not a driver after loading, redirecting to login");

        // Save current URL for redirect after login
        if (typeof window !== 'undefined') {
          sessionStorage.setItem('returnUrl', window.location.pathname);
        }
        router.push("/login");
        return;
      }

      try {
        const response = await authApiFetch(currentUser, '/api/driver/dashboard-data');
        if (response.ok) {
          const result = await response.json();
          const resolvedBusId = result.bus?.busId || result.bus?.id || result.driver?.busId || null;
          if (resolvedBusId) {
            resolvedBusIdRef.current = resolvedBusId;
            if (result.activeRoster && typeof window !== 'undefined') {
              try {
                localStorage.setItem(`itms_offline_roster_${resolvedBusId}`, JSON.stringify(result.activeRoster));
              } catch (rosterErr) {
                console.warn('[OfflineRoster] Failed to cache roster:', rosterErr);
              }
            }
          }

          if (result.bus?.status === 'inactive') {
            addToast("Your assigned bus is currently Inactive. You cannot start a trip.", "error");
            router.push("/driver");
            return;
          }

          startTransition(() => {
            if (result.driver) setDriverData(result.driver);
            if (result.bus) setBusData(result.bus);
            if (result.route) setRouteData(result.route);
            if (result.waitingFlags) setWaitingFlags(result.waitingFlags);
            if (Array.isArray(result.blockedStudents)) setBlockedStudents(result.blockedStudents);
            if (result.tripActive) {
              setTripActive(true);
              setIsFullScreenMap(true);
              setTripId(result.tripData?.tripId || result.tripData?.trip_id || null);
              if (result.tripData?.current_location) {
                const loc = result.tripData.current_location;
                if (loc.lat && loc.lng) {
                  setCurrentLocation({ lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy || 10 });
                }
              }
              startLocationTracking();
            }
          });
        }
      } catch (error) {
        console.error("Error fetching driver live tracking data:", error);
        addToast("Failed to load driver data", "error");
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [currentUser, userData, router, addToast]);

  // Screen Wake Lock API for Driver
  useEffect(() => {
    let wakeLock: WakeLockSentinel | null = null;

    const requestWakeLock = async () => {
      try {
        if ('wakeLock' in navigator) {
          wakeLock = await navigator.wakeLock.request('screen');
          console.log('💡 Screen Wake Lock active (Driver)');

          wakeLock.addEventListener('release', () => {
            console.log('💡 Screen Wake Lock released (Driver)');
          });
        }
      } catch (err: any) {
        if (err.name !== 'NotAllowedError') {
          console.error(`❌ Wake Lock error: ${err.name}, ${err.message}`);
        }
      }
    };

    if (tripActive) {
      requestWakeLock();
    }

    const handleVisibilityChange = async () => {
      if (document.visibilityState === 'visible' && tripActive) {
        await requestWakeLock();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (wakeLock) {
        wakeLock.release().catch(e => console.error('Wake Lock release error', e));
        wakeLock = null;
      }
    };
  }, [tripActive]);

  // Check for active trip on mount / page refresh
  useEffect(() => {
    if (!currentUser) return;

    let disposed = false;
    let checking = false;
    const checkActiveTrip = async () => {
      if (!currentUser?.uid) {
        console.log("⚠️ Cannot check active trip - missing user");
        return;
      }

      // CRITICAL: Don't override state if trip was manually ended
      if (manuallyEndedTripRef.current) {
        console.log("🛑 Skipping active trip check - trip was manually ended");
        return;
      }

      if (checking) return;
      checking = true;
      const originalTripId = tripIdRef.current;
      try {
        console.log("🔍 Checking for active trip...");
        const idToken = await currentUser.getIdToken();
        const response = await fetch("/api/driver/check-active-trip", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            idToken,
            // Only query specific busId if the driver is ALREADY actively tracking that bus
            busId: tripActiveRef.current ? (busData?.busId || busData?.id || undefined) : undefined,
          }),
        });

        if (disposed || manuallyEndedTripRef.current || tripIdRef.current !== originalTripId) return;
        if (!response.ok) {
          console.error("❌ Check active trip API error:", response.status, response.statusText);
          // A transient server failure leaves the last known trip in effect.
          if ((response.status === 401 || response.status === 403) && tripActiveRef.current) {
            tripActiveRef.current = false;
            tripIdRef.current = null;
            nativeTrackingOwnedRef.current = false;
            setTripActive(false);
            setTripId(null);
            stopLocationTracking();
            void stopNativeTripTracking();
          }
          return;
        }

        const result = await response.json();
        if (disposed || manuallyEndedTripRef.current || tripIdRef.current !== originalTripId) return;
        console.log("📊 Active trip check result:", result);

        // =====================================================
        // MULTI-DRIVER LOCK CHECK
        // Only block if this driver was actively operating this bus
        // =====================================================
        if (result.busLockedByOther && tripActiveRef.current) {
          console.log("🔒 Active bus is locked by another driver!", result.lockInfo);
          setBusLockedByOther(true);
          setLockInfo(result.lockInfo || null);
          nativeTrackingOwnedRef.current = false;
          setTripActive(false);
          setTripId(null);
          stopLocationTracking();
          void stopNativeTripTracking();
          return; // Don't continue with trip check
        } else if (!result.busLockedByOther) {
          // Clear lock state if previously locked
          if (busLockedByOtherRef.current) {
            console.log("🔓 Bus lock released, driver can now operate");
            setBusLockedByOther(false);
            setLockInfo(null);
          }
        }

        if (result.hasActiveTrip) {
          // Only update if state changed
          if (!tripActiveRef.current || tripIdRef.current !== result.tripData?.tripId) {
            setTripActive(true);
            setTripId(result.tripData?.tripId || null);
            console.log("✅ Active trip found/updated:", result.tripData);

            // CRITICAL: Start location tracking to restore marker on page refresh
            // This ensures the bus marker is rendered immediately when an active trip is detected
            if (!currentLocationRef.current) {
              console.log("📍 Starting location tracking to restore marker...");
              startLocationTracking();
            }
          }
        } else if (result.hasActiveTrip === false) {
          // Server says no active trip - only update if currently active
          if (tripActiveRef.current) {
            tripActiveRef.current = false;
            tripIdRef.current = null;
            nativeTrackingOwnedRef.current = false;
            setTripActive(false);
            setTripId(null);
            stopLocationTracking(); // Stop GPS when trip is inactive
            void stopNativeTripTracking();
            console.log("ℹ️ No active trip found - state reset");
          }
        }
      } catch (error: any) {
        console.error("Error checking active trip:", error);
      } finally {
        checking = false;
      }
    };
    const checkWhenVisible = () => {
      if (document.visibilityState === 'visible') void checkActiveTrip();
    };
    const authorityPoll = window.setInterval(() => {
      if (tripActiveRef.current) checkWhenVisible();
    }, 30_000);
    const wsClient = wsClientReady ? wsClientRef.current : null;
    const targetBus = busData?.busId || busData?.id || selectedBusId;
    const unsubscribeTrip = wsClient && targetBus
      ? wsClient.subscribe(`trip-status-${targetBus}`, () => { void checkActiveTrip(); })
      : undefined;
    const unsubscribeStatus = wsClient?.onStatus(status => {
      if (status === 'connected') void checkActiveTrip();
    });
    void checkActiveTrip();
    document.addEventListener('visibilitychange', checkWhenVisible);
    window.addEventListener('online', checkWhenVisible);
    return () => {
      disposed = true;
      window.clearInterval(authorityPoll);
      unsubscribeTrip?.();
      unsubscribeStatus?.();
      document.removeEventListener('visibilitychange', checkWhenVisible);
      window.removeEventListener('online', checkWhenVisible);
    };
  }, [currentUser, busData?.busId, busData?.id, selectedBusId, wsClientReady, startLocationTracking, stopLocationTracking]);

  // ==========================================
  // WEBSOCKET-BASED ZERO-WAIT TRIP HANDOVER & SUPERSESSION LISTENER (Fix 111)
  // Replaces 3 redundant HTTP polling loops: 15s check-active-trip, 10s device-session, and 60s heartbeat.
  // ==========================================
  const tripActiveRef = useRef(tripActive);
  useEffect(() => {
    tripActiveRef.current = tripActive;
    if (wsClientRef.current) {
      wsClientRef.current.setKeepAliveInBackground(tripActive);
    }
  }, [tripActive]);

  // Keep refs in sync for handlers without triggering re-renders
  useEffect(() => {
    tripIdRef.current = tripId;
    busLockedByOtherRef.current = busLockedByOther;
    currentLocationRef.current = currentLocation;
  });

  // NOTE: mapCenter is set directly inside watchPosition/getCurrentPosition callbacks above.
  // It must NOT be reset to a hardcoded constant here — doing so would override the
  // real GPS coordinate with a fixed campus placeholder on every location update.
  // This effect is intentionally empty; it exists only as a comment guard.

  // ===================================================
  // WAITING FLAGS — WebSocket subscription
  // Runs whenever wsClientReady flips true AND a busId is resolved.
  // busId is synced into resolvedBusIdRef by fetchData so it is always
  // available even when busData state hasn't propagated yet.
  // ===================================================
  const targetBusId = busData?.busId || busData?.id || driverData?.busId || selectedBusId || resolvedBusIdRef.current;

  // Keep localStorage synced with active trip so DriverBackgroundGpsManager continues
  // streaming GPS coordinates when the driver visits dashboard or other pages.
  // Only remove on explicit trip end (not on initial mount before trip restore completes).
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const resolvedBus = busData?.busId || busData?.id || driverData?.busId || selectedBusId;
      const resolvedRoute = routeData?.routeId || routeData?.id || busData?.routeId || busData?.route_id || '';
      if (tripActive && tripId && resolvedBus) {
        const busLabel = formatBusDisplay(resolvedBus, busData?.busNumber || busData?.bus_number);
        localStorage.setItem(
          'itms_active_driver_trip',
          JSON.stringify({ tripId, busId: resolvedBus, routeId: resolvedRoute, busLabel })
        );
        window.dispatchEvent(new Event('itms:driver-trip-updated'));
      } else if (manuallyEndedTripRef.current) {
        localStorage.removeItem('itms_active_driver_trip');
        window.dispatchEvent(new Event('itms:driver-trip-updated'));
      }
    } catch {}
  }, [tripActive, tripId, busData?.busId, busData?.id, busData?.busNumber, busData?.bus_number, busData?.routeId, busData?.route_id, driverData?.busId, selectedBusId, routeData?.routeId, routeData?.id]);

  useEffect(() => {
    if (!targetBusId || !currentUser) return;
    const wsClient = wsClientReady ? wsClientRef.current : null;
    wsClient?.setPresence({ busId: targetBusId });
    let disposed = false;
    let inFlight = false;
    let refreshRequested = false;
    let knownFlagIds: Set<string> | null = null;

    const fetchFlags = async () => {
      if (disposed || document.visibilityState === 'hidden') return;
      if (inFlight) {
        refreshRequested = true;
        return;
      }

      inFlight = true;
      const requestedTrip = tripIdRef.current;
      try {
        const res = await authApiFetch(currentUser, '/api/driver/dashboard-data');
        if (!res.ok) return;
        const data = await res.json();
        if (disposed || requestedTrip !== tripIdRef.current) return;
        const snapshotTrip = data.tripData?.tripId || null;
        if (snapshotTrip && snapshotTrip !== requestedTrip) return;
        if (Array.isArray(data.waitingFlags)) {
          const flags: WaitingFlag[] = data.waitingFlags;
          if (knownFlagIds && flags.some(flag => !knownFlagIds!.has(flag.id))) {
            addToast('A student is waiting for pickup.', 'info');
          }
          knownFlagIds = new Set(flags.map(flag => flag.id));
          setWaitingFlags(flags);
        }
        if (Array.isArray(data.blockedStudents)) setBlockedStudents(data.blockedStudents);
      } catch (err) {
        console.warn('[WaitingFlags] Failed to reconcile flags:', err);
      } finally {
        inFlight = false;
        if (refreshRequested && !disposed) {
          refreshRequested = false;
          void fetchFlags();
        }
      }
    };

    const unsubscribe = wsClient?.subscribe(`waiting_flags_${targetBusId}`, (payload: any) => {
      const eventTripId = payload?.tripId || payload?.trip_id;
      if (!eventTripId || eventTripId === tripIdRef.current) void fetchFlags();
    });
    const unsubscribeStatus = wsClient?.onStatus(status => {
      if (status === 'connected') void fetchFlags();
    });

    fetchFlags();
    const pollInterval = setInterval(fetchFlags, 30000);

    const handleFlagsVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        fetchFlags();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleFlagsVisibility);
    }

    return () => {
      disposed = true;
      clearInterval(pollInterval);
      unsubscribe?.();
      unsubscribeStatus?.();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleFlagsVisibility);
      }
    };
  }, [wsClientReady, targetBusId, currentUser, addToast]);

  // Screen Wake Lock is actively managed by the wakeLock effect above when tripActive is true.

  // Auto pickup logic is handled below in the "Distance-based auto-pickup" effect.

  // Keep the latest broadcast inputs in a ref every render. This lets the broadcast
  // interval read fresh GPS values WITHOUT the effect (and its setInterval) being
  // recreated each tick. Runs after every commit; only assigns a ref (cheap).
  useEffect(() => {
    broadcastInputsRef.current = { currentLocation, accuracy, speed, busData, routeData, tripId, currentUser };
  });



  const isFlushingRef = useRef(false);
  const recordAcceptedFix = useCallback((tripId: string, capturedAt: number) => {
    if (!tripActiveRef.current || tripIdRef.current !== tripId) return;
    const previous = lastSentFixRef.current;
    if (previous?.tripId === tripId && previous.timestamp >= capturedAt) return;
    const accepted = { tripId, timestamp: capturedAt };
    lastSentFixRef.current = accepted;
    setAcceptedFix(accepted);
    setGpsRejectedTrip(null);
    setIsNetworkOffline(!navigator.onLine);
  }, []);

  // Flushes queued offline points upon network recovery.
  // Fix 1: Drop items on 4xx (400, 403, 404, 409) immediately to break infinite retry storms.
  const flushOfflineQueue = useCallback(async (activeTripId: string | null) => {
    if (!activeTripId || isFlushingRef.current || !currentUser) return;
    const queue = getOfflineQueue(activeTripId);
    if (queue.length === 0) return;

    // Cap flush batch to at most MAX_OFFLINE_QUEUE_POINTS
    const pointsToFlush = queue.slice(-MAX_OFFLINE_QUEUE_POINTS);

    isFlushingRef.current = true;
    try {
      let idToken = await currentUser.getIdToken();
      const deviceId = currentDeviceId.current || getOrCreateDeviceId();
      const remaining: QueuedGpsPoint[] = [];

      for (let i = 0; i < pointsToFlush.length; i++) {
        const item = pointsToFlush[i];
        if (tripIdRef.current !== activeTripId) return;
        if (!isFreshBusFix(Date.parse(item.timestamp))) continue;
        try {
          let res = await fetch("/api/location/update", {
            method: "POST",
            signal: AbortSignal.timeout(4500),
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${idToken}`,
              "x-device-id": deviceId,
            },
            body: JSON.stringify({
              idToken,
              deviceId,
              busId: item.busId,
              routeId: item.routeId,
              lat: item.lat,
              lng: item.lng,
              accuracy: item.accuracy,
              speed: item.speed,
              heading: item.heading,
              timestamp: item.timestamp,
              tripId: item.tripId,
              isFallback: false,
            }),
          });

          // Fix 11: Handle token expiration during offline queue replay
          if (res.status === 401) {
            idToken = await currentUser.getIdToken(true);
            res = await fetch("/api/location/update", {
              method: "POST",
              signal: AbortSignal.timeout(4500),
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${idToken}`,
                "x-device-id": deviceId,
              },
              body: JSON.stringify({
                idToken,
                deviceId,
                busId: item.busId,
                routeId: item.routeId,
                lat: item.lat,
                lng: item.lng,
                accuracy: item.accuracy,
                speed: item.speed,
                heading: item.heading,
                timestamp: item.timestamp,
                tripId: item.tripId,
                isFallback: false,
              }),
            });
          }

          if (res.ok) recordAcceptedFix(activeTripId, Date.parse(item.timestamp));
          if (!res.ok) {
            if (res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408) {
              // 4xx client error (e.g. 400 stale_raw, 403, 404, 409) -> Drop point immediately, do NOT retry
              console.warn(`[OfflineGPS] Dropping point due to ${res.status}:`, item.timestamp);
              continue;
            }
            if (res.status >= 500 || res.status === 429 || res.status === 408) {
              // 5xx server error -> Retain remaining items and retry next cycle
              remaining.push(...pointsToFlush.slice(i));
              break;
            }
          }
        } catch {
          // Network error during send -> retain remaining points
          remaining.push(...pointsToFlush.slice(i));
          break;
        }
      }
      if (typeof window !== 'undefined' && tripIdRef.current === activeTripId) {
        const delivered = new Set(pointsToFlush.slice(0, pointsToFlush.length - remaining.length).map(p => p.timestamp));
        const pending = getOfflineQueue(activeTripId).filter(p => !delivered.has(p.timestamp));
        if (pending.length > 0) {
          localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(pending));
        } else {
          clearOfflineQueue();
        }
      }
    } finally {
      isFlushingRef.current = false;
    }
  }, [currentUser, recordAcceptedFix]);

  // Stable across renders (empty deps): reads the latest inputs from broadcastInputsRef so the
  // broadcast interval never needs to be recreated to pick up new GPS positions.
  const broadcastLocation = useCallback(async () => {
    if (nativeTrackingOwnedRef.current) return;
    const inputs = broadcastInputsRef.current;
    if (!inputs) return;
    const { currentLocation, accuracy, speed, busData, routeData, tripId, currentUser } = inputs;
    const capturedAt = currentLocation?.capturedAt;
    if (!tripId || !currentUser || !capturedAt || currentLocation.isFallback ||
        !isFreshBusFix(capturedAt) || inFlightLocationAbortRef.current) return;
    const lastSent = lastSentFixRef.current;
    if (lastSent?.tripId === tripId && lastSent.timestamp >= capturedAt) return;

    const resolvedBus = busData?.busId || busData?.id || selectedBusId;
    const currentHeading = currentLocation.heading ?? 0;
    const currentIsoTimestamp = new Date(capturedAt).toISOString();
    const currentRouteId = routeData?.routeId || routeData?.id || busData?.route_id || 'unassigned';

    const abortController = new AbortController();
    inFlightLocationAbortRef.current = abortController;
    const timeoutId = setTimeout(() => {
      abortController.abort();
    }, 4500);

    // Authoritative HTTP path for GPS pipeline, DB breadcrumbs, and PostgreSQL heartbeat
    try {
      let idToken = await currentUser?.getIdToken();
      const deviceId = currentDeviceId.current || getOrCreateDeviceId();
      let response = await fetch("/api/location/update", {
        method: "POST",
        signal: abortController.signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
          "x-device-id": deviceId,
        },
        body: JSON.stringify({
          idToken,
          deviceId,
          busId: resolvedBus,
          routeId: currentRouteId,
          lat: currentLocation.lat,
          lng: currentLocation.lng,
          accuracy: accuracy,
          speed: speed,
          heading: currentHeading,
          timestamp: currentIsoTimestamp,
          tripId: tripId,
          isFallback: false,
        }),
      });

      // Fix 11: 24-hour continuous endurance - refresh token on 401 Unauthorized
      if (response.status === 401 && currentUser) {
        console.warn("⚠️ Token expired (401), force-refreshing Firebase ID token...");
        idToken = await currentUser.getIdToken(true);
        response = await fetch("/api/location/update", {
          method: "POST",
          signal: abortController.signal,
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
            "x-device-id": deviceId,
          },
          body: JSON.stringify({
            idToken,
            deviceId,
            busId: resolvedBus,
            routeId: currentRouteId,
            lat: currentLocation.lat,
            lng: currentLocation.lng,
            accuracy: accuracy,
            speed: speed,
            heading: currentHeading,
            timestamp: currentIsoTimestamp,
            tripId: tripId,
            isFallback: false,
          }),
        });
      }

      if (!tripActiveRef.current || tripIdRef.current !== tripId) return;
      if (!response.ok) {
        console.warn("⚠️ Location update failed:", response.status);
        setGpsRejectedTrip(tripId);
        if (response.status >= 500 || response.status === 429) {
          setIsNetworkOffline(true);
        } else if (response.status === 400 || response.status === 422) {
          // Raw GPS validation rejections (e.g. accuracy exceeding threshold) are
          // reflected via gpsRejectedTrip / gpsFailure UI state without spamming toasts.
        }
      } else {
        recordAcceptedFix(tripId, capturedAt);
        latestOfflineCoordRef.current = null;
        // Fix 1: Live coordinate accepted; purge older queued points so stale ticks never fire 400
        clearOfflineQueue();
      }
    } catch (error: any) {
      if (!tripActiveRef.current || tripIdRef.current !== tripId) return;
      console.warn("⚠️ Error broadcasting location (buffering offline):", error);
      setIsNetworkOffline(true);
      const point: QueuedGpsPoint = {
        tripId: tripId || 'unknown',
        busId: resolvedBus,
        routeId: currentRouteId,
        lat: currentLocation.lat,
        lng: currentLocation.lng,
        accuracy,
        speed,
        heading: currentHeading,
        timestamp: currentIsoTimestamp,
        createdAtMs: Date.now(),
      };
      // Single-slot in-memory ref for next-tick / online immediate flush
      latestOfflineCoordRef.current = point;
      if (tripId) {
        enqueueOfflinePoint(point);
      }
    } finally {
      clearTimeout(timeoutId);
      if (inFlightLocationAbortRef.current === abortController) {
        inFlightLocationAbortRef.current = null;
      }
    }
  }, [selectedBusId, recordAcceptedFix]);

  const workerRef = useRef<Worker | null>(null);

  // Send location to /api/location/update every 3s via Web Worker background ticker (Fix 112).
  // Foreground resume rechecks GPS after mobile browsers suspend the page.
  useEffect(() => {
    if (!tripActive) {
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }
      if (locationIntervalRef.current) {
        clearInterval(locationIntervalRef.current);
        locationIntervalRef.current = null;
      }
      return;
    }

    console.log("🚀 Starting foreground browser location broadcasting for active trip");

    // Send immediately
    broadcastLocation();

    let workerStarted = false;
    if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
      try {
        const worker = new Worker('/workers/driver-tracker-worker.js');
        worker.onmessage = (e) => {
          if (e.data === 'tick') {
            broadcastLocation();
          }
        };
        worker.onerror = () => {
          worker.terminate();
          workerRef.current = null;
          if (!locationIntervalRef.current) {
            locationIntervalRef.current = setInterval(broadcastLocation, 3000);
          }
        };
        worker.postMessage('start');
        workerRef.current = worker;
        workerStarted = true;
      } catch (err) {
        console.warn('⚠️ Web Worker ticker unavailable, falling back to setInterval:', err);
      }
    }

    if (!workerStarted) {
      locationIntervalRef.current = setInterval(broadcastLocation, 3000);
    }

    return () => {
      if (workerRef.current) {
        workerRef.current.postMessage('stop');
        workerRef.current.terminate();
        workerRef.current = null;
      }
      if (locationIntervalRef.current) {
        clearInterval(locationIntervalRef.current);
        locationIntervalRef.current = null;
      }
      inFlightLocationAbortRef.current?.abort();
      console.log("🛑 Location broadcasting stopped");
    };
  }, [tripActive, broadcastLocation]);

  // Comprehensive Mobile App Resume & Lock/Unlock Auto-Recovery
  useEffect(() => {
    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        console.log("📱 [MobileResume] Screen turned ON / App back in foreground — restoring state");

        // Immediately re-acquire wake lock if released by OS while sleeping
        if ('wakeLock' in navigator && tripActiveRef.current) {
          try {
            navigator.wakeLock.request('screen').then((lock) => {
              wakeLockRef.current = lock;
            }).catch(() => {});
          } catch (_) {}
        }

        // Reconnect WebSocket if disconnected during phone sleep
        if (wsClientRef.current) {
          try {
            wsClientRef.current.connect();
          } catch (_) { }
        }

        // Restart GPS watch if OS dropped it during screen off
        if (tripActiveRef.current) {
          if (nativeTrackingOwnedRef.current && currentUser) {
            void currentUser
              .getIdToken()
              .then((tok) => syncNativeAuthToken(tok, currentUser.refreshToken || undefined))
              .catch(() => {});
            return;
          }
          if (watchIdRef.current === null || !isFreshBusFix(currentLocationRef.current?.capturedAt ?? 0)) {
            console.log("🔄 Re-starting location tracking after screen wake...");
            startLocationTracking();
          }
          // Flush any GPS points buffered while minimized / on a call
          if (tripIdRef.current) {
            flushOfflineQueue(tripIdRef.current).catch(() => {});
          }
          // Send immediate location / heartbeat transmission upon return
          broadcastLocation();
        }
      }
    };

    const handleOnline = () => {
      console.log("🌐 [Network] Connectivity restored — flushing buffered location");
      if (tripActiveRef.current) {
        if (tripIdRef.current) {
          flushOfflineQueue(tripIdRef.current).catch(() => {});
        }
        broadcastLocation();
      }
    };
    const handleOffline = () => {
      setIsNetworkOffline(true);
    };

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('focus', handleResume);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    if (!navigator.onLine) handleOffline();

    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('focus', handleResume);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [broadcastLocation, startLocationTracking, flushOfflineQueue, currentUser]);

  // CRIT-01: Auto-boarding removed. Boarding requires explicit manual driver confirmation
  // via handleMarkBoarded or digital QR pass verification. Automatic proximity-based
  // auto-pickup was falsely marking waiting students as boarded when buses drove past at speed.

  // Keep native Android permission & GPS readiness status updated
  const refreshNativeStatus = useCallback(async () => {
    if (!isNativeTrackingCapable) return;
    const status = await getNativeTrackingStatus();
    if (status) setNativeStatus(status);
  }, [isNativeTrackingCapable]);

  useEffect(() => {
    if (!isNativeTrackingCapable) return;
    void refreshNativeStatus();
    const onReturn = () => {
      if (document.visibilityState === 'visible') {
        void refreshNativeStatus();
      }
    };
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, [isNativeTrackingCapable, refreshNativeStatus]);

  const handleConfigureNativeBackground = useCallback(async () => {
    if (!isNativeTrackingCapable || configuringNativeBg) return;
    setConfiguringNativeBg(true);
    try {
      let latest = (await getNativeTrackingStatus()) ?? nativeStatus;
      if (latest && !latest.locationServicesEnabled) {
        latest = (await promptNativeLocationServices()) ?? latest;
      }
      if (latest && latest.notifications !== 'granted') {
        latest = (await requestNativeNotificationPermission()) ?? latest;
      }
      if (
        latest &&
        (latest.fineLocation || latest.coarseLocation) &&
        latest.backgroundLocation !== 'granted' &&
        latest.backgroundLocation !== 'not_required'
      ) {
        latest = (await requestNativeBackgroundLocation()) ?? latest;
      }
      if (latest && !latest.batteryOptimizationIgnored) {
        latest = (await requestNativeBatteryOptimizationExemption()) ?? latest;
      }
      if (latest) {
        setNativeStatus(latest);
        if (isBackgroundTrackingReady(latest)) {
          addToast('Background GPS protection is fully enabled.', 'success');
        }
      }
    } finally {
      setConfiguringNativeBg(false);
    }
  }, [isNativeTrackingCapable, configuringNativeBg, nativeStatus, addToast]);

  // Native Android Foreground Service lifecycle owner while on /driver/live-tracking.
  // Keeps GPS tracking + /api/location/update uploads alive when minimized or on phone calls.
  useEffect(() => {
    if (!isNativeTrackingCapable || !tripActive || !tripId || !currentUser) return;

    const resolvedBus = busData?.busId || busData?.id || driverData?.busId || selectedBusId || resolvedBusIdRef.current;
    if (!resolvedBus) return;

    const resolvedRoute = routeData?.routeId || routeData?.id || busData?.routeId || busData?.route_id || 'unassigned';
    const busLabel = formatBusDisplay(resolvedBus, busData?.busNumber || busData?.bus_number);

    let cancelled = false;
    let removeListeners: (() => Promise<void>) | null = null;
    let tokenSyncTimer: ReturnType<typeof setInterval> | null = null;

    (async () => {
      try {
        removeListeners = await subscribeNativeTrackingEvents({
          onLocationUpdate: (ev) => {
            if (cancelled) return;
            setCurrentLocation({
              lat: ev.lat,
              lng: ev.lng,
              accuracy: ev.accuracy,
              heading: ev.heading,
              capturedAt: ev.capturedAt,
            });
            setSpeed((prev) => (Math.abs(prev - ev.speed) > 0.5 ? ev.speed : prev));
            setAccuracy((prev) => (Math.abs(prev - ev.accuracy) > 3 ? ev.accuracy : prev));
          },
          onUploadResult: (ev) => {
            if (cancelled) return;
            if (ev.accepted) {
              recordAcceptedFix(ev.tripId, ev.capturedAt);
              setIsNetworkOffline(false);
            } else if (ev.networkError) {
              setIsNetworkOffline(true);
            } else if (ev.rejected) {
              setGpsRejectedTrip(ev.tripId);
            }
          },
          onTokenRefreshNeeded: () => {
            if (cancelled) return;
            void currentUser
              .getIdToken(true)
              .then((fresh) => syncNativeAuthToken(fresh, currentUser.refreshToken || undefined))
              .catch(() => {});
          },
          onTrackingStopped: (ev) => {
            if (cancelled) return;
            nativeTrackingOwnedRef.current = false;
            void refreshNativeStatus();
            if (ev.reason === 'server_terminated') {
              tripActiveRef.current = false;
              tripIdRef.current = null;
              setTripActive(false);
              setTripId(null);
              stopLocationTracking();
              addToast('Trip session ended or moved to another device.', 'info');
            }
          },
        });

        if (cancelled) {
          await removeListeners();
          return;
        }

        const currentStatus = await getNativeTrackingStatus();
        if (currentStatus && !currentStatus.locationServicesEnabled) {
          await promptNativeLocationServices();
        }

        const idToken = await currentUser.getIdToken();
        const deviceId = currentDeviceId.current || getOrCreateDeviceId();
        const res = await startNativeTripTracking({
          apiOrigin: window.location.origin,
          tripId,
          busId: resolvedBus,
          routeId: resolvedRoute,
          deviceId,
          idToken,
          refreshToken: currentUser.refreshToken || undefined,
          firebaseApiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY || '',
          busLabel,
        });

        if (cancelled) return;

        if (res.started) {
          nativeTrackingOwnedRef.current = true;
          if (res.status) setNativeStatus(res.status);
          // Stop duplicate WebView GPS watcher & JS HTTP interval now that native service owns ingestion
          stopLocationTracking();

          tokenSyncTimer = setInterval(() => {
            void currentUser
              .getIdToken()
              .then((fresh) => syncNativeAuthToken(fresh, currentUser.refreshToken || undefined))
              .catch(() => {});
          }, 25 * 60 * 1000);
        }
      } catch (err) {
        console.warn('[Driver] Native foreground service start failed; keeping web GPS fallback:', err);
        nativeTrackingOwnedRef.current = false;
      }
    })();

    return () => {
      cancelled = true;
      if (tokenSyncTimer) clearInterval(tokenSyncTimer);
      if (removeListeners) void removeListeners();
      // Intentionally do NOT stop DriverLocationService on unmount so GPS keeps running
      // when navigating to dashboard/scan-pass or minimizing the app.
    };
  }, [
    isNativeTrackingCapable,
    tripActive,
    tripId,
    currentUser,
    busData?.busId,
    busData?.id,
    busData?.busNumber,
    busData?.bus_number,
    busData?.routeId,
    busData?.route_id,
    driverData?.busId,
    selectedBusId,
    routeData?.routeId,
    routeData?.id,
    recordAcceptedFix,
    refreshNativeStatus,
    stopLocationTracking,
    addToast,
  ]);

  // Start trip button click -> dev shows bus/shift picker; production starts directly with assigned or chosen shift
  const handleStartTrip = () => {
    if (loading || tripActive || initiatingTrip) return;
    if (!isProduction) {
      setShowStartTripModal(true);
      fetchAvailableBusesForSelection();
      return;
    }
    const assignedBusId = busData?.busId || busData?.id || driverData?.busId || selectedBusId;
    const istHour = Number(
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Kolkata',
        hour: 'numeric',
        hour12: false,
      }).format(new Date())
    );
    const defaultTripShift: 'Morning' | 'Evening' = (istHour % 24) < 12 ? 'Morning' : 'Evening';
    const shiftToStart: 'Morning' | 'Evening' =
      assignedDriverShift === 'Morning' || assignedDriverShift === 'Evening'
        ? assignedDriverShift
        : selectedShift === 'Morning' || selectedShift === 'Evening'
          ? selectedShift
          : defaultTripShift;
    void handleConfirmInitiateTrip(assignedBusId, shiftToStart);
  };

  // Confirm selection in small card -> initiates trip directly on live location page
  const handleConfirmInitiateTrip = async (
    overrideBusId?: string,
    overrideShift?: 'Morning' | 'Evening' | 'Both'
  ) => {
    const busIdToStart = typeof overrideBusId === 'string' ? overrideBusId : selectedBusId;
    const lockedShift =
      assignedDriverShift === 'Morning' || assignedDriverShift === 'Evening'
        ? assignedDriverShift
        : null;
    const shiftToStart = overrideShift ?? lockedShift ?? (selectedShift === 'Both' ? 'Morning' : selectedShift);
    if (!currentUser || !busIdToStart || tripMutationPending.current) return;
    tripMutationPending.current = true;

    setInitiatingTrip(true);

    try {
      const registration = await registerDeviceSession(currentUser.uid, 'driver_location_share');
      if (!registration.success) {
        addToast(registration.error || 'Could not register this device.', 'error');
        return;
      }
      const data = await requestDriverTripStart(currentUser, busIdToStart, shiftToStart, getOrCreateDeviceId());
      manuallyEndedTripRef.current = false;
      tripIdRef.current = data.tripId;
      tripActiveRef.current = true;
      setTripActive(true);
      setTripViewMode('map');
      setIsFullScreenMap(true);
      setTripId(data.tripId);
      setShowStartTripModal(false);

      // Sync bus and route details
      const dashRes = await authApiFetch(currentUser, '/api/driver/dashboard-data', { retries: 0 }).catch(() => null);
      if (dashRes?.ok) {
        const dashData = await dashRes.json();
        if (dashData.bus) setBusData(dashData.bus);
        if (dashData.route) setRouteData(dashData.route);
        const currentBusId = data.busId;
        if (dashData.activeRoster && currentBusId && typeof window !== 'undefined') {
          try {
            localStorage.setItem(`itms_offline_roster_${currentBusId}`, JSON.stringify(dashData.activeRoster));
          } catch (rosterErr) {
            console.warn('[OfflineRoster] Failed to cache roster on trip start:', rosterErr);
          }
        }
      }

      const defaultLat = 26.2019;
      const defaultLng = 91.8615;
      if (!currentLocation) {
        setCurrentLocation({ lat: defaultLat, lng: defaultLng, accuracy: 500, isFallback: true } as any);
        setAccuracy(500);
      }

      startLocationTracking();

      addToast(`Trip started successfully for ${shiftToStart} shift!`, 'success');
    } catch (error) {
      addToast(error instanceof Error ? error.message : 'Could not confirm the start.', 'error');
    } finally {
      tripMutationPending.current = false;
      setInitiatingTrip(false);
    }
  };

  const handleEndTrip = async () => {
    if (loading || tripMutationPending.current) return;
    const targetBusId = busData?.busId || busData?.id || selectedBusId;
    if (!currentUser || !targetBusId || !tripId) {
      addToast('The active trip could not be identified.', 'error');
      return;
    }

    const deviceId = currentDeviceId.current || getOrCreateDeviceId();
    tripMutationPending.current = true;
    setLoading(true);

    try {
      let confirmed = false;
      let rejection: string | undefined;

      // Retry once on transient timeout/network/5xx because end-journey-v2 is atomic & idempotent
      // (it returns success + alreadyEnded:true if the first request already committed).
      for (let attempt = 0; attempt < 2 && !confirmed && !rejection; attempt++) {
        try {
          const response = await authApiFetch(currentUser, '/api/driver/end-journey-v2', {
            method: 'POST',
            retries: 0,
            timeoutMs: 22000,
            body: JSON.stringify({ busId: targetBusId, tripId, deviceId }),
          });
          const result = await response.json().catch(() => ({}));
          if (response.ok && result.success === true) {
            confirmed = true;
          } else if (!response.ok && response.status < 500 && response.status !== 408 && response.status !== 429) {
            rejection = result.error || 'Could not end the trip.';
          } else if (attempt === 0) {
            await new Promise((resolve) => setTimeout(resolve, 600));
          }
        } catch {
          if (attempt === 0) {
            await new Promise((resolve) => setTimeout(resolve, 600));
          }
        }
      }

      if (rejection) throw new Error(rejection);

      let current: Awaited<ReturnType<typeof readDriverTrip>> = null;
      if (!confirmed) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        current = await readDriverTrip(currentUser, deviceId);
      }

      if (current?.tripId === tripId) {
        throw new Error('The trip is still active. Please check your connection and try again.');
      }
      if (current) {
        // A successor exists, so restore that trip through the normal page initialization.
        window.location.reload();
        return;
      }

      manuallyEndedTripRef.current = true;
      tripActiveRef.current = false;
      tripIdRef.current = null;
      nativeTrackingOwnedRef.current = false;
      stopLocationTracking();
      await stopNativeTripTracking();
      clearOfflineQueue();
      setTripActive(false);
      setTripId(null);
      setCurrentLocation(null);
      setWaitingFlags([]);
      setIsFullScreenMap(false);
      void refreshNativeStatus();
      addToast(confirmed ? 'Trip ended.' : 'The trip is no longer active.', 'success');
    } catch (error) {
      addToast(error instanceof Error ? error.message : 'Could not confirm the end of the trip.', 'error');
    } finally {
      tripMutationPending.current = false;
      setLoading(false);
    }
  };

  // Acknowledge waiting flag - updates status but keeps flag visible until pickup
  const handleAcknowledgeFlag = async (flagId: string) => {
    try {
      const idToken = await currentUser?.getIdToken();
      const response = await fetch("/api/driver/ack-flag", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          idToken,
          flagId,
        }),
      });

      if (response.ok) {
        setWaitingFlags((prev) =>
          prev.map((flag) =>
            flag.id === flagId
              ? { ...flag, status: 'acknowledged' as const }
              : flag
          )
        );
      } else {
        const err = await response.json().catch(() => ({}));
        addToast(err.error || "Failed to acknowledge flag", "error");
      }
    } catch (error) {
      console.error("Error acknowledging flag:", error);
      addToast("Failed to acknowledge flag", "error");
    }
  };

  // Mark student as boarded
  const handleMarkBoarded = useCallback(async (flagId: string) => {
    try {
      const idToken = await currentUser?.getIdToken();
      const response = await fetch("/api/driver/mark-boarded", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          idToken,
          flagId,
        }),
      });

      if (response.ok) {
        setWaitingFlags((prev) => prev.filter((flag) => flag.id !== flagId));
        addToast("Student marked as boarded", "success");
      } else {
        const err = await response.json().catch(() => ({}));
        addToast(err.error || "Failed to mark student as boarded", "error");
      }
    } catch (error) {
      console.error("Error marking student as boarded:", error);
      addToast("Failed to mark student as boarded", "error");
    }
  }, [currentUser, addToast]);

  const handleDismissFlag = useCallback(async (flagId: string) => {
    try {
      const res = await authApiFetch(currentUser, '/api/driver/dismiss-flag', {
        method: 'POST',
        body: JSON.stringify({ flagId }),
      });
      if (res.ok) {
        setWaitingFlags((prev) => prev.filter((flag) => flag.id !== flagId));
        addToast("Pickup request dismissed", "info");
      } else {
        const err = await res.json().catch(() => ({}));
        addToast(err.error || "Failed to dismiss request", "error");
      }
    } catch {
      addToast("Failed to dismiss request", "error");
    }
  }, [currentUser, addToast]);

  const handleBlockStudent = useCallback(async (studentUid: string, studentName?: string, durationHours: number = DEFAULT_BLOCK_DURATION_HOURS) => {
    setBlockActionPendingUid(studentUid);
    try {
      const res = await authApiFetch(currentUser, '/api/driver/pickup-blocks', {
        method: 'POST',
        body: JSON.stringify({ studentUid, reason: 'Blocked by driver from pickup queue', durationHours }),
      });
      if (res.ok) {
        const data = await res.json();
        setWaitingFlags((prev) => prev.filter((f) => (f.student_uid || f.studentUid) !== studentUid));
        setBlockedStudents((prev) => {
          const filtered = prev.filter((b) => b.student_uid !== studentUid);
          return [
            data.block || {
              student_uid: studentUid,
              studentName: studentName || studentUid,
              reason: 'Blocked by driver from pickup queue',
              updated_at: new Date().toISOString(),
              expires_at: new Date(Date.now() + durationHours * 3600_000).toISOString(),
            },
            ...filtered,
          ];
        });
        setBlockingStudentUid(null);
        setSelectedBlockHours(DEFAULT_BLOCK_DURATION_HOURS);
        const durLabel = BLOCK_DURATION_OPTIONS.find((o) => o.hours === durationHours)?.label || `${durationHours}h`;
        addToast(`Blocked ${studentName || studentUid} for ${durLabel}`, "info");
      } else {
        const err = await res.json().catch(() => ({}));
        addToast(err.error || "Failed to block student", "error");
      }
    } catch {
      addToast("Failed to block student", "error");
    } finally {
      setBlockActionPendingUid(null);
    }
  }, [currentUser, addToast]);

  const handleUnblockStudent = useCallback(async (studentUid: string) => {
    setBlockActionPendingUid(studentUid);
    try {
      const res = await authApiFetch(currentUser, '/api/driver/pickup-blocks', {
        method: 'DELETE',
        body: JSON.stringify({ studentUid, reason: 'Driver unblocked student' }),
      });
      if (res.ok) {
        setBlockedStudents((prev) => prev.filter((b) => b.student_uid !== studentUid));
        addToast("Student unblocked for pickup requests", "success");
      } else {
        const err = await res.json().catch(() => ({}));
        addToast(err.error || "Failed to unblock student", "error");
      }
    } catch {
      addToast("Failed to unblock student", "error");
    } finally {
      setBlockActionPendingUid(null);
    }
  }, [currentUser, addToast]);

  // Memoized waiting students list with Haversine distance to prevent heavy recalculations on every render frame
  const formattedWaitingStudents = useMemo(() => {
    if (!waitingFlags || waitingFlags.length === 0) return [];
    const curLat = currentLocation?.lat;
    const curLng = currentLocation?.lng;

    return waitingFlags
      .map((flag) => {
        const rawLat = flag.stop_lat ?? flag.lat;
        const rawLng = flag.stop_lng ?? flag.lng;
        const hasCoords = typeof rawLat === 'number' && Number.isFinite(rawLat) && typeof rawLng === 'number' && Number.isFinite(rawLng);
        const targetLat = hasCoords ? rawLat : null;
        const targetLng = hasCoords ? rawLng : null;
        let distance: number | undefined = undefined;

        if (curLat && curLng && targetLat !== null && targetLng !== null) {
          const R = 6371; // km
          const dLat = ((targetLat - curLat) * Math.PI) / 180;
          const dLon = ((targetLng - curLng) * Math.PI) / 180;
          const a =
            Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos((curLat * Math.PI) / 180) *
              Math.cos((targetLat * Math.PI) / 180) *
              Math.sin(dLon / 2) *
              Math.sin(dLon / 2);
          const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
          distance = R * c;
        }

        const isApprox = Boolean(hasCoords && (flag.location_approximate || (typeof flag.accuracy === 'number' && flag.accuracy > 150)));
        return {
          ...flag,
          distance,
          stop_lat: targetLat,
          stop_lng: targetLng,
          accuracy: flag.accuracy ?? null,
          location_available: hasCoords,
          location_approximate: isApprox,
          stop_name: hasCoords
            ? (isApprox ? 'Approximate location' : (flag.stop_name || 'Pickup location'))
            : 'Location unavailable',
          status: flag.status as 'waiting' | 'acknowledged' | 'boarded' | 'raised',
        };
      })
      .sort((a, b) => (a.distance ?? 9999) - (b.distance ?? 9999));
  }, [waitingFlags, currentLocation?.lat, currentLocation?.lng]);

  // Auto-accept unacknowledged waiting requests 5 seconds after arrival when enabled
  useEffect(() => {
    const timers = autoAcceptTimersRef.current;
    if (!autoAcceptRequests || !tripActive) {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
      return;
    }

    const pendingIds = new Set<string>();
    for (const st of formattedWaitingStudents) {
      if (st.status !== 'acknowledged' && st.status !== 'boarded') {
        pendingIds.add(st.id);
        if (!timers.has(st.id)) {
          const timer = setTimeout(() => {
            timers.delete(st.id);
            void handleAcknowledgeFlag(st.id);
          }, 5000);
          timers.set(st.id, timer);
        }
      }
    }

    // Clear timers for flags that are no longer pending
    timers.forEach((timer, id) => {
      if (!pendingIds.has(id)) {
        clearTimeout(timer);
        timers.delete(id);
      }
    });
  }, [autoAcceptRequests, tripActive, formattedWaitingStudents]);

  useEffect(() => {
    return () => {
      autoAcceptTimersRef.current.forEach((timer) => clearTimeout(timer));
      autoAcceptTimersRef.current.clear();
    };
  }, []);


  if (loading && !busData) {
    return (
      <div className="flex-1 w-full h-full overflow-hidden bg-slate-50 dark:bg-[#0A0D16] p-4 text-slate-900 dark:text-white flex items-center justify-center">
        <div className="w-full max-w-sm rounded-3xl bg-white/5 p-6 animate-pulse space-y-4">
          <div className="h-16 bg-white/5 rounded-2xl" />
          <div className="h-48 bg-white/5 rounded-2xl" />
        </div>
      </div>
    );
  }

  // Zero-Wait Handover Architecture:
  // Drivers are never locked out by stale locks or multi-device conflicts. Broadcaster authority hands over cleanly.

  return (
    <LocationPermissionGate role="driver">
      <ErrorBoundary>
        <div className="flex-1 w-full h-full max-h-full overflow-hidden bg-slate-50 dark:bg-[#0A0D16] text-slate-900 dark:text-white font-sans flex flex-col">
        {/* WAIT REQUEST OVERLAY */}
        {activeWaitRequest && (
          <div className="fixed inset-0 z-[10001] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in zoom-in duration-200">
            <Card className="max-w-md w-full border-0 shadow-2xl bg-white dark:bg-gray-900 rounded-3xl overflow-hidden relative">
              {sendingResponse && (
                <div className="absolute inset-0 bg-white/50 dark:bg-black/50 z-10 flex items-center justify-center">
                  <Loader2 className="w-10 h-10 animate-spin text-blue-600" />
                </div>
              )}

              <div className="relative p-6 pb-8 bg-gradient-to-r from-purple-600 to-blue-600">
                <div className="absolute inset-0 bg-[url('/noise.png')] opacity-20" />

                {/* Animated Timer Ring */}
                <div className="absolute top-4 right-4 w-12 h-12 rounded-full border-4 border-white/30 flex items-center justify-center">
                  <span className="text-xl font-bold text-white">{waitRequestTimer}</span>
                  <svg className="absolute inset-0 w-full h-full -rotate-90">
                    <circle
                      className="text-white"
                      strokeWidth="4"
                      strokeDasharray={100}
                      strokeDashoffset={100 - (waitRequestTimer / 10) * 100}
                      strokeLinecap="round"
                      stroke="currentColor"
                      fill="transparent"
                      r="20" cx="24" cy="24"
                    />
                  </svg>
                </div>

                <div className="relative z-10 mt-4">
                  <div className="w-16 h-16 bg-white rounded-full flex items-center justify-center shadow-lg mb-4 mx-auto animate-bounce">
                    <img
                      src={`https://api.dicebear.com/7.x/avataaars/svg?seed=${activeWaitRequest.studentName}`}
                      alt={activeWaitRequest.studentName}
                      className="w-12 h-12 rounded-full"
                    />
                  </div>
                  <h2 className="text-2xl font-bold text-center text-white mb-1">
                    {activeWaitRequest.studentName}
                  </h2>
                  <p className="text-blue-100 text-center text-sm font-medium uppercase tracking-wide">
                    Waiting Request • <span className="text-white font-bold">{activeWaitRequest.stop_name}</span>
                  </p>
                  <p className="text-white/80 text-center text-xs mt-2">
                    Bus is nearby! Waiting for you to accept...
                  </p>
                </div>
              </div>

              <CardContent className="p-6 pt-8 -mt-6 bg-white dark:bg-gray-900 rounded-t-3xl relative z-0">
                <p className="text-center text-gray-600 dark:text-gray-400 mb-6 font-medium">
                  Has stopped near {activeWaitRequest.stop_name}. Can you wait 2 minutes?
                </p>

                <div className="grid grid-cols-2 gap-4">
                  <Button
                    onClick={() => handleRespondToWaitRequest('rejected')}
                    variant="outline"
                    className="h-14 rounded-xl border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700 hover:border-red-300 font-bold text-lg"
                  >
                    Reject
                  </Button>
                  <Button
                    onClick={() => handleRespondToWaitRequest('accepted')}
                    className="h-14 rounded-xl bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-600 hover:to-emerald-700 text-white font-bold text-lg shadow-lg shadow-green-500/30"
                  >
                    Accept
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        )}
        {/* Active Trip Mode: Display Driver Cockpit HUD or Interactive Live Map */}
        {tripActive ? (
          <div className="flex-1 w-full h-full flex flex-col min-h-0 relative overflow-hidden bg-slate-50 dark:bg-[#0a0f1f]">
            {/* Static ambient gradient — zero blur filter */}
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background:
                  'radial-gradient(600px circle at 10% 10%, rgba(37,99,235,0.10), transparent 60%), radial-gradient(600px circle at 90% 90%, rgba(79,70,229,0.10), transparent 60%)',
              }}
            />

            {/* Summary View (Battery saver) */}
            {tripViewMode === 'cockpit' ? (
              <div className="flex-1 w-full min-h-0 overflow-y-auto px-3 sm:px-6 py-4 space-y-4 custom-scrollbar flex flex-col justify-between bg-slate-50 dark:bg-zinc-950">
                <div className="space-y-4">
                  {/* Bus, Route & Speed Card */}
                  <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl p-4 shadow-xs space-y-3">
                    <div className="flex items-center gap-2.5">
                      <div className="p-2 rounded-xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400">
                        <Bus className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs text-slate-500 dark:text-zinc-400">Bus</p>
                        <h2 className="text-lg font-semibold text-slate-900 dark:text-white truncate">
                          {formatBusDisplay(busData?.id || busData?.busId, busData?.busNumber || busData?.bus_number)}
                        </h2>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="p-3 rounded-xl bg-slate-50 dark:bg-zinc-800/60 border border-slate-100 dark:border-zinc-800 flex items-center gap-2.5 min-w-0">
                        <MapPin className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                        <div className="min-w-0">
                          <p className="text-[11px] text-slate-500 dark:text-zinc-400">Nearest</p>
                          <p className="text-xs sm:text-sm font-medium text-slate-900 dark:text-zinc-100 truncate">
                            {getNearestWaitingDistanceLabel(currentLocation, formattedWaitingStudents)}
                          </p>
                        </div>
                      </div>

                      <div className="p-3 rounded-xl bg-slate-50 dark:bg-zinc-800/60 border border-slate-100 dark:border-zinc-800 flex items-center gap-2.5 min-w-0">
                        <Activity className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        <div className="min-w-0">
                          <p className="text-[11px] text-slate-500 dark:text-zinc-400">Speed</p>
                          <p className="text-xs sm:text-sm font-medium text-slate-900 dark:text-zinc-100 truncate">
                            {speed ? Math.round(speed) : 0} km/h
                          </p>
                        </div>
                      </div>
                    </div>

                    {isNativeTrackingCapable && nativeStatus && !isBackgroundTrackingReady(nativeStatus) && (
                      <div
                        role="status"
                        className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 flex items-center justify-between gap-2.5"
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          <ShieldCheck className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                              Background tracking needs setup
                            </p>
                            <p className="text-[11px] text-amber-800/90 dark:text-amber-300/80 leading-snug">
                              Allow background location & unrestricted battery so GPS keeps sharing during calls or when minimized.
                            </p>
                          </div>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          disabled={configuringNativeBg}
                          onClick={() => void handleConfigureNativeBackground()}
                          className="shrink-0 h-9 px-3 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded-lg cursor-pointer"
                        >
                          {configuringNativeBg ? 'Fixing...' : 'Fix'}
                        </Button>
                      </div>
                    )}
                  </div>

                  {/* Waiting Students Card */}
                  <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl p-4 shadow-xs flex flex-col">
                    <div className="flex items-center justify-between gap-3 mb-3 flex-nowrap">
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <Users className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                          Waiting students ({formattedWaitingStudents.length})
                        </h3>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={autoAcceptRequests}
                        onClick={() => setAutoAcceptRequests((prev) => !prev)}
                        className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-zinc-200 shrink-0 whitespace-nowrap cursor-pointer"
                      >
                        <span className="font-medium">Auto accept</span>
                        <span
                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                            autoAcceptRequests ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-zinc-700'
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                              autoAcceptRequests ? 'translate-x-4.5' : 'translate-x-1'
                            }`}
                          />
                        </span>
                      </button>
                    </div>

                    <div className="space-y-2.5 overflow-y-auto max-h-[min(320px,38dvh)] pr-1 custom-scrollbar">
                      {formattedWaitingStudents.length === 0 && blockedStudents.length === 0 ? (
                        <div className="py-8 px-4 flex flex-col items-center justify-center text-center rounded-xl bg-slate-50 dark:bg-zinc-800/40 border border-slate-100 dark:border-zinc-800">
                          <CheckCircle className="w-6 h-6 text-emerald-500 mb-2" />
                          <p className="text-sm font-medium text-slate-900 dark:text-white">No waiting students</p>
                          <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1 max-w-sm">
                            Pickup requests will appear here when a student signals your bus.
                          </p>
                        </div>
                      ) : (
                        <>
                          {formattedWaitingStudents.map((st) => {
                            const uid = st.student_uid || st.studentUid || '';
                            const isBlockingThis = blockingStudentUid === uid && uid !== '';
                            const isPending = blockActionPendingUid === uid;
                            const isAcknowledged = st.status === 'acknowledged';

                            return (
                              <div
                                key={st.id}
                                className="bg-slate-50/90 dark:bg-zinc-800/50 border border-slate-200 dark:border-zinc-700/80 rounded-xl p-3 space-y-2.5 transition-colors"
                              >
                                <div className="flex flex-col gap-2.5">
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                      <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                                        {st.student_name || 'Student'}
                                      </span>
                                    </div>
                                    <p className="text-xs text-slate-500 dark:text-zinc-400 flex items-center gap-1 mt-0.5 truncate">
                                      <MapPin className="w-3 h-3 shrink-0 text-blue-500" />
                                      <span className="truncate">{st.stop_name || 'Pickup location'}</span>
                                      {typeof st.distance === 'number' && Number.isFinite(st.distance) && (
                                        <span className="text-slate-400 dark:text-zinc-500 shrink-0">
                                          · {st.distance < 1 ? `${Math.round(st.distance * 1000)}m` : `${st.distance.toFixed(1)}km`}
                                        </span>
                                      )}
                                    </p>
                                  </div>

                                  <div className={`grid gap-1.5 ${isAcknowledged ? 'grid-cols-2' : 'grid-cols-3'}`}>
                                    {!isAcknowledged && (
                                      <Button
                                        size="sm"
                                        onClick={() => handleAcknowledgeFlag(st.id)}
                                        className="bg-blue-600 hover:bg-blue-700 text-white font-medium text-xs h-8 px-2 rounded-lg cursor-pointer gap-1 w-full"
                                      >
                                        <Check className="w-3.5 h-3.5 shrink-0" />
                                        <span>Accept</span>
                                      </Button>
                                    )}
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => handleDismissFlag(st.id)}
                                      aria-label={`Reject ${st.student_name || 'student'}`}
                                      className="bg-white hover:bg-slate-100 text-slate-700 border-slate-200 dark:bg-zinc-900 dark:hover:bg-zinc-800 dark:text-zinc-200 dark:border-zinc-700 font-medium text-xs h-8 px-2 rounded-lg cursor-pointer gap-1 w-full"
                                    >
                                      <X className="w-3.5 h-3.5 shrink-0" />
                                      <span>Reject</span>
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => {
                                        if (isBlockingThis) {
                                          setBlockingStudentUid(null);
                                        } else {
                                          setBlockingStudentUid(uid);
                                          setSelectedBlockHours(DEFAULT_BLOCK_DURATION_HOURS);
                                        }
                                      }}
                                      aria-label={`Block ${st.student_name || 'student'}`}
                                      className="bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:hover:bg-rose-900/50 dark:text-rose-300 dark:border-rose-800/60 font-medium text-xs h-8 px-2 rounded-lg cursor-pointer gap-1 w-full"
                                    >
                                      <Ban className="w-3.5 h-3.5 shrink-0" />
                                      <span>Block</span>
                                    </Button>
                                  </div>
                                </div>

                                {isBlockingThis && (
                                  <div className="pt-2 border-t border-rose-200/70 dark:border-rose-900/50 flex flex-col gap-2">
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="text-[11px] font-medium text-rose-700 dark:text-rose-300">
                                        Block duration (default 3 hours)
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => setBlockingStudentUid(null)}
                                        className="text-[11px] text-slate-500 hover:text-slate-700 dark:text-zinc-400 dark:hover:text-zinc-200 cursor-pointer"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      {BLOCK_DURATION_OPTIONS.map((opt) => (
                                        <button
                                          key={opt.hours}
                                          type="button"
                                          onClick={() => setSelectedBlockHours(opt.hours)}
                                          className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                                            selectedBlockHours === opt.hours
                                              ? 'bg-rose-600 text-white border-rose-600'
                                              : 'bg-white dark:bg-zinc-900 text-slate-700 dark:text-zinc-300 border-slate-200 dark:border-zinc-700 hover:border-rose-300 dark:hover:border-rose-700'
                                          }`}
                                        >
                                          {opt.shortLabel}
                                        </button>
                                      ))}
                                      <Button
                                        size="sm"
                                        disabled={isPending}
                                        onClick={() => void handleBlockStudent(uid, st.student_name, selectedBlockHours)}
                                        className="ml-auto bg-rose-600 hover:bg-rose-700 text-white text-xs h-7 px-3 rounded-lg cursor-pointer"
                                      >
                                        {isPending ? 'Blocking...' : 'Confirm block'}
                                      </Button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}

                          {blockedStudents.map((b) => {
                            const isPending = blockActionPendingUid === b.student_uid;
                            return (
                              <div
                                key={`blocked-${b.student_uid}`}
                                className="bg-rose-50/85 dark:bg-rose-950/25 border border-rose-200 dark:border-rose-900/50 rounded-xl p-3 flex items-center justify-between gap-3"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2">
                                    <span className="text-sm font-semibold text-rose-950 dark:text-rose-100 truncate">
                                      {b.studentName || b.student_uid}
                                    </span>
                                    <span className="text-[11px] font-medium text-rose-700 dark:text-rose-300 bg-rose-100/90 dark:bg-rose-900/50 px-1.5 py-0.5 rounded-md shrink-0">
                                      Blocked
                                    </span>
                                  </div>
                                  <p className="text-xs text-rose-700/80 dark:text-rose-300/80 flex items-center gap-1 mt-0.5 truncate">
                                    <Clock className="w-3 h-3 shrink-0" />
                                    <span>{formatBlockRemaining(b.expires_at)}</span>
                                  </p>
                                </div>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={isPending}
                                  onClick={() => void handleUnblockStudent(b.student_uid)}
                                  className="bg-white hover:bg-rose-100/70 text-rose-700 border-rose-300 dark:bg-zinc-900 dark:hover:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800 font-medium text-xs h-8 px-3 rounded-lg cursor-pointer shrink-0 gap-1"
                                >
                                  <Unlock className="w-3.5 h-3.5" />
                                  <span>{isPending ? 'Unblocking...' : 'Unblock'}</span>
                                </Button>
                              </div>
                            );
                          })}
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* Bottom Action Area */}
                <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-zinc-800">
                  <div className="grid grid-cols-2 gap-2.5">
                    <Button
                      onClick={() => setShowEndTripConfirm(true)}
                      className="h-12 bg-red-600 hover:bg-red-700 text-white rounded-xl font-medium text-sm flex items-center justify-center gap-2 shadow-sm active:scale-[0.98] transition-all cursor-pointer"
                    >
                      <StopCircle className="w-4 h-4" />
                      <span>End Trip</span>
                    </Button>
                    <Button
                      onClick={() => setIsScannerOpen(true)}
                      className="h-12 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-medium text-sm flex items-center justify-center gap-2 shadow-sm active:scale-[0.98] transition-all cursor-pointer"
                    >
                      <Scan className="w-4 h-4" />
                      <span>Scan Pass</span>
                    </Button>
                  </div>

                  <Button
                    onClick={() => {
                      setIsFullScreenMap(true);
                      setTripViewMode('map');
                    }}
                    variant="outline"
                    className="w-full h-11 bg-white dark:bg-zinc-900 border-slate-200 dark:border-zinc-700 hover:bg-slate-50 dark:hover:bg-zinc-800 text-slate-700 dark:text-zinc-200 font-medium text-xs rounded-xl cursor-pointer flex items-center justify-center gap-2"
                  >
                    <MapPin className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <span>Open Map</span>
                  </Button>
                </div>
              </div>
            ) : (
              /* View Mode 2: Direct Full-Screen Live Map (no intermediate view) */
              <div className="fixed inset-0 z-[10000] p-0">
                <div className="relative overflow-hidden h-[100dvh] w-screen rounded-none flex flex-col">
                  <LiveTrackingDriverMap
                    driverLocation={currentLocation}
                    waitingStudents={formattedWaitingStudents}
                    tripActive={true}
                    busId={busData?.id || busData?.busId}
                    busNumber={busData?.busNumber || busData?.bus_number}
                    routeName={routeData?.routeName || routeData?.route_name}
                    speed={speed}
                    accuracy={accuracy}
                    onQrScan={() => setIsScannerOpen(true)}
                    onAcknowledgeStudent={handleAcknowledgeFlag}
                    onMarkBoarded={handleMarkBoarded}
                    isFullScreen={true}
                    onToggleFullScreen={() => {
                      setIsFullScreenMap(false);
                      setTripViewMode('cockpit');
                    }}
                    showStatsOnMobile={true}
                    primaryActionLabel="End Trip"
                    primaryActionColor="red"
                    onPrimaryAction={() => setShowEndTripConfirm(true)}
                    onSwitchToCockpit={() => {
                      setIsFullScreenMap(false);
                      setTripViewMode('cockpit');
                    }}
                    onMapThemeChange={setDriverMapTheme}
                  />
                </div>
              </div>
            )}
          </div>
        ) : (
          /* Inactive Mode: Show Start Trip card centered, unscrollable */
          <div className="w-full h-full flex-1 flex items-center justify-center p-3 sm:p-6 overflow-hidden animate-fade-in">
            <div className="w-full max-w-sm sm:max-w-md mx-auto rounded-3xl border border-gray-200/60 dark:border-white/10 bg-white/80 dark:bg-[#12141c]/90 backdrop-blur-xl shadow-xl p-5 sm:p-8 text-center flex flex-col items-center">
              <div className="w-16 h-16 rounded-2xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center mb-4">
                <Bus className="h-8 w-8" />
              </div>

              <h1 className="text-xl sm:text-2xl font-bold text-gray-900 dark:text-white tracking-tight">Start Your Trip</h1>
              <p className="text-xs sm:text-sm text-gray-500 dark:text-gray-400 mt-1 font-medium">Ready to broadcast live location to students</p>

              <div className="w-full my-6 p-4 rounded-2xl bg-gray-50/70 dark:bg-white/[0.03] border border-gray-100 dark:border-white/5 space-y-3 text-left">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500 dark:text-gray-400 font-medium">Assigned Bus</span>
                  <span className="text-sm font-bold text-gray-900 dark:text-white">{busData?.busNumber || busData?.bus_number || 'Bus Assigned'}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500 dark:text-gray-400 font-medium">Assigned Route</span>
                  <span className="text-sm font-bold text-gray-900 dark:text-white truncate max-w-[200px]">{routeData?.routeName || routeData?.route_name || 'Assigned route'}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-gray-500 dark:text-gray-400 font-medium shrink-0">Shift</span>
                  {isDualShiftDriver ? (
                    <Select
                      value={selectedShift === 'Evening' ? 'Evening' : 'Morning'}
                      onValueChange={(value) => setSelectedShift(value as 'Morning' | 'Evening')}
                    >
                      <SelectTrigger
                        aria-label="Select trip shift"
                        className="h-8 w-[148px] text-xs font-semibold rounded-lg bg-white dark:bg-zinc-900 border-gray-200 dark:border-zinc-700 text-gray-900 dark:text-white focus:ring-1 focus:ring-blue-500/40 focus:border-blue-500"
                      >
                        <SelectValue placeholder="Choose shift" />
                      </SelectTrigger>
                      <SelectContent
                        align="end"
                        className="z-[10002] bg-white dark:bg-zinc-900 border-gray-200 dark:border-zinc-800 rounded-xl"
                      >
                        <SelectItem value="Morning" className="text-xs cursor-pointer">
                          Morning Shift
                        </SelectItem>
                        <SelectItem value="Evening" className="text-xs cursor-pointer">
                          Evening Shift
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  ) : (
                    <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400">
                      {assignedDriverShift ? `${assignedDriverShift} Shift` : (driverData?.shift || busData?.shift || 'Scheduled')}
                    </span>
                  )}
                </div>
              </div>

              <Button
                onClick={handleStartTrip}
                disabled={loading || initiatingTrip}
                className="w-full py-3.5 h-auto text-base font-bold rounded-2xl bg-blue-600 hover:bg-blue-700 text-white shadow-lg shadow-blue-500/20 active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center gap-2"
              >
                {initiatingTrip ? <Loader2 className="h-5 w-5 animate-spin" /> : <PlayCircle className="h-5 w-5" />}
                <span>{initiatingTrip ? 'Starting Trip...' : 'Start Trip'}</span>
              </Button>

              {isNativeTrackingCapable && nativeStatus ? (
                isBackgroundTrackingReady(nativeStatus) ? (
                  <div className="mt-3 w-full rounded-xl bg-emerald-50/80 dark:bg-emerald-950/25 border border-emerald-200/80 dark:border-emerald-800/50 px-3 py-2 flex items-center justify-center gap-2 text-[11px] font-medium text-emerald-800 dark:text-emerald-300">
                    <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span>Background GPS active — keeps sharing when minimized or on calls.</span>
                  </div>
                ) : (
                  <div className="mt-3 w-full rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/50 p-3 text-left space-y-2">
                    <div className="flex items-start gap-2">
                      <ShieldCheck className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                          Enable Background GPS Protection
                        </p>
                        <p className="text-[11px] text-amber-800/90 dark:text-amber-300/80 leading-snug mt-0.5">
                          Missing:{' '}
                          {[
                            !nativeStatus.locationServicesEnabled && 'Device GPS',
                            nativeStatus.notifications !== 'granted' && 'Trip Notification',
                            nativeStatus.backgroundLocation !== 'granted' &&
                              nativeStatus.backgroundLocation !== 'not_required' &&
                              'Background Location ("Allow all the time")',
                            !nativeStatus.batteryOptimizationIgnored && 'Unrestricted Battery',
                          ]
                            .filter(Boolean)
                            .join(', ')}
                          .
                        </p>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={configuringNativeBg}
                      onClick={() => void handleConfigureNativeBackground()}
                      className="w-full h-9 text-xs font-semibold rounded-lg border-amber-300 dark:border-amber-700 bg-white dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 hover:bg-amber-100/60 cursor-pointer flex items-center justify-center gap-1.5"
                    >
                      <BatteryCharging className="h-3.5 w-3.5" />
                      <span>{configuringNativeBg ? 'Configuring permissions...' : 'Allow Background Tracking'}</span>
                    </Button>
                  </div>
                )
              ) : (
                <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-3 font-medium">
                  Keep this page visible and your screen on. Browser GPS can stop during calls, app switching, screen lock, or app closure.
                </p>
              )}
            </div>
          </div>
        )}

        {/* Browser Compatibility Banner */}
        <BrowserCompatibilityBanner />

        {/* Reconnecting Network Banner */}
        {tripActive && isNetworkOffline && (
          <div className="fixed top-16 left-0 right-0 z-[9999] mx-auto max-w-md px-4 pointer-events-none">
            <div className="bg-amber-500/95 text-white text-xs font-semibold px-4 py-2.5 rounded-2xl shadow-xl flex items-center justify-center gap-2 backdrop-blur-md border border-white/20 animate-pulse pointer-events-auto">
              <AlertCircle className="w-4 h-4 shrink-0 text-white" />
              <span>Reconnecting network — trip still active</span>
            </div>
          </div>
        )}

        {/* Notification Permission Banner */}


        {/* Fullscreen overlay to cover navbar when scanner is open */}
        {isScannerOpen && isFullScreenMap && (
          <div className="fixed inset-0 z-[10001] bg-black/60 backdrop-blur-sm pointer-events-none" />
        )}

        <BusPassScannerModal
          isOpen={isScannerOpen}
          onClose={() => setIsScannerOpen(false)}
          theme={effectiveOverlayTheme}
          onScanSuccess={(result) => {
            // Toast removed as per request
          }}
        />

        {/* END TRIP CONFIRMATION MODAL (follows map theme in fullscreen, app theme in cockpit) */}
        {showEndTripConfirm && (
          <div className={`fixed inset-0 z-[10003] flex items-center justify-center p-4 backdrop-blur-md animate-in fade-in duration-200 ${
            effectiveOverlayTheme === 'dark' ? 'bg-black/70' : 'bg-slate-900/40'
          }`}>
            <Card className={`max-w-sm w-full border rounded-3xl overflow-hidden shadow-2xl relative ${
              effectiveOverlayTheme === 'dark'
                ? 'border-white/10 bg-[#0c101d] text-white'
                : 'border-slate-200 bg-white text-slate-900'
            }`}>
              <div className="p-6 text-center space-y-4">
                <div className={`w-16 h-16 mx-auto rounded-2xl border flex items-center justify-center ${
                  effectiveOverlayTheme === 'dark'
                    ? 'bg-red-500/10 border-red-500/20 text-red-400'
                    : 'bg-red-50 border-red-200 text-red-600'
                }`}>
                  <StopCircle className="w-8 h-8" />
                </div>
                <div>
                  <h3 className={`text-xl font-black ${
                    effectiveOverlayTheme === 'dark' ? 'text-white' : 'text-slate-900'
                  }`}>End Current Trip?</h3>
                  <p className={`text-xs mt-1.5 leading-relaxed ${
                    effectiveOverlayTheme === 'dark' ? 'text-slate-400' : 'text-slate-600'
                  }`}>
                    This will finalize stop dwell proofs, stop live GPS broadcasting for <span className={`font-bold ${
                      effectiveOverlayTheme === 'dark' ? 'text-white' : 'text-slate-900'
                    }`}>Bus {formatIdForDisplay(busData?.busNumber || busData?.bus_number || 'N/A')}</span>, and release the bus session.
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-3 pt-2">
                  <Button
                    onClick={() => setShowEndTripConfirm(false)}
                    variant="outline"
                    className={`h-12 rounded-xl font-bold text-sm cursor-pointer ${
                      effectiveOverlayTheme === 'dark'
                        ? 'bg-white/5 border-white/10 text-slate-300 hover:text-white hover:bg-white/10'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    Cancel
                  </Button>
                  <Button
                    onClick={() => {
                      setShowEndTripConfirm(false);
                      handleEndTrip();
                    }}
                    disabled={loading}
                    className="h-12 rounded-xl bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white font-bold text-sm shadow-lg shadow-red-600/30 cursor-pointer"
                  >
                    {loading ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : "Yes, End Trip"}
                  </Button>
                </div>
              </div>
            </Card>
          </div>
        )}

        {/* START TRIP SELECTION MODAL / CARD (Development only) */}
        {!isProduction && showStartTripModal && !tripActive && (
          <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-black/60">
            <Card className="w-full max-w-md bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 shadow-lg rounded-2xl overflow-hidden">
              <CardHeader className="bg-emerald-600 text-white p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="p-2 bg-white/20 rounded-xl">
                      <Bus className="h-5 w-5 text-white" />
                    </div>
                    <div>
                      <CardTitle className="text-lg font-bold text-white">Start New Trip</CardTitle>
                      <p className="text-xs text-emerald-100 font-normal">Select bus & shift to begin tracking</p>
                    </div>
                  </div>
                  <button
                    onClick={() => setShowStartTripModal(false)}
                    className="p-1 rounded-full hover:bg-white/20 text-white/80 hover:text-white transition-colors"
                  >
                    <XCircle className="h-5 w-5" />
                  </button>
                </div>
              </CardHeader>

              <CardContent className="p-5 space-y-5">
                {/* BUS SELECTION */}
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-gray-600 dark:text-gray-400 flex items-center gap-1.5">
                    <Bus className="h-4 w-4 text-emerald-600" />
                    Select Bus
                  </label>

                  {fetchingBuses ? (
                    <div className="flex items-center justify-center p-3 bg-gray-50 dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
                      <Loader2 className="h-4 w-4 text-emerald-600 animate-spin mr-2" />
                      <span className="text-xs text-gray-500">Loading buses...</span>
                    </div>
                  ) : availableBuses.length > 0 ? (
                    <select
                      value={selectedBusId}
                      onChange={(e) => setSelectedBusId(e.target.value)}
                      className="w-full px-3 py-2.5 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl text-sm font-medium text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    >
                      {availableBuses.map((bus: any) => {
                        const isInTrip = !!bus.isInTrip || !!bus.is_in_trip;
                        return (
                          <option key={bus.id} value={bus.id}>
                            Bus {bus.bus_number || bus.busNumber} — {bus.route_name || bus.routeName || 'Standard Route'}
                            {isInTrip ? ' 🔄 (Ready for Handover)' : ''}
                          </option>
                        );
                      })}
                    </select>
                  ) : (
                    <div className="p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl text-xs text-amber-700 dark:text-amber-400">
                      No active buses found. Defaulting to assigned bus.
                    </div>
                  )}
                </div>

                {/* SHIFT SELECTION */}
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-gray-600 dark:text-gray-400 flex items-center gap-1.5">
                    <Clock className="h-4 w-4 text-emerald-600" />
                    {isDualShiftDriver ? 'Select Trip Shift' : 'Assigned Shift'}
                  </label>

                  {isDualShiftDriver ? (
                    <Select
                      value={selectedShift === 'Evening' ? 'Evening' : 'Morning'}
                      onValueChange={(value) => setSelectedShift(value as 'Morning' | 'Evening')}
                    >
                      <SelectTrigger
                        aria-label="Select trip shift"
                        className="w-full h-10 bg-gray-50 dark:bg-gray-800 border-gray-200 dark:border-gray-700 rounded-xl text-sm font-medium text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                      >
                        <SelectValue placeholder="Choose shift" />
                      </SelectTrigger>
                      <SelectContent className="z-[10002] bg-white dark:bg-zinc-900 border-gray-200 dark:border-zinc-800 rounded-xl">
                        <SelectItem value="Morning" className="text-sm cursor-pointer">
                          <span className="flex items-center gap-2">
                            <Sun className="h-4 w-4 text-amber-500" />
                            Morning Shift
                          </span>
                        </SelectItem>
                        <SelectItem value="Evening" className="text-sm cursor-pointer">
                          <span className="flex items-center gap-2">
                            <Moon className="h-4 w-4 text-indigo-500" />
                            Evening Shift
                          </span>
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  ) : (
                    <div className="w-full px-3.5 py-2.5 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl text-sm font-semibold text-gray-900 dark:text-white flex items-center justify-between">
                      <span className="flex items-center gap-2">
                        {assignedDriverShift === 'Evening' ? (
                          <Moon className="h-4 w-4 text-indigo-500" />
                        ) : (
                          <Sun className="h-4 w-4 text-amber-500" />
                        )}
                        {assignedDriverShift ? `${assignedDriverShift} Shift` : (driverData?.shift || busData?.shift || 'Morning Shift')}
                      </span>
                      <span className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
                        Assigned
                      </span>
                    </div>
                  )}
                </div>

                {/* ACTION BUTTONS */}
                <div className="flex items-center gap-3 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setShowStartTripModal(false)}
                    className="flex-1 py-5 rounded-xl font-medium border-gray-300 dark:border-gray-700"
                  >
                    Cancel
                  </Button>

                  <Button
                    type="button"
                    onClick={() => void handleConfirmInitiateTrip()}
                    disabled={initiatingTrip || !selectedBusId}
                    className="flex-1 py-5 rounded-xl font-semibold bg-emerald-600 hover:bg-emerald-700 text-white"
                  >
                    {initiatingTrip ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin mr-2" />
                        Initiating...
                      </>
                    ) : (
                      <>
                        <PlayCircle className="h-4 w-4 mr-2" />
                        Confirm & Start
                      </>
                    )}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        )}
      </div>
    </ErrorBoundary>
    </LocationPermissionGate>
  );
}
