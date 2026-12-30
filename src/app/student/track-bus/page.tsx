"use client";

import ErrorBoundary from "@/components/ErrorBoundary";
import { MapContainerSkeleton } from "@/components/LoadingSpinner";
import TransportEntitlementGuard from "@/components/transport/TransportEntitlementGuard";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuth } from "@/contexts/auth-context";
import { useToast } from "@/contexts/toast-context";
import { WebSocketClient } from '@/domains/realtime/ws-client';
import { getClientWsUrl } from '@/domains/realtime';
import { BUS_FIX_MAX_AGE_MS, isFreshBusFix } from "@/lib/maps/location-display-guards";
import { parseTimestampMs, shouldApplyTripSnapshot } from '@/domains/realtime/location-packet-guard';
import { useBusLocation } from '@/hooks/useBusLocation';
import {
  getBusById,
  getRouteById
} from "@/lib/dataService";
import { getCachedStudentDashboard, setCachedStudentDashboard } from "@/lib/student-cache";
import { formatIdForDisplay, isMatchingBusId, isShiftCompatible } from "@/lib/utils";
import {
  AlertCircle,
  Bus,
  ChevronDown,
  ChevronUp,
  Clock,
  Flag,
  MoreVertical,
  Navigation,
  QrCode,
  X,
  XCircle
} from "lucide-react";
import dynamic from "next/dynamic";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

const LiveTrackingBusMap = dynamic(() => import("@/components/maps/LiveTrackingBusMap"), {
  ssr: false,
  loading: () => <div className="h-full bg-gradient-to-br from-gray-100 to-gray-200 dark:from-gray-800 dark:to-gray-900 rounded-3xl animate-pulse" />
});

// Dynamically import QRCodeCanvas for inline QR display
const QRCodeCanvas = dynamic(
  () => import('qrcode.react').then((mod) => mod.QRCodeCanvas),
  { ssr: false }
);

// Default map center for Guwahati (Panikhaiti / ADTU campus)
const DEFAULT_CENTER: [number, number] = [
  parseFloat(process.env.NEXT_PUBLIC_DEFAULT_MAP_CENTER_LAT || "26.1440"),
  parseFloat(process.env.NEXT_PUBLIC_DEFAULT_MAP_CENTER_LNG || "91.7360")
];

import { useScreenWakeLock } from '@/hooks/useScreenWakeLock';

