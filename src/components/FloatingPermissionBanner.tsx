"use client";

import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/auth-context";
import {
  getNativeTrackingStatus,
  isBackgroundTrackingReady,
  isNativeDriverTrackingAvailable,
  openNativeAppSettings,
  promptNativeLocationServices,
  requestNativeBackgroundLocation,
  requestNativeBatteryOptimizationExemption,
  requestNativeForegroundLocation,
  requestNativeNotificationPermission,
  type NativeDriverTrackingStatus,
} from "@/lib/native/driver-tracking";
import {
  checkNativePushPermission,
  isNativePushAvailable,
  requestNativePushPermission,
} from "@/lib/native/push-notifications";
import {
  BatteryCharging,
  Bell,
  CheckCircle2,
  MapPin,
  Navigation,
  ShieldCheck,
  X,
} from "lucide-react";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

const PERM_HANDLED_KEY = "itms_perm_banner_handled";
const NATIVE_DRIVER_SETUP_DISMISSED_KEY = "itms_native_driver_setup_dismissed";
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

function readHandled(uid?: string, keyPrefix?: string): boolean {
  try {
    const key = keyPrefix
      ? uid ? `${keyPrefix}_${uid}` : keyPrefix
      : getHandledStorageKey(uid);
    return localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

function writeHandled(uid?: string, keyPrefix?: string): void {
  try {
    const key = keyPrefix
      ? uid ? `${keyPrefix}_${uid}` : keyPrefix
      : getHandledStorageKey(uid);
    localStorage.setItem(key, "true");
  } catch {
    /* ignore storage errors */
  }
}

export default function FloatingPermissionBanner() {
  const pathname = usePathname();
  const { userData, currentUser, loading: authLoading } = useAuth();

  const [notificationState, setNotificationState] = useState<NotificationPermission | "unsupported">("granted");
  const [geoState, setGeoState] = useState<PermissionState | "unsupported">("granted");
  const [nativeDriverStatus, setNativeDriverStatus] = useState<NativeDriverTrackingStatus | null>(null);
  const [nativePushState, setNativePushState] = useState<"granted" | "denied" | "prompt" | "unsupported">("unsupported");
  const [handled, setHandled] = useState<boolean>(true);
  const [checked, setChecked] = useState<boolean>(false);
  const [requesting, setRequesting] = useState(false);

  const isDriver = userData?.role === "driver";
  const nativeDriverCapable = isNativeDriverTrackingAvailable();
  const nativePushCapable = isNativePushAvailable();

  const checkStatus = useCallback(async () => {
    if (typeof window === "undefined") return;

    if (nativeDriverCapable) {
      const status = await getNativeTrackingStatus();
      setNativeDriverStatus(status);
      if (status) {
        writeGeoGranted(status.fineLocation || status.coarseLocation);
        setGeoState(
          status.fineLocation || status.coarseLocation
            ? "granted"
            : status.location === "denied"
              ? "denied"
              : "prompt"
        );
      }
    }

    if (nativePushCapable) {
      const pushPerm = await checkNativePushPermission();
      setNativePushState(pushPerm);
      setNotificationState(
        pushPerm === "granted"
          ? "granted"
          : pushPerm === "denied"
            ? "denied"
            : pushPerm === "prompt"
              ? "default"
              : "unsupported"
      );
    } else if ("Notification" in window) {
      setNotificationState(Notification.permission);
    } else {
      setNotificationState("unsupported");
    }

    if (!nativeDriverCapable) {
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
    }

    setChecked(true);
  }, [nativeDriverCapable, nativePushCapable]);

  useEffect(() => {
    if (authLoading || !currentUser?.uid) return;
    // Drivers on the new native Android APK use a dedicated storage key so upgrading
    // from an older APK automatically prompts once for Background Location + Battery.
    const alreadyHandled = isDriver && nativeDriverCapable
      ? readHandled(currentUser.uid, NATIVE_DRIVER_SETUP_DISMISSED_KEY)
      : readHandled(currentUser.uid);
    setHandled(alreadyHandled);
    if (!alreadyHandled) {
      void checkStatus();
    } else {
      setChecked(true);
    }
  }, [authLoading, currentUser?.uid, isDriver, nativeDriverCapable, checkStatus]);

  // Re-check permissions when returning from Android Settings ("Allow all the time" / Battery)
  useEffect(() => {
    if (handled || !checked || (!nativeDriverCapable && !nativePushCapable)) return;
    const onReturn = () => {
      if (document.visibilityState === "visible") {
        void checkStatus();
      }
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [handled, checked, nativeDriverCapable, nativePushCapable, checkStatus]);

  const handleDismiss = useCallback(() => {
    if (currentUser?.uid) {
      if (isDriver && nativeDriverCapable) {
        writeHandled(currentUser.uid, NATIVE_DRIVER_SETUP_DISMISSED_KEY);
      } else {
        writeHandled(currentUser.uid);
      }
    }
    setHandled(true);
  }, [currentUser?.uid, isDriver, nativeDriverCapable]);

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

  // ── Native Android Driver Setup Flow ────────────────────────────────────
  if (isDriver && nativeDriverCapable && nativeDriverStatus) {
    if (isBackgroundTrackingReady(nativeDriverStatus)) {
      return null;
    }

    const hasForegroundLocation = nativeDriverStatus.fineLocation || nativeDriverStatus.coarseLocation;
    const needsLocation = !hasForegroundLocation;
    const needsGpsOn = !nativeDriverStatus.locationServicesEnabled;
    const needsNotifications = nativeDriverStatus.notifications !== "granted";
    const needsBackgroundLocation =
      nativeDriverStatus.backgroundLocation !== "granted" &&
      nativeDriverStatus.backgroundLocation !== "not_required";
    const needsBattery = !nativeDriverStatus.batteryOptimizationIgnored;

    const handleNativeDriverStepAll = async () => {
      setRequesting(true);
      try {
        let latest: NativeDriverTrackingStatus | null = nativeDriverStatus;

        // Step 1: Foreground Precise Location (Android requires this BEFORE Background Location)
        if (!latest.fineLocation && !latest.coarseLocation) {
          latest = (await requestNativeForegroundLocation()) ?? latest;
          if (latest.location === "denied" && !latest.fineLocation && !latest.coarseLocation) {
            latest = (await openNativeAppSettings()) ?? latest;
          }
        }

        // Step 2: Turn on hardware Location Services (GPS) if disabled
        if (!latest.locationServicesEnabled) {
          latest = (await promptNativeLocationServices()) ?? latest;
        }

        // Step 3: Notifications (Android 13+ requires POST_NOTIFICATIONS for live foreground service banner)
        if (latest.notifications !== "granted") {
          latest = (await requestNativeNotificationPermission()) ?? latest;
        }

        // Step 4: Background Location ("Allow all the time") — strictly separate second step
        if (
          (latest.fineLocation || latest.coarseLocation) &&
          latest.backgroundLocation !== "granted" &&
          latest.backgroundLocation !== "not_required"
        ) {
          latest = (await requestNativeBackgroundLocation()) ?? latest;
        }

        // Step 5: Unrestricted battery usage so OEM battery killers do not freeze tracking during calls
        if (!latest.batteryOptimizationIgnored) {
          latest = (await requestNativeBatteryOptimizationExemption()) ?? latest;
        }

        setNativeDriverStatus(latest);
        if (isBackgroundTrackingReady(latest)) {
          writeHandled(currentUser.uid, NATIVE_DRIVER_SETUP_DISMISSED_KEY);
          setHandled(true);
        }
      } finally {
        setRequesting(false);
      }
    };

    const checklistItems = [
      {
        id: "location",
        label: "Precise Location",
        detail: "Required to broadcast live bus GPS coordinates.",
        done: !needsLocation,
        icon: MapPin,
        action: async () => {
          setRequesting(true);
          try {
            const next = nativeDriverStatus.location === "denied"
              ? await openNativeAppSettings()
              : await requestNativeForegroundLocation();
            if (next) setNativeDriverStatus(next);
          } finally {
            setRequesting(false);
          }
        },
      },
      {
        id: "gps",
        label: "Device Location (GPS)",
        detail: "Turns on high-accuracy GPS hardware.",
        done: !needsGpsOn,
        icon: Navigation,
        action: async () => {
          setRequesting(true);
          try {
            const next = await promptNativeLocationServices();
            if (next) setNativeDriverStatus(next);
          } finally {
            setRequesting(false);
          }
        },
      },
      {
        id: "notifications",
        label: "Trip Status Notification",
        detail: "Shows the active trip bar while app is minimized.",
        done: !needsNotifications,
        icon: Bell,
        action: async () => {
          setRequesting(true);
          try {
            const next = nativeDriverStatus.notifications === "denied"
              ? await openNativeAppSettings()
              : await requestNativeNotificationPermission();
            if (next) setNativeDriverStatus(next);
          } finally {
            setRequesting(false);
          }
        },
      },
      {
        id: "background",
        label: 'Background Location ("Allow all the time")',
        detail: "Keeps live bus tracking running during calls or screen lock.",
        done: !needsBackgroundLocation,
        icon: ShieldCheck,
        action: async () => {
          setRequesting(true);
          try {
            let latest = nativeDriverStatus;
            if (!latest.fineLocation && !latest.coarseLocation) {
              latest = (await requestNativeForegroundLocation()) ?? latest;
            }
            const next = await requestNativeBackgroundLocation();
            if (next) setNativeDriverStatus(next);
          } finally {
            setRequesting(false);
          }
        },
      },
      {
        id: "battery",
        label: "Unrestricted Background Battery",
        detail: "Prevents Android from pausing GPS in the background.",
        done: !needsBattery,
        icon: BatteryCharging,
        action: async () => {
          setRequesting(true);
          try {
            const next = await requestNativeBatteryOptimizationExemption();
            if (next) setNativeDriverStatus(next);
          } finally {
            setRequesting(false);
          }
        },
      },
    ];

    return (
      <div
        id="floating-permission-banner"
        role="dialog"
        aria-modal="true"
        aria-labelledby="permission-dialog-title"
        aria-describedby="permission-dialog-desc"
        className="fixed inset-0 z-[10002] flex items-center justify-center p-4 sm:p-6 bg-slate-950/55 dark:bg-black/75 backdrop-blur-sm overflow-y-auto"
        suppressHydrationWarning
      >
        <div className="relative w-full max-w-[min(94vw,27rem)] my-auto rounded-3xl bg-white dark:bg-[#111827] border border-blue-200/80 dark:border-blue-500/25 shadow-2xl overflow-hidden text-slate-900 dark:text-slate-100">
          <div className="h-1.5 w-full bg-gradient-to-r from-blue-500 via-indigo-500 to-emerald-500" />

          <button
            type="button"
            onClick={handleDismiss}
            disabled={requesting}
            className="absolute top-4 right-4 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10 transition-colors cursor-pointer"
            aria-label="Dismiss background tracking setup"
          >
            <X className="h-4 w-4" />
          </button>

          <div className="p-5 sm:p-6">
            <div className="flex flex-col items-center text-center mb-4">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 dark:bg-blue-500/15 border border-blue-200/80 dark:border-blue-400/25 text-blue-600 dark:text-blue-400">
                <Navigation className="h-6 w-6" />
              </div>
              <h2
                id="permission-dialog-title"
                className="text-lg font-bold tracking-tight text-slate-900 dark:text-white"
              >
                Enable Background Bus Tracking
              </h2>
              <p
                id="permission-dialog-desc"
                className="mt-1.5 text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed"
              >
                COOL ITMS collects location in the background only during an active trip so students keep seeing live bus updates even if you answer a call or minimize the app.
              </p>
            </div>

            <ul className="space-y-2 mb-5">
              {checklistItems.map((item) => {
                const Icon = item.icon;
                return (
                  <li
                    key={item.id}
                    className={`flex items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-left ${
                      item.done
                        ? "bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200/80 dark:border-emerald-500/25"
                        : "bg-slate-50/90 dark:bg-white/[0.04] border-slate-200/80 dark:border-white/10"
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      {item.done ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400 mt-0.5" />
                      ) : (
                        <Icon className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-white leading-snug">
                          {item.label}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                          {item.detail}
                        </p>
                      </div>
                    </div>
                    {!item.done && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={requesting}
                        onClick={() => void item.action()}
                        className="shrink-0 h-8 px-2.5 text-[11px] font-semibold rounded-lg border-blue-200 dark:border-blue-500/30 text-blue-700 dark:text-blue-300 cursor-pointer"
                      >
                        Allow
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>

            <div className="grid grid-cols-2 gap-3">
              <Button
                type="button"
                variant="outline"
                onClick={handleDismiss}
                disabled={requesting}
                className="h-11 rounded-xl text-sm font-semibold border-slate-200 dark:border-white/15 bg-white dark:bg-white/5 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Later
              </Button>
              <Button
                type="button"
                onClick={() => void handleNativeDriverStepAll()}
                disabled={requesting}
                className="h-11 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white shadow-md cursor-pointer"
              >
                {requesting ? "Configuring..." : "Allow All"}
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ── Standard Web / Native Student Flow ──────────────────────────────────
  const needsNotification = !isDriver && (
    nativePushCapable
      ? nativePushState === "prompt"
      : notificationState === "default"
  );
  const needsLocation = geoState === "prompt";

  if (!needsNotification && !needsLocation) {
    return null;
  }

  const handleAllow = async () => {
    setRequesting(true);
    try {
      // 1. Students: request Notification permission (native Android 13+ or Web Push)
      if (needsNotification) {
        if (nativePushCapable) {
          const result = await requestNativePushPermission();
          setNativePushState(result);
          if (result === "granted") {
            window.dispatchEvent(new Event("itms:notification-permission-updated"));
          }
        } else if ("Notification" in window && Notification.permission === "default") {
          try {
            const result = await Notification.requestPermission();
            if (result === "granted") {
              window.dispatchEvent(new Event("itms:notification-permission-updated"));
            }
          } catch (e) {
            console.warn("Notification permission request error:", e);
          }
        }
      }

      // 2. Request Geolocation permission (native Android plugin or Web Geolocation)
      if (needsLocation) {
        if (nativeDriverCapable) {
          const status = await requestNativeForegroundLocation();
          if (status) {
            writeGeoGranted(status.fineLocation || status.coarseLocation);
          }
        } else if ("geolocation" in navigator) {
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
          className="absolute top-4 right-4 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-400 hover:text-slate-700 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10 transition-colors cursor-pointer"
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
            <span>
              {nativePushCapable || nativeDriverCapable
                ? "You can change this anytime in Android App Settings"
                : "You can change this anytime in browser settings"}
            </span>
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
              onClick={() => void handleAllow()}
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
