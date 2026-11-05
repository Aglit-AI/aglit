import { ACCOUNT_SESSION_SYNC_PATH } from '@aglit-ai/types';
import { mobileAppBoundDomains } from '../../config/mobileBrowserPolicy';
import { type RefObject, useEffect, useRef, useState } from 'react';
import type { StyleProp, TextStyle, ViewStyle } from 'react-native';
import {
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  NativeModules,
  Platform,
  Pressable,
  Text,
  View,
} from 'react-native';
import WebView, { type WebViewProps } from 'react-native-webview';
import { useMobileLegalDocuments } from '../MobileLegalDocuments';

import { buildMobileWebViewDocumentBridge } from '../../utils/mobileWebViewDocumentBridge';
import { MOBILE_WEB_SURFACE_CSS } from '../../utils/mobileWebSurface';
import { createMobileWebViewLivenessRecovery } from '../../utils/mobileWebViewLivenessRecovery';
import {
  isMobileWebViewDocumentHttpError,
} from '../../utils/mobileWebViewRuntimeRecovery';

import { useMobileSubscriptionPlans } from '../MobileSubscriptionGate';
import { TRUSTED_MOBILE_WEB_ORIGIN } from '../../config/mobileWebViewSecurity';
import { buildRetainedMobileRouteScript, retainedMobileWebNavigationDecision, externalMobileWebUrl, guardMobileWebViewScript, isTrustedMobileWebUrl } from '../../utils/mobileWebViewSecurity';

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
  loadingError?: string | null;
  noEmployees?: boolean;
  onOpenMobileEmployee?: () => void;
  onRetry: () => void;
  onReturnToSignIn: () => void;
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
  loadingError,
  noEmployees = false,
  onOpenMobileEmployee,
  onRetry,
  onReturnToSignIn,
  debugLabel,
  safeAreaInsets,
  onMessage,
  onLoadStart,
  onLoadEnd,
  onError,
  onHttpError,
}: MobileAuthenticatedWebViewPageProps): React.JSX.Element {
  // A roster/loading transition may hide the shell without discarding its document.
  // The native bridge revokes account scope without replacing the document.
  const retainedDocumentReady = useRef(false);
  const retainedSource = useRef(source);
  if (!retainedSource.current && source && 'uri' in source && isTrustedMobileWebUrl(source.uri, TRUSTED_MOBILE_WEB_ORIGIN)) retainedSource.current = source;
  const documentSource = retainedSource.current;

  const openLegalDocument = useMobileLegalDocuments();
  const openSubscriptionPlans = useMobileSubscriptionPlans();
  const documentUrlRef = useRef<string | undefined>(
    source && 'uri' in source ? source.uri : undefined
  );
  const documentBridgeInjectionPendingRef = useRef(true);
  const bridgeRevisionRef = useRef({
    script: bridgeScript,
    revision: 0,
    instance: `${Date.now()}-${Math.random()}`,
  });
  if (bridgeRevisionRef.current.script !== bridgeScript) {
    bridgeRevisionRef.current.script = bridgeScript;
    bridgeRevisionRef.current.revision += 1;
  }
  const documentBridgeScript = buildMobileWebViewDocumentBridge(
    guardMobileWebViewScript(bridgeScript, TRUSTED_MOBILE_WEB_ORIGIN),
    `${bridgeRevisionRef.current.instance}-${bridgeRevisionRef.current.revision}`
  );
  useEffect(() => {
    // Commit new employee/auth state without reloading the WebView or waiting
    // for another navigation callback. Duplicate document installs are inert.
    webViewRef.current?.injectJavaScript(documentBridgeScript);
  }, [documentBridgeScript, webViewRef]);
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  const [processGeneration, setProcessGeneration] = useState(0);
  // Shell presentation is independent of selected-employee authentication.
  // An offline employee must not hide the shared employee selector.
  const [shellVisible, setShellVisible] = useState(false);
  const [webViewFailed, setWebViewFailed] = useState(false);
  const documentRetryBlocked = useRef(false);
  const recoveryInputs = useRef({ onRetry, ready, source });
  recoveryInputs.current = { onRetry, ready, source };
  const recoveryRef = useRef<ReturnType<typeof createMobileWebViewLivenessRecovery> | null>(null);
  useEffect(() => {
    const recovery = createMobileWebViewLivenessRecovery({
      inject: script => {
        if (!webViewRef.current) throw new Error('WebView unavailable');
        webViewRef.current.injectJavaScript(script);
      },
      recover: () => {
        const hadDocument = retainedDocumentReady.current;
        retainedDocumentReady.current = false;
        setShellVisible(false);
        setWebViewFailed(false);
        setLoadTimedOut(false);
        // Resume the current route; only Android needs a new native instance
        // after renderer death. Ordinary retries keep the existing WebView.
        recoveryInputs.current.onRetry();
        if (Platform.OS === 'android' || !hadDocument) setProcessGeneration(value => value + 1);
        else webViewRef.current?.reload();
      },
      exhausted: () => {
        setWebViewFailed(true);
      },
    });
    recoveryRef.current = recovery;
    let previousState = AppState.currentState;
    const subscription = AppState.addEventListener('change', nextState => {
      if (nextState === 'active' && previousState !== 'active') {
        const current = recoveryInputs.current;
        recovery.foreground(current.ready && Boolean(current.source));
      } else if (nextState !== 'active') {
        recovery.cancelProbe();
      }
      previousState = nextState;
    });
    return () => {
      subscription.remove();
      recovery.dispose();
      recoveryRef.current = null;
    };
  }, [webViewRef]);
  useEffect(() => {
    // Only a new native document resets liveness/presentation. Employee, auth
    // and source updates rebind the existing document in place.
    recoveryRef.current?.documentChanged();
    documentBridgeInjectionPendingRef.current = true;
    documentRetryBlocked.current = false;
    setWebViewFailed(false);
  }, [processGeneration]);
  useEffect(() => {
    setLoadTimedOut(false);
    if (ready || noEmployees || shellVisible) {
      if (ready) {
        setWebViewFailed(false);
      }
      return;
    }
    const timer = setTimeout(() => {
      if (documentRetryBlocked.current) return;
      setLoadTimedOut(true);
    }, 60_000);
    return () => clearTimeout(timer);
  }, [ready, reloadKey, source, noEmployees, shellVisible]);
  const failureMessage =
    (noEmployees ? null : loadingError) ||
    (webViewFailed || loadTimedOut
      ? 'Unable to open Aglit. Please retry, or return to sign in.'
      : null);
  const retryDocument = () => {
    const next = recoveryInputs.current.source;
    if (next && 'uri' in next && isTrustedMobileWebUrl(next.uri, TRUSTED_MOBILE_WEB_ORIGIN)) retainedSource.current = next;
    retainedDocumentReady.current = false;
    documentRetryBlocked.current = false;
    documentBridgeInjectionPendingRef.current = true;
    setWebViewFailed(false); setLoadTimedOut(false); setShellVisible(false);
    onRetry();
    // Replay the native-owned bootstrap form, rather than GET-reloading its POST URL.
    setProcessGeneration(value => value + 1);
  };
  const recoveryContent = noEmployees ? (
    <View
      style={{
        width: '100%',
        maxWidth: 420,
        paddingHorizontal: 24,
        alignItems: 'center',
        gap: 16,
      }}
    >
      <Text
        accessibilityRole="header"
        style={[
          styles.mobileWebShellLoadingText,
          { color: '#111827', fontSize: 22, textAlign: 'center' },
        ]}
      >
        {onOpenMobileEmployee ? 'Your mobile computer' : 'No employees yet'}
      </Text>
      <Text
        style={[
          styles.mobileWebShellLoadingText,
          { fontSize: 15, lineHeight: 22, textAlign: 'center' },
        ]}
      >
        {onOpenMobileEmployee ? 'Open your employee, or connect a desktop computer.' : "You don't have any employees registered to your account. Visit aglit.ai to set one up."}
      </Text>
      {onOpenMobileEmployee && <Pressable accessibilityRole="button" onPress={onOpenMobileEmployee}
        style={{ alignItems: 'center', backgroundColor: '#111827', borderRadius: 10, paddingHorizontal: 24, paddingVertical: 14, width: '100%' }}>
        <Text style={{ color: '#fff', fontWeight: '600' }}>Open employee</Text>
      </Pressable>}
      <Pressable
        accessibilityRole="link"
        onPress={() => void Linking.openURL('https://aglit.ai')}
        style={{
          alignItems: 'center',
          backgroundColor: '#111827',
          borderRadius: 10,
          marginTop: 8,
          paddingHorizontal: 24,
          paddingVertical: 14,
          width: '100%',
        }}
      >
        <Text style={{ color: '#ffffff', fontWeight: '600' }}>Open aglit.ai</Text>
      </Pressable>
      {openSubscriptionPlans ? <Pressable accessibilityRole="button" onPress={openSubscriptionPlans} style={{ padding: 12 }}>
        <Text style={{ color: '#0369a1' }}>Pro · Anywhere Access</Text>
      </Pressable> : null}
      <Pressable accessibilityRole="button" onPress={onRetry} style={{ padding: 12 }}>
        <Text style={{ color: '#0369a1' }}>Check again</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={onReturnToSignIn} style={{ padding: 12 }}>
        <Text style={{ color: '#0369a1' }}>Use another account</Text>
      </Pressable>
    </View>
  ) : failureMessage ? (
    <>
      <Text accessibilityRole="alert" style={styles.mobileWebShellLoadingText}>
        {failureMessage}
      </Text>
      {onOpenMobileEmployee ? <Pressable accessibilityRole="button" onPress={onOpenMobileEmployee} style={{ padding: 16 }}>
        <Text style={{ color: '#0369a1', fontWeight: '600' }}>Open mobile employee</Text>
      </Pressable> : null}
      {openSubscriptionPlans ? <Pressable accessibilityRole="button" onPress={openSubscriptionPlans} style={{ padding: 16 }}>
        <Text style={{ color: '#0369a1' }}>Pro · Anywhere Access</Text>
      </Pressable> : null}
      <Pressable accessibilityRole="button" onPress={retryDocument} style={{ padding: 16 }}>
        <Text style={{ color: '#0369a1', fontWeight: '600' }}>Try again</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={onReturnToSignIn} style={{ padding: 16 }}>
        <Text style={{ color: '#0369a1' }}>Return to sign in</Text>
      </Pressable>
    </>
  ) : null;
  const [nativeKeyboardVisible, setNativeKeyboardVisible] = useState(Keyboard.isVisible());
  const handleMessage = (event: WebViewMessageEvent) => {
    if (!isTrustedMobileWebUrl(event.nativeEvent.url, TRUSTED_MOBILE_WEB_ORIGIN)) return;
    if (Platform.OS === 'android' || Platform.OS === 'ios') {
      try {
        const message = JSON.parse(event.nativeEvent.data) as {
          type?: string;
          url?: unknown;
          token?: unknown;
          hasEmployeeSelector?: unknown;
          hasAuthChallenge?: unknown;
        };
        if (message.type === 'mobileOpenExternalUrl' && Object.keys(message).length === 2 && typeof message.url === 'string' && message.url.length <= 8192) {
          if (!openLegalDocument(message.url)) {
            const url = message.url.startsWith('mailto:') ? message.url : externalMobileWebUrl(message.url);
            if (url) void Linking.openURL(url).catch(() => {});
          }
          return;
        }
        if (message.type === 'aglit:open-subscription-plans' && Object.keys(message).length === 1) {
          openSubscriptionPlans?.();
          return;
        }
        if (message.type === 'webViewDocumentState' &&
            (message.hasEmployeeSelector === true || message.hasAuthChallenge === true)) {
          // Only reveal the shell; the shared handler still gates chat/voice readiness.
          if (message.hasEmployeeSelector === true) retainedDocumentReady.current = true;
          setShellVisible(true);
          setWebViewFailed(false);
          setLoadTimedOut(false);
          recoveryRef.current?.documentAlive();
        }
        if (message.type === 'mobileWebViewLiveness') {
          recoveryRef.current?.acknowledge(message.token);
          return;
        }
        if (message.type === 'mobileNewChatKeyboardDismiss') {
          Keyboard.dismiss();
          return;
        }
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
    ${MOBILE_WEB_SURFACE_CSS}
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

  if (!documentSource || !('uri' in documentSource) || !isTrustedMobileWebUrl(documentSource.uri, TRUSTED_MOBILE_WEB_ORIGIN)) {
    return <View collapsable={false} testID="aglit-remote-source-unavailable" style={styles.mobileWebShellLoading}>{recoveryContent}</View>;
  }

  return (
    <KeyboardAvoidingView
      style={styles.mobileWebShellWebView}
      behavior={Platform.OS === 'android' ? 'padding' : undefined}
      enabled={Platform.OS === 'android' && nativeKeyboardVisible}
    >
      <WebView testID="aglit-authenticated-webview" limitsNavigationsToAppBoundDomains={mobileAppBoundDomains}
        key={processGeneration}
        ref={webViewRef}
        source={documentSource}
        pointerEvents={noEmployees ? 'none' : 'auto'}
        accessibilityElementsHidden={noEmployees}
        importantForAccessibility={noEmployees ? 'no-hide-descendants' : 'auto'}
        style={styles.mobileWebShellWebView}
        containerStyle={styles.mobileWebShellWebView}
        injectedJavaScriptBeforeContentLoaded={`${documentBridgeScript}\n${safeAreaScript}`}
        // Document-start injection can run before the DOM root or an auth redirect.
        // Reapply the idempotent native bridge in the final loaded document.
        injectedJavaScript={`${documentBridgeScript}\n${safeAreaScript}`}
        javaScriptEnabled
        webviewDebuggingEnabled={__DEV__}
        domStorageEnabled
        sharedCookiesEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        mediaCapturePermissionGrantType="grant"
        // Keep cookies and hashed assets across launches. The shell URL has a
        // launch nonce so its HTML is refreshed while static assets remain cached.
        cacheEnabled
        cacheMode="LOAD_DEFAULT"
        bounces={false}
        // The web app scrolls its own panels. Prevent iOS from panning the entire
        // page behind the keyboard while the composer moves above it.
        scrollEnabled={Platform.OS !== 'ios'}
        keyboardDisplayRequiresUserAction={false}
        hideKeyboardAccessoryView
        scalesPageToFit={false}
        originWhitelist={['*']}
        allowUniversalAccessFromFileURLs={false}
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        mixedContentMode="never"
        setSupportMultipleWindows
        onShouldStartLoadWithRequest={request => {
          if (request.isTopFrame !== false && request.navigationType === 'click' && openLegalDocument(request.url)) return false;
          // The native-owned POST bootstrap must finish before SPA navigation can retain a document.
          if (request.isTopFrame !== false && isTrustedMobileWebUrl(request.url, TRUSTED_MOBILE_WEB_ORIGIN) &&
              new URL(request.url).pathname === ACCOUNT_SESSION_SYNC_PATH) {
            retainedDocumentReady.current = false;
            return true;
          }
          const decision = retainedMobileWebNavigationDecision(request, TRUSTED_MOBILE_WEB_ORIGIN, retainedDocumentReady.current);
          if (decision === 'route') {
            webViewRef.current?.injectJavaScript(buildRetainedMobileRouteScript(request.url));
            return false;
          }
          if (decision === 'external') {
            const url = externalMobileWebUrl(request.url);
            if (url) void Linking.openURL(url).catch(() => {});
          }
          return decision === 'allow';
        }}
        onOpenWindow={event => {
          if (!isTrustedMobileWebUrl(documentUrlRef.current, TRUSTED_MOBILE_WEB_ORIGIN)) return;
          if (openLegalDocument(event.nativeEvent.targetUrl)) return;
          const url = externalMobileWebUrl(event.nativeEvent.targetUrl);
          if (url) void Linking.openURL(url).catch(() => {});
        }}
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
        onContentProcessDidTerminate={() =>
          recoveryRef.current?.processTerminated(AppState.currentState === 'active')
        }
        onRenderProcessGone={() =>
          recoveryRef.current?.processTerminated(AppState.currentState === 'active')
        }
        onLoadStart={event => {
          if (!isTrustedMobileWebUrl(event.nativeEvent.url, TRUSTED_MOBILE_WEB_ORIGIN)) {
            documentBridgeInjectionPendingRef.current = false;
            webViewRef.current?.stopLoading();
            return;
          }
          documentUrlRef.current = event.nativeEvent.url;
          documentBridgeInjectionPendingRef.current = true;
          onLoadStart?.(event);
        }}
        onLoadEnd={event => {
          if (!isTrustedMobileWebUrl(event.nativeEvent.url, TRUSTED_MOBILE_WEB_ORIGIN)) {
            documentBridgeInjectionPendingRef.current = false;
            return;
          }
          // Authenticated redirects can skip before-content injection on either platform.
          // iOS also emits load-end for history.replaceState. The bridge restores
          // route history, so reinjecting for those events loops and starves readiness.
          // Consume the document load before injection; only a new load-start resets it.
          const installDocumentBridge = documentBridgeInjectionPendingRef.current;
          documentBridgeInjectionPendingRef.current = false;
          if (installDocumentBridge && (Platform.OS === 'android' || Platform.OS === 'ios')) {
            webViewRef.current?.injectJavaScript(`${documentBridgeScript}\n${safeAreaScript}`);
          }
          onLoadEnd?.(event);
        }}
        onError={event => {
          // WebKit cancellation follows redirects/navigation and is not document failure.
          if (Platform.OS === 'ios' && event.nativeEvent.code === -999) return;
          recoveryRef.current?.cancelProbe();
          setWebViewFailed(true);
          onError?.(event);
        }}
        onHttpError={event => {
          if (!isMobileWebViewDocumentHttpError(event.nativeEvent.url, documentUrlRef.current)) {
            return;
          }
          const status = event.nativeEvent.statusCode;
          recoveryRef.current?.cancelProbe();
          documentRetryBlocked.current = !(status >= 500 || [408, 425, 429].includes(status));
          setWebViewFailed(true);
          onHttpError?.(event);
        }}
      />
      {/* The loaded document owns loading presentation. Native controls are only
          a fallback when the document fails or never presents its shared shell. */}
      {(noEmployees || failureMessage) && (!shellVisible || webViewFailed || noEmployees) ? (
        <View pointerEvents="auto" style={styles.mobileWebShellLoadingOverlay}>
          {recoveryContent}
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
