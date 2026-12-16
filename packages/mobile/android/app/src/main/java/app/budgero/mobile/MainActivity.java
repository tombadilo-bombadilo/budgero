package app.budgero.mobile;

import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsAnimationCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;
import java.util.List;

public class MainActivity extends BridgeActivity {
    private int lastImeCssPx = -1;
    private int activeImeAnimations = 0;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(GoogleSignInPlugin.class);
        registerPlugin(BiometricVaultPlugin.class);
        registerPlugin(AppShellPlugin.class);
        registerPlugin(PlayBillingPlugin.class);
        // A self-hosted server chosen in the "Server" dialog replaces the
        // built-in Budgero Cloud address.
        CapConfig selfHost = ServerStore.capacitorConfig(this);
        if (selfHost != null) config = selfHost;
        super.onCreate(savedInstanceState);
        // Clerk keeps its session cookies on its own host (clerk.budgero.app);
        // let the WebView store them.
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(bridge.getWebView(), true);
        keepContentBelowStatusBar();
        backGoesBackInTheApp();
    }

    /**
     * Back goes back inside the web app (closes an open sheet or menu, returns
     * to the previous page) and only leaves the app on the first page. Without
     * this, Back always closed the app.
     */
    private void backGoesBackInTheApp() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = bridge != null ? bridge.getWebView() : null;
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                    return;
                }
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        });
    }

    /**
     * Android draws the app behind the status bar (edge to edge). The web app
     * has no top inset of its own, so the page is moved down by the height of
     * the status bar here, for every screen at once. The bottom inset still
     * reaches the page (`env(safe-area-inset-bottom)`), which the bottom
     * navigation uses.
     *
     * With `adjustNothing`, Android never resizes the WebView when the keyboard
     * opens (eliminating WebView GPU black-frame flashes). Instead, we report
     * the IME overlap height to the web app on each animation frame.
     */
    private void keepContentBelowStatusBar() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        View content = findViewById(android.R.id.content);
        View decorView = getWindow().getDecorView();
        boolean night =
            (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        // Until the web app reports its own colour (AppShell.setStatusBarColor).
        int initial = night ? 0xFF0A0A0A : 0xFFFFFFFF;
        content.setBackgroundColor(initial);
        decorView.setBackgroundColor(initial);
        WebView webView = bridge != null ? bridge.getWebView() : null;
        if (webView != null) webView.setBackgroundColor(initial);
        ViewCompat.setOnApplyWindowInsetsListener(content, (view, insets) -> {
            int types = WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout();
            Insets bars = insets.getInsets(types);
            view.setPadding(view.getPaddingLeft(), bars.top, view.getPaddingRight(), view.getPaddingBottom());
            if (activeImeAnimations == 0) {
                WindowInsetsCompat rootInsets = ViewCompat.getRootWindowInsets(decorView);
                if (rootInsets != null) {
                    pushImeInset(decorView, rootInsets.getInsets(WindowInsetsCompat.Type.ime()).bottom);
                }
            }
            return new WindowInsetsCompat.Builder(insets)
                .setInsets(types, Insets.of(bars.left, 0, bars.right, bars.bottom))
                .build();
        });
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            ViewCompat.setWindowInsetsAnimationCallback(
                decorView,
                new WindowInsetsAnimationCompat.Callback(
                    WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE
                ) {
                    @Override
                    public void onPrepare(@NonNull WindowInsetsAnimationCompat animation) {
                        if ((animation.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0) {
                            activeImeAnimations++;
                        }
                    }

                    @NonNull
                    @Override
                    public WindowInsetsCompat onProgress(
                        @NonNull WindowInsetsCompat insets,
                        @NonNull List<WindowInsetsAnimationCompat> runningAnimations
                    ) {
                        if (activeImeAnimations > 0) {
                            pushImeInset(decorView, insets.getInsets(WindowInsetsCompat.Type.ime()).bottom);
                        }
                        return insets;
                    }

                    @Override
                    public void onEnd(@NonNull WindowInsetsAnimationCompat animation) {
                        if ((animation.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0) {
                            activeImeAnimations = Math.max(0, activeImeAnimations - 1);
                            WindowInsetsCompat rootInsets = ViewCompat.getRootWindowInsets(decorView);
                            int imeBottom = rootInsets != null
                                ? rootInsets.getInsets(WindowInsetsCompat.Type.ime()).bottom
                                : 0;
                            pushImeInset(decorView, imeBottom);
                        }
                    }
                }
            );
        }
    }

    private void pushImeInset(View decorView, int imeBottomPx) {
        WebView webView = bridge != null ? bridge.getWebView() : null;
        if (webView == null) return;
        int overlapPx = Math.max(0, imeBottomPx - decorView.getPaddingBottom());
        float density = getResources().getDisplayMetrics().density;
        int cssPx = density > 0f ? Math.round(overlapPx / density) : 0;
        if (cssPx == lastImeCssPx) return;
        lastImeCssPx = cssPx;
        String js =
            "if(window.__budgeroSetImeInset){window.__budgeroSetImeInset(" +
            cssPx +
            ");}else{document.documentElement.style.setProperty('--native-ime-height','" +
            cssPx +
            "px');}";
        webView.evaluateJavascript(js, null);
    }
}
