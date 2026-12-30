package in.edu.adtu.itms;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import com.google.android.gms.location.FusedLocationProviderClient;
import com.google.android.gms.location.LocationCallback;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationResult;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.Priority;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/**
 * Native Android Foreground Service (foregroundServiceType="location") that keeps
 * driver GPS tracking and HTTP ingestion to /api/location/update running reliably
 * even when COOL ITMS is minimized, the screen is locked, or the driver is on a call.
 */
public class DriverLocationService extends Service {

    private static final String TAG = "DriverLocationService";

    public static final String ACTION_START = "in.edu.adtu.itms.action.START_DRIVER_TRACKING";
    public static final String ACTION_STOP = "in.edu.adtu.itms.action.STOP_DRIVER_TRACKING";

    private static final int NOTIFICATION_ID = 41001;
    private static final long LOCATION_INTERVAL_MS = 3000L;
    private static final long LOCATION_MIN_INTERVAL_MS = 2000L;
    private static final long LOCATION_MAX_DELAY_MS = 4000L;
    private static final long MIN_UPLOAD_INTERVAL_MS = 2700L;
    private static final long MAX_FIX_AGE_MS = 20000L;
    private static final double MAX_ACCEPTED_ACCURACY_METERS = 150.0;
    private static final long PROACTIVE_TOKEN_REFRESH_MS = 50L * 60L * 1000L;
    private static final long WAKE_LOCK_TIMEOUT_MS = 12L * 60L * 60L * 1000L;
    private static final int HTTP_CONNECT_TIMEOUT_MS = 5000;
    private static final int HTTP_READ_TIMEOUT_MS = 6000;

    public interface ServiceEventListener {
        void onLocationUpdate(
            double lat,
            double lng,
            double accuracy,
            double speedKmh,
            double heading,
            long capturedAtMs
        );
        void onUploadResult(
            boolean accepted,
            int statusCode,
            String tripId,
            long capturedAtMs,
            boolean networkError,
            boolean rejected
        );
        void onTokenRefreshNeeded(String reason);
        void onTrackingStopped(String reason, int statusCode);
    }

    public static final class SessionConfig {
        public final String apiOrigin;
        public final String tripId;
        public final String busId;
        public final String routeId;
        public final String deviceId;
        public final String busLabel;
        public final String firebaseApiKey;
        public String idToken;
        public String refreshToken;
        public long tokenUpdatedAtMs;

        public SessionConfig(
            String apiOrigin,
            String tripId,
            String busId,
            String routeId,
            String deviceId,
            String busLabel,
            String firebaseApiKey,
            String idToken,
            String refreshToken
        ) {
            this.apiOrigin = apiOrigin;
            this.tripId = tripId;
            this.busId = busId;
            this.routeId = routeId;
            this.deviceId = deviceId;
            this.busLabel = busLabel;
            this.firebaseApiKey = firebaseApiKey;
            this.idToken = idToken;
            this.refreshToken = refreshToken;
            this.tokenUpdatedAtMs = System.currentTimeMillis();
        }
    }

    private static final Object SESSION_LOCK = new Object();
    private static SessionConfig activeSession = null;
    private static final AtomicBoolean RUNNING = new AtomicBoolean(false);
    private static volatile ServiceEventListener eventListener = null;

    private FusedLocationProviderClient fusedLocationClient;
    private LocationCallback fusedLocationCallback;
    private LocationManager fallbackLocationManager;
    private LocationListener fallbackLocationListener;
    private boolean usingFallbackLocationManager = false;

    private PowerManager.WakeLock wakeLock;
    private ExecutorService uploadExecutor;

    private volatile long lastUploadAttemptMs = 0L;
    private volatile long lastUploadedCapturedAtMs = 0L;
    @Nullable
    private volatile String lastTrackedTripId = null;
    private volatile boolean foregroundStarted = false;

    public static void setEventListener(@Nullable ServiceEventListener listener) {
        eventListener = listener;
    }

    public static void configureSession(@NonNull SessionConfig config) {
        synchronized (SESSION_LOCK) {
            activeSession = config;
        }
    }

    public static void updateAuthTokens(@Nullable String idToken, @Nullable String refreshToken) {
        synchronized (SESSION_LOCK) {
            if (activeSession == null) return;
            if (idToken != null && !idToken.isEmpty()) {
                activeSession.idToken = idToken;
                activeSession.tokenUpdatedAtMs = System.currentTimeMillis();
            }
            if (refreshToken != null && !refreshToken.isEmpty()) {
                activeSession.refreshToken = refreshToken;
            }
        }
    }

