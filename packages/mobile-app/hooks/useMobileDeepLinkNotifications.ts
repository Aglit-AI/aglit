import { Platform } from 'react-native';
import { useCallback, useEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';

import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import {
  buildRemoteBrowserRoutePath,
  createRuntimeApiClient,
  RuntimeApiEndpoint,
  type ChatModeParam,
} from '@aglit-ai/types';

import {
  buildMobileNotificationResponseDeepLink,
  buildMobileNotificationResponseKey,
  buildMobileNotificationSessionSnapshot,
  type NotificationTargetData,
} from '../notifications/mobileNotificationTarget';

import type { MobileAnalyticsParams } from '../analytics';
import {
  parseFacebookOAuthDeepLink,
  parseGoogleOAuthDeepLink,
  parseXOAuthDeepLink,
} from '../auth/mobileOAuth';
import {
  FACEBOOK_NATIVE_OAUTH_STATE_TTL_MS,
  FACEBOOK_NATIVE_STATE_MARKER,
  GOOGLE_NATIVE_OAUTH_STATE_TTL_MS,
  GOOGLE_NATIVE_STATE_MARKER,
  X_OAUTH_REQUEST_TTL_MS,
} from '../config/mobileRuntimeConfig';
import {
  decryptPayload,
  deriveAESKey,
  isEncryptedEnvelope,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { parseDeepLink, type DeepLinkTarget } from '../links/mobileDeepLinks';
import { buildMobileMcpToolCall } from '../lib/mobileMcpToolCall';
import { useMobileAccountDrawerStore } from '../stores/mobile-account-drawer-store';
import { useMobileMainSectionStore } from '../stores/mobile-main-section-store';
import { useMobileNavDrawerStore } from '../stores/mobile-nav-drawer-store';
import { useMobileRemoteSelectionStore } from '../stores/mobile-remote-selection-store';
import type { ActiveChatTarget } from '../types/mobileApp';

type MobileDeepLinkAgent = {
  id: string;
  name?: string | null;
};

type MobileResolvedAgentTarget = {
  agentId: string;
  baseAgentId: string;
  deviceId: string | null;
};

type MobileSigningKeysRecord = {
  privateKeyBase64?: string | null;
  publicKeyBase64?: string | null;
  algorithm?: string | null;
};

type MobileEncryptionKeysRecord = {
  privateKeyBase64?: string | null;
  publicKeyBase64?: string | null;
  serverPublicKeyBase64?: string | null;
};

type MobileRemoteSessionRecord = {
  sessionToken?: string | null;
  serverPublicKey?: string | null;
};

type SignedRequest = {
  headers: Record<string, string>;
  body: string;
};

type PendingXOAuthRequest =
  | {
      flow: 'pkce';
      state: string;
      codeVerifier: string;
      createdAtMs: number;
      apiBaseUrl?: string;
    }
  | {
      flow: 'oauth1';
      oauthToken: string;
      oauthTokenSecret: string;
      createdAtMs: number;
      apiBaseUrl?: string;
    };

type UseMobileDeepLinkNotificationsProps = {
  agents: MobileDeepLinkAgent[];
  rootAgentId: string;
  rootAgentName: string;
  logAppEvent: (eventName: string, params?: MobileAnalyticsParams) => void;
  queueActiveChat: (target: ActiveChatTarget) => void;
  defaultTextChatMode: ChatModeParam;
  pendingGoogleBrowserOAuthStateRef: MutableRefObject<{
    value: string;
    createdAtMs: number;
  } | null>;
  pendingFacebookBrowserOAuthStateRef: MutableRefObject<{
    value: string;
    createdAtMs: number;
  } | null>;
  pendingXOAuthRequestRef: MutableRefObject<PendingXOAuthRequest | null>;
  xOAuthRequestStorageKey: string;
  setAuthError: (message: string | null) => void;
  finalizeWithAuthorizationCodeRef: MutableRefObject<
    | ((authorizationCode: string, options?: { includeWebRedirectUri?: boolean }) => Promise<void>)
    | null
  >;
  finalizeWithFacebookAuthorizationCodeRef: MutableRefObject<
    ((authorizationCode: string) => Promise<void>) | null
  >;
  finalizeWithXOAuth1Ref: MutableRefObject<((payload: any) => Promise<void>) | null>;
  finalizeWithXAuthorizationCodeRef: MutableRefObject<((payload: any) => Promise<void>) | null>;
  setIsSigningIn: (value: boolean) => void;
  hasSession: boolean;
  remoteAuthBootstrapReady: boolean;
  pendingDeepLinkRef: MutableRefObject<DeepLinkTarget>;
  encryptionKeysRef: MutableRefObject<MobileEncryptionKeysRecord | null>;
  encryptionKeysStorageKey: string;
  resolveAgentTarget: (
    agentId: string,
    fallbackDeviceId: string | null
  ) => MobileResolvedAgentTarget;
  activeRemoteDeviceIdRef: MutableRefObject<string | null>;
  applyRemoteSessionForDevice: (
    deviceId: string | null,
    session?: { sessionId: string; sessionToken: string; serverPublicKey: string } | null,
    options?: { reloadWebView?: boolean }
  ) => void;
  selectDeepLinkWorkspaceId: (workspaceId: string | null | undefined) => void;
  appendRemoteAccessDeviceId: (url: string, deviceIdOverride?: string | null) => string;
  remoteAccessApiUrl: string;
  buildSignedRequest: (
    method: 'POST' | 'PUT' | 'DELETE' | 'PATCH',
    body: unknown,
    options?: { encrypt?: boolean }
  ) => SignedRequest;
  remoteSessionTokenRef: MutableRefObject<string | null>;
  remoteSessionByDeviceRef: MutableRefObject<Record<string, MobileRemoteSessionRecord>>;
  remoteSessionTokenStorageKey: string;
  signingKeysRef: MutableRefObject<MobileSigningKeysRecord | null>;
  signingKeysStorageKey: string;
  inferSigningAlgorithm: (publicKeyBase64?: string | null) => string | undefined;
  openRemoteSurfaceInChatWebView: (
    surface: 'computer' | 'terminal',
    requestedDeviceId?: string | null,
    options?: { workspaceId?: string | null }
  ) => Promise<void>;
};

const MOBILE_OPEN_PATH = '/mobile/open';
const MOBILE_OPEN_NATIVE_TARGET_PARAMS = [
  'agentId',
  'deviceId',
  'workspaceId',
  'mode',
  'followup',
  'audit',
  'loginToken',
  'taskId',
  'ticketId',
];

const normalizeMobileOpenDeepLinkUrl = (url: string): string => {
  if (url.startsWith('aglit-ai://')) {
    return url;
  }

  try {
    const parsed = new URL(url);
    if (parsed.pathname !== MOBILE_OPEN_PATH) {
      return url;
    }
    const nativeTarget = parsed.searchParams.get('target');
    if (!nativeTarget?.startsWith('aglit-ai://')) {
      return url;
    }

    const targetUrl = new URL(nativeTarget);
    for (const paramName of MOBILE_OPEN_NATIVE_TARGET_PARAMS) {
      if (targetUrl.searchParams.has(paramName)) {
        continue;
      }
      const forwardedValue = parsed.searchParams.get(paramName);
      if (forwardedValue) {
        targetUrl.searchParams.set(paramName, forwardedValue);
      }
    }
    return targetUrl.toString();
  } catch {
    return url;
  }
};

export function useMobileDeepLinkNotifications(props: UseMobileDeepLinkNotificationsProps) {
  const {
    agents,
    rootAgentId,
    rootAgentName,
    logAppEvent,
    queueActiveChat,
    defaultTextChatMode,
    pendingGoogleBrowserOAuthStateRef,
    pendingFacebookBrowserOAuthStateRef,
    pendingXOAuthRequestRef,
    xOAuthRequestStorageKey,
    setAuthError,
    finalizeWithAuthorizationCodeRef,
    finalizeWithFacebookAuthorizationCodeRef,
    finalizeWithXOAuth1Ref,
    finalizeWithXAuthorizationCodeRef,
    setIsSigningIn,
    hasSession,
    remoteAuthBootstrapReady,
    pendingDeepLinkRef,
    encryptionKeysRef,
    encryptionKeysStorageKey,
    resolveAgentTarget,
    activeRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    selectDeepLinkWorkspaceId,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl,
    buildSignedRequest,
    remoteSessionTokenRef,
    remoteSessionByDeviceRef,
    remoteSessionTokenStorageKey,
    signingKeysRef,
    signingKeysStorageKey,
    inferSigningAlgorithm,
    openRemoteSurfaceInChatWebView,
  } = props;
  const setShowAccountDrawer = useMobileAccountDrawerStore(state => state.setShowAccountDrawer);
  const setSelectedMainSection = useMobileMainSectionStore(state => state.setSelectedMainSection);
  const setShowNavDrawer = useMobileNavDrawerStore(state => state.setShowNavDrawer);
  const setSelectedDeviceId = useMobileRemoteSelectionStore(state => state.setSelectedDeviceId);
  const remoteAccessRootUrl = String(remoteAccessApiUrl || '').replace(
    /\/remote-access\/api\/?$/,
    ''
  );

  const notificationResponseListenerRef = useRef<Notifications.EventSubscription | null>(null);
  const linkingListenerRef = useRef<{ remove: () => void } | null>(null);
  const initialUrlProcessedRef = useRef(false);
  const initialUrlResolvedRef = useRef(false);
  const initialUrlProbeTimeoutsRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const recentDeepLinkRef = useRef<{ url: string; handledAt: number } | null>(null);
  const handledNotificationResponsesRef = useRef<Map<string, number>>(new Map());
  const pendingDeepLinkReplayDiagnosticRef = useRef<string | null>(null);
  const pendingDeepLinkNotificationDataRef = useRef<NotificationTargetData | null>(null);

  const resolveDeepLinkDeviceId = useCallback(
    (requestedDeviceId?: string | null) => {
      const normalizedRequested =
        typeof requestedDeviceId === 'string' && requestedDeviceId.trim().length > 0
          ? requestedDeviceId.trim()
          : null;
      if (normalizedRequested) {
        return normalizedRequested;
      }
      const activeRemoteDeviceId =
        typeof activeRemoteDeviceIdRef.current === 'string' &&
        activeRemoteDeviceIdRef.current.trim().length > 0
          ? activeRemoteDeviceIdRef.current.trim()
          : null;
      if (activeRemoteDeviceId) {
        return activeRemoteDeviceId;
      }
      const sessionDeviceIds = Object.keys(remoteSessionByDeviceRef.current ?? {}).filter(
        deviceId => deviceId.trim().length > 0
      );
      return sessionDeviceIds.length === 1 ? sessionDeviceIds[0] : null;
    },
    [activeRemoteDeviceIdRef, remoteSessionByDeviceRef]
  );

  const resolveAgentTitle = useCallback(
    (agentId?: string | null) => {
      if (!agentId || agentId === rootAgentId) {
        return rootAgentName;
      }
      const agent = agents.find((item: any) => item.id === agentId);
      return agent?.name || 'Voice Chat';
    },
    [agents, rootAgentId, rootAgentName]
  );

  const openDeepLinkTarget = useCallback(
    (target: NonNullable<DeepLinkTarget>, notificationData?: NotificationTargetData | null) => {
      setShowNavDrawer(false);
      setShowAccountDrawer(false);
      if (target.type === 'remote-surface') {
        logAppEvent('deep_link_opened', {
          target_type: 'remote-surface',
          surface: target.surface,
        });
        void openRemoteSurfaceInChatWebView(target.surface, target.deviceId);
        return;
      }
      if (target.type === 'task') {
        const resolvedDeviceId = resolveDeepLinkDeviceId(target.deviceId);
        if (!resolvedDeviceId) {
          console.warn('[DeepLink] Cannot open task deep link without a resolved device', {
            taskId: target.taskId,
          });
          return;
        }
        if (resolvedDeviceId !== activeRemoteDeviceIdRef.current) {
          setSelectedDeviceId(resolvedDeviceId);
          applyRemoteSessionForDevice(resolvedDeviceId, null, { reloadWebView: false });
        }
        if (target.workspaceId) {
          selectDeepLinkWorkspaceId(target.workspaceId);
        }
        const taskPath = target.workspaceId
          ? buildRemoteBrowserRoutePath('deviceWorkspaceTasks', {
              deviceId: resolvedDeviceId,
              workspaceId: target.workspaceId,
            })
          : buildRemoteBrowserRoutePath('deviceTasks', { deviceId: resolvedDeviceId });
        logAppEvent('deep_link_opened', { target_type: 'task' });
        queueActiveChat({
          agentId: target.agentId || rootAgentId,
          title: 'Task',
          deviceId: resolvedDeviceId,
          workspaceId: target.workspaceId ?? undefined,
          surface: 'computer',
          urlPath: `${taskPath}?taskId=${encodeURIComponent(target.taskId)}`,
          openLoadingImmediately: true,
        });
        return;
      }
      if (target.type === 'session') {
        const resolvedDeviceId = resolveDeepLinkDeviceId(target.deviceId);
        if (!resolvedDeviceId) {
          console.warn('[DeepLink] Cannot open session deep link without a resolved device', {
            agentId: target.agentId,
            sessionId: target.sessionId,
            hasTargetDeviceId: Boolean(target.deviceId),
            remoteSessionDeviceCount: Object.keys(remoteSessionByDeviceRef.current ?? {}).length,
          });
          return;
        }
        if (resolvedDeviceId !== activeRemoteDeviceIdRef.current) {
          setSelectedDeviceId(resolvedDeviceId);
          applyRemoteSessionForDevice(resolvedDeviceId, null, { reloadWebView: false });
        }
        if (target.workspaceId) {
          selectDeepLinkWorkspaceId(target.workspaceId);
        }
        const initialSessionSnapshot = buildMobileNotificationSessionSnapshot(
          notificationData,
          target,
          {
            agentName: resolveAgentTitle(target.agentId),
            title: 'Session',
          }
        );
        logAppEvent('deep_link_opened', { target_type: 'session' });
        queueActiveChat({
          agentId: target.agentId,
          title: 'Session',
          sessionId: target.sessionId,
          mode: target.mode ?? undefined,
          deviceId: resolvedDeviceId,
          workspaceId: target.workspaceId ?? undefined,
          audit: target.audit === true,
          loginToken: target.loginToken ?? undefined,
          initialSessionSnapshot,
          pendingLaunchMessage: target.followUp ?? undefined,
          openLoadingImmediately: true,
        });
        return;
      }

      const agentId = target.agentId || rootAgentId;
      const resolvedDeviceId = resolveDeepLinkDeviceId(target.deviceId);
      if (!resolvedDeviceId) {
        return;
      }
      if (resolvedDeviceId !== activeRemoteDeviceIdRef.current) {
        setSelectedDeviceId(resolvedDeviceId);
        applyRemoteSessionForDevice(resolvedDeviceId, null, { reloadWebView: false });
      }
      if (target.workspaceId) {
        selectDeepLinkWorkspaceId(target.workspaceId);
      }
      const requestedMode = target.mode;
      const resolvedMode =
        requestedMode === 'voice' ||
        requestedMode === 'speak' ||
        requestedMode === 'text' ||
        requestedMode === 'chat'
          ? requestedMode
          : defaultTextChatMode;
      logAppEvent('deep_link_opened', {
        target_type: 'agent',
        chat_mode: resolvedMode === 'voice' || resolvedMode === 'speak' ? 'voice' : 'text',
      });
      queueActiveChat({
        agentId,
        title: resolveAgentTitle(agentId),
        mode: resolvedMode,
        deviceId: resolvedDeviceId,
        workspaceId: target.workspaceId ?? undefined,
      });
    },
    [
      activeRemoteDeviceIdRef,
      applyRemoteSessionForDevice,
      defaultTextChatMode,
      logAppEvent,
      queueActiveChat,
      remoteSessionByDeviceRef,
      resolveDeepLinkDeviceId,
      resolveAgentTitle,
      rootAgentId,
      selectDeepLinkWorkspaceId,
      setShowAccountDrawer,
      setSelectedDeviceId,
      setSelectedMainSection,
      setShowNavDrawer,
      openRemoteSurfaceInChatWebView,
    ]
  );

  const canOpenRemoteSurfaceWithoutPublicSession = useCallback(
    (target: NonNullable<DeepLinkTarget>) => {
      if (target?.type !== 'remote-surface' && target?.type !== 'task') {
        return false;
      }
      return Boolean(
        remoteSessionTokenRef.current &&
        signingKeysRef.current?.privateKeyBase64 &&
        encryptionKeysRef.current?.privateKeyBase64 &&
        encryptionKeysRef.current?.serverPublicKeyBase64
      );
    },
    [encryptionKeysRef, remoteSessionTokenRef, signingKeysRef]
  );

  const canOpenSessionWithoutPublicSession = useCallback(
    (target: NonNullable<DeepLinkTarget>) => {
      if (target?.type !== 'session') {
        return false;
      }
      if (
        typeof target.loginToken === 'string' &&
        target.loginToken.trim().length > 0 &&
        typeof target.deviceId === 'string' &&
        target.deviceId.trim().length > 0
      ) {
        return true;
      }
      const targetDeviceId = resolveDeepLinkDeviceId(
        typeof target.deviceId === 'string' ? target.deviceId : null
      );
      const activeRemoteDeviceId =
        typeof activeRemoteDeviceIdRef.current === 'string' &&
        activeRemoteDeviceIdRef.current.trim().length > 0
          ? activeRemoteDeviceIdRef.current.trim()
          : null;
      const targetSessionToken = targetDeviceId
        ? remoteSessionByDeviceRef.current[targetDeviceId]?.sessionToken
        : null;
      const targetServerPublicKey = targetDeviceId
        ? remoteSessionByDeviceRef.current[targetDeviceId]?.serverPublicKey
        : null;
      const hasTargetDeviceSession =
        typeof targetSessionToken === 'string' && targetSessionToken.trim().length > 0;
      const hasTargetDeviceServerPublicKey =
        typeof targetServerPublicKey === 'string' && targetServerPublicKey.trim().length > 0;
      const hasCurrentServerPublicKey =
        typeof encryptionKeysRef.current?.serverPublicKeyBase64 === 'string' &&
        encryptionKeysRef.current.serverPublicKeyBase64.trim().length > 0;
      const canUseActiveDeviceSession =
        Boolean(activeRemoteDeviceId) &&
        targetDeviceId === activeRemoteDeviceId &&
        typeof remoteSessionTokenRef.current === 'string' &&
        remoteSessionTokenRef.current.trim().length > 0 &&
        hasCurrentServerPublicKey;
      return Boolean(
        targetDeviceId &&
        ((hasTargetDeviceSession && hasTargetDeviceServerPublicKey) || canUseActiveDeviceSession) &&
        signingKeysRef.current?.privateKeyBase64 &&
        encryptionKeysRef.current?.privateKeyBase64
      );
    },
    [
      activeRemoteDeviceIdRef,
      encryptionKeysRef,
      resolveDeepLinkDeviceId,
      remoteSessionByDeviceRef,
      remoteSessionTokenRef,
      signingKeysRef,
    ]
  );

  const canOpenDeepLinkWithoutPublicSession = useCallback(
    (target: NonNullable<DeepLinkTarget>) => {
      if (canOpenRemoteSurfaceWithoutPublicSession(target)) {
        return true;
      }
      return canOpenSessionWithoutPublicSession(target);
    },
    [canOpenRemoteSurfaceWithoutPublicSession, canOpenSessionWithoutPublicSession]
  );

  const readPendingXOAuthRequest = useCallback(async (): Promise<PendingXOAuthRequest | null> => {
    const inMemoryRequest = pendingXOAuthRequestRef.current;
    if (inMemoryRequest) {
      return inMemoryRequest;
    }

    const storedRequest = await SecureStore.getItemAsync(xOAuthRequestStorageKey);
    if (!storedRequest) {
      return null;
    }

    try {
      const parsed = JSON.parse(storedRequest) as {
        flow?: string;
        oauthToken?: string;
        oauthTokenSecret?: string;
        state?: string;
        codeVerifier?: string;
        createdAtMs?: number;
        apiBaseUrl?: string;
      };
      if (parsed.flow === 'pkce') {
        if (
          typeof parsed.state !== 'string' ||
          typeof parsed.codeVerifier !== 'string' ||
          typeof parsed.createdAtMs !== 'number'
        ) {
          return null;
        }
        const normalizedRequest = {
          flow: 'pkce' as const,
          state: parsed.state,
          codeVerifier: parsed.codeVerifier,
          createdAtMs: parsed.createdAtMs,
          apiBaseUrl: typeof parsed.apiBaseUrl === 'string' ? parsed.apiBaseUrl : undefined,
        };
        pendingXOAuthRequestRef.current = normalizedRequest;
        return normalizedRequest;
      }
      if (
        typeof parsed.oauthToken !== 'string' ||
        typeof parsed.oauthTokenSecret !== 'string' ||
        typeof parsed.createdAtMs !== 'number'
      ) {
        return null;
      }
      const normalizedRequest = {
        flow: 'oauth1' as const,
        oauthToken: parsed.oauthToken,
        oauthTokenSecret: parsed.oauthTokenSecret,
        createdAtMs: parsed.createdAtMs,
        apiBaseUrl: typeof parsed.apiBaseUrl === 'string' ? parsed.apiBaseUrl : undefined,
      };
      pendingXOAuthRequestRef.current = normalizedRequest;
      return normalizedRequest;
    } catch (error) {
      console.warn('[auth] Failed to parse stored X OAuth request', error);
      return null;
    }
  }, [pendingXOAuthRequestRef, xOAuthRequestStorageKey]);

  const clearPendingXOAuthRequest = useCallback(async () => {
    pendingXOAuthRequestRef.current = null;
    await SecureStore.deleteItemAsync(xOAuthRequestStorageKey);
  }, [pendingXOAuthRequestRef, xOAuthRequestStorageKey]);

  const handleDeepLink = useCallback(
    (url: string | null, notificationData?: NotificationTargetData | null) => {
      if (!url) {
        return;
      }
      const normalizedUrl = url.trim();
      if (!normalizedUrl) {
        return;
      }
      const normalizedDeepLinkUrl = normalizeMobileOpenDeepLinkUrl(normalizedUrl);
      const recent = recentDeepLinkRef.current;
      const now = Date.now();
      if (recent && recent.url === normalizedDeepLinkUrl && now - recent.handledAt < 1500) {
        return;
      }
      recentDeepLinkRef.current = {
        url: normalizedDeepLinkUrl,
        handledAt: now,
      };
      initialUrlResolvedRef.current = true;

      const googleOAuthPayload = parseGoogleOAuthDeepLink(normalizedUrl);
      if (googleOAuthPayload) {
        const callbackState = googleOAuthPayload.state;
        const pendingBrowserOAuthState = pendingGoogleBrowserOAuthStateRef.current;
        const hasNativeMarker =
          typeof callbackState === 'string' && callbackState.includes(GOOGLE_NATIVE_STATE_MARKER);

        if (!callbackState || !hasNativeMarker) {
          pendingGoogleBrowserOAuthStateRef.current = null;
          setAuthError('Google Sign-In state was missing or invalid. Please try again.');
          return;
        }

        if (!pendingBrowserOAuthState) {
          setAuthError('Google Sign-In session expired. Please try signing in again.');
          return;
        }

        if (Date.now() - pendingBrowserOAuthState.createdAtMs > GOOGLE_NATIVE_OAUTH_STATE_TTL_MS) {
          pendingGoogleBrowserOAuthStateRef.current = null;
          setAuthError('Google Sign-In session expired. Please try signing in again.');
          return;
        }

        if (pendingBrowserOAuthState.value !== callbackState) {
          pendingGoogleBrowserOAuthStateRef.current = null;
          setAuthError('Google Sign-In state mismatch. Please try signing in again.');
          return;
        }

        if (googleOAuthPayload.error) {
          pendingGoogleBrowserOAuthStateRef.current = null;
          setAuthError(`Google Sign-In failed: ${googleOAuthPayload.error}`);
          return;
        }
        if (!googleOAuthPayload.authorizationCode) {
          pendingGoogleBrowserOAuthStateRef.current = null;
          setAuthError('Google Sign-In did not return an authorization code.');
          return;
        }

        const finalize = finalizeWithAuthorizationCodeRef.current;
        if (!finalize) {
          setAuthError('Google Sign-In is not ready yet. Please try again.');
          return;
        }

        pendingGoogleBrowserOAuthStateRef.current = null;
        setAuthError(null);
        setIsSigningIn(true);
        void finalize(googleOAuthPayload.authorizationCode, { includeWebRedirectUri: true })
          .catch((error: any) => {
            console.error('[auth] Failed to finalize native OAuth callback', error);
            setAuthError(error instanceof Error ? error.message : 'Unable to complete sign-in.');
          })
          .finally(() => {
            setIsSigningIn(false);
          });
        return;
      }

      const facebookOAuthPayload = parseFacebookOAuthDeepLink(url);
      if (facebookOAuthPayload) {
        const callbackState = facebookOAuthPayload.state;
        const pendingBrowserOAuthState = pendingFacebookBrowserOAuthStateRef.current;
        const hasNativeMarker =
          typeof callbackState === 'string' && callbackState.includes(FACEBOOK_NATIVE_STATE_MARKER);

        if (!callbackState || !hasNativeMarker) {
          pendingFacebookBrowserOAuthStateRef.current = null;
          setAuthError('Facebook Sign-In state was missing or invalid. Please try again.');
          return;
        }

        if (!pendingBrowserOAuthState) {
          setAuthError('Facebook Sign-In session expired. Please try signing in again.');
          return;
        }

        if (
          Date.now() - pendingBrowserOAuthState.createdAtMs >
          FACEBOOK_NATIVE_OAUTH_STATE_TTL_MS
        ) {
          pendingFacebookBrowserOAuthStateRef.current = null;
          setAuthError('Facebook Sign-In session expired. Please try signing in again.');
          return;
        }

        if (pendingBrowserOAuthState.value !== callbackState) {
          pendingFacebookBrowserOAuthStateRef.current = null;
          setAuthError('Facebook Sign-In state mismatch. Please try signing in again.');
          return;
        }

        if (facebookOAuthPayload.error) {
          pendingFacebookBrowserOAuthStateRef.current = null;
          setAuthError(`Facebook Sign-In failed: ${facebookOAuthPayload.error}`);
          return;
        }
        if (!facebookOAuthPayload.authorizationCode) {
          pendingFacebookBrowserOAuthStateRef.current = null;
          setAuthError('Facebook Sign-In did not return an authorization code.');
          return;
        }

        const finalize = finalizeWithFacebookAuthorizationCodeRef.current;
        if (!finalize) {
          setAuthError('Facebook Sign-In is not ready yet. Please try again.');
          return;
        }

        pendingFacebookBrowserOAuthStateRef.current = null;
        setAuthError(null);
        setIsSigningIn(true);
        void finalize(facebookOAuthPayload.authorizationCode)
          .catch((error: any) => {
            console.error('[auth] Failed to finalize Facebook OAuth callback', error);
            setAuthError(error instanceof Error ? error.message : 'Unable to complete sign-in.');
          })
          .finally(() => {
            setIsSigningIn(false);
          });
        return;
      }

      const xOAuthPayload = parseXOAuthDeepLink(url);
      if (xOAuthPayload) {
        const finalizeOAuth1 = finalizeWithXOAuth1Ref.current;
        const finalizePkce = finalizeWithXAuthorizationCodeRef.current;
        if (!finalizeOAuth1 && !finalizePkce) {
          setAuthError('X Sign-In is not ready yet. Please try again.');
          return;
        }

        void (async () => {
          const pendingXOAuthRequest = await readPendingXOAuthRequest();

          if (!pendingXOAuthRequest) {
            setAuthError('X Sign-In session expired. Please try signing in again.');
            return;
          }

          if (Date.now() - pendingXOAuthRequest.createdAtMs > X_OAUTH_REQUEST_TTL_MS) {
            await clearPendingXOAuthRequest();
            setAuthError('X Sign-In session expired. Please try signing in again.');
            return;
          }

          if (pendingXOAuthRequest.flow === 'pkce') {
            if (xOAuthPayload.error) {
              await clearPendingXOAuthRequest();
              setAuthError(`X Sign-In failed: ${xOAuthPayload.error}`);
              return;
            }

            if (!xOAuthPayload.state || pendingXOAuthRequest.state !== xOAuthPayload.state) {
              await clearPendingXOAuthRequest();
              setAuthError('X Sign-In state mismatch. Please try signing in again.');
              return;
            }

            if (!xOAuthPayload.authorizationCode) {
              await clearPendingXOAuthRequest();
              setAuthError('X Sign-In did not return an authorization code.');
              return;
            }

            if (!finalizePkce) {
              setAuthError('X Sign-In is not ready yet. Please try again.');
              return;
            }

            setAuthError(null);
            setIsSigningIn(true);
            void finalizePkce({
              authorizationCode: xOAuthPayload.authorizationCode,
              codeVerifier: pendingXOAuthRequest.codeVerifier,
              apiBaseUrlOverride: pendingXOAuthRequest.apiBaseUrl,
            })
              .catch(async (error: any) => {
                console.error('[auth] Failed to finalize X PKCE callback', error);
                await clearPendingXOAuthRequest();
                setAuthError(
                  error instanceof Error ? error.message : 'Unable to complete sign-in.'
                );
              })
              .finally(() => {
                setIsSigningIn(false);
              });
            return;
          }

          if (xOAuthPayload.denied) {
            await clearPendingXOAuthRequest();
            setAuthError('X Sign-In was cancelled.');
            return;
          }

          if (!xOAuthPayload.oauthToken || !xOAuthPayload.oauthVerifier) {
            await clearPendingXOAuthRequest();
            setAuthError('X Sign-In did not return a verifier.');
            return;
          }

          if (pendingXOAuthRequest.oauthToken !== xOAuthPayload.oauthToken) {
            await clearPendingXOAuthRequest();
            setAuthError('X Sign-In token mismatch. Please try signing in again.');
            return;
          }

          if (!finalizeOAuth1) {
            setAuthError('X Sign-In is not ready yet. Please try again.');
            return;
          }

          setAuthError(null);
          setIsSigningIn(true);
          void finalizeOAuth1({
            oauthToken: xOAuthPayload.oauthToken,
            oauthVerifier: xOAuthPayload.oauthVerifier,
            oauthTokenSecret: pendingXOAuthRequest.oauthTokenSecret,
            apiBaseUrlOverride: pendingXOAuthRequest.apiBaseUrl,
          })
            .catch(async (error: any) => {
              console.error('[auth] Failed to finalize X OAuth callback', error);
              await clearPendingXOAuthRequest();
              setAuthError(error instanceof Error ? error.message : 'Unable to complete sign-in.');
            })
            .finally(() => {
              setIsSigningIn(false);
            });
        })();
        return;
      }

      const parsedTarget = parseDeepLink(normalizedDeepLinkUrl);
      const notificationAgentId =
        notificationData && typeof notificationData.agentId === 'string'
          ? notificationData.agentId.trim()
          : '';
      const target =
        parsedTarget?.type === 'session' && notificationAgentId
          ? { ...parsedTarget, agentId: notificationAgentId }
          : parsedTarget;
      if (!target) {
        console.log('[DeepLink] Could not parse URL:', url);
        logAppEvent('deep_link_failed', { reason: 'parse_failed' });
        return;
      }

      if (!hasSession && !canOpenDeepLinkWithoutPublicSession(target)) {
        console.log('[DeepLink] Storing pending deep link (no session yet)');
        logAppEvent('deep_link_deferred_no_session');
        pendingDeepLinkRef.current = target;
        pendingDeepLinkNotificationDataRef.current = notificationData ?? null;
        return;
      }

      if (
        target.type !== 'remote-surface' &&
        !resolveDeepLinkDeviceId('deviceId' in target ? target.deviceId : null)
      ) {
        console.log('[DeepLink] Storing pending deep link (device scope not ready yet)');
        logAppEvent('deep_link_deferred_no_device');
        pendingDeepLinkRef.current = target;
        pendingDeepLinkNotificationDataRef.current = notificationData ?? null;
        return;
      }

      pendingDeepLinkReplayDiagnosticRef.current = null;
      pendingDeepLinkRef.current = null;
      pendingDeepLinkNotificationDataRef.current = null;
      console.log('[DeepLink] Opening chat:', target);
      openDeepLinkTarget(target, notificationData);
    },
    [
      clearPendingXOAuthRequest,
      finalizeWithAuthorizationCodeRef,
      finalizeWithFacebookAuthorizationCodeRef,
      finalizeWithXOAuth1Ref,
      finalizeWithXAuthorizationCodeRef,
      FACEBOOK_NATIVE_OAUTH_STATE_TTL_MS,
      FACEBOOK_NATIVE_STATE_MARKER,
      GOOGLE_NATIVE_OAUTH_STATE_TTL_MS,
      GOOGLE_NATIVE_STATE_MARKER,
      canOpenDeepLinkWithoutPublicSession,
      hasSession,
      logAppEvent,
      openDeepLinkTarget,
      parseDeepLink,
      parseFacebookOAuthDeepLink,
      parseGoogleOAuthDeepLink,
      parseXOAuthDeepLink,
      pendingFacebookBrowserOAuthStateRef,
      pendingDeepLinkRef,
      resolveDeepLinkDeviceId,
      pendingGoogleBrowserOAuthStateRef,
      readPendingXOAuthRequest,
      X_OAUTH_REQUEST_TTL_MS,
      setAuthError,
      setIsSigningIn,
    ]
  );

  const decryptNotificationPayload = useCallback(
    async (payload: Record<string, unknown>) => {
      const encryptedPayload = payload.encryptedPayload as
        | {
            senderPublicKey?: string;
            envelope?: unknown;
          }
        | undefined;
      if (!encryptedPayload || typeof encryptedPayload !== 'object') {
        return null;
      }

      const senderPublicKey =
        typeof encryptedPayload.senderPublicKey === 'string'
          ? encryptedPayload.senderPublicKey
          : null;
      const envelope = encryptedPayload.envelope;

      if (!senderPublicKey || !isEncryptedEnvelope(envelope)) {
        return null;
      }

      let privateKeyBase64: string | null = encryptionKeysRef.current?.privateKeyBase64 ?? null;
      if (!privateKeyBase64) {
        const storedEncryptionKeys = await SecureStore.getItemAsync(encryptionKeysStorageKey);
        if (storedEncryptionKeys) {
          try {
            const parsed = JSON.parse(storedEncryptionKeys) as { privateKeyBase64?: string };
            if (typeof parsed.privateKeyBase64 === 'string') {
              privateKeyBase64 = parsed.privateKeyBase64;
            }
          } catch (error) {
            console.warn('[Notifications] Failed to parse stored encryption keys:', error);
          }
        }
      }

      if (!privateKeyBase64) {
        console.warn('[Notifications] Missing device encryption key for notification decryption');
        return null;
      }

      try {
        const aesKey = deriveAESKey(privateKeyBase64, senderPublicKey);
        const decrypted = decryptPayload(aesKey, envelope);
        if (decrypted && typeof decrypted === 'object') {
          return decrypted as Record<string, unknown>;
        }
      } catch (error) {
        console.warn('[Notifications] Failed to decrypt notification payload:', error);
      }

      return null;
    },
    [decryptPayload, deriveAESKey, encryptionKeysRef, encryptionKeysStorageKey, isEncryptedEnvelope]
  );

  useEffect(() => {
    const target = pendingDeepLinkRef.current;
    if (!target) {
      return;
    }
    if (!hasSession && !remoteAuthBootstrapReady) {
      return;
    }
    if (!hasSession && !canOpenDeepLinkWithoutPublicSession(target)) {
      if (target.type === 'start') {
        return;
      }
      const targetDeviceId =
        typeof (target as any).deviceId === 'string' && (target as any).deviceId.trim().length > 0
          ? (target as any).deviceId.trim()
          : null;
      const activeRemoteDeviceId =
        typeof activeRemoteDeviceIdRef.current === 'string' &&
        activeRemoteDeviceIdRef.current.trim().length > 0
          ? activeRemoteDeviceIdRef.current.trim()
          : null;
      const targetSessionToken = targetDeviceId
        ? remoteSessionByDeviceRef.current[targetDeviceId]?.sessionToken
        : null;
      const targetServerPublicKey = targetDeviceId
        ? remoteSessionByDeviceRef.current[targetDeviceId]?.serverPublicKey
        : null;
      const hasCurrentServerPublicKey =
        typeof encryptionKeysRef.current?.serverPublicKeyBase64 === 'string' &&
        encryptionKeysRef.current.serverPublicKeyBase64.trim().length > 0;
      const diagnosticKey = JSON.stringify({
        targetType: (target as any).type ?? null,
        targetDeviceId,
        activeRemoteDeviceId,
        remoteAuthBootstrapReady,
        hasTargetDeviceSession:
          typeof targetSessionToken === 'string' && targetSessionToken.trim().length > 0,
        hasTargetDeviceServerPublicKey:
          typeof targetServerPublicKey === 'string' && targetServerPublicKey.trim().length > 0,
        hasActiveRemoteSessionToken:
          typeof remoteSessionTokenRef.current === 'string' &&
          remoteSessionTokenRef.current.trim().length > 0,
        hasActiveServerPublicKey: hasCurrentServerPublicKey,
        hasSigningKey: Boolean(signingKeysRef.current?.privateKeyBase64),
        hasEncryptionKey: Boolean(encryptionKeysRef.current?.privateKeyBase64),
        remoteSessionDeviceCount: Object.keys(remoteSessionByDeviceRef.current ?? {}).length,
      });
      if (pendingDeepLinkReplayDiagnosticRef.current !== diagnosticKey) {
        pendingDeepLinkReplayDiagnosticRef.current = diagnosticKey;
        console.warn(
          '[DeepLink] Pending deep link not replayable after remote bootstrap',
          JSON.parse(diagnosticKey)
        );
      }
      return;
    }
    pendingDeepLinkReplayDiagnosticRef.current = null;
    if (
      target.type !== 'remote-surface' &&
      !resolveDeepLinkDeviceId('deviceId' in target ? target.deviceId : null)
    ) {
      return;
    }
    const notificationData = pendingDeepLinkNotificationDataRef.current;
    pendingDeepLinkRef.current = null;
    pendingDeepLinkNotificationDataRef.current = null;
    console.log('[DeepLink] Processing pending deep link after session ready:', target);
    openDeepLinkTarget(target, notificationData);
  }, [
    canOpenDeepLinkWithoutPublicSession,
    activeRemoteDeviceIdRef,
    encryptionKeysRef,
    hasSession,
    openDeepLinkTarget,
    pendingDeepLinkRef,
    remoteAuthBootstrapReady,
    remoteSessionByDeviceRef,
    remoteSessionTokenRef,
    resolveDeepLinkDeviceId,
    signingKeysRef,
  ]);

  useEffect(() => {
    if (Platform.OS === 'web') {
      return;
    }

    notificationResponseListenerRef.current = Notifications.addNotificationResponseReceivedListener(
      async response => {
        const responseKey = buildMobileNotificationResponseKey(response);
        const responseHandledAt = responseKey
          ? handledNotificationResponsesRef.current.get(responseKey)
          : undefined;
        if (responseHandledAt && Date.now() - responseHandledAt < 60_000) {
          return;
        }
        if (responseKey) {
          handledNotificationResponsesRef.current.set(responseKey, Date.now());
        }
        void Notifications.clearLastNotificationResponseAsync();
        console.log('[Notifications] Response received:', JSON.stringify(response, null, 2));

        const trigger = response.notification.request.trigger as
          | {
              payload?: Record<string, unknown>;
            }
          | undefined;
        const contentData = response.notification.request.content.data as
          | Record<string, unknown>
          | undefined;

        const rawNotificationData = {
          ...contentData,
          ...trigger?.payload,
        };
        const decryptedData = await decryptNotificationPayload(rawNotificationData);
        const notificationData = decryptedData
          ? { ...rawNotificationData, ...decryptedData }
          : rawNotificationData;
        const agentId =
          typeof notificationData.agentId === 'string' ? notificationData.agentId : undefined;
        const sessionId =
          typeof notificationData.sessionId === 'string' ? notificationData.sessionId : undefined;
        const toolExecutionId =
          typeof notificationData.id === 'string' ? notificationData.id : undefined;
        const notificationType =
          typeof notificationData.type === 'string' ? notificationData.type : undefined;
        const actionIdentifier = response.actionIdentifier;
        const userText = (response as any).userText;
        const deepLink = buildMobileNotificationResponseDeepLink(
          notificationData,
          actionIdentifier,
          typeof userText === 'string' ? userText : null
        );

        console.log('[Notifications] Action:', actionIdentifier, 'Text:', userText);

        if (actionIdentifier && actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) {
          if (
            notificationType === 'tool_approval_required' &&
            toolExecutionId &&
            agentId &&
            (actionIdentifier === 'approve' ||
              actionIdentifier === 'approve_all' ||
              actionIdentifier === 'reject')
          ) {
            try {
              const token = await SecureStore.getItemAsync('accessToken');
              if (!token) {
                console.warn('[Notifications] No access token for notification action');
                return;
              }
              if (!remoteSessionTokenRef.current) {
                const storedRemoteSessionToken = await SecureStore.getItemAsync(
                  remoteSessionTokenStorageKey
                );
                if (storedRemoteSessionToken) {
                  remoteSessionTokenRef.current = storedRemoteSessionToken;
                }
              }
              if (!signingKeysRef.current?.privateKeyBase64) {
                const storedSigningKeys = await SecureStore.getItemAsync(signingKeysStorageKey);
                if (storedSigningKeys) {
                  try {
                    const parsed = JSON.parse(storedSigningKeys) as {
                      privateKeyBase64?: string;
                      publicKeyBase64?: string;
                      algorithm?: string;
                    };
                    if (parsed.privateKeyBase64 && parsed.publicKeyBase64) {
                      const algorithm =
                        parsed.algorithm === 'RSA-SHA256'
                          ? 'RSA-SHA256'
                          : parsed.algorithm === 'Ed25519'
                            ? 'Ed25519'
                            : inferSigningAlgorithm(parsed.publicKeyBase64);
                      signingKeysRef.current = {
                        privateKeyBase64: parsed.privateKeyBase64,
                        publicKeyBase64: parsed.publicKeyBase64,
                        algorithm,
                      };
                    }
                  } catch (parseError) {
                    console.warn(
                      '[Notifications] Failed to parse stored signing keys for action:',
                      parseError
                    );
                  }
                }
              }
              if (
                !encryptionKeysRef.current?.privateKeyBase64 ||
                !encryptionKeysRef.current?.serverPublicKeyBase64
              ) {
                const storedEncryptionKeys =
                  await SecureStore.getItemAsync(encryptionKeysStorageKey);
                if (storedEncryptionKeys) {
                  try {
                    const parsed = JSON.parse(storedEncryptionKeys) as {
                      privateKeyBase64?: string;
                      publicKeyBase64?: string;
                      serverPublicKeyBase64?: string;
                    };
                    if (
                      parsed.privateKeyBase64 &&
                      parsed.publicKeyBase64 &&
                      parsed.serverPublicKeyBase64
                    ) {
                      encryptionKeysRef.current = {
                        privateKeyBase64: parsed.privateKeyBase64,
                        publicKeyBase64: parsed.publicKeyBase64,
                        serverPublicKeyBase64: parsed.serverPublicKeyBase64,
                      };
                    }
                  } catch (parseError) {
                    console.warn(
                      '[Notifications] Failed to parse stored encryption keys for action:',
                      parseError
                    );
                  }
                }
              }

              const isApproveAll = actionIdentifier === 'approve_all';
              const action = actionIdentifier === 'reject' ? 'reject' : 'approve';
              const resolvedAgent = resolveAgentTarget(agentId, activeRemoteDeviceIdRef.current);
              const remoteRuntimeClient = createRuntimeApiClient({
                baseUrl: remoteAccessRootUrl,
                context: 'remote',
              });
              const bearerToken = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
              const withFallbackAuthHeaders = (headers: Record<string, string>) => {
                if (!headers.Authorization) {
                  headers.Authorization = bearerToken;
                }
                if (!headers['X-Aglit-Authorization']) {
                  headers['X-Aglit-Authorization'] = bearerToken;
                }
                return headers;
              };
              const approvalUrl = remoteRuntimeClient.url(
                isApproveAll
                  ? RuntimeApiEndpoint.APPROVE_ALL_TOOLS_PUBLIC
                  : RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC,
                {},
                {
                  query: resolvedAgent.deviceId ? { deviceId: resolvedAgent.deviceId } : undefined,
                }
              );
              const approvalPayload = isApproveAll
                ? {
                    sessionId,
                    targetSessionId: sessionId,
                    reason: 'Always approve from mobile notification',
                  }
                : {
                    ...buildMobileMcpToolCall({
                      toolName: 'p1_system',
                      args: {
                        action,
                        toolExecutionId,
                        ...(sessionId ? { targetSessionId: sessionId } : {}),
                      },
                      reason: `UI: ${
                        action === 'approve' ? 'Approve' : 'Reject'
                      } pending tool from mobile notification`,
                      idPrefix: 'mobile-notification-tool-approval',
                    }),
                    context: {
                      agentId: resolvedAgent.baseAgentId,
                    },
                  };
              const signedApprovalRequest = buildSignedRequest('POST', approvalPayload, {
                encrypt: true,
              });

              const apiResponse = await fetch(approvalUrl, {
                method: 'POST',
                headers: withFallbackAuthHeaders({ ...signedApprovalRequest.headers }),
                body: signedApprovalRequest.body,
              });

              if (apiResponse.ok && actionIdentifier === 'approve_all' && sessionId) {
                const agentModeUrl = remoteRuntimeClient.url(
                  RuntimeApiEndpoint.UPDATE_AGENT_MODE,
                  { sessionId },
                  {
                    query: resolvedAgent.deviceId
                      ? { deviceId: resolvedAgent.deviceId }
                      : undefined,
                  }
                );
                const agentModePayload = {
                  agentId: resolvedAgent.baseAgentId,
                  autoApproveTools: true,
                };
                const signedAgentModeRequest = buildSignedRequest('PATCH', agentModePayload, {
                  encrypt: true,
                });

                await fetch(agentModeUrl, {
                  method: 'PATCH',
                  headers: withFallbackAuthHeaders({ ...signedAgentModeRequest.headers }),
                  body: signedAgentModeRequest.body,
                });
              }
            } catch (error) {
              console.warn('[Notifications] Failed to handle approval action:', error);
            }
            return;
          }
        }

        if (deepLink) {
          handleDeepLink(deepLink, notificationData);
        }
      }
    );

    linkingListenerRef.current = Linking.addEventListener('url', event => {
      handleDeepLink(event.url);
    });

    if (!initialUrlProcessedRef.current) {
      initialUrlProcessedRef.current = true;
      const probeInitialUrl = () => {
        if (initialUrlResolvedRef.current) {
          return;
        }
        void Linking.getInitialURL().then(url => {
          if (url) {
            handleDeepLink(url);
          }
        });
      };
      probeInitialUrl();
      initialUrlProbeTimeoutsRef.current = [750, 2000].map(delayMs =>
        setTimeout(() => {
          probeInitialUrl();
        }, delayMs)
      );
    }

    void Notifications.getLastNotificationResponseAsync().then(async response => {
      if (!response) {
        return;
      }
      if (
        response.actionIdentifier === 'approve' ||
        response.actionIdentifier === 'approve_all' ||
        response.actionIdentifier === 'reject'
      ) {
        void Notifications.clearLastNotificationResponseAsync();
        return;
      }
      const responseKey = buildMobileNotificationResponseKey(response);
      const responseHandledAt = responseKey
        ? handledNotificationResponsesRef.current.get(responseKey)
        : undefined;
      if (responseHandledAt && Date.now() - responseHandledAt < 60_000) {
        return;
      }
      if (responseKey) {
        handledNotificationResponsesRef.current.set(responseKey, Date.now());
      }
      void Notifications.clearLastNotificationResponseAsync();
      const trigger = response.notification.request.trigger as
        | { payload?: Record<string, unknown> }
        | undefined;
      const contentData = response.notification.request.content.data as
        | Record<string, unknown>
        | undefined;
      const rawNotificationData = {
        ...(contentData ?? {}),
        ...(trigger?.payload ?? {}),
      };
      const decryptedData = await decryptNotificationPayload(rawNotificationData);
      const notificationData = decryptedData
        ? { ...rawNotificationData, ...decryptedData }
        : rawNotificationData;
      const userText = (response as { userText?: unknown }).userText;
      const deepLink = buildMobileNotificationResponseDeepLink(
        notificationData,
        response.actionIdentifier,
        typeof userText === 'string' ? userText : null
      );
      if (deepLink) {
        handleDeepLink(deepLink, notificationData);
      }
    });

    return () => {
      if (notificationResponseListenerRef.current) {
        notificationResponseListenerRef.current.remove();
        notificationResponseListenerRef.current = null;
      }
      if (linkingListenerRef.current) {
        linkingListenerRef.current.remove();
        linkingListenerRef.current = null;
      }
      for (const timeout of initialUrlProbeTimeoutsRef.current) {
        clearTimeout(timeout);
      }
      initialUrlProbeTimeoutsRef.current = [];
    };
  }, [
    activeRemoteDeviceIdRef,
    buildSignedRequest,
    decryptNotificationPayload,
    encryptionKeysRef,
    encryptionKeysStorageKey,
    handleDeepLink,
    inferSigningAlgorithm,
    remoteAccessRootUrl,
    remoteSessionTokenRef,
    remoteSessionTokenStorageKey,
    resolveAgentTarget,
    signingKeysRef,
    signingKeysStorageKey,
  ]);
}
