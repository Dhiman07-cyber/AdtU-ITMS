import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';

export type NativeLocationPermissionState = 'granted' | 'coarse' | 'denied' | 'prompt';
export type NativeBackgroundLocationState = 'granted' | 'denied' | 'prompt' | 'not_required';
export type NativeNotificationPermissionState = 'granted' | 'denied' | 'prompt';

export interface NativeDriverTrackingStatus {
  location: NativeLocationPermissionState;
  fineLocation: boolean;
  coarseLocation: boolean;
  backgroundLocation: NativeBackgroundLocationState;
  notifications: NativeNotificationPermissionState;
  locationServicesEnabled: boolean;
  batteryOptimizationIgnored: boolean;
  isTracking: boolean;
  activeTripId: string | null;
  activeBusId: string | null;
  androidSdkInt: number;
  resolved?: boolean;
  requiresForegroundFirst?: boolean;
}

export interface NativeLocationUpdateEvent {
  lat: number;
  lng: number;
  accuracy: number;
  speed: number;
  heading: number;
  capturedAt: number;
}

export interface NativeUploadResultEvent {
  accepted: boolean;
  statusCode: number;
  tripId: string;
  capturedAt: number;
  networkError: boolean;
  rejected: boolean;
}

export interface NativeTokenRefreshEvent {
  reason: string;
}

export interface NativeTrackingStoppedEvent {
  reason: string;
  statusCode: number;
}

export interface StartNativeTrackingOptions {
  apiOrigin: string;
  tripId: string;
  busId: string;
  routeId: string;
  deviceId: string;
  idToken: string;
  refreshToken?: string;
  firebaseApiKey?: string;
  busLabel?: string;
}

