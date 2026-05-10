import { useCallback, useEffect, useState } from 'react';

import { RuntimeApiEndpoint, requestRuntimeApi } from '@aglit-ai/types';

import {
  clearPublicChatAuthSessionId,
  getRemoteDeviceId,
  getRemoteSessionClientId,
  clearRemoteSessionId,
  clearRemoteSessionToken,
  getRemoteSessionToken,
  getRemoteUserAuthHeaders,
  getRemoteWorkspaceIdFromLocation,
} from '../config/api';
import { applyRemoteSessionBootstrapPayload } from '../utils/remoteSessionBootstrap';
import { detectMobileEmbed, hasMobileRemoteAuthMaterial } from '../utils/mobileEmbed';
import { buildRemoteWorkspaceAuthQuery } from '../utils/remoteWorkspaceAuthParams';
import {
  generateEncryptionKeyPair,
  hasEncryptionKey,
  storeEncryptionKeyPair,
} from '../utils/requestEncryption';
import { generateKeyPair, storeKeyPair } from '../utils/requestSigning';

type RemoteSurfaceAuthStatus = 'idle' | 'checking' | 'ready' | 'two-factor' | 'error';

type RemoteSurfaceAuthPayload = {
  authenticated?: boolean;
  requiresTwoFactor?: boolean;
  requiresEmail?: boolean;
  challenge?: unknown;
  reason?: unknown;
  error?: unknown;
  message?: unknown;
  sessionToken?: unknown;
  sessionId?: unknown;
  remoteSessionId?: unknown;
  authenticatedEmail?: unknown;
  serverEncryptionPublicKey?: unknown;
};

const REMOTE_SESSION_SETUP_REASONS = new Set([
  'challenge_required',
  'signing_key_missing',
  'signature_required',
  'invalid_signature',
  'invalid_session',
  'missing_session',
  'no_encryption_key',
  'encryption_required',
  'client_key_mismatch',
  'e2e_decrypt_failed',
  'no_signing_key',
]);

const readTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const buildRemoteAuthErrorMessage = (payload: RemoteSurfaceAuthPayload | null): string => {
  const message = readTrimmedString(payload?.message) ?? readTrimmedString(payload?.error);
  if (message) {
    return message;
  }
  if (payload?.requiresEmail === true) {
    return 'Please sign in to continue.';
  }
  return 'Unable to verify remote access.';
};

const clearStaleRemoteSurfaceSessionState = (): void => {
  clearRemoteSessionToken();
  clearRemoteSessionId();
  clearPublicChatAuthSessionId();
};

const shouldRetryRemoteAuthCheckWithoutSession = (
  payload: RemoteSurfaceAuthPayload | null
): boolean => {
  const message = readTrimmedString(payload?.message)?.toLowerCase() ?? null;
  const reason = readTrimmedString(payload?.reason)?.toLowerCase() ?? null;
  return message === 'authentication required' || reason === 'invalid_session';
};

