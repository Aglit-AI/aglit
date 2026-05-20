import { useCallback, useEffect, useRef, useState } from 'react';

import {
  clearPublicChatAuthSessionId,
  clearRemoteSessionId,
  clearRemoteSessionToken,
  getRemoteSessionClientId,
  getRemoteSessionId,
  getRemoteSessionToken,
} from '../config/api';
import { getRemoteRuntime } from '../config/remote-runtime';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { applyRemoteSessionBootstrapPayload } from '../utils/remoteSessionBootstrap';
import { detectMobileEmbed, hasMobileRemoteAuthMaterial } from '../utils/mobileEmbed';
import {
  authenticateRemoteSurface,
  checkRemoteSurfaceAuth,
  type RemoteSurfaceAuthPayload,
} from '../utils/remoteSurfaceAuthApi';
import {
  clearEncryptionKey,
  generateEncryptionKeyPair,
  getEncryptionKeyInfo,
  hasEncryptionKey,
  storeEncryptionKeyPair,
} from '../utils/requestEncryption';
import { generateKeyPair, storeKeyPair } from '../utils/requestSigning';

type RemoteSurfaceAuthStatus = 'idle' | 'checking' | 'ready' | 'two-factor' | 'error';
type RemoteSurfaceSessionSetupOutcome = {
  ready: boolean;
  payload: RemoteSurfaceAuthPayload | null;
  debug?: Record<string, unknown>;
};

const remoteSurfaceSessionSetupInFlight = new Map<
  string,
  Promise<RemoteSurfaceSessionSetupOutcome>
>();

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

const REMOTE_SURFACE_AUTH_REQUEST_TIMEOUT_MS = 8000;

const readTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const withRemoteSurfaceAuthTimeout = async <T,>(
  promise: Promise<T>,
  label: string
): Promise<T> => {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error(`${label} timed out. Please retry.`));
        }, REMOTE_SURFACE_AUTH_REQUEST_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }
};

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
  return (
    message === 'authentication required' ||
    reason === 'invalid_session' ||
    reason === 'revoked' ||
    reason === 'challenge_revoked'
  );
};

const buildRemoteSurfaceSetupKey = (
  workspaceId: string | null,
  deviceId: string | null,
  clientInstanceId: string | null
): string => `${workspaceId ?? ''}:${deviceId ?? ''}:${clientInstanceId ?? ''}`;

