import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform, SafeAreaView, ScrollView, View } from 'react-native';
import type WebView from 'react-native-webview';

import {
  arrayBufferToBase64,
  deriveAESKey,
  generateNonce,
  signRaw as signRawWithKey,
  signRequest as signRequestWithKey,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { useFonts } from 'expo-font';
import { useKeepAwake } from 'expo-keep-awake';
import * as Linking from 'expo-linking';
import { StatusBar } from 'expo-status-bar';

import { type MobileAnalyticsParams, initMobileAnalytics, trackMobileEvent } from './analytics';
import {
  type PendingFacebookBrowserOAuthState,
  type PendingGoogleBrowserOAuthState,
  type PendingXOAuthRequest,
} from './auth/mobileOAuth';
import { MobileAuthenticatedWebViewPage } from './components/pages/MobileAuthenticatedWebViewPage';
import { MobileLoginPage } from './components/pages/MobileLoginPage';
import {
  APP_VERSION,
  DESKTOP_BODY_FONT_FAMILY,
  DESKTOP_TITLE_FONT_FAMILY,
  ROOT_AGENT_ID,
  SharedKeychainModule,
  inferSigningAlgorithm,
} from './config/mobileAppConstants';
import {
  ANDROID_GA_MEASUREMENT_ID,
  API_BASE_URL,
  IOS_GA_MEASUREMENT_ID,
  WEB_GA_MEASUREMENT_ID,
  getMobileWebAppUrl,
  resolveRemoteAccessApiUrlForDevice,
} from './config/mobileRuntimeConfig';
import { fetchWithRetry } from './hooks/core/fetchWithRetry';
import { useAuthSession } from './hooks/core/useAuthSession';
import { useLoginPageState } from './hooks/pages/useLoginPageState';
import { useAnywhereAccessRuntimeState } from './hooks/useAnywhereAccessRuntimeState';
import { useMobileChatWebViewBridge } from './hooks/useMobileChatWebViewBridge';
import { buildMobileWebViewBridgeScript } from './hooks/useMobileWebViewBridgeScript';
import { parseCompositeAgentId } from './lib/mobileAppHelpers';
import { toAbsoluteUrl } from './lib/mobilePreviewHelpers';
import { buildMobileRemoteChatUrl } from './lib/mobileRemoteRoutes';
import { normalizeAgentIdForMatch } from './links/mobileWebNavigation';
import {
  requestCameraPermission,
  requestMicrophonePermission,
} from './notifications/mobilePushRegistration';
import type { RemoteSessionRecord } from './remote-access/deviceSessionSelection';
import { useMobileRemoteAuthStore } from './stores/mobile-remote-auth-store';
import { useMobileRemoteSelectionStore } from './stores/mobile-remote-selection-store';
import { mobileAppStyles as styles } from './styles/mobileAppStyles';
import type { ActiveChatTarget } from './types/mobileApp';

const MOBILE_KEEP_AWAKE_TAG = 'aglit-mobile-app-keep-awake';

const noop = () => {};
const noopAsync = async () => {};

function MobileKeepAwake(): null {
  useKeepAwake(MOBILE_KEEP_AWAKE_TAG);
  return null;
}

function pickStoredDeviceId(
  selectedDeviceId: string | null | undefined,
  selectedDeviceIdRef: MutableRefObject<string | null>,
  remoteSessions: Record<string, RemoteSessionRecord>
): string | null {
  const candidates = [
    selectedDeviceId,
    selectedDeviceIdRef.current,
    ...Object.entries(remoteSessions)
      .filter(([, session]) => Boolean(session?.sessionId || session?.sessionToken))
      .map(([deviceId]) => deviceId),
  ];
  for (const candidate of candidates) {
    const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return null;
}

function AppContent(): React.JSX.Element {
  const accessTokenRef = useRef<string | null>(null);
  const refreshTokenRef = useRef<string | null>(null);
  const accessExpiryRef = useRef<number | null>(null);
  const publicSessionIdRef = useRef<string | null>(null);
  const csrfTokenRef = useRef<string | null>(null);
  const refreshTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const refreshAccessTokenRef = useRef<(() => Promise<void>) | null>(null);
  const oauthProviderRef = useRef<'google' | 'apple' | 'x' | 'facebook' | 'email'>('google');
  const pendingChatTargetRef = useRef<ActiveChatTarget | null>(null);
  const chatWebViewRef = useRef<WebView | null>(null);
  const clientInstanceIdRef = useRef<string | null>(null);
  const remoteSessionTokenRef = useRef<string | null>(null);
  const remoteSessionIdRef = useRef<string | null>(null);
  const signingKeysRef = useRef<{
    privateKeyBase64?: string;
    publicKeyBase64?: string;
    algorithm?: 'Ed25519' | 'RSA-SHA256';
  } | null>(null);
  const encryptionKeysRef = useRef<{
    privateKeyBase64?: string;
    publicKeyBase64?: string;
    serverPublicKeyBase64?: string;
  } | null>(null);
  const derivedAesKeyRef = useRef<Uint8Array | null>(null);
  const hadValidSessionRef = useRef(false);
  const remoteSessionByDeviceRef = useRef<Record<string, RemoteSessionRecord>>({});
  const activeRemoteDeviceId = useMobileRemoteSelectionStore(state => state.selectedDeviceId);
  const setActiveRemoteDeviceId = useMobileRemoteSelectionStore(state => state.setSelectedDeviceId);
  const selectedWorkspaceId = useMobileRemoteSelectionStore(state => state.selectedWorkspaceId);
  const activeRemoteDeviceIdRef = useRef<string | null>(null);
  const webViewAuthVersionRef = useRef(0);
  const webViewUserEmailRef = useRef<string | null>(null);
  const finalizeWithAuthorizationCodeRef = useRef<
    ((params: { authorizationCode: string; codeVerifier: string }) => Promise<void>) | null
  >(null);
  const finalizeWithFacebookAuthorizationCodeRef = useRef<
    ((params: { authorizationCode: string; codeVerifier: string }) => Promise<void>) | null
  >(null);
  const finalizeWithXOAuth1Ref = useRef<
    | ((params: {
        oauthToken: string;
        oauthVerifier: string;
        oauthTokenSecret: string;
      }) => Promise<void>)
    | null
  >(null);
  const finalizeWithXAuthorizationCodeRef = useRef<
    ((params: { authorizationCode: string; codeVerifier: string }) => Promise<void>) | null
  >(null);
  const pendingGoogleBrowserOAuthStateRef = useRef<PendingGoogleBrowserOAuthState | null>(null);
  const pendingFacebookBrowserOAuthStateRef = useRef<PendingFacebookBrowserOAuthState | null>(null);
  const pendingXOAuthRequestRef = useRef<PendingXOAuthRequest | null>(null);
  const hasUserSelectedWorkspaceRef = useRef(false);

  const [accessTokenVersion, setAccessTokenVersion] = useState(0);
  const [hasSession, setHasSession] = useState(false);
  const [isRestoringSession, setIsRestoringSession] = useState(false);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isAppleAuthAvailable, setIsAppleAuthAvailable] = useState(false);
  const [remoteSessionByDevice, setRemoteSessionByDevice] = useState<
    Record<string, RemoteSessionRecord>
  >({});
  const [webViewReloadKey, setWebViewReloadKey] = useState(0);
  const [remoteSessionCookieResetKey, setRemoteSessionCookieResetKey] = useState(0);
  const [, setAppLifecycleState] = useState(AppState.currentState);
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);

  const remoteAuthBootstrapReady = useMobileRemoteAuthStore(
    state => state.remoteAuthBootstrapReady
  );
  const setRemoteAuthBootstrapReady = useMobileRemoteAuthStore(
    state => state.setRemoteAuthBootstrapReady
  );
  const anywhereAccess = useAnywhereAccessRuntimeState();

  const logAppEvent = useCallback(
    (eventName: string, params?: MobileAnalyticsParams) => {
      void trackMobileEvent(eventName, {
        app_version: APP_VERSION,
        analytics_platform: Platform.OS,
        has_session: hasSession,
        ...(params ?? {}),
      });
    },
    [hasSession]
  );

  useEffect(() => {
    activeRemoteDeviceIdRef.current = activeRemoteDeviceId;
  }, [activeRemoteDeviceId]);

  useEffect(() => {
    void initMobileAnalytics({
      app_version: APP_VERSION,
      analytics_platform: Platform.OS,
    });
    void trackMobileEvent('mobile_app_opened', {
      app_version: APP_VERSION,
      analytics_platform: Platform.OS,
    });
  }, []);

  const buildAuthHeaders = useCallback((): Record<string, string> => {
    const sessionId = publicSessionIdRef.current;
    const csrfToken = csrfTokenRef.current;
    if (sessionId && csrfToken) {
      return {
        Cookie: [
          `aglit_session_id=${encodeURIComponent(sessionId)}`,
          `aglit_csrf_token=${encodeURIComponent(csrfToken)}`,
        ].join('; '),
        'X-AGLIT-CSRF': csrfToken,
      };
    }

    const token = accessTokenRef.current;
    if (token) {
      const bearerToken = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      return {
        Authorization: bearerToken,
        'X-Aglit-Authorization': bearerToken,
      };
    }

    return {};
  }, []);

  const refreshAccessTokenSafely = useCallback(async () => {
    const refreshFn = refreshAccessTokenRef.current;
    if (!refreshFn) {
      return;
    }
    if (!refreshInFlightRef.current) {
      refreshInFlightRef.current = Promise.resolve(refreshFn()).finally(() => {
        refreshInFlightRef.current = null;
      });
    }
    await refreshInFlightRef.current;
  }, []);

  const {
    emailAddress,
    handleSignIn,
    handleEmailAddressChange,
    handleEmailLoginDismiss,
    handleEmailLoginStart,
    handleEmailVerificationCodeChange,
    handleFacebookSignIn,
    handleAppleSignIn,
    handleRequestDemoAccess,
    handleRequestEmailCode,
    handleVerifyEmailCode,
    handleXSignIn,
    isEmailCodeSent,
    emailDebugCodeHint,
    hasRequestedDemoAccess,
    isEmailIneligible,
    isEmailLoginVisible,
    verificationCode,
  } = useAuthSession({
    accessTokenRef,
    setAccessTokenVersion,
    refreshTimeoutRef,
    refreshTokenRef,
    accessExpiryRef,
    publicSessionIdRef,
    csrfTokenRef,
    cancelPendingChatSchedule: noop,
    pendingChatTargetRef,
    refreshInFlightRef,
    setUserEmail,
    setAgentsError: noop,
    setChatsError: noop,
    setAgents: noop,
    setChats: noop,
    setTasks: noop,
    closeChatModal: noop,
    setInfoModal: noop,
    setChatLandingDraft: noop,
    hasUserSelectedWorkspaceRef,
    setAgentsPage: noop,
    setAuthError,
    setHasSession,
    setIsRestoringSession,
    setRemoteAuthBootstrapReady,
    setIsSigningIn,
    setIsAppleAuthAvailable,
    oauthProviderRef,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    sharedKeychainModule: SharedKeychainModule,
    buildAuthHeaders,
    fetchWithRetry,
    userEmail,
    refreshAccessTokenRef,
    mountedChatTarget: null,
    accessTokenVersion,
    chatWebViewRef,
    clientInstanceIdRef,
    hadValidSessionRef,
    remoteSessionByDeviceRef,
    setRemoteSessionByDevice,
    activeRemoteDeviceIdRef,
    setActiveRemoteDeviceId,
    webViewAuthVersionRef,
    webViewUserEmailRef,
    setWebViewReloadKey,
    setAppLifecycleState,
    setChatReady: noop,
    refreshAccessTokenSafely,
    finalizeWithAuthorizationCodeRef,
    finalizeWithFacebookAuthorizationCodeRef,
    finalizeWithXOAuth1Ref,
    finalizeWithXAuthorizationCodeRef,
    pendingGoogleBrowserOAuthStateRef,
    pendingFacebookBrowserOAuthStateRef,
    pendingXOAuthRequestRef,
    logAppEvent,
  });

  useLoginPageState(
    {
      authError,
      isSigningIn,
      isAppleAuthAvailable,
      onSignIn: handleSignIn,
      isEmailLoginVisible,
      isEmailCodeSent,
      emailDebugCodeHint,
      isEmailIneligible,
      hasRequestedDemoAccess,
      emailAddress,
      verificationCode,
      onShowEmailLogin: handleEmailLoginStart,
      onHideEmailLogin: handleEmailLoginDismiss,
      onEmailAddressChange: handleEmailAddressChange,
      onVerificationCodeChange: handleEmailVerificationCodeChange,
      onRequestEmailCode: () => {
        void handleRequestEmailCode();
      },
      onVerifyEmailCode: () => {
        void handleVerifyEmailCode();
      },
      onRequestDemoAccess: () => {
        void handleRequestDemoAccess();
      },
      onXSignIn: handleXSignIn,
      onFacebookSignIn: handleFacebookSignIn,
      onAppleSignIn: handleAppleSignIn,
      onOpenTerms: () => {
        void Linking.openURL('https://aglit.ai/terms');
      },
      onOpenPrivacy: () => {
        void Linking.openURL('https://aglit.ai/privacy');
      },
    },
    { enabled: !hasSession }
  );

  const mobileWebChatDeviceId = pickStoredDeviceId(
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    remoteSessionByDevice
  );
  const mobileWebChatWorkspaceId =
    typeof selectedWorkspaceId === 'string' && selectedWorkspaceId.trim().length > 0
      ? selectedWorkspaceId.trim()
      : null;
  const mobileWebChatTarget = useMemo<ActiveChatTarget | null>(() => {
    if (!hasSession || !mobileWebChatDeviceId) {
      return null;
    }
    return {
      agentId: ROOT_AGENT_ID,
      title: 'Chat',
      deviceId: mobileWebChatDeviceId,
      workspaceId: mobileWebChatWorkspaceId ?? undefined,
      surface: 'chat',
    };
  }, [hasSession, mobileWebChatDeviceId, mobileWebChatWorkspaceId]);
  const mobileWebChatSource = useMemo(() => {
    if (!hasSession) {
      return null;
    }
    const uri = mobileWebChatDeviceId
      ? buildMobileRemoteChatUrl(ROOT_AGENT_ID, {
          deviceId: mobileWebChatDeviceId,
          workspaceId: mobileWebChatWorkspaceId,
        })
      : getMobileWebAppUrl();
    return {
      uri,
      headers: {
        ...buildAuthHeaders(),
        'X-Aglit-Mobile-Client': '1',
      },
    };
  }, [
    accessTokenVersion,
    buildAuthHeaders,
    hasSession,
    mobileWebChatDeviceId,
    mobileWebChatWorkspaceId,
  ]);
  const mobileWebRemoteSession = mobileWebChatDeviceId
    ? (remoteSessionByDevice[mobileWebChatDeviceId] ??
      remoteSessionByDeviceRef.current[mobileWebChatDeviceId])
    : null;
  const mobileWebRemoteApiBaseUrl = useMemo(
    () => resolveRemoteAccessApiUrlForDevice(mobileWebChatDeviceId).replace(/\/+$/, ''),
    [mobileWebChatDeviceId]
  );
  const mobileWebBridgeScript = useMemo(
    () =>
      buildMobileWebViewBridgeScript({
        currentAccessToken: accessTokenRef.current,
        userEmail,
        publicSessionIdToRestore: publicSessionIdRef.current,
        csrfTokenToRestore: csrfTokenRef.current,
        renderedChatTarget: mobileWebChatTarget,
        surfaceMode: 'chat',
        remoteDeviceId: mobileWebChatDeviceId,
        parseCompositeAgentId,
        remoteSessionIdToRestore:
          mobileWebRemoteSession?.sessionId ?? remoteSessionIdRef.current ?? null,
        remoteSessionTokenToRestore:
          mobileWebRemoteSession?.sessionToken ?? remoteSessionTokenRef.current ?? null,
        remoteSessionCookieResetKey,
        remoteApiBaseUrl: mobileWebRemoteApiBaseUrl,
        clientInstanceIdToRestore: clientInstanceIdRef.current,
        signingKeysToRestore: signingKeysRef.current,
        encryptionKeysToRestore: encryptionKeysRef.current,
        derivedAesKeyBase64: derivedAesKeyRef.current
          ? arrayBufferToBase64(derivedAesKeyRef.current)
          : null,
        webGaMeasurementId: WEB_GA_MEASUREMENT_ID,
        iosGaMeasurementId: IOS_GA_MEASUREMENT_ID,
        androidGaMeasurementId: ANDROID_GA_MEASUREMENT_ID,
      }),
    [
      accessTokenVersion,
      mobileWebChatDeviceId,
      mobileWebChatTarget,
      mobileWebRemoteApiBaseUrl,
      mobileWebRemoteSession,
      remoteSessionCookieResetKey,
      userEmail,
    ]
  );

  const runtime = {
    ...anywhereAccess,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    resetRemoteAccessCredentials: noopAsync,
    setAgentsError: noop,
    setChatsError: noop,
    setWebViewReloadKey,
    logAppEvent,
  };
  const { handleWebViewMessage } = useMobileChatWebViewBridge({
    chatWebViewRef,
    renderedChatTargetKey: mobileWebChatSource?.uri ?? null,
    notificationsEnabled,
    sharedKeychainModule: SharedKeychainModule,
    inferSigningAlgorithm,
    deriveAESKey,
    signRawWithKey,
    signRequestWithKey,
    requestCameraPermission,
    requestMicrophonePermission,
    syncRemoteSessionMapForActiveDevice: noopAsync,
    closeChatModal: noop,
    closeCurrentView: noop,
    toAbsoluteUrl,
    setRemoteSessionCookieResetKey,
    setLoadedChatTargetKey: noop,
    setChatReady: noop,
    markChatHtmlTargetFailed: noop,
    setActiveChat: noop,
    normalizeAgentIdForMatch,
    setNotificationsEnabled,
    activeRemoteDeviceIdRef,
    remoteSessionByDeviceRef,
    buildAuthHeaders,
    repairRemoteSessionAuth: async () => false,
    setWebViewReloadKey,
    isRemoteSurface: false,
    mountedChatTarget: null,
    setRemoteSurfaceChatOpen: noop,
    runtime,
  });

  if (!hasSession) {
    return (
      <View style={styles.safeArea}>
        <StatusBar style="light" backgroundColor="#000000" />
        <SafeAreaView style={[styles.safeAreaInset, styles.mobileWebShell]}>
          <ScrollView
            style={styles.mainScrollView}
            keyboardShouldPersistTaps="always"
            keyboardDismissMode="on-drag"
            contentContainerStyle={[styles.content, styles.unauthenticatedContent]}
          >
            <MobileLoginPage />
          </ScrollView>
        </SafeAreaView>
      </View>
    );
  }

  return (
    <View style={styles.safeArea}>
      <StatusBar style="light" backgroundColor="#000000" />
      <SafeAreaView style={[styles.safeAreaInset, styles.mobileWebShell]}>
        <MobileAuthenticatedWebViewPage
          styles={styles}
          source={mobileWebChatSource}
          webViewRef={chatWebViewRef}
          bridgeScript={mobileWebBridgeScript}
          reloadKey={webViewReloadKey}
          loadingLabel={isRestoringSession || !remoteAuthBootstrapReady ? 'Opening chat' : 'Chat'}
          onMessage={handleWebViewMessage}
          onLoadEnd={() => setIsRestoringSession(false)}
          onError={event => {
            console.warn('[mobile-web-shell] WebView error', event?.nativeEvent ?? event);
            setIsRestoringSession(false);
          }}
          onHttpError={event => {
            console.warn('[mobile-web-shell] WebView HTTP error', event?.nativeEvent ?? event);
            setIsRestoringSession(false);
          }}
        />
      </SafeAreaView>
    </View>
  );
}

export default function App(): React.JSX.Element {
  const [, fontLoadError] = useFonts({
    [DESKTOP_TITLE_FONT_FAMILY]: require('./assets/fonts/Sora-Variable.ttf'),
    [DESKTOP_BODY_FONT_FAMILY]: require('./assets/fonts/Manrope-Variable.ttf'),
  });

  useEffect(() => {
    if (fontLoadError) {
      console.warn('[startup] Failed to load custom fonts; continuing with system fonts');
    }
  }, [fontLoadError]);

  return (
    <>
      {Platform.OS === 'ios' || Platform.OS === 'android' ? <MobileKeepAwake /> : null}
      <AppContent />
    </>
  );
}