function TrackBusLive() {
  const { currentUser, userData, loading } = useAuth();
  const router = useRouter();

  const { addToast } = useToast();

  const initialCache = typeof window !== 'undefined' ? getCachedStudentDashboard(currentUser?.uid || userData?.uid) : null;
  const [studentData, setStudentData] = useState<any>(() => initialCache?.data?.student ?? userData ?? null);
  const [busData, setBusData] = useState<any>(() => initialCache?.data?.bus ?? null);
  const [routeData, setRouteData] = useState<any>(() => initialCache?.data?.route ?? null);
  const [busLocation, setBusLocation] = useState<any>(null);
  const [studentLocation, setStudentLocation] = useState<any>(null);

  // Acquire and update student's live location so distance/ETA calculate without waiting for a flag
  useEffect(() => {
    if (typeof window === 'undefined' || !('geolocation' in navigator)) return;
    let active = true;
    const onPos = (pos: GeolocationPosition) => {
      if (!active) return;
      setStudentLocation({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
      });
    };
    const onErr = () => {
      // Non-fatal: permission may be denied or GPS temporarily unavailable
    };
    const opts: PositionOptions = {
      enableHighAccuracy: false,
      timeout: 15000,
      maximumAge: 30000,
    };
    navigator.geolocation.getCurrentPosition(onPos, onErr, opts);
    const watchId = navigator.geolocation.watchPosition(onPos, onErr, opts);
    return () => {
      active = false;
      navigator.geolocation.clearWatch(watchId);
    };
  }, []);
  const [mapCenter, setMapCenter] = useState<[number, number]>(DEFAULT_CENTER);
  const [dataLoading, setDataLoading] = useState(() => !initialCache?.data?.bus);
  const [submittingFlag, setSubmittingFlag] = useState(false);
  const [isWaiting, setIsWaiting] = useState(false);
  const [currentFlagId, setCurrentFlagId] = useState<string | null>(null);
  const [flagStatus, setFlagStatus] = useState<'raised' | 'waiting' | 'acknowledged' | 'boarded' | null>(null);
  const [pickupBlocked, setPickupBlocked] = useState<{ active: boolean; expires_at?: string | null } | null>(null);
  const [eta, setEta] = useState<string | null>(null);
  const [distanceToBus, setDistanceToBus] = useState<number | null>(null);
  const [tripActive, setTripActive] = useState<boolean | null>(null);
  const fixTime = parseTimestampMs(busLocation?.timestamp);
  const [expiredFixTime, setExpiredFixTime] = useState(0);
  const hasFreshFix = fixTime !== expiredFixTime && isFreshBusFix(fixTime);
  useEffect(() => {
    if (!isFreshBusFix(fixTime)) return;
    const expire = () => setExpiredFixTime(fixTime);
    const timer = setTimeout(expire, Math.max(0, fixTime + BUS_FIX_MAX_AGE_MS - Date.now()));
    const onResume = () => { if (!isFreshBusFix(fixTime)) expire(); };
    document.addEventListener('visibilitychange', onResume);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [fixTime]);
  const [wsClientReady, setWsClientReady] = useState(false);

  const [showManualLocation, setShowManualLocation] = useState(false);
  const [isFullScreenMap, setIsFullScreenMap] = useState(false);
  const [isOverlayMounted, setIsOverlayMounted] = useState(false);
  const [showQrCode, setShowQrCode] = useState(false); // Show student's QR code
  const [studentMapTheme, setStudentMapTheme] = useState<'light' | 'dark'>('dark');
  const [showHowItWorks, setShowHowItWorks] = useState(true);

  const mapSlotRef = useRef<HTMLDivElement | null>(null);
  const mapShellRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const raf2Ref = useRef<number | null>(null);
  const exitTimerRef = useRef<number | null>(null);
  const prevFullscreenRef = useRef(false);

  // Keep screen awake ONLY when actively tracking a live trip, waiting, or in full-screen map mode
  useScreenWakeLock(tripActive || isWaiting || isFullScreenMap);

  // New state for the 10s countdown
  const [pendingRaise, setPendingRaise] = useState(false);
  const [countdown, setCountdown] = useState(5);

  const handleRaiseWaitingFlagRef = useRef<(() => Promise<void>) | null>(null);
  const isSubmittingFlagRef = useRef(false);

  const autoOpenedFullscreenRef = useRef(false);
  const fullscreenHistoryPushedRef = useRef(false);

  const isInitialLoading = loading || (dataLoading && !busData);

  // Auto-open full-screen once when an active trip is detected, after the card
  // settles & paints so the transition feels intentional and fluid.
  useEffect(() => {
    if (isInitialLoading || !busData) return;

    if (tripActive && !autoOpenedFullscreenRef.current) {
      const timer = window.setTimeout(() => {
        if (!autoOpenedFullscreenRef.current) {
          autoOpenedFullscreenRef.current = true;
          setIsOverlayMounted(true);
          setIsFullScreenMap(true);
        }
      }, 180);
      return () => window.clearTimeout(timer);
    }

    if (!tripActive) {
      autoOpenedFullscreenRef.current = false;
      if (isFullScreenMap) {
        setIsFullScreenMap(false);
      }
    }
  }, [tripActive, isFullScreenMap, isInitialLoading, busData]);

  const handleToggleFullScreen = useCallback(() => {
    setIsFullScreenMap((prev) => {
      const next = !prev;
      if (next) setIsOverlayMounted(true);
      return next;
    });
  }, []);

  // Compositor-only GPU transform + opacity transition (zero clip-path, zero layout shift).
  // Double-rAF on enter lets MapLibre finish its single WebGL resize BEFORE the visible
  // slide + fade starts, keeping every visible frame locked at 60/120fps.
  useLayoutEffect(() => {
    const shell = mapShellRef.current;
    const backdrop = backdropRef.current;
    const wasFullScreen = prevFullscreenRef.current;
    prevFullscreenRef.current = isFullScreenMap;

    if (!shell || wasFullScreen === isFullScreenMap) return;

    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    if (raf2Ref.current !== null) cancelAnimationFrame(raf2Ref.current);
    if (exitTimerRef.current !== null) window.clearTimeout(exitTimerRef.current);

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (isFullScreenMap) {
      setIsOverlayMounted(true);
      if (prefersReducedMotion) {
        shell.style.transition = '';
        shell.style.transform = '';
        shell.style.opacity = '1';
        if (backdrop) backdrop.style.opacity = '1';
        window.dispatchEvent(new Event('resize'));
        return;
      }

      // Stage hidden start state synchronously before paint (while WebGL resizes once)
      shell.style.transition = 'none';
      shell.style.transform = 'translate3d(0, 22px, 0) scale(0.965)';
      shell.style.opacity = '0';
      if (backdrop) {
        backdrop.style.transition = 'none';
        backdrop.style.opacity = '0';
      }

      rafRef.current = requestAnimationFrame(() => {
        window.dispatchEvent(new Event('resize'));
        raf2Ref.current = requestAnimationFrame(() => {
          shell.style.transition =
            'transform 280ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms cubic-bezier(0.22, 1, 0.36, 1)';
          shell.style.transform = 'translate3d(0, 0, 0) scale(1)';
          shell.style.opacity = '1';
          if (backdrop) {
            backdrop.style.transition = 'opacity 240ms cubic-bezier(0.22, 1, 0.36, 1)';
            backdrop.style.opacity = '1';
          }
        });
      });
    } else {
      if (prefersReducedMotion) {
        setIsOverlayMounted(false);
        shell.style.transition = '';
        shell.style.transform = '';
        shell.style.opacity = '1';
        if (backdrop) backdrop.style.opacity = '0';
        window.dispatchEvent(new Event('resize'));
        return;
      }

      // Fast, clean GPU fade + subtle drop out of fullscreen
      shell.style.transition =
        'transform 200ms cubic-bezier(0.4, 0, 1, 1), opacity 180ms cubic-bezier(0.4, 0, 1, 1)';
      shell.style.transform = 'translate3d(0, 18px, 0) scale(0.975)';
      shell.style.opacity = '0';
      if (backdrop) {
        backdrop.style.transition = 'opacity 180ms cubic-bezier(0.4, 0, 1, 1)';
        backdrop.style.opacity = '0';
      }

      exitTimerRef.current = window.setTimeout(() => {
        setIsOverlayMounted(false);
        // Settle the inline card back in smoothly after the single exit resize
        shell.style.transition = 'none';
        shell.style.transform = 'translate3d(0, 0, 0) scale(1)';
        shell.style.opacity = '0';
        rafRef.current = requestAnimationFrame(() => {
          window.dispatchEvent(new Event('resize'));
          raf2Ref.current = requestAnimationFrame(() => {
            shell.style.transition = 'opacity 180ms ease-out';
            shell.style.opacity = '1';
          });
        });
      }, 210);
    }
  }, [isFullScreenMap]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (raf2Ref.current !== null) cancelAnimationFrame(raf2Ref.current);
      if (exitTimerRef.current !== null) window.clearTimeout(exitTimerRef.current);
    };
  }, []);

  // Phone back button exits full-screen instead of leaving the page
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (isFullScreenMap && !fullscreenHistoryPushedRef.current) {
      window.history.pushState({ itmsMapFullscreen: true }, '');
      fullscreenHistoryPushedRef.current = true;
    }

    const onPopState = () => {
      if (isFullScreenMap) {
        fullscreenHistoryPushedRef.current = false;
        setIsFullScreenMap(false);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
    };
  }, [isFullScreenMap]);

  // Handle countdown timer - using ref to avoid dependency on handleRaiseWaitingFlag
  useEffect(() => {
    let interval: NodeJS.Timeout | undefined;

    if (pendingRaise && countdown > 0) {
      interval = setInterval(() => {
        setCountdown((prev) => prev - 1);
      }, 1000);
    } else if (pendingRaise && countdown === 0) {
      // Countdown finished, trigger the actual raise using ref
      if (handleRaiseWaitingFlagRef.current) {
        handleRaiseWaitingFlagRef.current();
      }
      setPendingRaise(false);
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [pendingRaise, countdown]);

  const hasShownLocationErrorRef = useRef(false);
  const intervalRef = useRef<NodeJS.Timeout | null>(null);
  const hasShownArrivalToastRef = useRef(false); // Track if 100m arrival toast shown
  const wsClientRef = useRef<WebSocketClient | null>(null);
  const lastWsTelemetryMsRef = useRef<number>(0);
  // wsClient is a STATE mirror of wsClientRef so effects that depend on the
  // client re-run when it becomes available. Refs are not reactive — passing
  // wsClientRef.current to useBusLocation always gives null on first render.
  const [wsClient, setWsClient] = useState<WebSocketClient | null>(null);




  // Student location is acquired only by the explicit pickup action below.
  // Viewing the bus never requests location permission or starts a GPS watch.

  // Fetch student data
  useEffect(() => {
    const fetchData = async () => {
      // Wait for auth to finish loading before checking
      if (loading) {
        console.log("⏳ Auth still loading, waiting...");
        return; // Still loading, don't redirect yet
      }

      // Now check if user is authenticated and is a student
      if (!currentUser?.uid || userData?.role !== "student") {
        console.log("🚫 Not authenticated or not a student, redirecting to login");
        router.push("/login");
        return;
      }

      try {
        // Hydrate immediately from shared student cache if present for this UID
        const cached = getCachedStudentDashboard(currentUser.uid);
        if (cached?.data) {
          if (cached.data.student) setStudentData(cached.data.student);
          if (cached.data.bus) setBusData(cached.data.bus);
          if (cached.data.route) setRouteData(cached.data.route);
          if (cached.data.bus) {
            setDataLoading(false);
          }
        }

        // Optimization: Use userData from context + dashboard-data fallback
        const student = cached?.data?.student || userData;
        setStudentData(student);

        const targetBusId = student?.busId || student?.bus_id;
        const targetRouteId = student?.routeId || student?.route_id;

        const queries = [];

        let fetchedBus: any = cached?.data?.bus || null;
        let fetchedRoute: any = cached?.data?.route || null;

        if (targetBusId && !cached?.isFresh) {
          const busPromise = getBusById(targetBusId).then(bus => {
            if (bus) {
              fetchedBus = bus;
              setBusData(bus);
              setDataLoading(false);
            }
            return bus;
          });
          queries.push(busPromise);
        }

        if (targetRouteId && !cached?.isFresh) {
          const routePromise = getRouteById(targetRouteId).then(route => {
            if (route) {
              fetchedRoute = route;
              setRouteData(route);
            }
            return route;
          });
          queries.push(routePromise);
        }

        // The versioned status snapshot owns pickup recovery.
        await Promise.all(queries);

        // Fallback: If bus or route is still missing, fetch comprehensive dashboard data from Supabase API
        if (!fetchedBus || !fetchedRoute) {
          try {
            const idToken = await currentUser.getIdToken();
            const dashRes = await fetch('/api/student/dashboard-data', {
              headers: { 'Authorization': `Bearer ${idToken}` }
            });
            if (dashRes.ok) {
              const dash = await dashRes.json();
              if (dash.student) setStudentData(dash.student);
              if (dash.bus) {
                fetchedBus = dash.bus;
                setBusData(dash.bus);
              }
              if (dash.route) {
                fetchedRoute = dash.route;
                setRouteData(dash.route);
              }
              setCachedStudentDashboard(currentUser.uid, dash);
            }
          } catch (dashErr) {
            console.error("Dashboard data fallback error:", dashErr);
          }
        } else if (!cached?.isFresh) {
          setCachedStudentDashboard(currentUser.uid, {
            ...(cached?.data || {}),
            student,
            bus: fetchedBus,
            route: fetchedRoute,
          });
        }

        setDataLoading(false);
      } catch (error) {
        console.error("Error fetching data:", error);
        addToast("Failed to load tracking data", "error");
        setDataLoading(false);
      }
    };

    fetchData();

    // Re-fetch data on window focus to handle bus reassignments
    const handleFocus = () => {
      if (document.visibilityState === 'visible') {
        fetchData();
      }
    };

    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [loading, currentUser, userData, router, addToast]);

  const targetBusId = busData?.id || busData?.busId || busData?.bus_id || studentData?.bus_id || studentData?.busId || '';

  // Create shared WebSocket client (single connection owner for all subscriptions)
  useEffect(() => {
    if (!currentUser) return;
    let cancelled = false;
    (async () => {
      try {
        const token = await currentUser.getIdToken();
        if (cancelled) return;
        const url = getClientWsUrl();
        const client = new WebSocketClient({ url, token });
        if (targetBusId) {
          client.setPresence({ busId: targetBusId });
        }
        wsClientRef.current = client;
        // Connect FIRST so the WS handshake starts, then expose the client
        // to React state so dependent effects (useBusLocation, subscription
        // effects) receive a real connected client instead of null.
        client.connect();
        if (!cancelled) {
          setWsClient(client);
          setWsClientReady(true);
        }
      } catch (err) {
        console.warn('[TrackBus] Failed to create WS client:', err);
      }
    })();
    return () => {
      cancelled = true;
      if (wsClientRef.current) {
        wsClientRef.current.disconnect();
        wsClientRef.current = null;
      }
      setWsClient(null);
      setWsClientReady(false);
    };
  }, [currentUser]);

  const [wsConnected, setWsConnected] = useState(false);
  const wsConnectedRef = useRef(wsConnected);
  useEffect(() => {
    wsConnectedRef.current = wsConnected;
  }, [wsConnected]);

  const activeTripIdRef = useRef<string | null>(null);
  const activeGenerationRef = useRef<number | null>(null);
  const endedGenerationRef = useRef<number | null>(null);
  const requestTripSnapshotRef = useRef<() => void>(() => {});
  const lastTerminalToastRef = useRef<string | null>(null);
  const addToastRef = useRef(addToast);
  const currentPickupIdRef = useRef(currentFlagId);
  useEffect(() => { currentPickupIdRef.current = currentFlagId; }, [currentFlagId]);
  useEffect(() => { addToastRef.current = addToast; }, [addToast]);
  useEffect(() => {
    setBusLocation(null);
    setTripActive(null);
    lastWsTelemetryMsRef.current = 0;
  }, [targetBusId, currentUser?.uid]);
  useEffect(() => {
    activeTripIdRef.current = null;
    activeGenerationRef.current = null;
    endedGenerationRef.current = null;
  }, [targetBusId, currentUser?.uid]);

  // Keep presence in sync on shared wsClient whenever targetBusId becomes available
  useEffect(() => {
    if (!wsClient || !targetBusId) return;
    wsClient.setPresence({ busId: targetBusId });
  }, [wsClient, targetBusId]);

  // Track live WebSocket connection health and reconcile state on reconnect
  useEffect(() => {
    if (!wsClient) {
      setWsConnected(false);
      return;
    }
    setWsConnected(wsClient.isConnected());

    return wsClient.onStatus((status) => setWsConnected(status === 'connected'));
  }, [wsClient, targetBusId, currentUser]);


  // Subscribe to per-student events (ack broadcasts, trip-end teardown)
  useEffect(() => {
    if (!currentUser?.uid) return;
    const client = wsClientRef.current;
    if (!client) return;

    const unsub = client.subscribe(`student_${currentUser.uid}`, (payload: any) => {
      const evt = payload.event;

      if (evt === 'wait_response') {
        if (!activeTripIdRef.current || payload.tripId !== activeTripIdRef.current ||
            !isMatchingBusId(payload.busId, targetBusId)) return;
        const msg = payload.response === 'accepted' ? 'Driver will wait for you!' : 'Driver could not wait. Please proceed to the stop.';
        addToast(msg, payload.response === 'accepted' ? 'success' : 'info');
        return;
      }

      if (evt?.startsWith('waiting_flag_') || evt === 'flag_acknowledged') {
        requestTripSnapshotRef.current();
      }
    });

    return () => { unsub(); };
  }, [currentUser?.uid, targetBusId, wsClientReady, addToast]);

  // Live packets and periodic authenticated snapshots share the same display timestamp guard.
  const hookBusLocation = useBusLocation(targetBusId, wsClient);


  // Update local busLocation state whenever hook location changes (monotonic guard)
  useEffect(() => {
    if (!hookBusLocation || !isMatchingBusId(hookBusLocation.busId, targetBusId)) return;
    if ((hookBusLocation.ownershipGeneration ?? -1) > (activeGenerationRef.current ?? -1)) {
      requestTripSnapshotRef.current();
      return;
    }
    if (!activeTripIdRef.current || hookBusLocation.tripId !== activeTripIdRef.current ||
        hookBusLocation.ownershipGeneration !== activeGenerationRef.current) return;
    lastWsTelemetryMsRef.current = Date.now();
    setBusLocation((prev: any) => {
      if (!prev || prev.tripId !== hookBusLocation.tripId || prev.ownershipGeneration !== hookBusLocation.ownershipGeneration) return hookBusLocation;
      const prevTs = parseTimestampMs(prev.timestamp);
      const hookTs = parseTimestampMs(hookBusLocation.timestamp);
      if (hookTs > prevTs) return hookBusLocation;
      return prev;
    });
  }, [hookBusLocation, targetBusId]);

  useEffect(() => {
    if (!busLocation) {
      (window as any).__itmsLastBusLocation = null;
      return;
    }
    const applied = { ...busLocation, appliedAtMs: Date.now() };
    (window as any).__itmsLastBusLocation = applied;
    (window as any).__itmsBusLocationHistory = ((window as any).__itmsBusLocationHistory || []).concat([applied]).slice(-100);
  }, [busLocation]);

  // Subscribe to trip status events via WebSocket
  useEffect(() => {
    if (!targetBusId || !wsClient) return;

    wsClient.setPresence({ busId: targetBusId });
    const unsubscribe = wsClient.subscribe(`trip-status-${targetBusId}`, () => requestTripSnapshotRef.current());
    return unsubscribe;
  }, [targetBusId, wsClient]);

  // Periodic authority checks also recover the last event if the socket stays connected.
  useEffect(() => {
    if (!targetBusId || !currentUser) return;

    let isMounted = true;
    let timerId: NodeJS.Timeout | null = null;
    let inFlight = false;
    let lastCheckTime = 0;
    let refreshRequested = false;

    const checkActiveTrip = async () => {
      if (!isMounted) return;
      if (inFlight) {
        refreshRequested = true;
        return;
      }
      if (timerId) clearTimeout(timerId);
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        if (isMounted) {
          timerId = setTimeout(checkActiveTrip, 5000);
        }
        return;
      }

      const now = Date.now();
      const hasRecentTelemetry = wsConnectedRef.current && (now - lastWsTelemetryMsRef.current < 20000);

      // Throttle rapid consecutive calls
      if (now - lastCheckTime < 2500) {
        if (isMounted) {
          timerId = setTimeout(checkActiveTrip, 3000);
        }
        return;
      }

      inFlight = true;
      lastCheckTime = now;

      try {
        const token = await currentUser?.getIdToken();
        const response = await fetch(`/api/student/trip-status?busId=${encodeURIComponent(targetBusId)}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          signal: AbortSignal.timeout(10_000),
        });

        if (!isMounted) return;
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            activeTripIdRef.current = null;
            setBusLocation(null);
            setTripActive(null);
          }
          return;
        }

        const result = await response.json();
        if (!isMounted || typeof result.tripActive !== 'boolean') return;
        const generation = result.authorityGeneration;
        if (!shouldApplyTripSnapshot(generation, result.tripActive, activeGenerationRef.current, endedGenerationRef.current)) return;
        if (result.tripActive && (!result.tripData?.tripId || result.tripData.ownershipGeneration !== generation)) return;

        if (result.pickupStatus !== 'unavailable') {
          const outcome = result.recentPickupOutcome;
          if (outcome?.status === 'boarded' && outcome.id === currentPickupIdRef.current
              && lastTerminalToastRef.current !== outcome.id) {
            lastTerminalToastRef.current = outcome.id;
            addToastRef.current("You've been marked boarded. Have a safe journey.", "success");
          }
          setIsWaiting(Boolean(result.activeWaitingFlag));
          setCurrentFlagId(result.activeWaitingFlag?.id ?? null);
          setFlagStatus(result.activeWaitingFlag?.status ?? (outcome?.status === 'boarded' ? 'boarded' : null));
          setPickupBlocked(result.pickupBlocked?.active ? result.pickupBlocked : null);
        }

        if (result.tripActive) {
          activeTripIdRef.current = result.tripData?.tripId || null;
          activeGenerationRef.current = generation;
          setTripActive(true);
          if (!result.tripData?.current_location) {
            setBusLocation(null);
          } else {
            const loc = result.tripData.current_location;
            if (loc && loc.lat && loc.lng && parseTimestampMs(loc.timestamp) > 0) {
              const newLoc = {
                busId: loc.busId || targetBusId,
                driverUid: loc.driverUid || result.tripData.driverUid || '',
                lat: Number(loc.lat),
                lng: Number(loc.lng),
                speed: loc.speed !== undefined ? Number(loc.speed) : 0,
                heading: loc.heading !== undefined ? Number(loc.heading) : 0,
                accuracy: loc.accuracy,
                timestamp: loc.timestamp,
                tripId: result.tripData.tripId,
                ownershipGeneration: generation,
              };

              setBusLocation((prev: any) => {
                if (!prev || prev.tripId !== newLoc.tripId || prev.ownershipGeneration !== generation) return newLoc;
                const prevTs = parseTimestampMs(prev.timestamp);
                const newTs = parseTimestampMs(newLoc.timestamp);
                if (newTs > prevTs) return newLoc;
                return prev;
              });

            }
          }
        } else {
          const hadActiveTrip = activeTripIdRef.current !== null;
          activeGenerationRef.current = generation;
          if (result.reason !== 'shift_mismatch') endedGenerationRef.current = generation;
          activeTripIdRef.current = null;
          setTripActive(false);
          setBusLocation(null);
          if (hadActiveTrip) {
            setIsFullScreenMap(false);
            setPendingRaise(false);
            setCountdown(5);
            isSubmittingFlagRef.current = false;
            setSubmittingFlag(false);
          }
          if (typeof window !== 'undefined') {
            (window as any).__itmsMarkerPosition = null;
          }
        }
      } catch (error) {
        if (isMounted && typeof document !== 'undefined' && document.visibilityState === 'visible') {
          console.warn("⚠️ Non-fatal issue checking active trip:", (error as Error)?.message || error);
        }
      } finally {
        inFlight = false;
        if (isMounted) {
          const nextDelay = refreshRequested ? 3000 : wsConnectedRef.current ? (hasRecentTelemetry ? 120000 : 25000) : 10000;
          refreshRequested = false;
          timerId = setTimeout(checkActiveTrip, nextDelay);
        }
      }
    };

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && isMounted) {
        if (timerId) clearTimeout(timerId);
        void checkActiveTrip();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    requestTripSnapshotRef.current = () => { void checkActiveTrip(); };
    window.addEventListener('online', handleVisibilityChange);
    void checkActiveTrip();

    return () => {
      isMounted = false;
      requestTripSnapshotRef.current = () => {};
      window.removeEventListener('online', handleVisibilityChange);
      if (timerId) clearTimeout(timerId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [targetBusId, currentUser, wsConnected]);

  // Calculate distance and ETA between bus and student
  useEffect(() => {
    if (!tripActive || !hasFreshFix || !busLocation) {
      setDistanceToBus(null);
      setEta(null);
      return;
    }

    // Haversine formula to calculate distance between two lat/lng points
    const calculateDistance = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
      const R = 6371; // Earth's radius in km
      const dLat = (lat2 - lat1) * Math.PI / 180;
      const dLon = (lon2 - lon1) * Math.PI / 180;
      const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
      const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      return R * c; // Distance in km
    };

    const busLat = busLocation.lat;
    const busLng = busLocation.lng;

    const targetLat = studentLocation?.lat;
    const targetLng = studentLocation?.lng;

    if (busLat && busLng && targetLat && targetLng) {
      const distance = calculateDistance(busLat, busLng, targetLat, targetLng);
      setDistanceToBus(distance);

      // Straight-line distance and instantaneous speed do not establish a road ETA.
      setEta(null);

      // Show toast when bus is within 100m (0.1 km) of the designated stop
      if (distance <= 0.1 && !hasShownArrivalToastRef.current && tripActive) {
        hasShownArrivalToastRef.current = true;
        addToast("Your bus is near your pickup location.", "success");
      }

      // Reset the toast flag when bus is more than 500m away (so it can show again on next approach)
      if (distance > 0.5) {
        hasShownArrivalToastRef.current = false;
      }
    }
  }, [busLocation, studentLocation, studentData, routeData, tripActive, hasFreshFix, addToast]);

  // Subscribe to waiting flag changes via WebSocket (bus-level channel)
  useEffect(() => {
    if (!currentUser?.uid || !targetBusId) return;
    const client = wsClientRef.current;
    if (!client) return;

    const unsub = client.subscribe(`waiting_flags_${targetBusId}`, (payload: any) => {
      if ((payload.student_uid || payload.studentUid) === currentUser.uid) requestTripSnapshotRef.current();
    });

    return () => { unsub(); };
  }, [currentUser?.uid, targetBusId, wsClientReady]);



  // Raise waiting flag
  const handleRaiseWaitingFlag = async () => {
    if (isSubmittingFlagRef.current) return;

    if (!currentUser || !busData) {
      addToast("Unable to raise flag - missing data", "error");
      return;
    }

    // Check if there's an active trip
    if (!tripActive) {
      addToast("Cannot raise waiting flag - no active trip. Please wait for the driver to start the trip.", "error");
      return;
    }

    isSubmittingFlagRef.current = true;
    setSubmittingFlag(true);

    try {
      // Alpha V1: Location is optional context — submit the waiting request even if GPS is unavailable.
      let position: GeolocationPosition | null = null;
      if (navigator.geolocation) {
        try {
          position = await new Promise<GeolocationPosition>((resolve, reject) => {
            navigator.geolocation.getCurrentPosition(
              (pos) => resolve(pos),
              reject,
              {
                enableHighAccuracy: false,
                timeout: 10000,
                maximumAge: 30000,
              }
            );
          });
        } catch (geoError: any) {
          console.warn("Proceeding without live GPS fix for waiting flag:", geoError?.code, geoError?.message);
        }
      }

      const currentLocation = position ? {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: position.coords.accuracy,
      } : null;

      if (currentLocation) {
        setStudentLocation(currentLocation);
        setMapCenter([position!.coords.latitude, position!.coords.longitude]);
      }

      // Get Firebase ID token
      const idToken = await currentUser.getIdToken();

      // Prepare flag payload (server uses receipt time; location fields sent only when available)
      const flagData: Record<string, unknown> = {
        busId: busData.busId,
        routeId: routeData?.routeId || studentData?.routeId,
      };
      if (currentLocation) {
        flagData.lat = currentLocation.lat;
        flagData.lng = currentLocation.lng;
        if (typeof currentLocation.accuracy === 'number' && Number.isFinite(currentLocation.accuracy)) {
          flagData.accuracy = currentLocation.accuracy;
        }
      }



      // Call API to raise waiting flag.
      // Abort after 25s so a slow serverless cold start can never leave the
      // button stuck on "Processing..." indefinitely.
      const raiseController = new AbortController();
      const raiseTimeout = setTimeout(() => raiseController.abort(), 25000);
      let response: Response;
      try {
        response = await fetch('/api/student/waiting-flag', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${idToken}`
          },
          body: JSON.stringify(flagData),
          signal: raiseController.signal
        });
      } finally {
        clearTimeout(raiseTimeout);
      }

      let result;
      try {
        const text = await response.text();
        result = text ? JSON.parse(text) : {};
      } catch (e) {
        console.warn("Failed to parse response as JSON", e);
        result = {};
      }

      if (response.ok && result.success) {
        setIsWaiting(true);
        setCurrentFlagId(result.flagId);
        setFlagStatus(result.flag?.status || 'raised');
        addToast(result.flag?.dispatch_review ? "Pickup request saved for dispatch review." : "Pickup request sent.", "success");
      } else if (response.status === 409 && result.existingFlagId) {
        // Handle existing flag (conflict) gracefully - restore state
        setIsWaiting(true);
        setCurrentFlagId(result.existingFlagId);
        setFlagStatus('raised');
        addToast("You already have an active waiting flag for this bus.", "info");
      } else {
        addToast(result.error || result.message || `Failed to raise waiting flag (${response.status})`, "error");
      }
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        addToast("⏱️ The request timed out. Please check your connection and try again.", "error");
        return;
      }
      console.error("❌ Error raising waiting flag:", error);
      console.error("❌ Error details:", {
        message: error.message,
        code: error.code,
        details: error.details,
        hint: error.hint,
        statusCode: error.statusCode
      });

      if (error.code === 1) {
        addToast("Location permission denied. Please enable location access.", "error");
      } else if (error.code === 2) {
        addToast("Location unavailable. Please check your GPS settings.", "error");
      } else if (error.code === 3) {
        addToast("Location request timed out. Please try again.", "error");
      } else if (error.message) {
        addToast("Failed to raise waiting flag: " + error.message, "error");
      } else {
        addToast("Failed to raise waiting flag. Please try again.", "error");
      }
    } finally {
      isSubmittingFlagRef.current = false;
      setSubmittingFlag(false);
    }
  };

  // Keep ref in sync with the latest handleRaiseWaitingFlag
  useEffect(() => {
    handleRaiseWaitingFlagRef.current = handleRaiseWaitingFlag;
  }, [currentUser, busData, routeData, studentData, tripActive, addToast]);

  // Remove waiting flag via API
  const handleRemoveWaitingFlag = async () => {
    if (!currentFlagId || !currentUser) return;

    try {
      setSubmittingFlag(true);
      const token = await currentUser.getIdToken();
      const response = await fetch('/api/student/waiting-flag', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: token, flagId: currentFlagId, busId: busData?.busId }),
      });

      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || `Failed to cancel waiting flag (${response.status})`);
      }

      setIsWaiting(false);
      setCurrentFlagId(null);
      setFlagStatus(null);
      setEta(null);
      setDistanceToBus(null);
      sessionStorage.removeItem(`notified_arrival_${currentFlagId}`);
      addToast("Waiting flag removed", "success");

    } catch (error: any) {
      console.error("Error removing waiting flag:", error);
      addToast("Failed to remove waiting flag", "error");
    } finally {
      setSubmittingFlag(false);
    }
  };

  // Toggle waiting flag
  const handleToggleWaitingFlag = () => {
    if (isWaiting) {
      // If actually waiting, button is disabled per requirement, so this shouldn't be reached usually.
      return;
    } else if (pendingRaise) {
      // If pending (in 10s window), cancel the countdown
      setPendingRaise(false);
      setCountdown(5);
      addToast("Waiting flag request cancelled", "info");
    } else {
      // Start the countdown
      setPendingRaise(true);
      setCountdown(5);
    }
  };


  if (isInitialLoading) {
    return (
      <div className="flex-1 w-full max-w-full min-w-0 flex flex-col bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-white transition-colors duration-200">
        <div className="container mx-auto px-3.5 sm:px-6 pb-16 sm:pb-24 pt-16 sm:pt-20 space-y-5">
          {/* Skeleton 1: Header Tracker Card */}
          <div className="relative overflow-hidden rounded-3xl md:rounded-[2rem] p-[1px] bg-gradient-to-r from-rose-200 via-amber-200 to-rose-300 dark:from-blue-500/30 dark:via-purple-500/30 dark:to-pink-500/30 shadow-xl">
            <div className="relative bg-white dark:bg-[#0c101d] rounded-3xl md:rounded-[2rem] p-4 md:p-5 space-y-4 border border-rose-100/60 dark:border-white/10">
              <div className="flex items-center gap-4">
                <div className="w-11 h-11 md:w-12 md:h-12 rounded-2xl bg-rose-500/10 dark:bg-white/10 animate-pulse shrink-0" />
                <div className="space-y-1.5 flex-1 min-w-0">
                  <div className="h-6 w-44 bg-slate-200 dark:bg-white/15 rounded-lg animate-pulse" />
                  <div className="h-3 w-56 bg-slate-100 dark:bg-white/5 rounded-md animate-pulse" />
                </div>
              </div>

              {/* 2-Column Grid Mirroring Live Status & Bus Details */}
              <div className="grid grid-cols-2 gap-x-4 md:gap-x-12 gap-y-3">
                <div className="flex flex-col gap-3">
                  <div className="h-10 md:h-12 rounded-xl md:rounded-2xl bg-slate-200/70 dark:bg-white/10 animate-pulse" />
                  <div className="h-10 md:h-12 rounded-xl md:rounded-2xl bg-slate-200/70 dark:bg-white/10 animate-pulse" />
                </div>
                <div className="flex flex-col gap-3">
                  <div className="h-10 md:h-12 rounded-xl md:rounded-2xl bg-slate-100 dark:bg-white/5 border border-slate-200/50 dark:border-white/5 animate-pulse" />
                  <div className="h-10 md:h-12 rounded-xl md:rounded-2xl bg-slate-100 dark:bg-white/5 border border-slate-200/50 dark:border-white/5 animate-pulse" />
                </div>
              </div>
            </div>
          </div>

          {/* Skeleton 2: Live Map Viewport */}
          <div className="relative rounded-3xl md:rounded-[2rem] overflow-hidden border border-rose-100/70 dark:border-white/10 bg-white/80 dark:bg-[#0c111d] h-[440px] md:h-[540px] shadow-xl flex flex-col items-center justify-center p-6">
            <div className="relative flex flex-col items-center gap-3 animate-pulse">
              <div className="w-12 h-12 rounded-2xl bg-slate-200/70 dark:bg-white/[0.06] border border-slate-200/60 dark:border-white/10" />
              <div className="h-4 w-36 rounded-md bg-slate-200/80 dark:bg-white/10" />
              <div className="h-3 w-52 rounded-md bg-slate-100 dark:bg-white/5" />
            </div>
          </div>

          {/* Skeleton 3: Waiting For Bus Card */}
          <div className="relative rounded-2xl md:rounded-3xl border border-rose-100/70 dark:border-white/10 bg-white/90 dark:bg-[#0c101d]/90 p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between pb-3 border-b border-rose-100/50 dark:border-white/5">
              <div className="space-y-1">
                <div className="h-5 w-36 bg-slate-200 dark:bg-white/10 rounded-md animate-pulse" />
                <div className="h-3 w-48 bg-slate-100 dark:bg-white/5 rounded-md animate-pulse" />
              </div>
              <div className="h-7 w-20 rounded-full bg-slate-200 dark:bg-white/10 animate-pulse" />
            </div>
            <div className="h-24 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-100 dark:border-white/5 animate-pulse" />
            <div className="h-12 w-full rounded-xl bg-slate-200 dark:bg-white/10 animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  if (!busData) {
    return (
      <div className="container mx-auto p-6">
        <Card>
          <CardHeader>
            <CardTitle>No Bus Assigned</CardTitle>
          </CardHeader>
          <CardContent>
            <p>You haven't been assigned to a bus yet. Please contact your admin.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const resolvedRouteName = routeData?.routeName || routeData?.route_name || busData?.routeName || busData?.route_name || 'Assigned Bus Route';

  return (
    <ErrorBoundary>
      <div className="flex-1 w-full max-w-full min-w-0 flex flex-col bg-[#FFF6F3] dark:bg-[#0a0f1f] text-slate-800 dark:text-white transition-colors duration-200">
        <div className="container mx-auto px-3.5 sm:px-6 pb-16 sm:pb-24 pt-16 sm:pt-20 space-y-5">
          {/* Optimized Header */}
          <div className="group relative overflow-hidden rounded-3xl md:rounded-[2rem] p-[1px] bg-gradient-to-r from-rose-400 via-amber-300 to-rose-500 dark:from-blue-500/65 dark:via-sky-400/45 dark:to-cyan-500/65 shadow-xl">
            <div className="absolute inset-0 bg-gradient-to-r from-rose-400 via-amber-300 to-rose-500 dark:from-blue-500/65 dark:via-sky-400/45 dark:to-cyan-500/65 opacity-60 group-hover:opacity-100 transition-opacity duration-300" />

            {/* Card container */}
            <div className="relative bg-white dark:bg-[#0c111d] rounded-3xl md:rounded-[2rem] p-4 md:p-5 border border-rose-100/60 dark:border-white/5 overflow-hidden">
              {/* Subtle Campus Theme Background for Light Mode */}
              <div className="absolute right-0 top-0 w-72 sm:w-96 md:w-[480px] h-full pointer-events-none opacity-30 dark:hidden overflow-hidden [mask-image:linear-gradient(to_left,rgba(0,0,0,1)_0%,rgba(0,0,0,0.6)_45%,transparent_100%)]">
                <Image
                  src="/bg/theme-bg.png"
                  alt="Campus Theme"
                  fill
                  sizes="(max-width: 640px) 288px, (max-width: 768px) 384px, 480px"
                  className="object-cover object-right"
                  loading="lazy"
                />
              </div>
              <div className="relative z-10 flex flex-col md:flex-row items-center justify-between gap-5">
                <div className="space-y-3 w-full">
                  {/* Title Section */}
                  <div className="flex items-center gap-3 md:gap-4">
                    <div className="relative p-2.5 md:p-3 rounded-2xl bg-gradient-to-br from-rose-500 to-red-600 dark:from-blue-600 dark:to-sky-500 shadow-lg shadow-rose-500/20 dark:shadow-blue-500/25 shrink-0">
                      <Navigation className="h-5 md:h-6 w-5 md:w-6 text-white" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <h1 className="text-xl md:text-2xl lg:text-3xl font-extrabold bg-gradient-to-r from-rose-900 via-red-800 to-amber-700 dark:from-white dark:via-sky-100 dark:to-blue-300 bg-clip-text text-transparent leading-tight truncate">
                        Live Bus Tracker
                      </h1>
                      <p className="text-xs md:text-sm text-slate-500 dark:text-gray-400 mt-0.5 font-medium truncate">
                        Live bus location and arrival updates
                      </p>
                    </div>
                  </div>

                  {/* Metadata Badges Row - Matching Dashboard Welcome Card Design */}
                  <div className="flex flex-wrap items-center gap-2 md:gap-2.5 pt-1">
                    <Badge className={`px-2.5 py-1 md:px-3 md:py-1.5 text-xs md:text-sm font-semibold shadow-xs ${tripActive
                      ? 'bg-gradient-to-r from-emerald-100 to-green-100 text-emerald-700 dark:from-green-900/40 dark:to-emerald-900/40 dark:text-green-400 border border-emerald-200 dark:border-green-800'
                      : 'bg-gradient-to-r from-amber-100 to-orange-100 text-amber-700 dark:from-amber-900/40 dark:to-orange-900/40 dark:text-amber-400 border border-amber-200 dark:border-amber-800'
                      }`}>
                      <span className={`inline-block w-1.5 h-1.5 md:w-2 md:h-2 rounded-full mr-1.5 md:mr-2 ${tripActive ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
                      {tripActive ? 'Trip Active' : 'Trip Inactive'}
                    </Badge>

                    {busData?.busNumber && (
                      <Badge variant="outline" className="px-2.5 py-1 md:px-3 md:py-1.5 text-xs md:text-sm bg-rose-50 dark:bg-gray-800 border-rose-200/60 dark:border-gray-700 text-slate-700 dark:text-slate-200 shadow-xs">
                        <Bus className="h-3 w-3 mr-1 md:mr-1.5 text-rose-500 dark:text-gray-300" />
                        {busData.busNumber}
                      </Badge>
                    )}

                    {routeData?.routeName && (
                      <Badge variant="outline" className="px-2.5 py-1 md:px-3 md:py-1.5 text-xs md:text-sm bg-rose-50 dark:bg-gray-800 border-rose-200/60 dark:border-gray-700 text-slate-700 dark:text-slate-200 shadow-xs">
                        <Navigation className="h-3 w-3 mr-1 md:mr-1.5 text-blue-500 dark:text-gray-300" />
                        {routeData.routeName}
                      </Badge>
                    )}


                  </div>
                </div>
              </div>
            </div>
          </div>


          {/* Optimized Map Layout */}
          <div className="flex flex-col lg:flex-row gap-6">
            {/* Dimmer for Full Screen Mode (stays mounted during exit fade) */}
            <div
              ref={backdropRef}
              aria-hidden="true"
              className={`fixed inset-0 bg-black/75 z-[9999] pointer-events-none transition-opacity duration-300 motion-reduce:transition-none ${
                isOverlayMounted || isFullScreenMap ? 'opacity-100' : 'opacity-0 invisible'
              }`}
            />

            {/* Reserved inline card slot prevents layout shift behind the fullscreen overlay */}
            <div
              ref={mapSlotRef}
              className="relative flex-1 min-h-[420px] md:min-h-[550px] lg:min-h-0"
            >
              <div
                ref={mapShellRef}
                style={{ willChange: isOverlayMounted || isFullScreenMap ? 'transform, opacity' : undefined }}
                className={
                  isOverlayMounted || isFullScreenMap
                    ? "fixed inset-0 z-[10000] h-[100dvh] w-screen overflow-hidden rounded-none shadow-2xl"
                    : "relative h-[420px] md:h-[550px] lg:h-full w-full overflow-hidden rounded-3xl md:rounded-[2rem] shadow-xl ring-1 ring-black/5 dark:ring-white/10"
                }
              >
                <LiveTrackingBusMap
                  busId={targetBusId}
                  busNumber={busData?.busNumber || busData?.bus_number || targetBusId}
                  routeId={routeData?.routeId || routeData?.id || busData?.route_id || undefined}
                  routeName={routeData?.routeName || routeData?.route_name || busData?.route_name}
                  journeyActive={tripActive === true}
                  statusUnknown={tripActive === null}
                  lastFixLabel={busLocation && !hasFreshFix && fixTime > 0 ? new Date(fixTime).toLocaleTimeString() : undefined}
                  isFullScreen={isFullScreenMap}
                  onToggleFullScreen={handleToggleFullScreen}
                  showStatsOnMobile={isFullScreenMap}
                  studentLocation={studentLocation}
                  onShowQrCode={() => setShowQrCode(true)}
                  currentLocation={hasFreshFix ? busLocation : null}
                  speed={hasFreshFix ? busLocation?.speed : undefined}
                  loading={tripActive === null}
                  onMapThemeChange={setStudentMapTheme}
                  route_stops={routeData?.stops?.map((s: { name: string; lat: number; lng: number; sequence?: number }) => ({
                    name: s.name,
                    lat: s.lat,
                    lng: s.lng,
                    sequence: s.sequence,
                  }))}
                  primaryActionLabel={
                    submittingFlag
                      ? "Processing..."
                      : pickupBlocked
                        ? "Pickup requests paused"
                        : isWaiting
                          ? "Waiting flag already raised"
                          : pendingRaise
                            ? `Cancel (${countdown}s)`
                            : !tripActive
                              ? "Trip not active"
                              : "Raise waiting flag"
                  }
                  primaryActionColor={pickupBlocked ? 'red' : isWaiting ? 'yellow' : !tripActive ? 'blue' : 'orange'}
                  primaryActionDisabled={Boolean(pickupBlocked) || isWaiting || submittingFlag}
                  onPrimaryAction={(!tripActive && !isWaiting) || pickupBlocked ? undefined : (isWaiting ? undefined : handleToggleWaitingFlag)}
                />
              </div>
            </div>

            {/* Optimized Info Sidebar */}
            <div className="w-full lg:w-96 space-y-5">
              {/* Bus Info Card - Hidden on Mobile */}
              <div className="hidden lg:block group relative overflow-hidden rounded-2xl p-[1px] bg-gradient-to-br from-blue-400 via-cyan-400 to-teal-400 shadow-lg hover:scale-[1.02] transition-transform duration-300">

                <Card className="relative bg-white dark:bg-gray-900 border-0">
                  <CardHeader className="pb-4">
                    <CardTitle className="flex items-center gap-3">
                      <div className="p-2.5 rounded-xl bg-gradient-to-br from-blue-500 to-cyan-500 shadow-lg transition-transform duration-200">
                        <Bus className="h-5 w-5 text-white" />
                      </div>
                      <span className="bg-gradient-to-r from-blue-600 to-cyan-600 dark:from-blue-400 dark:to-cyan-400 bg-clip-text text-transparent font-bold">
                        Bus Information
                      </span>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div className="flex bg-slate-50 dark:bg-slate-800/50 rounded-xl p-4 border border-slate-100 dark:border-slate-700/50">
                      <div className="flex-1">
                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Bus Number</p>
                        <p className="font-bold text-lg text-slate-800 dark:text-white">{busData.busNumber}</p>
                      </div>
                      <div className="w-[1px] bg-slate-200 dark:bg-slate-700 mx-4" />
                      <div className="flex-1">
                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Route</p>
                        <p className="font-bold text-lg text-slate-800 dark:text-white">{resolvedRouteName}</p>
                      </div>
                    </div>
                  </CardContent>

                </Card>
              </div>

              {/* Waiting Flag Card - Matching Mockup 3 */}
              <div className="group relative overflow-hidden rounded-3xl p-[1px] bg-gradient-to-br from-rose-200 via-amber-200 to-rose-300 dark:from-orange-400/40 dark:via-red-400/30 dark:to-pink-400/30 shadow-lg transition-transform duration-300">
                <div className="relative bg-white dark:bg-[#0c101d] rounded-3xl p-5 md:p-6 space-y-4">
                  {/* Header matching Mockup 3 */}
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="p-2.5 rounded-2xl bg-gradient-to-br from-[#FF6B6B] to-[#FF8E53] shadow-md shadow-rose-500/20 flex items-center justify-center shrink-0">
                        <Flag className="h-5 w-5 text-white" />
                      </div>
                      <div>
                        <h3 className="text-base font-bold text-slate-900 dark:text-white leading-tight">Waiting Status</h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Let your driver know you're waiting</p>
                      </div>
                    </div>
                  </div>

                  {/* 3-Column Quick Stats Row */}
                  <div className="grid grid-cols-3 divide-x divide-rose-100/80 dark:divide-slate-700/60 bg-[#FFF9F6] dark:bg-slate-800/40 rounded-2xl p-3 border border-rose-100/70 dark:border-white/5">
                    <div className="text-center px-2">
                      <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">Trip</p>
                      <div className={`text-xs font-bold ${tripActive ? 'text-emerald-500' : 'text-slate-500 dark:text-slate-400'}`}>
                        {tripActive === null ? "Unknown" : tripActive ? "Active" : "Offline"}
                      </div>
                    </div>
                    <div className="text-center px-2">
                      <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">ETA</p>
                      <div className="text-xs font-bold text-slate-800 dark:text-white truncate">
                        {tripActive && hasFreshFix && eta ? eta : "--"}
                      </div>
                    </div>
                    <div className="text-center px-2">
                      <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">Distance</p>
                      <div className="text-xs font-bold text-slate-800 dark:text-white truncate">
                        {tripActive && hasFreshFix && distanceToBus !== null ? `${distanceToBus.toFixed(1)} km` : "--"}
                      </div>
                    </div>
                  </div>

                  {pickupBlocked && (
                    <div
                      role="alert"
                      className="bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-800/60 rounded-xl p-3.5 space-y-1"
                    >
                      <p className="text-xs font-semibold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                        <AlertCircle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                        <span>Suspicious activity detected</span>
                      </p>
                      <p className="text-xs text-amber-800 dark:text-amber-300/90 leading-relaxed">
                        Your pickup requests have been temporarily paused due to unusual activity. If you believe this is an error, please contact the administrative office.
                      </p>
                    </div>
                  )}

                  {isWaiting && !pickupBlocked && (
                    <div className={`border rounded-xl p-3 flex items-center justify-between gap-2 ${
                      flagStatus === 'acknowledged'
                        ? 'bg-emerald-500/10 border-emerald-500/20'
                        : 'bg-blue-500/10 border-blue-500/20'
                    }`}>
                      <p className={`text-xs font-bold flex items-center gap-2 ${
                        flagStatus === 'acknowledged'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-blue-600 dark:text-blue-400'
                      }`}>
                        <Flag className="h-3.5 w-3.5" />
                        {flagStatus === 'acknowledged' ? 'Driver Acknowledged Your Request' : 'Pickup Request Active'}
                      </p>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className={`text-[10px] text-white px-2 py-0.5 rounded-full font-bold ${
                          flagStatus === 'acknowledged' ? 'bg-emerald-600' : 'bg-blue-500'
                        }`}>
                          {flagStatus === 'acknowledged' ? 'Acknowledged' : 'Active'}
                        </span>
                        <button
                          type="button"
                          onClick={handleRemoveWaitingFlag}
                          disabled={submittingFlag}
                          className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-400 cursor-pointer disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                  {!isWaiting && flagStatus === 'boarded' && (
                    <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-3 flex items-center justify-between">
                      <p className="text-xs text-emerald-600 dark:text-emerald-400 font-bold flex items-center gap-2">
                        <Flag className="h-3.5 w-3.5" />
                        Marked Boarded by Driver
                      </p>
                      <span className="text-[10px] bg-emerald-600 text-white px-2 py-0.5 rounded-full font-bold">Boarded</span>
                    </div>
                  )}

                  {/* Full-width Raise Waiting Flag Button matching Mockup 3 */}
                  <div>
                    <Button
                      onClick={handleToggleWaitingFlag}
                      className={`
                      relative w-full py-6 md:py-6.5 text-sm md:text-base font-bold rounded-2xl shadow-lg overflow-hidden
                      transition-all duration-200 active:scale-[0.98]
                      disabled:opacity-60 disabled:cursor-not-allowed
                      ${isWaiting
                          ? 'bg-slate-500 text-white cursor-not-allowed'
                          : pendingRaise
                            ? 'bg-gradient-to-r from-red-500 via-rose-500 to-red-500 text-white shadow-red-500/40'
                            : !tripActive
                              ? 'bg-slate-200 dark:bg-slate-800/80 text-slate-400 dark:text-slate-500 cursor-not-allowed shadow-none border border-slate-300/40 dark:border-white/5'
                              : 'bg-gradient-to-r from-[#FF6B6B] to-[#FF8E53] hover:from-[#f85c5c] hover:to-[#f07e40] text-white shadow-rose-500/30'
                        }
                    `}
                      size="lg"
                      disabled={!tripActive || Boolean(pickupBlocked) || submittingFlag || (isWaiting && !pendingRaise)}
                    >
                      <span className="relative z-10 flex items-center justify-center gap-2">
                        {submittingFlag ? (
                          <>
                            <div className="h-5 w-5 animate-spin rounded-full border-[3px] border-current border-t-transparent"></div>
                            <span>{pendingRaise ? "Cancelling..." : "Processing..."}</span>
                          </>
                        ) : isWaiting ? (
                          <>
                            <Flag className="h-5 w-5" />
                            <span>Flag Raised</span>
                          </>
                        ) : pendingRaise ? (
                          <>
                            <XCircle className="h-5 w-5" />
                            <span>Cancel ({countdown}s)</span>
                          </>
                        ) : !tripActive ? (
                          <>
                            <Flag className="h-5 w-5 opacity-40" />
                            <span>No Active Trip</span>
                          </>
                        ) : (
                          <>
                            <Flag className="h-5 w-5" />
                            <span>Raise Waiting Flag</span>
                          </>
                        )}
                      </span>
                    </Button>
                  </div>

                  {/* Collapsible How It Works Guide matching Mockup 3 */}
                  <div className="pt-2 border-t border-rose-100/60 dark:border-white/5">
                    <button
                      type="button"
                      onClick={() => setShowHowItWorks((prev) => !prev)}
                      aria-expanded={showHowItWorks}
                      aria-controls="how-it-works-panel"
                      className="w-full flex items-center justify-between pb-2 cursor-pointer group"
                    >
                      <span className="flex items-center gap-2">
                        <span className="w-5 h-5 rounded-full bg-amber-500 text-white flex items-center justify-center text-[10px] font-bold shrink-0">
                          i
                        </span>
                        <span className="text-xs font-bold text-slate-800 dark:text-white">How it Works</span>
                      </span>
                      <span className="text-xs text-slate-500 group-hover:text-slate-800 dark:text-slate-400 dark:group-hover:text-white flex items-center gap-1 font-semibold transition-colors">
                        <span>{showHowItWorks ? 'Hide' : 'Show'}</span>
                        <ChevronUp
                          className={`h-3.5 w-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none ${
                            showHowItWorks ? 'rotate-0' : 'rotate-180'
                          }`}
                          aria-hidden="true"
                        />
                      </span>
                    </button>

                    <div
                      id="how-it-works-panel"
                      aria-hidden={!showHowItWorks}
                      style={{ contain: 'layout style' }}
                      className={`grid transition-[grid-template-rows,opacity] duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
                        showHowItWorks
                          ? 'grid-rows-[1fr] opacity-100'
                          : 'grid-rows-[0fr] opacity-0 pointer-events-none'
                      }`}
                    >
                      <div className="overflow-hidden">
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 pt-1">
                          <div className="flex flex-col items-center text-center gap-1.5 p-2.5 rounded-xl bg-slate-50/80 dark:bg-white/[0.03] border border-slate-100 dark:border-white/5">
                            <div className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-[10px] font-bold shrink-0">1</div>
                            <p className="text-[10px] md:text-[11px] leading-tight text-slate-600 dark:text-slate-300 font-medium">
                              Tap &quot;Raise Waiting Flag&quot; when ready
                            </p>
                          </div>
                          <div className="flex flex-col items-center text-center gap-1.5 p-2.5 rounded-xl bg-slate-50/80 dark:bg-white/[0.03] border border-slate-100 dark:border-white/5">
                            <div className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-[10px] font-bold shrink-0">2</div>
                            <p className="text-[10px] md:text-[11px] leading-tight text-slate-600 dark:text-slate-300 font-medium">
                              Your driver gets notified right away
                            </p>
                          </div>
                          <div className="flex flex-col items-center text-center gap-1.5 p-2.5 rounded-xl bg-slate-50/80 dark:bg-white/[0.03] border border-slate-100 dark:border-white/5">
                            <div className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-[10px] font-bold shrink-0">3</div>
                            <p className="text-[10px] md:text-[11px] leading-tight text-slate-600 dark:text-slate-300 font-medium">
                              Cancel anytime or wait for pickup
                            </p>
                          </div>
                          <div className="flex flex-col items-center text-center gap-1.5 p-2.5 rounded-xl bg-slate-50/80 dark:bg-white/[0.03] border border-slate-100 dark:border-white/5">
                            <div className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-[10px] font-bold shrink-0">4</div>
                            <p className="text-[10px] md:text-[11px] leading-tight text-slate-600 dark:text-slate-300 font-medium">
                              Stays active until boarded or trip ends
                            </p>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

            </div>
          </div>



          {/* Fullscreen QR Code Overlay - Shows on map when QR button is clicked */}
          {
            showQrCode && isFullScreenMap && studentData && (() => {
              const qrDark = studentMapTheme === 'dark';
              return (
              <>
                {/* Blur overlay - clickable to close */}
                <div
                  className={`fixed inset-0 z-[10001] backdrop-blur-xs ${qrDark ? 'bg-black/75' : 'bg-black/50'}`}
                  onClick={() => setShowQrCode(false)}
                />

                {/* Map-theme-aware Digital Bus Pass Card - Centered on screen */}
                <div className="fixed inset-0 z-[10002] flex items-center justify-center p-4 pointer-events-none">
                  <div className={`pointer-events-auto w-full max-w-[340px] rounded-3xl overflow-hidden shadow-2xl border animate-in zoom-in-95 fade-in duration-200 ${
                    qrDark ? 'bg-[#0a0b14] border-white/10' : 'bg-white border-rose-200/70'
                  }`}>
                    {/* Header with university branding */}
                    <div className={`relative px-5 py-3.5 border-b ${
                      qrDark
                        ? 'bg-gradient-to-r from-[#1a1b2e] to-[#0f1019] border-white/10'
                        : 'bg-gradient-to-r from-rose-50 via-pink-50/80 to-white border-rose-100'
                    }`}>
                      <div className="flex items-center justify-center gap-2.5">
                        <Image
                          src="/adtu-new-logo.svg"
                          alt="AdtU"
                          width={96}
                          height={32}
                          priority
                          loading="eager"
                          className="h-8 w-auto object-contain shrink-0"
                        />
                        <div className="min-w-0">
                          <span className={`text-xs font-semibold block truncate ${qrDark ? 'text-white/90' : 'text-slate-900'}`}>
                            Assam down town University
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Student Info */}
                    <div className="px-5 pt-4 pb-1 text-center">
                      <span className={`text-[10px] font-medium block mb-0.5 ${qrDark ? 'text-white/40' : 'text-slate-500'}`}>
                        Student
                      </span>
                      <h3 className={`text-lg font-bold tracking-tight truncate ${qrDark ? 'text-white' : 'text-slate-900'}`}>
                        {studentData.fullName || 'Student'}
                      </h3>
                    </div>

                    {/* QR Code */}
                    <div className="flex justify-center py-4">
                      <div className="relative p-3.5 bg-white rounded-2xl shadow-md border border-slate-100">
                        <QRCodeCanvas
                          value={currentUser?.uid || ''}
                          size={156}
                          level="H"
                          includeMargin={false}
                        />
                        {/* Corner accents */}
                        <div className={`absolute -top-1 -left-1 w-4 h-4 border-t-2 border-l-2 rounded-tl-lg ${qrDark ? 'border-blue-400' : 'border-rose-500'}`} />
                        <div className={`absolute -top-1 -right-1 w-4 h-4 border-t-2 border-r-2 rounded-tr-lg ${qrDark ? 'border-blue-400' : 'border-rose-500'}`} />
                        <div className={`absolute -bottom-1 -left-1 w-4 h-4 border-b-2 border-l-2 rounded-bl-lg ${qrDark ? 'border-blue-400' : 'border-rose-500'}`} />
                        <div className={`absolute -bottom-1 -right-1 w-4 h-4 border-b-2 border-r-2 rounded-br-lg ${qrDark ? 'border-blue-400' : 'border-rose-500'}`} />
                      </div>
                    </div>

                    {/* Enrollment ID */}
                    <div className={`mx-5 mb-4 rounded-xl p-2.5 border ${
                      qrDark ? 'bg-white/5 border-white/10' : 'bg-rose-50/70 border-rose-100'
                    }`}>
                      <div className="flex flex-col items-center">
                        <span className={`text-[9px] font-medium mb-0.5 ${qrDark ? 'text-white/40' : 'text-slate-500'}`}>
                          Enrollment ID
                        </span>
                        <span className={`text-sm font-bold tracking-widest font-mono uppercase ${qrDark ? 'text-blue-400' : 'text-rose-600'}`}>
                          {(studentData.enrollmentId || 'N/A').toUpperCase()}
                        </span>
                      </div>
                    </div>

                    {/* Footer instruction & Close button */}
                    <div className="px-5 pb-4 text-center space-y-3">
                      <p className={`text-[11px] ${qrDark ? 'text-white/40' : 'text-slate-500'}`}>
                        Show this QR code to the driver for verification
                      </p>
                      <button
                        type="button"
                        onClick={() => setShowQrCode(false)}
                        className={`w-full h-10 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                          qrDark
                            ? 'bg-white/10 hover:bg-white/20 text-white border border-white/10'
                            : 'bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200'
                        }`}
                      >
                        Close
                      </button>
                    </div>
                  </div>
                </div>
              </>
              );
            })()
          }
        </div>
      </div>
    </ErrorBoundary>
  );
}

/**
 * Phase 3 — entitlement is decided BEFORE the live tracking UI mounts.
 * `TrackBusLive` (which holds every Supabase channel, Firestore listener, and
 * geolocation watcher) is rendered only when the canonical guard confirms the
 * student currently owns transport access. Ineligible students never open a
 * single transport subscription.
 */
export default function StudentTrackBusPage() {
  return (
    <TransportEntitlementGuard>
        <TrackBusLive />
    </TransportEntitlementGuard>
  );
}
