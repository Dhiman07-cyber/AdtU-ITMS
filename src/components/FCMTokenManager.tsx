"use client";

import { useAuth } from "@/contexts/auth-context";
import { useToast } from "@/contexts/toast-context";
import {
  getFCMToken,
  onForegroundMessage,
  saveFCMToken,
} from "@/lib/fcm-service";
import {
  checkNativePushPermission,
  getNativeFcmToken,
  isNativePushAvailable,
  subscribeNativePushEvents,
} from "@/lib/native/push-notifications";
import { Capacitor } from "@capacitor/core";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

// ─── Constants ───────────────────────────────────────────────────────────────
const TOKEN_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours
const LS_TOKEN_KEY_PREFIX = "fcm_device_token_";
const LS_LAST_SYNC_PREFIX = "fcm_last_sync_";

export function FCMTokenManager() {
  const { currentUser, userData } = useAuth();
  const router = useRouter();
  const { addToast } = useToast();
  const addToastRef = useRef(addToast);
  const routerRef = useRef(router);
  const isSyncing = useRef(false);
  const refreshTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    addToastRef.current = addToast;
  }, [addToast]);

  useEffect(() => {
    routerRef.current = router;
  }, [router]);

  const isStudent = userData?.role === "student";
  const isNativePush = isNativePushAvailable();

  const persistToken = async (
    uid: string,
    fcmToken: string,
    platform: "android" | "ios" | "web",
    force: boolean
  ): Promise<void> => {
    if (!currentUser) return;

    const ssSyncKey = `fcm_session_synced_${uid}_${platform}`;
    const lsTokenKey = `${LS_TOKEN_KEY_PREFIX}${uid}_${platform}`;
    const cachedToken = localStorage.getItem(lsTokenKey);
    const isNewToken = cachedToken !== fcmToken;
    const sessionSynced = sessionStorage.getItem(ssSyncKey) === "true";

    if (!force && !isNewToken && sessionSynced) {
      return;
    }

    const idToken = await currentUser.getIdToken(true);
    const saved = await saveFCMToken(uid, fcmToken, platform, idToken);
    if (saved) {
      localStorage.setItem(lsTokenKey, fcmToken);
      localStorage.setItem(`${LS_LAST_SYNC_PREFIX}${uid}`, String(Date.now()));
      sessionStorage.setItem(ssSyncKey, "true");
    } else {
      console.error(
        `❌ [FCMTokenManager] saveFCMToken() returned false for ${platform} token — check /api/save-fcm-token.`
      );
      localStorage.removeItem(lsTokenKey);
      sessionStorage.removeItem(ssSyncKey);
    }
  };

  // ── Core Token Sync (Native Android/iOS FCM + Web Push) ──────────────────
  const syncToken = async (force = false): Promise<void> => {
    if (!currentUser?.uid || !isStudent) return;

    if (isSyncing.current) return;
    isSyncing.current = true;

    try {
      if (isNativePush) {
        const nativePerm = await checkNativePushPermission();
        if (nativePerm !== "granted") {
          return;
        }
        const nativeToken = await getNativeFcmToken();
        if (!nativeToken) {
          console.warn(
            "⚠️ [FCMTokenManager] Native FCM token unavailable (verify google-services.json in APK build)."
          );
          return;
        }
        const platform = Capacitor.getPlatform() === "ios" ? "ios" : "android";
        await persistToken(currentUser.uid, nativeToken, platform, force);
        return;
      }

      // 1. Check browser support (Web / PWA)
      if (
        typeof window === "undefined" ||
        !("serviceWorker" in navigator) ||
        !("PushManager" in window)
      ) {
        console.warn(
          "⚠️ [FCMTokenManager] Browser does not support push notifications — skipping token sync."
        );
        return;
      }

      // 2. Do NOT trigger a second native prompt here — FloatingPermissionBanner owns the prompt.
      if (!("Notification" in window) || Notification.permission !== "granted") {
        return;
      }

      // 3. Get FCM token from Firebase Web SDK
      const fcmToken = await getFCMToken();
      if (!fcmToken) {
        console.error(
          "❌ [FCMTokenManager] getFCMToken() returned null. " +
            "Check NEXT_PUBLIC_FIREBASE_VAPID_KEY env var and that the service worker registered successfully."
        );
        return;
      }

      await persistToken(currentUser.uid, fcmToken, "web", force);
    } catch (error) {
      // CRITICAL: Never crash the host page
      console.warn("⚠️ FCM sync error (non-critical):", error);
    } finally {
      isSyncing.current = false;
    }
  };

  // ── Initial Registration + Periodic Refresh ──────────────────────────────
  useEffect(() => {
    if (!currentUser?.uid || !isStudent) return;

    void syncToken();

    const handlePermissionGranted = () => {
      void syncToken(true);
    };
    window.addEventListener(
      "itms:notification-permission-updated",
      handlePermissionGranted
    );

    refreshTimerRef.current = setInterval(() => {
      void syncToken();
    }, TOKEN_REFRESH_INTERVAL_MS);

    return () => {
      window.removeEventListener(
        "itms:notification-permission-updated",
        handlePermissionGranted
      );
      if (refreshTimerRef.current) {
        clearInterval(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
  }, [currentUser?.uid, isStudent, isNativePush]);

  // ── Visibility-Based Re-Sync ─────────────────────────────────────────────
  useEffect(() => {
    if (!currentUser?.uid || !isStudent) return;

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        const lsSyncKey = `${LS_LAST_SYNC_PREFIX}${currentUser.uid}`;
        const lastSync = parseInt(localStorage.getItem(lsSyncKey) || "0", 10);
        const timeSinceLastSync = Date.now() - lastSync;

        if (timeSinceLastSync > 60 * 60 * 1000) {
          void syncToken();
        }
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [currentUser?.uid, isStudent, isNativePush]);

  // ── Foreground Message + Native Push Tap Listeners ───────────────────────
  useEffect(() => {
    if (!currentUser?.uid || !isStudent) return;

    if (isNativePush) {
      let cancelled = false;
      let unsubscribeNative: (() => Promise<void>) | null = null;
      const platform = Capacitor.getPlatform() === "ios" ? "ios" : "android";

      void (async () => {
        try {
          unsubscribeNative = await subscribeNativePushEvents({
            onTokenRefresh: (token) => {
              if (!cancelled && currentUser?.uid) {
                void persistToken(currentUser.uid, token, platform, true);
              }
            },
            onForegroundMessage: (payload) => {
              if (cancelled) return;
              const eventType = payload.data?.type;
              const isTripEvent =
                eventType === "TRIP_STARTED" || eventType === "TRIP_ENDED";
              if (isTripEvent) return;
              if (payload.title || payload.body) {
                addToastRef.current?.(payload.body || payload.title || "New notification", "info");
              }
            },
            onNotificationTap: (payload) => {
              if (cancelled) return;
              const eventType = payload.data?.type;
              if (eventType === "TRIP_STARTED" || eventType === "trip_started") {
                routerRef.current.push("/student/track-bus");
              } else if (eventType === "TRIP_ENDED" || eventType === "trip_ended") {
                routerRef.current.push("/student");
              } else {
                routerRef.current.push("/student/notifications");
              }
            },
          });
          if (cancelled && unsubscribeNative) {
            await unsubscribeNative();
          }
        } catch {
          // Non-critical
        }
      })();

      return () => {
        cancelled = true;
        if (unsubscribeNative) void unsubscribeNative();
      };
    }

    let unsubscribe: (() => void) | null = null;

    try {
      unsubscribe = onForegroundMessage((payload) => {
        const data = payload?.data || {};
        const title = payload?.notification?.title;
        const body = payload?.notification?.body;

        const isTripEvent =
          data.type === "TRIP_STARTED" || data.type === "TRIP_ENDED";

        // Student is already inside the app — skip foreground trip start/end toasts.
        if (isTripEvent) {
          return;
        }

        if (title || body) {
          addToastRef.current?.(body || title || "New notification", "info");
        }
      });
    } catch {
      // Silently fail — foreground messaging not critical
    }

    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, [currentUser?.uid, isStudent, isNativePush]);

  return null;
}
