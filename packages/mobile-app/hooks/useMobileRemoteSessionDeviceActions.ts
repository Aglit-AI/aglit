import { useCallback, useMemo } from 'react';

import { createRuntimeApiClient, RuntimeApiEndpoint } from '@aglit-ai/types';
import * as SecureStore from 'expo-secure-store';
import { createMobilePublicApiClient } from '../lib/publicApiClient';
import { createMobileRemoteRuntimeRequester } from '../lib/mobileRemoteRuntimeRequest';
import { useMobileRemoteSelectionStore } from '../stores/mobile-remote-selection-store';
import { useRemoteDevicePickerStateStore } from '../stores/remote-device-picker-state-store';

type RemoteSessionReuseResult =
  | { ok: true }
  | {
      ok: false;
      requiresTwoFactor: boolean;
      reason:
        | 'client_key_mismatch'
        | 'e2e_decrypt_failed'
        | 'encryption_required'
        | 'invalid_device'
        | 'no_encryption_key'
        | 'request_failed'
        | 'reuse_timeout'
        | 'stale_device'
        | 'unauthenticated'
        | 'two_factor_required'
        | 'missing_session_fields';
    };

const REMOTE_SESSION_REPAIR_REASONS = new Set<string>([
  'client_key_mismatch',
  'e2e_decrypt_failed',
  'encryption_required',
  'no_encryption_key',
]);

const readRemoteSessionErrorReason = (error: unknown): string | null => {
  if (!error || typeof error !== 'object') {
    return null;
  }
  const code = 'code' in error ? String((error as { code?: unknown }).code ?? '').trim() : '';
  if (code) {
    return code;
  }
  const message =
    error instanceof Error
      ? error.message
      : 'message' in error
        ? String((error as { message?: unknown }).message ?? '').trim()
        : '';
  const lowerMessage = message.toLowerCase();
  if (lowerMessage.includes('decryption failed') || lowerMessage.includes('ghash')) {
    return 'e2e_decrypt_failed';
  }
  if (
    lowerMessage.includes('ecdh') ||
    lowerMessage.includes('encryption key') ||
    lowerMessage.includes('no decryption key')
  ) {
    return 'no_encryption_key';
  }
  return null;
};

const readChallengeDeviceId = (payload: Record<string, unknown> | null): string | null => {
  if (!payload) {
    return null;
  }
  const direct =
    typeof payload._challengeDeviceId === 'string'
      ? payload._challengeDeviceId
      : typeof payload.challengeDeviceId === 'string'
        ? payload.challengeDeviceId
        : '';
  const challenge =
    payload.challenge && typeof payload.challenge === 'object'
      ? (payload.challenge as Record<string, unknown>)
      : null;
  const nested =
    typeof challenge?.deviceId === 'string'
      ? challenge.deviceId
      : typeof challenge?._challengeDeviceId === 'string'
        ? challenge._challengeDeviceId
        : '';
  const deviceId = (direct || nested).trim();
  return deviceId.length > 0 ? deviceId : null;
};

