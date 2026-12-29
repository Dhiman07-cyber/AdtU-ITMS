"use client";

import { useAuth } from "@/contexts/auth-context";
import { useToast } from "@/contexts/toast-context";
import {
  getFCMToken,
  onForegroundMessage,
  saveFCMToken,
} from "@/lib/fcm-service";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

// ─── Constants ───────────────────────────────────────────────────────────────
const TOKEN_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours
const LS_TOKEN_KEY_PREFIX = "fcm_device_token_";
const LS_LAST_SYNC_PREFIX = "fcm_last_sync_";

export function FCMTokenManager() {
  const { currentUser, userData } = useAuth();
  const pathname = usePathname();
  const { addToast } = useToast();
  const addToastRef = useRef(addToast);
  const isSyncing = useRef(false);
  const refreshTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Keep toast ref current to avoid stale closures
  useEffect(() => {
    addToastRef.current = addToast;
  }, [addToast]);

  const isStudent = userData?.role === "student";

  // ── Core Token Sync ──────────────────────────────────────────────────────
  const syncToken = async (force = false): Promise<void> => {
    if (!currentUser?.uid || !isStudent) return;

    if (isSyncing.current) return; // Prevent concurrent syncs
    isSyncing.current = true;

    try {
      // 1. Check browser support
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
      // Only register the FCM token once Notification permission is already granted.
      if (!("Notification" in window) || Notification.permission !== "granted") {
        return;
      }

      // 3. Get FCM token from Firebase SDK
      const fcmToken = await getFCMToken();
      if (!fcmToken) {
        console.error(
          "❌ [FCMTokenManager] getFCMToken() returned null. " +
            "Check NEXT_PUBLIC_FIREBASE_VAPID_KEY env var and that the service worker registered successfully."
        );
        return;
      }

      // 4. Check if sync is needed (sessionStorage ensures every new app session syncs with Supabase)
      const ssSyncKey = `fcm_session_synced_${currentUser.uid}`;
      const lsTokenKey = `${LS_TOKEN_KEY_PREFIX}${currentUser.uid}`;
      const cachedToken = localStorage.getItem(lsTokenKey);
      const isNewToken = cachedToken !== fcmToken;
      const sessionSynced = sessionStorage.getItem(ssSyncKey) === "true";

      // Skip ONLY if token is unchanged AND we already synced in this browser session
      if (!force && !isNewToken && sessionSynced) {
        return;
      }

      if (isNewToken) {
        console.log("🔑 FCM token changed or first registration, saving...");
      } else {
        console.log("🔄 Periodic FCM token refresh (keeping token alive)...");
      }

      // 5. Get fresh auth ID token
      const idToken = await currentUser.getIdToken(true);

      // 6. Save to PostgreSQL via API
      const saved = await saveFCMToken(currentUser.uid, fcmToken, "web", idToken);
      if (saved) {
        localStorage.setItem(lsTokenKey, fcmToken);
        localStorage.setItem(
          `${LS_LAST_SYNC_PREFIX}${currentUser.uid}`,
          String(Date.now())
        );
        sessionStorage.setItem(ssSyncKey, "true");
        if (isNewToken) {
          console.log(
            "✅ [FCMTokenManager] FCM token registered successfully (token length:",
            fcmToken.length,
            ")"
          );
        } else {
          console.log("🔄 [FCMTokenManager] FCM token refreshed successfully.");
        }
      } else {
        console.error(
          "❌ [FCMTokenManager] saveFCMToken() returned false — token NOT saved to fcm_tokens table. " +
            "Check /api/save-fcm-token response in Network tab for HTTP 400/403/500."
        );
        localStorage.removeItem(lsTokenKey);
        sessionStorage.removeItem(ssSyncKey);
      }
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

    // Initial sync on mount (only registers if permission is already granted)
    syncToken();

    // Immediately register token when user grants permission via the banner
    const handlePermissionGranted = () => {
      syncToken(true);
    };
    window.addEventListener(
      "itms:notification-permission-updated",
      handlePermissionGranted
    );

    // Periodic refresh to keep token alive and catch rotations
    refreshTimerRef.current = setInterval(() => {
      syncToken();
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
  }, [currentUser?.uid, isStudent]);

  // ── Visibility-Based Re-Sync ─────────────────────────────────────────────
  useEffect(() => {
    if (!currentUser?.uid || !isStudent) return;

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        const lsSyncKey = `${LS_LAST_SYNC_PREFIX}${currentUser.uid}`;
        const lastSync = parseInt(localStorage.getItem(lsSyncKey) || "0", 10);
        const timeSinceLastSync = Date.now() - lastSync;

        if (timeSinceLastSync > 60 * 60 * 1000) {
          syncToken();
        }
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [currentUser?.uid, isStudent]);

  // ── Foreground Message Listener ──────────────────────────────────────────
  useEffect(() => {
    if (!currentUser?.uid || !isStudent) return;

    let unsubscribe: (() => void) | null = null;

    try {
      unsubscribe = onForegroundMessage((payload) => {
        console.log("📩 Foreground FCM message:", payload);

        const data = payload?.data || {};
        const title = payload?.notification?.title;
        const body = payload?.notification?.body;

        const isTrackingPage = pathname === "/student/track-bus";
        const isTripEvent =
          data.type === "TRIP_STARTED" || data.type === "TRIP_ENDED";

        if (isTrackingPage && isTripEvent) {
          console.log("🔇 Skipping FCM toast - user is on tracking page");
          return;
        }

        if (data.type === "TRIP_STARTED") {
          addToastRef.current?.(
            body || "🚌 Your bus has started its journey! Track it live now.",
            "success"
          );
        } else if (data.type === "TRIP_ENDED") {
          addToastRef.current?.(body || "🏁 Your bus trip has ended.", "info");
        } else if (title || body) {
          addToastRef.current?.(body || title || "New notification", "info");
        }
      });
    } catch {
      // Silently fail — foreground messaging not critical
    }

    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, [currentUser?.uid, isStudent, pathname]);

  return null;
}
