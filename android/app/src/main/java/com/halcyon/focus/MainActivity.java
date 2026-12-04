package com.halcyon.focus;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.View;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

/**
 * Hosts the Halcyon web app as a native experience:
 * fullscreen WebView, JS <-> native bridge, keeps playing with the screen off
 * via PlaybackService (foreground service + partial wake lock).
 */
public class MainActivity extends Activity {

    private WebView webView;
    private String lastPhase = "idle";
    private String lastMode = "focus";
    private int lastRem = -1;
    private boolean askedBattery = false;

    /** Current live instance, used by PlaybackService to reach the WebView. */
    private static volatile MainActivity instance;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        instance = this;

        getWindow().setStatusBarColor(Color.parseColor("#07090f"));
        getWindow().setNavigationBarColor(Color.parseColor("#07090f"));

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#07090f"));
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                // keep the app self-contained: never navigate away
                return !url.startsWith("file://");
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    android.util.Log.w("HalcyonJS", m.message() + " @" + m.lineNumber());
                }
                return true;
            }
        });

        webView.addJavascriptInterface(new Bridge(), "HalcyonAndroid");
        webView.loadUrl("file:///android_asset/www/index.html");
        setContentView(webView);

        askedBattery = getSharedPreferences("halcyon", MODE_PRIVATE)
                .getBoolean("askedBattery", false);
    }

    @Override
    protected void onStart() {
        super.onStart();
        instance = this;
    }

    @Override
    protected void onResume() {
        super.onResume();
        webView.onResume();
    }

    @Override
    protected void onPause() {
        // Only pause the WebView when idle; while playing the foreground
        // service keeps everything alive with the screen off.
        if ("idle".equals(lastPhase) || "done".equals(lastPhase)) {
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (instance == this) instance = null;
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        // Immersive mode removed: content now lays out below the status bar,
        // so nothing drifts under system bars. Dark bars keep the look unified.
    }

    @Override
    public void onBackPressed() {
        // keep the process (and music) alive when the user backs out
        moveTaskToBack(true);
    }

    /* ---------- JS bridge (called from the page) ---------- */

    private class Bridge extends Object {

        /** The page pushes its state: {"phase":"playing","mode":"focus","rem":1497} */
        @android.webkit.JavascriptInterface
        public void state(final String json) {
            try {
                JSONObject o = new JSONObject(json);
                lastPhase = o.optString("phase", "idle");
                lastMode = o.optString("mode", "focus");
                lastRem = o.optInt("rem", -1);
            } catch (Exception ignored) { }

            boolean playing = "playing".equals(lastPhase);
            runOnUiThread(() -> {
                // keep the screen on while the app is open and playing
                if (playing) {
                    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
                // ask once for notification permission so the media controls show (13+)
                if (playing && Build.VERSION.SDK_INT >= 33
                        && checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                            != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1);
                }
                // ask once for the battery-optimization whitelist: MIUI's
                // freezer otherwise kills background audio with the screen off
                if (playing && !askedBattery) {
                    askedBattery = true;
                    getSharedPreferences("halcyon", MODE_PRIVATE).edit()
                            .putBoolean("askedBattery", true).apply();
                    PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
                    if (pm != null && !pm.isIgnoringBatteryOptimizations(getPackageName())) {
                        try {
                            startActivity(new Intent(
                                    Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                                    Uri.parse("package:" + getPackageName())));
                        } catch (Exception e) { /* some ROMs block the dialog */ }
                    }
                }
            });

            if (playing || "paused".equals(lastPhase)) {
                PlaybackService.update(MainActivity.this, lastPhase, lastMode, lastRem);
            } else {
                PlaybackService.stop(MainActivity.this);
            }
        }

        /** Ask for notification permission (Android 13+) before going background-capable. */
        @android.webkit.JavascriptInterface
        public void requestNotifications() {
            if (Build.VERSION.SDK_INT >= 33
                    && checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                        != PackageManager.PERMISSION_GRANTED) {
                runOnUiThread(() ->
                        requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1));
            }
        }
    }

    /* ---------- entry points used by PlaybackService ---------- */

    public static void runJs(String js) {
        MainActivity a = instance;
        if (a == null) return;
        a.webView.post(() -> {
            if (a.webView != null) a.webView.evaluateJavascript(js, null);
        });
    }

    public static String getModeLabel(String mode) {
        if ("relax".equals(mode)) return "Relax";
        if ("sleep".equals(mode)) return "Sleep";
        return "Focus";
    }
}
