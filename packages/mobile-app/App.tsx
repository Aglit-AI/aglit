import { recordNativeComputerGates } from './on-device-computer/nativeComputerDiagnostics';
import { DEVICE_LOCAL_NAMESPACE } from './on-device-computer/nativeGuestAdmission';
import { readDevSignInIntent, saveDevSignInIntent } from './auth/devSignInIntent';
import { MOBILE_ACCOUNT_SERVER_RETURN_TO_LOGIN_KEY, readMobileAccountServer } from './config/accountServerSelection';
import { MOBILE_TERMS_URL, MOBILE_PRIVACY_URL, NATIVE_RUNTIME_UI_HOST_URL, QA_NATIVE_RUNTIME_UI_ORIGIN } from './config/mobileRuntimeConfig';
import { MobileRuntimeBootstrap } from './components/MobileRuntimeBootstrap';
import { MobileAccountServerSetup } from './components/account/MobileAccountServerSetup';
import { MobileStartupBoundary, MobileStartupStatus } from './components/MobileStartupStatus';
import { getInitialMobileLaunchURL, mobileBrowserLinkURL } from './on-device-computer/browserLinks';
import { createMobileEmployeeTool } from './on-device-computer/employeeTool';
import { BrowserAccount, browserAccountOrigin } from './on-device-computer/browserAccount';
import { createBrowserNativeSessionBridge } from './on-device-computer/browserNativeSessionBridge';
import { useMobileComputers } from './on-device-computer/useMobileComputers';
import { MobileLegalDocuments, useMobileLegalDocuments } from './components/MobileLegalDocuments';
import { createComputerDocumentBridge } from './on-device-computer/computerDocumentBridge';
import { createLocalDeviceEndpoint, type LocalDeviceRuntime } from './on-device-computer/localDeviceEndpoint';
import { TRUSTED_MOBILE_WEB_ORIGIN } from './config/mobileWebViewSecurity';
import { MobileSubscriptionGate } from './components/MobileSubscriptionGate';
// Keep native build caches reusable across JavaScript-only revisions.
import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  DeviceEventEmitter,
  AppState,
  findNodeHandle,
  type LayoutChangeEvent,
  StatusBar as NativeStatusBar,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  Share,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { PublicApiClientError } from '@aglit-ai/public-api-client';
import { cancelMobileNativeDeviceTask, listMobileNativeDeviceTasks, parseMobileNativeDeviceSettings, parseMobileNativeTaskCancel, parseMobileNativeTaskList, readMobileNativeDeviceRequest, requestMobileNativeDeviceSettings, type NativeDeviceAssetContext } from './utils/mobileNativeDeviceAssetRead';
import { executeMobileNotificationDeviceAction, parseMobileNotificationDeviceAction } from './utils/mobileNotificationDeviceAction';
import type WebView from 'react-native-webview';

import {
  arrayBufferToBase64,
  decryptPayload,
  deriveECDHPublicKeyBase64,
  deviceIdentityFingerprint,
  generateECDHKeyPair,
  generateEd25519KeyPair,
  generateNonce,
  isEncryptedEnvelope,
  prepareEncryptedRemoteSessionRequest,
  readRemoteSessionJsonResponse,
  signRequest as signRequestWithKey,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { deriveAESKey, sessionKeyReader, signRaw as signRawWithKey } from './utils/mobileSessionCrypto';
import {
  ACCOUNT_SESSION_SYNC_PATH, RuntimeApiEndpoint, createRuntimeApiClient,
  readChatSessionTarget, type ChatSessionTarget, type RuntimeApiInput,
} from '@aglit-ai/types';
import * as ExpoCrypto from 'expo-crypto';
import { useFonts } from 'expo-font';
import { deactivateKeepAwake } from 'expo-keep-awake';
import { LinearGradient } from 'expo-linear-gradient';
import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import { createPendingPhoneNotificationResponses, routeMobileNotificationResponse } from './notifications/mobileNotificationRuntime';
import * as SecureStore from 'expo-secure-store';
import { StatusBar } from 'expo-status-bar';

import { type MobileAnalyticsParams, initMobileAnalytics, trackMobileEvent } from './analytics';
import {
  type PendingFacebookBrowserOAuthState,
  type PendingGoogleBrowserOAuthState,
  type PendingXOAuthRequest,
} from './auth/mobileOAuth';
import { buildWebSessionSyncFormSource, buildWebSessionSyncPostSource } from './auth/webSessionSyncSource';
import { MOBILE_PINNED_APP_ORIGIN } from './config/mobileAppIdentity';
import { MobileAuthenticatedWebViewPage } from './components/pages/MobileAuthenticatedWebViewPage';
import { MobileAdaptiveViewport } from './components/common/MobileAdaptiveViewport';
import { MobileAppModal } from './components/common/MobileAppModal';
import { MobileSignInCodeDialog } from './components/dialogs/MobileSignInCodeDialog';
import { readMobileSignInChallenge, isOwnDeviceVerificationActive, isOwnSignInRequest, onOwnDeviceVerificationActive, type MobileSignInChallenge } from './notifications/mobileSignInChallenge';
import { MobileLoginPage } from './components/pages/MobileLoginPage';
import { MobileTeamInvitationPage, usePendingTeamInvitation } from './edition';
import type { PublicApiSchema } from '@aglit-ai/types';
import {
  ACTIVE_REMOTE_CHAT_TARGET_STORAGE_KEY,
  ACTIVE_REMOTE_DEVICE_STORAGE_KEY,
  APP_VERSION,
  CLIENT_INSTANCE_STORAGE_KEY,
  CSRF_TOKEN_STORAGE_KEY,
  DESKTOP_BODY_FONT_FAMILY,
  DESKTOP_TITLE_FONT_FAMILY,
  ENCRYPTION_KEYS_STORAGE_KEY,
  OrientationLockModule,
  PUBLIC_SESSION_ID_STORAGE_KEY,
  PUSH_TOKEN_STORAGE_KEY,
  REFRESH_TOKEN_STORAGE_KEY,
  REMOTE_SESSION_ID_STORAGE_KEY,
  REMOTE_SESSION_MAP_STORAGE_KEY,
  REMOTE_SESSION_TOKEN_STORAGE_KEY,
  SIGNING_KEYS_STORAGE_KEY,
  SharedKeychainModule,
  inferSigningAlgorithm,
} from './config/mobileAppConstants';
import {
  ANDROID_GA_MEASUREMENT_ID,
  API_BASE_URL,
  DEFAULT_ACCOUNT_SERVER_ORIGIN,
  IOS_GA_MEASUREMENT_ID,
  REMOTE_SURFACE_HOST_URL,
  WEB_GA_MEASUREMENT_ID,
  resolveRemoteAccessApiUrlForDevice,
  resolveRemoteRuntimeBaseUrlForDevice,
} from './config/mobileRuntimeConfig';
import { fetchWithRetry } from './hooks/core/fetchWithRetry';
import { type MobileAuthRefreshResult, useAuthSession } from './hooks/core/useAuthSession';
import { useLoginPageState } from './hooks/pages/useLoginPageState';
import { useAnywhereAccessRuntimeState } from './hooks/useAnywhereAccessRuntimeState';
import { useMobileChatWebViewBridge } from './hooks/useMobileChatWebViewBridge';
import { useMobileOAuthRealtimeVoice } from './hooks/useMobileOAuthRealtimeVoice';
import { useMobileRemoteDevices } from './hooks/useMobileRemoteDevices';
import { useMobileWebSessionRecovery } from './hooks/useMobileWebSessionRecovery';
import { buildMobileWebViewBridgeScript } from './hooks/useMobileWebViewBridgeScript';
import { usePushNotifications } from './hooks/usePushNotifications';
import { bootstrapVerifiedMobileDeviceSession } from './remote-access/bootstrapVerifiedMobileDeviceSession';
import type { RegisteredMobileNotificationRecipient } from './notifications/mobilePushRegistration';
import { logPushDiagnostic } from './notifications/mobilePushRegistration';
import { NotificationRecipientUpdateError, updateMobileNotificationRecipient } from './notifications/mobileNotificationRecipientEnrollment';
import { clearMobileNotificationTrust, readMobileNotificationEnvelope, reconcileMobileNotificationAccount, setVerifiedMobileNotificationTrust, verifyMobileNotificationSource } from './notifications/mobileNotificationTrust';
import { sha256 } from '@noble/hashes/sha256';
import { parseCompositeEmployeeId } from './lib/mobileAppHelpers';
import { toAbsoluteUrl } from './lib/mobilePreviewHelpers';
import { buildMobileRemoteChatPath, buildMobileRemoteChatUrl } from './lib/mobileRemoteRoutes';
import { createMobilePublicApiClient } from './lib/publicApiClient';
import { parseDeepLink } from './links/mobileDeepLinks';
import { normalizeEmployeeIdForMatch } from './links/mobileWebNavigation';
import {
  buildMobileNotificationResponseKey,
  buildMobileNotificationSessionSnapshot,
  dispatchMobileNotificationChatAction,
  prepareMobileNotificationChatRequest,
  readMobileNotificationAction,
  wasMobileNotificationReplyAccepted,
  type NotificationChatTarget,
  type VerifiedMobileNotificationData,
} from './notifications/mobileNotificationTarget';
import {
  requestCameraPermission,
  requestMicrophonePermission,
} from './notifications/mobilePushRegistration';
import type { RemoteSessionRecord } from './remote-access/deviceSessionSelection';
import { revokeMobileEnrollment } from './remote-access/revokeMobileEnrollment';
import { buildMobilePublicAuthHeaders } from './remote-access/mobilePublicAuthHeaders';
import {
  isOlderRemoteSession,
  keepNewestRemoteSessions,
  mergeMobileWebSessionMaterial,
  readMobileWebSessionSnapshot,
  readTokenIssuedAt,
  type ReplacedRemoteTokens,
} from './remote-access/mobileWebSessionSync';
import {
  isMobileWebLoginUrl,
  shouldShowNativeLoginScreen,
} from './remote-access/publicAuthRepairFallback';
import {
  bootstrapOrRepairAnywhereAccessSession,
  useAnywhereAccessStore,
} from './stores/anywhere-access-store';
import { useMobileRemoteAuthStore } from './stores/mobile-remote-auth-store';
import { useMobileRemoteSelectionStore } from './stores/mobile-remote-selection-store';
import { mobileAppStyles as styles } from './styles/mobileAppStyles';
import { useDevicePalette } from './styles/devicePalette';
import type { ActiveChatTarget } from './types/mobileApp';
import { injectSafeMobileJavaScript } from './utils/mobileInjectedJavaScript';
import { forgetMobileDeviceIdentity, readMobilePairedDevices, verifyMobileDeviceIdentity } from './utils/mobileDeviceIdentity';
import { resolveMobileLaunchTarget, serializeMobileReopenTarget, serializePhoneReopenTarget, type PhoneReopenTarget } from './utils/mobileReopenTarget';
import {
  isSessionHandoffDocument,
  matchesNotificationChatDestination,
  matchesNotificationChatScope,
  reconcileNotificationChatTargetForUrl,
} from './utils/mobileNotificationChatTarget';
import {
  type MobileEmployeeRouteTarget,
  isMobileEmployeeRouteTargetChange,
  resolveMobileEmployeeRouteEmployeeId,
} from './utils/mobileRemoteRouteChange';
import { injectMobileWebViewBridgeRepair } from './utils/mobileWebViewBridgeRepair';
import { markMobileStartup } from './utils/mobileStartupTrace';
import { isTrustedMobileWebUrl } from './utils/mobileWebViewSecurity';
import { resolveMobileWebViewReloadTarget } from './utils/mobileWebViewRuntimeRecovery';
import { createMobileVoiceRuntimeUrl } from './voice/mobileVoiceRuntimeUrl';
import { NativeComputerHostPage } from './on-device-computer/NativeComputerHostPage';
import type { NativeRuntimeDiagnostic } from './on-device-computer/localHost';
import { DEVICE_LOCAL_COMPUTER_SCOPE } from './on-device-computer/computerRegistry';
import releasePolicy from '../host-setup-shared/src/billing/release-policy.json';

const SHOW_WEBVIEW_DEBUG_OVERLAY = false;
let nativeComputerDiagnosticRemaining = 40;
const reportNativeComputerDiagnostic = __DEV__ ? (event: NativeRuntimeDiagnostic) => {
  if ((event.status < 400 && event.operationId !== 'viewer') || nativeComputerDiagnosticRemaining-- <= 0) return;
  const detail = event.error?.replace(/https?:\/\/[^\s]+/g, value => {
    try { const url = new URL(value); return url.origin + url.pathname; } catch { return '[URL]'; }
  }).slice(0, 500);
  const log = event.status >= 400 && event.status !== 410 ? console.warn : console.info;
  log('[mini-computer]', { operation: event.operationId, status: event.status, tool: event.tool, action: event.action, detail });
} : undefined;
const remoteRuntimeClient = createRuntimeApiClient({
  baseUrl: resolveRemoteRuntimeBaseUrlForDevice(null),
  context: 'remote',
});
const mobilePublicApiClient = createMobilePublicApiClient(API_BASE_URL);

const noop = () => {};
const noopAsync = async () => {};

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

type ScopedMobileChatTarget = ActiveChatTarget & { deviceId: string };
/** Set on verified data whose envelope expired; such a tap may only navigate. */
const EXPIRED_NOTIFICATION_MARKER = '__aglitNotificationExpired';
const NATIVE_REPAIR_FALLBACK_COOLDOWN_MS = 30_000;

function normalizeDurableMobileChatSessionId(value: string | null | undefined): string | undefined {
  const normalized = value?.trim();
  if (!normalized || normalized.startsWith('stream-only-')) {
    return undefined;
  }
  return normalized;
}

function persistScopedMobileChatTarget(target: ScopedMobileChatTarget, email: string | null): void {
  if (!email) return;
  const saved = serializeMobileReopenTarget(target, email);
  void (saved
    ? SecureStore.setItemAsync(ACTIVE_REMOTE_CHAT_TARGET_STORAGE_KEY, saved)
    : SecureStore.deleteItemAsync(ACTIVE_REMOTE_CHAT_TARGET_STORAGE_KEY)).catch(() => {});
}

function parseScopedMobileChatUrl(url: string): ScopedMobileChatTarget | null {
  const target = parseDeepLink(url);
  if (target?.type === 'pipeline') {
    const { deviceId, employeeId, pipelineId, runId, attemptId } = target;
    return { deviceId, employeeId, title: 'Pipeline logs', surface: 'chat', pipeline: { pipelineId, runId, attemptId } };
  }
  if (target?.type === 'task') {
    const deviceId = target.deviceId?.trim();
    if (!deviceId || !/^[A-Za-z0-9._:-]{1,200}$/.test(target.taskId)) return null;
    return { deviceId, employeeId: target.employeeId?.trim() || '', title: 'Task', surface: 'chat', task: { taskId: target.taskId } };
  }
  if (!target || (target.type !== 'start' && target.type !== 'session')) {
    return null;
  }
  const deviceId = target.deviceId?.trim();
  if (!deviceId) {
    return null;
  }
  return {
    employeeId: target.employeeId?.trim() || '',
    title: 'Chat',
    deviceId,
    surface: 'chat',
    mode: target.mode,
    ...(target.type === 'session'
      ? {
          sessionId: target.sessionId,
          audit: target.audit,
          loginToken: target.loginToken,
        }
      : {}),
  };
}

function buildMobileWebSessionSyncSource(params: {
  targetUrl: string;
  publicSessionId: string | null | undefined;
  csrfToken: string | null | undefined;
  accessToken?: string | null;
  refreshToken?: string | null;
  accessTokenExpiresAt?: number | string | null;
}): ReturnType<typeof buildWebSessionSyncFormSource> | ReturnType<typeof buildWebSessionSyncPostSource> | null {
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

  const handoffUrl = `${REMOTE_SURFACE_HOST_URL.replace(/\/+$/, '')}${ACCOUNT_SESSION_SYNC_PATH}`;
  // WKWebView can send the authenticated handoff directly. The inline form
  // adds a navigation that the interrupted-POST recovery cannot renew.
  return Platform.OS === 'ios'
    ? buildWebSessionSyncPostSource(handoffUrl, body)
    : buildWebSessionSyncFormSource(handoffUrl, body);
}

function haveSameOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
}

