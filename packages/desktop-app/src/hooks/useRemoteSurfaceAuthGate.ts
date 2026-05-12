import { useCallback, useEffect, useState } from 'react';

import {
  clearPublicChatAuthSessionId,
  clearRemoteSessionId,
  clearRemoteSessionToken,
  getRemoteSessionClientId,
  getRemoteSessionToken,
} from '../config/api';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { applyRemoteSessionBootstrapPayload } from '../utils/remoteSessionBootstrap';
import { detectMobileEmbed, hasMobileRemoteAuthMaterial } from '../utils/mobileEmbed';
import {
  authenticateRemoteSurface,
  checkRemoteSurfaceAuth,
  type RemoteSurfaceAuthPayload,
} from '../utils/remoteSurfaceAuthApi';
import {
  generateEncryptionKeyPair,
  getEncryptionKeyInfo,
  hasEncryptionKey,
  storeEncryptionKeyPair,
} from '../utils/requestEncryption';
import { generateKeyPair, storeKeyPair } from '../utils/requestSigning';

type RemoteSurfaceAuthStatus = 'idle' | 'checking' | 'ready' | 'two-factor' | 'error';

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
  const [requiresEmail, setRequiresEmail] = useState(false);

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
      setRequiresEmail(false);

      console.log('[useRemoteSurfaceAuthGate] preflight', {
        enabled,
        mobileEmbed: detectMobileEmbed(),
        hasMobileAuthMaterial: hasMobileRemoteAuthMaterial(),
        hasExistingMobileSessionToken: Boolean(readTrimmedString(getRemoteSessionToken())),
      });

      try {
        const remoteScope = useRemoteScopeStore.getState();
        const workspaceId =
          readTrimmedString(routeContext?.workspaceId) ??
          readTrimmedString(remoteScope.workspaceId);
        const deviceId =
          readTrimmedString(routeContext?.deviceId) ?? readTrimmedString(remoteScope.deviceId);
        const clientInstanceId = getRemoteSessionClientId();
        const runCheckAuthRequest = async (includeRemoteSessionToken: boolean) => {
          const result = await checkRemoteSurfaceAuth({
            workspaceId,
            deviceId,
            includeRemoteSessionToken,
          });
          return result;
        };

        let existingToken = getRemoteSessionToken();
        let { ok, status, payload } = await runCheckAuthRequest(true);
        if (
          existingToken &&
          !ok &&
          shouldRetryRemoteAuthCheckWithoutSession(payload)
        ) {
          clearStaleRemoteSurfaceSessionState();
          existingToken = null;
          ({ ok, status, payload } = await runCheckAuthRequest(false));
        }

        if (ok && payload?.authenticated === true) {
          const bootstrapResult = await applyRemoteSessionBootstrapPayload(payload, {
            logPrefix: '[useRemoteSurfaceAuthGate]',
            persistChatAuthSession: true,
          });
          const hasBootstrapMaterial = Boolean(
            bootstrapResult.sessionId && bootstrapResult.sessionToken
          );
          const encryptionReady = await hasEncryptionKey();
          const mobileEmbed = detectMobileEmbed();
          console.log('[useRemoteSurfaceAuthGate] authenticate ok', {
            hasSessionId: bootstrapResult.sessionId !== null,
            hasSessionToken: bootstrapResult.sessionToken !== null,
            hasBootstrapMaterial,
            encryptionReady,
            mobileEmbed,
          });

          if (mobileEmbed) {
            const mobileEncryptionKeyInfo = await getEncryptionKeyInfo().catch(error => {
              console.warn(
                '[useRemoteSurfaceAuthGate] Failed to read mobile encryption key info:',
                error
              );
              return null;
            });

            if (mobileEncryptionKeyInfo?.publicKeyBase64) {
              const authenticateResult = await authenticateRemoteSurface({
                workspaceId,
                deviceId,
                includeRemoteSessionToken: false,
                body: {
                  clientInstanceId,
                  encryptionPublicKey: mobileEncryptionKeyInfo.publicKeyBase64,
                  encryptionKeyAlgorithm: 'ECDH-P256',
                  ...(workspaceId ? { workspaceId } : {}),
                  ...(deviceId ? { deviceId } : {}),
                },
              });
              const authenticatePayload = authenticateResult.payload;

              if (authenticateResult.ok && authenticatePayload?.authenticated === true) {
                const authenticatedBootstrap = await applyRemoteSessionBootstrapPayload(
                  authenticatePayload,
                  {
                    logPrefix: '[useRemoteSurfaceAuthGate]',
                    persistChatAuthSession: true,
                  }
                );
                const nextEncryptionReady = await hasEncryptionKey();
                console.log('[useRemoteSurfaceAuthGate] mobile auth binding ok', {
                  hasSessionId: authenticatedBootstrap.sessionId !== null,
                  hasSessionToken: authenticatedBootstrap.sessionToken !== null,
                  hasServerEncryptionPublicKey:
                    authenticatedBootstrap.serverEncryptionPublicKey !== null,
                  encryptionReady: nextEncryptionReady,
                });

                if (
                  authenticatedBootstrap.sessionId !== null &&
                  authenticatedBootstrap.sessionToken !== null &&
                  nextEncryptionReady
                ) {
                  setStatus('ready');
                  setRequiresEmail(false);
                  return true;
                }
              }

              payload = authenticatePayload;
            } else {
              payload = {
                authenticated: false,
                requiresTwoFactor: true,
                reason: 'no_encryption_key',
                message: 'Encryption key material is required for this device.',
              };
            }
          } else if ((hasBootstrapMaterial || existingToken) && encryptionReady) {
            setStatus('ready');
            setRequiresEmail(false);
            return true;
          }

          if (!mobileEmbed) {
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
            if (!encryptionKeyPair?.publicKeyBase64) {
              setError('Encryption support is required to continue.');
              setStatus('error');
              return false;
            }

            const authenticateResult = await authenticateRemoteSurface({
              workspaceId,
              deviceId,
              body: {
                clientInstanceId,
                signingPublicKey: signingKeyPair?.publicKeyBase64,
                signingKeyAlgorithm: signingKeyPair?.algorithm,
                encryptionPublicKey: encryptionKeyPair?.publicKeyBase64,
                ...(workspaceId ? { workspaceId } : {}),
                ...(deviceId ? { deviceId } : {}),
              },
            });
            const authenticatePayload = authenticateResult.payload;

            if (authenticateResult.ok && authenticatePayload?.authenticated === true) {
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
                setRequiresEmail(false);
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
          status,
          reason,
          requiresTwoFactor,
          payload,
        });

        if (requiresTwoFactor) {
          setStatus('two-factor');
          return false;
        }

        const nextError = buildRemoteAuthErrorMessage(payload);
        setRequiresEmail(payload?.requiresEmail === true);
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
      setRequiresEmail(false);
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
    requiresEmail,
    isReady: status === 'ready',
    requiresTwoFactor: status === 'two-factor',
    refresh: runAuthCheck,
    handleTwoFactorComplete,
  };
}
