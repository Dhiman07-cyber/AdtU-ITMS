"use client";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  getNativeTrackingStatus,
  isNativeDriverTrackingAvailable,
  openNativeAppSettings,
  promptNativeLocationServices,
  requestNativeForegroundLocation,
} from "@/lib/native/driver-tracking";
import { AlertCircle, ArrowLeft, Lock, MapPin, Navigation, RefreshCw, Settings, ShieldAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import React, { useCallback, useEffect, useState } from "react";

interface LocationPermissionGateProps {
  role: 'student' | 'driver';
  children: React.ReactNode;
}

/**
 * LocationPermissionGate
 *
 * Strict access control gate for live-tracking routes (Student: Track Bus; Driver: Live Location Sharing).
 * On Capacitor Android APK builds, checks both runtime location permission AND actual device Location
 * Services (GPS hardware toggle), offering 1-tap native prompts and direct Android App Settings links.
 */
const GEO_PERM_GRANTED_KEY = 'itms_geo_permission_granted';

function readGeoGranted(): boolean {
  try {
    return localStorage.getItem(GEO_PERM_GRANTED_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeGeoGranted(granted: boolean): void {
  try {
    if (granted) {
      localStorage.setItem(GEO_PERM_GRANTED_KEY, 'true');
    } else {
      localStorage.removeItem(GEO_PERM_GRANTED_KEY);
    }
  } catch {}
}

type GateStatus = 'checking' | 'granted' | 'prompt' | 'denied' | 'gps_off' | 'unsupported';

export default function LocationPermissionGate({
  role,
  children
}: LocationPermissionGateProps) {
  const router = useRouter();
  const [permissionStatus, setPermissionStatus] = useState<GateStatus>('checking');
  const [requesting, setRequesting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isNative = isNativeDriverTrackingAvailable();

  const checkStatus = useCallback(async () => {
    if (typeof window === 'undefined') return;

    if (isNative) {
      const status = await getNativeTrackingStatus();
      if (status) {
        const hasPerm = status.fineLocation || status.coarseLocation;
        writeGeoGranted(hasPerm);
        if (!hasPerm) {
          setPermissionStatus(status.location === 'denied' ? 'denied' : 'prompt');
          return;
        }
        if (!status.locationServicesEnabled) {
          setPermissionStatus('gps_off');
          return;
        }
        setPermissionStatus('granted');
        return;
      }
    }

    if (!('geolocation' in navigator)) {
      setPermissionStatus('unsupported');
      return;
    }

    if ('permissions' in navigator && navigator.permissions.query) {
      try {
        const result = await Promise.race<PermissionStatus | null>([
          navigator.permissions.query({ name: 'geolocation' as PermissionName }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
        ]);
        if (result) {
          if (result.state === 'granted') {
            writeGeoGranted(true);
            setPermissionStatus('granted');
          } else if (result.state === 'denied') {
            writeGeoGranted(false);
            setPermissionStatus('denied');
          } else if (readGeoGranted()) {
            // Some browsers/WebViews report 'prompt' on reload even after permission was granted.
            // Trust the prior grant and let live geolocation clear it if actually revoked.
            setPermissionStatus('granted');
          } else {
            setPermissionStatus(result.state);
          }
          result.onchange = () => {
            if (result.state === 'granted') {
              writeGeoGranted(true);
              setPermissionStatus('granted');
            } else if (result.state === 'denied') {
              writeGeoGranted(false);
              setPermissionStatus('denied');
            } else {
              setPermissionStatus(result.state);
            }
          };
          return;
        }
      } catch {
        // Fallback for browsers with restricted permissions API
      }
    }

    if (readGeoGranted()) {
      setPermissionStatus('granted');
      return;
    }

    setPermissionStatus('prompt');
  }, [isNative]);

  useEffect(() => {
    void checkStatus();
  }, [checkStatus]);

  // Automatically re-check when returning from Android Settings / GPS toggle
  useEffect(() => {
    if (!isNative || permissionStatus === 'granted') return;
    const onReturn = () => {
      if (document.visibilityState === 'visible') {
        void checkStatus();
      }
    };
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, [isNative, permissionStatus, checkStatus]);

  const handleRequestNativePermission = async () => {
    if (typeof window === 'undefined') return;
    setRequesting(true);
    setErrorMessage(null);

    if (isNative) {
      try {
        let status = await requestNativeForegroundLocation();
        if (status && (status.fineLocation || status.coarseLocation)) {
          writeGeoGranted(true);
          if (!status.locationServicesEnabled) {
            status = (await promptNativeLocationServices()) ?? status;
          }
          if (status.locationServicesEnabled) {
            setPermissionStatus('granted');
          } else {
            setPermissionStatus('gps_off');
            setErrorMessage('Please turn on device Location (GPS) to continue.');
          }
        } else {
          writeGeoGranted(false);
          setPermissionStatus('denied');
          setErrorMessage('Location permission was denied. Open Android App Settings to allow Location.');
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to request location permission.');
      } finally {
        setRequesting(false);
      }
      return;
    }

    if (!navigator.geolocation) {
      setRequesting(false);
      setPermissionStatus('unsupported');
      return;
    }

    // Call browser geolocation API directly
    navigator.geolocation.getCurrentPosition(
      () => {
        setRequesting(false);
        writeGeoGranted(true);
        setPermissionStatus('granted');
      },
      (error) => {
        setRequesting(false);
        if (error.code === error.PERMISSION_DENIED) {
          writeGeoGranted(false);
          setPermissionStatus('denied');
          setErrorMessage('Location permission was denied. Please update your browser site permissions.');
        } else if (error.code === error.POSITION_UNAVAILABLE || error.code === error.TIMEOUT) {
          writeGeoGranted(true);
          setPermissionStatus('granted');
        } else {
          setErrorMessage(error.message || 'Failed to obtain location.');
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 12000,
        maximumAge: 0
      }
    );
  };

  const handleTurnOnLocationServices = async () => {
    setRequesting(true);
    setErrorMessage(null);
    try {
      const status = await promptNativeLocationServices();
      if (status?.locationServicesEnabled) {
        setPermissionStatus('granted');
      } else {
        setErrorMessage('Device Location (GPS) is still off. Please switch Location ON in phone settings.');
      }
    } finally {
      setRequesting(false);
    }
  };

  const handleOpenSettings = async () => {
    setRequesting(true);
    try {
      await openNativeAppSettings();
      await checkStatus();
    } finally {
      setRequesting(false);
    }
  };

  if (permissionStatus === 'granted') {
    return <>{children}</>;
  }

  if (permissionStatus === 'checking') {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center p-6 text-center">
        <div className="w-10 h-10 border-3 border-blue-500/20 border-t-blue-500 rounded-full animate-spin mb-4" />
        <p className="text-sm text-zinc-400 font-medium">Verifying location permissions...</p>
      </div>
    );
  }

  const isDriver = role === 'driver';
  const dashboardPath = isDriver ? '/driver' : '/student';

  const headingText = permissionStatus === 'gps_off'
    ? "Turn on device location (GPS)"
    : "Location access needed";

  const descriptionText = permissionStatus === 'gps_off'
    ? "Location permission is allowed, but your phone's GPS / Location service is currently turned off."
    : isDriver
      ? "Turn on precise location to share your live bus position with students during trips."
      : "Turn on location to see your nearest pickup stop and live bus distance.";

  return (
    <div
      id="location-permission-blocking-gate"
      className="fixed inset-0 z-[10005] bg-white/95 dark:bg-zinc-950/95 flex items-center justify-center p-4 overflow-y-auto"
      suppressHydrationWarning
    >
      <Card className="max-w-sm w-full bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 shadow-lg rounded-2xl text-slate-900 dark:text-zinc-100 my-auto">
        <CardHeader className="p-5 pb-3 text-center">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-200">
            {permissionStatus === 'denied' ? (
              <ShieldAlert className="h-5 w-5 text-amber-600 dark:text-amber-400" />
            ) : permissionStatus === 'gps_off' ? (
              <Navigation className="h-5 w-5 text-amber-600 dark:text-amber-400" />
            ) : (
              <MapPin className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            )}
          </div>
          <CardTitle className="text-base font-semibold text-slate-900 dark:text-zinc-100">
            {headingText}
          </CardTitle>
          <CardDescription className="text-xs text-slate-600 dark:text-zinc-400 mt-1.5 leading-relaxed">
            {descriptionText}
          </CardDescription>
        </CardHeader>

        <CardContent className="p-5 pt-2 space-y-4">
          {errorMessage && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/50 flex items-start gap-2.5">
              <AlertCircle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
              <p className="text-xs text-red-700 dark:text-red-300 leading-snug">{errorMessage}</p>
            </div>
          )}

          {permissionStatus === 'denied' && (
            <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/50 space-y-1.5 text-slate-700 dark:text-zinc-300 text-xs">
              <div className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400 font-medium">
                <Lock className="h-3.5 w-3.5" />
                <span>How to allow location</span>
              </div>
              {isNative ? (
                <ol className="list-decimal list-inside space-y-1 text-[11px] leading-relaxed">
                  <li>Tap <strong>Open App Settings</strong> below.</li>
                  <li>Go to <strong>Permissions → Location</strong>.</li>
                  <li>Select <strong>{isDriver ? 'Allow all the time' : 'Allow while using the app'}</strong> and enable <strong>Use precise location</strong>.</li>
                </ol>
              ) : (
                <ol className="list-decimal list-inside space-y-1 text-[11px] leading-relaxed">
                  <li>Open site settings from the lock icon in your browser bar.</li>
                  <li>Set <strong>Location</strong> to <strong>Allow</strong>.</li>
                  <li>Tap <strong>Refresh</strong> below.</li>
                </ol>
              )}
            </div>
          )}

          <div className="flex flex-col gap-2">
            {permissionStatus === 'gps_off' ? (
              <Button
                onClick={() => void handleTurnOnLocationServices()}
                disabled={requesting}
                className="w-full h-11 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg cursor-pointer"
              >
                <Navigation className="mr-1.5 h-3.5 w-3.5" />
                {requesting ? "Checking GPS..." : "Turn on Location Services"}
              </Button>
            ) : permissionStatus === 'denied' ? (
              isNative ? (
                <Button
                  onClick={() => void handleOpenSettings()}
                  disabled={requesting}
                  className="w-full h-11 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg cursor-pointer"
                >
                  <Settings className="mr-1.5 h-3.5 w-3.5" />
                  Open App Settings
                </Button>
              ) : (
                <Button
                  onClick={() => window.location.reload()}
                  className="w-full h-11 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg cursor-pointer"
                >
                  <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                  Refresh page
                </Button>
              )
            ) : (
              <Button
                onClick={() => void handleRequestNativePermission()}
                disabled={requesting}
                className="w-full h-11 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg cursor-pointer"
              >
                <MapPin className="mr-1.5 h-3.5 w-3.5" />
                {requesting ? "Requesting..." : "Allow location"}
              </Button>
            )}

            <Button
              variant="ghost"
              onClick={() => router.push(dashboardPath)}
              className="w-full h-10 text-xs font-medium text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100 rounded-lg cursor-pointer"
            >
              <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
              Back to dashboard
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