    public static void clearSession() {
        synchronized (SESSION_LOCK) {
            activeSession = null;
        }
    }

    public static boolean isRunning() {
        return RUNNING.get();
    }

    @Nullable
    public static String getActiveTripId() {
        synchronized (SESSION_LOCK) {
            return activeSession != null ? activeSession.tripId : null;
        }
    }

    @Nullable
    public static String getActiveBusId() {
        synchronized (SESSION_LOCK) {
            return activeSession != null ? activeSession.busId : null;
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationChannels.ensureAll(this);
        fusedLocationClient = LocationServices.getFusedLocationProviderClient(this);
        uploadExecutor = Executors.newSingleThreadExecutor();
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        final String action = intent != null ? intent.getAction() : null;
        if (ACTION_STOP.equals(action)) {
            stopAndCleanup("manual_stop", 0);
            return START_NOT_STICKY;
        }

        SessionConfig snapshot = getSessionSnapshot();
        if (snapshot == null) {
            Log.w(TAG, "Started without active session configuration; stopping safely.");
            stopSelf();
            return START_NOT_STICKY;
        }

        if (!hasLocationPermission()) {
            Log.e(TAG, "Missing location permission; cannot start location foreground service.");
            notifyStopped("permission_missing", 0);
            clearSession();
            stopSelf();
            return START_NOT_STICKY;
        }

        if (!enterForeground(buildNotification(snapshot.busLabel, "Sharing live bus location with students"))) {
            notifyStopped("foreground_start_failed", 0);
            clearSession();
            stopSelf();
            return START_NOT_STICKY;
        }

        if (!snapshot.tripId.equals(lastTrackedTripId)) {
            lastTrackedTripId = snapshot.tripId;
            lastUploadAttemptMs = 0L;
            lastUploadedCapturedAtMs = 0L;
        }

        RUNNING.set(true);
        acquireWakeLock();
        startLocationUpdates();

        return START_NOT_STICKY;
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        RUNNING.set(false);
        stopLocationUpdates();
        releaseWakeLock();
        if (uploadExecutor != null) {
            uploadExecutor.shutdownNow();
            uploadExecutor = null;
        }
        clearSession();
        super.onDestroy();
    }

    @Nullable
    private SessionConfig getSessionSnapshot() {
        synchronized (SESSION_LOCK) {
            if (activeSession == null) return null;
            SessionConfig copy = new SessionConfig(
                activeSession.apiOrigin,
                activeSession.tripId,
                activeSession.busId,
                activeSession.routeId,
                activeSession.deviceId,
                activeSession.busLabel,
                activeSession.firebaseApiKey,
                activeSession.idToken,
                activeSession.refreshToken
            );
            copy.tokenUpdatedAtMs = activeSession.tokenUpdatedAtMs;
            return copy;
        }
    }

    private boolean hasLocationPermission() {
        return (
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        );
    }

    private boolean enterForeground(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            foregroundStarted = true;
            return true;
        } catch (SecurityException se) {
            Log.e(TAG, "SecurityException starting location foreground service", se);
            return false;
        } catch (RuntimeException re) {
            Log.e(TAG, "Failed to enter foreground state", re);
            return false;
        }
    }

    private Notification buildNotification(@Nullable String busLabel, @NonNull String contentText) {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, launchIntent, pendingFlags);

        String title = (busLabel != null && !busLabel.trim().isEmpty())
            ? "COOL ITMS • " + busLabel.trim() + " Live"
            : "COOL ITMS • Trip Live";

