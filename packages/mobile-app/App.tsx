import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  Keyboard,
  StatusBar as NativeStatusBar,
  Platform,
  SafeAreaView,
  ScrollView,
  View,
} from 'react-native';
import type WebView from 'react-native-webview';

import {
  arrayBufferToBase64,
  deriveAESKey,
  deriveECDHPublicKeyBase64,
  generateECDHKeyPair,
  generateEd25519KeyPair,
  generateNonce,
  signRaw as signRawWithKey,
  signRequest as signRequestWithKey,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { RuntimeApiEndpoint, createRuntimeApiClient } from '@aglit-ai/types';
import { useFonts } from 'expo-font';
import { useKeepAwake } from 'expo-keep-awake';
import { LinearGradient } from 'expo-linear-gradient';
import * as Linking from 'expo-linking';
import * as SecureStore from 'expo-secure-store';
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
  ACTIVE_REMOTE_DEVICE_STORAGE_KEY,
  APP_VERSION,
  CLIENT_INSTANCE_STORAGE_KEY,
  DEFAULT_CHAT_LANDING_AGLIT_ID,
  DESKTOP_BODY_FONT_FAMILY,
  DESKTOP_TITLE_FONT_FAMILY,
  ENCRYPTION_KEYS_STORAGE_KEY,
  OrientationLockModule,
  PUSH_TOKEN_STORAGE_KEY,
  REMOTE_SESSION_ID_STORAGE_KEY,
  REMOTE_SESSION_MAP_STORAGE_KEY,
  REMOTE_SESSION_TOKEN_STORAGE_KEY,
  ROOT_AGENT_ID,
  SIGNING_KEYS_STORAGE_KEY,
  SharedKeychainModule,
  inferSigningAlgorithm,
} from './config/mobileAppConstants';
import {
  ANDROID_GA_MEASUREMENT_ID,
  API_BASE_URL,
  IOS_GA_MEASUREMENT_ID,
  REMOTE_SURFACE_HOST_URL,
  WEB_GA_MEASUREMENT_ID,
  resolveRemoteAccessApiUrlForDevice,
} from './config/mobileRuntimeConfig';
import { fetchWithRetry } from './hooks/core/fetchWithRetry';
import { useAuthSession } from './hooks/core/useAuthSession';
import { useLoginPageState } from './hooks/pages/useLoginPageState';
import { useAnywhereAccessRuntimeState } from './hooks/useAnywhereAccessRuntimeState';
import { useMobileChatWebViewBridge } from './hooks/useMobileChatWebViewBridge';
import { useMobileRemoteDevices } from './hooks/useMobileRemoteDevices';
import { buildMobileWebViewBridgeScript } from './hooks/useMobileWebViewBridgeScript';
import { usePushNotifications } from './hooks/usePushNotifications';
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
import { injectMobileWebViewBridgeRepair } from './utils/mobileWebViewBridgeRepair';

const MOBILE_KEEP_AWAKE_TAG = 'aglit-mobile-app-keep-awake';
const SHOW_WEBVIEW_DEBUG_OVERLAY = process.env.EXPO_PUBLIC_MOBILE_WEBVIEW_DEBUG_OVERLAY === '1';
const remoteRuntimeClient = createRuntimeApiClient({
  baseUrl: REMOTE_SURFACE_HOST_URL,
  context: 'remote',
});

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

function normalizeMobileWebWorkspaceId(workspaceId: string | null | undefined): string | null {
  const trimmed = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  if (!trimmed) {
    return null;
  }
  if (trimmed === DEFAULT_CHAT_LANDING_AGLIT_ID || trimmed === 'default') {
    return null;
  }
  return trimmed;
}

function parseScopedMobileChatUrl(url: string): { deviceId: string; workspaceId: string } | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'aglit-ai:' || parsed.hostname !== 'devices') {
      return null;
    }
    const pathParts = parsed.pathname.split('/').filter(Boolean);
    if (pathParts.length < 4 || pathParts[1] !== 'workspaces' || pathParts[3] !== 'chats') {
      return null;
    }
    const deviceId = pathParts[0]?.trim();
    const workspaceId = pathParts[2]?.trim();
    return deviceId && workspaceId ? { deviceId, workspaceId } : null;
  } catch {
    return null;
  }
}

