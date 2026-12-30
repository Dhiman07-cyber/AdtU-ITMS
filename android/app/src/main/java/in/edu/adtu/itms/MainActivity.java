package in.edu.adtu.itms;

import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Register first-party native plugins BEFORE super.onCreate() so Bridge.load() discovers them
        registerPlugin(DriverTrackingPlugin.class);
        super.onCreate(savedInstanceState);

        // Ensure Android 8+ notification channels (bus_alerts, announcements, driver_trip_tracking)
        // exist immediately on boot so FCM notifications are never silently dropped by the OS.
        NotificationChannels.ensureAll(this);

        final View contentView = findViewById(android.R.id.content);
        if (contentView != null) {
            contentView.setBackgroundColor(Color.parseColor("#0c101d"));
            ViewCompat.setOnApplyWindowInsetsListener(contentView, (view, windowInsets) -> {
                Insets insets = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                view.setPadding(insets.left, insets.top, insets.right, insets.bottom);
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(contentView);
        }
    }
}
