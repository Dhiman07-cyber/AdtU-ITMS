import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  isNativePlatform: vi.fn(() => false),
  getPlatform: vi.fn(() => 'web'),
  isPluginAvailable: vi.fn((_name: string) => false),
  pluginMethods: {
    getStatus: vi.fn(),
    requestForegroundLocation: vi.fn(),
    requestNotificationPermission: vi.fn(),
    requestBackgroundLocation: vi.fn(),
    checkAndPromptLocationServices: vi.fn(),
    requestBatteryOptimizationExemption: vi.fn(),
    openAppSettings: vi.fn(),
    startTracking: vi.fn(),
    updateAuthToken: vi.fn(),
    stopTracking: vi.fn(),
    addListener: vi.fn(),
  },
  pushMethods: {
    createChannel: vi.fn().mockResolvedValue(undefined),
    checkPermissions: vi.fn(),
    requestPermissions: vi.fn(),
    register: vi.fn().mockResolvedValue(undefined),
    addListener: vi.fn(),
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => mockState.isNativePlatform(),
    getPlatform: () => mockState.getPlatform(),
    isPluginAvailable: (name: string) => mockState.isPluginAvailable(name),
  },
  registerPlugin: () => mockState.pluginMethods,
}));

vi.mock('@capacitor/push-notifications', () => ({
  PushNotifications: mockState.pushMethods,
}));

import {
  getNativeTrackingStatus,
  isBackgroundTrackingReady,
  isNativeDriverTrackingAvailable,
  startNativeTripTracking,
  stopNativeTripTracking,
  type NativeDriverTrackingStatus,
} from '../driver-tracking';
import {
  checkNativePushPermission,
  ensureNativeNotificationChannels,
  getNativeFcmToken,
  isNativePushAvailable,
} from '../push-notifications';

function makeStatus(overrides: Partial<NativeDriverTrackingStatus> = {}): NativeDriverTrackingStatus {
  return {
    location: 'granted',
    fineLocation: true,
    coarseLocation: true,
    backgroundLocation: 'granted',
    notifications: 'granted',
    locationServicesEnabled: true,
    batteryOptimizationIgnored: true,
    isTracking: false,
    activeTripId: null,
    activeBusId: null,
    androidSdkInt: 35,
    ...overrides,
  };
}

describe('Native Driver Tracking Bridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('window', {});
    mockState.isNativePlatform.mockReturnValue(false);
    mockState.getPlatform.mockReturnValue('web');
    mockState.isPluginAvailable.mockReturnValue(false);
  });

  it('safely reports unavailable on web and older APKs without DriverTracking plugin', async () => {
    expect(isNativeDriverTrackingAvailable()).toBe(false);
    expect(await getNativeTrackingStatus()).toBeNull();
    expect(
      await startNativeTripTracking({
        apiOrigin: 'https://adtu-itms.vercel.app',
        tripId: 'trip-1',
        busId: 'bus_1',
        routeId: 'route_1',
        deviceId: 'dev-1',
        idToken: 'tok-1',
      })
    ).toEqual({ started: false, status: null });
    expect(await stopNativeTripTracking()).toBe(false);
  });

  it('evaluates full Android background readiness accurately', () => {
    expect(isBackgroundTrackingReady(makeStatus())).toBe(true);
    expect(isBackgroundTrackingReady(makeStatus({ backgroundLocation: 'not_required', androidSdkInt: 28 }))).toBe(true);
    expect(isBackgroundTrackingReady(makeStatus({ backgroundLocation: 'prompt' }))).toBe(false);
    expect(isBackgroundTrackingReady(makeStatus({ notifications: 'denied' }))).toBe(false);
    expect(isBackgroundTrackingReady(makeStatus({ locationServicesEnabled: false }))).toBe(false);
    expect(isBackgroundTrackingReady(makeStatus({ batteryOptimizationIgnored: false }))).toBe(false);
    expect(isBackgroundTrackingReady(makeStatus({ fineLocation: false, coarseLocation: false }))).toBe(false);
    expect(isBackgroundTrackingReady(null)).toBe(false);
  });

  it('delegates startTracking and stopTracking when native DriverTracking plugin is present', async () => {
    mockState.isNativePlatform.mockReturnValue(true);
    mockState.getPlatform.mockReturnValue('android');
    mockState.isPluginAvailable.mockImplementation((name) => name === 'DriverTracking');

    const startedStatus = makeStatus({ isTracking: true, activeTripId: 'trip-1', activeBusId: 'bus_1' });
    mockState.pluginMethods.startTracking.mockResolvedValue({ started: true, status: startedStatus });
    mockState.pluginMethods.stopTracking.mockResolvedValue({ stopped: true, status: makeStatus() });

    expect(isNativeDriverTrackingAvailable()).toBe(true);

    const startRes = await startNativeTripTracking({
      apiOrigin: 'https://adtu-itms.vercel.app',
      tripId: 'trip-1',
      busId: 'bus_1',
      routeId: 'route_1',
      deviceId: 'dev-1',
      idToken: 'tok-1',
      busLabel: 'Bus-1',
    });
    expect(startRes.started).toBe(true);
    expect(mockState.pluginMethods.startTracking).toHaveBeenCalledTimes(1);

    expect(await stopNativeTripTracking()).toBe(true);
    expect(mockState.pluginMethods.stopTracking).toHaveBeenCalledTimes(1);
  });
});

describe('Native Push Notifications Bridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('window', {});
    mockState.isNativePlatform.mockReturnValue(false);
    mockState.getPlatform.mockReturnValue('web');
    mockState.isPluginAvailable.mockReturnValue(false);
  });

  it('returns unsupported when native PushNotifications plugin is absent', async () => {
    expect(isNativePushAvailable()).toBe(false);
    expect(await checkNativePushPermission()).toBe('unsupported');
    expect(await getNativeFcmToken()).toBeNull();
  });

  it('creates bus_alerts and announcements channels and resolves native Android FCM token', async () => {
    mockState.isNativePlatform.mockReturnValue(true);
    mockState.getPlatform.mockReturnValue('android');
    mockState.isPluginAvailable.mockImplementation((name) => name === 'PushNotifications');
    mockState.pushMethods.checkPermissions.mockResolvedValue({ receive: 'granted' });

    const listeners: Record<string, (arg: any) => void> = {};
    mockState.pushMethods.addListener.mockImplementation(async (eventName: string, cb: (arg: any) => void) => {
      listeners[eventName] = cb;
      return { remove: vi.fn().mockResolvedValue(undefined) };
    });
    mockState.pushMethods.register.mockImplementation(async () => {
      listeners.registration?.({ value: 'f'.repeat(140) });
    });

    await ensureNativeNotificationChannels();
    expect(mockState.pushMethods.createChannel).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'bus_alerts', importance: 5 })
    );
    expect(mockState.pushMethods.createChannel).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'announcements', importance: 5 })
    );

    const token = await getNativeFcmToken(2000);
    expect(token).toBe('f'.repeat(140));
  });
});
