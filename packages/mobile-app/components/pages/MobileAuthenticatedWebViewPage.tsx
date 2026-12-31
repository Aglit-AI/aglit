import { holdPrivateMetroRefresh } from '../../voice/privateMetroRefresh';
import { ACCOUNT_SESSION_SYNC_PATH, REMOTE_ROUTE_PATTERNS } from '@aglit-ai/types';
import { MOBILE_PINNED_APP_ORIGIN } from '../../config/mobileAppIdentity';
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
import { MobileStartupStatus } from '../MobileStartupStatus';
import { useDevicePalette, receiveDeviceAppearanceMessage } from '../../styles/devicePalette';
import { buildMobileAppearanceBootstrap, buildMobileAppearanceSync } from '../../styles/mobileAppearanceBootstrap';

import { buildMobileSurfaceVisibilityScript, buildMobileWebViewDocumentBridge } from '../../utils/mobileWebViewDocumentBridge';
import { MOBILE_WEB_SURFACE_CSS } from '../../utils/mobileWebSurface';
import { markMobileStartup, mobileStartupTraceEnabled, mobileStartupTraceScript, receiveMobileStartupMark } from '../../utils/mobileStartupTrace';
import { createMobileWebViewLivenessRecovery, foregroundDeadline } from '../../utils/mobileWebViewLivenessRecovery';
import { isSessionHandoffDocument } from '../../utils/mobileNotificationChatTarget';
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
const REPLACEMENT_NAVIGATION_TIMEOUT_MS = 10_000;
const PREWARM_URL = 'about:blank';
// Warm WebKit and the connection to the trusted renderer without loading an
// account page or sending an HTTP request before native authentication settles.
const IOS_PREWARM_SOURCE = {
  baseUrl: PREWARM_URL,
  html: `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src ${TRUSTED_MOBILE_WEB_ORIGIN}">
<link rel="preconnect" href="${TRUSTED_MOBILE_WEB_ORIGIN}">`,
};
let remainingDevFailureReports = 8;

const knownDevDocuments = new Set<string>([
  ACCOUNT_SESSION_SYNC_PATH, ...Object.values(REMOTE_ROUTE_PATTERNS),
  '/', '/setup/local-employee', '/remote-access', '/login',
]);