export function useMobileRemoteSessionDeviceActions(props: any) {
  const {
    logAppEvent,
    remoteDevicesRef,
    setRemoteDevices,
    remoteSessionByDeviceRef,
    persistRemoteSessionMap,
    pinnedRemoteDeviceIdRef,
    activeRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    loadAgents,
    loadChats,
    loadTasks,
    loadHomeReferences,
    loadRemoteDevices,
    setTasks,
    setAvailableHomeReferences,
    chatFetchLimit,
    apiBaseUrl,
    buildAuthHeaders,
    clientInstanceIdRef,
    generateNonce,
    clientInstanceStorageKey,
    remoteAccessApiUrl,
    prepareRemoteSessionRequest,
    parseRemoteJsonResponse,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
    applyChallengeTargetFromPayload,
    encryptionKeysRef,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    derivedAesKeyRef,
    deriveAESKey,
    encryptionKeysStorageKey,
    remoteSessionTokenStorageKey,
    remoteSessionIdStorageKey,
  } = props;
  const setDeletingRemoteDeviceIds = useRemoteDevicePickerStateStore(
    state => state.setDeletingRemoteDeviceIds
  );
  const getRemoteRuntimeBaseUrl = useCallback((): string => {
    try {
      return new URL(remoteAccessApiUrl).origin;
    } catch {
      return String(remoteAccessApiUrl || '').replace(/\/remote-access\/api\/?$/i, '');
    }
  }, [remoteAccessApiUrl]);
  const remoteRuntimeClient = useCallback(
    () =>
      createRuntimeApiClient({
        baseUrl: getRemoteRuntimeBaseUrl(),
        context: 'remote',
      }),
    [getRemoteRuntimeBaseUrl]
  );
  const remoteRequester = createMobileRemoteRuntimeRequester({
    client: remoteRuntimeClient(),
    prepareRemoteSessionRequest,
    parseRemoteJsonResponse,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
  });
  const publicApiClient = useMemo(
    () =>
      createMobilePublicApiClient(apiBaseUrl, {
        resolveHeaders: () => ({
          'Content-Type': 'application/json',
          ...buildAuthHeaders(),
        }),
      }),
    [apiBaseUrl, buildAuthHeaders]
  );

  const deleteRemoteDevice = useCallback(
    async (deviceId: string) => {
      const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
      if (!normalizedDeviceId) {
        return;
      }
      logAppEvent('remote_device_delete_started', { has_device_id: true });

      setDeletingRemoteDeviceIds((prev: Record<string, boolean>) => ({
        ...prev,
        [normalizedDeviceId]: true,
      }));

      try {
        const deleteFromServer = async () =>
          publicApiClient.invoke(
            '/users/me/devices/:deviceId',
            { deviceId: normalizedDeviceId },
            { headers: buildAuthHeaders() }
          );
        try {
          await deleteFromServer();
        } catch (error) {
          const status = (error as { status?: unknown } | null)?.status;
          if (
            (status === 401 || status === 403) &&
            typeof refreshAccessTokenSafely === 'function'
          ) {
            await refreshAccessTokenSafely();
            await deleteFromServer();
          } else if (status !== 404) {
            throw error;
          }
        }

        const nextDevices = remoteDevicesRef.current.filter(
          (device: any) => device.deviceId !== normalizedDeviceId
        );
        remoteDevicesRef.current = nextDevices;
        setRemoteDevices(nextDevices);

        const nextSessionMap = { ...remoteSessionByDeviceRef.current };
        if (nextSessionMap[normalizedDeviceId]) {
          delete nextSessionMap[normalizedDeviceId];
          persistRemoteSessionMap(nextSessionMap);
        }

        if (pinnedRemoteDeviceIdRef.current === normalizedDeviceId) {
          pinnedRemoteDeviceIdRef.current = null;
        }

        if (activeRemoteDeviceIdRef.current === normalizedDeviceId) {
          const fallbackDeviceId = nextDevices[0]?.deviceId ?? null;
          applyRemoteSessionForDevice(fallbackDeviceId);
          if (fallbackDeviceId) {
            void loadAgents();
            void loadChats(chatFetchLimit, { reset: true });
            void loadTasks();
            void loadHomeReferences();
          } else {
            setTasks([]);
            setAvailableHomeReferences([]);
          }
        }
        void loadRemoteDevices?.();
        logAppEvent('remote_device_delete_completed', { has_device_id: true });
      } catch (error) {
        console.warn('[remote-access] Failed to delete remote device:', error);
        logAppEvent('remote_device_delete_failed', {
          has_device_id: true,
          reason: error instanceof Error ? error.name : 'unknown',
        });
      } finally {
        setDeletingRemoteDeviceIds((prev: Record<string, boolean>) => {
          if (!prev[normalizedDeviceId]) {
            return prev;
          }
          const next = { ...prev };
          delete next[normalizedDeviceId];
          return next;
        });
      }
    },
    [
      activeRemoteDeviceIdRef,
      applyRemoteSessionForDevice,
      buildAuthHeaders,
      chatFetchLimit,
      loadRemoteDevices,
      loadAgents,
      loadChats,
      loadHomeReferences,
      loadTasks,
      logAppEvent,
      persistRemoteSessionMap,
      pinnedRemoteDeviceIdRef,
      publicApiClient,
      refreshAccessTokenSafely,
      remoteDevicesRef,
      remoteSessionByDeviceRef,
      setAvailableHomeReferences,
      setDeletingRemoteDeviceIds,
      setRemoteDevices,
      setTasks,
    ]
  );

  const tryReuseServerSessionForDevice = useCallback(
    async (deviceId: string): Promise<RemoteSessionReuseResult> => {
      const trimmedDeviceId = deviceId.trim();
      if (!trimmedDeviceId) {
        return {
          ok: false,
          requiresTwoFactor: false,
          reason: 'invalid_device',
        };
      }

      try {
        const clientInstanceId =
          clientInstanceIdRef.current && clientInstanceIdRef.current.trim().length > 0
            ? clientInstanceIdRef.current.trim()
            : generateNonce();
        if (!clientInstanceIdRef.current) {
          clientInstanceIdRef.current = clientInstanceId;
          void SecureStore.setItemAsync(clientInstanceStorageKey, clientInstanceId).catch(() => {});
        }
        const headers: Record<string, string> = {
          'X-Requested-With': 'XMLHttpRequest',
          'Cache-Control': 'no-cache',
          'X-Aglit-Client-Instance': clientInstanceId,
        };
        const targetDeviceToken = remoteSessionByDeviceRef.current[trimmedDeviceId]?.sessionToken;
        if (targetDeviceToken) {
          headers['x-aglit-remote-session'] = targetDeviceToken;
        }

        const response = await remoteRequester.request(
          remoteRuntimeClient().url(
            RuntimeApiEndpoint.CHECK_AUTH,
            {},
            {
              query: { deviceId: trimmedDeviceId },
            }
          ),
          {
            method: 'GET',
            remoteSessionToken: targetDeviceToken ?? null,
            extraHeaders: headers,
          }
        );
        if (!response.ok) {
          return {
            ok: false,
            requiresTwoFactor: response.status === 401 || response.status === 403,
            reason: 'request_failed',
          };
        }

        let payload: Record<string, unknown> | null = null;
        try {
          payload = (await parseRemoteJsonResponse(response.clone())) as Record<
            string,
            unknown
          > | null;
        } catch (error) {
          const reason = readRemoteSessionErrorReason(error);
          if (
            reason &&
            REMOTE_SESSION_REPAIR_REASONS.has(reason) &&
            typeof repairRemoteSessionAuth === 'function'
          ) {
            const repaired = await repairRemoteSessionAuth(reason);
            if (repaired) {
              return { ok: true };
            }
            return {
              ok: false,
              requiresTwoFactor: true,
              reason: reason as Exclude<RemoteSessionReuseResult, { ok: true }>['reason'],
            };
          }
          return {
            ok: false,
            requiresTwoFactor: true,
            reason: 'request_failed',
          };
        }
        const currentSelectedDeviceId =
          useMobileRemoteSelectionStore.getState().selectedDeviceId?.trim() || null;
        const currentActiveDeviceId = activeRemoteDeviceIdRef.current;
        const reuseCallStillTargetsCurrentDevice =
          (!currentSelectedDeviceId || currentSelectedDeviceId === trimmedDeviceId) &&
          (!currentActiveDeviceId ||
            currentActiveDeviceId === trimmedDeviceId ||
            currentSelectedDeviceId === trimmedDeviceId);
        if (!reuseCallStillTargetsCurrentDevice) {
          console.warn('[remote-access] Ignoring stale server session reuse payload', {
            requestedDeviceId: trimmedDeviceId,
            currentActiveDeviceId,
            currentSelectedDeviceId,
          });
          return {
            ok: false,
            requiresTwoFactor: false,
            reason: 'stale_device',
          };
        }
        const challengeDeviceId = readChallengeDeviceId(payload);
        if (challengeDeviceId && challengeDeviceId !== trimmedDeviceId) {
          console.warn('[remote-access] Ignoring stale server session reuse payload', {
            requestedDeviceId: trimmedDeviceId,
            challengeDeviceId,
          });
          return {
            ok: false,
            requiresTwoFactor: false,
            reason: 'stale_device',
          };
        }
        applyChallengeTargetFromPayload(payload, 'tryReuseServerSessionForDevice');
        if (payload?.requiresTwoFactor === true) {
          return {
            ok: false,
            requiresTwoFactor: true,
            reason: 'two_factor_required',
          };
        }
        const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
        const sessionToken =
          typeof payload?.sessionToken === 'string' ? payload.sessionToken.trim() : '';
        if (!payload?.authenticated) {
          return {
            ok: false,
            requiresTwoFactor: false,
            reason: 'unauthenticated',
          };
        }
        if (!sessionId || !sessionToken) {
          return {
            ok: false,
            requiresTwoFactor: false,
            reason: 'missing_session_fields',
          };
        }

        const existing = remoteSessionByDeviceRef.current[trimmedDeviceId];
        const serverPublicKey =
          typeof payload?.serverEncryptionPublicKey === 'string' &&
          payload.serverEncryptionPublicKey.trim().length > 0
            ? payload.serverEncryptionPublicKey.trim()
            : existing?.serverPublicKey;
        if (!serverPublicKey) {
          console.warn('[remote-access] Reused server session is missing target encryption key', {
            deviceId: trimmedDeviceId,
          });
          return {
            ok: false,
            requiresTwoFactor: true,
            reason: 'encryption_required',
          };
        }
        const nextMap: Record<string, any> = {
          ...remoteSessionByDeviceRef.current,
          [trimmedDeviceId]: {
            sessionId,
            sessionToken,
            serverPublicKey,
          },
        };
        persistRemoteSessionMap(nextMap);

        remoteSessionTokenRef.current = sessionToken;
        remoteSessionIdRef.current = sessionId;
        void SecureStore.setItemAsync(remoteSessionTokenStorageKey, sessionToken).catch(() => {});
        void SecureStore.setItemAsync(remoteSessionIdStorageKey, sessionId).catch(() => {});

        if (serverPublicKey && encryptionKeysRef.current?.privateKeyBase64) {
          encryptionKeysRef.current = {
            ...encryptionKeysRef.current,
            serverPublicKeyBase64: serverPublicKey,
          };
          try {
            derivedAesKeyRef.current = deriveAESKey(
              encryptionKeysRef.current.privateKeyBase64,
              serverPublicKey
            );
            void SecureStore.setItemAsync(
              encryptionKeysStorageKey,
              JSON.stringify(encryptionKeysRef.current)
            ).catch(() => {});
          } catch (error) {
            console.warn('[remote-access] Failed to derive AES key for reused server session', {
              deviceId: trimmedDeviceId,
              error,
            });
          }
        }

        pinnedRemoteDeviceIdRef.current = trimmedDeviceId;
        applyRemoteSessionForDevice(trimmedDeviceId);
        return { ok: true };
      } catch (error) {
        console.warn('[remote-access] Failed to reuse server session for device', {
          deviceId: trimmedDeviceId,
          error,
        });
        return {
          ok: false,
          requiresTwoFactor: false,
          reason: 'request_failed',
        };
      }
    },
    [
      applyChallengeTargetFromPayload,
      applyRemoteSessionForDevice,
      clientInstanceIdRef,
      clientInstanceStorageKey,
      deriveAESKey,
      derivedAesKeyRef,
      encryptionKeysStorageKey,
      encryptionKeysRef,
      generateNonce,
      prepareRemoteSessionRequest,
      persistRemoteSessionMap,
      pinnedRemoteDeviceIdRef,
      refreshAccessTokenSafely,
      remoteRequester,
      remoteRuntimeClient,
      remoteSessionByDeviceRef,
      remoteSessionIdRef,
      remoteSessionIdStorageKey,
      remoteSessionTokenRef,
      remoteSessionTokenStorageKey,
    ]
  );

  return {
    deleteRemoteDevice,
    tryReuseServerSessionForDevice,
  };
}
