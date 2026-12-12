package app.budgero.mobile;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;

/**
 * Home screen widget with one button: "Add transaction". A tap goes through
 * ShortcutActivity, the same path as the app shortcut, so a running app is
 * reused and not restarted.
 */
public class AddTransactionWidget extends AppWidgetProvider {

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] widgetIds) {
        Intent open = new Intent(context, ShortcutActivity.class);
        open.setAction("app.budgero.mobile.WIDGET_ADD_TRANSACTION");
        open.putExtra(AppShellPlugin.EXTRA_INTENT, "new-transaction");
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent tap = PendingIntent.getActivity(
            context,
            0,
            open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        for (int widgetId : widgetIds) {
            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_add_transaction);
            views.setOnClickPendingIntent(R.id.widget_root, tap);
            manager.updateAppWidget(widgetId, views);
        }
    }
}
