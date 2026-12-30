"use client";

import { useAuth } from "@/contexts/auth-context";
import { readDriverTrip } from "@/lib/driver-trip-client";
import { getOrCreateDeviceId } from "@/lib/session-device-service";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";

const ACTIVE_TRIP_STORAGE_KEY = "itms_active_driver_trip";
const BROADCAST_INTERVAL_MS = 3000;
const GEO_FRESH_MAX_AGE_MS = 15000;

export interface ActiveDriverTripSnapshot {
  tripId: string;
  busId: string;
  routeId: string;
}

function readStoredTrip(): ActiveDriverTripSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(ACTIVE_TRIP_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.tripId === "string" &&
      parsed.tripId &&
      typeof parsed.busId === "string" &&
      parsed.busId
    ) {
      return {
        tripId: parsed.tripId,
        busId: parsed.busId,
        routeId: typeof parsed.routeId === "string" ? parsed.routeId : "",
      };
    }
  } catch {
    // ignore storage parse errors
  }
  return null;
}

function clearStoredTrip(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(ACTIVE_TRIP_STORAGE_KEY);
  } catch {}
}

/**
 * Keeps driver GPS broadcasting alive when the driver navigates away from
 * /driver/live-tracking (e.g. dashboard, profile, scan-pass, notifications)
 * or resumes after minimizing / switching apps.
 *
 * When the driver IS on /driver/live-tracking, that page owns GPS streaming
 * and this manager stays idle to avoid duplicate broadcasts.
 */
export function DriverBackgroundGpsManager() {
  const { currentUser, userData, loading: authLoading } = useAuth();
  const pathname = usePathname();

  const isOnLiveTracking =
    pathname === "/driver/live-tracking" ||
    pathname?.startsWith("/driver/live-tracking/");

  const activeTripRef = useRef<ActiveDriverTripSnapshot | null>(null);
  const watchIdRef = useRef<number | null>(null);
  const tickerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const lastPositionRef = useRef<{
    lat: number;
    lng: number;
    accuracy: number;
    speed: number;
    heading: number;
    capturedAtMs: number;
  } | null>(null);

  const stopTracking = useCallback(() => {
    if (tickerRef.current !== null) {
      clearInterval(tickerRef.current);
      tickerRef.current = null;
    }
    if (watchIdRef.current !== null && typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
  }, []);

  const broadcastOnce = useCallback(async () => {
    const trip = activeTripRef.current;
    const pos = lastPositionRef.current;
    if (!trip || !pos || !currentUser || inFlightRef.current) return;
    if (Date.now() - pos.capturedAtMs > GEO_FRESH_MAX_AGE_MS) return;

    inFlightRef.current = true;
    try {
      const deviceId = getOrCreateDeviceId();
      let idToken = await currentUser.getIdToken();
      const payload = JSON.stringify({
        idToken,
        deviceId,
        busId: trip.busId,
        routeId: trip.routeId,
        lat: pos.lat,
        lng: pos.lng,
        accuracy: pos.accuracy,
        speed: pos.speed,
        heading: pos.heading,
        timestamp: new Date(pos.capturedAtMs).toISOString(),
        tripId: trip.tripId,
        isFallback: false,
      });

      let response = await fetch("/api/location/update", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
          "x-device-id": deviceId,
        },
        body: payload,
      });

      if (response.status === 401) {
        idToken = await currentUser.getIdToken(true);
        response = await fetch("/api/location/update", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`,
            "x-device-id": deviceId,
          },
          body: JSON.stringify({ ...JSON.parse(payload), idToken }),
        });
      }

      if (response.status === 403 || response.status === 404) {
        // Trip is no longer active or driver no longer owns it — stop cleanly.
        activeTripRef.current = null;
        clearStoredTrip();
        stopTracking();
      }
    } catch {
      // Transient network errors: next tick retries with latest GPS fix.
    } finally {
      inFlightRef.current = false;
    }
  }, [currentUser, stopTracking]);

  const startTracking = useCallback(() => {
    if (typeof window === "undefined" || !("geolocation" in navigator)) return;
    if (!activeTripRef.current) return;

    if (watchIdRef.current === null) {
      watchIdRef.current = navigator.geolocation.watchPosition(
        (position) => {
          const { latitude, longitude, accuracy, speed, heading } = position.coords;
          if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
          lastPositionRef.current = {
            lat: latitude,
            lng: longitude,
            accuracy: Number.isFinite(accuracy) ? accuracy : 0,
            speed: speed !== null && Number.isFinite(speed) ? Math.max(0, speed) : 0,
            heading: heading !== null && Number.isFinite(heading) ? heading : 0,
            capturedAtMs: Date.now(),
          };
        },
        (err) => {
          if (err.code === err.PERMISSION_DENIED) {
            try {
              localStorage.removeItem("itms_geo_permission_granted");
            } catch {}
            stopTracking();
          }
        },
        {
          enableHighAccuracy: true,
          timeout: 20000,
          maximumAge: 0,
        }
      );
    }

    if (tickerRef.current === null) {
      tickerRef.current = setInterval(() => {
        void broadcastOnce();
      }, BROADCAST_INTERVAL_MS);
    }
  }, [broadcastOnce, stopTracking]);

  useEffect(() => {
    if (authLoading || !currentUser || userData?.role !== "driver" || isOnLiveTracking) {
      stopTracking();
      return;
    }

    let cancelled = false;

    const syncAndStart = async () => {
      let trip = readStoredTrip();
      if (!trip) {
        try {
          const deviceId = getOrCreateDeviceId();
          const serverTrip = await readDriverTrip(currentUser, deviceId);
          if (cancelled) return;
          if (serverTrip?.tripId && serverTrip?.busId) {
            trip = {
              tripId: serverTrip.tripId,
              busId: serverTrip.busId,
              routeId: "",
            };
            try {
              localStorage.setItem(ACTIVE_TRIP_STORAGE_KEY, JSON.stringify(trip));
            } catch {}
          }
        } catch {
          // Non-blocking
        }
      }

      if (cancelled) return;
      if (trip) {
        activeTripRef.current = trip;
        startTracking();
      } else {
        activeTripRef.current = null;
        stopTracking();
      }
    };

    void syncAndStart();

    const handleTripUpdated = () => {
      void syncAndStart();
    };

    const handleResume = () => {
      if (document.visibilityState === "visible" && activeTripRef.current) {
        startTracking();
        void broadcastOnce();
      }
    };

    window.addEventListener("itms:driver-trip-updated", handleTripUpdated);
    document.addEventListener("visibilitychange", handleResume);
    window.addEventListener("focus", handleResume);
    window.addEventListener("online", handleResume);

    return () => {
      cancelled = true;
      window.removeEventListener("itms:driver-trip-updated", handleTripUpdated);
      document.removeEventListener("visibilitychange", handleResume);
      window.removeEventListener("focus", handleResume);
      window.removeEventListener("online", handleResume);
      stopTracking();
    };
  }, [authLoading, currentUser, userData?.role, isOnLiveTracking, startTracking, stopTracking, broadcastOnce]);

  return null;
}

export default DriverBackgroundGpsManager;