export function useRemoteSurfaceAuthGate(
  enabled: boolean,
  routeContext?: {
    workspaceId?: string | null;
    deviceId?: string | null;
  }
) {
  const [status, setStatus] = useState<RemoteSurfaceAuthStatus>(enabled ? 'checking' : 'idle');
  const [error, setError] = useState<string | null>(null);

  const runAuthCheck = useCallback(
    async (runOptions?: { silent?: boolean }): Promise<boolean> => {
      if (!enabled || typeof window === 'undefined') {
        setStatus(enabled ? 'checking' : 'idle');
        return false;
      }

      if (!runOptions?.silent) {
        setStatus('checking');
      }
      setError(null);

      console.log('[useRemoteSurfaceAuthGate] preflight', {
        enabled,
        mobileEmbed: detectMobileEmbed(),
        hasMobileAuthMaterial: hasMobileRemoteAuthMaterial(),
        hasExistingMobileSessionToken: Boolean(readTrimmedString(getRemoteSessionToken())),
      });

      try {
        const workspaceId =
          readTrimmedString(routeContext?.workspaceId) ?? getRemoteWorkspaceIdFromLocation();
        const deviceId = readTrimmedString(routeContext?.deviceId) ?? getRemoteDeviceId();
        const clientInstanceId = getRemoteSessionClientId();
        const runCheckAuthRequest = async (includeRemoteSessionToken: boolean) => {
          const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            ...getRemoteUserAuthHeaders(),
            'X-Requested-With': 'XMLHttpRequest',
          };

          if (clientInstanceId) {
            headers['X-Aglit-Client-Instance'] = clientInstanceId;
          }

          if (includeRemoteSessionToken) {
            const existingRemoteSessionToken = getRemoteSessionToken();
            if (existingRemoteSessionToken) {
              headers['X-Aglit-Remote-Session'] = existingRemoteSessionToken;
            }
          }

          const response = await requestRuntimeApi({
            baseUrl: window.location.origin,
            endpoint: RuntimeApiEndpoint.CHECK_AUTH,
            params: {},
            query: buildRemoteWorkspaceAuthQuery({
              workspaceId: workspaceId ?? undefined,
              deviceId: deviceId ?? undefined,
            }),
            context: 'remote',
            headers,
            credentials: 'include',
          });

          let payload: RemoteSurfaceAuthPayload | null = null;
          try {
            payload = (await response.json()) as RemoteSurfaceAuthPayload;
          } catch {
            payload = null;
          }

          return { response, payload, headers };
        };

        let existingToken = getRemoteSessionToken();
        let { response, payload, headers } = await runCheckAuthRequest(true);
        if (
          existingToken &&
          !response.ok &&
          shouldRetryRemoteAuthCheckWithoutSession(payload)
        ) {
          clearStaleRemoteSurfaceSessionState();
          existingToken = null;
          ({ response, payload, headers } = await runCheckAuthRequest(false));
        }

        if (response.ok && payload?.authenticated === true) {
          const bootstrapResult = await applyRemoteSessionBootstrapPayload(payload, {
            logPrefix: '[useRemoteSurfaceAuthGate]',
            persistChatAuthSession: true,
          });
          const hasBootstrapMaterial = Boolean(
            bootstrapResult.sessionId && bootstrapResult.sessionToken
          );
          const encryptionReady = await hasEncryptionKey();
          console.log('[useRemoteSurfaceAuthGate] authenticate ok', {
            hasSessionId: bootstrapResult.sessionId !== null,
            hasSessionToken: bootstrapResult.sessionToken !== null,
            hasBootstrapMaterial,
            encryptionReady,
          });

          if ((hasBootstrapMaterial || existingToken) && encryptionReady) {
            setStatus('ready');
            return true;
          }

          if (!detectMobileEmbed()) {
            const signingKeyPair = await generateKeyPair().catch(error => {
              console.warn(
                '[useRemoteSurfaceAuthGate] Failed to generate signing keypair:',
                error
              );
              return null;
            });
            const encryptionKeyPair = await generateEncryptionKeyPair().catch(error => {
              console.warn(
                '[useRemoteSurfaceAuthGate] Failed to generate encryption keypair:',
                error
              );
              return null;
            });

            const authenticateResponse = await requestRuntimeApi({
              baseUrl: window.location.origin,
              endpoint: RuntimeApiEndpoint.AUTHENTICATE,
              params: {},
              query: buildRemoteWorkspaceAuthQuery({
                workspaceId: workspaceId ?? undefined,
                deviceId: deviceId ?? undefined,
              }),
              context: 'remote',
              headers,
              body: {
                clientInstanceId,
                signingPublicKey: signingKeyPair?.publicKeyBase64,
                signingKeyAlgorithm: signingKeyPair?.algorithm,
                encryptionPublicKey: encryptionKeyPair?.publicKeyBase64,
                ...(workspaceId ? { workspaceId } : {}),
                ...(deviceId ? { deviceId } : {}),
              },
              credentials: 'include',
            });

            let authenticatePayload: RemoteSurfaceAuthPayload | null = null;
            try {
              authenticatePayload =
                (await authenticateResponse.json()) as RemoteSurfaceAuthPayload;
            } catch {
              authenticatePayload = null;
            }

            if (authenticateResponse.ok && authenticatePayload?.authenticated === true) {
              const authenticatedBootstrap = await applyRemoteSessionBootstrapPayload(
                authenticatePayload,
                {
                  logPrefix: '[useRemoteSurfaceAuthGate]',
                  persistChatAuthSession: true,
                }
              );
              const authenticatedEmail =
                authenticatedBootstrap.authenticatedEmail ??
                readTrimmedString(authenticatePayload?.authenticatedEmail)?.toLowerCase() ??
                null;
              if (signingKeyPair && authenticatedEmail) {
                await storeKeyPair(
                  authenticatedEmail,
                  signingKeyPair.privateKey,
                  signingKeyPair.publicKeyBase64,
                  signingKeyPair.algorithm
                ).catch(error =>
                  console.warn(
                    '[useRemoteSurfaceAuthGate] Failed to store signing keypair:',
                    error
                  )
                );
              }
              if (
                encryptionKeyPair &&
                authenticatedEmail &&
                authenticatedBootstrap.serverEncryptionPublicKey
              ) {
                await storeEncryptionKeyPair(
                  authenticatedEmail,
                  encryptionKeyPair.privateKey,
                  encryptionKeyPair.publicKeyBase64,
                  {
                    serverPublicKeyBase64: authenticatedBootstrap.serverEncryptionPublicKey,
                  }
                ).catch(error =>
                  console.warn(
                    '[useRemoteSurfaceAuthGate] Failed to store encryption keypair:',
                    error
                  )
                );
              }

              if (
                authenticatedBootstrap.sessionId !== null &&
                authenticatedBootstrap.sessionToken !== null
              ) {
                setStatus('ready');
                return true;
              }
            }

            payload = authenticatePayload;
          }
        }

        const reason = readTrimmedString(payload?.reason);
        const requiresTwoFactor =
          payload?.requiresTwoFactor === true ||
          (reason !== null && REMOTE_SESSION_SETUP_REASONS.has(reason));

        console.log('[useRemoteSurfaceAuthGate] authenticate not ready', {
          status: response.status,
          reason,
          requiresTwoFactor,
          payload,
        });

        if (requiresTwoFactor) {
          setStatus('two-factor');
          return false;
        }

        const nextError = buildRemoteAuthErrorMessage(payload);
        setError(nextError);
        setStatus('error');
        return false;
      } catch (authError) {
        const message =
          authError instanceof Error ? authError.message : 'Unable to verify remote access.';
        setError(message);
        setStatus('error');
        return false;
      }
    },
    [enabled, routeContext?.deviceId, routeContext?.workspaceId]
  );

  useEffect(() => {
    if (!enabled) {
      setStatus('idle');
      setError(null);
      return;
    }
    void runAuthCheck();
  }, [enabled, runAuthCheck]);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      return;
    }

    const handleAuthRequired = () => {
      void runAuthCheck();
    };

    window.addEventListener('remoteSessionAuthRequired', handleAuthRequired);
    return () => {
      window.removeEventListener('remoteSessionAuthRequired', handleAuthRequired);
    };
  }, [enabled, runAuthCheck]);

  const handleTwoFactorComplete = useCallback(async () => {
    await runAuthCheck();
  }, [runAuthCheck]);

  return {
    status,
    error,
    isReady: status === 'ready',
    requiresTwoFactor: status === 'two-factor',
    refresh: runAuthCheck,
    handleTwoFactorComplete,
  };
}
