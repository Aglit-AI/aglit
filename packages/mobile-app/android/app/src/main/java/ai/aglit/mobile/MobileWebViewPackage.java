package ai.aglit.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Message;
import android.view.View;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;

import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReadableMap;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.uimanager.ThemedReactContext;
import com.facebook.react.uimanager.ViewManager;
import com.reactnativecommunity.webview.RNCWebChromeClient;
import com.reactnativecommunity.webview.RNCWebView;
import com.reactnativecommunity.webview.RNCWebViewClient;
import com.reactnativecommunity.webview.RNCWebViewManager;
import com.reactnativecommunity.webview.RNCWebViewManagerImpl;
import com.reactnativecommunity.webview.RNCWebViewPackage;
import com.reactnativecommunity.webview.RNCWebViewWrapper;

import java.net.URI;
import java.util.Collections;

/** Keep the upstream React props, events and module, with a frame-aware native bridge. */
public final class MobileWebViewPackage extends RNCWebViewPackage {
    @Override public java.util.List<ViewManager> createViewManagers(ReactApplicationContext context) {
        return Collections.singletonList(new Manager());
    }

    static boolean supportsSecureMessages() {
        return WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER);
    }

    public static final class Manager extends RNCWebViewManager {
        @Override public RNCWebViewWrapper createViewInstance(ThemedReactContext context) {
            return new RNCWebViewManagerImpl(true).createViewInstance(context, new Surface(context));
        }

        @Override public void setNewSource(RNCWebViewWrapper wrapper, ReadableMap source) {
            // Only the native React source may select an origin. Neither redirects nor
            // messages from a loaded page may change this pin.
            // Fabric can materialize optional string fields as empty strings.
            String html = source != null && source.hasKey("html") ? source.getString("html") : null;
            String key = html != null && !html.isEmpty() ? "baseUrl" : "uri";
            Surface view = (Surface) wrapper.getWebView();
            view.pin(source != null && source.hasKey(key) ? source.getString(key) : null);
            super.setNewSource(wrapper, source);
        }

        @Override protected void addEventEmitters(ThemedReactContext context, RNCWebViewWrapper wrapper) {
            wrapper.getWebView().setWebViewClient(new FrameClient());
        }
    }

    // Upstream Android strips the frame bit. Retain it for the shared navigation
    // policy so a World frame is never mistaken for a Console navigation.
    private static final class FrameClient extends RNCWebViewClient {
        private boolean childFrame;

        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            childFrame = !request.isForMainFrame();
            try {
                boolean handled = super.shouldOverrideUrlLoading(view, request);
                Surface surface = (Surface) view;
                // The upstream JS policy callback may time out. A timeout must
                // never allow a different origin to replace a privileged page.
                return handled || (!childFrame && surface.getMessagingEnabled()
                    && !surface.matches(request.getUrl().toString()));
            } finally {
                childFrame = false;
            }
        }

        @Override protected WritableMap createWebViewEvent(WebView view, String url) {
            WritableMap event = super.createWebViewEvent(view, url);
            if (childFrame) {
                event.putBoolean("isTopFrame", false);
                event.putString("mainDocumentURL", view.getUrl());
            }
            return event;
        }
    }

    private static String origin(String value) {
        if (value == null) return null;
        try {
            URI uri = URI.create(value);
            String scheme = uri.getScheme();
            if (uri.getHost() == null || uri.getRawUserInfo() != null ||
                !("https".equals(scheme) || (BuildConfig.DEBUG && "http".equals(scheme)))) return null;
            int port = uri.getPort();
            if (port > 65535 || port == 0) return null;
            int defaultPort = "https".equals(scheme) ? 443 : 80;
            return scheme + "://" + uri.getHost() + (port == -1 || port == defaultPort ? "" : ":" + port);
        } catch (IllegalArgumentException invalid) {
            return null;
        }
    }

    private static final class Surface extends RNCWebView {
        private String pinnedOrigin;

        Surface(ThemedReactContext context) { super(context); }

        boolean matches(String url) {
            return pinnedOrigin != null && pinnedOrigin.equals(origin(url));
        }

        void pin(String url) {
            String next = origin(url);
            if (java.util.Objects.equals(next, pinnedOrigin)) return;
            if (bridgeListener != null) {
                WebViewCompat.removeWebMessageListener(this, JAVASCRIPT_INTERFACE);
                bridgeListener = null;
            }
            pinnedOrigin = next;
            if (getMessagingEnabled()) createRNCWebViewBridge(this);
        }

        @Override protected void createRNCWebViewBridge(RNCWebView webView) {
            // Never fall back to addJavascriptInterface, which cannot resolve
            // a caller's frame or origin. Either React prop can arrive first.
            if (bridgeListener != null || pinnedOrigin == null || !supportsSecureMessages()) return;
            bridgeListener = (view, message, sender, mainFrame, proxy) -> {
                if (!mainFrame || !getMessagingEnabled() || !matches(sender.toString()) ||
                    message.getType() != WebMessageCompat.TYPE_STRING) return;
                String data = message.getData();
                if (data != null) onMessage(data, sender.toString());
            };
            WebViewCompat.addWebMessageListener(this, JAVASCRIPT_INTERFACE,
                Collections.singleton(pinnedOrigin), bridgeListener);
        }

        @Override public void setWebChromeClient(WebChromeClient client) {
            // Upstream replaces the client when React changes fullscreen or window props.
            super.setWebChromeClient(client == null ? null : new CaptureClient(this, client));
        }
    }

    private static final class CaptureClient extends RNCWebChromeClient {
        private final Surface surface;
        private final WebChromeClient delegate;
        private PermissionRequest pending;
        private AlertDialog prompt;

        CaptureClient(Surface surface, WebChromeClient delegate) {
            super(surface);
            this.surface = surface;
            this.delegate = delegate;
        }

        private boolean trusted(PermissionRequest request) {
            return surface.getWebChromeClient() == this && surface.getMessagingEnabled() &&
                surface.isShown() && "https".equals(request.getOrigin().getScheme()) &&
                surface.matches(request.getOrigin().toString()) && surface.matches(surface.getUrl());
        }

        @Override public void onPermissionRequest(PermissionRequest request) {
            Activity activity = surface.getThemedReactContext().getCurrentActivity();
            if (pending != null || activity == null || activity.isFinishing() || activity.isDestroyed() ||
                !trusted(request)) {
                request.deny();
                return;
            }
            boolean mic = false, camera = false;
            for (String resource : request.getResources()) {
                if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) mic = true;
                else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) camera = true;
                else { request.deny(); return; }
            }
            if (!mic && !camera) { request.deny(); return; }
            String devices = mic && camera ? "microphone and camera" : mic ? "microphone" : "camera";
            pending = request;
            prompt = new AlertDialog.Builder(activity)
                .setMessage("Allow " + surface.pinnedOrigin + " to use your " + devices + " now?")
                .setNegativeButton("Deny", (dialog, which) -> finish(request, null))
                .setOnCancelListener(dialog -> finish(request, null))
                .setPositiveButton("Allow", (dialog, which) -> askAndroid(request))
                .show();
        }

        private void askAndroid(PermissionRequest request) {
            if (pending != request) return;
            if (!trusted(request)) { finish(request, null); return; }
            // The Android system permission can finish after a navigation or cancellation.
            super.onPermissionRequest(new PermissionRequest() {
                @Override public Uri getOrigin() { return request.getOrigin(); }
                @Override public String[] getResources() { return request.getResources(); }
                @Override public void grant(String[] resources) { finish(request, resources); }
                @Override public void deny() { finish(request, null); }
            });
        }

        private void finish(PermissionRequest request, String[] allowed) {
            if (pending != request) return;
            pending = null;
            prompt = null;
            if (allowed != null && allowed.length != 0 && trusted(request)) request.grant(allowed);
            else request.deny();
        }

        @Override public void onPermissionRequestCanceled(PermissionRequest request) {
            if (pending != request) return;
            pending = null;
            if (prompt != null) prompt.dismiss();
            prompt = null;
        }

        @Override public boolean onCreateWindow(WebView view, boolean dialog, boolean gesture, Message result) {
            return gesture && delegate.onCreateWindow(view, dialog, true, result);
        }
        @Override public Bitmap getDefaultVideoPoster() { return delegate.getDefaultVideoPoster(); }
        @Override public void onShowCustomView(View view, CustomViewCallback callback) {
            delegate.onShowCustomView(view, callback);
        }
        @Override public void onHideCustomView() { delegate.onHideCustomView(); }
    }
}
