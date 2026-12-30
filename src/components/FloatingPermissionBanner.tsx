"use client";

import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/auth-context";
import { Bell, MapPin, ShieldCheck, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

const PERM_HANDLED_KEY = "itms_perm_banner_handled";
const GEO_PERM_GRANTED_KEY = "itms_geo_permission_granted";

function writeGeoGranted(granted: boolean): void {
  try {
    if (granted) {
      localStorage.setItem(GEO_PERM_GRANTED_KEY, "true");
    } else {
      localStorage.removeItem(GEO_PERM_GRANTED_KEY);
    }
  } catch {
    /* ignore storage errors */
  }
}

function getHandledStorageKey(uid?: string): string {
  return uid ? `${PERM_HANDLED_KEY}_${uid}` : PERM_HANDLED_KEY;
}

function readHandled(uid?: string): boolean {
  try {
    if (uid) {
      return localStorage.getItem(getHandledStorageKey(uid)) === "true";
    }
    return localStorage.getItem(PERM_HANDLED_KEY) === "true";
  } catch {
    return false;
  }
}

function writeHandled(uid?: string): void {
  try {
    if (uid) {
      localStorage.setItem(getHandledStorageKey(uid), "true");
    } else {
      localStorage.setItem(PERM_HANDLED_KEY, "true");
    }
  } catch {
    /* ignore storage errors */
  }
}

export default function FloatingPermissionBanner() {
  const pathname = usePathname();
  const { userData, currentUser, loading: authLoading } = useAuth();

  const [notificationState, setNotificationState] = useState<NotificationPermission | "unsupported">("granted");
  const [geoState, setGeoState] = useState<PermissionState | "unsupported">("granted");
  const [handled, setHandled] = useState<boolean>(true);
  const [checked, setChecked] = useState<boolean>(false);
  const [requesting, setRequesting] = useState(false);

  const checkStatus = useCallback(async () => {
    if (typeof window === "undefined") return;

    if ("Notification" in window) {
      setNotificationState(Notification.permission);
    } else {
      setNotificationState("unsupported");
    }

    if ("permissions" in navigator && navigator.permissions.query) {
      try {
        const geoPermission = await navigator.permissions.query({
          name: "geolocation" as PermissionName,
        });
        if (geoPermission.state === "granted") writeGeoGranted(true);
        if (geoPermission.state === "denied") writeGeoGranted(false);
        setGeoState(geoPermission.state);
        geoPermission.onchange = () => {
          if (geoPermission.state === "granted") writeGeoGranted(true);
          if (geoPermission.state === "denied") writeGeoGranted(false);
          setGeoState(geoPermission.state);
        };
      } catch {
        setGeoState("prompt");
      }
    } else if ("geolocation" in navigator) {
      setGeoState("prompt");
    } else {
      setGeoState("unsupported");
    }

    setChecked(true);
  }, []);

  useEffect(() => {
    if (authLoading || !currentUser?.uid) return;
    const alreadyHandled = readHandled(currentUser.uid);
    setHandled(alreadyHandled);
    if (!alreadyHandled) {
      checkStatus();
    } else {
      setChecked(true);
    }
  }, [authLoading, currentUser?.uid, checkStatus]);

  const handleDismiss = useCallback(() => {
    if (currentUser?.uid) {
      writeHandled(currentUser.uid);
    }
    setHandled(true);
  }, [currentUser?.uid]);

  // Close on Escape key for keyboard accessibility
  useEffect(() => {
    if (handled || !checked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !requesting) handleDismiss();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [handled, checked, requesting, handleDismiss]);

  // Don't render on public landing / login / legal pages
  const isPublicPage =
    pathname === "/" || pathname === "/login" || pathname?.startsWith("/(marketing)");
  if (isPublicPage) return null;

  // Strict role check: ONLY show for authenticated students and drivers.
  if (authLoading || !currentUser || !userData) return null;
  if (userData.role !== "student" && userData.role !== "driver") return null;
  if (!checked || handled) return null;

  const isDriver = userData.role === "driver";

  // Role-relevant checks:
  // - Drivers need Location only (they do not receive student FCM notifications).
  // - Students need Notifications (for trip start/end alerts) and optionally Location.
  const needsNotification = !isDriver && notificationState === "default";
  const needsLocation = geoState === "prompt";

  // Only prompt when at least one relevant permission has not been decided yet.
  if (!needsNotification && !needsLocation) {
    return null;
  }

  const handleAllow = async () => {
    setRequesting(true);
    try {
      // 1. Students: request Notification permission once
      if (needsNotification && "Notification" in window && Notification.permission === "default") {
        try {
          const result = await Notification.requestPermission();
          if (result === "granted") {
            window.dispatchEvent(new Event("itms:notification-permission-updated"));
          }
        } catch (e) {
          console.warn("Notification permission request error:", e);
        }
      }

      // 2. Request Geolocation permission once
      if (needsLocation && "geolocation" in navigator) {
        await new Promise<void>((resolve) => {
          navigator.geolocation.getCurrentPosition(
            () => {
              writeGeoGranted(true);
              resolve();
            },
            (err) => {
              if (err.code === err.PERMISSION_DENIED) {
                writeGeoGranted(false);
              } else {
                writeGeoGranted(true);
              }
              resolve();
            },
            { enableHighAccuracy: false, timeout: 8000 }
          );
        });
      }

      writeHandled(currentUser.uid);
      setHandled(true);
    } finally {
      setRequesting(false);
    }
  };

  const title = isDriver ? "Enable Location Access" : "Stay Updated on Your Bus";
  const description = isDriver
    ? "Location access is required so students can track your live bus position accurately during active trips."
    : needsNotification && needsLocation
      ? "Allow notifications and location access to receive trip alerts and see your distance from nearby stops."
      : needsNotification
        ? "Allow notifications to get instant alerts when your bus starts or ends a trip."
        : "Allow location access to see your distance from nearby bus stops.";

  return (
    <div
      id="floating-permission-banner"
      role="dialog"
      aria-modal="true"
      aria-labelledby="permission-dialog-title"
      aria-describedby="permission-dialog-desc"
      className="fixed inset-0 z-[10002] flex items-center justify-center p-4 sm:p-6 bg-slate-950/45 dark:bg-black/65 backdrop-blur-sm overflow-y-auto"
      suppressHydrationWarning
    >
      <div className="relative w-full max-w-[min(92vw,26rem)] my-auto rounded-3xl bg-white dark:bg-[#111827] border border-amber-200/80 dark:border-amber-500/20 shadow-2xl shadow-slate-900/15 dark:shadow-black/50 overflow-hidden text-slate-900 dark:text-slate-100">
        {/* Subtle caution-style top accent strip */}
        <div className="h-1.5 w-full bg-gradient-to-r from-amber-400 via-orange-400 to-blue-500 dark:from-amber-500 dark:via-orange-500 dark:to-indigo-500" />

        <button
          type="button"
          onClick={handleDismiss}
          disabled={requesting}
          className="absolute top-4 right-4 p-1.5 rounded-full text-slate-400 hover:text-slate-700 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10 transition-colors cursor-pointer"
          aria-label="Dismiss permission prompt"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="p-6 sm:p-7 text-center flex flex-col items-center">
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200/80 dark:border-amber-400/25 text-amber-600 dark:text-amber-400 shadow-sm">
            {isDriver ? <MapPin className="h-7 w-7" /> : <Bell className="h-7 w-7" />}
          </div>

          <h2
            id="permission-dialog-title"
            className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 dark:text-white"
          >
            {title}
          </h2>

          <p
            id="permission-dialog-desc"
            className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed max-w-[34ch]"
          >
            {description}
          </p>

          <div className="mt-4 w-full rounded-xl bg-amber-50/75 dark:bg-amber-950/25 border border-amber-200/70 dark:border-amber-500/20 px-3.5 py-2.5 flex items-center justify-center gap-2 text-xs font-medium text-amber-800 dark:text-amber-300">
            <ShieldCheck className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>You can change this anytime in browser settings</span>
          </div>

          <div className="mt-6 w-full grid grid-cols-2 gap-3">
            <Button
              type="button"
              variant="outline"
              onClick={handleDismiss}
              disabled={requesting}
              className="h-11 rounded-xl text-sm font-semibold border-slate-200 dark:border-white/15 bg-white dark:bg-white/5 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/10 cursor-pointer"
            >
              Not Now
            </Button>
            <Button
              type="button"
              onClick={handleAllow}
              disabled={requesting}
              className="h-11 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white shadow-md shadow-blue-600/20 dark:shadow-indigo-600/25 cursor-pointer"
            >
              {requesting ? "Requesting..." : "Allow Access"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