// Only static route names can leave the device. Unknown paths may contain IDs.
function devDocumentRoute(value: string | undefined): string {
  if (!value) return 'none';
  try {
    const url = new URL(value);
    if (url.origin !== MOBILE_PINNED_APP_ORIGIN) return 'other-origin';
    const path = url.pathname.replace(/\/$/, '') || '/';
    return knownDevDocuments.has(path) ? path : 'other-route';
  } catch {
    return 'invalid';
  }
}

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
  active: boolean;
  prewarm: boolean;
  webViewRef: RefObject<WebView | null>;
  bridgeScript: string;
  reloadKey: number;
  loadingError?: string | null;
  onRetry: () => void;
  onRetrySessionHandoff: (isCurrent: () => boolean) => Promise<boolean>;
  onOpenLocalComputer?: () => Promise<void>;
  onRendererTerminated?: () => void;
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
  active,
  prewarm,
  webViewRef,
  bridgeScript,
  reloadKey,
  loadingError,
  onRetry,
  onRetrySessionHandoff,
  onOpenLocalComputer,
  onRendererTerminated,
  onReturnToSignIn,
  debugLabel,
  safeAreaInsets,
  onMessage,
  onLoadStart,
  onLoadEnd,
  onError,
  onHttpError,
}: MobileAuthenticatedWebViewPageProps): React.JSX.Element {
  const palette = useDevicePalette();
  const activeRef = useRef(active);
  activeRef.current = active;
  const appearanceScript = buildMobileAppearanceBootstrap(TRUSTED_MOBILE_WEB_ORIGIN, palette.dark);
  const webViewSurface = [styles.mobileWebShellWebView, { backgroundColor: palette.canvas }];
  const statusText = [styles.mobileWebShellLoadingText, { color: palette.secondary }];
  // A roster/loading transition may hide the shell without discarding its document.
  // The native bridge revokes account scope without replacing the document.
  const authRefreshRelease = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    authRefreshRelease.current?.();
    authRefreshRelease.current = null;
  }, []);
  const retainedDocumentReady = useRef(false);
  const retainedSource = useRef(source);
  const documentUrlRef = useRef(source && 'uri' in source ? source.uri : undefined);
  if (!retainedSource.current && source && 'uri' in source && isTrustedMobileWebUrl(source.uri, TRUSTED_MOBILE_WEB_ORIGIN)) {
    retainedSource.current = source;
    documentUrlRef.current = source.uri;
  }
  const documentSource = retainedSource.current;
  useEffect(() => {
    if (documentSource) markMobileStartup('native-webview-source-ready', {
      handoff: 'method' in documentSource && documentSource.method === 'POST',
    });
  }, [documentSource]);
  const [prewarmFailed, setPrewarmFailed] = useState(false);
  const isPrewarming = prewarm && !documentSource && !prewarmFailed;
  const prewarmStarted = useRef(false);
  if (isPrewarming) prewarmStarted.current = true;
  const isWarmupEvent = (url: string) => isPrewarming || (prewarmStarted.current && url === PREWARM_URL);

  const openLegalDocument = useMobileLegalDocuments();
  const openSubscriptionPlans = useMobileSubscriptionPlans();
  const documentBridgeInjectionPendingRef = useRef(true);
  const renderer = useRef({ generation: 0, terminated: false, phase: 'created', startedAt: Date.now() });
  const [reopening, setReopening] = useState(false);
  const [processGeneration, setProcessGeneration] = useState(0);
  const isCurrentRenderer = () =>
    renderer.current.generation === processGeneration && !renderer.current.terminated;
  const syncAppearance = () => {
    if (activeRef.current && AppState.currentState === 'active' && isCurrentRenderer() &&
        !documentBridgeInjectionPendingRef.current) {
      webViewRef.current?.injectJavaScript(buildMobileAppearanceSync(TRUSTED_MOBILE_WEB_ORIGIN));
    }
  };
  const appearanceSyncRef = useRef<() => void>(() => {});
  appearanceSyncRef.current = syncAppearance;
  useEffect(syncAppearance, [active, processGeneration, webViewRef]);

  const reportRenderer = (stage: string, details: Record<string, string | number | boolean> = {}) => {
    const reportDevFailure = Platform.OS === 'ios' && MOBILE_PINNED_APP_ORIGIN && activeRef.current &&
      remainingDevFailureReports > 0 &&
      ['document-timeout', 'document-error', 'document-http-error', 'replacement-navigation-timeout', 'recovery-exhausted'].includes(stage);
    if (!__DEV__ && !reportDevFailure && !mobileStartupTraceEnabled) return;
    const { generation, phase, startedAt } = renderer.current;
    const data = {
      generation,
      phase,
      elapsedMs: Date.now() - startedAt,
      ...details,
    };
    markMobileStartup(`native-${stage}`, {
      generation,
      phaseMs: data.elapsedMs,
      code: typeof details.code === 'number' ? details.code : undefined,
      status: typeof details.status === 'number' ? details.status : undefined,
      handoff: typeof details.accountHandoff === 'boolean' ? details.accountHandoff : undefined,
    });
    if (__DEV__) console.info('[mobile-webview]', stage, data);
    if (!reportDevFailure || !MOBILE_PINNED_APP_ORIGIN) return;
    remainingDevFailureReports -= 1;
    // Inspect only the native entry URI and navigation URI. Handoff bodies
    // contain credentials and redirect targets and are never read here.
    const entry = retainedSource.current;
    const entryUri = entry && 'uri' in entry ? entry.uri : undefined;
    const entryMethod = entry && 'html' in entry ? 'inline' :
      entry && 'uri' in entry && entry.method === 'POST' ? 'POST' : 'GET';
    void fetch(`${MOBILE_PINNED_APP_ORIGIN}/__aglit_dev_startup_error`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json', Origin: MOBILE_PINNED_APP_ORIGIN },
      body: JSON.stringify({ kind: 'probe', file: 'mobile/authenticated-webview',
        message: JSON.stringify({ stage, ...data, hasSource: Boolean(entry), entryMethod,
          entryRoute: devDocumentRoute(entryUri), documentRoute: devDocumentRoute(documentUrlRef.current),
          navigationChanged: Boolean(entryUri && documentUrlRef.current && entryUri !== documentUrlRef.current) }) }),
    }).catch(() => {});
  };
  const bridgeRevisionRef = useRef({
    script: bridgeScript,
    revision: 0,
    instance: `${Date.now()}-${Math.random()}`,
  });
  if (bridgeRevisionRef.current.script !== bridgeScript) {
    bridgeRevisionRef.current.script = bridgeScript;
    bridgeRevisionRef.current.revision += 1;
  }
  // Surface changes must reach an already installed document without replaying
  // its auth, route or startup bridge. Keep OS wake events masked while covered.
  const documentBridgeScript = guardMobileWebViewScript(
    buildMobileSurfaceVisibilityScript(active, AppState.currentState), TRUSTED_MOBILE_WEB_ORIGIN
  ) + buildMobileWebViewDocumentBridge(
    guardMobileWebViewScript(bridgeScript, TRUSTED_MOBILE_WEB_ORIGIN),
    `${bridgeRevisionRef.current.instance}-${bridgeRevisionRef.current.revision}`
  ) + (__DEV__ ? guardMobileWebViewScript(`
    // Report only challenge visibility, never code contents. Keep watching after
    // startup readiness so late employee verification is protected as well.
    if (!window.__aglitAuthRefreshObserver) {
      let previous;
      const report = (force = false) => {
        const active = Boolean(document.querySelector('[data-aglit-auth-challenge="true"],input[autocomplete="one-time-code"]'));
        if (!force && active === previous) return;
        previous = active;
        window.ReactNativeWebView?.postMessage(JSON.stringify({type:'mobileAuthRefreshHold',active}));
      };
      window.__aglitReportAuthRefreshState = () => report(true);
      window.__aglitAuthRefreshObserver = new MutationObserver(() => report());
      window.__aglitAuthRefreshObserver.observe(document, {childList:true,subtree:true,attributes:true,attributeFilter:['data-aglit-auth-challenge','autocomplete']});
    }
    window.__aglitReportAuthRefreshState();
  `, TRUSTED_MOBILE_WEB_ORIGIN) : '');
  useEffect(() => {
    // Commit new employee/auth state without reloading the WebView or waiting
    // for another navigation callback. Duplicate document installs are inert.
    if (!renderer.current.terminated) webViewRef.current?.injectJavaScript(documentBridgeScript);
  }, [documentBridgeScript, webViewRef]);
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  const appliedReloadKey = useRef(reloadKey);
  // Shell presentation is independent of selected-employee authentication.
  // An offline employee must not hide the shared employee selector.
  const [shellVisible, setShellVisible] = useState(false);
  const [, setDocumentLoading] = useState(true);
  const [webViewFailed, setWebViewFailed] = useState(false);
  const [openingLocalComputer, setOpeningLocalComputer] = useState(false);
  const [localComputerError, setLocalComputerError] = useState('');
  const documentRetryBlocked = useRef(false);
  const interruptedHandoff = useRef<string | null>(null);
  const retryCurrentDocument = (): void => {
    const failedUrl = interruptedHandoff.current;
    if (!failedUrl) { onRetry(); return; }
    // A failed POST may have reached the server. Ask native auth for current
    // transfer material before constructing another document request.
    const stillFailed = () => isCurrentRenderer() && documentUrlRef.current === failedUrl &&
      !recoveryInputs.current.ready && !recoveryInputs.current.shellVisible && !retainedDocumentReady.current;
    const canRenew = () => stillFailed() && activeRef.current && AppState.currentState === 'active';
    if (!canRenew()) return;
    void onRetrySessionHandoff(canRenew).then(replaced => {
      if (!replaced && stillFailed()) setWebViewFailed(true);
    });
  };
  const recoveryInputs = useRef({ onRetry: retryCurrentDocument, ready, shellVisible, source });
  recoveryInputs.current = { onRetry: retryCurrentDocument, ready, shellVisible, source };
  const recoveryRef = useRef<ReturnType<typeof createMobileWebViewLivenessRecovery> | null>(null);
  useEffect(() => {
    const recovery = createMobileWebViewLivenessRecovery({
      inject: script => {
        if (!webViewRef.current || renderer.current.terminated) throw new Error('WebView unavailable');
        webViewRef.current.injectJavaScript(script);
      },
      recover: () => {
        reportRenderer('recovery-requested');
        retainedDocumentReady.current = false;
        setShellVisible(false);
        setWebViewFailed(false);
        setLoadTimedOut(false);
        // Ask the native owner for a fresh bootstrap at the current chat route.
        // The reloadKey effect remounts only after that source is available.
        recoveryInputs.current.onRetry();
      },
      exhausted: () => {
        reportRenderer('recovery-exhausted');
        setWebViewFailed(true);
      },
    });
    recoveryRef.current = recovery;
    let previousState = AppState.currentState;
    const subscription = AppState.addEventListener('change', nextState => {
      if (nextState === 'active' && previousState !== 'active' && activeRef.current) {
        const current = recoveryInputs.current;
        recovery.foreground(current.ready && Boolean(current.source));
        appearanceSyncRef.current();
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
    interruptedHandoff.current = null;
    documentBridgeInjectionPendingRef.current = true;
    documentRetryBlocked.current = false;
    setWebViewFailed(false);
  }, [processGeneration]);
  useEffect(() => {
    if (appliedReloadKey.current === reloadKey || !source || source === retainedSource.current || !('uri' in source) ||
        !isTrustedMobileWebUrl(source.uri, TRUSTED_MOBILE_WEB_ORIGIN)) return;
    // An explicit recovery must use its newly issued native-owned handoff.
    // Retaining a rejected POST here replays expired credentials indefinitely.
    appliedReloadKey.current = reloadKey;
    retainedSource.current = source;
    documentUrlRef.current = source.uri;
    const generation = renderer.current.generation + 1;
    renderer.current = { generation, terminated: false, phase: 'created', startedAt: Date.now() };
    reportRenderer('replacement-source-ready');
    retainedDocumentReady.current = false;
    documentBridgeInjectionPendingRef.current = true;
    documentRetryBlocked.current = false;
    setShellVisible(false);
    setWebViewFailed(false);
    setLoadTimedOut(false);
    setProcessGeneration(generation);
  }, [reloadKey, source]);
  // Native overlays hide the Console without changing AppState. Drain any
  // deferred termination on reveal without probing a healthy document.
  useEffect(() => {
    if (!active) recoveryRef.current?.cancelProbe();
    else if (AppState.currentState === 'active') recoveryRef.current?.foreground(false);
  }, [active]);
  useEffect(() => {
    if (!active || !reopening) return;
    return foregroundDeadline(AppState, REPLACEMENT_NAVIGATION_TIMEOUT_MS, () => {
      if (!renderer.current.terminated && renderer.current.phase !== 'created') return;
      reportRenderer('replacement-navigation-timeout');
      setWebViewFailed(true);
    });
  }, [active, reopening, processGeneration]);
  useEffect(() => {
    setLoadTimedOut(false);
    if (!active) return;
    if ((!reopening && __DEV__ && processGeneration === 0) || ready || shellVisible) {
      if (ready) {
        setWebViewFailed(false);
      }
      return;
    }
    return foregroundDeadline(AppState, 60_000, () => {
      if (documentRetryBlocked.current) return;
      reportRenderer('document-timeout');
      setLoadTimedOut(true);
    });
  }, [active, ready, reloadKey, source, shellVisible, processGeneration, reopening]);
  const failureMessage =
    loadingError ||
    (webViewFailed || loadTimedOut
      ? reopening
        ? 'Web content stopped. Try again or close and reopen Aglit.'
        : 'Unable to open Aglit. Please retry, or return to sign in.'
      : null);
  const retryDocument = () => {
    reportRenderer('manual-retry');
    retainedDocumentReady.current = false;
    documentRetryBlocked.current = false;
    documentBridgeInjectionPendingRef.current = true;
    setWebViewFailed(false); setLoadTimedOut(false); setShellVisible(false);
    retryCurrentDocument();
  };
  const recoverStartupDocument = (url: string, transientHttp = false) => {
    if (!ready && !shellVisible && !retainedDocumentReady.current && activeRef.current &&
        AppState.currentState === 'active' && isTrustedMobileWebUrl(url, TRUSTED_MOBILE_WEB_ORIGIN) &&
        isMobileWebViewDocumentHttpError(url, documentUrlRef.current)) {
      if (isSessionHandoffDocument(url)) {
        if (!transientHttp || !documentSource || !('method' in documentSource) ||
            documentSource.method !== 'POST' || documentSource.uri !== url ||
            new URL(url).pathname !== ACCOUNT_SESSION_SYNC_PATH) return false;
        interruptedHandoff.current = url;
      }
      return recoveryRef.current?.startupFailed() ?? false;
    }
    return false;
  };
  const openLocalComputer = async () => {
    if (!onOpenLocalComputer || openingLocalComputer) return;
    setOpeningLocalComputer(true);
    setLocalComputerError('');
    try {
      await onOpenLocalComputer();
    } catch (error) {
      setLocalComputerError(error instanceof Error ? error.message : 'Could not open This Phone.');
    } finally {
      setOpeningLocalComputer(false);
    }
  };
  const recoveryContent = failureMessage ? (
    <>
      <Text accessibilityRole="alert" style={statusText}>
        {failureMessage}
      </Text>
      {openSubscriptionPlans ? <Pressable accessibilityRole="button" onPress={openSubscriptionPlans} style={{ padding: 16 }}>
        <Text style={{ color: palette.link }}>Pro · Remote Control</Text>
      </Pressable> : null}
      <Pressable accessibilityRole="button" onPress={retryDocument} style={{ padding: 16 }}>
        <Text style={{ color: palette.link, fontWeight: '600' }}>Try again</Text>
      </Pressable>
      {onOpenLocalComputer && <Pressable accessibilityRole="button" disabled={openingLocalComputer} onPress={() => void openLocalComputer()} style={{ padding: 16 }}>
        <Text style={{ color: palette.link }}>{openingLocalComputer ? 'Opening This Phone…' : 'Open This Phone'}</Text>
      </Pressable>}
      {localComputerError && <Text accessibilityRole="alert" style={statusText}>{localComputerError}</Text>}
      <Pressable accessibilityRole="button" onPress={onReturnToSignIn} style={{ padding: 16 }}>
        <Text style={{ color: palette.link }}>Return to sign in</Text>
      </Pressable>
    </>
  ) : reopening ? (
    <Text accessibilityLiveRegion="polite" style={statusText}>Reopening chat…</Text>
  ) : null;
  const handleRendererTerminated = (platformEvent: 'ios-content-process' | 'android-renderer') => {
    if (!isCurrentRenderer()) return;
    const active = activeRef.current && AppState.currentState === 'active';
    reportRenderer('renderer-terminated', { platformEvent, active, shellVisible });
    renderer.current.terminated = true;
    retainedDocumentReady.current = false;
    documentBridgeInjectionPendingRef.current = false;
    authRefreshRelease.current?.();
    authRefreshRelease.current = null;
    setShellVisible(false);
    setReopening(true);
    onRendererTerminated?.();
    recoveryRef.current?.processTerminated(active);
  };
  const [nativeKeyboardVisible, setNativeKeyboardVisible] = useState(Keyboard.isVisible());
  const handleMessage = (event: WebViewMessageEvent) => {
    if (!isCurrentRenderer() || !isTrustedMobileWebUrl(event.nativeEvent.url, TRUSTED_MOBILE_WEB_ORIGIN)) return;
    if (Platform.OS === 'android' || Platform.OS === 'ios') {
      try {
        const message = JSON.parse(event.nativeEvent.data) as {
          type?: string;
          url?: unknown;
          token?: unknown;
          hasEmployeeSelector?: unknown;
          hasAuthChallenge?: unknown;
          hasMainDebug?: unknown;
          active?: unknown;
          mark?: unknown;
        };
        if (message.type === 'aglit:mobile-startup-mark') {
          receiveMobileStartupMark(message.mark, processGeneration);
          return;
        }
        if (message.type === 'aglit:appearance') {
          if (activeRef.current && AppState.currentState === 'active' && !documentBridgeInjectionPendingRef.current) {
            receiveDeviceAppearanceMessage(event.nativeEvent.data);
          }
          return;
        }
        if (__DEV__ && message.type === 'mobileAuthRefreshHold') {
          if (Object.keys(message).length !== 2) return;
          if (message.active === true && !authRefreshRelease.current) authRefreshRelease.current = holdPrivateMetroRefresh();
          else if (message.active === false) {
            const release = authRefreshRelease.current;
            authRefreshRelease.current = null;
            release?.();
          }
          return;
        }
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
          if (renderer.current.phase !== 'shell-visible') {
            renderer.current.phase = 'shell-visible';
            reportRenderer('shell-visible', { hasAuthChallenge: message.hasAuthChallenge === true });
          }
          // Only reveal the shell; the shared handler still gates chat/voice readiness.
          if (message.hasEmployeeSelector === true) retainedDocumentReady.current = true;
          setShellVisible(true);
          setReopening(false);
          setWebViewFailed(false);
          setLoadTimedOut(false);
          recoveryRef.current?.documentAlive();
        } else if (message.type === 'webViewDocumentState' && message.hasMainDebug === true && reopening) {
          setReopening(false);
          setWebViewFailed(false);
        }
        if (message.type === 'mobileWebViewLiveness') {
          recoveryRef.current?.acknowledge(message.token);
          return;
        }
        if (message.type === 'mobileNewChatKeyboardDismiss') {
          if (!activeRef.current || AppState.currentState !== 'active') return;
          Keyboard.dismiss();
          return;
        }
        if (message.type === 'mobileNewChatKeyboardRequest') {
          if (!activeRef.current || AppState.currentState !== 'active') return;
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
      top: 33.333333%;
      bottom: auto !important;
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
    /* The scale property composes with an element's own transform; a transform
       here would drop centering translates and make tapped controls jump. */
    button:active, a:active, [role='button']:active {
      opacity: 0.82;
      scale: 0.97;
      transition: opacity 60ms linear, scale 60ms ease-out !important;
    }
  `;
  const startupTraceScript = mobileStartupTraceScript ? `${mobileStartupTraceScript}\n` : '';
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

  if (Platform.OS === 'android' && NativeModules.MobileRuntimeUiSourceModule?.supportsSecureMessages !== true) {
    return <View style={[styles.mobileWebShellLoading, { backgroundColor: palette.canvas }]}>
      <Text style={styles.mobileWebShellLoadingText}>
        Update Aglit and Android System WebView in Google Play, then reopen Aglit to connect securely.
      </Text>
    </View>;
  }

  if (!isPrewarming && (!documentSource || !('uri' in documentSource) || !isTrustedMobileWebUrl(documentSource.uri, TRUSTED_MOBILE_WEB_ORIGIN))) {
    return <View collapsable={false} testID="aglit-remote-source-unavailable" style={[styles.mobileWebShellLoading, { backgroundColor: palette.canvas }]}>{recoveryContent}</View>;
  }

  return (
    <KeyboardAvoidingView
      style={webViewSurface}
      behavior={Platform.OS === 'android' ? 'padding' : undefined}
      enabled={Platform.OS === 'android' && nativeKeyboardVisible}
    >
      <WebView testID="aglit-authenticated-webview" limitsNavigationsToAppBoundDomains={mobileAppBoundDomains}
        key={processGeneration}
        ref={isPrewarming ? undefined : webViewRef}
        source={isPrewarming ? IOS_PREWARM_SOURCE : documentSource ?? undefined}
        style={webViewSurface}
        containerStyle={webViewSurface}

        injectedJavaScriptBeforeContentLoaded={isPrewarming ? undefined : `${startupTraceScript}${appearanceScript}\n${documentBridgeScript}\n${safeAreaScript}`}
        // Document-start injection can run before the DOM root or an auth redirect.
        // Reapply the idempotent native bridge in the final loaded document.
        injectedJavaScript={isPrewarming ? undefined : `${startupTraceScript}${appearanceScript}\n${documentBridgeScript}\n${safeAreaScript}`}
        // Every document request (reloads and in-page navigations included)
        // must identify the app, or hosted Dev/Staging serve the website.
        applicationNameForUserAgent="Aglit-Mobile"
        javaScriptEnabled
        webviewDebuggingEnabled={__DEV__}
        domStorageEnabled
        sharedCookiesEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        mediaCapturePermissionGrantType="prompt"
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
          if (isPrewarming) return request.url === PREWARM_URL;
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
          if (isPrewarming || !isTrustedMobileWebUrl(documentUrlRef.current, TRUSTED_MOBILE_WEB_ORIGIN)) return;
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
        onMessage={isPrewarming ? undefined : handleMessage}
        onContentProcessDidTerminate={() => {
          if (isPrewarming) {
            setPrewarmFailed(true);
            return;
          }
          handleRendererTerminated('ios-content-process');
        }}
        onRenderProcessGone={() => handleRendererTerminated('android-renderer')}
        onLoadStart={event => {
          if (isWarmupEvent(event.nativeEvent.url) || !isCurrentRenderer()) return;
          if (!isTrustedMobileWebUrl(event.nativeEvent.url, TRUSTED_MOBILE_WEB_ORIGIN)) {
            documentBridgeInjectionPendingRef.current = false;
            webViewRef.current?.stopLoading();
            return;
          }
          documentUrlRef.current = event.nativeEvent.url;
          renderer.current.phase = 'loading';
          reportRenderer('load-start', {
            accountHandoff: new URL(event.nativeEvent.url).pathname === ACCOUNT_SESSION_SYNC_PATH,
          });
          documentBridgeInjectionPendingRef.current = true;
          setDocumentLoading(true);
          onLoadStart?.(event);
        }}
        onLoadEnd={event => {
          if (isWarmupEvent(event.nativeEvent.url) || !isCurrentRenderer()) return;
          if (!isTrustedMobileWebUrl(event.nativeEvent.url, TRUSTED_MOBILE_WEB_ORIGIN)) {
            documentBridgeInjectionPendingRef.current = false;
            return;
          }
          // Authenticated redirects can skip before-content injection on either platform.
          // iOS also emits load-end for history.replaceState. The bridge restores
          // route history, so reinjecting for those events loops and starves readiness.
          // Consume the document load before injection; only a new load-start resets it.
          setDocumentLoading(false);
          const installDocumentBridge = documentBridgeInjectionPendingRef.current;
          documentBridgeInjectionPendingRef.current = false;
          if (installDocumentBridge && (Platform.OS === 'android' || Platform.OS === 'ios')) {
            if (renderer.current.phase !== 'shell-visible') renderer.current.phase = 'loaded';
            reportRenderer('load-end');
            webViewRef.current?.injectJavaScript(`${startupTraceScript}${appearanceScript}\n${documentBridgeScript}\n${safeAreaScript}`);
          }
          onLoadEnd?.(event);
        }}
        onError={event => {
          if (isWarmupEvent(event.nativeEvent.url) || !isCurrentRenderer()) return;
          // WebKit cancellation follows redirects/navigation and is not document failure.
          if (Platform.OS === 'ios' && event.nativeEvent.code === -999) return;
          reportRenderer('document-error', { code: event.nativeEvent.code });
          recoveryRef.current?.cancelProbe();
          const code = event.nativeEvent.code;
          const transient = Platform.OS === 'ios' ? [-1001, -1004, -1005].includes(code) : [-6, -7, -8].includes(code);
          if (!transient || !recoverStartupDocument(event.nativeEvent.url)) setWebViewFailed(true);
          onError?.(event);
        }}
        onHttpError={event => {
          if (isPrewarming || !isCurrentRenderer() || !isMobileWebViewDocumentHttpError(event.nativeEvent.url, documentUrlRef.current)) {
            return;
          }
          const status = event.nativeEvent.statusCode;
          reportRenderer('document-http-error', { status });
          recoveryRef.current?.cancelProbe();
          documentRetryBlocked.current = !(status >= 500 || [408, 425, 429].includes(status));
          if (documentRetryBlocked.current || !recoverStartupDocument(event.nativeEvent.url, true)) setWebViewFailed(true);
          onHttpError?.(event);
        }}
      />
      {/* The loaded document owns loading presentation. Native controls are only
          a fallback when the document fails or never presents its shared shell. */}
      {recoveryContent ? (
        <View pointerEvents="auto" style={[styles.mobileWebShellLoadingOverlay, { backgroundColor: palette.canvas }]}>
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
