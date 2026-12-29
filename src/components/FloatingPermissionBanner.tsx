"use client";

import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/auth-context";
import { Bell, MapPin, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

const PERM_HANDLED_KEY = "itms_perm_banner_handled";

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
        setGeoState(geoPermission.state);
        geoPermission.onchange = () => {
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

  const handleDismiss = () => {
    writeHandled(currentUser.uid);
    setHandled(true);
  };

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
            () => resolve(),
            () => resolve(),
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

  const title = isDriver ? "Allow location access" : "Enable bus alerts & location";
  const description = isDriver
    ? "Used to share your live bus location during trips."
    : needsNotification && needsLocation
      ? "Get notified when your bus starts and track nearby stops."
      : needsNotification
        ? "Get notified when your bus starts or ends a trip."
        : "Used to show your distance from nearby bus stops.";

  return (
    <div
      id="floating-permission-banner"
      role="region"
      aria-label="App permissions"
      className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-6 sm:w-full sm:max-w-sm z-[9990] pointer-events-auto"
      suppressHydrationWarning
    >
      <div className="relative rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 shadow-lg p-4 text-slate-900 dark:text-zinc-100">
        <button
          type="button"
          onClick={handleDismiss}
          className="absolute top-3 right-3 p-1 rounded-md text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors"
          aria-label="Dismiss permission prompt"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="flex items-start gap-3 pr-6">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-200">
            {isDriver ? <MapPin className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold leading-snug">{title}</h3>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
              {description}
            </p>
          </div>
        </div>

        <div className="mt-3 flex items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleDismiss}
            disabled={requesting}
            className="h-8 px-3 text-xs text-slate-600 dark:text-zinc-300"
          >
            Not now
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={handleAllow}
            disabled={requesting}
            className="h-8 px-3.5 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white"
          >
            {requesting ? "Requesting..." : "Allow"}
          </Button>
        </div>
      </div>
    </div>
  );
}
