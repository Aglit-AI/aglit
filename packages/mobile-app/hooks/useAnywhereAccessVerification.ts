import { useCallback, useEffect, useRef } from 'react';

import * as SecureStore from 'expo-secure-store';
import { createRuntimeApiClient, RuntimeApiEndpoint } from '@aglit-ai/types';
import { decideConnectFlowWithoutSessionPayload } from './anywhereAccessDecision';
import type { RemoteTwoFactorChallenge } from '../stores/anywhere-access-store';
import {
  CONNECTION_LOST,
  DESKTOP_UNREACHABLE,
  TWO_FACTOR_REQUEST_TIMEOUT_MS,
  resolveRemoteRuntimeBaseUrlForDevice,
} from '../config/mobileRuntimeConfig';
import { deriveECDHPublicKeyBase64 } from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { useAnywhereAccessStore } from '../stores/anywhere-access-store';
import { injectMobileWebViewBridgeRepair } from '../utils/mobileWebViewBridgeRepair';
import { preparePersistentNotificationEncryptionIdentity } from '../notifications/mobilePushEncryptionIdentity';

const CLIENT_INSTANCE_STORAGE_KEY = 'aglit_client_instance_id';
const PUSH_TOKEN_STORAGE_KEY = 'aglit_push_token';
const REMOTE_SESSION_ID_STORAGE_KEY = 'aglit_remote_session_id';
const REMOTE_SESSION_TOKEN_STORAGE_KEY = 'aglit_remote_session_token';
const SIGNING_KEYS_STORAGE_KEY = 'aglit_signing_keys';
const ENCRYPTION_KEYS_STORAGE_KEY = 'aglit_encryption_keys';
const CHAT_FETCH_LIMIT = 20;
const STALE_TWO_FACTOR_CHALLENGE_REASONS = new Set([
  'challenge_not_found',
  'challenge_expired',
  'challenge_revoked',
  'already_verified',
]);
const DESKTOP_UNAVAILABLE_REASONS = new Set([
  'desktop_unreachable',
  'desktop_unavailable',
  'connection_lost',
  'tunnel_unreachable',
]);

const isDesktopUnavailableResponse = (payload: any, status?: number): boolean => {
  const reason =
    typeof payload?.reason === 'string'
      ? payload.reason.trim().toLowerCase()
      : typeof payload?.code === 'string'
        ? payload.code.trim().toLowerCase()
        : '';
  const message =
    typeof payload?.message === 'string'
      ? payload.message.trim().toLowerCase()
      : typeof payload?.error === 'string'
        ? payload.error.trim().toLowerCase()
        : '';

  return (
    (typeof status === 'number' && status >= 500) ||
    DESKTOP_UNAVAILABLE_REASONS.has(reason) ||
    message.includes('offline') ||
    message.includes('unreachable') ||
    message.includes('connection lost')
  );
};

const remoteRuntimeClient = createRuntimeApiClient({
  baseUrl: resolveRemoteRuntimeBaseUrlForDevice(null),
  context: 'remote',
});

const deleteRemoteSessionTokenHeaders = (headers: Record<string, string>): void => {
  delete headers['X-Aglit-Remote-Session'];
  delete headers['x-aglit-remote-session'];
};

const hasRemoteSessionTokenHeader = (headers: Record<string, string>): boolean =>
  typeof headers['X-Aglit-Remote-Session'] === 'string' ||
  typeof headers['x-aglit-remote-session'] === 'string';

const isPublicAuthRequiredPayload = (payload: any): boolean => {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  const authModeHint = typeof payload.authModeHint === 'string' ? payload.authModeHint.trim() : '';
  const authMode = typeof payload.authMode === 'string' ? payload.authMode.trim() : '';
  return (
    payload.authenticated === false &&
    (payload.requiresEmail === true ||
      payload.requiresApiKey === true ||
      authModeHint.length > 0 ||
      authMode.length > 0)
  );
};

const requestRemoteAuthStatus = async (
  targetDeviceId: string | null,
  targetWorkspaceId: string | null,
  options?: {
    headers?: Record<string, string>;
    query?: Record<string, string | number | boolean | null | undefined>;
    credentials?: 'omit' | 'same-origin' | 'include';
    signal?: AbortSignal;
  }
): Promise<Response> =>
  fetch(
    remoteRuntimeClient.url(
      RuntimeApiEndpoint.CHECK_AUTH,
      {},
      {
        query: {
          ...(targetDeviceId ? { deviceId: targetDeviceId } : {}),
          ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
          ...(options?.query ?? {}),
        },
      }
    ),
    {
      method: 'GET',
      headers: options?.headers,
      credentials: options?.credentials ?? 'include',
      signal: options?.signal,
    }
  );