        return new NotificationCompat.Builder(this, NotificationChannels.CHANNEL_DRIVER_TRACKING)
            .setContentTitle(title)
            .setContentText(contentText)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(contentIntent)
            .build();
    }

    private void updateNotificationText(@NonNull String contentText) {
        if (!foregroundStarted) return;
        SessionConfig snapshot = getSessionSnapshot();
        if (snapshot == null) return;
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) {
            try {
                manager.notify(NOTIFICATION_ID, buildNotification(snapshot.busLabel, contentText));
            } catch (RuntimeException ignored) {
                // Non-critical notification refresh failure
            }
        }
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "in.edu.adtu.itms:DriverLocationWakeLock");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
            }
        } catch (RuntimeException e) {
            Log.w(TAG, "Unable to acquire partial wake lock", e);
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (RuntimeException ignored) {
            // Ignore already-released wake lock
        }
    }

    private void startLocationUpdates() {
        stopLocationUpdates();

        if (!hasLocationPermission()) {
            stopAndCleanup("permission_missing", 0);
            return;
        }

        try {
            LocationRequest request = new LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, LOCATION_INTERVAL_MS)
                .setMinUpdateIntervalMillis(LOCATION_MIN_INTERVAL_MS)
                .setMaxUpdateDelayMillis(LOCATION_MAX_DELAY_MS)
                .setWaitForAccurateLocation(false)
                .build();

            fusedLocationCallback = new LocationCallback() {
                @Override
                public void onLocationResult(@NonNull LocationResult result) {
                    Location latest = result.getLastLocation();
                    if (latest != null) {
                        handleLocationFix(latest);
                    }
                }
            };

            fusedLocationClient.requestLocationUpdates(request, fusedLocationCallback, Looper.getMainLooper())
                .addOnFailureListener(err -> {
                    Log.w(TAG, "FusedLocationProvider failed; falling back to LocationManager", err);
                    startFallbackLocationManager();
                });
        } catch (SecurityException se) {
            Log.e(TAG, "Location permission revoked while requesting updates", se);
            stopAndCleanup("permission_revoked", 0);
        } catch (RuntimeException e) {
            Log.w(TAG, "Play Services location unavailable; using LocationManager fallback", e);
            startFallbackLocationManager();
        }
    }

    @SuppressWarnings("deprecation")
    private void startFallbackLocationManager() {
        if (usingFallbackLocationManager || !hasLocationPermission()) return;
        fallbackLocationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        if (fallbackLocationManager == null) return;

        fallbackLocationListener = new LocationListener() {
            @Override
            public void onLocationChanged(@NonNull Location location) {
                handleLocationFix(location);
            }

            @Override
            public void onProviderEnabled(@NonNull String provider) {}

            @Override
            public void onProviderDisabled(@NonNull String provider) {}

            @Override
            public void onStatusChanged(String provider, int status, Bundle extras) {}
        };

        try {
            if (fallbackLocationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                fallbackLocationManager.requestLocationUpdates(
                    LocationManager.GPS_PROVIDER,
                    LOCATION_INTERVAL_MS,
                    0f,
                    fallbackLocationListener,
                    Looper.getMainLooper()
                );
                usingFallbackLocationManager = true;
            }
            if (fallbackLocationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                fallbackLocationManager.requestLocationUpdates(
                    LocationManager.NETWORK_PROVIDER,
                    LOCATION_INTERVAL_MS,
                    0f,
                    fallbackLocationListener,
                    Looper.getMainLooper()
                );
                usingFallbackLocationManager = true;
            }
        } catch (SecurityException se) {
            Log.e(TAG, "LocationManager permission error", se);
            stopAndCleanup("permission_revoked", 0);
        } catch (RuntimeException e) {
            Log.e(TAG, "LocationManager fallback failed", e);
        }
    }

    private void stopLocationUpdates() {
        if (fusedLocationClient != null && fusedLocationCallback != null) {
            try {
                fusedLocationClient.removeLocationUpdates(fusedLocationCallback);
            } catch (RuntimeException ignored) {}
            fusedLocationCallback = null;
        }
        if (fallbackLocationManager != null && fallbackLocationListener != null) {
            try {
                fallbackLocationManager.removeUpdates(fallbackLocationListener);
            } catch (RuntimeException ignored) {}
            fallbackLocationListener = null;
            usingFallbackLocationManager = false;
        }
    }

    private void handleLocationFix(@NonNull Location location) {
        if (!RUNNING.get()) return;

        double lat = location.getLatitude();
        double lng = location.getLongitude();
        if (!Double.isFinite(lat) || !Double.isFinite(lng) || (lat == 0.0 && lng == 0.0)) {
            return;
        }

        long fixAgeMs = 0L;
        long elapsedNanos = location.getElapsedRealtimeNanos();
        if (elapsedNanos > 0L) {
            long diffNanos = SystemClock.elapsedRealtimeNanos() - elapsedNanos;
            fixAgeMs = Math.max(0L, diffNanos / 1_000_000L);
        }
        if (fixAgeMs > MAX_FIX_AGE_MS) {
            return;
        }

        long capturedAtMs = System.currentTimeMillis() - fixAgeMs;
        double accuracy = location.hasAccuracy() && Float.isFinite(location.getAccuracy())
            ? Math.max(0.0, location.getAccuracy())
            : 0.0;
        double speedKmh = location.hasSpeed() && Float.isFinite(location.getSpeed()) && location.getSpeed() >= 0f
            ? Math.round(location.getSpeed() * 3.6 * 10.0) / 10.0
            : 0.0;
        double heading = location.hasBearing() && Float.isFinite(location.getBearing())
            ? ((location.getBearing() % 360.0) + 360.0) % 360.0
            : 0.0;

        ServiceEventListener listener = eventListener;
        if (listener != null) {
            listener.onLocationUpdate(lat, lng, accuracy, speedKmh, heading, capturedAtMs);
        }

        // Do not waste network requests on heavily degraded fixes that the server gate (>150m) rejects.
        if (accuracy > MAX_ACCEPTED_ACCURACY_METERS) {
            return;
        }

        long nowElapsed = SystemClock.elapsedRealtime();
        if (nowElapsed - lastUploadAttemptMs < MIN_UPLOAD_INTERVAL_MS) {
            return;
        }
        lastUploadAttemptMs = nowElapsed;

        ExecutorService executor = uploadExecutor;
        if (executor == null || executor.isShutdown()) return;

        final double finalLat = lat;
        final double finalLng = lng;
        final double finalAccuracy = accuracy;
        final double finalSpeedKmh = speedKmh;
        final double finalHeading = heading;
        final long finalCapturedAt = capturedAtMs;

        executor.execute(() -> uploadLocationFix(finalLat, finalLng, finalAccuracy, finalSpeedKmh, finalHeading, finalCapturedAt));
    }

    private void uploadLocationFix(
        double lat,
        double lng,
        double accuracy,
        double speedKmh,
        double heading,
        long rawCapturedAtMs
    ) {
        if (!RUNNING.get()) return;
        SessionConfig session = getSessionSnapshot();
        if (session == null || session.idToken == null || session.idToken.isEmpty()) {
            return;
        }

        // Proactively refresh Firebase ID token on long background trips (>50 min) before 1h expiry.
        if (
            System.currentTimeMillis() - session.tokenUpdatedAtMs >= PROACTIVE_TOKEN_REFRESH_MS &&
            session.refreshToken != null && !session.refreshToken.isEmpty() &&
            session.firebaseApiKey != null && !session.firebaseApiKey.isEmpty()
        ) {
            String refreshed = refreshFirebaseIdToken(session);
            if (refreshed != null) {
                session.idToken = refreshed;
            }
        }

        long capturedAtMs = rawCapturedAtMs;
        if (capturedAtMs <= lastUploadedCapturedAtMs) {
            capturedAtMs = lastUploadedCapturedAtMs + 1L;
        }

        int statusCode = sendLocationHttpRequest(session, lat, lng, accuracy, speedKmh, heading, capturedAtMs);

        // Retry once after refreshing Firebase ID token on 401 Unauthorized.
        if (statusCode == 401 && RUNNING.get()) {
            String refreshed = refreshFirebaseIdToken(session);
            if (refreshed != null) {
                session.idToken = refreshed;
                statusCode = sendLocationHttpRequest(session, lat, lng, accuracy, speedKmh, heading, capturedAtMs);
            } else {
                ServiceEventListener listener = eventListener;
                if (listener != null) {
                    listener.onTokenRefreshNeeded("http_401");
                }
                updateNotificationText("Session refresh needed — tap to reopen COOL ITMS");
            }
        }

        ServiceEventListener listener = eventListener;
        if (statusCode >= 200 && statusCode < 300) {
            lastUploadedCapturedAtMs = capturedAtMs;
            if (listener != null) {
                listener.onUploadResult(true, statusCode, session.tripId, capturedAtMs, false, false);
            }
            return;
        }

        if (statusCode == 403 || statusCode == 404 || statusCode == 409) {
            Log.i(TAG, "Server ended or revoked trip session (HTTP " + statusCode + "); stopping foreground service.");
            stopAndCleanup("server_terminated", statusCode);
            return;
        }

        boolean networkError = statusCode <= 0 || statusCode >= 500 || statusCode == 429 || statusCode == 408;
        boolean rejected = statusCode >= 400 && statusCode < 500 && !networkError;
        if (listener != null) {
            listener.onUploadResult(false, statusCode, session.tripId, capturedAtMs, networkError, rejected);
        }
    }

    private int sendLocationHttpRequest(
        @NonNull SessionConfig session,
        double lat,
        double lng,
        double accuracy,
        double speedKmh,
        double heading,
        long capturedAtMs
    ) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(session.apiOrigin + "/api/location/update");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(HTTP_CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(HTTP_READ_TIMEOUT_MS);
            conn.setDoOutput(true);
            conn.setUseCaches(false);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            conn.setRequestProperty("Authorization", "Bearer " + session.idToken);
            conn.setRequestProperty("x-device-id", session.deviceId);

            JSONObject body = new JSONObject();
            body.put("idToken", session.idToken);
            body.put("deviceId", session.deviceId);
            body.put("busId", session.busId);
            body.put("routeId", session.routeId != null ? session.routeId : "");
            body.put("lat", lat);
            body.put("lng", lng);
            body.put("accuracy", accuracy);
            body.put("speed", speedKmh);
            body.put("heading", heading);
            body.put("timestamp", formatIsoUtc(capturedAtMs));
            body.put("tripId", session.tripId);
            body.put("isFallback", false);

            byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(payload.length);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload);
            }

            int code = conn.getResponseCode();
            drainStreamQuietly(code >= 400 ? conn.getErrorStream() : conn.getInputStream());
            return code;
        } catch (Exception e) {
            Log.w(TAG, "Native GPS HTTP post transient failure: " + e.getClass().getSimpleName());
            return -1;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    @Nullable
    private String refreshFirebaseIdToken(@NonNull SessionConfig session) {
        if (
            session.refreshToken == null || session.refreshToken.isEmpty() ||
            session.firebaseApiKey == null || session.firebaseApiKey.isEmpty()
        ) {
            return null;
        }

        HttpURLConnection conn = null;
        try {
            String endpoint = "https://securetoken.googleapis.com/v1/token?key=" +
                URLEncoder.encode(session.firebaseApiKey, "UTF-8");
            URL url = new URL(endpoint);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(HTTP_CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(HTTP_READ_TIMEOUT_MS);
            conn.setDoOutput(true);
            conn.setUseCaches(false);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");

            String form = "grant_type=refresh_token&refresh_token=" +
                URLEncoder.encode(session.refreshToken, "UTF-8");
            byte[] payload = form.getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(payload.length);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload);
            }

            int code = conn.getResponseCode();
            if (code >= 200 && code < 300) {
                String responseBody = readStream(conn.getInputStream());
                JSONObject json = new JSONObject(responseBody);
                String newIdToken = json.optString("id_token", "");
                String newRefreshToken = json.optString("refresh_token", "");
                if (!newIdToken.isEmpty()) {
                    updateAuthTokens(newIdToken, newRefreshToken.isEmpty() ? null : newRefreshToken);
                    return newIdToken;
                }
            } else {
                drainStreamQuietly(conn.getErrorStream());
            }
        } catch (Exception e) {
            Log.w(TAG, "Native Firebase token refresh failed: " + e.getClass().getSimpleName());
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
        return null;
    }

    private void stopAndCleanup(@NonNull String reason, int statusCode) {
        RUNNING.set(false);
        stopLocationUpdates();
        releaseWakeLock();
        clearSession();
        if (foregroundStarted) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    stopForeground(STOP_FOREGROUND_REMOVE);
                } else {
                    stopForeground(true);
                }
            } catch (RuntimeException ignored) {}
            foregroundStarted = false;
        }
        notifyStopped(reason, statusCode);
        stopSelf();
    }

    private void notifyStopped(@NonNull String reason, int statusCode) {
        ServiceEventListener listener = eventListener;
        if (listener != null) {
            listener.onTrackingStopped(reason, statusCode);
        }
    }

    private static String formatIsoUtc(long epochMs) {
        SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        sdf.setTimeZone(TimeZone.getTimeZone("UTC"));
        return sdf.format(new Date(epochMs));
    }

    private static String readStream(@Nullable InputStream stream) throws Exception {
        if (stream == null) return "";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line);
            }
        }
        return sb.toString();
    }

    private static void drainStreamQuietly(@Nullable InputStream stream) {
        if (stream == null) return;
        try (InputStream s = stream) {
            byte[] buf = new byte[512];
            while (s.read(buf) != -1) {
                // drain to allow connection reuse
            }
        } catch (Exception ignored) {}
    }
}
