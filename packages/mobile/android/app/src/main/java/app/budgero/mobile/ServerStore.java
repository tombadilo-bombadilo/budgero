package app.budgero.mobile;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.net.Uri;
import com.getcapacitor.CapConfig;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.json.JSONObject;

/**
 * Which server the app talks to: Budgero Cloud (the URL built into the app) or
 * a self-hosted server the user typed in. A self-hosted server serves its own
 * copy of the web app, so the choice only changes the page the WebView loads.
 */
final class ServerStore {

    private static final String PREFS = "budgero_server";
    private static final String PREF_URL = "self_host_url";

    private ServerStore() {}

    /** The self-hosted server ("https://host[:port]"), or null for Budgero Cloud. */
    static String selfHostUrl(Context context) {
        String url = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(PREF_URL, null);
        return url == null || url.isEmpty() ? null : url;
    }

    /** Pass null for Budgero Cloud. Written at once: the app restarts right after. */
    static void setSelfHostUrl(Context context, String url) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(PREF_URL, url == null ? "" : url).commit();
    }

    /**
     * Turns what the user typed into "https://host[:port]", or returns null if
     * it is not a usable address. Plain http is refused: the web app encrypts
     * the budget with WebCrypto, which browsers only allow on https pages.
     */
    static String normalize(String input) {
        if (input == null) return null;
        String text = input.trim();
        if (text.isEmpty()) return null;
        if (!text.contains("://")) text = "https://" + text;
        Uri uri = Uri.parse(text);
        String host = uri.getHost();
        if (!"https".equalsIgnoreCase(uri.getScheme()) || host == null || host.isEmpty()) return null;
        int port = uri.getPort();
        return "https://" + host.toLowerCase() + (port > 0 && port != 443 ? ":" + port : "");
    }

    static boolean isPlainHttp(String input) {
        return input != null && input.trim().toLowerCase().startsWith("http://");
    }

    /**
     * Data kept in the app itself (the fingerprint vault) must not move from
     * one server to another: each server gets its own name suffix.
     */
    static String storageSuffix(Context context) {
        String url = selfHostUrl(context);
        if (url == null) return "";
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(url.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder("_");
            for (int i = 0; i < 8; i++) hex.append(String.format("%02x", hash[i]));
            return hex.toString();
        } catch (Exception e) {
            return "_" + Integer.toHexString(url.hashCode());
        }
    }

    /**
     * The Capacitor config with the self-hosted server as the page to load, or
     * null (use the built-in config) for Budgero Cloud.
     */
    static CapConfig capacitorConfig(Context context) {
        String url = selfHostUrl(context);
        if (url == null) return null;
        try (InputStream in = context.getAssets().open("capacitor.config.json")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int read;
            while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
            JSONObject json = new JSONObject(out.toString("UTF-8"));
            JSONObject server = json.optJSONObject("server");
            if (server == null) {
                server = new JSONObject();
                json.put("server", server);
            }
            server.put("url", url);
            // This constructor does not see the build type; keep WebView
            // debugging in debug builds.
            boolean debuggable = (context.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            JSONObject android = json.optJSONObject("android");
            if (android == null) {
                android = new JSONObject();
                json.put("android", android);
            }
            if (!android.has("webContentsDebuggingEnabled")) android.put("webContentsDebuggingEnabled", debuggable);
            return new CapConfig(context.getAssets(), json);
        } catch (Exception e) {
            return null;
        }
    }
}