interface DriverTrackingPluginInterface {
  getStatus(): Promise<NativeDriverTrackingStatus>;
  requestForegroundLocation(): Promise<NativeDriverTrackingStatus>;
  requestNotificationPermission(): Promise<NativeDriverTrackingStatus>;
  requestBackgroundLocation(): Promise<NativeDriverTrackingStatus>;
  checkAndPromptLocationServices(): Promise<NativeDriverTrackingStatus>;
  requestBatteryOptimizationExemption(): Promise<NativeDriverTrackingStatus>;
  openAppSettings(): Promise<NativeDriverTrackingStatus>;
  startTracking(options: StartNativeTrackingOptions): Promise<{
    started: boolean;
    status: NativeDriverTrackingStatus;
  }>;
  updateAuthToken(options: { idToken?: string; refreshToken?: string }): Promise<{ updated: boolean }>;
  stopTracking(): Promise<{ stopped: boolean; status: NativeDriverTrackingStatus }>;
  addListener(
    eventName: 'locationUpdate',
    listenerFunc: (event: NativeLocationUpdateEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'uploadResult',
    listenerFunc: (event: NativeUploadResultEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'tokenRefreshNeeded',
    listenerFunc: (event: NativeTokenRefreshEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'trackingStopped',
    listenerFunc: (event: NativeTrackingStoppedEvent) => void
  ): Promise<PluginListenerHandle>;
}

const DriverTracking = registerPlugin<DriverTrackingPluginInterface>('DriverTracking');

/**
 * True only when running inside a native Capacitor APK that includes the
 * first-party DriverTracking Android plugin. Safely returns false on web/PWA
 * and on older APKs loaded against live server.url.
 */
export function isNativeDriverTrackingAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('DriverTracking');
}

export function isBackgroundTrackingReady(status: NativeDriverTrackingStatus | null): boolean {
  if (!status) return false;
  const hasLocation = status.fineLocation || status.coarseLocation;
  const hasBg = status.backgroundLocation === 'granted' || status.backgroundLocation === 'not_required';
  const hasNotif = status.notifications === 'granted';
  return hasLocation && status.locationServicesEnabled && hasBg && hasNotif && status.batteryOptimizationIgnored;
}

export async function getNativeTrackingStatus(): Promise<NativeDriverTrackingStatus | null> {
  if (!isNativeDriverTrackingAvailable()) return null;
  try {
    return await DriverTracking.getStatus();
  } catch (err) {
    console.warn('[NativeDriverTracking] getStatus failed:', err);
    return null;
  }
}

export async function requestNativeForegroundLocation(): Promise<NativeDriverTrackingStatus | null> {
  if (!isNativeDriverTrackingAvailable()) return null;
  return DriverTracking.requestForegroundLocation();
}

export async function requestNativeNotificationPermission(): Promise<NativeDriverTrackingStatus | null> {
  if (!isNativeDriverTrackingAvailable()) return null;
  return DriverTracking.requestNotificationPermission();
}

export async function requestNativeBackgroundLocation(): Promise<NativeDriverTrackingStatus | null> {
  if (!isNativeDriverTrackingAvailable()) return null;
  return DriverTracking.requestBackgroundLocation();
}

export async function promptNativeLocationServices(): Promise<NativeDriverTrackingStatus | null> {
  if (!isNativeDriverTrackingAvailable()) return null;
  return DriverTracking.checkAndPromptLocationServices();
}

export async function requestNativeBatteryOptimizationExemption(): Promise<NativeDriverTrackingStatus | null> {
  if (!isNativeDriverTrackingAvailable()) return null;
  return DriverTracking.requestBatteryOptimizationExemption();
}

export async function openNativeAppSettings(): Promise<NativeDriverTrackingStatus | null> {
  if (!isNativeDriverTrackingAvailable()) return null;
  return DriverTracking.openAppSettings();
}

export async function startNativeTripTracking(
  options: StartNativeTrackingOptions
): Promise<{ started: boolean; status: NativeDriverTrackingStatus | null }> {
  if (!isNativeDriverTrackingAvailable()) {
    return { started: false, status: null };
  }
  return DriverTracking.startTracking(options);
}

export async function syncNativeAuthToken(idToken: string, refreshToken?: string): Promise<boolean> {
  if (!isNativeDriverTrackingAvailable()) return false;
  try {
    const res = await DriverTracking.updateAuthToken({ idToken, refreshToken });
    return Boolean(res?.updated);
  } catch {
    return false;
  }
}

export async function stopNativeTripTracking(): Promise<boolean> {
  if (!isNativeDriverTrackingAvailable()) return false;
  try {
    const res = await DriverTracking.stopTracking();
    return Boolean(res?.stopped);
  } catch (err) {
    console.warn('[NativeDriverTracking] stopTracking failed:', err);
    return false;
  }
}

export interface NativeTrackingListenerHandlers {
  onLocationUpdate?: (event: NativeLocationUpdateEvent) => void;
  onUploadResult?: (event: NativeUploadResultEvent) => void;
  onTokenRefreshNeeded?: (event: NativeTokenRefreshEvent) => void;
  onTrackingStopped?: (event: NativeTrackingStoppedEvent) => void;
}

export async function subscribeNativeTrackingEvents(
  handlers: NativeTrackingListenerHandlers
): Promise<() => Promise<void>> {
  if (!isNativeDriverTrackingAvailable()) {
    return async () => {};
  }

  const handles: PluginListenerHandle[] = [];

  if (handlers.onLocationUpdate) {
    handles.push(await DriverTracking.addListener('locationUpdate', handlers.onLocationUpdate));
  }
  if (handlers.onUploadResult) {
    handles.push(await DriverTracking.addListener('uploadResult', handlers.onUploadResult));
  }
  if (handlers.onTokenRefreshNeeded) {
    handles.push(await DriverTracking.addListener('tokenRefreshNeeded', handlers.onTokenRefreshNeeded));
  }
  if (handlers.onTrackingStopped) {
    handles.push(await DriverTracking.addListener('trackingStopped', handlers.onTrackingStopped));
  }

  return async () => {
    await Promise.allSettled(handles.map((h) => h.remove()));
  };
}
