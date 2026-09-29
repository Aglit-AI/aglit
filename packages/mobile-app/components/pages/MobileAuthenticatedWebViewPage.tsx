import { type RefObject, useEffect, useState } from 'react';
import type { StyleProp, TextStyle, ViewStyle } from 'react-native';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  NativeModules,
  Platform,
  Text,
  View,
} from 'react-native';
import WebView, { type WebViewProps } from 'react-native-webview';

import { buildMobileWebViewInstanceKey } from '../../utils/mobileWebViewRuntimeRecovery';

type WebViewSource = WebViewProps['source'];
type WebViewErrorEvent = Parameters<NonNullable<WebViewProps['onError']>>[0];
type WebViewHttpErrorEvent = Parameters<NonNullable<WebViewProps['onHttpError']>>[0];
type WebViewMessageEvent = Parameters<NonNullable<WebViewProps['onMessage']>>[0];
type WebViewNavigationEvent = Parameters<NonNullable<WebViewProps['onLoadStart']>>[0];

type MobileAuthenticatedWebViewStyles = {
  mobileWebShellLoading: StyleProp<ViewStyle>;
  mobileWebShellLoadingOverlay: StyleProp<ViewStyle>;
  mobileWebShellLoadingText: StyleProp<TextStyle>;
  mobileWebShellWebView: StyleProp<ViewStyle>;
  mobileWebShellDebugOverlay?: StyleProp<ViewStyle>;
  mobileWebShellDebugText?: StyleProp<TextStyle>;
};

type MobileAuthenticatedWebViewPageProps = {
  styles: MobileAuthenticatedWebViewStyles;
  source: WebViewSource | null;
  ready: boolean;
  webViewRef: RefObject<WebView | null>;
  bridgeScript: string;
  reloadKey: number;
  loadingLabel: string;
  debugLabel?: string | null;
  safeAreaInsets?: { top: number; right: number; bottom: number; left: number };
  onMessage: (event: WebViewMessageEvent) => void;
  onLoadStart?: (event: WebViewNavigationEvent) => void;
  onLoadEnd?: (event: WebViewNavigationEvent | WebViewErrorEvent) => void;
  onError?: (event: WebViewErrorEvent) => void;
  onHttpError?: (event: WebViewHttpErrorEvent) => void;
};

