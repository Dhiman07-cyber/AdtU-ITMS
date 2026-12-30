package in.edu.adtu.itms;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.android.gms.common.api.ResolvableApiException;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.LocationSettingsRequest;
import com.google.android.gms.location.Priority;
import java.net.URI;

/**
 * First-party Capacitor 8 plugin exposing:
 *  - Staged Android runtime permission checks & requests (foreground location,
 *    background location, notifications)
 *  - Hardware Location Services (GPS) readiness check & native "Turn on device location" prompt
 *  - Battery optimization exemption check & prompt
 *  - Native Foreground Service lifecycle control for continuous background driver GPS sharing
 */
@CapacitorPlugin(
    name = "DriverTracking",
    permissions = {
        @Permission(
            alias = "location",
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            }
        ),
        @Permission(
            alias = "backgroundLocation",
            strings = { Manifest.permission.ACCESS_BACKGROUND_LOCATION }
        ),
        @Permission(
            alias = "notifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        )
    }
)
public class DriverTrackingPlugin extends Plugin {

    private ActivityResultLauncher<IntentSenderRequest> locationSettingsLauncher;
    @Nullable
    private PluginCall pendingLocationSettingsCall;

    @Override
    public void load() {
        super.load();
        NotificationChannels.ensureAll(getContext());

        locationSettingsLauncher = bridge.registerForActivityResult(
            new ActivityResultContracts.StartIntentSenderForResult(),
            result -> {
                PluginCall savedCall = pendingLocationSettingsCall;
                pendingLocationSettingsCall = null;
                if (savedCall != null) {
                    JSObject payload = buildStatusObject();
                    payload.put("resolved", result.getResultCode() == Activity.RESULT_OK);
                    savedCall.resolve(payload);
                }
            }
        );

        DriverLocationService.setEventListener(new DriverLocationService.ServiceEventListener() {
            @Override
            public void onLocationUpdate(
                double lat,
                double lng,
                double accuracy,
                double speedKmh,
                double heading,
                long capturedAtMs
            ) {
                JSObject data = new JSObject();
                data.put("lat", lat);
                data.put("lng", lng);
                data.put("accuracy", accuracy);
                data.put("speed", speedKmh);
                data.put("heading", heading);
                data.put("capturedAt", capturedAtMs);
                notifyListeners("locationUpdate", data);
            }

            @Override
            public void onUploadResult(
                boolean accepted,
                int statusCode,
                String tripId,
                long capturedAtMs,
                boolean networkError,
                boolean rejected
            ) {
                JSObject data = new JSObject();
                data.put("accepted", accepted);
                data.put("statusCode", statusCode);
                data.put("tripId", tripId);
                data.put("capturedAt", capturedAtMs);
                data.put("networkError", networkError);
                data.put("rejected", rejected);
                notifyListeners("uploadResult", data);
            }

            @Override
            public void onTokenRefreshNeeded(String reason) {
                JSObject data = new JSObject();
                data.put("reason", reason);
                notifyListeners("tokenRefreshNeeded", data);
            }

            @Override
            public void onTrackingStopped(String reason, int statusCode) {
                JSObject data = new JSObject();
                data.put("reason", reason);
                data.put("statusCode", statusCode);
                notifyListeners("trackingStopped", data);
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        DriverLocationService.setEventListener(null);
        pendingLocationSettingsCall = null;
        super.handleOnDestroy();
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void requestForegroundLocation(PluginCall call) {
        if (hasFineLocation()) {
            call.resolve(buildStatusObject());
            return;
        }
        requestPermissionForAlias("location", call, "foregroundLocationCallback");
    }

    @PermissionCallback
    private void foregroundLocationCallback(PluginCall call) {
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            call.resolve(buildStatusObject());
            return;
        }
        if (hasNotificationPermission()) {
            call.resolve(buildStatusObject());
            return;
        }
        requestPermissionForAlias("notifications", call, "notificationPermissionCallback");
    }

    @PermissionCallback
    private void notificationPermissionCallback(PluginCall call) {
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void requestBackgroundLocation(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.resolve(buildStatusObject());
            return;
        }
        if (!hasAnyLocationPermission()) {
            JSObject status = buildStatusObject();
            status.put("requiresForegroundFirst", true);
            call.resolve(status);
            return;
        }
        if (hasBackgroundLocation()) {
            call.resolve(buildStatusObject());
            return;
        }
        requestPermissionForAlias("backgroundLocation", call, "backgroundLocationCallback");
    }

    @PermissionCallback
    private void backgroundLocationCallback(PluginCall call) {
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void checkAndPromptLocationServices(PluginCall call) {
        if (isLocationServicesEnabled()) {
            JSObject status = buildStatusObject();
            status.put("resolved", true);
            call.resolve(status);
            return;
        }

        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable");
            return;
        }

        LocationRequest request = new LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 3000L)
            .setMinUpdateIntervalMillis(2000L)
            .build();
        LocationSettingsRequest settingsRequest = new LocationSettingsRequest.Builder()
            .addLocationRequest(request)
            .setAlwaysShow(true)
            .build();

        LocationServices.getSettingsClient(activity)
            .checkLocationSettings(settingsRequest)
            .addOnSuccessListener(response -> {
                JSObject status = buildStatusObject();
                status.put("resolved", true);
                call.resolve(status);
            })
            .addOnFailureListener(exception -> {
                if (exception instanceof ResolvableApiException && locationSettingsLauncher != null) {
                    try {
                        ResolvableApiException resolvable = (ResolvableApiException) exception;
                        pendingLocationSettingsCall = call;
                        IntentSenderRequest senderRequest = new IntentSenderRequest.Builder(
                            resolvable.getResolution().getIntentSender()
                        ).build();
                        locationSettingsLauncher.launch(senderRequest);
                        return;
                    } catch (RuntimeException ignored) {
                        pendingLocationSettingsCall = null;
                    }
                }
                openLocationSettingsFallback(call);
            });
    }

    private void openLocationSettingsFallback(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS);
            startActivityForResult(call, intent, "settingsActivityCallback");
        } catch (ActivityNotFoundException e) {
            JSObject status = buildStatusObject();
            status.put("resolved", false);
            call.resolve(status);
        }
    }