const hasReadyMobileRuntimeBootstrap = (): boolean => {
  if (typeof window === 'undefined' || !detectMobileEmbed()) {
    return false;
  }
  const runtime = getRemoteRuntime();
  return (
    runtime.authReady &&
    Boolean(readTrimmedString(getRemoteSessionId())) &&
    Boolean(readTrimmedString(getRemoteSessionToken())) &&
    hasMobileRemoteAuthMaterial()
  );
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
  const authCheckInFlightRef = useRef<Promise<boolean> | null>(null);
  const authCheckInFlightForceValidateRef = useRef(false);

  const runAuthCheck = useCallback(
    async (runOptions?: {
      silent?: boolean;
      forceValidateMobileBootstrap?: boolean;
    }): Promise<boolean> => {
      const forceValidateMobileBootstrap = runOptions?.forceValidateMobileBootstrap === true;
      if (authCheckInFlightRef.current && !forceValidateMobileBootstrap) {
        return authCheckInFlightRef.current;
      }
      if (
        authCheckInFlightRef.current &&
        forceValidateMobileBootstrap &&
        authCheckInFlightForceValidateRef.current
      ) {
        return authCheckInFlightRef.current;
      }
      if (authCheckInFlightRef.current && hasReadyMobileRuntimeBootstrap()) {
        setStatus('ready');
        setError(null);
        setRequiresEmail(false);
        return true;
      }

      const authPromise = (async (): Promise<boolean> => {
        const setDebugState = (patch: Record<string, unknown>) => {
          if (typeof window === 'undefined') {
            return;
          }
          (window as any).__AGLIT_REMOTE_AUTH_DEBUG__ = {
            ...((window as any).__AGLIT_REMOTE_AUTH_DEBUG__ ?? {}),
            ...patch,
            updatedAt: Date.now(),
          };
        };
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
        setDebugState({
          phase: 'preflight',
          enabled,
          mobileEmbed: detectMobileEmbed(),
          hasMobileAuthMaterial: hasMobileRemoteAuthMaterial(),
          hasExistingMobileSessionToken: Boolean(readTrimmedString(getRemoteSessionToken())),
        });

        try {
          const runtime = getRemoteRuntime();
          const existingRuntimeSessionId = readTrimmedString(getRemoteSessionId());
          const existingRuntimeSessionToken = readTrimmedString(getRemoteSessionToken());
          const mobileEmbed = detectMobileEmbed();
          const runtimeEncryptionReady = mobileEmbed
            ? hasMobileRemoteAuthMaterial()
            : await hasEncryptionKey();
          const hasRuntimeBootstrap =
            runtime.authReady &&
            Boolean(existingRuntimeSessionId) &&
            Boolean(existingRuntimeSessionToken) &&
            runtimeEncryptionReady;
          if (mobileEmbed && hasRuntimeBootstrap && !forceValidateMobileBootstrap) {
            setDebugState({
              phase: 'ready-from-mobile-runtime-bootstrap-precheck',
              runtimeAuthReady: runtime.authReady,
              hasSessionId: true,
              hasSessionToken: true,
              runtimeEncryptionReady,
            });
            setStatus('ready');
            setRequiresEmail(false);
            return true;
          }
          if (hasRuntimeBootstrap) {
            console.log(
              '[useRemoteSurfaceAuthGate] validating existing app-level remote auth bootstrap',
              {
                runtimeAuthReady: runtime.authReady,
                hasSessionId: true,
                hasSessionToken: true,
                mobileEmbed,
                runtimeEncryptionReady,
              }
            );
            setDebugState({
              phase: 'validate-runtime-bootstrap',
              runtimeAuthReady: runtime.authReady,
              hasSessionId: true,
              hasSessionToken: true,
              mobileEmbed,
              runtimeEncryptionReady,
            });
          }

          const remoteScope = useRemoteScopeStore.getState();
          const workspaceId =
            readTrimmedString(routeContext?.workspaceId) ??
            readTrimmedString(remoteScope.workspaceId);
          const deviceId =
            readTrimmedString(routeContext?.deviceId) ?? readTrimmedString(remoteScope.deviceId);
          const clientInstanceId = getRemoteSessionClientId();
          const runCheckAuthRequest = async (includeRemoteSessionToken: boolean) => {
            const result = await withRemoteSurfaceAuthTimeout(
              checkRemoteSurfaceAuth({
                workspaceId,
                deviceId,
                includeRemoteSessionToken,
              }),
              'Remote auth check'
            );
            return result;
          };

          const includeInitialRemoteSessionToken = !forceValidateMobileBootstrap;
          let existingToken = includeInitialRemoteSessionToken ? getRemoteSessionToken() : null;
          setDebugState({
            phase: 'check-auth:start',
            workspaceId,
            deviceId,
            hasExistingToken: Boolean(existingToken),
            includeRemoteSessionToken: includeInitialRemoteSessionToken,
            forceValidateMobileBootstrap,
            clientInstanceId,
          });
          let { ok, status, payload } = await runCheckAuthRequest(
            includeInitialRemoteSessionToken
          );
          setDebugState({
            phase: 'check-auth:done',
            ok,
            status,
            payload,
          });
          if (existingToken && !ok && shouldRetryRemoteAuthCheckWithoutSession(payload)) {
            clearStaleRemoteSurfaceSessionState();
            existingToken = null;
            setDebugState({
              phase: 'check-auth:retry-without-session',
            });
            ({ ok, status, payload } = await runCheckAuthRequest(false));
            setDebugState({
              phase: 'check-auth:retry-done',
              ok,
              status,
              payload,
            });
          }

          if (ok && payload?.authenticated === true) {
            setDebugState({
              phase: 'bootstrap:start',
              payload,
            });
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
              mobileEmbed,
            });
            setDebugState({
              phase: 'bootstrap:done',
              bootstrapResult,
              hasBootstrapMaterial,
              encryptionReady,
              mobileEmbed,
            });

            if (
              mobileEmbed &&
              !forceValidateMobileBootstrap &&
              !hasBootstrapMaterial &&
              existingRuntimeSessionId &&
              existingRuntimeSessionToken &&
              runtimeEncryptionReady &&
              hasMobileRemoteAuthMaterial()
            ) {
              setDebugState({
                phase: 'ready-from-mobile-runtime-bootstrap',
                hasSessionId: true,
                hasSessionToken: true,
                runtimeEncryptionReady,
              });
              setStatus('ready');
              setRequiresEmail(false);
              return true;
            }

            if (mobileEmbed) {
              const mobileEncryptionKeyInfo = await getEncryptionKeyInfo().catch(error => {
                console.warn(
                  '[useRemoteSurfaceAuthGate] Failed to read mobile encryption key info:',
                  error
                );
                return null;
              });

              if (mobileEncryptionKeyInfo?.publicKeyBase64) {
                setDebugState({
                  phase: 'mobile-authenticate:start',
                  workspaceId,
                  deviceId,
                  hasEncryptionPublicKey: true,
                });
                const authenticateResult = await withRemoteSurfaceAuthTimeout(
                  authenticateRemoteSurface({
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
                  }),
                  'Remote mobile auth binding'
                );
                const authenticatePayload = authenticateResult.payload;
                setDebugState({
                  phase: 'mobile-authenticate:done',
                  authenticateOk: authenticateResult.ok,
                  authenticateStatus: authenticateResult.status,
                  authenticatePayload,
                });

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
            }
            let storedEncryptionMatchesServer = true;
            const serverStoredClientKey = readTrimmedString(payload?.clientEncryptionPublicKey);
            if (!mobileEmbed && serverStoredClientKey && encryptionReady) {
              const localEncryptionInfo = await getEncryptionKeyInfo().catch(error => {
                console.warn(
                  '[useRemoteSurfaceAuthGate] Failed to read stored encryption key info:',
                  error
                );
                return null;
              });
              storedEncryptionMatchesServer =
                localEncryptionInfo?.publicKeyBase64 === serverStoredClientKey &&
                localEncryptionInfo.hasServerKey;
              if (!storedEncryptionMatchesServer) {
                console.warn('[useRemoteSurfaceAuthGate] Stored encryption key mismatch', {
                  localKeyPrefix: localEncryptionInfo?.publicKeyBase64?.slice(0, 16) ?? null,
                  serverKeyPrefix: serverStoredClientKey.slice(0, 16),
                });
                clearStaleRemoteSurfaceSessionState();
                await clearEncryptionKey().catch(error => {
                  console.warn(
                    '[useRemoteSurfaceAuthGate] Failed to clear stale encryption key:',
                    error
                  );
                });
                setDebugState({
                  phase: 'stale-encryption-key-cleared',
                  hadBootstrapMaterial: hasBootstrapMaterial,
                  encryptionReady,
                });
              }
            }

            if (
              !mobileEmbed &&
              hasBootstrapMaterial &&
              encryptionReady &&
              storedEncryptionMatchesServer
            ) {
              setDebugState({
                phase: 'ready-from-bootstrap',
              });
              setStatus('ready');
              setRequiresEmail(false);
              return true;
            }

            if (!mobileEmbed) {
              const setupKey = buildRemoteSurfaceSetupKey(
                workspaceId,
                deviceId,
                clientInstanceId
              );
              const existingSetup = remoteSurfaceSessionSetupInFlight.get(setupKey);
              if (existingSetup) {
                setDebugState({
                  phase: 'authenticate:wait-for-existing-setup',
                  setupKey,
                });
                await existingSetup.catch(error => {
                  console.warn('[useRemoteSurfaceAuthGate] Existing auth setup failed:', error);
                });
                ({ ok, status, payload } = await runCheckAuthRequest(true));
                if (ok && payload?.authenticated === true) {
                  const retryBootstrap = await applyRemoteSessionBootstrapPayload(payload, {
                    logPrefix: '[useRemoteSurfaceAuthGate]',
                    persistChatAuthSession: true,
                  });
                  const retryHasBootstrapMaterial = Boolean(
                    retryBootstrap.sessionId && retryBootstrap.sessionToken
                  );
                  const retryEncryptionReady = await hasEncryptionKey();
                  if (retryHasBootstrapMaterial && retryEncryptionReady) {
                    setDebugState({
                      phase: 'ready-after-existing-setup',
                      retryBootstrap,
                      retryEncryptionReady,
                    });
                    setStatus('ready');
                    setRequiresEmail(false);
                    return true;
                  }
                }
              }

              const setupPromise = (async (): Promise<RemoteSurfaceSessionSetupOutcome> => {
                setDebugState({
                  phase: 'generate-keypairs:start',
                });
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
                setDebugState({
                  phase: 'generate-keypairs:done',
                  hasSigningKeyPair: Boolean(signingKeyPair?.publicKeyBase64),
                  hasEncryptionKeyPair: Boolean(encryptionKeyPair?.publicKeyBase64),
                });
                if (!encryptionKeyPair?.publicKeyBase64) {
                  return {
                    ready: false,
                    payload: {
                      authenticated: false,
                      requiresTwoFactor: true,
                      reason: 'no_encryption_key',
                      message: 'Encryption support is required to continue.',
                    },
                    debug: { phase: 'error:no-encryption-keypair' },
                  };
                }

                setDebugState({
                  phase: 'authenticate:start',
                });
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
                setDebugState({
                  phase: 'authenticate:done',
                  authenticateOk: authenticateResult.ok,
                  authenticateStatus: authenticateResult.status,
                  authenticatePayload,
                });

                if (authenticateResult.ok && authenticatePayload?.authenticated === true) {
                  setDebugState({
                    phase: 'authenticate-bootstrap:start',
                  });
                  const authenticatedBootstrap = await applyRemoteSessionBootstrapPayload(
                    authenticatePayload,
                    {
                      logPrefix: '[useRemoteSurfaceAuthGate]',
                      persistChatAuthSession: true,
                      persistServerEncryptionKey: false,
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
                  if (authenticatedEmail && authenticatedBootstrap.serverEncryptionPublicKey) {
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
                  const storedEncryptionInfo = await getEncryptionKeyInfo().catch(error => {
                    console.warn(
                      '[useRemoteSurfaceAuthGate] Failed to verify stored encryption keypair:',
                      error
                    );
                    return null;
                  });
                  const storedEncryptionMatches =
                    storedEncryptionInfo?.publicKeyBase64 === encryptionKeyPair.publicKeyBase64 &&
                    storedEncryptionInfo.hasServerKey;

                  if (
                    authenticatedBootstrap.sessionId !== null &&
                    authenticatedBootstrap.sessionToken !== null &&
                    storedEncryptionMatches
                  ) {
                    return {
                      ready: true,
                      payload: authenticatePayload,
                      debug: {
                        phase: 'ready-from-authenticate',
                        authenticatedBootstrap,
                        storedEncryptionMatches,
                      },
                    };
                  }
                }

                return {
                  ready: false,
                  payload: authenticatePayload,
                };
              })();
              remoteSurfaceSessionSetupInFlight.set(setupKey, setupPromise);
              const setupOutcome = await setupPromise.finally(() => {
                if (remoteSurfaceSessionSetupInFlight.get(setupKey) === setupPromise) {
                  remoteSurfaceSessionSetupInFlight.delete(setupKey);
                }
              });

              if (setupOutcome.debug) {
                setDebugState(setupOutcome.debug);
              }
              if (setupOutcome.ready) {
                setStatus('ready');
                setRequiresEmail(false);
                return true;
              }

              payload = setupOutcome.payload;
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
          setDebugState({
            phase: 'not-ready',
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
          setDebugState({
            phase: 'error',
            nextError,
            requiresEmail: payload?.requiresEmail === true,
          });
          return false;
        } catch (authError) {
          const message =
            authError instanceof Error ? authError.message : 'Unable to verify remote access.';
          setError(message);
          setStatus('error');
          setDebugState({
            phase: 'exception',
            message,
          });
          return false;
        }
      })();

      authCheckInFlightRef.current = authPromise;
      authCheckInFlightForceValidateRef.current = forceValidateMobileBootstrap;
      try {
        return await authPromise;
      } finally {
        if (authCheckInFlightRef.current === authPromise) {
          authCheckInFlightRef.current = null;
          authCheckInFlightForceValidateRef.current = false;
        }
      }
    },
    [enabled, routeContext?.deviceId, routeContext?.workspaceId]
  );

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || !detectMobileEmbed()) {
      return;
    }

    const handleMobileRuntimeUpdated = () => {
      if (hasReadyMobileRuntimeBootstrap()) {
        setStatus('ready');
        setError(null);
        setRequiresEmail(false);
        return;
      }
      void runAuthCheck({ silent: true });
    };

    window.addEventListener('aglitMobileBridgeReady', handleMobileRuntimeUpdated);
    window.addEventListener('aglitMobileBridgeRuntimeUpdated', handleMobileRuntimeUpdated);
    return () => {
      window.removeEventListener('aglitMobileBridgeReady', handleMobileRuntimeUpdated);
      window.removeEventListener('aglitMobileBridgeRuntimeUpdated', handleMobileRuntimeUpdated);
    };
  }, [enabled, runAuthCheck]);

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

      const handleAuthRequired = (event: Event) => {
        const reason =
          event instanceof CustomEvent && typeof event.detail?.reason === 'string'
            ? event.detail.reason
            : null;
        if (reason === 'client_key_mismatch' || reason === 'e2e_decrypt_failed') {
          clearStaleRemoteSurfaceSessionState();
          void clearEncryptionKey()
            .catch(error => {
              console.warn('[useRemoteSurfaceAuthGate] Failed to clear mismatched key:', error);
            })
            .finally(() => {
              void runAuthCheck({
                silent: true,
                forceValidateMobileBootstrap: detectMobileEmbed(),
              });
            });
          return;
        }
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
