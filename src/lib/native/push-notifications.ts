import { Capacitor } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';

export type NativePushPermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported';

export interface NativePushPayload {
  title?: string;
  body?: string;
  data: Record<string, string>;
}

/**
 * True only when running inside a native Capacitor build that bundles
 * @capacitor/push-notifications. Safely returns false on web/PWA and older APKs.
 */
export function isNativePushAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('PushNotifications');
}

function normalizePermissionState(raw: string | undefined): NativePushPermissionState {
  if (raw === 'granted') return 'granted';
  if (raw === 'denied') return 'denied';
  if (raw === 'prompt' || raw === 'prompt-with-rationale') return 'prompt';
  return 'unsupported';
}

export async function ensureNativeNotificationChannels(): Promise<void> {
  if (!isNativePushAvailable() || Capacitor.getPlatform() !== 'android') return;
  try {
    const { PushNotifications } = await import('@capacitor/push-notifications');
    await Promise.allSettled([
      PushNotifications.createChannel({
        id: 'bus_alerts',
        name: 'Bus Trip Alerts',
        description: 'Instant alerts when your assigned bus starts or ends a trip.',
        importance: 5,
        visibility: 1,
        sound: 'default',
        vibration: true,
      }),
      PushNotifications.createChannel({
        id: 'announcements',
        name: 'Transport Announcements',
        description: 'Important schedule updates and notices from AdtU Transport.',
        importance: 5,
        visibility: 1,
        sound: 'default',
        vibration: true,
      }),
    ]);
  } catch (err) {
    console.warn('[NativePush] Failed to ensure notification channels:', err);
  }
}

export async function checkNativePushPermission(): Promise<NativePushPermissionState> {
  if (!isNativePushAvailable()) return 'unsupported';
  try {
    const { PushNotifications } = await import('@capacitor/push-notifications');
    const result = await PushNotifications.checkPermissions();
    return normalizePermissionState(result.receive);
  } catch (err) {
    console.warn('[NativePush] checkPermissions failed:', err);
    return 'unsupported';
  }
}

export async function requestNativePushPermission(): Promise<NativePushPermissionState> {
  if (!isNativePushAvailable()) return 'unsupported';
  try {
    const { PushNotifications } = await import('@capacitor/push-notifications');
    await ensureNativeNotificationChannels();
    const result = await PushNotifications.requestPermissions();
    return normalizePermissionState(result.receive);
  } catch (err) {
    console.warn('[NativePush] requestPermissions failed:', err);
    return 'denied';
  }
}

/**
 * Registers the native device with FCM (Android) / APNs (iOS) and resolves
 * with the registration token. Returns null gracefully if permission is not
 * granted or if Firebase google-services.json is absent in a debug build.
 */
export async function getNativeFcmToken(timeoutMs = 15000): Promise<string | null> {
  if (!isNativePushAvailable()) return null;

  const perm = await checkNativePushPermission();
  if (perm !== 'granted') return null;

  await ensureNativeNotificationChannels();

  const { PushNotifications } = await import('@capacitor/push-notifications');

  return new Promise<string | null>((resolve) => {
    let settled = false;
    let regHandle: PluginListenerHandle | null = null;
    let errHandle: PluginListenerHandle | null = null;

    const cleanup = () => {
      if (regHandle) void regHandle.remove();
      if (errHandle) void errHandle.remove();
    };

    const finish = (token: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      resolve(token);
    };

    const timer = setTimeout(() => {
      console.warn('[NativePush] Timed out waiting for FCM registration token');
      finish(null);
    }, timeoutMs);

    (async () => {
      try {
        regHandle = await PushNotifications.addListener('registration', (token) => {
          finish(token?.value || null);
        });
        errHandle = await PushNotifications.addListener('registrationError', (err) => {
          console.error('[NativePush] Native FCM registration error:', err);
          finish(null);
        });
        await PushNotifications.register();
      } catch (err) {
        console.warn('[NativePush] register() failed (check google-services.json in APK):', err);
        finish(null);
      }
    })();
  });
}

export interface NativePushEventHandlers {
  onTokenRefresh?: (token: string) => void;
  onForegroundMessage?: (payload: NativePushPayload) => void;
  onNotificationTap?: (payload: NativePushPayload) => void;
}

export async function subscribeNativePushEvents(
  handlers: NativePushEventHandlers
): Promise<() => Promise<void>> {
  if (!isNativePushAvailable()) {
    return async () => {};
  }

  const { PushNotifications } = await import('@capacitor/push-notifications');
  const handles: PluginListenerHandle[] = [];

  if (handlers.onTokenRefresh) {
    handles.push(
      await PushNotifications.addListener('registration', (token) => {
        if (token?.value) handlers.onTokenRefresh?.(token.value);
      })
    );
  }

  if (handlers.onForegroundMessage) {
    handles.push(
      await PushNotifications.addListener('pushNotificationReceived', (notification) => {
        const rawData = (notification?.data ?? {}) as Record<string, unknown>;
        const data: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawData)) {
          if (v !== undefined && v !== null) data[k] = String(v);
        }
        handlers.onForegroundMessage?.({
          title: notification?.title,
          body: notification?.body,
          data,
        });
      })
    );
  }

  if (handlers.onNotificationTap) {
    handles.push(
      await PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
        const notification = action?.notification;
        const rawData = (notification?.data ?? {}) as Record<string, unknown>;
        const data: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawData)) {
          if (v !== undefined && v !== null) data[k] = String(v);
        }
        handlers.onNotificationTap?.({
          title: notification?.title,
          body: notification?.body,
          data,
        });
      })
    );
  }

  return async () => {
    await Promise.allSettled(handles.map((h) => h.remove()));
  };
}