    @SuppressLint("BatteryLife")
    @PluginMethod
    public void requestBatteryOptimizationExemption(PluginCall call) {
        if (isBatteryOptimizationIgnored()) {
            call.resolve(buildStatusObject());
            return;
        }

        String packageName = getContext().getPackageName();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + packageName));
                startActivityForResult(call, intent, "settingsActivityCallback");
                return;
            } catch (ActivityNotFoundException | SecurityException ignored) {
                // Fall through to general battery optimization settings screen
            }

            try {
                Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                startActivityForResult(call, fallback, "settingsActivityCallback");
                return;
            } catch (ActivityNotFoundException ignored) {
                // Fall through to App Details settings
            }
        }

        openAppSettings(call);
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            startActivityForResult(call, intent, "settingsActivityCallback");
        } catch (ActivityNotFoundException e) {
            call.resolve(buildStatusObject());
        }
    }

    @ActivityCallback
    private void settingsActivityCallback(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject status = buildStatusObject();
        status.put("resolved", isLocationServicesEnabled());
        call.resolve(status);
    }

    @PluginMethod
    public void startTracking(PluginCall call) {
        String apiOrigin = sanitizeApiOrigin(call.getString("apiOrigin"));
        String tripId = call.getString("tripId", "").trim();
        String busId = call.getString("busId", "").trim();
        String routeId = call.getString("routeId", "").trim();
        String deviceId = call.getString("deviceId", "").trim();
        String idToken = call.getString("idToken", "").trim();
        String refreshToken = call.getString("refreshToken", "").trim();
        String firebaseApiKey = call.getString("firebaseApiKey", "").trim();
        String busLabel = call.getString("busLabel", "").trim();

        if (apiOrigin == null) {
            call.reject("Untrusted or invalid API origin");
            return;
        }
        if (tripId.isEmpty() || busId.isEmpty() || deviceId.isEmpty() || idToken.isEmpty()) {
            call.reject("Missing required trip tracking parameters");
            return;
        }
        if (!hasAnyLocationPermission()) {
            call.reject("Location permission is required before starting live trip tracking");
            return;
        }

        DriverLocationService.SessionConfig config = new DriverLocationService.SessionConfig(
            apiOrigin,
            tripId,
            busId,
            routeId,
            deviceId,
            busLabel,
            firebaseApiKey,
            idToken,
            refreshToken
        );
        DriverLocationService.configureSession(config);

        Intent serviceIntent = new Intent(getContext(), DriverLocationService.class);
        serviceIntent.setAction(DriverLocationService.ACTION_START);

        try {
            ContextCompat.startForegroundService(getContext(), serviceIntent);
            JSObject result = new JSObject();
            result.put("started", true);
            result.put("status", buildStatusObject());
            call.resolve(result);
        } catch (RuntimeException e) {
            DriverLocationService.clearSession();
            call.reject("Failed to start background location service: " + e.getMessage());
        }
    }

    @PluginMethod
    public void updateAuthToken(PluginCall call) {
        String idToken = call.getString("idToken", "").trim();
        String refreshToken = call.getString("refreshToken", "").trim();
        if (!idToken.isEmpty() || !refreshToken.isEmpty()) {
            DriverLocationService.updateAuthTokens(
                idToken.isEmpty() ? null : idToken,
                refreshToken.isEmpty() ? null : refreshToken
            );
        }
        JSObject result = new JSObject();
        result.put("updated", true);
        call.resolve(result);
    }

    @PluginMethod
    public void stopTracking(PluginCall call) {
        DriverLocationService.clearSession();
        Intent stopIntent = new Intent(getContext(), DriverLocationService.class);
        stopIntent.setAction(DriverLocationService.ACTION_STOP);
        try {
            if (DriverLocationService.isRunning()) {
                getContext().startService(stopIntent);
            } else {
                getContext().stopService(stopIntent);
            }
        } catch (RuntimeException ignored) {
            try {
                getContext().stopService(stopIntent);
            } catch (RuntimeException ignoredAgain) {}
        }
        JSObject result = new JSObject();
        result.put("stopped", true);
        result.put("status", buildStatusObject());
        call.resolve(result);
    }

    private JSObject buildStatusObject() {
        JSObject status = new JSObject();
        boolean fine = hasFineLocation();
        boolean coarse = hasCoarseLocation();

        String locationState;
        if (fine) {
            locationState = "granted";
        } else if (coarse) {
            locationState = "coarse";
        } else {
            PermissionState capState = getPermissionState("location");
            locationState = capState == PermissionState.DENIED ? "denied" : "prompt";
        }

        String backgroundState;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            backgroundState = "not_required";
        } else if (hasBackgroundLocation()) {
            backgroundState = "granted";
        } else {
            PermissionState capBg = getPermissionState("backgroundLocation");
            backgroundState = capBg == PermissionState.DENIED ? "denied" : "prompt";
        }

        String notificationState;
        boolean notificationsEnabledInOs = NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            notificationState = notificationsEnabledInOs ? "granted" : "denied";
        } else if (hasNotificationPermission()) {
            notificationState = notificationsEnabledInOs ? "granted" : "denied";
        } else {
            PermissionState capNotif = getPermissionState("notifications");
            notificationState = capNotif == PermissionState.DENIED ? "denied" : "prompt";
        }

        status.put("location", locationState);
        status.put("fineLocation", fine);
        status.put("coarseLocation", coarse);
        status.put("backgroundLocation", backgroundState);
        status.put("notifications", notificationState);
        status.put("locationServicesEnabled", isLocationServicesEnabled());
        status.put("batteryOptimizationIgnored", isBatteryOptimizationIgnored());
        status.put("isTracking", DriverLocationService.isRunning());
        status.put("activeTripId", DriverLocationService.getActiveTripId());
        status.put("activeBusId", DriverLocationService.getActiveBusId());
        status.put("androidSdkInt", Build.VERSION.SDK_INT);
        return status;
    }

    private boolean hasFineLocation() {
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasCoarseLocation() {
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_COARSE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasAnyLocationPermission() {
        return hasFineLocation() || hasCoarseLocation();
    }

    private boolean hasBackgroundLocation() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return true;
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_BACKGROUND_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasNotificationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true;
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED;
    }

    private boolean isLocationServicesEnabled() {
        LocationManager lm = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return lm.isLocationEnabled();
        }
        try {
            return lm.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
                lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
        } catch (RuntimeException e) {
            return false;
        }
    }

    private boolean isBatteryOptimizationIgnored() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
    }

    /**
     * Strict origin validation (prevents leaking driver Bearer tokens to untrusted origins).
     * Allows only HTTPS on the configured Capacitor server host or official ADTU ITMS / Vercel hosts,
     * plus local HTTP exclusively for debug builds.
     */
    @Nullable
    private String sanitizeApiOrigin(@Nullable String rawOrigin) {
        if (rawOrigin == null || rawOrigin.trim().isEmpty()) {
            return null;
        }
        try {
            URI uri = URI.create(rawOrigin.trim());
            String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";
            String host = uri.getHost() != null ? uri.getHost().toLowerCase() : "";
            if (host.isEmpty() || uri.getUserInfo() != null) {
                return null;
            }

            String configuredHost = null;
            String configuredUrl = bridge != null ? bridge.getServerUrl() : null;
            if (configuredUrl != null && !configuredUrl.isEmpty()) {
                try {
                    URI cfg = URI.create(configuredUrl);
                    if (cfg.getHost() != null) {
                        configuredHost = cfg.getHost().toLowerCase();
                    }
                } catch (IllegalArgumentException ignored) {}
            }

            boolean isTrustedProdHost =
                host.equals("adtu-itms.vercel.app") ||
                host.endsWith(".vercel.app") ||
                host.equals("bus.adtu.in") ||
                host.endsWith(".adtu.in") ||
                (configuredHost != null && host.equals(configuredHost));

            boolean isDebugBuild = (getContext().getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            boolean isLocalDebugHost = isDebugBuild && (
                host.equals("localhost") ||
                host.equals("127.0.0.1") ||
                host.equals("10.0.2.2") ||
                host.endsWith(".devtunnels.ms")
            );

            if ("https".equals(scheme) && (isTrustedProdHost || isLocalDebugHost)) {
                int port = uri.getPort();
                return "https://" + host + (port > 0 ? ":" + port : "");
            }
            if ("http".equals(scheme) && isLocalDebugHost) {
                int port = uri.getPort();
                return "http://" + host + (port > 0 ? ":" + port : "");
            }
            return null;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
