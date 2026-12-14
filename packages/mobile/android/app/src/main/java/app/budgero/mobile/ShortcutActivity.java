package app.budgero.mobile;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

/**
 * Target of the app shortcuts. Android starts a shortcut with CLEAR_TASK, which
 * would destroy a running MainActivity and reload the web app. This activity
 * lives in its own task, so only that empty task is cleared; it hands the
 * shortcut to MainActivity (singleTask, so a running one is reused) and ends.
 */
public class ShortcutActivity extends Activity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent source = getIntent();
        Intent main = new Intent(this, MainActivity.class);
        main.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        String value = source == null ? null : source.getStringExtra(AppShellPlugin.EXTRA_INTENT);
        if (value != null) main.putExtra(AppShellPlugin.EXTRA_INTENT, value);
        startActivity(main);
        finish();
    }
}
