package sunshine.kiddy.app;

import android.os.Bundle;
import android.util.Log;
import android.view.ViewGroup;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    private static final String TAG = "SunshineMainActivity";
    private static final String STATE_RECOVERY_URL = "sunshine_recovery_url";

    private String recoveryUrl = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        if (savedInstanceState != null) {
            recoveryUrl = savedInstanceState.getString(STATE_RECOVERY_URL);
        }
        if (getBridge() != null) {
            if (recoveryUrl != null && getBridge().getWebView() != null) {
                final String urlToRestore = recoveryUrl;
                getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(urlToRestore));
            }
            getBridge().addWebViewListener(new WebViewListener() {
                @Override
                public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                    // KID-2639: Android kills the WebView renderer on low-memory
                    // devices. Capacitor returns false when no listener handles
                    // this, which crashes the whole app. Capture the current URL,
                    // detach/destroy the dead WebView, then recreate the activity
                    // so a fresh WebView reloads the same page (or the offline
                    // error page if it is still unreachable).
                    Log.w(TAG, "WebView renderer gone (didCrash=" + detail.didCrash() + "); recreating WebView");
                    String currentUrl = webView.getUrl();
                    if (currentUrl != null && !currentUrl.startsWith("about:")) {
                        recoveryUrl = currentUrl;
                    }
                    if (webView.getParent() instanceof ViewGroup) {
                        ((ViewGroup) webView.getParent()).removeView(webView);
                    }
                    webView.destroy();
                    runOnUiThread(MainActivity.this::recreate);
                    return true;
                }
            });
        }
    }

    @Override
    public void onSaveInstanceState(Bundle outState) {
        if (recoveryUrl != null) {
            outState.putString(STATE_RECOVERY_URL, recoveryUrl);
        }
        super.onSaveInstanceState(outState);
    }
}