async function requestRemoteAuthenticate(
  targetDeviceId: string | null,
  options: {
    headers?: Record<string, string>;
    body?: unknown;
    credentials?: 'omit' | 'same-origin' | 'include';
    signal?: AbortSignal;
  }
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  const abort = () => controller.abort();
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) controller.abort();
  try {
    return await fetch(
      remoteRuntimeClient.url(
        RuntimeApiEndpoint.AUTHENTICATE,
        {},
        {
          query: {
            ...(targetDeviceId ? { deviceId: targetDeviceId } : {}),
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
        signal: controller.signal,
      }
    );
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort', abort);
  }
}

// WebView suspension does not cancel work already submitted to React Native.
// Limit this to presentation reads. Messages, decisions and task mutations
// must be allowed to finish when the user switches apps.
function watchVisibleRead(controller: AbortController) {
  if (AppState.currentState === 'background')
    throw Object.assign(new Error('View is hidden'), { status: 408 });
  return AppState.addEventListener('change', state => {
    if (state === 'background') controller.abort();
  });
}

function AppContent({ orientationViewTag }: { orientationViewTag: number | null }): React.JSX.Element {
  const palette = useDevicePalette();
  const { canvas: shellBackground, dark: darkAppearance } = palette;
  const shellSurface = { backgroundColor: palette.surface };
  const shellText = { color: palette.text };
  const shellLink = { color: palette.link };
  const shellStatus = <StatusBar style={darkAppearance ? 'light' : 'dark'} backgroundColor={palette.surface} />;
  const openLegalDocument = useMobileLegalDocuments();
  const nativeWindow = useWindowDimensions();
  const [authenticatedSafeAreaLayout, setAuthenticatedSafeAreaLayout] = useState({
    frameWidth: 0,
    frameHeight: 0,
    contentX: 0,
    contentY: 0,
    contentWidth: 0,
    contentHeight: 0,
  });
  const authenticatedWebContentInset = useMemo(() => {
    if (authenticatedSafeAreaLayout.frameHeight <= 0) {
      return undefined;
    }
    if (Platform.OS === 'android') {
      // The edge-to-edge root includes system bars, while Android's reported
      // window excludes navigation controls. Reserve the measured occlusion;
      // do not assume a fixed navigation-bar size or a landscape bar side.
      const horizontalOcclusion = Math.max(
        0,
        authenticatedSafeAreaLayout.frameWidth - nativeWindow.width
      );
      return {
        top: NativeStatusBar.currentHeight ?? 0,
        right: horizontalOcclusion,
        bottom: Math.max(0, authenticatedSafeAreaLayout.frameHeight - nativeWindow.height),
        left: horizontalOcclusion,
      };
    }
    if (Platform.OS !== 'ios') return undefined;
    return {
      top: authenticatedSafeAreaLayout.contentY,
      right: Math.max(
        0,
        authenticatedSafeAreaLayout.frameWidth -
          authenticatedSafeAreaLayout.contentX -
          authenticatedSafeAreaLayout.contentWidth
      ),
      bottom: Math.max(
        0,
        authenticatedSafeAreaLayout.frameHeight -
          authenticatedSafeAreaLayout.contentY -
          authenticatedSafeAreaLayout.contentHeight
      ),
      left: authenticatedSafeAreaLayout.contentX,
    };
  }, [authenticatedSafeAreaLayout, nativeWindow.height, nativeWindow.width]);
  const handleAuthenticatedSafeAreaFrameLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setAuthenticatedSafeAreaLayout(current => ({
      ...current,
      frameWidth: width,
      frameHeight: height,
    }));
  }, []);
  const handleAuthenticatedSafeAreaContentLayout = useCallback((event: LayoutChangeEvent) => {
    const { x, y, width, height } = event.nativeEvent.layout;
    setAuthenticatedSafeAreaLayout(current => ({
      ...current,
      contentX: x,
      contentY: y,
      contentWidth: width,
      contentHeight: height,
    }));
  }, []);
  const accessTokenRef = useRef<string | null>(null);
  const refreshTokenRef = useRef<string | null>(null);
  const accessExpiryRef = useRef<number | null>(null);
  const publicSessionIdRef = useRef<string | null>(null);
  const csrfTokenRef = useRef<string | null>(null);
  const refreshTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshInFlightRef = useRef<Promise<MobileAuthRefreshResult> | null>(null);
  const refreshAccessTokenRef = useRef<(() => Promise<MobileAuthRefreshResult>) | null>(null);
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
  const notificationRecipientRef = useRef<RegisteredMobileNotificationRecipient | null>(null);
  const notificationEnrollmentPausedRef = useRef(false);
  const notificationRevokedAccountRef = useRef<string | null>(null);
  const notificationEnrollmentRetryRef = useRef({ key: '', attempts: 0 });
  const notificationEnrollmentOutcomesRef = useRef(new Map<string, {
    binding: string; completedAt: number;
  }>());
  // Notification authentication must not replace the selected employee's
  // WebView session, active token or AES state.
  const notificationBootstrapSessionsRef = useRef(new Map<string, {
    accountId: string;
    authentication: Pick<Parameters<typeof bootstrapVerifiedMobileDeviceSession>[0],
      'signing' | 'encryption' | 'clientInstanceId'>;
    session: RemoteSessionRecord;
    viewerSessionId?: string;
  }>());
  const notificationCatalogRef = useRef<{ accountId: string | null; deviceIds: Set<string> }>({
    accountId: null, deviceIds: new Set(),
  });
  const [pendingPhoneResponses] = useState(createPendingPhoneNotificationResponses);
  const pendingNotificationResponsesRef = useRef(new Map<string, {
    response: Notifications.NotificationResponse; expiresAt: number; requestedInventory?: boolean;
  }>());
  const [notificationEnrollmentRevision, setNotificationEnrollmentRevision] = useState(0);
  const [notificationSourceRevision, setNotificationSourceRevision] = useState(0);
  const [mobileSignInChallenge, setMobileSignInChallenge] = useState<MobileSignInChallenge | null>(null);
  const closeMobileSignInChallenge = useCallback((challengeId: string) => {
    setMobileSignInChallenge(current => current?.challengeId === challengeId ? null : current);
  }, []);
  const showMobileSignInChallenge = useCallback((data: Record<string, unknown>, openedNotification = false) => {
    const challenge = readMobileSignInChallenge(data, nativeSessionScopeRef.current.accountId);
    // This phone is the one asking to sign in: its own code belongs on another device.
    if (!challenge || isOwnDeviceVerificationActive() ||
        isOwnSignInRequest(challenge, clientInstanceIdRef.current)) return;
    setMobileSignInChallenge(current => {
      if (current?.userEmail === challenge.userEmail && Date.parse(current.expiresAt) > Date.now()) {
        if (!openedNotification || current.challengeId === challenge.challengeId) return current;
      }
      return challenge;
    });
  }, []);
  useEffect(() => onOwnDeviceVerificationActive(active => {
    if (active) setMobileSignInChallenge(null);
  }), []);
  const notificationResponsesInFlightRef = useRef(new Set<string>());
  const activeRemoteDeviceId = useMobileRemoteSelectionStore(state => state.selectedDeviceId);
  const setActiveRemoteDeviceId = useMobileRemoteSelectionStore(state => state.setSelectedDeviceId);
  const setRemoteSelection = useMobileRemoteSelectionStore(state => state.setSelection);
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

  const [accessTokenVersion, setAccessTokenVersion] = useState(0);
  const [hasSession, setHasSession] = useState(false);
  const pendingInvitation = usePendingTeamInvitation();
  const openInvitationConversationRef = useRef<((target: ScopedMobileChatTarget) => Promise<void>) | null>(null);
  const [isPublicLoginRequired, setIsPublicLoginRequired] = useState(false);
  const shouldShowNativeLogin = shouldShowNativeLoginScreen(hasSession, isPublicLoginRequired);
  const [restoredSignInIntent] = useState(readDevSignInIntent);
  const [nativeAccountRequested, setAccountRequested] = useState(() =>
    Boolean(restoredSignInIntent) || SecureStore.getItem(MOBILE_ACCOUNT_SERVER_RETURN_TO_LOGIN_KEY) === '1');
  const setNativeAccountRequested = useCallback((requested: boolean) => {
    if (!requested) saveDevSignInIntent(null);
    else if (!readDevSignInIntent()) saveDevSignInIntent({ stage: 'account' });
    setAccountRequested(requested);
  }, []);
  useEffect(() => {
    if (nativeAccountRequested) void SecureStore.deleteItemAsync(MOBILE_ACCOUNT_SERVER_RETURN_TO_LOGIN_KEY).catch(() => {});
  }, [nativeAccountRequested]);
  useEffect(() => { if (!shouldShowNativeLogin) setNativeAccountRequested(false); }, [shouldShowNativeLogin]);
  useEffect(() => {
    let current = true;
    const openNativeAccount = (address: string | null) => {
      if (!current || !shouldShowNativeLogin || !address) return;
      try {
        const url = new URL(address);
        if ((url.protocol === 'aglit-ai:' || url.protocol === 'aglit-ai-dev:') &&
            url.hostname === 'account' && (url.pathname === '' || url.pathname === '/') &&
            !url.search && !url.hash) setNativeAccountRequested(true);
      } catch { /* Other app links keep their existing handlers. */ }
    };
    void getInitialMobileLaunchURL().then(openNativeAccount).catch(() => {});
    const listener = Linking.addEventListener('url', event => openNativeAccount(event.url));
    return () => { current = false; listener.remove(); };
  }, [shouldShowNativeLogin]);
  const [isSwitchingAccount, setIsSwitchingAccount] = useState(false);
  const [accountServerSheetOpen, setAccountServerSheetOpen] = useState(false);
  useEffect(() => {
    const subscription = DeviceEventEmitter.addListener('mobileOpenAccountSettings', () => setAccountServerSheetOpen(true));
    return () => subscription.remove();
  }, []);
  const accountSwitchInFlightRef = useRef(false);
  const [isRestoringSession, setIsRestoringSession] = useState(false);
  const [initialLinkHydrationReady, setInitialLinkHydrationReady] = useState(false);
  const initialScopedLaunchHydratedRef = useRef(false);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  useEffect(() => {
    setMobileSignInChallenge(null);
  }, [hasSession, userEmail, isSwitchingAccount]);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isAppleAuthAvailable, setIsAppleAuthAvailable] = useState(false);
  const [remoteSessionByDevice, setRemoteSessionByDevice] = useState<
    Record<string, RemoteSessionRecord>
  >({});
  const [webViewReloadKey, setWebViewReloadKey] = useState(0);
  // A reload counter alone restarts at zero on every native launch, so a WebView/service worker
  // can keep serving a retained shell from a prior web deployment. Include one per-runtime nonce
  // to force a fresh authenticated navigation while keeping reloads deterministic within the run.
  const webViewRuntimeCacheBustRef = useRef(Date.now().toString(36));
  const [isMobileWebViewRenderReady, setIsMobileWebViewRenderReady] = useState(false);
  const [isMobileWebDocumentLoaded, setIsMobileWebDocumentLoaded] = useState(false);
  const [mobileWebViewReadySessionId, setMobileWebViewReadySessionId] = useState<string | null>(
    null
  );
  const [webViewDebugLabel, setWebViewDebugLabel] = useState<string | null>(null);
  const [mobileDesktopStreamFullscreen, setMobileDesktopStreamFullscreen] = useState(false);
  const [remoteSessionCookieResetKey, setRemoteSessionCookieResetKey] = useState(0);
  const [appLifecycleState, setAppLifecycleState] = useState(AppState.currentState);
  const appBackgrounded = appLifecycleState === 'background';
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [notificationChatTarget, setNotificationChatTarget] = useState<ActiveChatTarget | null>(
    null
  );
  const [scopedChatTarget, setScopedChatTarget] = useState<ActiveChatTarget | null>(null);
  const [launchScopedChatTarget, setLaunchScopedChatTarget] = useState<ActiveChatTarget | null>(
    null
  );
  const [externalLaunchRevision, setExternalLaunchRevision] = useState(0);
  const webViewSourceCacheRef = useRef<{
    source: { uri: string; html?: string; baseUrl?: string; headers?: Record<string, string> };
    reloadKey: number;
    rendererEntry: string | null;
    launchRevision: number;
  } | null>(null);
  const scopedChatTargetRef = useRef<ActiveChatTarget | null>(null);
  const handledNotificationResponsesRef = useRef<Map<string, number>>(new Map());
  const handleMobileWebViewRenderReady = useCallback(
    (ready: boolean, target?: { sessionId?: string | null }) => {
      setIsMobileWebViewRenderReady(ready);
      setMobileWebViewReadySessionId(
        ready && typeof target?.sessionId === 'string' && target.sessionId.trim().length > 0
          ? target.sessionId.trim()
          : null
      );
      if (ready) {
        setIsRestoringSession(false);
        setWebViewDebugLabel(null);
      }
    },
    []
  );

  const remoteAuthBootstrapReady = useMobileRemoteAuthStore(
    state => state.remoteAuthBootstrapReady
  );
  const setRemoteAuthBootstrapReady = useMobileRemoteAuthStore(
    state => state.setRemoteAuthBootstrapReady
  );
  useEffect(() => {
    if (remoteAuthBootstrapReady) markMobileStartup('native-account-restored');
  }, [remoteAuthBootstrapReady]);
  const setAnywhereAccessDialogBindings = useAnywhereAccessStore(state => state.setDialogBindings);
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

  // Read storage alongside auth. The launch resolver still checks the verified account.
  const [phoneReopen, setPhoneReopen] = useState<PhoneReopenTarget | null>(null);
  const initialSavedChatTarget = useRef<Promise<string | null> | null>(null);
  useEffect(() => {
    initialSavedChatTarget.current = SecureStore.getItemAsync(ACTIVE_REMOTE_CHAT_TARGET_STORAGE_KEY).catch(() => null);
    return () => { initialSavedChatTarget.current = null; };
  }, []);

  useEffect(() => {
    if (!hasSession) {
      setPhoneReopen(null);
      initialScopedLaunchHydratedRef.current = false;
      setInitialLinkHydrationReady(false);
    }
  }, [hasSession]);

  useEffect(() => {
    if (!pendingInvitation.ready) return;
    let cancelled = false;
    const openScopedChatTarget = async (target: ScopedMobileChatTarget) => {
      const remoteSession = remoteSessionByDeviceRef.current[target.deviceId];
      const hasCompleteRemoteSessionMaterial = Boolean(
        remoteSession?.sessionId &&
        remoteSession.sessionToken &&
        remoteSession.serverPublicKey &&
        signingKeysRef.current?.privateKeyBase64 &&
        encryptionKeysRef.current?.privateKeyBase64
      );
      const routeKey = [target.deviceId, target.employeeId, target.sessionId ?? '',
        ...(target.pipeline ? [target.pipeline.pipelineId, target.pipeline.runId, target.pipeline.attemptId] : []),
        ...(target.task ? ['task', target.task.taskId] : [])].join('|');
      const isAlreadySelected = activeRemoteDeviceIdRef.current === target.deviceId;
      if (
        isAlreadySelected &&
        lastAppliedScopedChatRouteRef.current === routeKey &&
        (!hasSession || !remoteAuthBootstrapReady || hasCompleteRemoteSessionMaterial)
      ) {
        return true;
      }
      lastAppliedScopedChatRouteRef.current = routeKey;
      activeRemoteDeviceIdRef.current = target.deviceId;
      setActiveRemoteDeviceId(target.deviceId);
      scopedChatTargetRef.current = target;
      setScopedChatTarget(target);
      setLaunchScopedChatTarget(target);
      setExternalLaunchRevision(value => value + 1);
      persistScopedMobileChatTarget(target, userEmail);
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

      if (hasSession && remoteAuthBootstrapReady && !hasCompleteRemoteSessionMaterial) {
        const repaired = await bootstrapOrRepairAnywhereAccessSession('missing_session');
        console.log('[DeepLink] Remote Control scoped route repair result', {
          deviceId: target.deviceId,
          repaired,
        });
        if (!repaired) {
          lastAppliedScopedChatRouteRef.current = null;
          return false;
        }
      }
      console.log('[DeepLink] Selected scoped mobile chat route', {
        deviceId: target.deviceId,
        employeeId: target.employeeId,
        sessionId: target.sessionId ?? null,
        surface: target.surface,
      });
      return true;
    };

    const openInvitationConversation = async (target: ScopedMobileChatTarget) => {
      if (!(await openScopedChatTarget(target))) throw new Error('Reconnect before opening the team');
    };
    openInvitationConversationRef.current = openInvitationConversation;
    const openScopedChatUrl = async (url: string | null | undefined): Promise<boolean> => {
      const target = typeof url === 'string' ? parseScopedMobileChatUrl(url) : null;
      if (!target) {
        return false;
      }
      await openScopedChatTarget(target);
      return true;
    };

    const subscription = Linking.addEventListener('url', event => {
      void openScopedChatUrl(event.url);
    });

    void getInitialMobileLaunchURL()
      .then(async initialUrl => {
        if (cancelled || initialScopedLaunchHydratedRef.current) return;
        if (Platform.OS === 'ios' && mobileBrowserLinkURL(initialUrl)) {
          initialScopedLaunchHydratedRef.current = true;
          return;
        }
        if (pendingInvitation.teamId) {
          initialScopedLaunchHydratedRef.current = true;
          return;
        }
        const canRestore = hasSession && remoteAuthBootstrapReady;
        const savedTarget = canRestore ? initialSavedChatTarget.current : null;
        if (canRestore) initialSavedChatTarget.current = null;
        const target = await resolveMobileLaunchTarget({
          initialUrl,
          parseUrl: parseScopedMobileChatUrl,
          canRestore,
          email: userEmail,
          readSaved: () => savedTarget ?? SecureStore.getItemAsync(ACTIVE_REMOTE_CHAT_TARGET_STORAGE_KEY),
        });
        if (cancelled) return;
        if (!target && !canRestore) return;
        initialScopedLaunchHydratedRef.current = true;
        // Install the restored route before opening its WebView. Device pairing
        // continues independently so an offline employee cannot hold the shell.
        if (target && 'phoneComputerId' in target) {
          setPhoneReopen(target);
          setInitialLinkHydrationReady(true);
          return;
        }
        const opening = target ? openScopedChatTarget(target) : null;
        setInitialLinkHydrationReady(true);
        await opening;
      })
      .catch(() => { if (!cancelled) initialScopedLaunchHydratedRef.current = true; })
      .finally(() => {
        if (!cancelled && initialScopedLaunchHydratedRef.current) setInitialLinkHydrationReady(true);
      });

    return () => {
      cancelled = true;
      if (openInvitationConversationRef.current === openInvitationConversation)
        openInvitationConversationRef.current = null;
      subscription.remove();
    };
  }, [
    pendingInvitation.ready,
    pendingInvitation.teamId,
    deriveAESKey,
    derivedAesKeyRef,
    encryptionKeysRef,
    remoteSessionByDeviceRef,
    remoteSessionIdRef,
    remoteSessionTokenRef,
    hasSession,
    remoteAuthBootstrapReady,
    userEmail,
    setActiveRemoteDeviceId,
  ]);

  const analyticsReady = useRef<Promise<void> | null>(null);
  const reportedSignedInUse = useRef(false);
  useEffect(() => {
    if (analyticsReady.current) return;
    const defaults = { app_version: APP_VERSION, analytics_platform: Platform.OS };
    // Firebase starts with collection disabled on a fresh install.
    analyticsReady.current = initMobileAnalytics(defaults);
    void analyticsReady.current.then(() => trackMobileEvent('mobile_app_opened', defaults));
  }, []);

  // Count signed-in use even when the roster or country is unavailable.
  useEffect(() => {
    if (!hasSession || isPublicLoginRequired) {
      reportedSignedInUse.current = false;
      return;
    }
    if (!remoteAuthBootstrapReady || isRestoringSession || reportedSignedInUse.current) return;
    let cancelled = false;
    void analyticsReady.current?.then(() => {
      if (cancelled || reportedSignedInUse.current) return;
      reportedSignedInUse.current = true;
      logAppEvent('mobile_signed_in_use');
    });
    return () => { cancelled = true; };
  }, [hasSession, isPublicLoginRequired, remoteAuthBootstrapReady, isRestoringSession, logAppEvent]);
  const buildAuthHeaders = useCallback((): Record<string, string> => {
    return buildMobilePublicAuthHeaders({
      accessToken: accessTokenRef.current,
      csrfToken: csrfTokenRef.current,
      sessionId: publicSessionIdRef.current,
    });
  }, []);

  const invitationClient = useMemo(() => createMobilePublicApiClient(API_BASE_URL, {
    resolveHeaders: buildAuthHeaders,
  }), [buildAuthHeaders]);

  const transferPublicAuthSession = useCallback(async (authSessionId: string): Promise<boolean> => {
    const normalizedAuthSessionId = authSessionId.trim();
    if (!normalizedAuthSessionId) {
      return false;
    }
    if (publicSessionIdRef.current === normalizedAuthSessionId && csrfTokenRef.current) {
      return true;
    }

    try {
      const transfer = await mobilePublicApiClient.invoke(
        '/users/me/session-transfer',
        {},
        {
          headers: { 'x-aglit-public-chat-session': normalizedAuthSessionId },
          credentials: 'include',
        }
      );
      const sessionId = transfer.sessionId.trim();
      const csrfToken = transfer.csrfToken.trim();
      if (!sessionId || !csrfToken) {
        return false;
      }

      publicSessionIdRef.current = sessionId;
      csrfTokenRef.current = csrfToken;
      await Promise.all([
        SecureStore.setItemAsync(PUBLIC_SESSION_ID_STORAGE_KEY, sessionId),
        SecureStore.setItemAsync(CSRF_TOKEN_STORAGE_KEY, csrfToken),
      ]);

      if (typeof transfer.accessToken === 'string' && transfer.accessToken.trim()) {
        accessTokenRef.current = transfer.accessToken.trim();
      }
      if (typeof transfer.refreshToken === 'string' && transfer.refreshToken.trim()) {
        refreshTokenRef.current = transfer.refreshToken.trim();
        await SecureStore.setItemAsync(REFRESH_TOKEN_STORAGE_KEY, transfer.refreshToken.trim());
      }
      if (typeof transfer.accessTokenExpiresAt === 'string') {
        const expiresAt = Date.parse(transfer.accessTokenExpiresAt);
        accessExpiryRef.current = Number.isFinite(expiresAt) ? expiresAt : null;
      }

      setAccessTokenVersion(version => version + 1);
      console.log('[auth] Transferred embedded public auth session to native');
      return true;
    } catch (error) {
      console.warn('[auth] Failed to transfer embedded public auth session to native:', error);
      return false;
    }
  }, []);

  const { registeredRecipient } = usePushNotifications({
    hasSession,
    remoteAuthBootstrapReady,
    userEmail,
    accessTokenVersion,
    getAuthHeaders: buildAuthHeaders,
    encryptionPrivateKey: encryptionKeysRef.current?.privateKeyBase64?.trim() || null,
    encryptionPublicKey: encryptionKeysRef.current?.publicKeyBase64?.trim() || null,
    notificationEncryptionKeyStore: SharedKeychainModule,
    pushTokenStorageKey: PUSH_TOKEN_STORAGE_KEY,
    apiBaseUrl: API_BASE_URL,
    appVersion: APP_VERSION,
    onNotificationsEnabledChange: setNotificationsEnabled,
  });
  notificationRecipientRef.current = registeredRecipient;
  useEffect(() => {
    let disposed = false;
    const accountId = userEmail?.trim().toLowerCase() ?? null;
    if (!hasSession || notificationRevokedAccountRef.current !== accountId) {
      notificationRevokedAccountRef.current = null;
    }
    const revoking = Boolean(accountId && notificationRevokedAccountRef.current === accountId);
    notificationEnrollmentPausedRef.current =
      !remoteAuthBootstrapReady || isRestoringSession || !hasSession ||
      isPublicLoginRequired || revoking;
    notificationEnrollmentOutcomesRef.current.clear();
    for (const [deviceId, cached] of notificationBootstrapSessionsRef.current) {
      if (cached.accountId !== accountId) notificationBootstrapSessionsRef.current.delete(deviceId);
    }
    if (revoking) return;
    // Preserve the authenticated account's verified anchors across cold starts.
    // Reconciliation shares the enrollment queue, so a different account is
    // denied before any new source anchor can be installed.
    void reconcileMobileNotificationAccount({
      bootstrapReady: remoteAuthBootstrapReady,
      isRestoringSession,
      hasSession: hasSession && !isPublicLoginRequired,
      userEmail,
      store: SharedKeychainModule,
      isCurrent: () => !disposed && (!accountId ||
        notificationRevokedAccountRef.current !== accountId),
    }).catch(() =>
      console.warn('[PushNotifications] Native notification account reconciliation unavailable')
    );
    return () => { disposed = true; };
  }, [hasSession, userEmail, remoteAuthBootstrapReady, isRestoringSession, isPublicLoginRequired]);

  const clearNotificationAccount = useCallback(async (explicitSignOut: boolean) => {
    // Hold the account denied while sign-out waits for remote revocations. A
    // concurrent auth-refresh completion must not reactivate its old anchors.
    notificationRevokedAccountRef.current = userEmail?.trim().toLowerCase() ?? null;
    notificationEnrollmentPausedRef.current = true;
    if (Platform.OS !== 'web') {
      let cleared = false;
      try { cleared = await clearMobileNotificationTrust(SharedKeychainModule); } catch {}
      // An older bridge may not expose the account marker. Removing its private
      // key is a secure fallback: queued pushes can no longer be decrypted.
      if (explicitSignOut && !cleared && !await SharedKeychainModule?.deleteEncryptionKey()) {
        throw new Error('Unable to securely clear the native notification account');
      }
    }
    if (!explicitSignOut) return;
    const recipient = notificationRecipientRef.current;
    if (!recipient || recipient.userEmail !== userEmail?.trim().toLowerCase()) return;
    const targets = new Map<string, { session: RemoteSessionRecord;
      authentication: Pick<Parameters<typeof bootstrapVerifiedMobileDeviceSession>[0], 'signing' | 'encryption'> }>();
    const signing = signingKeysRef.current;
    const encryption = encryptionKeysRef.current;
    if (signing?.privateKeyBase64 && signing.publicKeyBase64 &&
        encryption?.privateKeyBase64 && encryption.publicKeyBase64) {
      for (const [deviceId, session] of Object.entries(remoteSessionByDeviceRef.current)) {
        if (session.verifiedAccountId === recipient.userEmail) targets.set(deviceId, { session,
          authentication: {
            signing: { privateKeyBase64: signing.privateKeyBase64, publicKeyBase64: signing.publicKeyBase64,
              algorithm: signing.algorithm },
            encryption: { privateKeyBase64: encryption.privateKeyBase64, publicKeyBase64: encryption.publicKeyBase64 },
          } });
      }
    }
    for (const [deviceId, cached] of notificationBootstrapSessionsRef.current) {
      // A copy of the viewer's own session can hold an older token than the map.
      if (cached.accountId === recipient.userEmail &&
          targets.get(deviceId)?.session.sessionId !== cached.session.sessionId) targets.set(deviceId, cached);
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const results = await Promise.allSettled(
        Array.from(targets, ([deviceId, { session, authentication }]) => updateMobileNotificationRecipient({
            action: 'revoke', recipient, deviceId, session,
            runtimeBaseUrl: resolveRemoteRuntimeBaseUrlForDevice(deviceId),
            signing: authentication.signing, encryption: authentication.encryption,
            bearerToken: accessTokenRef.current,
            headers: buildAuthHeaders(),
            isCurrent: () => true,
            signal: controller.signal,
          }))
      );
      if (results.some(result => result.status === 'rejected')) {
        console.warn('[PushNotifications] Some endpoint revocations were unavailable');
      }
    } finally {
      clearTimeout(timeout);
    }
  }, [buildAuthHeaders, userEmail]);

  const refreshAccessTokenSafely = useCallback(async (): Promise<MobileAuthRefreshResult> => {
    const refreshFn = refreshAccessTokenRef.current;
    if (!refreshFn) {
      return 'unavailable';
    }
    if (!refreshInFlightRef.current) {
      refreshInFlightRef.current = Promise.resolve(refreshFn()).finally(() => {
        refreshInFlightRef.current = null;
      });
    }
    return refreshInFlightRef.current;
  }, []);

  const mobileWebChatDeviceId = pickStoredDeviceId(
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    remoteSessionByDevice
  );
  // The authenticated shared shell resolves the selected device's primary agent.
  const mobileWebRouteEmployeeId = '';
  // A partial restore can retain remote keys and session ids while public auth
  // still needs a native sign-in. Keep that recovered remote state, but never
  // mount the authenticated WebView until public auth is ready. Otherwise the
  // web shell renders its own login page inside the WebView.
  const [showSignedOutPlans, setShowSignedOutPlans] = useState(false);

  useEffect(() => {
    if (orientationViewTag === null) return;
    // Fullscreen desktop viewing must not turn the phone. The WebView offers an
    // explicit Rotate control for the stream when the viewer wants it sideways.
    const orientationUpdate = OrientationLockModule?.lockPortraitForView
      ? OrientationLockModule.lockPortraitForView(orientationViewTag)
      : OrientationLockModule?.lockPortrait?.();
    void orientationUpdate?.catch(error => {
      console.warn('[mobile orientation] Failed to lock portrait', error);
    });
  }, [orientationViewTag]);

  const mobileWebChatTarget = useMemo<ActiveChatTarget | null>(() => {
    if (!hasSession || !initialLinkHydrationReady || !initialScopedLaunchHydratedRef.current || !mobileWebChatDeviceId) {
      return null;
    }
    return {
      employeeId: mobileWebRouteEmployeeId,
      title: 'Chat',
      deviceId: mobileWebChatDeviceId,
      surface: 'chat',
    };
  }, [hasSession, initialLinkHydrationReady, mobileWebChatDeviceId, mobileWebRouteEmployeeId]);

  const {
    clearAuthState,
    recoverWebSessionSync,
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
    restoredSignInIntent,
    beforeClearAuthState: clearNotificationAccount,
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
    setAgentsPage: noop,
    setAuthError,
    setHasSession,
    setIsPublicLoginRequired,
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
    webViewAuthVersionRef,
    webViewUserEmailRef,
    setWebViewReloadKey,
    setAppLifecycleState,
    setChatReady: handleMobileWebViewRenderReady,
    setNotificationChatTarget,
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
        openLegalDocument(MOBILE_TERMS_URL);
      },
      onOpenPrivacy: () => {
        openLegalDocument(MOBILE_PRIVACY_URL);
      },
    },
    { enabled: shouldShowNativeLogin }
  );

  const replacedRemoteTokensRef = useRef<ReplacedRemoteTokens>(new Map());
  useEffect(() => {
    replacedRemoteTokensRef.current.clear();
  }, [hasSession, userEmail]);

  // Every session writer goes through here, so none of them can bring back an older token.
  // Returns the stored map: a refused writer finds the newer session there instead of its own.
  const persistRemoteSessionMap = useCallback(
    (requestedMap: Record<string, RemoteSessionRecord>): Record<string, RemoteSessionRecord> => {
      const nextMap = keepNewestRemoteSessions(
        remoteSessionByDeviceRef.current, requestedMap, replacedRemoteTokensRef.current);
      for (const [deviceId, session] of Object.entries(requestedMap)) {
        if (nextMap[deviceId] !== session) {
          console.warn('[mobile-web-shell] Kept the newer remote session', { reason: 'older_token',
            deviceId, sessionId: nextMap[deviceId].sessionId, refusedSessionId: session.sessionId });
        }
      }
      remoteSessionByDeviceRef.current = nextMap;
      setRemoteSessionByDevice(nextMap);
      void SecureStore.setItemAsync(REMOTE_SESSION_MAP_STORAGE_KEY, JSON.stringify(nextMap)).catch(
        error => console.warn('[mobile-web-shell] Failed to persist remote session map', error)
      );
      return nextMap;
    },
    [remoteSessionByDeviceRef, setRemoteSessionByDevice]
  );

  // Notification code keeps its own session copies. When a copy is the viewer's own session, both
  // use its newest token: renewing it for one would otherwise disconnect the other a minute later.
  const followViewerSession = useCallback(
    (deviceId: string, session: RemoteSessionRecord): RemoteSessionRecord => {
      let viewer = remoteSessionByDeviceRef.current[deviceId];
      if (!viewer?.sessionToken || viewer.sessionToken === session.sessionToken ||
          viewer.sessionId !== session.sessionId || viewer.verifiedAccountId !== session.verifiedAccountId) return session;
      if (!isOlderRemoteSession(deviceId, viewer, session, replacedRemoteTokensRef.current))
        viewer = persistRemoteSessionMap({ ...remoteSessionByDeviceRef.current, [deviceId]: session })[deviceId];
      return { ...session, sessionToken: viewer.sessionToken, tokenIssuedAt: viewer.tokenIssuedAt };
    },
    [persistRemoteSessionMap, remoteSessionByDeviceRef]
  );

  const applyRemoteSessionForDevice = useCallback(
    (
      deviceId: string | null,
      session?: { sessionId: string; sessionToken: string; serverPublicKey: string } | null,
      options?: { reloadWebView?: boolean; updateWebView?: boolean }
    ) => {
      if (!deviceId) {
        activeRemoteDeviceIdRef.current = null;
        setActiveRemoteDeviceId(null);
        void SecureStore.deleteItemAsync(ACTIVE_REMOTE_DEVICE_STORAGE_KEY).catch(() => {});
        return;
      }

      const previousDeviceId = activeRemoteDeviceIdRef.current;
      const switchedDevice = Boolean(previousDeviceId && previousDeviceId !== deviceId);
      activeRemoteDeviceIdRef.current = deviceId;
      setActiveRemoteDeviceId(deviceId);
      void SecureStore.setItemAsync(ACTIVE_REMOTE_DEVICE_STORAGE_KEY, deviceId).catch(() => {});

      if (!session) {
        if (switchedDevice) {
          remoteSessionIdRef.current = null;
          remoteSessionTokenRef.current = null;
          derivedAesKeyRef.current = null;
          const currentEncryptionKeys = encryptionKeysRef.current;
          if (currentEncryptionKeys?.serverPublicKeyBase64) {
            const { serverPublicKeyBase64: _discardedServerKey, ...clientEncryptionKeys } =
              currentEncryptionKeys;
            encryptionKeysRef.current = clientEncryptionKeys;
            void SecureStore.setItemAsync(
              ENCRYPTION_KEYS_STORAGE_KEY,
              JSON.stringify(clientEncryptionKeys)
            ).catch(() => {});
          }
          void SecureStore.deleteItemAsync(REMOTE_SESSION_ID_STORAGE_KEY).catch(() => {});
          void SecureStore.deleteItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY).catch(() => {});
          setRemoteSessionCookieResetKey(value => value + 1);
        }
        if (options?.reloadWebView === true) {
          injectMobileWebViewBridgeRepair(chatWebViewRef, 'remote-session-updated');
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
        injectMobileWebViewBridgeRepair(chatWebViewRef, 'remote-session-updated');
      } else if (options?.updateWebView !== false) {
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

  const {
    remoteDevices,
    remoteDevicesLoading,
    remoteDevicesLoaded,
    remoteDevicesAccountId,
    usageCountry,
    remoteDevicesError,
    loadRemoteDevices,
    readRemoteDevices,
  } = useMobileRemoteDevices({
    hasSession,
    accountId: hasSession ? userEmail?.trim().toLowerCase() ?? null : null,
    publicAuthReady: !isPublicLoginRequired,
    remoteAuthBootstrapReady,
    refreshKey: accessTokenVersion,
    apiBaseUrl: API_BASE_URL,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    activeRemoteDeviceIdRef,
    remoteSessionByDeviceRef,
    persistRemoteSessionMap,
    applyRemoteSessionForDevice,
    onAccountSessionRejected: recoverWebSessionSync,
  });

  const remoteEmployeeAccount = hasSession && !isPublicLoginRequired && remoteAuthBootstrapReady && !isRestoringSession
    ? userEmail?.trim().toLowerCase() || null : null;
  const rosterAccount = remoteDevicesLoaded && !remoteDevicesError && remoteDevicesAccountId === remoteEmployeeAccount
    ? remoteEmployeeAccount : null;
  // GA4 can leave Country unset even for successfully delivered events.
  // Report the network country separately, once per verified sign-in.
  const reportedCountryAccount = useRef<string | null>(null);
  useEffect(() => {
    if (!hasSession || isPublicLoginRequired) {
      reportedCountryAccount.current = null;
      return;
    }
    if (!rosterAccount || !usageCountry || reportedCountryAccount.current === rosterAccount) return;
    let cancelled = false;
    void analyticsReady.current?.then(() => {
      if (cancelled || reportedCountryAccount.current === rosterAccount) return;
      reportedCountryAccount.current = rosterAccount;
      logAppEvent('mobile_usage_country', { usage_country: usageCountry });
    });
    return () => { cancelled = true; };
  }, [hasSession, isPublicLoginRequired, rosterAccount, usageCountry, logAppEvent]);

  const notificationDeviceIdsKey = JSON.stringify((rosterAccount ? remoteDevices : [])
    .filter(device => device.enabled !== false).map(device => device.deviceId).sort());
  const notificationAvailabilityKey = JSON.stringify(remoteDevices.map(device =>
    [device.deviceId, device.enabled, device.isHealthy]).sort(([left], [right]) =>
      String(left).localeCompare(String(right))));
  const notificationIdentityPinsKey = JSON.stringify(Object.entries(remoteSessionByDevice)
    .map(([deviceId, session]) => [
      deviceId, session.verifiedAccountId, session.verifiedIdentityFingerprint, session.sessionId,
    ])
    .sort(([left], [right]) => String(left).localeCompare(String(right))));
  notificationCatalogRef.current = {
    accountId: rosterAccount,
    deviceIds: new Set(JSON.parse(notificationDeviceIdsKey) as string[]),
  };

  const hasNoAccessibleEmployees =
    hasSession &&
    remoteDevicesLoaded &&
    remoteDevices.length === 0 &&
    !remoteDevicesLoading &&
    !remoteDevicesError;

  // Token refresh changes transport readiness, not the signed-in computer owner.
  // Signout and account changes still select a distinct scope immediately.
  const mobileComputerAccount = remoteAuthBootstrapReady && shouldShowNativeLogin ? DEVICE_LOCAL_COMPUTER_SCOPE
    : hasSession && userEmail && remoteAuthBootstrapReady
      ? userEmail.trim().toLowerCase() : null;
  // With no remote computers, the phone is the computer. Explicit remote/chat
  // destinations still win over the local default after account login.
  const openMobileComputerAutomatically = Boolean(
    mobileComputerAccount && (shouldShowNativeLogin || hasNoAccessibleEmployees) &&
    !launchScopedChatTarget && !notificationChatTarget && !scopedChatTarget?.deviceId
  );
  const computerAdmissionSelection = readMobileAccountServer();
  const computerAdmissionSelectionKey = JSON.stringify(computerAdmissionSelection);
  const computerAdmissionIssuer = computerAdmissionSelection.origin ?? DEFAULT_ACCOUNT_SERVER_ORIGIN;
  const computerAdmissionOwner = new URL(API_BASE_URL).origin === computerAdmissionIssuer && hasSession && !shouldShowNativeLogin && remoteAuthBootstrapReady && !isRestoringSession &&
    userEmail && remoteDevicesLoaded && !remoteDevicesError && remoteDevicesAccountId === userEmail.trim().toLowerCase()
      ? userEmail.trim().toLowerCase() : null;
  const computerAdmissionRef = useRef({ owner: computerAdmissionOwner, issuer: computerAdmissionIssuer, selection: computerAdmissionSelectionKey });
  computerAdmissionRef.current = { owner: computerAdmissionOwner, issuer: computerAdmissionIssuer, selection: computerAdmissionSelectionKey };
  const verifiedComputerAccount = useMemo(() => computerAdmissionOwner ? {
    accountId: computerAdmissionOwner, issuer: computerAdmissionIssuer,
    assertCurrent() {
      const current = computerAdmissionRef.current;
      if (current.owner !== computerAdmissionOwner || current.issuer !== computerAdmissionIssuer || current.selection !== computerAdmissionSelectionKey || JSON.stringify(readMobileAccountServer()) !== computerAdmissionSelectionKey)
        throw new Error('Native computer account changed');
    },
  } : undefined, [computerAdmissionOwner, computerAdmissionIssuer, computerAdmissionSelectionKey]);
  const localComputers = useMobileComputers(mobileComputerAccount, openMobileComputerAutomatically,
    Boolean(remoteAuthBootstrapReady && !isRestoringSession && (!hasSession || userEmail)), verifiedComputerAccount,
    !launchScopedChatTarget && !notificationChatTarget && !pendingInvitation.teamId &&
      phoneReopen?.account === mobileComputerAccount ? phoneReopen.phoneComputerId : undefined);
  // The remote WebView stays mounted under the phone. Its late route events
  // must not replace the visible computer in the next cold launch.
  const visiblePhone = localComputers.visible && !localComputers.editRequest ? localComputers.active?.id : undefined;
  const phoneWasVisible = useRef<string | null>(null);
  useEffect(() => {
    if (!mobileComputerAccount || mobileComputerAccount === DEVICE_LOCAL_COMPUTER_SCOPE) {
      phoneWasVisible.current = null;
      return;
    }
    if (visiblePhone) {
      phoneWasVisible.current = mobileComputerAccount;
      void SecureStore.setItemAsync(ACTIVE_REMOTE_CHAT_TARGET_STORAGE_KEY,
        serializePhoneReopenTarget(mobileComputerAccount, visiblePhone)).catch(() => {});
    } else if (!localComputers.visible && phoneWasVisible.current === mobileComputerAccount) {
      phoneWasVisible.current = null;
      const remote = scopedChatTargetRef.current;
      if (remote?.deviceId) persistScopedMobileChatTarget({ ...remote, deviceId: remote.deviceId }, mobileComputerAccount);
      else void SecureStore.deleteItemAsync(ACTIVE_REMOTE_CHAT_TARGET_STORAGE_KEY).catch(() => {});
    }
  }, [mobileComputerAccount, visiblePhone, localComputers.visible]);
  const { leave: leaveLocalComputer, receiveTaskNotification } = localComputers;
  const nativeComputerGateSnapshot = JSON.stringify({
    issuerMatches:new URL(API_BASE_URL).origin === computerAdmissionIssuer,hasSession,needsNativeLogin:shouldShowNativeLogin,
    bootstrapReady:remoteAuthBootstrapReady,restoring:isRestoringSession,userPresent:Boolean(userEmail),
    rosterLoaded:remoteDevicesLoaded,rosterError:Boolean(remoteDevicesError),
    rosterOwnerMatches:Boolean(userEmail && remoteDevicesAccountId === userEmail.trim().toLowerCase()),
    deviceLocalScope:mobileComputerAccount === DEVICE_LOCAL_COMPUTER_SCOPE,verifiedOwner:Boolean(computerAdmissionOwner),
    activeDeviceLocal:localComputers.active?.accountNamespace === DEVICE_LOCAL_NAMESPACE,
  });
  useEffect(() => { recordNativeComputerGates(JSON.parse(nativeComputerGateSnapshot)); }, [nativeComputerGateSnapshot]);
  // Once opened, closing setup returns to the remote list. Automatic startup
  // must not cover that destination with a loading screen for a hidden computer.
  const waitingForMobileComputer = openMobileComputerAutomatically && !localComputers.active;
  // The native local-computer document has no public-auth transport. Supply its
  // selector from the same authenticated roster used by the remote WebView.
  const remoteEmployeeAccountRef = useRef(remoteEmployeeAccount);
  remoteEmployeeAccountRef.current = remoteEmployeeAccount;
  const loadMobileRosterRef = useRef(loadRemoteDevices);
  loadMobileRosterRef.current = loadRemoteDevices;
  const nativeVerificationRequiredRef = useRef(new Set<string>());
  const [nativeVerificationRevision, setNativeVerificationRevision] = useState(0);
  useEffect(() => {
    if (nativeVerificationRequiredRef.current.size) {
      nativeVerificationRequiredRef.current.clear();
      setNativeVerificationRevision(value => value + 1);
    }
  }, [remoteEmployeeAccount]);
  // Only the user can approve a changed computer identity or changed client keys. Drop the
  // rejected session and keep the account, device pin and both native client keys.
  const requireDeviceVerification = useCallback(async (
    deviceId: string, rejected: RemoteSessionRecord | undefined, assertCurrent: () => void
  ) => {
    if (remoteSessionByDeviceRef.current[deviceId] !== rejected) return;
    const next = { ...remoteSessionByDeviceRef.current };
    delete next[deviceId];
    await SecureStore.setItemAsync(REMOTE_SESSION_MAP_STORAGE_KEY, JSON.stringify(next));
    assertCurrent();
    persistRemoteSessionMap(next);
    nativeVerificationRequiredRef.current.add(deviceId);
    setNativeVerificationRevision(value => value + 1);
    if (activeRemoteDeviceIdRef.current === deviceId) {
      remoteSessionIdRef.current = null;
      remoteSessionTokenRef.current = null;
      derivedAesKeyRef.current = null;
      await Promise.all([
        SecureStore.deleteItemAsync(REMOTE_SESSION_ID_STORAGE_KEY),
        SecureStore.deleteItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY),
      ]);
    }
  }, [persistRemoteSessionMap]);
  const [remoteSettingsRevision, setRemoteSettingsRevision] = useState(0);
  const pendingRemoteSettings = useRef<{ account: string; deviceId: string; employeeId: string } | null>(null);
  const nativeEmployeeToolRef = useRef<ReturnType<typeof createMobileEmployeeTool> | undefined>(undefined);
  const mobileEmployeeComputers = useMemo(() => {
    if (!localComputers.computers) return localComputers.computers;
    if (!remoteEmployeeAccount || shouldShowNativeLogin) return shouldShowNativeLogin ? {
      ...localComputers.computers,
      async signIn() { await localComputers.prepareSignIn(); setNativeAccountRequested(true); },
    } : localComputers.computers;
    const roster = () => {
      const devices = readRemoteDevices(remoteEmployeeAccount);
      if (remoteEmployeeAccountRef.current !== remoteEmployeeAccount || !devices) throw new Error('Employee list unavailable');
      return devices;
    };
    const openRemoteEmployee = (id: string, employeeId: string) => {
      const target: ScopedMobileChatTarget = { deviceId: id, employeeId, title: 'Chat', surface: 'chat' };
      const session = remoteSessionByDeviceRef.current[id];
      applyRemoteSessionForDevice(id, session?.serverPublicKey ? { sessionId: session.sessionId, sessionToken: session.sessionToken, serverPublicKey: session.serverPublicKey } : null, { reloadWebView: false, updateWebView: false });
      scopedChatTargetRef.current = target;
      setScopedChatTarget(target);
      setNotificationChatTarget(null);
      setLaunchScopedChatTarget(target);
      setExternalLaunchRevision(value => value + 1);
      persistScopedMobileChatTarget(target, remoteEmployeeAccount);
      localComputers.leave();
    };
    const inspectEmployee = async (id: string) => {
      if (!roster().some(device => device.deviceId === id)) throw new Error('Employee unavailable');
      const tool = nativeEmployeeToolRef.current;
      if (!tool) throw new Error('Employee settings unavailable');
      const target = await tool.inspectEmployee(id);
      if (nativeEmployeeToolRef.current !== tool || target.deviceId !== id || !roster().some(device => device.deviceId === id)) throw new Error('Employee account changed');
      return target;
    };
    return { ...localComputers.computers,
      async listRemote(input) {
        if (remoteEmployeeAccountRef.current !== remoteEmployeeAccount) throw new Error('Employee account changed');
        // Retry must refresh the authenticated inventory, not replay its cached error.
        await loadMobileRosterRef.current();
        roster();
        let paired: Set<string> | undefined;
        if (input?.includeConnectionWarnings) {
          paired = await readMobilePairedDevices(remoteEmployeeAccount, clientInstanceIdRef.current ?? '',
            signingKeysRef.current?.publicKeyBase64, encryptionKeysRef.current?.publicKeyBase64).catch(() => undefined);
        }
        return { employees: roster().map(device => {
          const session = remoteSessionByDeviceRef.current[device.deviceId];
          const hasSession = session?.verifiedAccountId === remoteEmployeeAccount && Boolean(session.sessionToken);
          let connectionWarning: 'disabled' | 'disconnected' | 'pairing' | undefined;
          if (device.enabled === false) connectionWarning = 'disabled';
          else if (paired) {
            if (device.isHealthy === false) connectionWarning = 'disconnected';
            else if (nativeVerificationRequiredRef.current.has(device.deviceId) ||
                (device.employeeTeam && !hasSession && !paired.has(device.deviceId))) connectionWarning = 'pairing';
          }
          return { id: device.deviceId, name: device.deviceName, ...(connectionWarning ? { connectionWarning } : {}), ...(device.employeeTeam ? { team: device.employeeTeam.name } : {}), ...(device.lastDesktopFrameUrl ? { lastDesktopFrameUrl: device.lastDesktopFrameUrl } : {}), ...(device.lastDesktopFrameUpdatedAt ? { lastDesktopFrameUpdatedAt: device.lastDesktopFrameUpdatedAt } : {}), ...(device.platform ? { platform: device.platform } : {}) };
        }) };
      },
      async editRemote({ id }: { id: string }) {
        const device = roster().find(candidate => candidate.deviceId === id);
        if (!device) throw new Error('Employee unavailable');
        const employeeId = device.employeeId || (await inspectEmployee(id)).employeeId;
        openRemoteEmployee(id, employeeId);
        pendingRemoteSettings.current = { account: remoteEmployeeAccount, deviceId: id, employeeId };
        setRemoteSettingsRevision(value => value + 1);
      },
      async selectRemote({ id }: { id: string }) {
        const device = roster().find(candidate => candidate.deviceId === id);
        if (!device) throw new Error('Employee unavailable');
        pendingRemoteSettings.current = null;
        openRemoteEmployee(id, device.employeeId || '');
      },
      async removeRemote({ id }: { id: string }) {
        if (!roster().some(device => device.deviceId === id)) throw new Error('Employee unavailable');
        const tool = nativeEmployeeToolRef.current;
        if (!tool) throw new Error('Employee removal unavailable');
        await tool.removeRegistration(id);
        if (nativeEmployeeToolRef.current !== tool || remoteEmployeeAccountRef.current !== remoteEmployeeAccount) throw new Error('Employee account changed');
        // Forget the removed computer's identity and session so it can enroll again, even with the same device ID.
        await forgetMobileDeviceIdentity(remoteEmployeeAccount, id);
        if (remoteSessionByDeviceRef.current[id]) {
          const next = { ...remoteSessionByDeviceRef.current };
          delete next[id];
          await SecureStore.setItemAsync(REMOTE_SESSION_MAP_STORAGE_KEY, JSON.stringify(next));
          persistRemoteSessionMap(next);
        }
        if (nativeVerificationRequiredRef.current.delete(id)) setNativeVerificationRevision(value => value + 1);
        const devices = await loadMobileRosterRef.current(true);
        if (!devices || roster().some(device => device.deviceId === id)) throw new Error('Employee removal could not be verified');
      },
    };
  }, [localComputers.computers, localComputers.leave, localComputers.prepareSignIn, remoteEmployeeAccount, shouldShowNativeLogin, applyRemoteSessionForDevice, readRemoteDevices]);
  useEffect(() => {
    const target = pendingRemoteSettings.current;
    if (target && target.account !== remoteEmployeeAccount) { pendingRemoteSettings.current = null; return; }
    if (!target || !isMobileWebViewRenderReady || mobileWebChatDeviceId !== target.deviceId) return;
    chatWebViewRef.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent('aglit-remote-agent-settings-request',{detail:${JSON.stringify({ employeeId: target.employeeId })}}));true;`);
    pendingRemoteSettings.current = null;
  }, [isMobileWebViewRenderReady, mobileWebChatDeviceId, remoteEmployeeAccount, remoteSettingsRevision]);
  const computerToken = useMemo(() => ExpoCrypto.randomUUID(), [mobileComputerAccount]);
  const computerScope = useRef(mobileComputerAccount); computerScope.current = mobileComputerAccount;
  const computerDocument = useMemo(() => mobileEmployeeComputers ? createComputerDocumentBridge({
    origin: TRUSTED_MOBILE_WEB_ORIGIN, token: computerToken, computers: mobileEmployeeComputers,
    current: () => Boolean(mobileComputerAccount) && computerScope.current === mobileComputerAccount,
    send: script => chatWebViewRef.current?.injectJavaScript(script),
  }) : null, [localComputers.computers, mobileEmployeeComputers, computerToken, mobileComputerAccount]);
  // Public, identity-free bitmask: which gate keeps the phone's employee out of the Console.
  const miniComputerState = (remoteAuthBootstrapReady ? 1 : 0) | (hasSession ? 2 : 0) | (userEmail ? 4 : 0) |
    (shouldShowNativeLogin ? 8 : 0) | (mobileComputerAccount ? 16 : 0) |
    (mobileComputerAccount === DEVICE_LOCAL_COMPUTER_SCOPE ? 32 : 0) | (localComputers.computers ? 64 : 0) |
    (mobileEmployeeComputers ? 128 : 0) | (computerDocument ? 256 : 0) | (localComputers.error ? 512 : 0);
  useEffect(() => { markMobileStartup('mini-computer-state', { code: miniComputerState }); }, [miniComputerState]);
  // Release logs are redacted; send the reason This Phone is missing to Google Analytics
  // (no ids or emails) so the failure is visible without a USB log capture.
  useEffect(() => {
    if (!localComputers.error) return;
    const message = localComputers.error.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
      .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi, '[id]').slice(0, 240);
    void trackMobileEvent('mini_computer_error', { step: 'computer_list', message, signed_in: hasSession });
  }, [localComputers.error, hasSession]);
  // The Console document reaches this phone's own employee as one more device.
  // Unused until the Console addresses a request to the phone's device id.
  const localDeviceScope = useMemo(() => ({ account: isSwitchingAccount ? null : mobileComputerAccount }),
    [computerAdmissionSelectionKey, isSwitchingAccount, mobileComputerAccount]);
  const currentLocalDeviceScope = useRef(localDeviceScope);
  currentLocalDeviceScope.current = localDeviceScope;
  const localDeviceRuntime = useRef<{ scope: typeof localDeviceScope; runtime: LocalDeviceRuntime } | null>(null);
  const localDeviceEndpoint = useMemo(() => createLocalDeviceEndpoint({
    origin: TRUSTED_MOBILE_WEB_ORIGIN, token: ExpoCrypto.randomUUID(),
    current: () => Boolean(localDeviceScope.account) && currentLocalDeviceScope.current === localDeviceScope,
    runtime: () => localDeviceRuntime.current?.scope === localDeviceScope ? localDeviceRuntime.current.runtime : null,
    send: script => chatWebViewRef.current?.injectJavaScript(script),
  }), [localDeviceScope]);
  useEffect(() => () => localDeviceEndpoint.reset(), [localDeviceEndpoint]);
  const publishLocalDeviceRuntime = useCallback((runtime: LocalDeviceRuntime | null) => {
    if (!localDeviceScope.account || currentLocalDeviceScope.current !== localDeviceScope) return;
    const previous = localDeviceRuntime.current;
    if (runtime ? previous?.scope === localDeviceScope && previous.runtime === runtime : previous?.scope !== localDeviceScope) return;
    localDeviceRuntime.current = runtime ? { scope: localDeviceScope, runtime } : null;
    localDeviceEndpoint.runtimeChanged();
  }, [localDeviceEndpoint, localDeviceScope]);

  const effectiveMobileWebRouteEmployeeId = mobileWebRouteEmployeeId;
  const effectiveMobileWebChatTarget = useMemo<ActiveChatTarget | null>(() => {
    if (!hasSession || !initialLinkHydrationReady || !mobileWebChatDeviceId) {
      return null;
    }
    if (matchesNotificationChatScope(notificationChatTarget, mobileWebChatDeviceId)) {
      return notificationChatTarget;
    }
    if (scopedChatTarget?.deviceId?.trim() === mobileWebChatDeviceId) {
      return scopedChatTarget;
    }
    return {
      employeeId: effectiveMobileWebRouteEmployeeId,
      title: 'Chat',
      deviceId: mobileWebChatDeviceId,
      surface: 'chat',
    };
  }, [
    effectiveMobileWebRouteEmployeeId,
    hasSession,
    initialLinkHydrationReady,
    mobileWebChatDeviceId,
    notificationChatTarget,
    scopedChatTarget,
  ]);
  // Native WebView source is a launch request. In-WebView route changes update
  // scopedChatTarget for bridge state, but must not navigate the WebView again.
  const notificationLaunchRouteKey = notificationChatTarget
    ? [
        notificationChatTarget.deviceId,
        notificationChatTarget.employeeId,
        notificationChatTarget.sessionId,
        notificationChatTarget.mode,
        notificationChatTarget.audit,
        notificationChatTarget.loginToken,
        notificationChatTarget.pipeline?.pipelineId,
        notificationChatTarget.pipeline?.runId,
        notificationChatTarget.pipeline?.attemptId,
        notificationChatTarget.task?.taskId,
        notificationChatTarget.task?.action,
      ].join('|')
    : null;
  const scopedLaunchRouteKey = launchScopedChatTarget
    ? [
        launchScopedChatTarget.deviceId,
        launchScopedChatTarget.employeeId,
        launchScopedChatTarget.sessionId,
        launchScopedChatTarget.mode,
        launchScopedChatTarget.audit,
        launchScopedChatTarget.loginToken,
        launchScopedChatTarget.pipeline?.pipelineId,
        launchScopedChatTarget.pipeline?.runId,
        launchScopedChatTarget.pipeline?.attemptId,
        launchScopedChatTarget.task?.taskId,
      ].join('|')
    : null;
  const mobileWebChatSource = useMemo(() => {
    if (!remoteAuthBootstrapReady || !hasSession || hasNoAccessibleEmployees) {
      return null;
    }
    const rendererEntry = (QA_NATIVE_RUNTIME_UI_ORIGIN || __DEV__) && haveSameOrigin(NATIVE_RUNTIME_UI_HOST_URL, REMOTE_SURFACE_HOST_URL)
      ? new URL('/remote-access?client=mobile', NATIVE_RUNTIME_UI_HOST_URL).toString()
      : null;
    const cachedSource = webViewSourceCacheRef.current;
    // Keep the document stable during native state updates, but let an explicit
    // recovery reload build a fresh source and cache-busting URL.
    if (cachedSource && cachedSource.reloadKey === webViewReloadKey && cachedSource.rendererEntry === rendererEntry) {
      return cachedSource.source;
    }
    if (!initialLinkHydrationReady || !mobileWebChatDeviceId) {
      return cachedSource?.source ?? null;
    }
    // External links may arrive before native selection catches up. Keep the
    // existing WebView until the requested device is selected.
    const pendingLaunchTarget = notificationChatTarget ?? launchScopedChatTarget;
    if (
      pendingLaunchTarget &&
      pendingLaunchTarget.deviceId?.trim() !== mobileWebChatDeviceId &&
      (!rosterAccount || remoteDevices.some(device => device.deviceId === pendingLaunchTarget.deviceId)) &&
      (!cachedSource || cachedSource.launchRevision !== externalLaunchRevision)
    ) {
      return cachedSource?.source ?? null;
    }
    const launchTarget = matchesNotificationChatScope(notificationChatTarget, mobileWebChatDeviceId)
      ? notificationChatTarget
      : launchScopedChatTarget?.deviceId?.trim() === mobileWebChatDeviceId
        ? launchScopedChatTarget
        : null;
    const routeTarget = resolveMobileWebViewReloadTarget({
      isRecovery: Boolean(
        cachedSource &&
        cachedSource.reloadKey !== webViewReloadKey &&
        cachedSource.launchRevision === externalLaunchRevision &&
        !launchTarget?.openLoadingImmediately
      ),
      currentTarget: scopedChatTargetRef.current,
      launchTarget,
      deviceId: mobileWebChatDeviceId,
    });
    const scopedUri = buildMobileRemoteChatUrl(routeTarget?.employeeId ?? effectiveMobileWebRouteEmployeeId, {
      deviceId: mobileWebChatDeviceId,
      sessionId: routeTarget?.sessionId,
      mode: routeTarget?.mode,
      audit: routeTarget?.audit,
      loginToken: routeTarget?.loginToken,
      pipeline: routeTarget?.pipeline,
      task: routeTarget?.task,
      cacheBust: `${APP_VERSION}-${webViewRuntimeCacheBustRef.current}-${webViewReloadKey}`,
    });
    // The Dev/QA renderer is static source; its worker does not own
    // production device registrations. Native scope and the existing SPA launch
    // bridge select the authorized account/device after this document loads.
    const rendererLaunchUrl = rendererEntry ? new URL(rendererEntry) : null;
    // Root discovery must not replace the native device restored from the vault.
    // This URL is cached once; employee swaps still use the retained route bridge.
    if (rendererLaunchUrl) {
      rendererLaunchUrl.searchParams.set('deviceId', mobileWebChatDeviceId);
      const launchParams = new URL(scopedUri).searchParams;
      for (const key of ['employeeId', 'sessionId', 'mode', 'audit', 'settings', 'pipelineId', 'pipelineRunId', 'pipelineAttemptId']) {
        const value = launchParams.get(key);
        if (value) rendererLaunchUrl.searchParams.set(key, value);
      }
      if (routeTarget?.pipeline) rendererLaunchUrl.searchParams.set('settings', 'pipelines');
      if (routeTarget?.sessionId) rendererLaunchUrl.searchParams.set('view', 'chat');
    }
    const uri = rendererLaunchUrl?.toString() ?? scopedUri;
    // Android uses the verified native account bridge; an inline session form can remain at about:blank.
    const sessionSyncSource = Platform.OS !== 'android' && haveSameOrigin(REMOTE_SURFACE_HOST_URL, API_BASE_URL)
      ? buildMobileWebSessionSyncSource({
          targetUrl: uri,
          publicSessionId: publicSessionIdRef.current,
          csrfToken: csrfTokenRef.current,
          accessToken: accessTokenRef.current,
          refreshToken: refreshTokenRef.current,
          accessTokenExpiresAt: accessExpiryRef.current,
        })
      : null;
    const source = sessionSyncSource ?? {
      uri,
      headers: {
        ...buildAuthHeaders(),
        'X-Aglit-Mobile-Client': '1',
      },
    };
    webViewSourceCacheRef.current = {
      source,
      reloadKey: webViewReloadKey,
      rendererEntry,
      launchRevision: launchTarget && externalLaunchRevision > 0 &&
        cachedSource?.launchRevision !== externalLaunchRevision
        ? -1
        : externalLaunchRevision,
    };
    return source;
  }, [
    buildAuthHeaders,
    externalLaunchRevision,
    effectiveMobileWebRouteEmployeeId,
    hasNoAccessibleEmployees,
    hasSession,
    initialLinkHydrationReady,
    mobileWebChatDeviceId,
    notificationLaunchRouteKey,
    remoteAuthBootstrapReady,
    remoteDevices,
    rosterAccount,
    scopedLaunchRouteKey,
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
    if (!hasSession || !mobileWebChatDeviceId) {
      return null;
    }
    return buildMobileRemoteChatUrl(
      effectiveMobileWebChatTarget?.employeeId ?? effectiveMobileWebRouteEmployeeId,
      {
        deviceId: mobileWebChatDeviceId,
        sessionId: effectiveMobileWebChatTarget?.sessionId,
        mode: effectiveMobileWebChatTarget?.mode,
        audit: effectiveMobileWebChatTarget?.audit,
        loginToken: effectiveMobileWebChatTarget?.loginToken,
        pipeline: effectiveMobileWebChatTarget?.pipeline,
        task: effectiveMobileWebChatTarget?.task,
      }
    );
  }, [
    effectiveMobileWebRouteEmployeeId,
    effectiveMobileWebChatTarget,
    hasSession,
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
  // Fast Refresh recomputes memo factories while retaining the WebView. Keep
  // its signing scope stable until the actual account/device/document changes.
  const nativeSessionBinding = JSON.stringify([
    mobileWebChatDeviceId,
    userEmail?.trim().toLowerCase() ?? null,
    hasSession,
    webViewReloadKey,
    remoteSessionCookieResetKey,
  ]);
  const nativeSessionIdentityRef = useRef<{ binding: string; scopeId: string } | null>(null);
  if (nativeSessionIdentityRef.current?.binding !== nativeSessionBinding) {
    nativeSessionIdentityRef.current = { binding: nativeSessionBinding, scopeId: generateNonce() };
  }
  const nativeSessionScopeId = nativeSessionIdentityRef.current.scopeId;
  const nativeSessionScopeRef = useRef<{
    scopeId: string;
    accountId: string | null;
    deviceId: string | null;
  }>({
    scopeId: nativeSessionScopeId,
    accountId: userEmail,
    deviceId: mobileWebChatDeviceId ?? null,
  });
  nativeSessionScopeRef.current = {
    scopeId: nativeSessionScopeId,
    accountId: hasSession ? (userEmail?.trim().toLowerCase() ?? null) : null,
    deviceId: mobileWebChatDeviceId ?? null,
  };
  const webSessionRecovery = useMobileWebSessionRecovery(chatWebViewRef);
  const sessionRepairInflightRef = useRef<{ scopeId: string; promise: Promise<boolean> } | null>(
    null
  );
  const nativeRepairFallbackRef = useRef<{ scopeId: string; retryAt: number } | null>(null);
  const acceptedWebSessionScopeRef = useRef<string | null>(null);
  const mobileWebBridgeScript = useMemo(
    () =>
      buildMobileWebViewBridgeScript({
        currentAccessToken: accessTokenRef.current,
        userEmail,
        nativeSessionScopeId,
        requiresNativeDeviceVerification: Boolean(mobileWebChatDeviceId && nativeVerificationRequiredRef.current.has(mobileWebChatDeviceId)),
        publicSessionIdToRestore: publicSessionIdRef.current,
        csrfTokenToRestore: csrfTokenRef.current,
        renderedChatTarget: effectiveMobileWebChatTarget,
        surfaceMode: 'chat',
        remoteDeviceId: mobileWebChatDeviceId,
        parseCompositeEmployeeId,
        remoteSessionIdToRestore: mobileWebRemoteSession?.sessionId ?? null,
        remoteSessionTokenToRestore: mobileWebRemoteSession?.sessionToken ?? null,
        verifiedIdentityToRestore: mobileWebRemoteSession?.verifiedAccountId === userEmail?.trim().toLowerCase() &&
          mobileWebRemoteSession?.verifiedIdentityFingerprint
          ? { accountId: mobileWebRemoteSession.verifiedAccountId, fingerprint: mobileWebRemoteSession.verifiedIdentityFingerprint }
          : undefined,
        remoteSessionCookieResetKey,
        remoteApiBaseUrl: mobileWebRemoteApiBaseUrl,
        clientInstanceIdToRestore: clientInstanceIdRef.current,
        signingKeysToRestore: signingKeysRef.current,
        encryptionKeysToRestore: encryptionKeysRef.current,
        webGaMeasurementId: WEB_GA_MEASUREMENT_ID,
        iosGaMeasurementId: IOS_GA_MEASUREMENT_ID,
        androidGaMeasurementId: ANDROID_GA_MEASUREMENT_ID,
      }),
    [
      accessTokenVersion,
      nativeVerificationRevision,
      nativeSessionScopeId,
      effectiveMobileWebChatTarget,
      mobileWebChatDeviceId,
      mobileWebRemoteApiBaseUrl,
      mobileWebRemoteSession,
      remoteSessionCookieResetKey,
      userEmail,
      clientInstanceIdRef.current,
      signingKeysRef.current?.publicKeyBase64,
      encryptionKeysRef.current?.publicKeyBase64,
    ]
  );
  // The token in the script the page last received. The page installs a new script in its own
  // effect, which React runs before this one.
  const pageSessionTokenRef = useRef<string | null>(null);
  useEffect(() => {
    pageSessionTokenRef.current = mobileWebRemoteSession?.sessionToken ?? null;
  }, [mobileWebRemoteSession]);

  useEffect(() => {
    const cached = webViewSourceCacheRef.current;
    if (!isMobileWebDocumentLoaded || !cached || cached.launchRevision === externalLaunchRevision || !mobileWebChatDeviceId) return;
    const target = notificationChatTarget ?? launchScopedChatTarget;
    if (!target || target.deviceId?.trim() !== mobileWebChatDeviceId) return;
    const path = buildMobileRemoteChatPath(target.employeeId ?? effectiveMobileWebRouteEmployeeId, {
      deviceId: mobileWebChatDeviceId, sessionId: target.sessionId, mode: target.mode,
      audit: target.audit, loginToken: target.loginToken, pipeline: target.pipeline, task: target.task,
    });
    const receipt = {
      type: 'mobileExternalRouteApplied',
      revision: externalLaunchRevision,
      reloadKey: cached.reloadKey,
      deviceId: mobileWebChatDeviceId,
      scopeId: nativeSessionScopeId,
    };
    const applyRoute = () => {
      if (webViewSourceCacheRef.current !== cached || cached.launchRevision === externalLaunchRevision ||
          nativeSessionScopeRef.current.scopeId !== receipt.scopeId ||
          (activeRemoteDeviceIdRef.current && activeRemoteDeviceIdRef.current !== mobileWebChatDeviceId)) return;
      injectSafeMobileJavaScript(chatWebViewRef.current, 'external-chat-navigation', `
        // Skip only the session handoff documents. The Console landing page is
        // also at "/" (with client=mobile) and must accept the route.
        if (location.pathname === ${JSON.stringify(ACCOUNT_SESSION_SYNC_PATH)} ||
            (location.pathname === '/' && new URLSearchParams(location.search).get('client') !== 'mobile')) return;
        var target = new URL(${JSON.stringify(path)}, location.href);
        // Employee routes take their device from the history scope, not the query;
        // without it a root-agent chat resolves to whichever computer the roster picks.
        var query = target.searchParams;
        var route = target.pathname + target.search + target.hash;
        var current = new URL(location.href);
        current.searchParams.delete('_mobileSurface');
        var commit = route === current.pathname + current.search + current.hash
          ? 'replaceState' : 'pushState';
        history[commit]({ aglitRemoteRouteScope: {
          deviceId: ${JSON.stringify(mobileWebChatDeviceId)},
          employeeId: query.get('employeeId'), sessionId: query.get('sessionId'),
        } }, '', route);
        var appliedRouteUrl = location.href;
        ${mobileWebBridgeScript}
        window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
        window.dispatchEvent(new Event('aglitMobileBridgeRuntimeUpdated'));
        window.ReactNativeWebView.postMessage(JSON.stringify({
          ...${JSON.stringify(receipt)}, url: appliedRouteUrl,
        }));
      `);
    };
    applyRoute();
    // Native injection is asynchronous. Give the current document another
    // chance if it changed or the bridge was unavailable during the first call.
    const retry = setTimeout(applyRoute, 1000);
    return () => clearTimeout(retry);
  }, [externalLaunchRevision, isMobileWebDocumentLoaded, mobileWebChatDeviceId, mobileWebChatSource, notificationChatTarget, launchScopedChatTarget, effectiveMobileWebRouteEmployeeId, mobileWebBridgeScript, nativeSessionScopeId]);

  const handleMobileExternalRouteApplied = useCallback((receipt: {
    revision?: unknown;
    reloadKey?: unknown;
    deviceId?: unknown;
    scopeId?: unknown;
    url?: unknown;
  }) => {
    const cached = webViewSourceCacheRef.current;
    const scope = nativeSessionScopeRef.current;
    if (!cached || cached.launchRevision === externalLaunchRevision ||
        receipt.revision !== externalLaunchRevision || receipt.reloadKey !== cached.reloadKey ||
        receipt.scopeId !== scope.scopeId || receipt.deviceId !== scope.deviceId ||
        (activeRemoteDeviceIdRef.current && receipt.deviceId !== activeRemoteDeviceIdRef.current) ||
        typeof receipt.url !== 'string' || !isTrustedMobileWebUrl(receipt.url, TRUSTED_MOBILE_WEB_ORIGIN)) return;
    const appliedUrl = receipt.url;
    cached.launchRevision = externalLaunchRevision;
    setNotificationChatTarget(target => {
      if (!target || target.deviceId !== receipt.deviceId || target.sessionId) return target;
      return reconcileNotificationChatTargetForUrl(target, appliedUrl);
    });
  }, [externalLaunchRevision]);

  // On a cold launch the route above can reach the document before the Console
  // has started; its startup then rewrites the URL to the default new chat and
  // the receipt has already closed the launch. Until the web runtime confirms
  // the tapped chat (openLoadingImmediately clears), put the route back whenever
  // the page has left it. Bounded, so an unavailable chat cannot pin the page.
  const pendingNotificationChatSessionId = notificationChatTarget?.openLoadingImmediately
    ? notificationChatTarget.sessionId?.trim() || null : null;
  useEffect(() => {
    const target = notificationChatTarget;
    // Not gated on the document-loaded flag: a navigation WebKit starts but never
    // finishes (same-document or cancelled) leaves that flag false for good, and
    // the script below already refuses to act on a handoff document.
    if (!pendingNotificationChatSessionId || !target ||
        !mobileWebChatDeviceId || target.deviceId?.trim() !== mobileWebChatDeviceId) return;
    const deviceId = mobileWebChatDeviceId;
    const path = buildMobileRemoteChatPath(target.employeeId ?? effectiveMobileWebRouteEmployeeId, {
      deviceId, sessionId: pendingNotificationChatSessionId, mode: target.mode, audit: target.audit,
    });
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      if (attempts > 12 || (activeRemoteDeviceIdRef.current && activeRemoteDeviceIdRef.current !== deviceId)) {
        clearInterval(timer);
        return;
      }
      injectSafeMobileJavaScript(chatWebViewRef.current, 'notification-chat-route-retry', `
        if (location.pathname === ${JSON.stringify(ACCOUNT_SESSION_SYNC_PATH)} ||
            (location.pathname === '/' && new URLSearchParams(location.search).get('client') !== 'mobile')) return;
        var target = new URL(${JSON.stringify(path)}, location.href);
        var current = new URL(location.href);
        var onRoute = current.pathname === target.pathname &&
          current.searchParams.get('deviceId') === target.searchParams.get('deviceId') &&
          current.searchParams.get('employeeId') === target.searchParams.get('employeeId') &&
          current.searchParams.get('sessionId') === target.searchParams.get('sessionId');
        // The URL can already name the chat while the Console never heard about
        // it; tell it again either way until it confirms the chat.
        if (!onRoute) history.pushState({ aglitRemoteRouteScope: {
          deviceId: ${JSON.stringify(deviceId)},
          employeeId: target.searchParams.get('employeeId'), sessionId: target.searchParams.get('sessionId'),
        } }, '', target.pathname + target.search + target.hash);
        window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
        window.dispatchEvent(new Event('aglitMobileBridgeRuntimeUpdated'));
      `);
    }, 1500);
    return () => clearInterval(timer);
  }, [pendingNotificationChatSessionId, notificationLaunchRouteKey, mobileWebChatDeviceId, effectiveMobileWebRouteEmployeeId]);

  const acceptWebSessionSnapshot = useCallback(
    async (value: unknown): Promise<boolean> => {
      const scope = nativeSessionScopeRef.current;
      const snapshot = readMobileWebSessionSnapshot(value, {
        ...scope,
        clientEncryptionPublicKey: encryptionKeysRef.current?.publicKeyBase64 ?? null,
      });
      if (!snapshot || snapshot.deviceId !== activeRemoteDeviceIdRef.current) return false;
      const keys = encryptionKeysRef.current;
      const signingKeys = signingKeysRef.current;
      if (!keys?.privateKeyBase64 || !keys.publicKeyBase64 || !signingKeys?.publicKeyBase64 || !scope.accountId) return false;
      const { deviceId } = snapshot;
      const sessionAtStart = remoteSessionByDeviceRef.current[deviceId];
      const computerIsListed = () =>
        readRemoteDevices(scope.accountId!)?.some(device => device.deviceId === deviceId);
      const listedAtStart = computerIsListed();
      // Removing a computer deletes its session first and reloads the list afterwards. A changed
      // identity also deletes the session, but waits for exactly this kind of commit.
      const computerWasRemoved = () => (listedAtStart !== false && computerIsListed() === false) ||
        Boolean(sessionAtStart && !remoteSessionByDeviceRef.current[deviceId] &&
          !nativeVerificationRequiredRef.current.has(deviceId));
      const bindingIsCurrent = () => !accountSwitchInFlightRef.current &&
        notificationRevokedAccountRef.current !== scope.accountId &&
        nativeSessionScopeRef.current.accountId === scope.accountId &&
        encryptionKeysRef.current?.privateKeyBase64 === keys.privateKeyBase64 &&
        signingKeysRef.current?.publicKeyBase64 === signingKeys.publicKeyBase64 &&
        !computerWasRemoved();
      const scopeIsCurrent = () => bindingIsCurrent() &&
        nativeSessionScopeRef.current.scopeId === scope.scopeId &&
        activeRemoteDeviceIdRef.current === deviceId;
      const tokenIssuedAt = readTokenIssuedAt(sessionAtStart, snapshot.sessionToken, snapshot.deviceIdentityProof);
      const isOlder = () => isOlderRemoteSession(deviceId, remoteSessionByDeviceRef.current[deviceId],
        { sessionId: snapshot.sessionId, sessionToken: snapshot.sessionToken, tokenIssuedAt,
          verifiedAccountId: scope.accountId! }, replacedRemoteTokensRef.current);
      const refuseOlderToken = async (): Promise<false> => {
        console.warn('[mobile-web-shell] Refused a remote session from the page', { reason: 'older_token',
          deviceId, sessionId: snapshot.sessionId, currentSessionId: remoteSessionByDeviceRef.current[deviceId]?.sessionId });
        // Without the current token the page would keep using the old one until it expires. Reply
        // only after the page has it: a script from before the next render still has the old one.
        const pageIsCurrent = () =>
          pageSessionTokenRef.current === remoteSessionByDeviceRef.current[deviceId]?.sessionToken;
        for (let waited = 0; scopeIsCurrent() && !pageIsCurrent() && waited < 2000; waited += 50)
          await new Promise(resolve => setTimeout(resolve, 50));
        const current = remoteSessionByDeviceRef.current[deviceId];
        if (scopeIsCurrent() && current?.serverPublicKey)
          applyRemoteSessionForDevice(deviceId, { ...current, serverPublicKey: current.serverPublicKey },
            { reloadWebView: false, updateWebView: pageIsCurrent() });
        return false;
      };
      if (isOlder()) return refuseOlderToken();
      const registeredDeviceFingerprint = readRemoteDevices(scope.accountId)?.find(device =>
        device.deviceId === snapshot.deviceId && device.enabled !== false
      )?.publicKeyFingerprint;
      const verifiedIdentityFingerprint = await verifyMobileDeviceIdentity({
        accountId: scope.accountId,
        registeredDeviceFingerprint,
        expected: {
          deviceId: snapshot.deviceId, sessionId: snapshot.sessionId, sessionToken: snapshot.sessionToken,
          authenticatedEmail: scope.accountId,
          clientEncryptionPublicKey: keys.publicKeyBase64, clientSigningPublicKey: signingKeys.publicKeyBase64,
          serverEncryptionPublicKey: snapshot.serverPublicKey,
        },
        proof: snapshot.deviceIdentityProof,
        clientEnrollment: snapshot.clientEnrollment,
        verifiedIdentityFingerprint: snapshot.verifiedIdentityFingerprint,
        identityVerifiedByUser: snapshot.identityVerifiedByUser,
        isScopeCurrent: bindingIsCurrent,
      }).catch(async error => {
        // Native repair must not accept what this check has just refused.
        if ((error as { code?: string })?.code === 'MOBILE_DEVICE_IDENTITY_CHANGED') {
          console.warn('[mobile-web-shell] Refused a remote session from the page', {
            reason: 'identity_changed', deviceId, sessionId: snapshot.sessionId });
          await requireDeviceVerification(deviceId, sessionAtStart, () => { if (!bindingIsCurrent()) throw error; });
        }
        throw error;
      });
      // Notification storage is enrolled separately after the verified session commit.
      // Its native Keychain failures must not reject the desktop connection.
      let aesKey: ReturnType<typeof deriveAESKey>;
      try {
        aesKey = deriveAESKey(keys.privateKeyBase64, snapshot.serverPublicKey);
      } catch {
        return false;
      }
      const session = {
        sessionId: snapshot.sessionId,
        sessionToken: snapshot.sessionToken,
        tokenIssuedAt,
        serverPublicKey: snapshot.serverPublicKey,
        verifiedIdentityFingerprint,
        verifiedIdentityPublicKey: snapshot.deviceIdentityProof.identityPublicKey,
        verifiedAccountId: scope.accountId,
      };
      // Null when the page may still commit. Checked again after every wait below.
      const refuse = (): Promise<false> | null => {
        if (isOlder()) return refuseOlderToken();
        if (scopeIsCurrent()) return null;
        // The computer has already replaced this phone's previous token. If only the displayed
        // document changed, keep the verified session so the connection survives that token.
        const keep = bindingIsCurrent() && computerIsListed() === true &&
          !nativeVerificationRequiredRef.current.has(deviceId) &&
          remoteSessionByDeviceRef.current[deviceId]?.sessionToken === sessionAtStart?.sessionToken;
        if (keep) {
          const kept = mergeMobileWebSessionMaterial(remoteSessionByDeviceRef.current, deviceId, deviceId, session);
          if (kept) persistRemoteSessionMap(kept);
          // The new document gets the session from its own bridge script.
          if (activeRemoteDeviceIdRef.current === deviceId)
            applyRemoteSessionForDevice(deviceId, session, { reloadWebView: false, updateWebView: false });
        }
        console.warn('[mobile-web-shell] Refused a remote session from the page', {
          reason: keep ? 'document_changed' : 'scope_changed', kept: keep, deviceId, sessionId: session.sessionId });
        return Promise.resolve(false);
      };
      let refusal = refuse();
      if (refusal) return refusal;
      const committedEncryptionKeys = { ...keys, serverPublicKeyBase64: session.serverPublicKey };
      // Verification is complete only after the exact native identity and session
      // survive a cold launch. Never acknowledge a failed or pending vault write.
      await Promise.all([
        SecureStore.setItemAsync(SIGNING_KEYS_STORAGE_KEY, JSON.stringify(signingKeys)),
        SecureStore.setItemAsync(ENCRYPTION_KEYS_STORAGE_KEY, JSON.stringify(committedEncryptionKeys)),
      ]);
      refusal = refuse();
      if (refusal) return refusal;
      const committedMap = mergeMobileWebSessionMaterial(
        remoteSessionByDeviceRef.current, snapshot.deviceId, activeRemoteDeviceIdRef.current, session
      ) ?? remoteSessionByDeviceRef.current;
      await Promise.all([
        SecureStore.setItemAsync(REMOTE_SESSION_MAP_STORAGE_KEY, JSON.stringify(committedMap)),
        SecureStore.setItemAsync(REMOTE_SESSION_ID_STORAGE_KEY, session.sessionId),
        SecureStore.setItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY, session.sessionToken),
      ]);
      refusal = refuse();
      if (refusal) return refusal;
      if (nativeVerificationRequiredRef.current.delete(snapshot.deviceId)) setNativeVerificationRevision(value => value + 1);
      // Publish the complete durable binding together, without another await.
      remoteSessionIdRef.current = session.sessionId;
      remoteSessionTokenRef.current = session.sessionToken;
      encryptionKeysRef.current = { ...keys, serverPublicKeyBase64: session.serverPublicKey };
      derivedAesKeyRef.current = aesKey;
      acceptedWebSessionScopeRef.current = scope.scopeId;
      const next = mergeMobileWebSessionMaterial(
        remoteSessionByDeviceRef.current,
        snapshot.deviceId,
        activeRemoteDeviceIdRef.current,
        session
      );
      if (next) persistRemoteSessionMap(next);
      return true;
    },
    [applyRemoteSessionForDevice, persistRemoteSessionMap, readRemoteDevices, requireDeviceVerification]
  );

  const repairMobileWebRemoteSessionAuthNative = useCallback(
    async (reason?: string): Promise<boolean> => {
      const capturedScopeId = nativeSessionScopeRef.current.scopeId;
      const scopeIsCurrent = () =>
        nativeSessionScopeRef.current.scopeId === capturedScopeId &&
        Boolean(nativeSessionScopeRef.current.accountId);
      const deviceId = mobileWebChatDeviceId?.trim() || activeRemoteDeviceIdRef.current?.trim();
      if (!deviceId || !scopeIsCurrent()) {
        console.warn('[mobile-web-shell] Cannot repair remote session without a device id', {
          reason,
        });
        return false;
      }
      // Only the user can clear a changed identity or changed keys, by verifying the computer again.
      if (nativeVerificationRequiredRef.current.has(deviceId)) {
        console.warn('[mobile-web-shell] Remote session repair needs device verification', {
          deviceId,
          reason,
        });
        return false;
      }
      const repairIsCurrent = () => scopeIsCurrent() && deviceId === activeRemoteDeviceIdRef.current &&
        !nativeVerificationRequiredRef.current.has(deviceId);

      let existingSession: RemoteSessionRecord | undefined = remoteSessionByDeviceRef.current[deviceId];
      const existingSigningKeys = signingKeysRef.current;
      let existingEncryptionKeys = encryptionKeysRef.current;
      if (existingEncryptionKeys?.privateKeyBase64) {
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
          existingEncryptionKeys = null;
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
      const signingKeyAlgorithm = reusableSigningKeys
        ? (existingSigningKeys?.algorithm ?? inferredAlgorithm ?? 'Ed25519')
        : 'Ed25519';
      const encryptionKeys = reusableEncryptionKeys ?? generateECDHKeyPair();
      const clientInstanceId =
        clientInstanceIdRef.current && clientInstanceIdRef.current.trim().length > 0
          ? clientInstanceIdRef.current.trim()
          : generateNonce();
      clientInstanceIdRef.current = clientInstanceId;
      void SecureStore.setItemAsync(CLIENT_INSTANCE_STORAGE_KEY, clientInstanceId).catch(() => {});

      const headers: Record<string, string> = {
        'X-Aglit-Device-Label': 'Mobile Device',
        ...buildAuthHeaders(),
      };

      try {
        console.log('[mobile-web-shell] Repairing remote session auth', {
          deviceId,
          reason,
          hadExistingSession: Boolean(existingSession?.sessionId && existingSession?.sessionToken),
          reusingKeys: canReuseKeys,
        });
        const accountId = nativeSessionScopeRef.current.accountId?.trim().toLowerCase();
        if (!accountId) return false;
        const bootstrap = () => {
          // Another writer may have renewed the session since the first attempt.
          existingSession = remoteSessionByDeviceRef.current[deviceId];
          return bootstrapVerifiedMobileDeviceSession({
            accountId, deviceId, clientInstanceId, previousSession: existingSession,
            inventoryDeviceFingerprint: readRemoteDevices(accountId)?.find(device =>
              device.deviceId === deviceId && device.enabled !== false)?.publicKeyFingerprint,
            signing: { privateKeyBase64: signingKeys.privateKeyBase64,
              publicKeyBase64: signingKeys.publicKeyBase64, algorithm: signingKeyAlgorithm },
            encryption: { privateKeyBase64: encryptionKeys.privateKeyBase64,
              publicKeyBase64: encryptionKeys.publicKeyBase64 },
            headers,
            isCurrent: repairIsCurrent,
            authenticate: requestRemoteAuthenticate,
          });
        };
        let verifiedSession: Awaited<ReturnType<typeof bootstrapVerifiedMobileDeviceSession>>;
        try {
          verifiedSession = await bootstrap();
        } catch (error) {
          if ((error as { status?: number })?.status !== 401 ||
              typeof refreshAccessTokenSafely !== 'function') throw error;
          await refreshAccessTokenSafely();
          verifiedSession = await bootstrap();
        }
        if (!repairIsCurrent()) return false;
        if (!verifiedSession.serverPublicKey || !verifiedSession.verifiedIdentityFingerprint) return false;
        const session = { sessionId: verifiedSession.sessionId,
          sessionToken: verifiedSession.sessionToken,
          serverPublicKey: verifiedSession.serverPublicKey };
        const signingPrivateKey = signingKeys.privateKeyBase64;
        const signingPublicKey = signingKeys.publicKeyBase64;
        const encryptionPrivateKey = encryptionKeys.privateKeyBase64;
        const encryptionPublicKey = encryptionKeys.publicKeyBase64;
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

        if (!repairIsCurrent()) return false;
        const stored = persistRemoteSessionMap({
          ...remoteSessionByDeviceRef.current,
          [deviceId]: verifiedSession,
        })[deviceId];
        // Refresh transport in the retained document, including pending native requests.
        applyRemoteSessionForDevice(deviceId, {
          sessionId: stored.sessionId,
          sessionToken: stored.sessionToken,
          serverPublicKey: stored.serverPublicKey ?? session.serverPublicKey,
        }, {
          reloadWebView: false,
        });
        console.log('[mobile-web-shell] Remote session repair succeeded', {
          deviceId,
          reason,
          sessionId: stored.sessionId,
        });
        return true;
      } catch (error) {
        console.warn('[mobile-web-shell] Remote session repair threw', {
          deviceId,
          reason,
          error,
        });
        if ((error as { code?: string })?.code === 'MOBILE_DEVICE_IDENTITY_CHANGED')
          await requireDeviceVerification(deviceId, existingSession, () => {
            if (!repairIsCurrent()) throw error;
          }).catch(failure => console.warn('[mobile-web-shell] Failed to require device verification', {
            deviceId, reason, error: failure }));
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
      persistRemoteSessionMap,
      readRemoteDevices,
      refreshAccessTokenSafely,
      remoteSessionByDeviceRef,
      requireDeviceVerification,
      signingKeysRef,
    ]
  );

  const repairMobileWebRemoteSessionAuth = useCallback(
    (reason?: string): Promise<boolean> => {
      const scope = nativeSessionScopeRef.current;
      if (
        !scope.accountId ||
        !scope.deviceId ||
        scope.deviceId !== activeRemoteDeviceIdRef.current
      ) {
        return Promise.resolve(false);
      }
      if (sessionRepairInflightRef.current?.scopeId === scope.scopeId) {
        return sessionRepairInflightRef.current.promise;
      }
      const promise = (async () => {
        let hasVaultIdentity = Boolean(
          encryptionKeysRef.current?.privateKeyBase64 &&
          encryptionKeysRef.current.publicKeyBase64 &&
          signingKeysRef.current?.privateKeyBase64 &&
          signingKeysRef.current.publicKeyBase64
        );
        if (hasVaultIdentity) {
          try {
            hasVaultIdentity =
              deriveECDHPublicKeyBase64(encryptionKeysRef.current!.privateKeyBase64) ===
              encryptionKeysRef.current!.publicKeyBase64;
          } catch {
            hasVaultIdentity = false;
          }
        }
        const webReason = reason ?? 'missing_session';
        const tokenAtStart = remoteSessionByDeviceRef.current[scope.deviceId!]?.sessionToken;
        const webResult =
          AppState.currentState === 'active' && hasVaultIdentity && reason !== 'native_material'
            ? await webSessionRecovery.request(scope.deviceId!, webReason)
            : null;
        if (nativeSessionScopeRef.current.scopeId !== scope.scopeId) return false;
        if (webResult === true) return true;
        if (webResult === null) return repairMobileWebRemoteSessionAuthNative(reason);
        // Another writer renewed the session meanwhile, which can be why the page's own was refused.
        const tokenNow = remoteSessionByDeviceRef.current[scope.deviceId!]?.sessionToken;
        if (tokenNow && tokenNow !== tokenAtStart) return true;
        const coolingDown = nativeRepairFallbackRef.current?.scopeId === scope.scopeId &&
          nativeRepairFallbackRef.current.retryAt > Date.now();
        // The page could not replace a dead session, so native tries with its own pairing. The
        // phone often cannot tell a revoked session from an invalid one; the computer refuses
        // revoked keys. A page that timed out may still be repairing, so never compete with it.
        const canFallBack = webResult === false && !coolingDown &&
          ['missing_session', 'invalid_session', 'expired'].includes(webReason);
        console.warn('[mobile-web-shell] The page did not repair the remote session', {
          deviceId: scope.deviceId, reason: webReason,
          outcome: webResult === false ? 'failed' : webResult, coolingDown, nativeFallback: canFallBack });
        if (!canFallBack) return false;
        const repaired = await repairMobileWebRemoteSessionAuthNative(reason);
        nativeRepairFallbackRef.current = repaired ? null
          : { scopeId: scope.scopeId, retryAt: Date.now() + NATIVE_REPAIR_FALLBACK_COOLDOWN_MS };
        return repaired;
      })().finally(() => {
        if (sessionRepairInflightRef.current?.promise === promise)
          sessionRepairInflightRef.current = null;
      });
      sessionRepairInflightRef.current = { scopeId: scope.scopeId, promise };
      return promise;
    },
    [repairMobileWebRemoteSessionAuthNative, webSessionRecovery.request]
  );

  useEffect(() => {
    const receipt = (data: Record<string, string | number | boolean>) => {
      console.info('[NotificationEnrollment]', data);
      void logPushDiagnostic({ apiBaseUrl: API_BASE_URL, appVersion: APP_VERSION },
        `enrollment_${data.stage}`, data);
    };
    // The foreground event below rechecks the roster. Don't keep opening
    // signed computer sessions and scheduling enrollment retries after Home.
    // Receiving pushes, native replies and revocation have separate handlers.
    if (appBackgrounded || !hasSession || isPublicLoginRequired || notificationEnrollmentPausedRef.current || !registeredRecipient ||
        notificationCatalogRef.current.accountId !== registeredRecipient.userEmail ||
        registeredRecipient.userEmail !== userEmail?.trim().toLowerCase()) return;
    const accountId = registeredRecipient.userEmail;
    const controller = new AbortController();
    let disposed = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const accountIsCurrent = () => !disposed && !controller.signal.aborted &&
      !notificationEnrollmentPausedRef.current && notificationRevokedAccountRef.current !== accountId &&
      notificationCatalogRef.current.accountId === accountId &&
      notificationRecipientRef.current === registeredRecipient;
    const scheduleRetry = () => {
      const attempt = notificationEnrollmentRetryRef.current.attempts++;
      const delays = [3000, 10000, 30000];
      if (attempt < delays.length) retryTimer = setTimeout(
        () => setNotificationEnrollmentRevision(value => value + 1), delays[attempt]);
    };
    const run = async () => {
      // Notifications use the app's already paired identity. A second signer
      // would be a new client and need another computer approval on every target.
      // The push recipient retains its separate shared-keychain encryption key.
      if (!remoteAuthBootstrapReady || isRestoringSession ||
          nativeSessionScopeRef.current.accountId !== accountId) return;
      const signing = signingKeysRef.current, encryption = encryptionKeysRef.current;
      const clientInstanceId = clientInstanceIdRef.current;
      if (!clientInstanceId || !signing?.privateKeyBase64 || !signing.publicKeyBase64 ||
          !encryption?.privateKeyBase64 || !encryption.publicKeyBase64) {
        scheduleRetry();
        return;
      }
      const authentication = {
        clientInstanceId,
        signing: { privateKeyBase64: signing.privateKeyBase64, publicKeyBase64: signing.publicKeyBase64,
          algorithm: signing.algorithm },
        encryption: { privateKeyBase64: encryption.privateKeyBase64, publicKeyBase64: encryption.publicKeyBase64 },
      };
      const { signing: clientSigning, encryption: clientEncryption } = authentication;
      const authenticationIsCurrent = () => accountIsCurrent() &&
        nativeSessionScopeRef.current.accountId === accountId &&
        clientInstanceIdRef.current === clientInstanceId &&
        signingKeysRef.current?.publicKeyBase64 === clientSigning.publicKeyBase64 &&
        encryptionKeysRef.current?.publicKeyBase64 === clientEncryption.publicKeyBase64;
      if (!authenticationIsCurrent()) return;
      const deviceIds = JSON.parse(notificationDeviceIdsKey) as string[];
      for (const id of notificationEnrollmentOutcomesRef.current.keys()) {
        if (!notificationCatalogRef.current.deviceIds.has(id)) notificationEnrollmentOutcomesRef.current.delete(id);
      }
      // A change on one computer may warrant a retry, but it does not
      // invalidate every other computer's signed registration.
      const recipientKey = JSON.stringify([registeredRecipient, accessTokenVersion, clientInstanceId,
        clientSigning.publicKeyBase64, clientEncryption.publicKeyBase64]);
      const availability = new Map((JSON.parse(notificationAvailabilityKey) as
        [string, boolean | null, boolean | null][]).map(([id, , healthy]) => [id, healthy] as const));
      const retryKey = JSON.stringify([recipientKey, notificationDeviceIdsKey, notificationAvailabilityKey]);
      if (notificationEnrollmentRetryRef.current.key !== retryKey) {
        notificationEnrollmentRetryRef.current = { key: retryKey, attempts: 0 };
      }
      let nextDevice = 0;
      let retryableFailure = false;
      const results: boolean[] = [];
      const enroll = async (deviceId: string) => {
        const employeeController = new AbortController();
        const abort = () => employeeController.abort();
        controller.signal.addEventListener('abort', abort, { once: true });
        const timeout = setTimeout(abort, 20_000);
        const isCurrent = () => authenticationIsCurrent() && !employeeController.signal.aborted &&
          notificationCatalogRef.current.deviceIds.has(deviceId);
        // Pairing can replace a viewer session without changing the computer's identity pin.
        let viewer = remoteSessionByDeviceRef.current[deviceId];
        const bootstrap = async (preferEnrollment = false) => {
          viewer = remoteSessionByDeviceRef.current[deviceId];
          const verified = await bootstrapVerifiedMobileDeviceSession({
            accountId, deviceId, clientInstanceId, signing: clientSigning, encryption: clientEncryption,
            previousSession: viewer, preferEnrollment,
            headers: buildAuthHeaders(), signal: employeeController.signal, isCurrent,
            // Public auth travels in explicit native headers. A background
            // response must not replace the selected employee's remote cookie.
            authenticate: (target, options) => requestRemoteAuthenticate(target,
              { ...options, credentials: 'omit' }),
          });
          if (!isCurrent()) throw Object.assign(new Error('Notification enrollment scope changed'), { status: 403 });
          const session = followViewerSession(deviceId, verified);
          notificationBootstrapSessionsRef.current.set(deviceId, {
            accountId, authentication, session, viewerSessionId: viewer?.sessionId,
          });
          setNotificationSourceRevision(value => value + 1);
          return session;
        };
        try {
          if (!isCurrent()) return;
          const cached = notificationBootstrapSessionsRef.current.get(deviceId);
          let session = cached?.accountId === accountId &&
            cached.viewerSessionId === viewer?.sessionId &&
            cached.authentication.clientInstanceId === clientInstanceId &&
            cached.authentication.signing.publicKeyBase64 === clientSigning.publicKeyBase64 &&
            cached.authentication.encryption.publicKeyBase64 === clientEncryption.publicKeyBase64
            ? followViewerSession(deviceId, cached.session) : await bootstrap();
          let refreshed = false;
          for (;;) {
            if (!isCurrent()) return;
            const binding = JSON.stringify([recipientKey, availability.get(deviceId), viewer?.sessionId,
              session.sessionId, session.sessionToken, session.serverPublicKey, session.verifiedIdentityFingerprint]);
            const previous = notificationEnrollmentOutcomesRef.current.get(deviceId);
            if (previous?.binding === binding) {
              const age = Date.now() - previous.completedAt;
              if (age >= 0 && age < 60_000) return;
            }
            notificationEnrollmentOutcomesRef.current.delete(deviceId);
            let trusted = false;
            try {
              trusted = await setVerifiedMobileNotificationTrust({
                accountId, deviceId, fingerprint: session.verifiedIdentityFingerprint!,
                publicKeyBase64: session.verifiedIdentityPublicKey!, store: SharedKeychainModule, isCurrent,
              });
            } catch {
              if (!isCurrent()) return;
              throw new NotificationRecipientUpdateError(
                'Verified native notification trust is unavailable', null, true
              );
            }
            if (!isCurrent()) return;
            if (!trusted) throw new NotificationRecipientUpdateError(
              'Verified native notification trust is unavailable', null, true
            );
            try {
              await updateMobileNotificationRecipient({
                action: 'enroll', recipient: registeredRecipient, deviceId, session,
                runtimeBaseUrl: resolveRemoteRuntimeBaseUrlForDevice(deviceId),
                signing: clientSigning, encryption: clientEncryption,
                bearerToken: accessTokenRef.current, headers: buildAuthHeaders(), isCurrent,
                signal: employeeController.signal,
                diagnosticContext: { apiBaseUrl: API_BASE_URL, appVersion: APP_VERSION },
              });
            } catch (error) {
              // Stored sessions can expire independently of the employee selector.
              // Refresh once through the same pinned, authenticated bootstrap.
              if (!refreshed && isCurrent() && error instanceof NotificationRecipientUpdateError &&
                  (error.status === 401 || error.status === 403)) {
                refreshed = true;
                notificationEnrollmentOutcomesRef.current.delete(deviceId);
                session = await bootstrap(true);
                continue;
              }
              throw error;
            }
            if (isCurrent()) notificationEnrollmentOutcomesRef.current.set(deviceId,
              { binding, completedAt: Date.now() });
            results.push(true);
            return;
          }
        } catch (error) {
          results.push(false);
          const status = (error as { status?: number })?.status;
          if (accountIsCurrent() && (employeeController.signal.aborted ||
              (error instanceof NotificationRecipientUpdateError && error.retryable) ||
              status === 408 || status === 429 || (typeof status === 'number' && status >= 500))) {
            retryableFailure = true;
          }
          receipt({ stage: 'employee_finished', outcome: 'unavailable', status: status ?? 0 });
        } finally {
          clearTimeout(timeout);
          controller.signal.removeEventListener('abort', abort);
        }
      };
      // Slow or offline employees have their own budget and cannot block the roster.
      const worker = async () => {
        while (accountIsCurrent() && nextDevice < deviceIds.length) {
          await enroll(deviceIds[nextDevice++]);
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, deviceIds.length) }, worker));
      receipt({ stage: 'batch_finished', disposed, endpoints: deviceIds.length,
        fulfilled: results.filter(Boolean).length, failures: results.filter(result => !result).length });
      if (accountIsCurrent() && retryableFailure) scheduleRetry();
    };
    void run().catch(() => {
      if (accountIsCurrent()) {
        receipt({ stage: 'key_readiness', outcome: 'unavailable' });
        scheduleRetry();
      }
    });
    return () => {
      disposed = true;
      controller.abort();
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [appBackgrounded, registeredRecipient, notificationIdentityPinsKey, userEmail, hasSession,
    remoteAuthBootstrapReady, isRestoringSession, isPublicLoginRequired,
    remoteDevicesAccountId, notificationDeviceIdsKey, notificationAvailabilityKey,
    accessTokenVersion, buildAuthHeaders, notificationEnrollmentRevision, followViewerSession]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        // Retry failed or expired bindings. A brief switch to another app
        // must not force a fresh keychain write and signed POST per employee.
        notificationEnrollmentRetryRef.current.attempts = 0;
        setNotificationEnrollmentRevision(value => value + 1);
      }
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    setAnywhereAccessDialogBindings({
      bootstrapKeys: reason => repairMobileWebRemoteSessionAuth(reason ?? 'bootstrap_keys'),
      repairSessionAuth: repairMobileWebRemoteSessionAuth,
    });
  }, [repairMobileWebRemoteSessionAuth, setAnywhereAccessDialogBindings]);

  // The shared web shell owns device authentication during bootstrap.
  // Native session repair remains available on demand for Voice and reconnects.

  useEffect(() => {
    if (Platform.OS === 'web') {
      return;
    }

    const readVerifiedNotificationSource = (deviceId: string, accountId: string) => {
      const catalog = notificationCatalogRef.current;
      if (catalog.accountId !== accountId || !catalog.deviceIds.has(deviceId)) return null;
      const background = notificationBootstrapSessionsRef.current.get(deviceId);
      const candidates = [background?.accountId === accountId ? followViewerSession(deviceId, background.session) : null,
        remoteSessionByDeviceRef.current[deviceId]];
      return candidates.find(session => session?.verifiedAccountId === accountId &&
        /^[0-9a-f]{64}$/.test(session.verifiedIdentityFingerprint ?? '') &&
        Boolean(session.verifiedIdentityPublicKey)) ?? null;
    };
    const decryptNotificationData = async (
      payload: Record<string, unknown>,
      allowExpired = false
    ): Promise<VerifiedMobileNotificationData | null> => {
      const encryptedPayload = readMobileNotificationEnvelope(payload.encryptedPayload) as
        | { senderPublicKey?: unknown; envelope?: unknown; authentication?: unknown }
        | undefined;
      const accountId = nativeSessionScopeRef.current.accountId;
      const auth = encryptedPayload?.authentication as Record<string, unknown> | undefined;
      const isCurrent = () => !notificationEnrollmentPausedRef.current &&
        Boolean(accountId) && nativeSessionScopeRef.current.accountId === accountId &&
        notificationCatalogRef.current.accountId === accountId &&
        typeof auth?.sourceDeviceId === 'string' &&
        notificationCatalogRef.current.deviceIds.has(auth.sourceDeviceId);
      if (!accountId || !isCurrent() || !encryptedPayload ||
          typeof encryptedPayload.senderPublicKey !== 'string' ||
          !isEncryptedEnvelope(encryptedPayload.envelope)) return null;
      const hex = (bytes: Uint8Array) => Array.from(bytes,
        byte => byte.toString(16).padStart(2, '0')).join('');
      const now = Date.now();
      if (!auth || auth.version !== 1 || typeof auth.sourceDeviceId !== 'string' ||
          !auth.sourceDeviceId || auth.sourceDeviceId.includes('\n') ||
          typeof auth.signature !== 'string' || typeof auth.messageId !== 'string' ||
          !/^[0-9a-f-]{36}$/i.test(auth.messageId) ||
          auth.recipientAccountHash !== hex(sha256(accountId)) ||
          typeof auth.recipientKeyFingerprint !== 'string' ||
          !/^[0-9a-f]{64}$/.test(auth.recipientKeyFingerprint) ||
          typeof auth.createdAt !== 'number' || !Number.isSafeInteger(auth.createdAt) ||
          typeof auth.expiresAt !== 'number' || !Number.isSafeInteger(auth.expiresAt) ||
          auth.createdAt > now + 60000 || (!allowExpired && auth.expiresAt <= now) ||
          auth.expiresAt <= auth.createdAt || auth.expiresAt - auth.createdAt > 86400000) return null;
      const expired = auth.expiresAt <= now;
      const session = readVerifiedNotificationSource(auth.sourceDeviceId, accountId);
      if (session?.verifiedAccountId !== accountId || !session.verifiedIdentityFingerprint ||
          !session.verifiedIdentityPublicKey) return null;
      const canonical = [
        'aglit-notification-v1', auth.sourceDeviceId, auth.recipientAccountHash,
        auth.recipientKeyFingerprint, String(auth.createdAt), String(auth.expiresAt),
        auth.messageId, encryptedPayload.senderPublicKey,
        encryptedPayload.envelope.nonce, encryptedPayload.envelope.ciphertext,
      ].join('\n');
      try {
        if (!await verifyMobileNotificationSource({
          accountId, deviceId: auth.sourceDeviceId,
          fingerprint: session.verifiedIdentityFingerprint,
          publicKeyBase64: session.verifiedIdentityPublicKey,
          canonical, signature: auth.signature, isCurrent,
        })) return null;
        const privateKeyBase64 = await SharedKeychainModule?.getEncryptionKey();
        if (!privateKeyBase64 || !isCurrent()) return null;
        const recipientPublicKey = deriveECDHPublicKeyBase64(privateKeyBase64);
        const keyFingerprint = await deviceIdentityFingerprint(recipientPublicKey, {
          sha256: bytes => hex(sha256(bytes)),
        });
        if (keyFingerprint !== auth.recipientKeyFingerprint || !isCurrent()) return null;
        const aesKey = deriveAESKey(privateKeyBase64, encryptedPayload.senderPublicKey);
        const decrypted = decryptPayload(aesKey, encryptedPayload.envelope);
        if (!decrypted || typeof decrypted !== 'object' || Array.isArray(decrypted) ||
            !isCurrent()) return null;
        const data = decrypted as Record<string, unknown>;
        if (data.type === 'sign_in_requested') {
          const sealed = data.encryptedSignInChallenge as { senderPublicKey?: unknown; envelope?: unknown } | undefined;
          if (typeof sealed?.senderPublicKey !== 'string' || !isEncryptedEnvelope(sealed.envelope)) return null;
          const inner = decryptPayload(deriveAESKey(privateKeyBase64, sealed.senderPublicKey), sealed.envelope);
          if (!inner || typeof inner !== 'object' || Array.isArray(inner) || !isCurrent()) return null;
          if (expired) return null;
          return { ...data, signInChallenge: (inner as Record<string, unknown>).signInChallenge, deviceId: auth.sourceDeviceId };
        }
        return { ...data, deviceId: auth.sourceDeviceId, ...(expired ? { [EXPIRED_NOTIFICATION_MARKER]: true } : {}) };
      } catch {
        return null;
      }
    };

    const handleNotificationResponse = async (
      response: Notifications.NotificationResponse,
      approvalDeadline?: number
    ): Promise<boolean> => {
      const accountId = nativeSessionScopeRef.current.accountId;
      const responseKey = buildMobileNotificationResponseKey(response);
      const handledAt = responseKey
        ? handledNotificationResponsesRef.current.get(responseKey)
        : undefined;
      if (handledAt && Date.now() - handledAt < 60_000) {
        return false;
      }

      const actionIdentifier = response.actionIdentifier;
      const trigger = response.notification.request.trigger as
        | { payload?: Record<string, unknown> }
        | undefined;
      const contentData = response.notification.request.content.data as
        | Record<string, unknown>
        | undefined;
      const rawData = { ...contentData, ...trigger?.payload };
      const isDefaultTap = actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER ||
        (actionIdentifier === 'view_notification' || actionIdentifier === 'view_session');
      // The app's own "chat finished" notifications carry no sender envelope. Only
      // a local (non-push) trigger may open one, and only on a computer this
      // account already lists; it navigates and never writes.
      const requestTrigger = response.notification.request.trigger as { type?: unknown } | null;
      const isLocalChatReply = actionIdentifier === 'reply' &&
        response.notification.request.content.categoryIdentifier === 'local_chat_reply';
      const localTarget = !rawData.encryptedPayload && requestTrigger?.type !== 'push' &&
        (isDefaultTap || isLocalChatReply) ? readChatSessionTarget({
          deviceId: contentData?.deviceId, employeeId: contentData?.employeeId, sessionId: contentData?.sessionId,
        }) : null;
      if (localTarget && (!accountId || notificationCatalogRef.current.accountId !== accountId ||
          !notificationCatalogRef.current.deviceIds.has(localTarget.deviceId))) return false;
      if (localTarget && isDefaultTap) {
        if (responseKey) handledNotificationResponsesRef.current.set(responseKey, Date.now());
        leaveLocalComputer();
        activeRemoteDeviceIdRef.current = localTarget.deviceId;
        setActiveRemoteDeviceId(localTarget.deviceId);
        setExternalLaunchRevision(value => value + 1);
        setNotificationChatTarget({
          ...localTarget, mode: null, audit: false, loginToken: null,
          title: 'Session', surface: 'chat', openLoadingImmediately: true,
        });
        return false;
      }
      // A notification left in the tray past its envelope lifetime still opens
      // its chat or run; replies, approvals and to-do writes require a live one.
      const notificationData: VerifiedMobileNotificationData | null = localTarget
        ? { ...localTarget, type: 'session_completed' }
        : await decryptNotificationData(rawData, isDefaultTap);
      if (!notificationData || !accountId || accountId !== nativeSessionScopeRef.current.accountId) {
        console.warn('[Notifications] Ignoring notification without current-account sender proof');
        return false;
      }
      if (notificationData[EXPIRED_NOTIFICATION_MARKER] === true && !isDefaultTap) {
        console.warn('[Notifications] Ignoring an action on an expired notification', { actionIdentifier });
        return false;
      }
      if (responseKey) {
        handledNotificationResponsesRef.current.set(responseKey, Date.now());
      }
      if (notificationData.type === 'sign_in_requested') {
        if (isDefaultTap) showMobileSignInChallenge(notificationData, true);
        return false;
      }
      const action = readMobileNotificationAction(
        notificationData,
        isDefaultTap ? 'view_notification' : actionIdentifier,
        response.userText
      );
      if (!action) {
        console.warn('[Notifications] Ignoring an incomplete or unsupported action', { actionIdentifier });
        return false;
      }

      if (action.kind === 'open_pipeline') {
        leaveLocalComputer();
        activeRemoteDeviceIdRef.current = action.target.deviceId;
        setActiveRemoteDeviceId(action.target.deviceId);
        setExternalLaunchRevision(value => value + 1);
        const { pipelineId, runId, attemptId, deviceId, employeeId } = action.target;
        setNotificationChatTarget({
          deviceId, employeeId, title: 'Workflow result', surface: 'chat',
          pipeline: { pipelineId, runId, attemptId }, openLoadingImmediately: true,
        });
        return false;
      }

      if (action.kind === 'open_task') {
        const { deviceId, ...task } = action.target;
        leaveLocalComputer();
        activeRemoteDeviceIdRef.current = deviceId;
        setActiveRemoteDeviceId(deviceId);
        setExternalLaunchRevision(value => value + 1);
        setNotificationChatTarget({
          deviceId, employeeId: '', title: 'Task', surface: 'chat',
          task, openLoadingImmediately: true,
        });
        return false;
      }

      const openNotificationChat = (target: NotificationChatTarget, followUp: string | null) => {
        if (accountId !== nativeSessionScopeRef.current.accountId) return;
        leaveLocalComputer();
        activeRemoteDeviceIdRef.current = target.deviceId;
        setActiveRemoteDeviceId(target.deviceId);

        // Save the verified destination before the selected device's session is
        // restored. On a cold start or device switch, repair still sees the old
        // native scope and can return false; consuming the tap there loses the chat.
        // The shared chat bootstrap restores auth for this explicit target.
        setExternalLaunchRevision(value => value + 1);
        setNotificationChatTarget({
          ...target,
          title: 'Session',
          initialSessionSnapshot:
            buildMobileNotificationSessionSnapshot(notificationData, target, {
              title:
                typeof notificationData.title === 'string'
                  ? notificationData.title.trim() || 'Session'
                  : 'Session',
            }) ?? undefined,
          pendingSessionReply: followUp
            ? {
                id:
                  responseKey ?? `notification-reply:${target.sessionId}:${Date.now().toString(36)}`,
                responseKey,
                message: followUp,
              }
            : null,
          surface: 'chat',
          openLoadingImmediately: true,
        });
      };

      const isSuggestedReply = Platform.OS === 'ios' && action.kind === 'reply' && Boolean(action.question) &&
        response.notification.request.content.categoryIdentifier === 'session_clarification' &&
        /^reply_suggestion_[0-3]$/.test(actionIdentifier);
      const prepareActionRequest = async (
        deviceId: string, body: unknown, path: string, signal?: AbortSignal, refreshSession = false
      ) => {
        const isCurrent = () => Boolean(accountId) && !signal?.aborted &&
          accountId === nativeSessionScopeRef.current.accountId &&
          !notificationEnrollmentPausedRef.current &&
          accountId === notificationCatalogRef.current.accountId && notificationCatalogRef.current.deviceIds.has(deviceId);
        if (!isCurrent()) throw new Error('Notification action scope changed');

        let remoteSession = remoteSessionByDeviceRef.current[deviceId];
        if (isSuggestedReply && accountId) {
          remoteSession = readVerifiedNotificationSource(deviceId, accountId) ?? remoteSession;
        }
        const signingKeys = signingKeysRef.current;
        const encryptionKeys = encryptionKeysRef.current;
        if (refreshSession || (!isSuggestedReply && approvalDeadline !== undefined) || !remoteSession?.sessionToken ||
            remoteSession.verifiedAccountId !== accountId ||
            !/^[0-9a-f]{64}$/.test(remoteSession.verifiedIdentityFingerprint ?? '') || !remoteSession.serverPublicKey) {
          const clientInstanceId = clientInstanceIdRef.current;
          if (!accountId || !clientInstanceId || !signingKeys?.privateKeyBase64 || !signingKeys.publicKeyBase64 ||
              !encryptionKeys?.privateKeyBase64 || !encryptionKeys.publicKeyBase64) {
            throw new Error('Notification action credentials are unavailable');
          }
          remoteSession = followViewerSession(deviceId, await bootstrapVerifiedMobileDeviceSession({
            accountId, deviceId, clientInstanceId,
            signing: { ...signingKeys, privateKeyBase64: signingKeys.privateKeyBase64, publicKeyBase64: signingKeys.publicKeyBase64 },
            encryption: { privateKeyBase64: encryptionKeys.privateKeyBase64, publicKeyBase64: encryptionKeys.publicKeyBase64 },
            previousSession: readVerifiedNotificationSource(deviceId, accountId) ?? undefined,
            headers: buildAuthHeaders(), signal,
            isCurrent: () => isCurrent() && clientInstanceIdRef.current === clientInstanceId &&
              signingKeysRef.current === signingKeys && encryptionKeysRef.current === encryptionKeys,
            authenticate: (target, options) => requestRemoteAuthenticate(target, { ...options, credentials: 'omit' }),
          }));
        }
        if (!isCurrent() || signingKeysRef.current !== signingKeys || encryptionKeysRef.current !== encryptionKeys ||
            !remoteSession?.sessionToken || remoteSession.verifiedAccountId !== accountId ||
            !/^[0-9a-f]{64}$/.test(remoteSession.verifiedIdentityFingerprint ?? '') ||
            !remoteSession.serverPublicKey || !signingKeys?.privateKeyBase64 || !encryptionKeys?.privateKeyBase64) {
          throw new Error('Notification action credentials are incomplete after repair');
        }

        const prepared = prepareEncryptedRemoteSessionRequest(body, {
          requestContext: { method: 'POST', path },
          signing: signingKeys,
          encryption: {
            ...encryptionKeys,
            serverPublicKeyBase64: remoteSession.serverPublicKey,
          },
          remoteSessionToken: remoteSession.sessionToken,
          bearerToken: accessTokenRef.current,
          headers: buildAuthHeaders(),
          randomBytes: ExpoCrypto.getRandomBytes,
          generateNonce,
          signRequest: ({ privateKeyBase64, dataToSign, algorithm }) =>
            signRawWithKey(privateKeyBase64, dataToSign, algorithm),
          getCachedAesKey: sessionKeyReader(encryptionKeys.privateKeyBase64, remoteSession.serverPublicKey),
        });
        return { ...prepared, readResponse: (response: Response) =>
          readRemoteSessionJsonResponse<{
            success?: boolean; sessionId?: string; error?: unknown;
            result?: { isError?: boolean; success?: boolean; alreadyResolved?: boolean; toolExecutionId?: string };
          }>(response, prepared.decryptResponse) };

      };

      const postActionRequest = async (
        target: ChatSessionTarget,
        request: { url: string; method: string; body?: unknown }
      ) => {
        const controller = approvalDeadline === undefined ? null : new AbortController();
        const timeout = controller && approvalDeadline !== undefined
          ? setTimeout(() => controller.abort(), Math.max(0, approvalDeadline - Date.now()))
          : null;
        const send = async (refreshSession = false) => {
          const prepared = await prepareActionRequest(
            target.deviceId, request.body, request.url, controller?.signal, refreshSession
          );
          if (controller && (!responseKey || Date.now() >= (approvalDeadline ?? 0) ||
              !await SharedKeychainModule?.notificationApprovalDeadline?.(responseKey))) {
            throw new Error('Notification approval expired before submission');
          }
          const catalog = notificationCatalogRef.current;
          if (accountId !== nativeSessionScopeRef.current.accountId || notificationEnrollmentPausedRef.current ||
              catalog.accountId !== accountId || !catalog.deviceIds.has(target.deviceId)) {
            throw new Error('Notification action scope changed');
          }
          const response = await fetch(request.url, {
            method: request.method,
            ...(controller ? { credentials: 'omit' as const, signal: controller.signal } : {}),
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              ...prepared.headers,
            },
            body: JSON.stringify(prepared.jsonBody),
          });
          return { response, prepared };
        };
        try {
          // This indexed answer is bound to one native question, whose resolution
          // is idempotent on the owning device.
          let retried = false;
          let result = await send().catch(error => {
            if (!isSuggestedReply || !(error instanceof TypeError) || controller?.signal.aborted) throw error;
            retried = true;
            return send(true);
          });
          if (isSuggestedReply && !retried && result.response.status === 401 && !controller?.signal.aborted) {
            result = await send(true);
          }
          if (!result.response.ok) throw new Error('Notification action returned HTTP ' + result.response.status);
          return await result.prepared.readResponse(result.response);
        } finally {
          if (timeout !== null) clearTimeout(timeout);
        }
      };

      try {
        if (action.kind === 'open' || action.kind === 'reply') {
          const awaitingReply = await dispatchMobileNotificationChatAction(action, openNotificationChat, async reply => {
            const request = prepareMobileNotificationChatRequest(remoteRuntimeClient, reply);
            const result = await postActionRequest(reply.target, request);
            if (!wasMobileNotificationReplyAccepted(reply, result)) {
              throw new Error('The runtime did not accept the notification reply for this chat');
            }
            console.log('[Notifications] Sent native reply', { sessionId: reply.target.sessionId });
          });
          if (awaitingReply) return true;
        } else if (action.kind === 'approve' || action.kind === 'reject') {
          const request = prepareMobileNotificationChatRequest(remoteRuntimeClient, action);
          const result = await postActionRequest(action.target, request);
          if (result.success === false || result.result?.success === false) {
            throw new Error('Runtime rejected the notification approval');
          }
        } else {
          const args = action.kind === 'add_todo'
            ? { action: 'add', items: action.text.split(/\r?\n|;/).map(item => item.trim()).filter(Boolean) }
            : { action: 'reopen', todoId: action.todoId, reason: action.text };
          const { employeeId, sessionId, deviceId } = action.target;
          const input = {
            jsonrpc: '2.0', id: generateNonce(), method: 'tools/call',
            params: { name: 'p1_todo', arguments: {
              ...args, x_aglit_ai_tool_reason: action.kind === 'add_todo'
                ? 'Adding notification todos' : 'Reopening notification todo',
            } },
            context: { employeeId, sessionId },
          } satisfies RuntimeApiInput<'executeToolPublic'> & {
            jsonrpc: '2.0'; id: string; context: Pick<ChatSessionTarget, 'employeeId' | 'sessionId'>;
          };
          const request = remoteRuntimeClient.prepare(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC, input, { query: { deviceId } });
          const result = await postActionRequest(action.target, request);
          if (result.error || result.success === false || !result.result ||
              result.result.isError || result.result.success === false) {
            throw new Error('Runtime rejected the notification todo action');
          }
        }
        if (responseKey) {
          await SecureStore.setItemAsync(
            'aglit_last_handled_notification_response',
            JSON.stringify({ key: responseKey, handledAt: Date.now() })
          );
        }
      } catch (error) {
        console.warn('[Notifications] Action failed', { actionIdentifier, sessionId: action.target.sessionId, error });
      }
      return false;
    };

    const handleRemoteResponseOnce = async (response: Notifications.NotificationResponse) => {
      // Use the same durable claim/send ledger for Expo's foreground listener,
      // cached response and the headless task; none of them navigate the UI.
      const category = response.notification.request.content.categoryIdentifier ?? '';
      if (Platform.OS === 'android' && response.actionIdentifier === 'reply' &&
          category !== 'local_chat_reply' && SharedKeychainModule?.verifyNotificationPayload) {
        try {
          const { handleAndroidNotificationReply } = require('./notifications/androidNotificationReplyRuntime') as
            typeof import('./notifications/androidNotificationReplyRuntime');
          await handleAndroidNotificationReply(response);
        } catch {
          console.warn('[Notifications] Android background Reply failed');
        } finally {
          await Notifications.clearLastNotificationResponseAsync();
        }
        return;
      }
      const responseKey = buildMobileNotificationResponseKey(response);
      const inFlightKey = responseKey ?? response.notification.request.identifier;
      if (notificationResponsesInFlightRef.current.has(inFlightKey)) return;
      notificationResponsesInFlightRef.current.add(inFlightKey);
      const isSuggestedReply = category === 'session_clarification' &&
        /^reply_suggestion_[0-3]$/.test(response.actionIdentifier);
      const isRetainedNativeAction = Platform.OS === 'ios' && responseKey &&
        (response.actionIdentifier === 'approve' || response.actionIdentifier === 'reject' ||
          (response.actionIdentifier === 'reply' && SharedKeychainModule?.pendingNotificationActions &&
            !['local_chat_reply', 'tool_approval', 'tool_approval_resource'].includes(category)) ||
          (isSuggestedReply && SharedKeychainModule?.pendingNotificationActions)) &&
        SharedKeychainModule?.notificationApprovalDeadline && SharedKeychainModule.finishNotificationApproval;
      let waitingForScope = false;
      try {
        let approvalDeadline: number | undefined;
        if (isRetainedNativeAction) {
          const deadline = await SharedKeychainModule?.notificationApprovalDeadline?.(responseKey);
          if (!deadline || deadline <= Date.now()) {
            await Notifications.clearLastNotificationResponseAsync();
            return;
          }
          approvalDeadline = deadline;
        }
        let pending = pendingNotificationResponsesRef.current.get(inFlightKey);
        if (!pending) {
          pending = { response, expiresAt: approvalDeadline ?? Date.now() + 120000 };
          pendingNotificationResponsesRef.current.set(inFlightKey, pending);
        }
        // A cold-start tap waits for legitimate account and verified endpoint
        // material. Outer notification fields never trigger routing or pairing.
        const trigger = response.notification.request.trigger as
          | { payload?: Record<string, unknown> } | undefined;
        const raw = { ...response.notification.request.content.data, ...trigger?.payload };
        const envelope = readMobileNotificationEnvelope(raw.encryptedPayload) as {
          authentication?: { sourceDeviceId?: unknown };
        } | undefined;
        const source = envelope?.authentication?.sourceDeviceId;
        const account = nativeSessionScopeRef.current.accountId;
        const isDefaultTap = response.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER ||
          (response.actionIdentifier === 'view_notification' || response.actionIdentifier === 'view_session');
        const rosterReady = notificationCatalogRef.current.accountId === account;
        const sourceSession = typeof source === 'string' && account
          ? readVerifiedNotificationSource(source, account) : null;
        if (!account || notificationEnrollmentPausedRef.current ||
            ((isDefaultTap || isSuggestedReply || category === 'local_chat_reply') && !rosterReady) ||
            (typeof source === 'string' && (!sourceSession?.verifiedIdentityPublicKey ||
              sourceSession.verifiedAccountId !== account))) {
          if (Date.now() < pending.expiresAt) {
            waitingForScope = true;
            // A background launch has no foreground roster refresh. Fetch
            // the authenticated inventory once after session restoration.
            if ((isDefaultTap || category === 'local_chat_reply' || typeof source === 'string') &&
                account && remoteAuthBootstrapReady && !isRestoringSession &&
                !isPublicLoginRequired && !rosterReady && !pending.requestedInventory) {
              pending.requestedInventory = true;
              void loadRemoteDevices();
            }
            return;
          }
          await Notifications.clearLastNotificationResponseAsync();
          return;
        }
        if (responseKey) {
          const stored = await SecureStore.getItemAsync('aglit_last_handled_notification_response');
          if (stored) {
            try {
              const parsed = JSON.parse(stored) as { key?: unknown; handledAt?: unknown };
              if (
                parsed.key === responseKey &&
                typeof parsed.handledAt === 'number' &&
                Date.now() - parsed.handledAt < 24 * 60 * 60 * 1000
              ) {
                await Notifications.clearLastNotificationResponseAsync();
                return;
              }
            } catch {
              // Ignore malformed best-effort deduplication state.
            }
          }
        }
        const awaitingSessionReplyDispatch = await handleNotificationResponse(response, approvalDeadline);
        if (!awaitingSessionReplyDispatch) {
          await Notifications.clearLastNotificationResponseAsync();
        }
      } finally {
        notificationResponsesInFlightRef.current.delete(inFlightKey);
        if (!waitingForScope) {
          pendingNotificationResponsesRef.current.delete(inFlightKey);
          if (isRetainedNativeAction && responseKey) {
            await SharedKeychainModule?.finishNotificationApproval?.(responseKey).catch(() => {});
          }
        }
      }
    };

    let responseSubscriptionActive = true;
    const handleResponseOnce = (response: Notifications.NotificationResponse) => responseSubscriptionActive && routeMobileNotificationResponse(response, {
      local: receiveTaskNotification,
      deferLocal: pendingPhoneResponses.remember,
      remote: handleRemoteResponseOnce,
      clearLocalResponse: async () => {
        const latest = await Notifications.getLastNotificationResponseAsync();
        if (latest?.notification.request.identifier === response.notification.request.identifier &&
            latest.actionIdentifier === response.actionIdentifier) {
          await Notifications.clearLastNotificationResponseAsync();
        }
      },
    }).catch(() => console.warn('[Notifications] Could not handle notification response'));
    const subscription = Notifications.addNotificationResponseReceivedListener(response => {
      void handleResponseOnce(response);
    });
    const receivedSubscription = Notifications.addNotificationReceivedListener(notification => {
      const trigger = notification.request.trigger as { payload?: Record<string, unknown> } | undefined;
      void decryptNotificationData({ ...notification.request.content.data, ...trigger?.payload }).then(data => {
        if (data?.type === 'sign_in_requested') showMobileSignInChallenge(data);
      });
    });
    for (const pending of pendingNotificationResponsesRef.current.values()) {
      void handleResponseOnce(pending.response);
    }
    if (receiveTaskNotification) {
      for (const response of pendingPhoneResponses.drain()) void handleResponseOnce(response);
    }
    void Notifications.getLastNotificationResponseAsync().then(response => {
      if (response) void handleResponseOnce(response);
    }).catch(() => console.warn('[Notifications] Could not read last notification response'));
    // Expo's foreground listener can miss a response on a cold iOS launch.
    const pendingNativeActions = SharedKeychainModule?.pendingNotificationActions ??
      SharedKeychainModule?.pendingNotificationApprovals;
    void pendingNativeActions?.().then(responses => {
      for (const response of responses) void handleResponseOnce(response);
    }).catch(() => {});

    return () => { responseSubscriptionActive = false; subscription.remove(); receivedSubscription.remove(); };
  }, [
    activeRemoteDeviceIdRef,
    deriveAESKey,
    encryptionKeysRef,
    remoteSessionByDeviceRef,
    setActiveRemoteDeviceId,
    signingKeysRef,
    hasSession,
    userEmail,
    remoteSessionByDevice,
    registeredRecipient,
    notificationSourceRevision,
    showMobileSignInChallenge,
    rosterAccount,
    remoteDevicesAccountId,
    notificationDeviceIdsKey,
    remoteAuthBootstrapReady,
    isRestoringSession,
    isPublicLoginRequired,
    loadRemoteDevices,
    leaveLocalComputer,
    receiveTaskNotification,
    pendingPhoneResponses,
    followViewerSession,
  ]);

  const repairMobileWebRemoteSessionAuthViaBindings = useCallback(
    (reason?: string, requestedDeviceId?: string) => {
      const normalizedRequestedDeviceId = requestedDeviceId?.trim() || null;
      if (normalizedRequestedDeviceId) {
        if (normalizedRequestedDeviceId !== activeRemoteDeviceIdRef.current)
          return Promise.resolve(false);
      }
      return bootstrapOrRepairAnywhereAccessSession(reason);
    },
    []
  );

  const handleMobileRemoteRouteChanged = useCallback(
    (route: MobileEmployeeRouteTarget) => {
      const pendingLaunch = notificationChatTarget ?? launchScopedChatTarget;
      const cached = webViewSourceCacheRef.current;
      // A previous route on the same computer can still arrive while the
      // WebView is opening a specific notification chat.
      if (notificationChatTarget?.openLoadingImmediately && notificationChatTarget.sessionId &&
          !matchesNotificationChatDestination(notificationChatTarget, route)) return;
      if (pendingLaunch && pendingLaunch.deviceId !== route.deviceId && cached &&
          cached.launchRevision !== externalLaunchRevision) return;
      const currentSelection = useMobileRemoteSelectionStore.getState();
      const employeeScopeChanged = isMobileEmployeeRouteTargetChange(route, {
        deviceId: currentSelection.selectedDeviceId,
      });
      const previousScopedTarget = scopedChatTargetRef.current;
      const employeeId = resolveMobileEmployeeRouteEmployeeId(route, previousScopedTarget);
      const durableRouteSessionId = normalizeDurableMobileChatSessionId(route.sessionId);
      const sameEmployeeScope = previousScopedTarget?.deviceId === route.deviceId;
      // Keep a previous session only for computer/terminal proof surfaces. New-chat
      // and chat landings without a session id must not inherit the last chat.
      const preservedSessionId =
        durableRouteSessionId ??
        (sameEmployeeScope && (route.view === 'computer' || route.view === 'terminal')
          ? previousScopedTarget.sessionId
          : undefined);
      const nextScopedChatTarget: ScopedMobileChatTarget = {
        employeeId,
        title: 'Chat',
        deviceId: route.deviceId,
        ...(preservedSessionId ? { sessionId: preservedSessionId } : {}),
        mode: route.mode,
        surface: 'chat',
      };
      scopedChatTargetRef.current = nextScopedChatTarget;
      setScopedChatTarget(nextScopedChatTarget);
      if (!phoneWasVisible.current) persistScopedMobileChatTarget(nextScopedChatTarget, userEmail);
      setNotificationChatTarget(previous => {
        if (previous?.openLoadingImmediately && previous.sessionId) return previous;
        if (previous?.deviceId.trim() === route.deviceId &&
            (!previous.sessionId || previous.sessionId === preservedSessionId)) return previous;
        return null;
      });
      if (!employeeScopeChanged) {
        return;
      }
      setRemoteSelection({ deviceId: route.deviceId });

      const remoteSession = remoteSessionByDeviceRef.current[route.deviceId] ?? null;
      const completeRemoteSession =
        remoteSession?.sessionId && remoteSession.sessionToken && remoteSession.serverPublicKey
          ? {
              sessionId: remoteSession.sessionId,
              sessionToken: remoteSession.sessionToken,
              serverPublicKey: remoteSession.serverPublicKey,
            }
          : null;
      // Keep the previous native device until this binding commits, so an
      // uncached employee clears the previous employee's remote token/AES key.
      // The web runtime already owns this employee switch. Reapplying the old
      // document bridge here would restore the employee we just left before
      // React commits the new native scope.
      applyRemoteSessionForDevice(route.deviceId, completeRemoteSession, {
        reloadWebView: false,
        updateWebView: false,
      });
    },
    [applyRemoteSessionForDevice, setRemoteSelection, userEmail, notificationChatTarget, launchScopedChatTarget, externalLaunchRevision]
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
  const { handleNativeRealtimeVoiceMessage, stopVoiceForTerminatedRenderer } = useMobileOAuthRealtimeVoice({
    // Native authenticated identity only; no account or key supplied by the WebView is trusted.
    accountId: hasSession && userEmail ? userEmail.trim().toLowerCase() : null,
    deviceId: activeRemoteDeviceId,
    webViewRef: chatWebViewRef,
    requestMicrophonePermission,
    apiBaseUrl: API_BASE_URL,
    buildAuthHeaders,
    resolveCredentials: scope => {
      const accountId = hasSession && userEmail ? userEmail.trim().toLowerCase() : null;
      const session = remoteSessionByDeviceRef.current[scope.deviceId];
      const signing = signingKeysRef.current;
      const encryption = encryptionKeysRef.current;
      if (
        !accountId ||
        !session?.sessionToken ||
        session.verifiedAccountId !== accountId ||
        !/^[0-9a-f]{64}$/.test(session.verifiedIdentityFingerprint ?? '') ||
        !session.serverPublicKey ||
        !signing?.privateKeyBase64 ||
        !encryption?.privateKeyBase64
      ) {
        throw new Error('Reconnect this device before starting Voice.');
      }
      return {
        accountId,
        provider: {
          signing,
          encryption: { ...encryption, serverPublicKeyBase64: session.serverPublicKey },
          remoteSessionToken: session.sessionToken,
          bearerToken: accessTokenRef.current,
          headers: buildAuthHeaders(),
          randomBytes: ExpoCrypto.getRandomBytes,
          generateNonce,
          signRequest: ({ privateKeyBase64, dataToSign, algorithm }) =>
            signRawWithKey(privateKeyBase64, dataToSign, algorithm),
          getCachedAesKey: sessionKeyReader(encryption.privateKeyBase64, session.serverPublicKey),
        },
      };
    },
    runtimeUrl: createMobileVoiceRuntimeUrl(resolveRemoteRuntimeBaseUrlForDevice),
    refreshAccessTokenSafely: async () => {
      await refreshAccessTokenSafely();
    },
    repairRemoteSessionAuth: async (scope, reason) => {
      if (scope.deviceId !== activeRemoteDeviceIdRef.current) return false;
      return repairMobileWebRemoteSessionAuthViaBindings(reason);
    },
  });
  const nativeAccountScopeId = useMemo(generateNonce, [remoteEmployeeAccount, hasSession]);
  const nativeDeviceReadContextRef = useRef<NativeDeviceAssetContext>(null!);
  nativeDeviceReadContextRef.current = {
    accountScopeId: nativeAccountScopeId,
    scopeId: nativeSessionScopeRef.current.scopeId,
    accountId: hasSession && userEmail ? userEmail.trim().toLowerCase() : null,
    deviceIds: remoteDevices.map(device => device.deviceId),
    sessions: remoteSessionByDeviceRef.current,
    signing: signingKeysRef.current,
    encryption: encryptionKeysRef.current,
    headers: buildAuthHeaders(),
    runtimeBaseUrl: resolveRemoteRuntimeBaseUrlForDevice(null),
  };
  // Sessions a computer has just verified. ensureSession checks any other one before using it.
  const nativeEmployeeSessions = useRef(new WeakSet<object>());
  const getNativeDeviceReadContext = useCallback((): NativeDeviceAssetContext => ({
      ...nativeDeviceReadContextRef.current,
      scopeId: nativeSessionScopeRef.current.scopeId,
      accountId: nativeSessionScopeRef.current.accountId,
      sessions: remoteSessionByDeviceRef.current,
      signing: signingKeysRef.current,
      encryption: encryptionKeysRef.current,
      onSessionRejected: (deviceId, session, reason) => {
        nativeEmployeeSessions.current.delete(session);
        console.warn('[mobile-device-session] Computer rejected the session', {
          deviceId, sessionId: session.sessionId, status: 401, reason });
      },
    }), []);
  // Manager operations follow the account and pairing, independently of the
  // remote document currently displayed for approvals or computer control.
  const getNativeEmployeeContext = useCallback((): NativeDeviceAssetContext => {
    const context = getNativeDeviceReadContext();
    return { ...context, scopeId: context.accountScopeId ?? context.scopeId };
  }, [getNativeDeviceReadContext]);
  const readVerifiedAsset = useCallback(async ({ deviceId, path }: { deviceId: string; path: string }) => {
    const context = getNativeEmployeeContext();
    if (!remoteEmployeeAccount || context.accountId !== remoteEmployeeAccount) throw new Error('Employee account scope changed');
    const request = { type: 'nativeDeviceAssetRead', id: 'document-asset', scopeId: context.scopeId, deviceId, path };
    const controller = new AbortController();
    const visibility = watchVisibleRead(controller);
    const getContext = () => ({ ...getNativeEmployeeContext(), signal: controller.signal });
    const read = () => readMobileNativeDeviceRequest(request, getContext) as Promise<{ dataBase64: string; contentType: string }>;
    try {
      return await read();
    } catch (error) {
      const tool = nativeEmployeeToolRef.current;
      if (!tool || controller.signal.aborted || (error as { status?: unknown })?.status !== 401) throw error;
      const current = getNativeEmployeeContext();
      if (current.scopeId !== context.scopeId || current.accountId !== context.accountId) throw error;
      await tool.ensureSession(deviceId, controller.signal, false);
      return await read();
    } finally {
      visibility.remove();
    }
  }, [remoteEmployeeAccount, getNativeEmployeeContext]);
  const openNativeEmployeeVerificationRef = useRef<(deviceId: string) => Promise<void>>(async () => {});
  openNativeEmployeeVerificationRef.current = async deviceId => {
    if (!mobileEmployeeComputers || !("selectRemote" in mobileEmployeeComputers)) throw new Error("Employee verification unavailable");
    await mobileEmployeeComputers.selectRemote({ id: deviceId });
  };
  // Session setup for one computer runs one at a time. Two features asking at once each made a new
  // session, replacing the one the other's request was using, which then failed native_asset_scope_changed.
  const nativeEmployeeSessionSetups = useRef(new Map<string, Promise<unknown>>());
  const nativeEmployeeTool = useMemo(() => remoteEmployeeAccount ? createMobileEmployeeTool(
    getNativeEmployeeContext,
    () => {
      const devices = readRemoteDevices(remoteEmployeeAccount);
      if (remoteEmployeeAccountRef.current !== remoteEmployeeAccount || !devices) throw new Error('Employee list unavailable');
      return devices.map(device => ({ id: device.deviceId, name: device.deviceName,
        team: device.employeeTeam?.name, teamId: device.employeeTeam?.id, teamKind: device.employeeTeam?.kind,
        registrationType: device.registrationType, shared: device.shared }));
    },
    async (deviceId, signal, interactive = true, forceRefresh = false) => {
      for (let pending; (pending = nativeEmployeeSessionSetups.current.get(deviceId));) await pending.catch(() => undefined);
      const setup = (async () => {
      if (signal?.aborted) throw new Error('Employee action stopped');
      const captured = getNativeEmployeeContext();
      const assertCurrent = () => {
        const current = getNativeEmployeeContext();
        if (captured.accountId !== remoteEmployeeAccount || current.accountId !== captured.accountId || current.scopeId !== captured.scopeId ||
            current.signing !== captured.signing || current.encryption !== captured.encryption ||
            remoteEmployeeAccountRef.current !== remoteEmployeeAccount ||
            !readRemoteDevices(remoteEmployeeAccount)?.some(device => device.deviceId === deviceId) ||
            !current.deviceIds.includes(deviceId)) throw new Error('Employee account scope changed');
      };
      assertCurrent();
      const verificationRequired = () => Object.assign(new Error('Verify this computer with the current native keys to reconnect.'),
        { status: 428, code: 'MOBILE_DEVICE_VERIFICATION_REQUIRED', deviceId });
      if (nativeVerificationRequiredRef.current.has(deviceId)) {
        if (interactive) await openNativeEmployeeVerificationRef.current(deviceId);
        throw verificationRequired();
      }
      const old = captured.sessions[deviceId];
      if (forceRefresh && (!old?.sessionToken || !old.serverPublicKey ||
          old.verifiedAccountId !== captured.accountId || !/^[0-9a-f]{64}$/.test(old.verifiedIdentityFingerprint ?? '')))
        throw verificationRequired();
      if (!forceRefresh && old?.sessionToken && nativeEmployeeSessions.current.has(old) && old.serverPublicKey && old.verifiedAccountId === captured.accountId && /^[0-9a-f]{64}$/.test(old.verifiedIdentityFingerprint ?? '')) return;
      const clientInstanceId = clientInstanceIdRef.current;
      if (!clientInstanceId || !captured.signing?.privateKeyBase64 || !captured.signing.publicKeyBase64 ||
          !captured.encryption?.privateKeyBase64 || !captured.encryption.publicKeyBase64) throw new Error('Native client keys unavailable');
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15000);
      const abort = () => controller.abort();
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) controller.abort();
      try {
        const session = await bootstrapVerifiedMobileDeviceSession({
          accountId: remoteEmployeeAccount, deviceId, clientInstanceId, previousSession: old,
          registeredDeviceFingerprint: interactive && !forceRefresh
            ? readRemoteDevices(remoteEmployeeAccount)?.find(device =>
                device.deviceId === deviceId && device.enabled !== false
              )?.publicKeyFingerprint
            : undefined,
          preferEnrollment: forceRefresh,
          signing: { privateKeyBase64: captured.signing.privateKeyBase64, publicKeyBase64: captured.signing.publicKeyBase64, algorithm: captured.signing.algorithm },
          encryption: { privateKeyBase64: captured.encryption.privateKeyBase64, publicKeyBase64: captured.encryption.publicKeyBase64 },
          headers: captured.headers, signal: controller.signal,
          isCurrent: () => { try { assertCurrent(); return !controller.signal.aborted; } catch { return false; } },
          authenticate: (target, options) => requestRemoteAuthenticate(target, { ...options, credentials: 'omit' }),
        });
        assertCurrent();
        // Trust only the session just checked. If a newer one was kept, the next call checks it.
        if (persistRemoteSessionMap({ ...remoteSessionByDeviceRef.current, [deviceId]: session })[deviceId] === session)
          nativeEmployeeSessions.current.add(session);
      } catch (error) {
        // A changed computer identity needs the same re-verification as changed client keys.
        if (['MOBILE_DEVICE_SESSION_KEY_MISMATCH', 'MOBILE_DEVICE_IDENTITY_CHANGED'].includes((error as { code?: string })?.code ?? '')) {
          assertCurrent();
          await requireDeviceVerification(deviceId, old, assertCurrent);
          if (interactive) await openNativeEmployeeVerificationRef.current(deviceId);
          throw verificationRequired();
        }
        if (interactive && error instanceof Error && error.message === 'Device pairing required') {
          assertCurrent();
          await openNativeEmployeeVerificationRef.current(deviceId);
          throw Object.assign(new Error('Complete this computer’s verification in the Aglit app, then retry. The browser reuses that native session.'),
            { status: 428, code: 'MOBILE_DEVICE_VERIFICATION_REQUIRED', deviceId });
        }
        throw error;
      } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
      })();
      nativeEmployeeSessionSetups.current.set(deviceId, setup);
      try { await setup; }
      finally { if (nativeEmployeeSessionSetups.current.get(deviceId) === setup) nativeEmployeeSessionSetups.current.delete(deviceId); }
    }
  ) : undefined, [remoteEmployeeAccount, getNativeEmployeeContext, persistRemoteSessionMap, readRemoteDevices, requireDeviceVerification]);
  nativeEmployeeToolRef.current = nativeEmployeeTool;
  const nativeBrowserSessionBridge = useMemo(() => {
    const origin = browserAccountOrigin(REMOTE_SURFACE_HOST_URL);
    if (!remoteEmployeeAccount || !nativeEmployeeTool || !origin) return undefined;
    return createBrowserNativeSessionBridge({
      accountId: remoteEmployeeAccount, origin, getContext: getNativeEmployeeContext,
      clientInstanceId: () => clientInstanceIdRef.current,
      ensureSession: nativeEmployeeTool.ensureSession,
      commitSession: (deviceId, previous, session) => {
        const context = getNativeEmployeeContext();
        if (context.accountId !== remoteEmployeeAccount || !context.deviceIds.includes(deviceId) ||
            context.sessions[deviceId] !== previous) return false;
        const next = mergeMobileWebSessionMaterial(context.sessions, deviceId, deviceId, session);
        if (next && persistRemoteSessionMap(next)[deviceId] !== session) return false;
        nativeEmployeeSessions.current.add(next ? session : previous);
        return true;
      },
    });
  }, [remoteEmployeeAccount, nativeAccountScopeId, nativeEmployeeTool, getNativeEmployeeContext, persistRemoteSessionMap]);
  useEffect(() => nativeBrowserSessionBridge?.retain(), [nativeBrowserSessionBridge]);

  const nativeDeviceRefreshRef = useRef(new Map<string, Promise<void>>());
  const onNativeDeviceRead = useCallback(async (message: unknown, fromPhone = false, cancelled?: AbortSignal) => {
    const messageType = (message as { type?: unknown })?.type;
    const controller = new AbortController();
    // Settings can wait for a model catalog; the page allows them the same 60 s.
    const timer = setTimeout(() => controller.abort(), messageType === 'nativeDeviceSettings' ? 60000 : 15000);
    const getRequestContext = () => ({ ...(fromPhone ? getNativeEmployeeContext() : getNativeDeviceReadContext()), signal: controller.signal });
    let visibility: ReturnType<typeof AppState.addEventListener> | undefined;
    try {
    if (messageType === 'nativeNotificationDeviceAction') {
      const action = parseMobileNotificationDeviceAction(message);
      const readOnly = action.operation === 'chatMetadata' || action.operation === 'presentation' ||
        action.operation === 'readReviewTask' || action.operation === 'readReviewTodos' ||
        action.operation === 'attentionSnapshot' || action.operation === 'listApprovals' || action.operation === 'readChat';
      if (readOnly) visibility = watchVisibleRead(controller);
      const original = getRequestContext();
      if (original.scopeId !== action.scopeId || !original.deviceIds.includes(action.deviceId)) {
        throw Object.assign(new Error('Verified notification computer unavailable'), { status: 403 });
      }
      const execute = () => executeMobileNotificationDeviceAction(action, getRequestContext);
      const stored = original.sessions[action.deviceId];
      let refreshSession = false;
      // Reuse the pinned session immediately. Only a read can retry after
      // the device rejects an expired session.
      if (stored?.sessionToken && stored.serverPublicKey && stored.verifiedAccountId === original.accountId) {
        try { return await execute(); }
        catch (error) {
          if (!readOnly || controller.signal.aborted || (error as { status?: unknown })?.status !== 401) throw error;
          refreshSession = true;
        }
      }
      if (!nativeEmployeeTool) throw Object.assign(new Error('Verified notification computer unavailable'), { status: 403 });
      const key = JSON.stringify([original.accountId, action.deviceId, action.scopeId, refreshSession, readOnly]);
      let pending = nativeDeviceRefreshRef.current.get(key);
      if (!pending) {
        pending = nativeEmployeeTool.ensureSession(action.deviceId, controller.signal, false, refreshSession);
        nativeDeviceRefreshRef.current.set(key, pending);
        void pending.finally(() => {
          if (nativeDeviceRefreshRef.current.get(key) === pending) nativeDeviceRefreshRef.current.delete(key);
        }).catch(() => {});
      }
      await pending;
      const current = getRequestContext();
      if (current.accountId !== original.accountId || current.scopeId !== original.scopeId ||
          current.signing !== original.signing || current.encryption !== original.encryption) {
        throw Object.assign(new Error('Verified notification account changed'), { status: 403 });
      }
      if (!readOnly) return execute();
      // Keep the timeout and lifecycle subscription through the signed read.
      return await execute();
    }
    if (messageType === 'nativeDeviceTaskCancel' || messageType === 'nativeDeviceTaskList') {
      const list = messageType === 'nativeDeviceTaskList';
      if (list) visibility = watchVisibleRead(controller);
      const action = list ? parseMobileNativeTaskList(message) : parseMobileNativeTaskCancel(message);
      const original = getRequestContext();
      if (!nativeEmployeeTool || original.scopeId !== action.scopeId || !original.deviceIds.includes(action.deviceId)) {
        throw Object.assign(new Error('Verified device action unavailable'), { status: 403 });
      }
      await nativeEmployeeTool.ensureSession(action.deviceId, controller.signal, false);
      const current = getRequestContext();
      if (current.accountId !== original.accountId || current.scopeId !== original.scopeId ||
          current.signing !== original.signing || current.encryption !== original.encryption) {
        throw Object.assign(new Error('Verified device action account changed'), { status: 403 });
      }
      return list
        ? await listMobileNativeDeviceTasks(action as ReturnType<typeof parseMobileNativeTaskList>, getRequestContext)
        : await cancelMobileNativeDeviceTask(action as ReturnType<typeof parseMobileNativeTaskCancel>, getRequestContext);
    }
    if (messageType === 'nativeDeviceSettings') {
      const action = parseMobileNativeDeviceSettings(message);
      // A read stops when the app is hidden or the page gives up; a save keeps going.
      if (action.read) {
        visibility = watchVisibleRead(controller);
        cancelled?.addEventListener('abort', () => controller.abort());
      }
      const original = getRequestContext();
      if (!nativeEmployeeTool || original.scopeId !== action.scopeId || !original.deviceIds.includes(action.deviceId)) {
        throw Object.assign(new Error('Verified device settings unavailable'), { status: 403 });
      }
      let used: RemoteSessionRecord | undefined;
      const send = async (rejected?: RemoteSessionRecord) => {
        // Replace the session only if it is still the rejected one. A second replacement
        // would cancel the call that is already running on the first.
        for (let pending; (pending = nativeEmployeeSessionSetups.current.get(action.deviceId));) await pending.catch(() => undefined);
        used = remoteSessionByDeviceRef.current[action.deviceId];
        await nativeEmployeeTool.ensureSession(action.deviceId, controller.signal, false,
          Boolean(rejected) && used === rejected);
        const current = getRequestContext();
        if (current.accountId !== original.accountId || current.scopeId !== original.scopeId ||
            current.signing !== original.signing || current.encryption !== original.encryption) {
          throw Object.assign(new Error('Verified device settings account changed'), { status: 403 });
        }
        used = current.sessions[action.deviceId];
        return await requestMobileNativeDeviceSettings(action, getRequestContext);
      };
      try { return await send(); }
      catch (error) {
        // A 401 means the computer did not accept the request, so even a save is safe to send once more.
        // A read can also be sent again when another feature replaced its session meanwhile.
        const retry = (error as { status?: unknown })?.status === 401 ||
          (action.read && remoteSessionByDeviceRef.current[action.deviceId] !== used);
        if (controller.signal.aborted || !used || !retry) throw error;
        return await send(used);
      }
    }
    visibility = watchVisibleRead(controller);
    const target = message as { deviceId?: unknown; scopeId?: unknown };
    const originalSession = typeof target?.deviceId === 'string'
      ? remoteSessionByDeviceRef.current[target.deviceId] : null;
    try { return await readMobileNativeDeviceRequest(message, getRequestContext); }
    catch (error) {
      // The reader has already validated the complete bounded contract before any 401.
      if ((error as { status?: unknown })?.status !== 401 || typeof target.deviceId !== 'string') throw error;
    }
    const deviceId = target.deviceId;
    const captured = getNativeDeviceReadContext();
    const assertCurrent = () => {
      if (controller.signal.aborted) throw Object.assign(new Error('Native device read timed out'), { status: 408 });
      const current = getNativeDeviceReadContext();
      if (!captured.accountId || current.accountId !== captured.accountId ||
          current.scopeId !== captured.scopeId || target.scopeId !== captured.scopeId ||
          !current.deviceIds.includes(deviceId) || current.signing !== captured.signing ||
          current.encryption !== captured.encryption) throw Object.assign(new Error('Native device refresh scope changed'), { status: 403 });
    };
    assertCurrent();
    if (remoteSessionByDeviceRef.current[deviceId] === originalSession || !remoteSessionByDeviceRef.current[deviceId]) {
      const key = JSON.stringify([captured.accountId, deviceId, captured.scopeId]);
      let pending = nativeDeviceRefreshRef.current.get(key);
      if (!pending) {
        pending = (async () => {
          const signing = captured.signing;
          const encryption = captured.encryption;
          const clientInstanceId = clientInstanceIdRef.current;
          if (!signing?.privateKeyBase64 || !signing.publicKeyBase64 ||
              !encryption?.privateKeyBase64 || !encryption.publicKeyBase64 || !clientInstanceId) {
            throw Object.assign(new Error('Native client keys unavailable'), { status: 403 });
          }
          const session = await bootstrapVerifiedMobileDeviceSession({
            accountId: captured.accountId!, deviceId, clientInstanceId, previousSession: originalSession,
            signing: { privateKeyBase64: signing.privateKeyBase64, publicKeyBase64: signing.publicKeyBase64,
              algorithm: signing.algorithm },
            encryption: { privateKeyBase64: encryption.privateKeyBase64, publicKeyBase64: encryption.publicKeyBase64 },
            headers: buildAuthHeaders(), signal: controller.signal,
            isCurrent: () => { try { assertCurrent(); return true; } catch { return false; } },
            authenticate: requestRemoteAuthenticate,
          });
          assertCurrent();
          persistRemoteSessionMap({ ...remoteSessionByDeviceRef.current, [deviceId]: session });
        })();
        nativeDeviceRefreshRef.current.set(key, pending);
        void pending.finally(() => {
          if (nativeDeviceRefreshRef.current.get(key) === pending) nativeDeviceRefreshRef.current.delete(key);
        }).catch(() => {});
      }
      await pending;
    }
    assertCurrent();
    return await readMobileNativeDeviceRequest(message, getRequestContext);
    } finally { visibility?.remove(); clearTimeout(timer); }
  }, [getNativeDeviceReadContext, getNativeEmployeeContext, buildAuthHeaders, persistRemoteSessionMap, nativeEmployeeTool]);
  const deviceReadRef = useRef(onNativeDeviceRead);
  deviceReadRef.current = onNativeDeviceRead;
  // The private Mini Computer document has no selected remote session. Bind
  // only notification operations to the same signed-in account as its roster.
  const phoneComputers = useMemo(() => {
    if (!mobileEmployeeComputers || !remoteEmployeeAccount || !mobileEmployeeComputers.listRemote)
      return mobileEmployeeComputers;
    const current = () => {
      const catalog = notificationCatalogRef.current;
      if (AppState.currentState !== 'active' || remoteEmployeeAccountRef.current !== remoteEmployeeAccount ||
          catalog.accountId !== remoteEmployeeAccount || getNativeEmployeeContext().scopeId !== nativeAccountScopeId)
        throw Object.assign(new Error('Notification account unavailable'), { status: 403 });
      return catalog.deviceIds;
    };
    return {
      ...mobileEmployeeComputers,
      async notificationDevices() {
        // The authenticated read updates its ref before React commits the new
        // catalog. Never cache the intersection with the previous render.
        await loadMobileRosterRef.current();
        if (AppState.currentState !== 'active' || remoteEmployeeAccountRef.current !== remoteEmployeeAccount ||
            getNativeEmployeeContext().scopeId !== nativeAccountScopeId)
          throw Object.assign(new Error('Notification account unavailable'), { status: 403 });
        const devices = readRemoteDevices(remoteEmployeeAccount);
        const catalog = notificationCatalogRef.current;
        const enabled = devices?.filter(device => device.enabled !== false);
        if (!enabled || catalog.accountId !== remoteEmployeeAccount ||
            enabled.length !== catalog.deviceIds.size || enabled.some(device => !catalog.deviceIds.has(device.deviceId)))
          throw Object.assign(new Error('Notification roster is refreshing'), { status: 503 });
        return enabled.map(device => ({ id: device.deviceId, name: device.deviceName }));
      },
      async notificationAction(input: unknown) {
        const deviceId = (input as { deviceId?: unknown })?.deviceId;
        if (!input || typeof input !== 'object' || Array.isArray(input) ||
            typeof deviceId !== 'string' || !current().has(deviceId))
          throw Object.assign(new Error('Notification computer unavailable'), { status: 403 });
        const result = await deviceReadRef.current({
          ...input, type: 'nativeNotificationDeviceAction', scopeId: nativeAccountScopeId, id: generateNonce(),
        }, true);
        if (!current().has(deviceId)) throw new Error('Notification computer changed');
        return result;
      },
    };
  }, [mobileEmployeeComputers, remoteEmployeeAccount, nativeAccountScopeId, getNativeEmployeeContext, readRemoteDevices]);
  const { handleWebViewMessage } = useMobileChatWebViewBridge({
    onNativeDeviceRead,
    chatWebViewRef,
    nativeSessionScopeRef,
    renderedChatTargetKey: mobileWebChatStableTargetKey,
    notificationsEnabled,
    sharedKeychainModule: SharedKeychainModule,
    inferSigningAlgorithm,
    deriveAESKey,
    signRawWithKey,
    signRequestWithKey,
    requestCameraPermission,
    requestMicrophonePermission,
    syncRemoteSessionMapForActiveDevice: noop,
    acceptWebSessionSnapshot,
    onWebSessionRepairResult: (result: any) =>
      webSessionRecovery.receive({
        ...result,
        repaired:
          result.repaired === true &&
          acceptedWebSessionScopeRef.current === nativeSessionScopeRef.current.scopeId,
      }),
    closeChatModal: noop,
    closeCurrentView: noop,
    toAbsoluteUrl,
    setRemoteSessionCookieResetKey,
    setLoadedChatTargetKey: noop,
    setChatReady: handleMobileWebViewRenderReady,
    markChatHtmlTargetFailed: noop,
    setActiveChat: noop,
    setNotificationChatTarget,
    normalizeEmployeeIdForMatch,
    setNotificationsEnabled,
    activeRemoteDeviceIdRef,
    remoteSessionByDeviceRef,
    buildAuthHeaders,
    transferPublicAuthSession,
    repairRemoteSessionAuth: repairMobileWebRemoteSessionAuthViaBindings,
    setWebViewReloadKey,
    isRemoteSurface: false,
    mountedChatTarget: effectiveMobileWebChatTarget,
    setRemoteSurfaceChatOpen: noop,
    setWebViewDebugLabel: undefined,
    onMobileSessionReplyResult: (result: {
      status?: string;
      replyId?: string;
      responseKey?: string | null;
      sessionId?: string | null;
    }) => {
      if (result.status !== 'sent' || !result.replyId) {
        return;
      }
      setNotificationChatTarget(previous => {
        if (!previous || previous.pendingSessionReply?.id !== result.replyId) {
          return previous;
        }
        return { ...previous, pendingSessionReply: null };
      });
      if (result.responseKey) {
        void SecureStore.setItemAsync(
          'aglit_last_handled_notification_response',
          JSON.stringify({ key: result.responseKey, handledAt: Date.now() })
        ).catch(() => {});
      }
      void Notifications.clearLastNotificationResponseAsync().catch(() => {});
    },
    onMobileDesktopStreamStateChange: (fullscreen: boolean) => {
      setMobileDesktopStreamFullscreen(fullscreen);
      injectMobileWebViewBridgeRepair(
        chatWebViewRef,
        fullscreen ? 'mobile-desktop-stream-fullscreen' : 'mobile-desktop-stream-inline'
      );
    },
    onMobileRemoteRouteChanged: handleMobileRemoteRouteChanged,
    onMobileExternalRouteApplied: handleMobileExternalRouteApplied,
    onNativeRealtimeVoiceMessage: handleNativeRealtimeVoiceMessage,
    clearAuthState,
    runtime,
  });

  useEffect(() => {
    const target = effectiveMobileWebChatTarget;
    const pendingReply = target?.pendingSessionReply;
    const targetSessionId = target?.sessionId?.trim() || null;
    if (
      !target ||
      !pendingReply?.id ||
      !pendingReply.message.trim() ||
      !targetSessionId ||
      !isMobileWebViewRenderReady ||
      mobileWebViewReadySessionId !== targetSessionId ||
      !chatWebViewRef.current?.injectJavaScript
    ) {
      return;
    }

    injectSafeMobileJavaScript(
      chatWebViewRef.current,
      'notification-existing-session-reply',
      `
        var pendingReply = ${JSON.stringify({
          id: pendingReply.id,
          responseKey: pendingReply.responseKey ?? null,
          sessionId: targetSessionId,
          employeeId: target.employeeId,
          message: pendingReply.message.trim(),
          createdAt: Date.now(),
        })};
        window.__AGLIT_MOBILE_PENDING_SESSION_REPLY__ = pendingReply;
        window.dispatchEvent(new CustomEvent('aglitMobileSessionReply', { detail: pendingReply }));
        true;
      `
    );
  }, [effectiveMobileWebChatTarget, isMobileWebViewRenderReady, mobileWebViewReadySessionId]);

  useEffect(() => {
    const target = effectiveMobileWebChatTarget;
    if (!target?.approvalResourceId || !target.sessionId || !target.deviceId ||
        !isMobileWebViewRenderReady || mobileWebViewReadySessionId !== target.sessionId ||
        target.deviceId !== mobileWebChatDeviceId || !chatWebViewRef.current) return;
    const intent = {
      id: target.approvalResourceId,
      sessionId: target.sessionId,
      deviceId: target.deviceId,
      employeeId: parseCompositeEmployeeId(target.employeeId).employeeId,
      revision: externalLaunchRevision,
    };
    injectSafeMobileJavaScript(chatWebViewRef.current, 'notification-approval-resource', `
      window.__AGLIT_MOBILE_APPROVAL_RESOURCE__ = ${JSON.stringify(intent)};
      window.dispatchEvent(new Event('aglitMobileApprovalResource'));
      true;
    `);
  }, [effectiveMobileWebChatTarget, isMobileWebViewRenderReady, mobileWebViewReadySessionId, mobileWebChatDeviceId, externalLaunchRevision]);

  const handleReturnToSignIn = useCallback(async () => {
    if (accountSwitchInFlightRef.current || nativeSessionScopeRef.current.accountId !== (userEmail?.trim().toLowerCase() ?? null)) return false;
    accountSwitchInFlightRef.current = true;
    setIsSwitchingAccount(true);
      const controller = new AbortController();
      try {
        const account = userEmail?.trim().toLowerCase() ?? null;
        const deviceId = activeRemoteDeviceIdRef.current;
        const session = deviceId ? remoteSessionByDeviceRef.current[deviceId] : null;
        const signing = signingKeysRef.current;
        const encryption = encryptionKeysRef.current;
        let enrollmentPending = Boolean(account && signing?.privateKeyBase64 && encryption?.privateKeyBase64);
        if (account && deviceId && session && signing?.privateKeyBase64 && encryption?.privateKeyBase64) {
          try {
            enrollmentPending = await revokeMobileEnrollment({
              account, deviceId, session, signing, encryption,
              runtimeOrigin: resolveRemoteRuntimeBaseUrlForDevice(deviceId),
              bearerToken: accessTokenRef.current,
              headers: buildAuthHeaders(),
            });
          } catch {
            enrollmentPending = true;
          }
        }
        const logoutTimeout = setTimeout(() => controller.abort(), 5000);
        let accountLogoutUnconfirmed = false;
        try { await invitationClient.invoke('/users/me/logout', {}, { signal: controller.signal }); }
        catch (failure) {
          accountLogoutUnconfirmed = !(failure instanceof PublicApiClientError && failure.status === 401);
        } finally { clearTimeout(logoutTimeout); }
        if (nativeSessionScopeRef.current.accountId !== account) return false;
        await clearAuthState(enrollmentPending
          ? 'Signed out here. Team device revocation is pending or could not be confirmed.'
          : accountLogoutUnconfirmed ? 'Signed out here. The account server could not confirm sign-out.' : undefined,
          { explicitSignOut: true });
        setIsPublicLoginRequired(true);
        setNativeAccountRequested(true);
        return true;
      } catch {
        Alert.alert('Unable to switch accounts', 'Please check your connection and try again.');
        return false;
      } finally {
        accountSwitchInFlightRef.current = false;
        setIsSwitchingAccount(false);
      }
  }, [invitationClient, clearAuthState, userEmail, buildAuthHeaders]);

  const deleteMobileAccount = async () => {
    const account = userEmail?.trim().toLowerCase();
    if (!account || nativeSessionScopeRef.current.accountId !== account) return false;
    const confirmed = await new Promise<boolean>(resolve => Alert.alert(
      'Delete ' + account + '?',
      'This permanently deletes your Aglit account and cancels Aglit web billing immediately. Cancel App Store or Google Play subscriptions separately. Local files may remain on your devices.',
      [{ text: 'Keep account', style: 'cancel', onPress: () => resolve(false) },
       { text: 'Delete account', style: 'destructive', onPress: () => resolve(true) }],
      { cancelable: true, onDismiss: () => resolve(false) }
    ));
    if (!confirmed || accountSwitchInFlightRef.current || nativeSessionScopeRef.current.accountId !== account) return false;
    accountSwitchInFlightRef.current = true;
    try {
      const result = await invitationClient.invoke('/users/me/delete-account', {});
      if (result?.success !== true) throw Error('Deletion not confirmed');
      if (nativeSessionScopeRef.current.accountId === account) {
        await clearAuthState(undefined, { explicitSignOut: true });
        setIsPublicLoginRequired(true);
        setNativeAccountRequested(true);
      }
      return true;
    } finally { accountSwitchInFlightRef.current = false; }
  };

  const continueFromInvitation = async (invitation: PublicApiSchema.components['schemas']['PublicApiTeamInvitation']) => {
    if (invitation.conversation) {
      const open = openInvitationConversationRef.current;
      if (!open) throw new Error('Invitation navigation is not ready');
      await open({
        title: 'Chat', surface: 'chat', mode: 'chat',
        deviceId: invitation.conversation.deviceId,
        employeeId: invitation.conversation.employeeId,
        sessionId: invitation.conversation.sessionId,
      });
    }
    await loadRemoteDevices();
    pendingInvitation.clear();
  };

  const renderSurface = () => {
  if (!remoteAuthBootstrapReady || !pendingInvitation.ready || isSwitchingAccount) {
    return (
      <View style={[styles.safeArea, shellSurface, { justifyContent: 'center' }]}>
        {shellStatus}
        <MobileStartupStatus stage={isSwitchingAccount ? 'Switching account'
          : !remoteAuthBootstrapReady ? 'Restoring account' : 'Opening your destination'} />
      </View>
    );
  }

  if (!shouldShowNativeLogin && hasNoAccessibleEmployees && localComputers.active && !localComputers.visible) {
    // The installer runs on a Mac or PC, so hand its link to that computer from here.
    const setupGuideUrl = `${TRUSTED_MOBILE_WEB_ORIGIN.replace('://console.', '://')}/download/`;
    const shareSetupLink = async () => {
      try {
        const result = await Share.share({ message: `Open this on your Mac or PC to set up Aglit: ${setupGuideUrl}` });
        if (result.action !== Share.dismissedAction) logAppEvent('setup_link_shared', { status: 'success' });
      } catch (error) {
        console.warn('[MobileSetup] Share setup link failed', { reason: error instanceof Error ? error.message : String(error) });
        logAppEvent('setup_link_shared', { status: 'error' });
      }
    };
    return <View style={[styles.safeArea, shellSurface, { justifyContent: 'center', padding: 24, gap: 16 }]}>
      {shellStatus}
      <NoComputersShown report={logAppEvent} />
      <Text accessibilityRole="header" style={[shellText, { fontSize: 24, fontWeight: '600' }]}>Connect a computer</Text>
      <Text style={shellText}>Aglit runs your AI on a Mac or Windows PC. On that computer, open the link below, run the installer and sign in with this account. It appears here when setup finishes.</Text>
      <Text selectable style={[shellText, { fontWeight: '600' }]}>{setupGuideUrl.replace(/^https:\/\//, '')}</Text>
      <Pressable accessibilityRole="button" onPress={() => { void shareSetupLink(); }} style={{ minHeight: 48, justifyContent: 'center', alignItems: 'center', backgroundColor: palette.action, borderRadius: 12 }}><Text style={{ color: palette.onAction, fontWeight: '600' }}>Send the link to my computer</Text></Pressable>
      <Pressable accessibilityRole="button" onPress={localComputers.reopen} style={{ minHeight: 48, justifyContent: 'center', alignItems: 'center' }}><Text style={[shellLink, { fontWeight: '600' }]}>Use this phone instead</Text></Pressable>
    </View>;
  }

  if (!shouldShowNativeLogin && waitingForMobileComputer) {
    return <View style={[styles.safeArea, styles.mobileWebShellLoading, shellSurface]}>
      {shellStatus}
      {localComputers.error && <Text accessibilityRole="alert" style={[styles.mobileWebShellLoadingText, shellText]}>
        Unable to open your mobile computer. {localComputers.error}
      </Text>}
      {localComputers.error && <Pressable accessibilityRole="button" onPress={localComputers.retry}><Text style={shellLink}>Retry</Text></Pressable>}
    </View>;
  }

  if (shouldShowNativeLogin) {
    if (!nativeAccountRequested && localComputers.error) return <View style={[styles.safeArea, shellSurface, { justifyContent: 'center', padding: 24, gap: 16 }]}>
      {shellStatus}
      <Text accessibilityRole="alert" style={shellText}>Unable to open your mobile computer. {localComputers.error}</Text>
      <Pressable accessibilityRole="button" onPress={localComputers.retry}><Text style={shellLink}>Retry setup</Text></Pressable>
      <Pressable accessibilityRole="button" onPress={() => setNativeAccountRequested(true)}><Text style={shellLink}>Sign in to Aglit</Text></Pressable>
    </View>;
    if (!nativeAccountRequested && !localComputers.error && (!localComputers.computers || localComputers.opening)) {
      return <View style={[styles.safeArea, styles.mobileWebShellLoading, shellSurface]}>
        {shellStatus}
        <Pressable accessibilityRole="button" onPress={() => setNativeAccountRequested(true)}><Text style={shellLink}>Sign in to Aglit</Text></Pressable>
      </View>;
    }
    if (releasePolicy.paidAccessEnabled && showSignedOutPlans) return <MobileSubscriptionGate client={invitationClient} accountEmail={null} startWithPlans onDismissPlans={() => setShowSignedOutPlans(false)} onSignOut={() => setShowSignedOutPlans(false)}>{null}</MobileSubscriptionGate>;
    return (
      <View style={[styles.safeArea, shellSurface]}>
        {shellStatus}
        <LinearGradient
          colors={darkAppearance ? [palette.surface, palette.canvas, palette.canvas] : ['#ffffff', '#f8fbff', '#eef6ff']}
          locations={[0, 0.48, 1]}
          style={styles.safeArea}
        >
          <SafeAreaView
            style={[styles.safeAreaInset, styles.mobileWebShell, styles.mobileLoginShell, { backgroundColor: 'transparent' }]}
          >
            <ScrollView
              style={styles.mainScrollView}
              keyboardShouldPersistTaps="always"
              keyboardDismissMode="on-drag"
              contentContainerStyle={[styles.content, styles.unauthenticatedContent, { justifyContent: 'flex-start', paddingHorizontal: 20, paddingTop: 8, gap: 16, alignSelf: 'center', width: '100%', maxWidth: 460 }]}
            >
              {localComputers.error && <>
                <Text accessibilityRole="alert" style={shellText}>Unable to open your mobile computer: {localComputers.error}</Text>
                <Pressable accessibilityRole="button" onPress={localComputers.retry}><Text style={shellLink}>Retry</Text></Pressable>
              </>}
              {(nativeAccountRequested || localComputers.reopen) && <Pressable accessibilityRole="button" accessibilityLabel="Back to mobile computer" onPress={() => {
                setNativeAccountRequested(false);
                if (!localComputers.visible) localComputers.reopen?.();
              }} style={{ alignSelf: 'flex-start', paddingHorizontal: 0, paddingVertical: 12 }}>
                <Text style={[shellLink, { fontSize: 16, fontWeight: '600' }]}>‹ Back</Text>
              </Pressable>}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
                <Pressable accessibilityRole="link" onPress={() => openLegalDocument(MOBILE_TERMS_URL)}><Text style={shellLink}>Terms of Service</Text></Pressable>
                <Pressable accessibilityRole="link" onPress={() => openLegalDocument(MOBILE_PRIVACY_URL)}><Text style={shellLink}>Privacy Policy</Text></Pressable>
              </View>
              <MobileLoginPage onViewPlans={() => setShowSignedOutPlans(true)} />
            </ScrollView>
          </SafeAreaView>
        </LinearGradient>
      </View>
    );
  }


  return null;
  };
  const renderRemoteSurface = () => {
  return (
    <MobileSubscriptionGate active={remoteSurfaceVisible} client={invitationClient} accountEmail={userEmail} onSignOut={handleReturnToSignIn}>
    <LinearGradient
      colors={[shellBackground, shellBackground, shellBackground]}
      locations={[0, 0.48, 1]}
      style={[styles.authenticatedSafeArea, styles.mobileWebShellDark]}
    >
      {/* The native surface paints edge-to-edge while only the WebView content is
          inset. The invisible probe reads the real device insets, while the
          full-frame WebView keeps its own background behind iPhone system UI. */}
      {remoteSurfaceVisible && <StatusBar
        hidden={false}
        style={mobileDesktopStreamFullscreen || darkAppearance ? 'light' : 'dark'}
        backgroundColor="transparent"
        translucent
      />}
      <SafeAreaView
        pointerEvents="none"
        style={styles.authenticatedSafeAreaProbe}
        onLayout={handleAuthenticatedSafeAreaFrameLayout}
      >
        <View
          style={styles.authenticatedSafeAreaProbeContent}
          onLayout={handleAuthenticatedSafeAreaContentLayout}
        />
      </SafeAreaView>
      <MobileAuthenticatedWebViewPage
        active={remoteSurfaceVisible}
        prewarm={prewarmRemoteSurface}
        styles={styles}
        source={mobileWebChatSource}
        ready={isMobileWebViewRenderReady}
        webViewRef={chatWebViewRef}
        bridgeScript={mobileWebBridgeScript + (computerDocument?.script ?? '') + localDeviceEndpoint.script}
        reloadKey={webViewReloadKey}
        loadingError={!mobileWebChatSource ? remoteDevicesError : null}
        onRendererTerminated={() => {
          stopVoiceForTerminatedRenderer();
          handleMobileWebViewRenderReady(false);
          setIsMobileWebDocumentLoaded(false);
        }}
        onRetry={() => {
          if (__DEV__) console.info('[mobile-web-shell] Rebuilding the native chat bootstrap');
          handleMobileWebViewRenderReady(false);
          setWebViewReloadKey(key => key + 1);
          void loadRemoteDevices();
        }}
        onRetrySessionHandoff={isCurrent => recoverWebSessionSync('interrupted', isCurrent)}
        onReturnToSignIn={handleReturnToSignIn}
        onOpenLocalComputer={localComputers.computers ? async () => {
          const computers = localComputers.computers;
          if (!computers) throw new Error('This phone is still opening.');
          const page = await computers.list();
          const phone = page.computers.find(computer => computer.canSelect !== false);
          if (!phone) throw new Error('This phone is still opening.');
          await computers.select({ id: phone.id });
        } : undefined}
        debugLabel={SHOW_WEBVIEW_DEBUG_OVERLAY ? webViewDebugLabel : null}
        safeAreaInsets={authenticatedWebContentInset}
        onMessage={event => { event.persist?.(); void (async () => { if ((!computerDocument || !await computerDocument.handle(event)) && !await localDeviceEndpoint.handle(event)) await handleWebViewMessage(event); })(); }}
        onLoadStart={event => {
          setIsMobileWebDocumentLoaded(false);
          computerDocument?.reset();
          // The Android WebView also reports in-app history changes as navigation.
          // Keep the mounted UI visible while those routes change inside the WebView.
          const url = event.nativeEvent?.url ?? mobileWebChatSource?.uri ?? 'unknown-url';
          if (isMobileWebLoginUrl(url) && !hasSession) {
            console.warn(
              '[mobile-web-shell] WebView loaded web login; returning to native sign-in'
            );
            setIsPublicLoginRequired(true);
            return;
          }
          if (!SHOW_WEBVIEW_DEBUG_OVERLAY) {
            return;
          }
          setWebViewDebugLabel(`Loading ${url}`);
        }}
        onLoadEnd={event => {
          const nativeEvent = event?.nativeEvent;
          // HTML completion does not prove that the hashed module graph
          // hydrated. The bridge promotes readiness only after the shared web
          // runtime publishes its mounted-app debug state.
          const loadedUrl = nativeEvent?.url ?? mobileWebChatSource?.uri ?? null;
          const isDestinationDocument = isTrustedMobileWebUrl(loadedUrl, TRUSTED_MOBILE_WEB_ORIGIN) &&
            !isSessionHandoffDocument(loadedUrl) && !isMobileWebLoginUrl(loadedUrl);
          setIsMobileWebDocumentLoaded(isDestinationDocument);
          if (isMobileWebLoginUrl(loadedUrl) && !hasSession) {
            console.warn(
              '[mobile-web-shell] WebView finished on web login; returning to native sign-in'
            );
            setIsPublicLoginRequired(true);
            handleMobileWebViewRenderReady(false);
            return;
          }
          if (SHOW_WEBVIEW_DEBUG_OVERLAY) {
            setWebViewDebugLabel(
              `Document loaded; waiting for chat UI ${loadedUrl ?? 'unknown-url'}`
            );
          }
          // A retained document can finish an earlier navigation before the
          // bridge commits the notification's new chat route.
          if (isDestinationDocument && webViewSourceCacheRef.current?.launchRevision === externalLaunchRevision) {
            setNotificationChatTarget(currentTarget =>
              reconcileNotificationChatTargetForUrl(currentTarget, loadedUrl)
            );
          }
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
          handleMobileWebViewRenderReady(false);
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
          handleMobileWebViewRenderReady(false);
          setIsRestoringSession(false);
          if (
            (nativeEvent?.statusCode === 401 || nativeEvent?.statusCode === 403) &&
            nativeEvent.url === mobileWebChatSource?.uri &&
            mobileWebChatSource &&
            (('method' in mobileWebChatSource && mobileWebChatSource.method === 'POST') ||
              ('html' in mobileWebChatSource && mobileWebChatSource.html))
          ) {
            void recoverWebSessionSync();
          }
        }}
      />
      {/* The Console lists This Phone only after its computer registry opens. When it fails,
          say why on the phone instead of silently leaving the employee out. */}
      {hasSession && localComputers.error && <View pointerEvents="box-none" style={{ position: 'absolute', left: 12, right: 12, bottom: 96, padding: 12, borderRadius: 12, backgroundColor: 'rgba(30,30,30,0.96)', gap: 8 }}>
        <Text accessibilityRole="alert" style={{ color: '#ffffff' }}>This phone's Mini Computer is unavailable: {localComputers.error}</Text>
        <Pressable accessibilityRole="button" onPress={localComputers.retry}><Text style={shellLink}>Retry</Text></Pressable>
      </View>}
    </LinearGradient>
    </MobileSubscriptionGate>
  );
  };
  const retainedComputer = useRef<typeof localComputers.active>(null);
  if (localComputers.active) retainedComputer.current = localComputers.active;
  const mountedComputer = localComputers.active ?? retainedComputer.current;
  const invitationVisible = Boolean(pendingInvitation.teamId && !shouldShowNativeLogin && !isSwitchingAccount);
  const computerVisible = Boolean(mobileComputerAccount && localComputers.active && localComputers.computers && localComputers.visible && !nativeAccountRequested && !isSwitchingAccount && !invitationVisible);
  const remoteSurfaceMounted = useRef(false);
  if (mobileWebChatSource) remoteSurfaceMounted.current = true;
  const remoteSurfaceVisible = !shouldShowNativeLogin && !isSwitchingAccount &&
    remoteAuthBootstrapReady && pendingInvitation.ready && !computerVisible && !invitationVisible &&
    !hasNoAccessibleEmployees && !waitingForMobileComputer;
  const prewarmRemoteSurface = Platform.OS === 'ios' && !remoteSurfaceMounted.current &&
    !isSwitchingAccount && (!remoteAuthBootstrapReady || !pendingInvitation.ready || remoteSurfaceVisible);
  // Keep the remote document below native login/loading/computer overlays.
  // Native auth/crypto handlers still reject stale account scopes.
  return <View style={{ flex: 1 }}>
    {accountServerSheetOpen && <MobileAccountServerSetup onDismiss={() => setAccountServerSheetOpen(false)}
      onSaved={() => setNativeAccountRequested(true)} signOut={hasSession ? handleReturnToSignIn : undefined}
      deleteAccount={hasSession && userEmail ? deleteMobileAccount : undefined} />}
    {hasSession && !isSwitchingAccount && mobileSignInChallenge &&
      mobileSignInChallenge.userEmail === userEmail?.trim().toLowerCase() &&
      <MobileSignInCodeDialog key={mobileSignInChallenge.challengeId}
        challenge={mobileSignInChallenge} onClose={closeMobileSignInChallenge} />}
    {(prewarmRemoteSurface || remoteSurfaceMounted.current || remoteSurfaceVisible) && <View collapsable={false} testID="aglit-mobile-remote-surface"
      pointerEvents={remoteSurfaceVisible ? 'auto' : 'none'}
      accessibilityElementsHidden={!remoteSurfaceVisible}
      importantForAccessibility={remoteSurfaceVisible ? 'auto' : 'no-hide-descendants'}
      style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, opacity: remoteSurfaceVisible ? 1 : 0 }}>
      {renderRemoteSurface()}
    </View>}
    {/* Native login/loading must not paint underneath another foreground screen. */}
    <View style={{ flex: 1 }} pointerEvents={computerVisible || invitationVisible || remoteSurfaceVisible ? 'none' : 'auto'} accessibilityElementsHidden={computerVisible || invitationVisible || remoteSurfaceVisible} importantForAccessibility={computerVisible || invitationVisible || remoteSurfaceVisible ? 'no-hide-descendants' : 'auto'}>
      {!computerVisible && !invitationVisible && !remoteSurfaceVisible && renderSurface()}
    </View>
    {mountedComputer && <View
      collapsable={false} pointerEvents={computerVisible ? 'auto' : 'none'}
      accessibilityElementsHidden={!computerVisible} importantForAccessibility={computerVisible ? 'auto' : 'no-hide-descendants'}
      style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, opacity: computerVisible ? 1 : 0, zIndex: computerVisible ? 1 : -1 }}>
      <BrowserAccount.Provider value={hasSession && userEmail ? { account: userEmail.trim().toLowerCase(), origin: REMOTE_SURFACE_HOST_URL, sessionBridge: nativeBrowserSessionBridge, cookies: {
        aglit_access_token: (accessTokenRef.current ?? '').replace(/^Bearer /, ''),
        aglit_session_id: publicSessionIdRef.current ?? '',
        aglit_public_chat_session: publicSessionIdRef.current ?? '',
        aglit_csrf_token: csrfTokenRef.current ?? '',
      } } : null}><NativeComputerHostPage key={JSON.stringify([mountedComputer.accountNamespace, mountedComputer.id])} active={computerVisible} employeeTool={nativeEmployeeTool}
        authorized={Boolean(mobileComputerAccount && localComputers.active && localComputers.computers)}
        onDiagnostic={reportNativeComputerDiagnostic} onRuntime={publishLocalDeviceRuntime} editRequest={localComputers.editRequest}
        browserLink={localComputers.browserLink} onBrowserLinkHandled={localComputers.consumeBrowserLink}
        computerRef={mountedComputer} computers={phoneComputers} readVerifiedAsset={readVerifiedAsset}
        onNamed={localComputers.renamed} onSignIn={shouldShowNativeLogin ? () => { void localComputers.prepareSignIn().then(() => setNativeAccountRequested(true)).catch(() => {}); } : undefined}
        sourceUrl={`${NATIVE_RUNTIME_UI_HOST_URL.replace(/\/+$/, '')}/setup/local-employee?client=mobile`}
        onClose={localComputers.close} /></BrowserAccount.Provider>
    </View>}
    {MobileTeamInvitationPage && invitationVisible && pendingInvitation.teamId && <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, zIndex: 2, backgroundColor: palette.canvas }}>
      <MobileTeamInvitationPage key={pendingInvitation.teamId} teamId={pendingInvitation.teamId}
        email={userEmail} client={invitationClient} onSignIn={handleReturnToSignIn} onDecline={pendingInvitation.clear} onContinue={continueFromInvitation} />
    </View>}
  </View>;
}

/** Counts one view of the no-computers screen per time it appears. */
function NoComputersShown({ report }: { report(eventName: string): void }) {
  const reportRef = useRef(report);
  reportRef.current = report;
  useEffect(() => { reportRef.current('no_computers_screen_shown'); }, []);
  return null;
}

export default function App(): React.JSX.Element {
  const palette = useDevicePalette();
  const orientationViewRef = useRef<View | null>(null);
  const [orientationViewTag, setOrientationViewTag] = useState<number | null>(null);
  useEffect(() => { markMobileStartup('native-root-mounted'); }, []);
  const handleRootLayout = useCallback(() => {
    setOrientationViewTag(findNodeHandle(orientationViewRef.current));
  }, []);
  const [, fontLoadError] = useFonts({
    [DESKTOP_TITLE_FONT_FAMILY]: require('./assets/fonts/Sora-Variable.ttf'),
    [DESKTOP_BODY_FONT_FAMILY]: require('./assets/fonts/Manrope-Variable.ttf'),
  });

  useEffect(() => {
    if (fontLoadError) {
      console.warn('[startup] Failed to load custom fonts; continuing with system fonts');
    }
  }, [fontLoadError]);

  useEffect(() => {
    if (Platform.OS === 'ios' || Platform.OS === 'android') {
      // A bundle reload can leave the previous app-wide wake request active.
      void deactivateKeepAwake('aglit-mobile-app-keep-awake').catch(() => {});
    }
  }, []);

  return (
    <View ref={orientationViewRef} collapsable={false} onLayout={handleRootLayout} style={{ flex: 1, backgroundColor: palette.canvas }}>
      <MobileAdaptiveViewport>
        <MobileStartupBoundary><MobileRuntimeBootstrap /><MobileLegalDocuments><AppContent orientationViewTag={orientationViewTag} /></MobileLegalDocuments></MobileStartupBoundary>
      </MobileAdaptiveViewport>
    </View>
  );
}
