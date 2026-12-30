package in.edu.adtu.itms;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.os.Build;

/**
 * Ensures all required Android 8+ Notification Channels exist on app launch.
 * Channel IDs match the server-side FCM payloads in fcm-notification-service.ts
 * ("bus_alerts", "announcements") and the driver foreground location service
 * ("driver_trip_tracking").
 */
public final class NotificationChannels {

    public static final String CHANNEL_BUS_ALERTS = "bus_alerts";
    public static final String CHANNEL_ANNOUNCEMENTS = "announcements";
    public static final String CHANNEL_DRIVER_TRACKING = "driver_trip_tracking";

    private NotificationChannels() {}

    public static void ensureAll(Context context) {
        if (context == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }

        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) {
            return;
        }

        NotificationChannel busAlerts = new NotificationChannel(
            CHANNEL_BUS_ALERTS,
            "Bus Trip Alerts",
            NotificationManager.IMPORTANCE_HIGH
        );
        busAlerts.setDescription("Instant alerts when your assigned bus starts or ends a trip.");
        busAlerts.enableVibration(true);
        busAlerts.setShowBadge(true);
        busAlerts.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(busAlerts);

        NotificationChannel announcements = new NotificationChannel(
            CHANNEL_ANNOUNCEMENTS,
            "Transport Announcements",
            NotificationManager.IMPORTANCE_HIGH
        );
        announcements.setDescription("Important schedule updates and notices from AdtU Transport.");
        announcements.enableVibration(true);
        announcements.setShowBadge(true);
        announcements.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(announcements);

        NotificationChannel driverTracking = new NotificationChannel(
            CHANNEL_DRIVER_TRACKING,
            "Live Trip GPS Sharing",
            NotificationManager.IMPORTANCE_LOW
        );
        driverTracking.setDescription("Keeps bus GPS sharing active while the app is minimized or during phone calls.");
        driverTracking.enableVibration(false);
        driverTracking.setShowBadge(false);
        driverTracking.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(driverTracking);
    }
}
