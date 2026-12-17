package app.budgero.mobile;

import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Small links between the Android shell and the web app:
 * - app shortcuts (long-press on the app icon) reach the web app as the same
 *   "startup intents" the installed web app uses (`new-transaction`, …);
 * - the web app sets the colour behind the status bar to match its theme;
 * - the "Server" dialog (Budgero Cloud or a self-hosted server).
 */
@CapacitorPlugin(name = "AppShell")
public class AppShellPlugin extends Plugin {

    /** Extra on the shortcut intents in res/xml/shortcuts.xml. */
    static final String EXTRA_INTENT = "budgero_intent";

    /** Shortcut that the shell handles itself: it opens the "Server" dialog. */
    private static final String INTENT_CHANGE_SERVER = "change-server";

    private static final String OFFLINE_ACTIONS = "/app-shell/";

    /**
     * Longest wait for the first answer of the server at app start. A phone can
     * report a connection that carries nothing; the page load then hangs for
     * minutes before Android reports an error.
     */
    private static final long FIRST_ANSWER_TIMEOUT_MS = 15_000;

    private String pendingIntent;
    private Integer lastSurfaceColor;

    @Override
    public void load() {
        new Handler(Looper.getMainLooper()).postDelayed(this::showOfflinePageIfStuck, FIRST_ANSWER_TIMEOUT_MS);
        pendingIntent = readIntent(getActivity().getIntent());
        if (INTENT_CHANGE_SERVER.equals(pendingIntent)) {
            pendingIntent = null;
            getActivity().runOnUiThread(() -> ServerPicker.show(getActivity()));
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        String value = readIntent(intent);
        if (value == null) return;
        if (INTENT_CHANGE_SERVER.equals(value)) {
            getActivity().runOnUiThread(() -> ServerPicker.show(getActivity()));
            return;
        }
        JSObject event = new JSObject();
        event.put("intent", value);
        // Kept until the web app listens (it may still be loading).
        notifyListeners("shortcut", event, true);
    }

    /**
     * Shows the offline page when the first page load has got no answer yet:
     * the WebView then still holds its empty start document.
     */
    private void showOfflinePageIfStuck() {
        if (getActivity() == null || getActivity().isFinishing() || getActivity().isDestroyed()) return;
        WebView web = getBridge().getWebView();
        String errorUrl = getBridge().getErrorUrl();
        if (web == null || errorUrl == null) return;
        web.evaluateJavascript("location.protocol", protocol -> {
            if (protocol != null && protocol.contains("http")) return;
            web.stopLoading();
            web.loadUrl(errorUrl);
        });
    }

    /**
     * The buttons of the offline page (www/offline.html). That page has no
     * Capacitor bridge, so they are links on the app's local host.
     */
    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        String path = url.getPath();
        if (path == null || !path.startsWith(OFFLINE_ACTIONS)) return null;
        String page = getBridge().getWebView().getUrl();
        if (!getBridge().getHost().equals(url.getHost()) || !getBridge().getErrorUrl().equals(page)) return null;
        if (path.equals(OFFLINE_ACTIONS + "restart")) ServerPicker.restart(getActivity());
        else if (path.equals(OFFLINE_ACTIONS + "change-server")) ServerPicker.show(getActivity());
        return true;
    }

    /** Returns the shortcut that opened the app, once. */
    @PluginMethod
    public void takeLaunchIntent(PluginCall call) {
        JSObject result = new JSObject();
        result.put("intent", pendingIntent == null ? JSObject.NULL : pendingIntent);
        pendingIntent = null;
        call.resolve(result);
    }

    /** Sets the colour of the band behind the status bar and WebView surface, e.g. "#ffffff". */
    @PluginMethod
    public void setStatusBarColor(PluginCall call) {
        int color;
        try {
            color = Color.parseColor(call.getString("color", ""));
        } catch (Exception e) {
            call.reject("Invalid colour", "FAILED");
            return;
        }
        lastSurfaceColor = color;
        getActivity().runOnUiThread(() -> {
            applySurfaceColor(color);
            call.resolve();
        });
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration newConfig) {
        super.handleOnConfigurationChanged(newConfig);
        Integer color = lastSurfaceColor;
        if (color == null || getActivity() == null) return;
        // SystemBars resets DecorView to android.R.attr.windowBackground on
        // config changes; post after it so the active web theme colour stays.
        getActivity().getWindow().getDecorView().post(() -> applySurfaceColor(color));
    }

    private void applySurfaceColor(int color) {
        if (getActivity() == null || getActivity().isFinishing() || getActivity().isDestroyed()) return;
        View content = getActivity().findViewById(android.R.id.content);
        if (content != null) content.setBackgroundColor(color);
        getActivity().getWindow().getDecorView().setBackgroundColor(color);
        WebView web = getBridge() != null ? getBridge().getWebView() : null;
        if (web != null) web.setBackgroundColor(color);
    }

    /** The server in use: `selfHosted` and, if so, its `url`. */
    @PluginMethod
    public void getServer(PluginCall call) {
        String url = ServerStore.selfHostUrl(getContext());
        JSObject result = new JSObject();
        result.put("selfHosted", url != null);
        result.put("url", url == null ? JSObject.NULL : url);
        call.resolve(result);
    }

    /** Opens the "Server" dialog. The app restarts if the user changes it. */
    @PluginMethod
    public void openServerPicker(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            ServerPicker.show(getActivity());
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
