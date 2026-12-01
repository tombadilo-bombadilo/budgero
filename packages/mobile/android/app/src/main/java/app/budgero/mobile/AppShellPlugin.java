package app.budgero.mobile;

import android.content.Intent;
import android.graphics.Color;
import android.view.View;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Small links between the Android shell and the web app:
 * - app shortcuts (long-press on the app icon) reach the web app as the same
 *   "startup intents" the installed web app uses (`new-transaction`, …);
 * - the web app sets the colour behind the status bar to match its theme.
 */
@CapacitorPlugin(name = "AppShell")
public class AppShellPlugin extends Plugin {

    /** Extra on the shortcut intents in res/xml/shortcuts.xml. */
    static final String EXTRA_INTENT = "budgero_intent";

    private String pendingIntent;

    @Override
    public void load() {
        pendingIntent = readIntent(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        String value = readIntent(intent);
        if (value == null) return;
        JSObject event = new JSObject();
        event.put("intent", value);
        // Kept until the web app listens (it may still be loading).
        notifyListeners("shortcut", event, true);
    }

    /** Returns the shortcut that opened the app, once. */
    @PluginMethod
    public void takeLaunchIntent(PluginCall call) {
        JSObject result = new JSObject();
        result.put("intent", pendingIntent == null ? JSObject.NULL : pendingIntent);
        pendingIntent = null;
        call.resolve(result);
    }

    /** Sets the colour of the band behind the status bar, e.g. "#ffffff". */
    @PluginMethod
    public void setStatusBarColor(PluginCall call) {
        int color;
        try {
            color = Color.parseColor(call.getString("color", ""));
        } catch (Exception e) {
            call.reject("Invalid colour", "FAILED");
            return;
        }
        getActivity().runOnUiThread(() -> {
            View content = getActivity().findViewById(android.R.id.content);
            if (content != null) content.setBackgroundColor(color);
            // Old WebViews: Capacitor pads the window itself, and the bands show
            // the window background.
            getActivity().getWindow().getDecorView().setBackgroundColor(color);
            call.resolve();
        });
    }

    private static String readIntent(Intent intent) {
        if (intent == null) return null;
        String value = intent.getStringExtra(EXTRA_INTENT);
        if (value == null || value.isEmpty()) return null;
        // Used once: a later re-creation of the activity must not replay it.
        intent.removeExtra(EXTRA_INTENT);
        return value;
    }
}