const requestRemoteAuthenticate = async (
  targetDeviceId: string | null,
  targetWorkspaceId: string | null,
  options: {
    headers?: Record<string, string>;
    body?: unknown;
    credentials?: 'omit' | 'same-origin' | 'include';
  }
): Promise<Response> =>
  fetch(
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

function getTwoFactorFailureReason(payload: any, responseStatus: number): string {
  const raw =
    typeof payload?.reason === 'string'
      ? payload.reason
      : typeof payload?.code === 'string'
        ? payload.code
        : typeof payload?.error?.code === 'string'
          ? payload.error.code
          : '';
  return raw.trim() || `status_${responseStatus}`;
}

export function useAnywhereAccessVerification(props: any) {
  const {
    hasSession,
    agentsError,
    chatsError,
    accessTokenRef,
    publicSessionIdRef,
    clearAuthStateRef,
    buildAuthHeaders,
    clientInstanceIdRef,
    generateNonce,
    twoFactorTargetDeviceIdRef,
    pinnedRemoteDeviceIdRef,
    activeRemoteDeviceIdRef,
    remoteDevicesRef,
    remoteSessionByDeviceRef,
    sharedKeychainModule,
    userEmail,
    registerDeviceWithBackend,
    inferSigningAlgorithm,
    deriveAESKey,
    generateEd25519KeyPair,
    generateECDHKeyPair,
    resetRemoteAccessCredentials,
    loadAgents,
    loadChats,
    loadTasks,
    loadHomeReferences,
    setRemoteDevices,
    applyRemoteSessionForDevice,
    applyChallengeTargetFromPayload,
    buildDefaultDeviceLabel,
    persistRemoteSessionMap,
    pickPreferredRemoteDeviceId,
    runtime,
    suppressAutoTwoFactorDialogRef,
    hasOpenChatTarget,
    resumePendingChatTargetAfterAuth,
    refreshAccessTokenSafely,
    resolveRemoteOverlayWorkspaceId,
    chatWebViewRef,
    mountedChatTarget,
  } = props;
  const setDialogBindings = useAnywhereAccessStore(state => state.setDialogBindings);
  const showAnywhereAccessDialog = useAnywhereAccessStore(state => state.showAnywhereAccessDialog);
  const setShowAnywhereAccessDialog = useAnywhereAccessStore(
    state => state.setShowAnywhereAccessDialog
  );
  const twoFactorChallenge = useAnywhereAccessStore(state => state.twoFactorChallenge);
  const setTwoFactorChallenge = useAnywhereAccessStore(state => state.setTwoFactorChallenge);
  const twoFactorCode = useAnywhereAccessStore(state => state.twoFactorCode);
  const setTwoFactorCode = useAnywhereAccessStore(state => state.setTwoFactorCode);
  const twoFactorDeviceLabel = useAnywhereAccessStore(state => state.twoFactorDeviceLabel);
  const setTwoFactorDeviceLabel = useAnywhereAccessStore(state => state.setTwoFactorDeviceLabel);
  const twoFactorError = useAnywhereAccessStore(state => state.twoFactorError);
  const setTwoFactorError = useAnywhereAccessStore(state => state.setTwoFactorError);
  const isTwoFactorLoading = useAnywhereAccessStore(state => state.isTwoFactorLoading);
  const setIsTwoFactorLoading = useAnywhereAccessStore(state => state.setIsTwoFactorLoading);
  const setIsTwoFactorVerifying = useAnywhereAccessStore(state => state.setIsTwoFactorVerifying);
  const {
    allowAnyDeviceForTwoFactorRef,
    twoFactorFlowRef,
    autoTwoFactorRequestedRef,
    pendingSilentTwoFactorRequestRef,
    openedAnywhereAccessDialogRef,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    forceNewChallengeRef,
    reconnectAttemptRef,
    reconnectTimeoutRef,
    hadValidSessionRef,
    setAgentsError,
    setChatsError,
    logAppEvent,
  } = runtime;

  const getClientInstanceId = useCallback(async (): Promise<string> => {
    if (clientInstanceIdRef.current) {
      return clientInstanceIdRef.current;
    }
    try {
      const stored = await SecureStore.getItemAsync(CLIENT_INSTANCE_STORAGE_KEY);
      if (stored && stored.trim().length > 0) {
        clientInstanceIdRef.current = stored.trim();
        return stored.trim();
      }
    } catch {
      // ignore
    }
    const newId = generateNonce();
    clientInstanceIdRef.current = newId;
    void SecureStore.setItemAsync(CLIENT_INSTANCE_STORAGE_KEY, newId).catch(() => {});
    return newId;
  }, [clientInstanceIdRef, CLIENT_INSTANCE_STORAGE_KEY, generateNonce]);

  const resolveActiveDeviceFallback = useCallback((): string | null => {
    const activeDeviceId =
      typeof activeRemoteDeviceIdRef.current === 'string'
        ? activeRemoteDeviceIdRef.current.trim()
        : '';
    if (!activeDeviceId) {
      return null;
    }
    const devices = Array.isArray(remoteDevicesRef?.current) ? remoteDevicesRef.current : [];
    if (devices.length === 0) {
      return activeDeviceId;
    }
    const activeDevice = devices.find(
      (device: { deviceId?: string }) => device.deviceId?.trim() === activeDeviceId
    );
    return activeDevice && activeDevice.enabled !== false && activeDevice.isHealthy !== false
      ? activeDeviceId
      : null;
  }, [activeRemoteDeviceIdRef, remoteDevicesRef]);

  const resolveRemoteAuthWorkspaceId = useCallback((): string | null => {
    const workspaceId = resolveRemoteOverlayWorkspaceId?.();
    const normalized = typeof workspaceId === 'string' ? workspaceId.trim() : '';
    if (!normalized || normalized === '__default__' || normalized === 'default') {
      return null;
    }
    return normalized;
  }, [resolveRemoteOverlayWorkspaceId]);

  const handleAnywhereAccessComplete = useCallback(
    (source: string) => {
      const resolvedDeviceId =
        twoFactorTargetDeviceIdRef.current ??
        pinnedRemoteDeviceIdRef.current ??
        activeRemoteDeviceIdRef.current ??
        pickPreferredRemoteDeviceId(null);
      if (resolvedDeviceId && resolvedDeviceId !== activeRemoteDeviceIdRef.current) {
        applyRemoteSessionForDevice(resolvedDeviceId, null, { reloadWebView: false });
      }
      console.log('[2FA] Completing Anywhere Access flow', {
        source,
        showAnywhereAccessDialog,
        activeRemoteDeviceId: resolvedDeviceId ?? activeRemoteDeviceIdRef.current,
        pinnedRemoteDeviceId: pinnedRemoteDeviceIdRef.current,
        targetDeviceId: twoFactorTargetDeviceIdRef.current,
        hasChallenge: Boolean(twoFactorChallenge),
        flow: twoFactorFlowRef.current,
      });
      suppressAutoTwoFactorDialogRef.current = true;
      setShowAnywhereAccessDialog(false);
      setAgentsError(null);
      setChatsError(null);
      openedAnywhereAccessDialogRef.current = false;
      allowAnyDeviceForTwoFactorRef.current = false;
      pendingSilentTwoFactorRequestRef.current = false;
      twoFactorFlowRef.current = 'connect';
      forceNewChallengeRef.current = false;
      autoTwoFactorRequestedRef.current = false;
      hadValidSessionRef.current = true;
      reconnectAttemptRef.current = 0;
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }
      setTwoFactorChallenge(null);
      setTwoFactorCode('');
      setTwoFactorError(null);
      twoFactorTargetDeviceIdRef.current = null;
      const resumedPendingChatTarget = resumePendingChatTargetAfterAuth?.() === true;
      if (mountedChatTarget) {
        injectMobileWebViewBridgeRepair(chatWebViewRef, 'two-factor-completed');
      }
      logAppEvent('two_factor_completed', {
        flow: twoFactorFlowRef.current,
        had_challenge: Boolean(twoFactorChallenge),
        had_open_chat_target: hasOpenChatTarget,
        resumed_pending_chat_target: resumedPendingChatTarget,
      });
      if (hasOpenChatTarget || resumedPendingChatTarget) {
        console.log('[2FA] Skipping home reload after completion because chat is already opening', {
          source,
          activeRemoteDeviceId: resolvedDeviceId ?? activeRemoteDeviceIdRef.current,
          resumedPendingChatTarget,
        });
        return;
      }
      if (resolvedDeviceId) {
        void loadAgents();
        void loadChats(CHAT_FETCH_LIMIT, { reset: true });
      }
      void loadTasks();
      void loadHomeReferences();
    },
    [
      activeRemoteDeviceIdRef,
      allowAnyDeviceForTwoFactorRef,
      autoTwoFactorRequestedRef,
      CHAT_FETCH_LIMIT,
      forceNewChallengeRef,
      hadValidSessionRef,
      loadAgents,
      loadChats,
      loadHomeReferences,
      loadTasks,
      logAppEvent,
      openedAnywhereAccessDialogRef,
      pendingSilentTwoFactorRequestRef,
      applyRemoteSessionForDevice,
      pickPreferredRemoteDeviceId,
      reconnectAttemptRef,
      reconnectTimeoutRef,
      setAgentsError,
      setChatsError,
      setShowAnywhereAccessDialog,
      setTwoFactorChallenge,
      setTwoFactorCode,
      setTwoFactorError,
      showAnywhereAccessDialog,
      twoFactorChallenge,
      twoFactorFlowRef,
      twoFactorTargetDeviceIdRef,
      pinnedRemoteDeviceIdRef,
      resumePendingChatTargetAfterAuth,
      suppressAutoTwoFactorDialogRef,
      hasOpenChatTarget,
    ]
  );

  const handleExpiredSession = useCallback(async () => {
    setShowAnywhereAccessDialog(false);
    openedAnywhereAccessDialogRef.current = false;
    allowAnyDeviceForTwoFactorRef.current = false;
    pendingSilentTwoFactorRequestRef.current = false;
    autoTwoFactorRequestedRef.current = false;
    forceNewChallengeRef.current = false;
    setTwoFactorChallenge(null);
    setTwoFactorCode('');
    setTwoFactorError('Desktop session expired. Reconnect to this computer.');
    twoFactorTargetDeviceIdRef.current = null;
    if (!hasSession) {
      await clearAuthStateRef.current?.('Your session expired. Please sign in again.');
    }
  }, [
    allowAnyDeviceForTwoFactorRef,
    autoTwoFactorRequestedRef,
    clearAuthStateRef,
    forceNewChallengeRef,
    hasSession,
    openedAnywhereAccessDialogRef,
    pendingSilentTwoFactorRequestRef,
    setShowAnywhereAccessDialog,
    setTwoFactorChallenge,
    setTwoFactorCode,
    setTwoFactorError,
    twoFactorTargetDeviceIdRef,
  ]);

  const revealAnywhereAccessDialog = useCallback(() => {
    const store = useAnywhereAccessStore.getState();
    if (!store.showAnywhereAccessDialog) {
      store.setShowAnywhereAccessDialog(true);
    }
    openedAnywhereAccessDialogRef.current = true;
  }, [openedAnywhereAccessDialogRef]);

  const setVisibleTwoFactorChallenge = useCallback(
    (challenge: RemoteTwoFactorChallenge) => {
      revealAnywhereAccessDialog();
      pendingSilentTwoFactorRequestRef.current = false;
      setTwoFactorChallenge(challenge);
    },
    [pendingSilentTwoFactorRequestRef, revealAnywhereAccessDialog, setTwoFactorChallenge]
  );

  const setVisibleTwoFactorError = useCallback(
    (message: string) => {
      revealAnywhereAccessDialog();
      pendingSilentTwoFactorRequestRef.current = false;
      setTwoFactorError(message);
    },
    [pendingSilentTwoFactorRequestRef, revealAnywhereAccessDialog, setTwoFactorError]
  );

  const retryChallengeProbeAfterCredentialReset = useCallback(
    async (
      headers: Record<string, string>,
      targetDeviceId: string | null,
      source: string,
      query?: Record<string, string | number | boolean | null | undefined>,
      responsePayload?: any
    ): Promise<{ ok: true; payload: any } | { ok: false; handled: boolean }> => {
      if (isPublicAuthRequiredPayload(responsePayload)) {
        await handleExpiredSession();
        return { ok: false, handled: true };
      }
      if (!hasRemoteSessionTokenHeader(headers)) {
        return { ok: false, handled: false };
      }
      const didReset = resetRemoteAccessCredentials?.(source) === true;
      if (!didReset) {
        return { ok: false, handled: false };
      }

      console.warn('[2FA] Challenge probe hit 401 with stale remote credentials; retrying', {
        source,
        targetDeviceId,
      });

      const retryHeaders = { ...headers };
      delete retryHeaders['X-Aglit-Remote-Session'];

      const workspaceId = resolveRemoteAuthWorkspaceId();
      const retryResponse = await requestRemoteAuthStatus(targetDeviceId, workspaceId, {
        headers: retryHeaders,
        credentials: 'include',
        query,
      });

      if (!retryResponse.ok) {
        if (retryResponse.status === 401) {
          const retryPayload = await retryResponse.json().catch(() => null);
          if (isPublicAuthRequiredPayload(retryPayload)) {
            await handleExpiredSession();
          } else {
            await handleExpiredSession();
          }
          return { ok: false, handled: true };
        }
        const retryErrorPayload = await retryResponse.json().catch(() => null);
        applyChallengeTargetFromPayload(retryErrorPayload, `${source}:retry`);
        setVisibleTwoFactorError(
          retryErrorPayload?.message || 'Unable to start verification. Please try again.'
        );
        return { ok: false, handled: true };
      }

      const retryPayload = await retryResponse.json().catch(() => null);
      applyChallengeTargetFromPayload(retryPayload, `${source}:retry`);
      return { ok: true, payload: retryPayload };
    },
    [
      applyChallengeTargetFromPayload,
      handleExpiredSession,
      requestRemoteAuthStatus,
      resetRemoteAccessCredentials,
      resolveRemoteAuthWorkspaceId,
      setVisibleTwoFactorError,
    ]
  );

  const bootstrapRemoteSessionKeys = useCallback(
    async (targetDeviceId: string | null, source: string): Promise<boolean> => {
      const hasPublicAuthMaterial = () =>
        (typeof accessTokenRef.current === 'string' && accessTokenRef.current.trim().length > 0) ||
        (typeof publicSessionIdRef?.current === 'string' &&
          publicSessionIdRef.current.trim().length > 0);

      if (!hasPublicAuthMaterial() && typeof refreshAccessTokenSafely === 'function') {
        try {
          await refreshAccessTokenSafely();
        } catch (error) {
          console.warn('[2FA] Silent key bootstrap public auth refresh failed', {
            source,
            targetDeviceId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      const clientInstanceId = await getClientInstanceId();
      const workspaceId = resolveRemoteAuthWorkspaceId();
      const deviceLabel = twoFactorDeviceLabel.trim() || buildDefaultDeviceLabel();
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
          console.warn('[2FA] Failed to recover encryption public key from persisted private key', {
            source,
            targetDeviceId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      const inferredAlgorithm = existingSigningKeys?.publicKeyBase64
        ? inferSigningAlgorithm(existingSigningKeys.publicKeyBase64)
        : undefined;
      const shouldReuseKeys =
        !!existingSigningKeys?.privateKeyBase64 &&
        !!existingEncryptionKeys?.privateKeyBase64 &&
        !!existingEncryptionKeys?.publicKeyBase64 &&
        !forceNewChallengeRef.current;
      const signingKeys = shouldReuseKeys ? existingSigningKeys : generateEd25519KeyPair();
      const signingKeyAlgorithm = shouldReuseKeys
        ? (existingSigningKeys?.algorithm ?? inferredAlgorithm ?? 'Ed25519')
        : 'Ed25519';
      const encryptionKeys = shouldReuseKeys ? existingEncryptionKeys : generateECDHKeyPair();
      const body = {
        deviceLabel,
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
        'X-Aglit-Device-Label': deviceLabel,
        ...buildAuthHeaders(body),
      };
      delete headers['X-Aglit-Remote-Session'];
      delete headers['x-aglit-remote-session'];
      delete headers['x-aglit-request-nonce'];
      delete headers['X-Aglit-Request-Nonce'];
      delete headers['x-aglit-request-signature'];
      delete headers['X-Aglit-Request-Signature'];
      delete headers['X-Aglit-Encrypted'];
      delete headers['x-aglit-encrypted'];

      let response = await requestRemoteAuthenticate(targetDeviceId, workspaceId, {
        headers,
        body,
        credentials: 'include',
      });
      let payload = await response.json().catch(() => null);

      if (
        response.status === 401 &&
        (payload?.code === 'auth_required' ||
          payload?.message === 'Sign in with your Google account to use Anywhere Access.') &&
        typeof refreshAccessTokenSafely === 'function'
      ) {
        try {
          await refreshAccessTokenSafely();
        } catch (error) {
          console.warn('[2FA] Silent key bootstrap retry auth refresh failed', {
            source,
            targetDeviceId,
            error: error instanceof Error ? error.message : String(error),
          });
        }

        const retryHeaders: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'Cache-Control': 'no-cache',
          'X-Aglit-Client-Instance': clientInstanceId,
          'X-Aglit-Device-Label': deviceLabel,
          ...buildAuthHeaders(body),
        };
        delete retryHeaders['X-Aglit-Remote-Session'];
        delete retryHeaders['x-aglit-remote-session'];
        delete retryHeaders['x-aglit-request-nonce'];
        delete retryHeaders['X-Aglit-Request-Nonce'];
        delete retryHeaders['x-aglit-request-signature'];
        delete retryHeaders['X-Aglit-Request-Signature'];
        delete retryHeaders['X-Aglit-Encrypted'];
        delete retryHeaders['x-aglit-encrypted'];

        const retryResponse = await requestRemoteAuthenticate(targetDeviceId, workspaceId, {
          headers: retryHeaders,
          body,
          credentials: 'include',
        });
        const retryPayload = await retryResponse.json().catch(() => null);
        if (!retryResponse.ok) {
          if (isDesktopUnavailableResponse(retryPayload, retryResponse.status)) {
            console.info('[2FA] Silent key bootstrap skipped because desktop is unavailable', {
              source,
              status: retryResponse.status,
              payloadReason: retryPayload?.reason,
              payloadMessage: retryPayload?.message,
              targetDeviceId,
            });
            suppressAutoTwoFactorDialogRef.current = true;
            if (targetDeviceId === activeRemoteDeviceIdRef.current) {
              setAgentsError(DESKTOP_UNREACHABLE);
              setChatsError(DESKTOP_UNREACHABLE);
            }
            return false;
          }
          console.warn('[2FA] Silent key bootstrap failed after auth refresh', {
            source,
            status: retryResponse.status,
            payloadError: retryPayload?.error,
            payloadCode: retryPayload?.code,
            payloadReason: retryPayload?.reason,
            payloadMessage: retryPayload?.message,
            targetDeviceId,
          });
          return false;
        }

        response = retryResponse;
        payload = retryPayload;
      }

      if (
        !response.ok ||
        !payload?.authenticated ||
        !payload?.sessionId ||
        !payload?.sessionToken
      ) {
        if (isDesktopUnavailableResponse(payload, response.status)) {
          console.info('[2FA] Silent key bootstrap skipped because desktop is unavailable', {
            source,
            status: response.status,
            payloadReason: payload?.reason,
            payloadMessage: payload?.message,
            targetDeviceId,
          });
          suppressAutoTwoFactorDialogRef.current = true;
          if (targetDeviceId === activeRemoteDeviceIdRef.current) {
            setAgentsError(DESKTOP_UNREACHABLE);
            setChatsError(DESKTOP_UNREACHABLE);
          }
          return false;
        }
        console.warn('[2FA] Silent key bootstrap failed', {
          source,
          status: response.status,
          payloadError: payload?.error,
          payloadCode: payload?.code,
          payloadReason: payload?.reason,
          payloadMessage: payload?.message,
          targetDeviceId,
        });
        return false;
      }

      if (!payload.serverEncryptionPublicKey) {
        console.warn('[2FA] Silent key bootstrap missing server encryption key', {
          source,
          targetDeviceId,
        });
        return false;
      }

      const sessionId = String(payload.sessionId);
      const sessionToken = String(payload.sessionToken);
      const serverPublicKey = String(payload.serverEncryptionPublicKey);

      remoteSessionIdRef.current = sessionId;
      remoteSessionTokenRef.current = sessionToken;
      signingKeysRef.current = {
        privateKeyBase64: signingKeys.privateKeyBase64,
        publicKeyBase64: signingKeys.publicKeyBase64,
        algorithm: signingKeyAlgorithm,
      };
      encryptionKeysRef.current = {
        privateKeyBase64: encryptionKeys.privateKeyBase64,
        publicKeyBase64: encryptionKeys.publicKeyBase64,
        serverPublicKeyBase64: serverPublicKey,
      };
      derivedAesKeyRef.current = deriveAESKey(encryptionKeys.privateKeyBase64, serverPublicKey);

      const persistTasks: Array<Promise<void>> = [
        SecureStore.setItemAsync(REMOTE_SESSION_ID_STORAGE_KEY, sessionId),
        SecureStore.setItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY, sessionToken),
        SecureStore.setItemAsync(SIGNING_KEYS_STORAGE_KEY, JSON.stringify(signingKeysRef.current)),
        SecureStore.setItemAsync(
          ENCRYPTION_KEYS_STORAGE_KEY,
          JSON.stringify(encryptionKeysRef.current)
        ),
      ];
      await Promise.all(persistTasks).catch(err =>
        console.warn('[2FA] Failed to persist silent bootstrap keys:', err)
      );

      if (targetDeviceId) {
        persistRemoteSessionMap({
          ...remoteSessionByDeviceRef.current,
          [targetDeviceId]: {
            sessionId,
            sessionToken,
            serverPublicKey,
          },
        });
        pinnedRemoteDeviceIdRef.current = targetDeviceId;
        applyRemoteSessionForDevice(targetDeviceId, null, { reloadWebView: false });
      }

      forceNewChallengeRef.current = false;
      console.log('[2FA] Silent key bootstrap succeeded', {
        source,
        targetDeviceId,
        sessionId,
      });
      return true;
    },
    [
      applyRemoteSessionForDevice,
      activeRemoteDeviceIdRef,
      buildAuthHeaders,
      buildDefaultDeviceLabel,
      deriveAESKey,
      derivedAesKeyRef,
      encryptionKeysRef,
      forceNewChallengeRef,
      generateECDHKeyPair,
      generateEd25519KeyPair,
      getClientInstanceId,
      inferSigningAlgorithm,
      persistRemoteSessionMap,
      pinnedRemoteDeviceIdRef,
      publicSessionIdRef,
      refreshAccessTokenSafely,
      remoteSessionByDeviceRef,
      remoteSessionIdRef,
      REMOTE_SESSION_ID_STORAGE_KEY,
      remoteSessionTokenRef,
      REMOTE_SESSION_TOKEN_STORAGE_KEY,
      resolveRemoteAuthWorkspaceId,
      sharedKeychainModule,
      signingKeysRef,
      SIGNING_KEYS_STORAGE_KEY,
      suppressAutoTwoFactorDialogRef,
      setAgentsError,
      setChatsError,
      twoFactorDeviceLabel,
      ENCRYPTION_KEYS_STORAGE_KEY,
    ]
  );

  useEffect(() => {
    if (!hasSession) {
      setRemoteDevices([]);
      return;
    }
  }, [hasSession, setRemoteDevices]);

  const requestTwoFactorChallenge = useCallback(async () => {
    console.log('[2FA] Requesting challenge', {
      flow: twoFactorFlowRef.current,
      activeRemoteDeviceId: activeRemoteDeviceIdRef.current,
      pinnedRemoteDeviceId: pinnedRemoteDeviceIdRef.current,
      targetDeviceId: twoFactorTargetDeviceIdRef.current,
      hasExistingChallenge: Boolean(twoFactorChallenge),
      allowAnyDevice: allowAnyDeviceForTwoFactorRef.current,
    });
    setIsTwoFactorLoading(true);
    setTwoFactorError(null);
    setTwoFactorChallenge(null);
    logAppEvent('two_factor_challenge_requested', {
      flow: twoFactorFlowRef.current,
    });

    try {
      const requestRemoteAuthStatusWithTimeout = async (
        requestTargetDeviceId: string | null,
        init: {
          headers?: Record<string, string>;
          query?: Record<string, string | number | boolean | null | undefined>;
          credentials?: 'omit' | 'same-origin' | 'include';
        }
      ) => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), TWO_FACTOR_REQUEST_TIMEOUT_MS);
        try {
          const workspaceId = resolveRemoteAuthWorkspaceId();
          return await requestRemoteAuthStatus(requestTargetDeviceId, workspaceId, {
            ...init,
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timeoutId);
        }
      };

      const clientInstanceId = await getClientInstanceId();
      const isAddFlow = twoFactorFlowRef.current === 'add';
      const deviceLabel = twoFactorDeviceLabel.trim() || buildDefaultDeviceLabel();

      const challengeDeviceId =
        typeof twoFactorChallenge?.deviceId === 'string'
          ? twoFactorChallenge.deviceId.trim()
          : typeof (twoFactorChallenge as { _challengeDeviceId?: unknown })?._challengeDeviceId ===
              'string'
            ? String(
                (twoFactorChallenge as { _challengeDeviceId?: unknown })._challengeDeviceId
              ).trim()
            : '';
      const explicitTargetDeviceId = allowAnyDeviceForTwoFactorRef.current
        ? challengeDeviceId || null
        : challengeDeviceId ||
          twoFactorTargetDeviceIdRef.current ||
          pinnedRemoteDeviceIdRef.current ||
          null;
      const preferredTargetDeviceId = allowAnyDeviceForTwoFactorRef.current
        ? pickPreferredRemoteDeviceId(null)
        : null;
      const activeTargetDeviceId = allowAnyDeviceForTwoFactorRef.current
        ? resolveActiveDeviceFallback()
        : null;
      const fallbackTargetDeviceId = allowAnyDeviceForTwoFactorRef.current
        ? (preferredTargetDeviceId ?? explicitTargetDeviceId ?? activeTargetDeviceId)
        : (explicitTargetDeviceId ?? activeRemoteDeviceIdRef.current);
      if (fallbackTargetDeviceId && !twoFactorTargetDeviceIdRef.current) {
        twoFactorTargetDeviceIdRef.current = fallbackTargetDeviceId;
      }
      const targetDeviceId = challengeDeviceId || fallbackTargetDeviceId;
      console.log('[2FA] Challenge request target resolved', {
        challengeDeviceId,
        fallbackTargetDeviceId,
        targetDeviceId,
        workspaceId: resolveRemoteAuthWorkspaceId(),
        flow: twoFactorFlowRef.current,
      });

      const headers: Record<string, string> = {
        'X-Requested-With': 'XMLHttpRequest',
        'Cache-Control': 'no-cache',
        'X-Aglit-Client-Instance': clientInstanceId,
        'X-Aglit-Device-Label': deviceLabel,
        ...buildAuthHeaders(),
      };

      const activeDeviceId = activeRemoteDeviceIdRef.current;
      const targetDeviceToken = targetDeviceId
        ? (remoteSessionByDeviceRef.current[targetDeviceId]?.sessionToken ?? null)
        : null;
      const allowActiveDeviceTokenFallback =
        !targetDeviceId || (activeDeviceId && targetDeviceId === activeDeviceId);
      const existingToken = isAddFlow
        ? null
        : (targetDeviceToken ??
          (allowActiveDeviceTokenFallback ? remoteSessionTokenRef.current : null));
      deleteRemoteSessionTokenHeaders(headers);
      if (existingToken) {
        headers['X-Aglit-Remote-Session'] = existingToken;
      }
      const requestResetChallenge = async (): Promise<boolean> => {
        const resetHeaders = {
          ...headers,
          'X-Aglit-Force-Challenge-Reset': '1',
        };
        deleteRemoteSessionTokenHeaders(resetHeaders);

        const resetResponse = await requestRemoteAuthStatusWithTimeout(targetDeviceId ?? null, {
          headers: resetHeaders,
          query: { resetChallenge: '1' },
          credentials: 'include',
        });

        if (!resetResponse.ok) {
          if (resetResponse.status === 401) {
            const resetAuthPayload = await resetResponse.json().catch(() => null);
            const retried = await retryChallengeProbeAfterCredentialReset(
              resetHeaders,
              targetDeviceId ?? null,
              'requestTwoFactorChallengeReset',
              { resetChallenge: '1' },
              resetAuthPayload
            );
            if (retried.ok) {
              const resetPayload = retried.payload;
              if (resetPayload?.challenge) {
                setVisibleTwoFactorChallenge(resetPayload.challenge);
                logAppEvent('two_factor_challenge_received', {
                  flow: twoFactorFlowRef.current,
                  source: 'reset-retry',
                  has_target_device: Boolean(targetDeviceId),
                });
                if (!twoFactorDeviceLabel) {
                  setTwoFactorDeviceLabel(
                    resetPayload.challenge.deviceLabel || buildDefaultDeviceLabel()
                  );
                }
                return true;
              }
              setVisibleTwoFactorError('Unable to start verification. Please try again.');
              return false;
            }
            if (retried.handled) {
              return false;
            }
            await handleExpiredSession();
            return false;
          }
          const resetErrorPayload = await resetResponse.json().catch(() => null);
          setVisibleTwoFactorError(
            resetErrorPayload?.message || 'Unable to start verification. Please try again.'
          );
          return false;
        }

        const resetPayload = await resetResponse.json().catch(() => null);
        applyChallengeTargetFromPayload(resetPayload, 'requestTwoFactorChallengeReset');
        if (resetPayload?.challenge) {
          setVisibleTwoFactorChallenge(resetPayload.challenge);
          logAppEvent('two_factor_challenge_received', {
            flow: twoFactorFlowRef.current,
            source: 'reset',
            has_target_device: Boolean(targetDeviceId),
          });
          if (!twoFactorDeviceLabel) {
            setTwoFactorDeviceLabel(
              resetPayload.challenge.deviceLabel || buildDefaultDeviceLabel()
            );
          }
          return true;
        }

        setVisibleTwoFactorError('Unable to start verification. Please try again.');
        return false;
      };

      const response = await requestRemoteAuthStatusWithTimeout(targetDeviceId ?? null, {
        headers,
        credentials: 'include',
      });

      let payload: any = null;
      if (!response.ok) {
        if (response.status === 401) {
          const authPayload = await response.json().catch(() => null);
          const retried = await retryChallengeProbeAfterCredentialReset(
            headers,
            targetDeviceId ?? null,
            'requestTwoFactorChallenge',
            undefined,
            authPayload
          );
          if (retried.ok) {
            payload = retried.payload;
          } else if (retried.handled) {
            return;
          } else {
            await handleExpiredSession();
            return;
          }
        } else {
          const errorPayload = await response.json().catch(() => null);
          applyChallengeTargetFromPayload(errorPayload, 'requestTwoFactorChallengeError');
          setVisibleTwoFactorError(
            errorPayload?.message || 'Unable to start verification. Please try again.'
          );
          return;
        }
      }

      if (!payload) {
        payload = await response.json().catch(() => null);
        applyChallengeTargetFromPayload(payload, 'requestTwoFactorChallenge');
      }
      console.log('[2FA] Challenge request response', {
        authenticated: Boolean(payload?.authenticated),
        requiresTwoFactor: payload?.requiresTwoFactor,
        hasChallenge: Boolean(payload?.challenge),
        hasSessionId: Boolean(payload?.sessionId),
        hasSessionToken: Boolean(payload?.sessionToken),
        targetDeviceId,
        flow: twoFactorFlowRef.current,
      });

      if (payload?.authenticated) {
        const authSatisfiedWithoutChallenge =
          payload?.requiresTwoFactor !== true && !payload?.challenge;
        logAppEvent('two_factor_already_authenticated', {
          flow: twoFactorFlowRef.current,
          has_target_device: Boolean(targetDeviceId),
        });
        const hasLocalKeys = Boolean(signingKeysRef.current && encryptionKeysRef.current);
        if (isAddFlow) {
          const hasReusableDeviceKeys =
            !!signingKeysRef.current?.privateKeyBase64 &&
            !!signingKeysRef.current?.publicKeyBase64 &&
            !!encryptionKeysRef.current?.privateKeyBase64 &&
            !!encryptionKeysRef.current?.publicKeyBase64;
          const payloadSessionId =
            typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
          const payloadSessionToken =
            typeof payload?.sessionToken === 'string' ? payload.sessionToken.trim() : '';
          const payloadServerPublicKey =
            typeof payload?.serverEncryptionPublicKey === 'string'
              ? payload.serverEncryptionPublicKey.trim()
              : '';
          const activeSessionId =
            typeof remoteSessionIdRef.current === 'string' ? remoteSessionIdRef.current.trim() : '';
          const activeSessionToken =
            typeof remoteSessionTokenRef.current === 'string'
              ? remoteSessionTokenRef.current.trim()
              : '';

          if (targetDeviceId && payloadSessionId && payloadSessionToken) {
            if (!hasReusableDeviceKeys || forceNewChallengeRef.current) {
              forceNewChallengeRef.current = false;
              const forcedChallengeCreated = await requestResetChallenge();
              if (forcedChallengeCreated) {
                return;
              }
              setVisibleTwoFactorError(
                'Verification code required for this computer. Please send a new code.'
              );
              return;
            }
            const existingDeviceSession = remoteSessionByDeviceRef.current[targetDeviceId] as
              | { serverPublicKey?: string }
              | undefined;
            const resolvedServerPublicKey =
              payloadServerPublicKey || existingDeviceSession?.serverPublicKey || '';
            if (!resolvedServerPublicKey) {
              if (
                await bootstrapRemoteSessionKeys(
                  targetDeviceId,
                  'request-challenge:add-flow missing target encryption key'
                )
              ) {
                handleAnywhereAccessComplete('request-challenge:add-flow bootstrapped crypto');
                return;
              }
              setVisibleTwoFactorError(
                'Verification code required for this computer. Please send a new code.'
              );
              return;
            }
            const nextMap = {
              ...remoteSessionByDeviceRef.current,
              [targetDeviceId]: {
                sessionId: payloadSessionId,
                sessionToken: payloadSessionToken,
                serverPublicKey: resolvedServerPublicKey,
              },
            };
            persistRemoteSessionMap(nextMap);
            pinnedRemoteDeviceIdRef.current = targetDeviceId;
            applyRemoteSessionForDevice(targetDeviceId, null, { reloadWebView: false });

            if (payloadServerPublicKey && encryptionKeysRef.current?.privateKeyBase64) {
              encryptionKeysRef.current = {
                ...encryptionKeysRef.current,
                serverPublicKeyBase64: payloadServerPublicKey,
              };
              derivedAesKeyRef.current = deriveAESKey(
                encryptionKeysRef.current.privateKeyBase64,
                payloadServerPublicKey
              );
              void SecureStore.setItemAsync(
                ENCRYPTION_KEYS_STORAGE_KEY,
                JSON.stringify(encryptionKeysRef.current)
              ).catch(() => {});
            }

            forceNewChallengeRef.current = false;
            handleAnywhereAccessComplete('request-challenge:add-flow payload session');
            return;
          }

          if (
            targetDeviceId &&
            authSatisfiedWithoutChallenge &&
            hasReusableDeviceKeys &&
            !forceNewChallengeRef.current &&
            activeSessionId &&
            activeSessionToken
          ) {
            const existingDeviceSession = remoteSessionByDeviceRef.current[targetDeviceId] as
              | { serverPublicKey?: string }
              | undefined;
            const resolvedServerPublicKey =
              payloadServerPublicKey || existingDeviceSession?.serverPublicKey || '';
            if (!resolvedServerPublicKey) {
              if (
                await bootstrapRemoteSessionKeys(
                  targetDeviceId,
                  'request-challenge:add-flow reuse missing target encryption key'
                )
              ) {
                handleAnywhereAccessComplete(
                  'request-challenge:add-flow bootstrapped reused session crypto'
                );
                return;
              }
              setVisibleTwoFactorError(
                'Verification code required for this computer. Please send a new code.'
              );
              return;
            }
            persistRemoteSessionMap({
              ...remoteSessionByDeviceRef.current,
              [targetDeviceId]: {
                sessionId: activeSessionId,
                sessionToken: activeSessionToken,
                serverPublicKey: resolvedServerPublicKey,
              },
            });
            pinnedRemoteDeviceIdRef.current = targetDeviceId;
            applyRemoteSessionForDevice(targetDeviceId, null, { reloadWebView: false });
            forceNewChallengeRef.current = false;
            handleAnywhereAccessComplete('request-challenge:add-flow reuse active session');
            return;
          }

          if (authSatisfiedWithoutChallenge && (!hasLocalKeys || !hasReusableDeviceKeys)) {
            if (
              await bootstrapRemoteSessionKeys(targetDeviceId ?? null, 'request-challenge:add-flow')
            ) {
              handleAnywhereAccessComplete('request-challenge:add-flow silent bootstrap');
              return;
            }
          }

          const forcedChallengeCreated = await requestResetChallenge();
          if (forcedChallengeCreated) {
            return;
          }

          const linkedTargetSession = targetDeviceId
            ? remoteSessionByDeviceRef.current[targetDeviceId]
            : null;
          if (
            targetDeviceId &&
            linkedTargetSession?.sessionId &&
            linkedTargetSession?.sessionToken
          ) {
            pinnedRemoteDeviceIdRef.current = targetDeviceId;
            applyRemoteSessionForDevice(targetDeviceId, null, { reloadWebView: false });
            forceNewChallengeRef.current = false;
            handleAnywhereAccessComplete('request-challenge:add-flow existing linked session');
            return;
          }

          if (authSatisfiedWithoutChallenge) {
            setVisibleTwoFactorError(
              'Verification code required for this computer. Please send a new code.'
            );
            return;
          }

          return;
        }

        const serverSessionId =
          typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
        const serverSessionToken =
          typeof payload?.sessionToken === 'string' ? payload.sessionToken.trim() : '';
        const payloadServerPublicKey =
          typeof payload?.serverEncryptionPublicKey === 'string'
            ? payload.serverEncryptionPublicKey.trim()
            : '';
        const activeSessionId =
          typeof remoteSessionIdRef.current === 'string' ? remoteSessionIdRef.current.trim() : '';
        const activeSessionToken =
          typeof remoteSessionTokenRef.current === 'string'
            ? remoteSessionTokenRef.current.trim()
            : '';
        const linkedTargetSession = targetDeviceId
          ? remoteSessionByDeviceRef.current[targetDeviceId]
          : null;
        const hasLinkedTargetSession = Boolean(
          linkedTargetSession?.sessionId && linkedTargetSession?.sessionToken
        );
        const hasReusableActiveSession = Boolean(activeSessionId && activeSessionToken);
        const hasServerSessionPayload = Boolean(serverSessionId && serverSessionToken);
        const hasDesktopUnavailableState =
          agentsError === DESKTOP_UNREACHABLE ||
          agentsError === CONNECTION_LOST ||
          chatsError === DESKTOP_UNREACHABLE ||
          chatsError === CONNECTION_LOST;

        if (authSatisfiedWithoutChallenge && hasServerSessionPayload) {
          remoteSessionIdRef.current = serverSessionId;
          remoteSessionTokenRef.current = serverSessionToken;

          const targetSessionRecord = targetDeviceId
            ? remoteSessionByDeviceRef.current[targetDeviceId]
            : null;
          const resolvedServerPublicKey =
            payloadServerPublicKey || targetSessionRecord?.serverPublicKey || '';
          if (!resolvedServerPublicKey) {
            if (
              targetDeviceId &&
              (await bootstrapRemoteSessionKeys(
                targetDeviceId,
                'request-challenge:connect-flow server session missing target encryption key'
              ))
            ) {
              handleAnywhereAccessComplete(
                'request-challenge:connect-flow bootstrapped missing target crypto'
              );
              return;
            }
            setVisibleTwoFactorError(
              'Verification code required for this computer. Please send a new code.'
            );
            return;
          }

          if (targetDeviceId) {
            persistRemoteSessionMap({
              ...remoteSessionByDeviceRef.current,
              [targetDeviceId]: {
                sessionId: serverSessionId,
                sessionToken: serverSessionToken,
                serverPublicKey: resolvedServerPublicKey || undefined,
              },
            });
            pinnedRemoteDeviceIdRef.current = targetDeviceId;
            applyRemoteSessionForDevice(targetDeviceId, null, { reloadWebView: false });
          }

          const persistTasks: Array<Promise<void>> = [
            SecureStore.setItemAsync(REMOTE_SESSION_ID_STORAGE_KEY, serverSessionId),
            SecureStore.setItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY, serverSessionToken),
          ];

          if (payloadServerPublicKey && encryptionKeysRef.current?.privateKeyBase64) {
            encryptionKeysRef.current = {
              ...encryptionKeysRef.current,
              serverPublicKeyBase64: payloadServerPublicKey,
            };
            derivedAesKeyRef.current = deriveAESKey(
              encryptionKeysRef.current.privateKeyBase64,
              payloadServerPublicKey
            );
            persistTasks.push(
              SecureStore.setItemAsync(
                ENCRYPTION_KEYS_STORAGE_KEY,
                JSON.stringify(encryptionKeysRef.current)
              )
            );
          }

          await Promise.all(persistTasks).catch(error =>
            console.warn('[2FA] Failed to persist authenticated connect-flow session payload', {
              targetDeviceId,
              error,
            })
          );

          const hasUsableLocalKeys = Boolean(
            signingKeysRef.current?.privateKeyBase64 &&
            encryptionKeysRef.current?.privateKeyBase64 &&
            encryptionKeysRef.current?.publicKeyBase64 &&
            encryptionKeysRef.current?.serverPublicKeyBase64
          );
          if (!hasUsableLocalKeys) {
            const bootstrapped = await bootstrapRemoteSessionKeys(
              targetDeviceId ?? null,
              'request-challenge:connect-flow payload session'
            );
            if (!bootstrapped) {
              console.warn(
                '[2FA] Authenticated connect-flow response had session payload but no usable local encryption context'
              );
              setVisibleTwoFactorError(
                'Secure desktop session could not be restored. Please request a new verification code.'
              );
              return;
            }
          }

          handleAnywhereAccessComplete('request-challenge:connect-flow payload session');
          return;
        }

        if (authSatisfiedWithoutChallenge && !serverSessionId) {
          if (hasDesktopUnavailableState) {
            console.info(
              '[2FA] Authenticated response omitted session payload while desktop is unavailable; keeping auth UI closed',
              {
                targetDeviceId,
              }
            );
            suppressAutoTwoFactorDialogRef.current = true;
            pendingSilentTwoFactorRequestRef.current = false;
            openedAnywhereAccessDialogRef.current = false;
            allowAnyDeviceForTwoFactorRef.current = false;
            autoTwoFactorRequestedRef.current = false;
            setShowAnywhereAccessDialog(false);
            return;
          }

          console.info('[2FA] Authenticated response missing session payload', {
            targetDeviceId,
            hasReusableActiveSession,
            hasLinkedTargetSession,
            forceNewChallenge: forceNewChallengeRef.current,
          });
          const hasUsableLocalEncryptionContext = Boolean(
            signingKeysRef.current?.privateKeyBase64 &&
            encryptionKeysRef.current?.privateKeyBase64 &&
            encryptionKeysRef.current?.publicKeyBase64 &&
            encryptionKeysRef.current?.serverPublicKeyBase64 &&
            derivedAesKeyRef.current
          );
          if (
            targetDeviceId &&
            authSatisfiedWithoutChallenge &&
            (!hasUsableLocalEncryptionContext || forceNewChallengeRef.current) &&
            (await bootstrapRemoteSessionKeys(
              targetDeviceId,
              'request-challenge:connect-flow auth-only crypto bootstrap'
            ))
          ) {
            handleAnywhereAccessComplete(
              'request-challenge:connect-flow bootstrapped crypto after auth-only response'
            );
            return;
          }

          if (
            hasLinkedTargetSession &&
            targetDeviceId &&
            hasUsableLocalEncryptionContext &&
            !forceNewChallengeRef.current
          ) {
            pinnedRemoteDeviceIdRef.current = targetDeviceId;
            applyRemoteSessionForDevice(targetDeviceId, null, { reloadWebView: false });
            handleAnywhereAccessComplete(
              'request-challenge:connect-flow reused linked session after auth-only response'
            );
            return;
          }

          if (hasReusableActiveSession && hasUsableLocalEncryptionContext) {
            handleAnywhereAccessComplete(
              'request-challenge:connect-flow reused active session after auth-only response'
            );
            return;
          }

          if (
            await bootstrapRemoteSessionKeys(
              targetDeviceId ?? null,
              'request-challenge:connect-flow missing-session-payload'
            )
          ) {
            handleAnywhereAccessComplete(
              'request-challenge:connect-flow repaired missing session payload'
            );
            return;
          }

          const decision = decideConnectFlowWithoutSessionPayload({
            payload,
            hasLinkedTargetSession: Boolean(targetDeviceId && hasLinkedTargetSession),
            hasReusableActiveSession,
            hasLocalKeys: Boolean(signingKeysRef.current && encryptionKeysRef.current),
            forceNewChallenge: forceNewChallengeRef.current,
          });

          if (decision === 'request-reset-challenge') {
            if (
              authSatisfiedWithoutChallenge &&
              !hasLocalKeys &&
              (await bootstrapRemoteSessionKeys(
                targetDeviceId ?? null,
                'request-challenge:connect-flow'
              ))
            ) {
              handleAnywhereAccessComplete('request-challenge:connect-flow silent bootstrap');
              return;
            }
            forceNewChallengeRef.current = false;
            if (await requestResetChallenge()) {
              return;
            }
            setVisibleTwoFactorError(
              'Verification code required for this computer. Please send a new code.'
            );
            return;
          }

          if (decision === 'reuse-linked-session' && targetDeviceId) {
            pinnedRemoteDeviceIdRef.current = targetDeviceId;
            applyRemoteSessionForDevice(targetDeviceId, null, { reloadWebView: false });
            handleAnywhereAccessComplete('request-challenge:connect-flow existing linked session');
            return;
          }

          if (decision === 'reuse-active-session') {
            handleAnywhereAccessComplete('request-challenge:connect-flow reused active session');
            return;
          }

          if (decision === 'keep-dialog-closed') {
            console.log(
              '[2FA] Authenticated response had no challenge and no session payload; keeping dialog closed for connect flow',
              {
                targetDeviceId,
              }
            );
            pendingSilentTwoFactorRequestRef.current = false;
            if (!useAnywhereAccessStore.getState().showAnywhereAccessDialog) {
              openedAnywhereAccessDialogRef.current = false;
              allowAnyDeviceForTwoFactorRef.current = false;
              autoTwoFactorRequestedRef.current = false;
            }
            return;
          }

          setVisibleTwoFactorError(
            'Verification code required for this computer. Please send a new code.'
          );
          return;
        }

        if (forceNewChallengeRef.current) {
          forceNewChallengeRef.current = false;
        } else if (
          activeSessionId &&
          activeSessionToken &&
          signingKeysRef.current &&
          encryptionKeysRef.current
        ) {
          handleAnywhereAccessComplete('request-challenge:connect-flow reused local keys');
          return;
        } else if (
          authSatisfiedWithoutChallenge &&
          !hasLocalKeys &&
          (await bootstrapRemoteSessionKeys(
            targetDeviceId ?? null,
            'request-challenge:connect-flow-no-keys'
          ))
        ) {
          handleAnywhereAccessComplete('request-challenge:connect-flow silent bootstrap');
          return;
        }

        if (await requestResetChallenge()) {
          return;
        }
        return;
      }

      if (payload?.requiresTwoFactor && payload?.challenge) {
        setVisibleTwoFactorChallenge(payload.challenge);
        logAppEvent('two_factor_challenge_received', {
          flow: twoFactorFlowRef.current,
          source: 'primary',
          has_target_device: Boolean(targetDeviceId),
        });
        if (!twoFactorDeviceLabel) {
          setTwoFactorDeviceLabel(payload.challenge.deviceLabel || buildDefaultDeviceLabel());
        }
        return;
      }

      if (payload?.requiresTwoFactor && !payload?.challenge) {
        if (await requestResetChallenge()) {
          return;
        }
        setVisibleTwoFactorError('Unable to start verification. Please request a new code.');
        return;
      }

      setVisibleTwoFactorError(
        'Unable to connect to desktop. Make sure Anywhere Access is enabled.'
      );
    } catch (error) {
      console.warn('[2FA] Failed to request challenge:', error);
      logAppEvent('two_factor_challenge_failed', {
        flow: twoFactorFlowRef.current,
        reason: error instanceof Error ? error.name : 'unknown',
      });
      if (error instanceof Error && error.name === 'AbortError') {
        setVisibleTwoFactorError('Connection timed out. Check your desktop app and try again.');
      } else {
        setVisibleTwoFactorError('Failed to connect. Check your desktop app and try again.');
      }
    } finally {
      setIsTwoFactorLoading(false);
    }
  }, [
    activeRemoteDeviceIdRef,
    agentsError,
    allowAnyDeviceForTwoFactorRef,
    applyChallengeTargetFromPayload,
    applyRemoteSessionForDevice,
    bootstrapRemoteSessionKeys,
    buildDefaultDeviceLabel,
    buildAuthHeaders,
    chatsError,
    deriveAESKey,
    derivedAesKeyRef,
    encryptionKeysRef,
    ENCRYPTION_KEYS_STORAGE_KEY,
    forceNewChallengeRef,
    getClientInstanceId,
    logAppEvent,
    persistRemoteSessionMap,
    pickPreferredRemoteDeviceId,
    pendingSilentTwoFactorRequestRef,
    openedAnywhereAccessDialogRef,
    pinnedRemoteDeviceIdRef,
    remoteSessionByDeviceRef,
    remoteSessionIdRef,
    remoteSessionTokenRef,
    resolveActiveDeviceFallback,
    resolveRemoteAuthWorkspaceId,
    retryChallengeProbeAfterCredentialReset,
    setIsTwoFactorLoading,
    setShowAnywhereAccessDialog,
    setVisibleTwoFactorChallenge,
    setVisibleTwoFactorError,
    setTwoFactorChallenge,
    setTwoFactorDeviceLabel,
    setTwoFactorError,
    signingKeysRef,
    twoFactorChallenge,
    twoFactorDeviceLabel,
    twoFactorFlowRef,
    TWO_FACTOR_REQUEST_TIMEOUT_MS,
    twoFactorTargetDeviceIdRef,
    suppressAutoTwoFactorDialogRef,
    autoTwoFactorRequestedRef,
    handleAnywhereAccessComplete,
    handleExpiredSession,
  ]);

  const verifyTwoFactorCode = useCallback(async () => {
    console.log('[2FA] Verifying code', {
      flow: twoFactorFlowRef.current,
      hasChallenge: Boolean(twoFactorChallenge?.challengeId),
      activeRemoteDeviceId: activeRemoteDeviceIdRef.current,
      pinnedRemoteDeviceId: pinnedRemoteDeviceIdRef.current,
      targetDeviceId: twoFactorTargetDeviceIdRef.current,
    });
    if (!twoFactorChallenge?.challengeId) {
      setTwoFactorError('Requesting a new verification code...');
      logAppEvent('two_factor_verify_failed', {
        flow: twoFactorFlowRef.current,
        reason: 'missing_challenge',
      });
      await requestTwoFactorChallenge();
      return;
    }
    if (twoFactorCode.trim().length !== 6) {
      setTwoFactorError('Enter the 6-digit code shown on your desktop.');
      logAppEvent('two_factor_verify_failed', {
        flow: twoFactorFlowRef.current,
        reason: 'invalid_code_length',
      });
      return;
    }

    setIsTwoFactorVerifying(true);
    setTwoFactorError(null);
    logAppEvent('two_factor_verify_started', {
      flow: twoFactorFlowRef.current,
    });

    try {
      const clientInstanceId = await getClientInstanceId();
      const deviceLabel = twoFactorDeviceLabel.trim() || buildDefaultDeviceLabel();
      const challengeDeviceId =
        typeof twoFactorChallenge?.deviceId === 'string'
          ? twoFactorChallenge.deviceId.trim()
          : typeof (twoFactorChallenge as { _challengeDeviceId?: unknown })?._challengeDeviceId ===
              'string'
            ? String(
                (twoFactorChallenge as { _challengeDeviceId?: unknown })._challengeDeviceId
              ).trim()
            : '';
      const explicitTargetDeviceId = allowAnyDeviceForTwoFactorRef.current
        ? challengeDeviceId || null
        : challengeDeviceId ||
          twoFactorTargetDeviceIdRef.current ||
          pinnedRemoteDeviceIdRef.current ||
          null;
      const preferredTargetDeviceId = allowAnyDeviceForTwoFactorRef.current
        ? pickPreferredRemoteDeviceId(null)
        : null;
      const activeTargetDeviceId = allowAnyDeviceForTwoFactorRef.current
        ? resolveActiveDeviceFallback()
        : null;
      const fallbackTargetDeviceId = allowAnyDeviceForTwoFactorRef.current
        ? (preferredTargetDeviceId ?? explicitTargetDeviceId ?? activeTargetDeviceId)
        : (explicitTargetDeviceId ?? activeRemoteDeviceIdRef.current);
      if (fallbackTargetDeviceId && !twoFactorTargetDeviceIdRef.current) {
        twoFactorTargetDeviceIdRef.current = fallbackTargetDeviceId;
      }
      const targetDeviceId = challengeDeviceId || fallbackTargetDeviceId;
      const workspaceId = resolveRemoteAuthWorkspaceId();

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
          console.warn('[2FA] Failed to recover encryption public key from persisted private key', {
            targetDeviceId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      const inferredAlgorithm = existingSigningKeys?.publicKeyBase64
        ? inferSigningAlgorithm(existingSigningKeys.publicKeyBase64)
        : undefined;
      const shouldReuseKeys =
        !!existingSigningKeys?.privateKeyBase64 &&
        !!existingEncryptionKeys?.privateKeyBase64 &&
        !!existingEncryptionKeys?.publicKeyBase64 &&
        !forceNewChallengeRef.current;
      const signingKeys = shouldReuseKeys ? existingSigningKeys : generateEd25519KeyPair();
      const signingKeyAlgorithm = shouldReuseKeys
        ? (existingSigningKeys?.algorithm ?? inferredAlgorithm ?? 'Ed25519')
        : 'Ed25519';
      const encryptionKeys = shouldReuseKeys ? existingEncryptionKeys : generateECDHKeyPair();
      const body = {
        challengeId: twoFactorChallenge.challengeId,
        code: twoFactorCode.trim(),
        deviceLabel,
        clientInstanceId,
        signingPublicKey: signingKeys.publicKeyBase64,
        signingKeyAlgorithm,
        encryptionPublicKey: encryptionKeys.publicKeyBase64,
      };

      const response = await requestRemoteAuthenticate(targetDeviceId, workspaceId, {
        headers: (() => {
          const verifyHeaders = {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...buildAuthHeaders(body),
          };
          deleteRemoteSessionTokenHeaders(verifyHeaders);
          return verifyHeaders;
        })(),
        body,
        credentials: 'include',
      });

      const responseClone = response.clone();
      const payload = await response.json().catch(() => null);
      if (!payload) {
        const rawText = await responseClone.text().catch(() => '');
        console.warn('[2FA] Verify returned non-JSON response', {
          status: response.status,
          contentType: response.headers.get('content-type'),
          bodyPreview: rawText.slice(0, 200),
        });
      }
      if (payload?.requiresTwoFactor && payload?.challenge) {
        applyChallengeTargetFromPayload(payload, 'verifyTwoFactorCode');
        setTwoFactorChallenge(payload.challenge);
        if (!twoFactorDeviceLabel && payload.challenge.deviceLabel) {
          setTwoFactorDeviceLabel(payload.challenge.deviceLabel);
        }
      }

      if (!payload?.authenticated || !payload?.sessionId || !payload?.sessionToken) {
        const failureReason = getTwoFactorFailureReason(payload, response.status);
        const errorMessage =
          payload?.message || payload?.error || 'Unable to verify the code. Please try again.';
        logAppEvent('two_factor_verify_failed', {
          flow: twoFactorFlowRef.current,
          reason: failureReason,
        });
        if (payload?.requiresTwoFactor && payload?.challenge) {
          setTwoFactorCode('');
          setTwoFactorError(errorMessage);
          return;
        }
        if (STALE_TWO_FACTOR_CHALLENGE_REASONS.has(failureReason)) {
          setTwoFactorCode('');
          setTwoFactorChallenge(null);
          setTwoFactorError('That verification code expired. Requesting a new code...');
          await requestTwoFactorChallenge();
          return;
        }
        if (response.status === 401) {
          await handleExpiredSession();
          return;
        }
        setTwoFactorError(errorMessage);
        return;
      }

      if (!payload.serverEncryptionPublicKey) {
        setTwoFactorError('Server did not provide encryption key material.');
        logAppEvent('two_factor_verify_failed', {
          flow: twoFactorFlowRef.current,
          reason: 'missing_server_key',
        });
        return;
      }

      const sessionId = String(payload.sessionId);
      const sessionToken = String(payload.sessionToken);
      const serverPublicKey = String(payload.serverEncryptionPublicKey);

      const isAddFlow = twoFactorFlowRef.current === 'add';

      const shouldActivateSession =
        !isAddFlow ||
        !!targetDeviceId ||
        !activeRemoteDeviceIdRef.current ||
        !signingKeysRef.current ||
        !encryptionKeysRef.current;

      if (shouldActivateSession) {
        remoteSessionIdRef.current = sessionId;
        remoteSessionTokenRef.current = sessionToken;
      }

      if (targetDeviceId) {
        const nextMap = {
          ...remoteSessionByDeviceRef.current,
          [targetDeviceId]: {
            sessionId,
            sessionToken,
            serverPublicKey,
          },
        };
        persistRemoteSessionMap(nextMap);
        if (shouldActivateSession) {
          pinnedRemoteDeviceIdRef.current = targetDeviceId;
          applyRemoteSessionForDevice(targetDeviceId);
        }
      }

      if (!shouldReuseKeys || !existingSigningKeys?.algorithm) {
        signingKeysRef.current = {
          privateKeyBase64: signingKeys.privateKeyBase64,
          publicKeyBase64: signingKeys.publicKeyBase64,
          algorithm: signingKeyAlgorithm,
        };
      }

      const shouldUpdateEncryptionContext =
        shouldActivateSession || !encryptionKeysRef.current || !shouldReuseKeys;
      if (shouldUpdateEncryptionContext) {
        encryptionKeysRef.current = {
          privateKeyBase64: encryptionKeys.privateKeyBase64,
          publicKeyBase64: encryptionKeys.publicKeyBase64,
          serverPublicKeyBase64: serverPublicKey,
        };
        derivedAesKeyRef.current = deriveAESKey(encryptionKeys.privateKeyBase64, serverPublicKey);
      }

      const persistTasks: Array<Promise<void>> = [];
      if (shouldActivateSession) {
        persistTasks.push(SecureStore.setItemAsync(REMOTE_SESSION_ID_STORAGE_KEY, sessionId));
        persistTasks.push(SecureStore.setItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY, sessionToken));
      }
      if (signingKeysRef.current) {
        persistTasks.push(
          SecureStore.setItemAsync(SIGNING_KEYS_STORAGE_KEY, JSON.stringify(signingKeysRef.current))
        );
      }
      if (shouldUpdateEncryptionContext && encryptionKeysRef.current) {
        persistTasks.push(
          SecureStore.setItemAsync(
            ENCRYPTION_KEYS_STORAGE_KEY,
            JSON.stringify(encryptionKeysRef.current)
          )
        );
      }
      if (persistTasks.length > 0) {
        await Promise.all(persistTasks).catch(err =>
          console.warn('[2FA] Failed to persist keys:', err)
        );
      }

      try {
        const storedToken = await SecureStore.getItemAsync(PUSH_TOKEN_STORAGE_KEY);
        const authHeaders = buildAuthHeaders();
        const encryptionPublicKey = encryptionKeysRef.current?.publicKeyBase64 ?? null;
        if (
          storedToken &&
          Object.keys(authHeaders).length > 0 &&
          userEmail &&
          encryptionPublicKey &&
          shouldUpdateEncryptionContext
        ) {
          let storedRegistration: any = null;
          try {
            const parsed = JSON.parse(storedToken) as Record<string, unknown>;
            if (
              typeof parsed?.token === 'string' &&
              (parsed.platform === 'ios' || parsed.platform === 'android')
            ) {
              storedRegistration = {
                token: parsed.token,
                platform: parsed.platform,
                service: parsed.service === 'fcm' && parsed.platform === 'android' ? 'fcm' : 'apns',
                apnsEnvironment:
                  parsed.apnsEnvironment === 'development' ||
                  parsed.apnsEnvironment === 'production'
                    ? parsed.apnsEnvironment
                    : undefined,
              };
            } else {
              storedRegistration = {
                token: storedToken,
                platform: 'ios',
                service: 'apns',
              };
            }
          } catch {
            storedRegistration = {
              token: storedToken,
              platform: 'ios',
              service: 'apns',
            };
          }

          if (storedRegistration) {
            const notificationIdentity = await preparePersistentNotificationEncryptionIdentity({
              privateKeyBase64: encryptionKeysRef.current?.privateKeyBase64,
              publicKeyBase64: encryptionPublicKey,
              keyStore: sharedKeychainModule,
              derivePublicKeyBase64: deriveECDHPublicKeyBase64,
            });
            if (!notificationIdentity.ready) {
              throw new Error('Notification installation encryption identity is unavailable');
            }
            const updated = await registerDeviceWithBackend(
              storedRegistration,
              authHeaders,
              userEmail,
              notificationIdentity.publicKeyBase64
            );
            if (updated) {
              await SecureStore.setItemAsync(
                PUSH_TOKEN_STORAGE_KEY,
                JSON.stringify(storedRegistration)
              );
            }
          }
        }
      } catch (error) {
        console.warn('[2FA] Failed to update push registration with encryption key:', error);
      }

      logAppEvent('two_factor_verify_succeeded', {
        flow: twoFactorFlowRef.current,
        has_target_device: Boolean(targetDeviceId),
        reused_keys: shouldReuseKeys,
      });

      setTwoFactorCode('');
      setTwoFactorChallenge(null);
      setTwoFactorError(null);

      handleAnywhereAccessComplete('verify-code success');
    } catch (error) {
      console.warn('[2FA] Verification failed:', error);
      setTwoFactorError('Unable to verify the code. Check your connection and try again.');
      logAppEvent('two_factor_verify_failed', {
        flow: twoFactorFlowRef.current,
        reason: error instanceof Error ? error.name : 'unknown',
      });
    } finally {
      setIsTwoFactorVerifying(false);
    }
  }, [
    activeRemoteDeviceIdRef,
    allowAnyDeviceForTwoFactorRef,
    applyChallengeTargetFromPayload,
    applyRemoteSessionForDevice,
    buildDefaultDeviceLabel,
    buildAuthHeaders,
    deriveAESKey,
    derivedAesKeyRef,
    encryptionKeysRef,
    forceNewChallengeRef,
    generateECDHKeyPair,
    generateEd25519KeyPair,
    getClientInstanceId,
    inferSigningAlgorithm,
    logAppEvent,
    persistRemoteSessionMap,
    pickPreferredRemoteDeviceId,
    pinnedRemoteDeviceIdRef,
    PUSH_TOKEN_STORAGE_KEY,
    registerDeviceWithBackend,
    remoteSessionByDeviceRef,
    remoteSessionIdRef,
    REMOTE_SESSION_ID_STORAGE_KEY,
    remoteSessionTokenRef,
    REMOTE_SESSION_TOKEN_STORAGE_KEY,
    resolveActiveDeviceFallback,
    resolveRemoteAuthWorkspaceId,
    setIsTwoFactorVerifying,
    setTwoFactorChallenge,
    setTwoFactorCode,
    setTwoFactorDeviceLabel,
    setTwoFactorError,
    sharedKeychainModule,
    signingKeysRef,
    SIGNING_KEYS_STORAGE_KEY,
    twoFactorChallenge,
    twoFactorCode,
    twoFactorDeviceLabel,
    twoFactorFlowRef,
    twoFactorTargetDeviceIdRef,
    ENCRYPTION_KEYS_STORAGE_KEY,
    handleAnywhereAccessComplete,
    handleExpiredSession,
    userEmail,
  ]);

  const isDialogForDesktopUnreachable =
    agentsError === DESKTOP_UNREACHABLE || chatsError === DESKTOP_UNREACHABLE;
  const isDialogForConnectionLost =
    agentsError === CONNECTION_LOST || chatsError === CONNECTION_LOST;

  const handleDialogBootstrapKeysImpl = useCallback(async () => {
    const activeDeviceId =
      typeof activeRemoteDeviceIdRef.current === 'string' &&
      activeRemoteDeviceIdRef.current.trim().length > 0
        ? activeRemoteDeviceIdRef.current.trim()
        : null;
    const targetDeviceId =
      twoFactorTargetDeviceIdRef.current ??
      activeDeviceId ??
      pinnedRemoteDeviceIdRef.current ??
      pickPreferredRemoteDeviceId(null);
    return bootstrapRemoteSessionKeys(targetDeviceId ?? null, 'dialog-bootstrap');
  }, [
    activeRemoteDeviceIdRef,
    bootstrapRemoteSessionKeys,
    pickPreferredRemoteDeviceId,
    pinnedRemoteDeviceIdRef,
    twoFactorTargetDeviceIdRef,
  ]);

  const handleDialogRepairSessionAuthImpl = useCallback(
    async (reason?: string) => {
      const activeDeviceId =
        typeof activeRemoteDeviceIdRef.current === 'string' &&
        activeRemoteDeviceIdRef.current.trim().length > 0
          ? activeRemoteDeviceIdRef.current.trim()
          : null;
      const targetDeviceId =
        twoFactorTargetDeviceIdRef.current ??
        activeDeviceId ??
        pinnedRemoteDeviceIdRef.current ??
        pickPreferredRemoteDeviceId(null);

      resetRemoteAccessCredentials?.(reason ?? 'remote_session_required');
      const bootstrapped = await bootstrapRemoteSessionKeys(
        targetDeviceId ?? null,
        'dialog-repair'
      );
      if (bootstrapped) {
        if (targetDeviceId && targetDeviceId !== activeRemoteDeviceIdRef.current) {
          applyRemoteSessionForDevice(targetDeviceId, null, { reloadWebView: false });
        }
        return true;
      }

      if (
        reason === DESKTOP_UNREACHABLE ||
        reason === CONNECTION_LOST ||
        agentsError === DESKTOP_UNREACHABLE ||
        chatsError === DESKTOP_UNREACHABLE
      ) {
        suppressAutoTwoFactorDialogRef.current = true;
        return false;
      }

      suppressAutoTwoFactorDialogRef.current = false;
      return false;
    },
    [
      activeRemoteDeviceIdRef,
      applyRemoteSessionForDevice,
      bootstrapRemoteSessionKeys,
      agentsError,
      chatsError,
      pickPreferredRemoteDeviceId,
      pinnedRemoteDeviceIdRef,
      resetRemoteAccessCredentials,
      suppressAutoTwoFactorDialogRef,
      twoFactorTargetDeviceIdRef,
    ]
  );

  const requestTwoFactorChallengeRef = useRef(requestTwoFactorChallenge);
  const handleDialogBootstrapKeysRef = useRef(handleDialogBootstrapKeysImpl);
  const handleDialogRepairSessionAuthRef = useRef(handleDialogRepairSessionAuthImpl);
  const verifyTwoFactorCodeRef = useRef(verifyTwoFactorCode);

  useEffect(() => {
    requestTwoFactorChallengeRef.current = requestTwoFactorChallenge;
    handleDialogBootstrapKeysRef.current = handleDialogBootstrapKeysImpl;
    handleDialogRepairSessionAuthRef.current = handleDialogRepairSessionAuthImpl;
    verifyTwoFactorCodeRef.current = verifyTwoFactorCode;
  }, [
    handleDialogBootstrapKeysImpl,
    handleDialogRepairSessionAuthImpl,
    requestTwoFactorChallenge,
    verifyTwoFactorCode,
  ]);

  const handleDialogRequestChallenge = useCallback(async () => {
    await requestTwoFactorChallengeRef.current();
  }, []);

  const handleDialogBootstrapKeys = useCallback(async () => {
    return handleDialogBootstrapKeysRef.current();
  }, []);

  const handleDialogRepairSessionAuth = useCallback(
    async (reason?: string) => handleDialogRepairSessionAuthRef.current(reason),
    []
  );

  const handleDialogVerifyCode = useCallback(async () => {
    await verifyTwoFactorCodeRef.current();
  }, []);

  useEffect(() => {
    setDialogBindings({
      agentsError,
      chatsError,
      requestChallenge: handleDialogRequestChallenge,
      bootstrapKeys: handleDialogBootstrapKeys,
      repairSessionAuth: handleDialogRepairSessionAuth,
      verifyCode: handleDialogVerifyCode,
    });
  }, [
    agentsError,
    handleDialogBootstrapKeys,
    handleDialogRepairSessionAuth,
    chatsError,
    handleDialogRequestChallenge,
    handleDialogVerifyCode,
    setDialogBindings,
  ]);

  useEffect(() => {
    const shouldRequestSilently =
      pendingSilentTwoFactorRequestRef.current &&
      !autoTwoFactorRequestedRef.current &&
      !twoFactorChallenge &&
      !isTwoFactorLoading &&
      !twoFactorError;

    if (shouldRequestSilently) {
      autoTwoFactorRequestedRef.current = true;
      void requestTwoFactorChallenge();
    }
  }, [
    autoTwoFactorRequestedRef,
    isTwoFactorLoading,
    pendingSilentTwoFactorRequestRef,
    requestTwoFactorChallenge,
    twoFactorChallenge,
    twoFactorError,
  ]);

  useEffect(() => {
    const shouldRequest =
      showAnywhereAccessDialog &&
      !autoTwoFactorRequestedRef.current &&
      !twoFactorChallenge &&
      !isTwoFactorLoading &&
      !isDialogForDesktopUnreachable &&
      !isDialogForConnectionLost &&
      !twoFactorError;

    if (shouldRequest) {
      autoTwoFactorRequestedRef.current = true;
      void requestTwoFactorChallenge();
    }

    if (!showAnywhereAccessDialog && !pendingSilentTwoFactorRequestRef.current) {
      autoTwoFactorRequestedRef.current = false;
    }
  }, [
    autoTwoFactorRequestedRef,
    isDialogForConnectionLost,
    isDialogForDesktopUnreachable,
    isTwoFactorLoading,
    twoFactorError,
    pendingSilentTwoFactorRequestRef,
    requestTwoFactorChallenge,
    showAnywhereAccessDialog,
    twoFactorChallenge,
  ]);
}