function buildMobileWebSessionSyncSource(params: {
  targetUrl: string;
  publicSessionId: string | null | undefined;
  csrfToken: string | null | undefined;
  accessToken?: string | null;
  refreshToken?: string | null;
  accessTokenExpiresAt?: number | string | null;
}): { uri: string; method: 'POST'; headers: Record<string, string>; body: string } | null {
  const sessionId = typeof params.publicSessionId === 'string' ? params.publicSessionId.trim() : '';
  const csrfToken = typeof params.csrfToken === 'string' ? params.csrfToken.trim() : '';
  if (!sessionId || !csrfToken) {
    return null;
  }

  const body = new URLSearchParams();
  body.set('sessionId', sessionId);
  body.set('csrfToken', csrfToken);
  body.set('redirectTo', params.targetUrl);
  const accessToken = typeof params.accessToken === 'string' ? params.accessToken.trim() : '';
  if (accessToken) {
    body.set('accessToken', accessToken.startsWith('Bearer ') ? accessToken.slice(7) : accessToken);
  }
  const refreshToken = typeof params.refreshToken === 'string' ? params.refreshToken.trim() : '';
  if (refreshToken) {
    body.set('refreshToken', refreshToken);
  }
  const accessTokenExpiresAt =
    typeof params.accessTokenExpiresAt === 'number'
      ? new Date(params.accessTokenExpiresAt).toISOString()
      : typeof params.accessTokenExpiresAt === 'string'
        ? params.accessTokenExpiresAt.trim()
        : '';
  if (accessTokenExpiresAt) {
    body.set('accessTokenExpiresAt', accessTokenExpiresAt);
  }

  return {
    uri: `${REMOTE_SURFACE_HOST_URL.replace(/\/+$/, '')}/remote-access/api/session/sync`,
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: REMOTE_SURFACE_HOST_URL.replace(/\/+$/, ''),
      'X-Aglit-Mobile-Client': '1',
    },
    body: body.toString(),
  };
}