export function MobileAuthenticatedWebViewPage({
  styles,
  source,
  ready,
  webViewRef,
  bridgeScript,
  reloadKey,
  loadingLabel,
  debugLabel,
  safeAreaInsets,
  onMessage,
  onLoadStart,
  onLoadEnd,
  onError,
  onHttpError,
}: MobileAuthenticatedWebViewPageProps): React.JSX.Element {
  const [nativeKeyboardVisible, setNativeKeyboardVisible] = useState(Keyboard.isVisible());
  const handleMessage = (event: WebViewMessageEvent) => {
    if (Platform.OS === 'android' || Platform.OS === 'ios') {
      try {
        const message = JSON.parse(event.nativeEvent.data) as { type?: string };
        if (message.type === 'mobileNewChatKeyboardRequest') {
          webViewRef.current?.requestFocus();
          if (Platform.OS === 'android') {
            (
              NativeModules.MobileKeyboard as { showForFocusedWebView?: () => void } | undefined
            )?.showForFocusedWebView?.();
          }
          return;
        }
      } catch {
        // Other bridge messages are handled by the shared message handler.
      }
    }
    onMessage(event);
  };
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const show = Keyboard.addListener('keyboardDidShow', () => setNativeKeyboardVisible(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setNativeKeyboardVisible(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  const safeTop = Math.max(0, safeAreaInsets?.top ?? 0);
  const safeRight = Math.max(0, safeAreaInsets?.right ?? 0);
  // Keyboard avoidance already removes the keyboard and navigation-bar region.
  const safeBottom =
    Platform.OS === 'android' && nativeKeyboardVisible
      ? 0
      : Math.max(0, safeAreaInsets?.bottom ?? 0);
  const safeLeft = Math.max(0, safeAreaInsets?.left ?? 0);
  const nativeCutoutSide = safeLeft > safeRight ? 'left' : safeRight > safeLeft ? 'right' : 'none';
  const safeAreaCss = `
    #root {
      box-sizing: border-box !important;
      height: 100dvh !important;
      min-height: 100dvh !important;
      padding-right: 0 !important;
      padding-left: 0 !important;
    }
    html.aglit-mobile-webview-embed,
    html.aglit-mobile-webview-embed body {
      background: #f3f4f7 !important;
    }
    html.aglit-stream-fullscreen-active,
    body.aglit-stream-fullscreen-active,
    body.aglit-stream-fullscreen-active #root {
      background: #000 !important;
    }
    html[data-aglit-native-cutout-side='right'] [data-aglit-landscape-action-rail='true'] {
      left: 0 !important;
      right: auto !important;
      border-left: 0 !important;
      border-right: 1px solid rgba(255, 255, 255, 0.24) !important;
      box-shadow: 8px 0 24px rgba(0, 0, 0, 0.24) !important;
    }
    html[data-aglit-native-platform='android'] [data-aglit-landscape-action-rail-side='right'] {
      right: var(--aglit-native-safe-area-right) !important;
    }
    html[data-aglit-native-platform='android'] [data-aglit-landscape-action-rail-side='left'] {
      left: var(--aglit-native-safe-area-left) !important;
    }
    .aglit-new-chat-surface {
      box-sizing: border-box !important;
      padding-top: var(--aglit-native-safe-area-top) !important;
    }
    .aglit-new-chat-composer-dock {
      bottom: calc(var(--aglit-native-safe-area-bottom) + 0.75rem) !important;
    }
    .aglit-remote-chat-layout .chat-dialog-footer-theme,
    .aglit-remote-chat-layout footer,
    .aglit-new-chat-drawer .chat-dialog-footer-theme,
    .aglit-new-chat-drawer footer {
      padding-bottom: calc(var(--aglit-native-safe-area-bottom) + 0.75rem) !important;
    }
    button, a, [role='button'], input, textarea, select, [contenteditable='true'] {
      touch-action: manipulation;
      -webkit-tap-highlight-color: transparent;
    }
    html.aglit-mobile-webview-embed button[aria-label='Close settings'] {
      min-width: 44px !important;
      min-height: 44px !important;
    }
    button:active, a:active, [role='button']:active {
      opacity: 0.82;
      transform: scale(0.97);
      transition: opacity 60ms linear, transform 60ms ease-out !important;
    }
  `;
  const safeAreaScript = `(() => {
    const id = 'aglit-native-safe-area-insets';
    let style = document.getElementById(id);
    if (!style) {
      style = document.createElement('style');
      style.id = id;
      (document.head || document.documentElement).appendChild(style);
    }
    const root = document.documentElement;
    root.style.setProperty('--aglit-native-safe-area-top', '${safeTop}px');
    root.style.setProperty('--aglit-native-safe-area-right', '${safeRight}px');
    root.style.setProperty('--aglit-native-safe-area-bottom', '${safeBottom}px');
    root.style.setProperty('--aglit-native-safe-area-left', '${safeLeft}px');
    root.dataset.aglitNativeCutoutSide = '${nativeCutoutSide}';
    root.dataset.aglitNativePlatform = '${Platform.OS}';
    style.textContent = ${JSON.stringify(safeAreaCss)};
    return true;
  })();`;

  useEffect(() => {
    webViewRef.current?.injectJavaScript(safeAreaScript);
  }, [safeAreaScript, webViewRef]);

  if (!source) {
    return (
      <View style={styles.mobileWebShellLoading}>
        <ActivityIndicator color="#0ea5e9" />
        <Text style={styles.mobileWebShellLoadingText}>{loadingLabel}</Text>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={styles.mobileWebShellWebView}
      behavior={Platform.OS === 'android' ? 'padding' : undefined}
      enabled={Platform.OS === 'android' && nativeKeyboardVisible}
    >
      <WebView
        key={buildMobileWebViewInstanceKey({ reloadKey, inspectable: __DEV__ })}
        ref={webViewRef}
        source={source}
        pointerEvents="auto"
        style={styles.mobileWebShellWebView}
        containerStyle={styles.mobileWebShellWebView}
        injectedJavaScriptBeforeContentLoaded={`${bridgeScript}\n${safeAreaScript}`}
        injectedJavaScript={"'true';"}
        javaScriptEnabled
        webviewDebuggingEnabled={__DEV__}
        domStorageEnabled
        sharedCookiesEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        mediaCapturePermissionGrantType="grant"
        // The remote shell already owns durable/session asset caching. Letting the native
        // WebView also cache its HTML and hashed module graph can resurrect a retained old
        // bundle after a reload or deploy, producing a mixed-version UI/API session. Always
        // revalidate this authenticated shell; stream frames and media keep their own caches.
        cacheEnabled={false}
        cacheMode="LOAD_NO_CACHE"
        bounces={false}
        // The web app scrolls its own panels. Prevent iOS from panning the entire
        // page behind the keyboard while the composer moves above it.
        scrollEnabled={Platform.OS !== 'ios'}
        keyboardDisplayRequiresUserAction={false}
        hideKeyboardAccessoryView={Platform.OS === 'ios'}
        scalesPageToFit={false}
        originWhitelist={['https://*', 'http://*', 'blob:*', 'about:blank']}
        allowUniversalAccessFromFileURLs={true}
        allowFileAccess={true}
        allowFileAccessFromFileURLs={true}
        mixedContentMode="always"
        setSupportMultipleWindows={false}
        overScrollMode="never"
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        textZoom={100}
        pullToRefreshEnabled={false}
        allowsBackForwardNavigationGestures
        allowsLinkPreview={false}
        onMessage={handleMessage}
        onLoadStart={onLoadStart}
        onLoadEnd={event => {
          // Android skips before-content injection after some authenticated redirects.
          // Reapply the guarded bridge to the final document so it can report readiness.
          if (Platform.OS === 'android') {
            webViewRef.current?.injectJavaScript(`${bridgeScript}\n${safeAreaScript}`);
          }
          onLoadEnd?.(event);
        }}
        onError={onError}
        onHttpError={onHttpError}
      />
      {!ready ? (
        <View pointerEvents="none" style={styles.mobileWebShellLoadingOverlay}>
          <ActivityIndicator color="#111827" />
          <Text style={styles.mobileWebShellLoadingText}>{loadingLabel}</Text>
        </View>
      ) : null}
      {debugLabel ? (
        <View pointerEvents="none" style={styles.mobileWebShellDebugOverlay}>
          <Text style={styles.mobileWebShellDebugText}>{debugLabel}</Text>
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}
