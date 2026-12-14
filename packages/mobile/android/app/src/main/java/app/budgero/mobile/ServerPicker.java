package app.budgero.mobile;

import android.app.Activity;
import android.content.Intent;
import android.text.InputType;
import android.util.TypedValue;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.TextView;
import androidx.appcompat.app.AlertDialog;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import org.json.JSONObject;

/**
 * The "Server" dialog: Budgero Cloud, or the address of a self-hosted server.
 * It is native (not a page of the web app) so that it also works when the
 * chosen server is unreachable or runs an older Budgero version.
 */
final class ServerPicker {

    private static final int TIMEOUT_MS = 10_000;
    private static boolean showing;

    private ServerPicker() {}

    static void show(Activity activity) {
        if (showing || activity.isFinishing()) return;
        String current = ServerStore.selfHostUrl(activity);

        int pad = dp(activity, 24);
        LinearLayout root = new LinearLayout(activity);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(pad, dp(activity, 12), pad, 0);

        RadioGroup group = new RadioGroup(activity);
        RadioButton cloud = new RadioButton(activity);
        cloud.setId(View.generateViewId());
        cloud.setText(R.string.server_cloud);
        RadioButton selfHost = new RadioButton(activity);
        selfHost.setId(View.generateViewId());
        selfHost.setText(R.string.server_self_hosted);
        group.addView(cloud);
        group.addView(selfHost);
        root.addView(group);

        EditText address = new EditText(activity);
        address.setHint(R.string.server_address_hint);
        address.setSingleLine(true);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setImeOptions(EditorInfo.IME_ACTION_DONE);
        if (current != null) address.setText(current);
        root.addView(address);

        TextView message = new TextView(activity);
        message.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        message.setPadding(0, dp(activity, 8), 0, 0);
        message.setText(R.string.server_address_help);
        root.addView(message);

        Runnable sync = () -> {
            boolean custom = selfHost.isChecked();
            address.setVisibility(custom ? View.VISIBLE : View.GONE);
            message.setVisibility(custom ? View.VISIBLE : View.GONE);
        };
        group.check(current == null ? cloud.getId() : selfHost.getId());
        sync.run();
        group.setOnCheckedChangeListener((g, id) -> {
            message.setText(R.string.server_address_help);
            sync.run();
        });

        AlertDialog dialog = new AlertDialog.Builder(activity)
            .setTitle(R.string.server_title)
            .setView(root)
            .setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton(R.string.server_save, null)
            .create();
        dialog.setOnDismissListener((d) -> showing = false);
        dialog.setOnShowListener((d) -> {
            Button save = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
            // Set here, not in the builder: the dialog must stay open while the
            // address is checked.
            save.setOnClickListener((v) -> {
                if (cloud.isChecked()) {
                    apply(activity, dialog, null, current);
                    return;
                }
                String typed = address.getText().toString();
                String url = ServerStore.normalize(typed);
                if (url == null) {
                    message.setText(ServerStore.isPlainHttp(typed) ? R.string.server_error_https : R.string.server_error_address);
                    return;
                }
                save.setEnabled(false);
                address.setEnabled(false);
                message.setText(R.string.server_checking);
                new Thread(() -> {
                    int error = check(url);
                    activity.runOnUiThread(() -> {
                        if (!dialog.isShowing()) return;
                        if (error == 0) {
                            apply(activity, dialog, url, current);
                            return;
                        }
                        save.setEnabled(true);
                        address.setEnabled(true);
                        message.setText(error);
                    });
                })
                    .start();
            });
        });
        showing = true;
        dialog.show();
    }

    private static void apply(Activity activity, AlertDialog dialog, String url, String current) {
        dialog.dismiss();
        boolean same = url == null ? current == null : url.equals(current);
        if (same) return;
        ServerStore.setSelfHostUrl(activity, url);
        restart(activity);
    }

    /** Starts the app again, so that the WebView loads the chosen server. */
    static void restart(Activity activity) {
        Intent main = new Intent(activity, MainActivity.class);
        main.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        activity.startActivity(main);
        activity.overridePendingTransition(0, 0);
    }

    /** Returns 0 if `url` is a self-hosted Budgero server, else an error text. */
    private static int check(String url) {
        try {
            JSONObject health = getJson(url + "/api/v1/health");
            if (health == null || !"zero-budget-web".equals(health.optString("service"))) {
                return R.string.server_error_not_budgero;
            }
        } catch (Exception e) {
            return R.string.server_error_unreachable;
        }
        try {
            // Only servers in self-host mode have local accounts.
            JSONObject config = getJson(url + "/api/v1/auth/local/config");
            return config == null ? R.string.server_error_not_self_hosted : 0;
        } catch (Exception e) {
            return R.string.server_error_unreachable;
        }
    }

    /** The JSON body of a 200 answer; null for any other answer. */
    private static JSONObject getJson(String address) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
        try {
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            connection.setRequestProperty("Accept", "application/json");
            if (connection.getResponseCode() != 200) return null;
            try (InputStream in = connection.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buffer = new byte[2048];
                int read;
                while ((read = in.read(buffer)) != -1 && out.size() < 65_536) out.write(buffer, 0, read);
                try {
                    return new JSONObject(out.toString("UTF-8"));
                } catch (Exception notJson) {
                    return null;
                }
            }
        } finally {
            connection.disconnect();
        }
    }

    private static int dp(Activity activity, int value) {
        return Math.round(value * activity.getResources().getDisplayMetrics().density);
    }
}