async function requestRemoteAuthenticate(
  targetDeviceId: string | null,
  targetWorkspaceId: string | null,
  options: {
    headers?: Record<string, string>;
    body?: unknown;
    credentials?: 'omit' | 'same-origin' | 'include';
  }
): Promise<Response> {
  return fetch(
    remoteRuntimeClient.url(
      RuntimeApiEndpoint.AUTHENTICATE,
      {},
      {
        query: {
          ...(targetDeviceId ? { deviceId: targetDeviceId } : {}),
          ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
        },
      }
    ),
    {
      method: 'POST',
      headers: {
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers ?? {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      credentials: options.credentials ?? 'include',
    }
  );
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
  const setSelectedWorkspaceId = useMobileRemoteSelectionStore(
    state => state.setSelectedWorkspaceId
  );
  const activeRemoteDeviceIdRef = useRef<string | null>(null);
  const lastAppliedScopedChatRouteRef = useRef<string | null>(null);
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
  const [webViewDebugLabel, setWebViewDebugLabel] = useState<string | null>(null);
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

  usePushNotifications({
    hasSession,
    userEmail,
    accessTokenVersion,
    accessTokenRef,
    encryptionKeysRef,
    pushTokenStorageKey: PUSH_TOKEN_STORAGE_KEY,
    encryptionKeysStorageKey: ENCRYPTION_KEYS_STORAGE_KEY,
    apiBaseUrl: API_BASE_URL,
    appVersion: APP_VERSION,
    onNotificationsEnabledChange: setNotificationsEnabled,
  });

  useEffect(() => {
    activeRemoteDeviceIdRef.current = activeRemoteDeviceId;
  }, [activeRemoteDeviceId]);

  useEffect(() => {
    const openScopedChatUrl = (url: string | null | undefined) => {
      const target = typeof url === 'string' ? parseScopedMobileChatUrl(url) : null;
      if (!target) {
        return;
      }
      const remoteSession = remoteSessionByDeviceRef.current[target.deviceId];
      const routeKey = [target.deviceId, target.workspaceId].join('|');
      const isAlreadySelected =
        activeRemoteDeviceIdRef.current === target.deviceId &&
        selectedWorkspaceId === target.workspaceId;
      if (isAlreadySelected && lastAppliedScopedChatRouteRef.current === routeKey) {
        return;
      }
      lastAppliedScopedChatRouteRef.current = routeKey;
      activeRemoteDeviceIdRef.current = target.deviceId;
      setActiveRemoteDeviceId(target.deviceId);
      setSelectedWorkspaceId(target.workspaceId);
      void SecureStore.setItemAsync(ACTIVE_REMOTE_DEVICE_STORAGE_KEY, target.deviceId).catch(
        () => {}
      );

      if (remoteSession?.sessionId && remoteSession.sessionToken) {
        remoteSessionIdRef.current = remoteSession.sessionId;
        remoteSessionTokenRef.current = remoteSession.sessionToken;
        void SecureStore.setItemAsync(REMOTE_SESSION_ID_STORAGE_KEY, remoteSession.sessionId).catch(
          () => {}
        );
        void SecureStore.setItemAsync(
          REMOTE_SESSION_TOKEN_STORAGE_KEY,
          remoteSession.sessionToken
        ).catch(() => {});

        const serverPublicKey =
          typeof remoteSession.serverPublicKey === 'string' &&
          remoteSession.serverPublicKey.trim().length > 0
            ? remoteSession.serverPublicKey.trim()
            : null;
        const currentEncryptionKeys = encryptionKeysRef.current;
        if (serverPublicKey && currentEncryptionKeys?.privateKeyBase64) {
          encryptionKeysRef.current = {
            ...currentEncryptionKeys,
            serverPublicKeyBase64: serverPublicKey,
          };
          try {
            derivedAesKeyRef.current = deriveAESKey(
              currentEncryptionKeys.privateKeyBase64,
              serverPublicKey
            );
            void SecureStore.setItemAsync(
              ENCRYPTION_KEYS_STORAGE_KEY,
              JSON.stringify(encryptionKeysRef.current)
            ).catch(() => {});
          } catch (error) {
            derivedAesKeyRef.current = null;
            console.warn('[DeepLink] Failed to derive scoped route AES key', error);
          }
        }
      }
      console.log('[DeepLink] Selected scoped mobile chat route', target);
    };

    const subscription = Linking.addEventListener('url', event => {
      openScopedChatUrl(event.url);
    });

    void Linking.getInitialURL()
      .then(openScopedChatUrl)
      .catch(() => {});

    return () => {
      subscription.remove();
    };
  }, [
    deriveAESKey,
    derivedAesKeyRef,
    encryptionKeysRef,
    remoteSessionByDeviceRef,
    remoteSessionIdRef,
    remoteSessionTokenRef,
    selectedWorkspaceId,
    setActiveRemoteDeviceId,
    setSelectedWorkspaceId,
  ]);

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
          `aglit_public_chat_session=${encodeURIComponent(sessionId)}`,
          `aglit_csrf_token=${encodeURIComponent(csrfToken)}`,
        ].join('; '),
        'x-aglit-public-chat-session': sessionId,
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

  const mobileWebChatDeviceId = pickStoredDeviceId(
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    remoteSessionByDevice
  );
  const selectedMobileWebChatWorkspaceId = normalizeMobileWebWorkspaceId(selectedWorkspaceId);
  const mobileWebChatWorkspaceId = selectedMobileWebChatWorkspaceId;
  const mobileWebRouteAgentId = selectedMobileWebChatWorkspaceId ? '' : ROOT_AGENT_ID;
  const shouldShowNativeLogin = !hasSession;
  useEffect(() => {
    if (Platform.OS !== 'ios') {
      return;
    }

    const shouldHideStatusBar = !shouldShowNativeLogin;
    const applyStatusBarState = () => {
      NativeStatusBar.setHidden(shouldHideStatusBar, 'none');
      NativeStatusBar.setBarStyle(shouldShowNativeLogin ? 'dark-content' : 'light-content', true);
    };

    applyStatusBarState();
    const keyboardShowSubscription = Keyboard.addListener('keyboardDidShow', applyStatusBarState);
    const keyboardHideSubscription = Keyboard.addListener('keyboardDidHide', applyStatusBarState);

    return () => {
      keyboardShowSubscription.remove();
      keyboardHideSubscription.remove();
    };
  }, [shouldShowNativeLogin]);

  useEffect(() => {
    if (!shouldShowNativeLogin) {
      return;
    }
    void OrientationLockModule?.lockPortrait?.().catch(error => {
      console.warn('[mobile orientation] Failed to reset portrait for login', error);
    });
  }, [shouldShowNativeLogin]);

  const mobileWebChatTarget = useMemo<ActiveChatTarget | null>(() => {
    if (!hasSession || !mobileWebChatDeviceId) {
      return null;
    }
    return {
      agentId: mobileWebRouteAgentId,
      title: 'Chat',
      deviceId: mobileWebChatDeviceId,
      workspaceId: mobileWebChatWorkspaceId ?? undefined,
      surface: 'chat',
    };
  }, [hasSession, mobileWebChatDeviceId, mobileWebChatWorkspaceId, mobileWebRouteAgentId]);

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
    mountedChatTarget: mobileWebChatTarget,
    accessTokenVersion,
    chatWebViewRef,
    clientInstanceIdRef,
    hadValidSessionRef,
    remoteSessionByDeviceRef,
    setRemoteSessionByDevice,
    activeRemoteDeviceIdRef,
    setActiveRemoteDeviceId,
    setSelectedWorkspaceId,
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
    { enabled: shouldShowNativeLogin }
  );

  const persistRemoteSessionMap = useCallback(
    (nextMap: Record<string, RemoteSessionRecord>) => {
      remoteSessionByDeviceRef.current = nextMap;
      setRemoteSessionByDevice(nextMap);
      void SecureStore.setItemAsync(REMOTE_SESSION_MAP_STORAGE_KEY, JSON.stringify(nextMap)).catch(
        error => console.warn('[mobile-web-shell] Failed to persist remote session map', error)
      );
    },
    [remoteSessionByDeviceRef, setRemoteSessionByDevice]
  );

  const applyRemoteSessionForDevice = useCallback(
    (
      deviceId: string | null,
      session?: { sessionId: string; sessionToken: string; serverPublicKey: string } | null,
      options?: { reloadWebView?: boolean }
    ) => {
      if (!deviceId) {
        activeRemoteDeviceIdRef.current = null;
        setActiveRemoteDeviceId(null);
        void SecureStore.deleteItemAsync(ACTIVE_REMOTE_DEVICE_STORAGE_KEY).catch(() => {});
        return;
      }

      activeRemoteDeviceIdRef.current = deviceId;
      setActiveRemoteDeviceId(deviceId);
      void SecureStore.setItemAsync(ACTIVE_REMOTE_DEVICE_STORAGE_KEY, deviceId).catch(() => {});

      if (!session) {
        if (options?.reloadWebView === true) {
          setWebViewReloadKey(value => value + 1);
        }
        return;
      }

      remoteSessionIdRef.current = session.sessionId;
      remoteSessionTokenRef.current = session.sessionToken;

      void SecureStore.setItemAsync(REMOTE_SESSION_ID_STORAGE_KEY, session.sessionId).catch(
        () => {}
      );
      void SecureStore.setItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY, session.sessionToken).catch(
        () => {}
      );

      const currentEncryptionKeys = encryptionKeysRef.current;
      const privateKeyBase64 =
        typeof currentEncryptionKeys?.privateKeyBase64 === 'string'
          ? currentEncryptionKeys.privateKeyBase64
          : null;
      if (currentEncryptionKeys && privateKeyBase64) {
        const nextEncryptionKeys = {
          ...currentEncryptionKeys,
          serverPublicKeyBase64: session.serverPublicKey,
        };
        encryptionKeysRef.current = nextEncryptionKeys;
        try {
          derivedAesKeyRef.current = deriveAESKey(privateKeyBase64, session.serverPublicKey);
          void SecureStore.setItemAsync(
            ENCRYPTION_KEYS_STORAGE_KEY,
            JSON.stringify(nextEncryptionKeys)
          ).catch(() => {});
        } catch (error) {
          derivedAesKeyRef.current = null;
          console.warn('[mobile-web-shell] Failed to derive repaired remote AES key', {
            deviceId,
            error,
          });
        }
      }

      if (options?.reloadWebView === true) {
        setRemoteSessionCookieResetKey(value => value + 1);
        setWebViewReloadKey(value => value + 1);
      } else {
        injectMobileWebViewBridgeRepair(chatWebViewRef, 'mobile-web-shell-remote-session-applied');
      }
    },
    [
      activeRemoteDeviceIdRef,
      chatWebViewRef,
      deriveAESKey,
      derivedAesKeyRef,
      encryptionKeysRef,
      remoteSessionIdRef,
      remoteSessionTokenRef,
      setActiveRemoteDeviceId,
      setRemoteSessionCookieResetKey,
      setWebViewReloadKey,
    ]
  );

  const { remoteDevices, remoteDevicesLoading } = useMobileRemoteDevices({
    hasSession,
    remoteAuthBootstrapReady,
    refreshKey: accessTokenVersion,
    apiBaseUrl: API_BASE_URL,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    activeRemoteDeviceIdRef,
    remoteSessionByDeviceRef,
    persistRemoteSessionMap,
    applyRemoteSessionForDevice,
    setWebViewReloadKey,
  });

  const inferredManagedWorkspaceId = useMemo(() => {
    if (selectedMobileWebChatWorkspaceId || !mobileWebChatDeviceId) {
      return null;
    }
    const activeDevice = remoteDevices.find(device => device.deviceId === mobileWebChatDeviceId);
    return activeDevice?.managedWorkspaces?.[0]?.workspaceId?.trim() || null;
  }, [mobileWebChatDeviceId, remoteDevices, selectedMobileWebChatWorkspaceId]);
  const effectiveMobileWebChatWorkspaceId =
    selectedMobileWebChatWorkspaceId ?? inferredManagedWorkspaceId;
  const isWaitingForManagedWorkspaceSelection =
    hasSession &&
    Boolean(mobileWebChatDeviceId) &&
    !selectedMobileWebChatWorkspaceId &&
    !effectiveMobileWebChatWorkspaceId &&
    remoteDevicesLoading;
  const effectiveMobileWebRouteAgentId = effectiveMobileWebChatWorkspaceId ? '' : ROOT_AGENT_ID;
  const effectiveMobileWebChatTarget = useMemo<ActiveChatTarget | null>(() => {
    if (!hasSession || !mobileWebChatDeviceId || isWaitingForManagedWorkspaceSelection) {
      return null;
    }
    return {
      agentId: effectiveMobileWebRouteAgentId,
      title: 'Chat',
      deviceId: mobileWebChatDeviceId,
      workspaceId: effectiveMobileWebChatWorkspaceId ?? undefined,
      surface: 'chat',
    };
  }, [
    effectiveMobileWebChatWorkspaceId,
    effectiveMobileWebRouteAgentId,
    hasSession,
    isWaitingForManagedWorkspaceSelection,
    mobileWebChatDeviceId,
  ]);
  const mobileWebChatSource = useMemo(() => {
    if (!hasSession || !mobileWebChatDeviceId || isWaitingForManagedWorkspaceSelection) {
      return null;
    }
    const uri = buildMobileRemoteChatUrl(effectiveMobileWebRouteAgentId, {
      deviceId: mobileWebChatDeviceId,
      workspaceId: effectiveMobileWebChatWorkspaceId,
      cacheBust: `${APP_VERSION}-${webViewReloadKey}`,
    });
    const sessionSyncSource = buildMobileWebSessionSyncSource({
      targetUrl: uri,
      publicSessionId: publicSessionIdRef.current,
      csrfToken: csrfTokenRef.current,
      accessToken: accessTokenRef.current,
      refreshToken: refreshTokenRef.current,
      accessTokenExpiresAt: accessExpiryRef.current,
    });
    if (sessionSyncSource) {
      return sessionSyncSource;
    }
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
    effectiveMobileWebChatWorkspaceId,
    effectiveMobileWebRouteAgentId,
    hasSession,
    isWaitingForManagedWorkspaceSelection,
    mobileWebChatDeviceId,
    webViewReloadKey,
  ]);
  useEffect(() => {
    if (!SHOW_WEBVIEW_DEBUG_OVERLAY) {
      return;
    }
    if (mobileWebChatSource?.uri) {
      setWebViewDebugLabel(`Loading ${mobileWebChatSource.uri}`);
    } else {
      setWebViewDebugLabel(null);
    }
  }, [mobileWebChatSource?.uri]);
  const mobileWebChatStableTargetKey = useMemo(() => {
    if (!hasSession || !mobileWebChatDeviceId || isWaitingForManagedWorkspaceSelection) {
      return null;
    }
    return buildMobileRemoteChatUrl(effectiveMobileWebRouteAgentId, {
      deviceId: mobileWebChatDeviceId,
      workspaceId: effectiveMobileWebChatWorkspaceId,
    });
  }, [
    effectiveMobileWebChatWorkspaceId,
    effectiveMobileWebRouteAgentId,
    hasSession,
    isWaitingForManagedWorkspaceSelection,
    mobileWebChatDeviceId,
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
        renderedChatTarget: effectiveMobileWebChatTarget,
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
      effectiveMobileWebChatTarget,
      mobileWebChatDeviceId,
      mobileWebRemoteApiBaseUrl,
      mobileWebRemoteSession,
      remoteSessionCookieResetKey,
      userEmail,
    ]
  );

  const repairMobileWebRemoteSessionAuth = useCallback(
    async (reason?: string): Promise<boolean> => {
      const deviceId = mobileWebChatDeviceId?.trim() || activeRemoteDeviceIdRef.current?.trim();
      if (!deviceId) {
        console.warn('[mobile-web-shell] Cannot repair remote session without a device id', {
          reason,
        });
        return false;
      }

      const workspaceId = effectiveMobileWebChatWorkspaceId;
      const existingSession = remoteSessionByDeviceRef.current[deviceId];
      const existingSigningKeys = signingKeysRef.current;
      let existingEncryptionKeys = encryptionKeysRef.current;
      if (existingEncryptionKeys?.privateKeyBase64 && !existingEncryptionKeys.publicKeyBase64) {
        try {
          existingEncryptionKeys = {
            ...existingEncryptionKeys,
            publicKeyBase64: deriveECDHPublicKeyBase64(existingEncryptionKeys.privateKeyBase64),
          };
          encryptionKeysRef.current = existingEncryptionKeys;
          void SecureStore.setItemAsync(
            ENCRYPTION_KEYS_STORAGE_KEY,
            JSON.stringify(existingEncryptionKeys)
          ).catch(() => {});
        } catch (error) {
          console.warn('[mobile-web-shell] Failed to recover encryption public key', {
            deviceId,
            reason,
            error,
          });
        }
      }

      const inferredAlgorithm = existingSigningKeys?.publicKeyBase64
        ? inferSigningAlgorithm(existingSigningKeys.publicKeyBase64)
        : undefined;
      const reusableSigningKeys =
        existingSigningKeys?.privateKeyBase64 && existingSigningKeys?.publicKeyBase64
          ? existingSigningKeys
          : null;
      const reusableEncryptionKeys =
        existingEncryptionKeys?.privateKeyBase64 && existingEncryptionKeys?.publicKeyBase64
          ? existingEncryptionKeys
          : null;
      const canReuseKeys = Boolean(reusableSigningKeys && reusableEncryptionKeys);
      const signingKeys = reusableSigningKeys ?? generateEd25519KeyPair();
      const signingKeyAlgorithm = canReuseKeys
        ? (existingSigningKeys?.algorithm ?? inferredAlgorithm ?? 'Ed25519')
        : 'Ed25519';
      const encryptionKeys = reusableEncryptionKeys ?? generateECDHKeyPair();
      const clientInstanceId =
        clientInstanceIdRef.current && clientInstanceIdRef.current.trim().length > 0
          ? clientInstanceIdRef.current.trim()
          : generateNonce();
      clientInstanceIdRef.current = clientInstanceId;
      void SecureStore.setItemAsync(CLIENT_INSTANCE_STORAGE_KEY, clientInstanceId).catch(() => {});

      const body = {
        deviceLabel: 'Mobile Device',
        clientInstanceId,
        signingPublicKey: signingKeys.publicKeyBase64,
        signingKeyAlgorithm,
        encryptionPublicKey: encryptionKeys.publicKeyBase64,
      };
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'Cache-Control': 'no-cache',
        'X-Aglit-Client-Instance': clientInstanceId,
        'X-Aglit-Device-Label': 'Mobile Device',
        ...buildAuthHeaders(),
      };
      delete headers['X-Aglit-Remote-Session'];
      delete headers['x-aglit-remote-session'];
      delete headers['x-aglit-request-nonce'];
      delete headers['X-Aglit-Request-Nonce'];
      delete headers['x-aglit-request-signature'];
      delete headers['X-Aglit-Request-Signature'];
      delete headers['X-Aglit-Encrypted'];
      delete headers['x-aglit-encrypted'];

      try {
        console.log('[mobile-web-shell] Repairing remote session auth', {
          deviceId,
          workspaceId,
          reason,
          hadExistingSession: Boolean(existingSession?.sessionId && existingSession?.sessionToken),
          reusingKeys: canReuseKeys,
        });
        let response = await requestRemoteAuthenticate(deviceId, workspaceId, {
          headers,
          body,
          credentials: 'include',
        });
        let payload = await response.json().catch(() => null);

        if (response.status === 401 && typeof refreshAccessTokenSafely === 'function') {
          await refreshAccessTokenSafely().catch(error => {
            console.warn('[mobile-web-shell] Public auth refresh before remote repair failed', {
              deviceId,
              error,
            });
          });
          response = await requestRemoteAuthenticate(deviceId, workspaceId, {
            headers: {
              ...headers,
              ...buildAuthHeaders(),
            },
            body,
            credentials: 'include',
          });
          payload = await response.json().catch(() => null);
        }

        if (
          !response.ok ||
          !payload?.authenticated ||
          !payload?.sessionId ||
          !payload?.sessionToken ||
          !payload?.serverEncryptionPublicKey
        ) {
          console.warn('[mobile-web-shell] Remote session repair failed', {
            deviceId,
            workspaceId,
            status: response.status,
            payloadCode: payload?.code,
            payloadReason: payload?.reason,
            payloadMessage: payload?.message,
            requiresTwoFactor: payload?.requiresTwoFactor,
          });
          return false;
        }

        const session = {
          sessionId: String(payload.sessionId),
          sessionToken: String(payload.sessionToken),
          serverPublicKey: String(payload.serverEncryptionPublicKey),
        };
        const signingPrivateKey = signingKeys.privateKeyBase64;
        const signingPublicKey = signingKeys.publicKeyBase64;
        const encryptionPrivateKey = encryptionKeys.privateKeyBase64;
        const encryptionPublicKey = encryptionKeys.publicKeyBase64;
        if (
          !signingPrivateKey ||
          !signingPublicKey ||
          !encryptionPrivateKey ||
          !encryptionPublicKey
        ) {
          console.warn('[mobile-web-shell] Remote session repair produced incomplete local keys', {
            deviceId,
            workspaceId,
            reason,
          });
          return false;
        }
        signingKeysRef.current = {
          privateKeyBase64: signingPrivateKey,
          publicKeyBase64: signingPublicKey,
          algorithm: signingKeyAlgorithm,
        };
        encryptionKeysRef.current = {
          privateKeyBase64: encryptionPrivateKey,
          publicKeyBase64: encryptionPublicKey,
          serverPublicKeyBase64: session.serverPublicKey,
        };
        derivedAesKeyRef.current = deriveAESKey(encryptionPrivateKey, session.serverPublicKey);

        await Promise.all([
          SecureStore.setItemAsync(
            SIGNING_KEYS_STORAGE_KEY,
            JSON.stringify(signingKeysRef.current)
          ),
          SecureStore.setItemAsync(
            ENCRYPTION_KEYS_STORAGE_KEY,
            JSON.stringify(encryptionKeysRef.current)
          ),
          SecureStore.setItemAsync(REMOTE_SESSION_ID_STORAGE_KEY, session.sessionId),
          SecureStore.setItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY, session.sessionToken),
        ]).catch(error =>
          console.warn('[mobile-web-shell] Failed to persist repaired remote session keys', {
            deviceId,
            error,
          })
        );
        if (SharedKeychainModule) {
          await SharedKeychainModule.storeEncryptionKey(encryptionPrivateKey).catch(error =>
            console.warn('[mobile-web-shell] Failed to persist repaired keychain material', {
              deviceId,
              error,
            })
          );
        }

        persistRemoteSessionMap({
          ...remoteSessionByDeviceRef.current,
          [deviceId]: session,
        });
        applyRemoteSessionForDevice(deviceId, session, { reloadWebView: false });
        console.log('[mobile-web-shell] Remote session repair succeeded', {
          deviceId,
          workspaceId,
          reason,
          sessionId: session.sessionId,
        });
        return true;
      } catch (error) {
        console.warn('[mobile-web-shell] Remote session repair threw', {
          deviceId,
          workspaceId,
          reason,
          error,
        });
        return false;
      }
    },
    [
      activeRemoteDeviceIdRef,
      applyRemoteSessionForDevice,
      buildAuthHeaders,
      clientInstanceIdRef,
      deriveAESKey,
      derivedAesKeyRef,
      encryptionKeysRef,
      mobileWebChatDeviceId,
      effectiveMobileWebChatWorkspaceId,
      persistRemoteSessionMap,
      refreshAccessTokenSafely,
      remoteSessionByDeviceRef,
      selectedWorkspaceId,
      signingKeysRef,
    ]
  );

  const runtime = {
    ...anywhereAccess,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    activeRemoteDeviceIdRef,
    clientInstanceIdRef,
    remoteSessionByDeviceRef,
    resetRemoteAccessCredentials: noopAsync,
    setAgentsError: noop,
    setChatsError: noop,
    setWebViewReloadKey,
    logAppEvent,
  };
  const { handleWebViewMessage } = useMobileChatWebViewBridge({
    chatWebViewRef,
    renderedChatTargetKey: mobileWebChatStableTargetKey,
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
    repairRemoteSessionAuth: repairMobileWebRemoteSessionAuth,
    setWebViewReloadKey,
    isRemoteSurface: false,
    mountedChatTarget: effectiveMobileWebChatTarget,
    setRemoteSurfaceChatOpen: noop,
    setWebViewDebugLabel: SHOW_WEBVIEW_DEBUG_OVERLAY ? setWebViewDebugLabel : undefined,
    onMobileDesktopStreamStateChange: (fullscreen: boolean) => {
      injectMobileWebViewBridgeRepair(
        chatWebViewRef,
        fullscreen ? 'mobile-desktop-stream-fullscreen' : 'mobile-desktop-stream-inline'
      );
    },
    runtime,
  });

  if (shouldShowNativeLogin) {
    return (
      <View style={styles.safeArea}>
        <StatusBar style="dark" backgroundColor="#ffffff" />
        <LinearGradient
          colors={['#ffffff', '#f8fbff', '#eef6ff']}
          locations={[0, 0.48, 1]}
          style={styles.safeArea}
        >
          <SafeAreaView
            style={[styles.safeAreaInset, styles.mobileWebShell, styles.mobileLoginShell]}
          >
            <ScrollView
              style={styles.mainScrollView}
              keyboardShouldPersistTaps="always"
              keyboardDismissMode="on-drag"
              contentContainerStyle={[styles.content, styles.unauthenticatedContent]}
            >
              <MobileLoginPage />
            </ScrollView>
          </SafeAreaView>
        </LinearGradient>
      </View>
    );
  }

  return (
    <View style={[styles.safeArea, styles.mobileWebShellDark]}>
      <StatusBar hidden style="light" backgroundColor="#020617" />
      <MobileAuthenticatedWebViewPage
        styles={styles}
        source={mobileWebChatSource}
        webViewRef={chatWebViewRef}
        bridgeScript={mobileWebBridgeScript}
        reloadKey={webViewReloadKey}
        loadingLabel={isRestoringSession || !remoteAuthBootstrapReady ? 'Opening chat' : 'Chat'}
        debugLabel={SHOW_WEBVIEW_DEBUG_OVERLAY ? webViewDebugLabel : null}
        onMessage={handleWebViewMessage}
        onLoadStart={event => {
          if (!SHOW_WEBVIEW_DEBUG_OVERLAY) {
            return;
          }
          const url = event.nativeEvent?.url ?? mobileWebChatSource?.uri ?? 'unknown-url';
          setWebViewDebugLabel(`Loading ${url}`);
        }}
        onLoadEnd={event => {
          const nativeEvent = event?.nativeEvent;
          if (SHOW_WEBVIEW_DEBUG_OVERLAY) {
            const url = nativeEvent?.url ?? mobileWebChatSource?.uri ?? 'unknown-url';
            setWebViewDebugLabel(`Loaded ${url}`);
          }
          setIsRestoringSession(false);
        }}
        onError={event => {
          const nativeEvent = event?.nativeEvent;
          console.warn('[mobile-web-shell] WebView error', nativeEvent ?? event);
          if (SHOW_WEBVIEW_DEBUG_OVERLAY) {
            setWebViewDebugLabel(
              `WebView error ${nativeEvent?.code ?? ''} ${nativeEvent?.description ?? 'unknown'} ${
                nativeEvent?.url ?? mobileWebChatSource?.uri ?? ''
              }`.trim()
            );
          }
          setIsRestoringSession(false);
        }}
        onHttpError={event => {
          const nativeEvent = event?.nativeEvent;
          console.warn('[mobile-web-shell] WebView HTTP error', nativeEvent ?? event);
          if (SHOW_WEBVIEW_DEBUG_OVERLAY) {
            setWebViewDebugLabel(
              `HTTP ${nativeEvent?.statusCode ?? 'error'} ${
                nativeEvent?.description ?? nativeEvent?.url ?? mobileWebChatSource?.uri ?? ''
              }`.trim()
            );
          }
          setIsRestoringSession(false);
        }}
      />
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
