import { useCallback, useEffect, useRef, useState } from 'react';
import { isRemoteSessionSetupRequiredReason } from '@aglit-ai/public-api-client';

import {
  getRemoteSessionClientId,
  getRemoteSessionId,
  getRemoteSessionToken,
} from '../config/api';
import { resetRemoteDeviceAuth } from '../utils/resetRemoteDeviceAuth';
import { getRemoteRuntime } from '../config/remote-runtime';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { runtimeAPI } from '../api/runtime-api';
import { detectMobileEmbed, hasMobileRemoteAuthMaterial } from '../utils/mobileEmbed';
import {
  authenticateRemoteSurface,
  checkRemoteSurfaceAuth,
  type RemoteSurfaceAuthPayload,
} from '../utils/remoteSurfaceAuthApi';
import { type PublicApiSecurityBootstrapResult } from '@aglit-ai/public-api-client';
import { shouldEnrollMissingRemoteIdentityProof } from '../utils/remoteSurfaceAuthPayload';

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

const REMOTE_SURFACE_AUTH_REQUEST_TIMEOUT_MS = 8000;

const readTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const withRemoteSurfaceAuthTimeout = async <T>(promise: Promise<T>, label: string): Promise<T> => {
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

const clearStaleRemoteSurfaceSessionState = resetRemoteDeviceAuth;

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
  deviceId: string | null,
  clientInstanceId: string | null
): string => `${deviceId ?? ''}:${clientInstanceId ?? ''}`;

const hasReadyMobileRuntimeBootstrap = (expectedDeviceId?: string | null): boolean => {
  if (typeof window === 'undefined' || !detectMobileEmbed()) {
    return false;
  }
  const runtime = getRemoteRuntime();
  return (
    runtime.authReady &&
    Boolean(readTrimmedString(getRemoteSessionId())) &&
    Boolean(readTrimmedString(getRemoteSessionToken())) &&
    hasMobileRemoteAuthMaterial(expectedDeviceId)
  );
};

export function useRemoteSurfaceAuthGate(
  enabled: boolean,
  routeContext?: {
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
      const expectedMobileRemoteDeviceId =
        readTrimmedString(routeContext?.deviceId) ??
        readTrimmedString(useRemoteScopeStore.getState().deviceId);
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
      if (
        authCheckInFlightRef.current &&
        hasReadyMobileRuntimeBootstrap(expectedMobileRemoteDeviceId)
      ) {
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
          hasMobileAuthMaterial: hasMobileRemoteAuthMaterial(expectedMobileRemoteDeviceId),
          expectedMobileRemoteDeviceId,
          hasExistingMobileSessionToken: Boolean(readTrimmedString(getRemoteSessionToken())),
        });
        setDebugState({
          phase: 'preflight',
          enabled,
          mobileEmbed: detectMobileEmbed(),
          hasMobileAuthMaterial: hasMobileRemoteAuthMaterial(expectedMobileRemoteDeviceId),
          expectedMobileRemoteDeviceId,
          hasExistingMobileSessionToken: Boolean(readTrimmedString(getRemoteSessionToken())),
        });

        try {
          const runtime = getRemoteRuntime();
          const existingRuntimeSessionId = readTrimmedString(getRemoteSessionId());
          const existingRuntimeSessionToken = readTrimmedString(getRemoteSessionToken());
          const mobileEmbed = detectMobileEmbed();
          const runtimeSigningReady = mobileEmbed
            ? hasMobileRemoteAuthMaterial(expectedMobileRemoteDeviceId)
            : await runtimeAPI.hasSecuritySigningKey();
          const runtimeEncryptionReady = mobileEmbed
            ? hasMobileRemoteAuthMaterial(expectedMobileRemoteDeviceId)
            : await runtimeAPI.hasSecurityEncryptionKey();
          const hasRuntimeBootstrap =
            runtime.authReady &&
            Boolean(existingRuntimeSessionId) &&
            Boolean(existingRuntimeSessionToken) &&
            runtimeSigningReady &&
            runtimeEncryptionReady;
          if (hasRuntimeBootstrap && !forceValidateMobileBootstrap) {
            setDebugState({
              phase: mobileEmbed
                ? 'ready-from-mobile-runtime-bootstrap-precheck'
                : 'ready-from-runtime-bootstrap-precheck',
              runtimeAuthReady: runtime.authReady,
              hasSessionId: true,
              hasSessionToken: true,
              mobileEmbed,
              runtimeSigningReady,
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
                runtimeSigningReady,
                runtimeEncryptionReady,
              }
            );
            setDebugState({
              phase: 'validate-runtime-bootstrap',
              runtimeAuthReady: runtime.authReady,
              hasSessionId: true,
              hasSessionToken: true,
              mobileEmbed,
              runtimeSigningReady,
              runtimeEncryptionReady,
            });
          }

          const remoteScope = useRemoteScopeStore.getState();
          const deviceId =
            readTrimmedString(routeContext?.deviceId) ?? readTrimmedString(remoteScope.deviceId);
          const clientInstanceId = getRemoteSessionClientId();
          const runCheckAuthRequest = async (includeRemoteSessionToken: boolean) => {
            const result = await withRemoteSurfaceAuthTimeout(
              checkRemoteSurfaceAuth({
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
            deviceId,
            hasExistingToken: Boolean(existingToken),
            includeRemoteSessionToken: includeInitialRemoteSessionToken,
            forceValidateMobileBootstrap,
            clientInstanceId,
          });
          let { ok, status, payload } = await runCheckAuthRequest(includeInitialRemoteSessionToken);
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

          if (ok && shouldEnrollMissingRemoteIdentityProof(payload)) {
            const fresh = await runtimeAPI.authenticateAndCommitSecurityBootstrap({
              clientInstanceId,
              logPrefix: '[useRemoteSurfaceAuthGate identity enrollment]',
              request: async authBody => {
                const result = await withRemoteSurfaceAuthTimeout(authenticateRemoteSurface({
                  deviceId, includeRemoteSessionToken: false, body: { ...authBody },
                }), 'Remote identity enrollment');
                return result.ok && result.payload?.authenticated === true ? result.payload : null;
              },
            });
            if (!fresh) throw new Error('Remote identity enrollment did not complete');
            payload = fresh.payload as RemoteSurfaceAuthPayload;
          }

          if (ok && payload?.authenticated === true) {
            setDebugState({
              phase: 'bootstrap:start',
              payload,
            });
            const bootstrapResult = await runtimeAPI.applySecurityBootstrapPayload(payload, {
              logPrefix: '[useRemoteSurfaceAuthGate]',
            });
            const hasBootstrapMaterial = Boolean(
              bootstrapResult.sessionId && bootstrapResult.sessionToken
            );
            const [signingReady, encryptionReady] = await Promise.all([
              runtimeAPI.hasSecuritySigningKey().catch(() => false),
              runtimeAPI.hasSecurityEncryptionKey().catch(() => false),
            ]);
            console.log('[useRemoteSurfaceAuthGate] authenticate ok', {
              hasSessionId: bootstrapResult.sessionId !== null,
              hasSessionToken: bootstrapResult.sessionToken !== null,
              hasBootstrapMaterial,
              signingReady,
              encryptionReady,
              mobileEmbed,
            });
            setDebugState({
              phase: 'bootstrap:done',
              bootstrapResult,
              hasBootstrapMaterial,
              signingReady,
              encryptionReady,
              mobileEmbed,
            });

            if (
              mobileEmbed &&
              !forceValidateMobileBootstrap &&
              !hasBootstrapMaterial &&
              existingRuntimeSessionId &&
              existingRuntimeSessionToken &&
              runtimeSigningReady &&
              runtimeEncryptionReady &&
              hasMobileRemoteAuthMaterial(expectedMobileRemoteDeviceId)
            ) {
              setDebugState({
                phase: 'ready-from-mobile-runtime-bootstrap',
                hasSessionId: true,
                hasSessionToken: true,
                runtimeSigningReady,
                runtimeEncryptionReady,
              });
              setStatus('ready');
              setRequiresEmail(false);
              return true;
            }

            if (mobileEmbed) {
              const mobileEncryptionKeyInfo = await runtimeAPI
                .getSecurityEncryptionKeyInfo()
                .catch((error: unknown) => {
                  console.warn(
                    '[useRemoteSurfaceAuthGate] Failed to read mobile encryption key info:',
                    error
                  );
                  return null;
                });

              if (mobileEncryptionKeyInfo?.publicKeyBase64) {
                setDebugState({
                  phase: 'mobile-authenticate:start',
                  deviceId,
                  hasEncryptionPublicKey: true,
                });
                const authenticateResult = await withRemoteSurfaceAuthTimeout(
                  authenticateRemoteSurface({
                    deviceId,
                    includeRemoteSessionToken: false,
                    body: {
                      clientInstanceId,
                      encryptionPublicKey: mobileEncryptionKeyInfo.publicKeyBase64,
                      encryptionKeyAlgorithm: 'ECDH-P256',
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
                  const authenticatedBootstrap = await runtimeAPI.applySecurityBootstrapPayload(
                    authenticatePayload,
                    {
                      logPrefix: '[useRemoteSurfaceAuthGate]',
                    }
                  );
                  const nextEncryptionReady = await runtimeAPI.hasSecurityEncryptionKey();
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
              const localEncryptionInfo = await runtimeAPI
                .getSecurityEncryptionKeyInfo()
                .catch((error: unknown) => {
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
                await runtimeAPI.clearSecurityEncryptionKey().catch((error: unknown) => {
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
              signingReady &&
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
              const setupKey = buildRemoteSurfaceSetupKey(deviceId, clientInstanceId);
              const existingSetup = remoteSurfaceSessionSetupInFlight.get(setupKey);
              if (existingSetup) {
                setDebugState({
                  phase: 'authenticate:wait-for-existing-setup',
                  setupKey,
                });
                await existingSetup.catch((error: unknown) => {
                  console.warn('[useRemoteSurfaceAuthGate] Existing auth setup failed:', error);
                });
                ({ ok, status, payload } = await runCheckAuthRequest(true));
                if (ok && payload?.authenticated === true) {
                  const retryBootstrap = await runtimeAPI.applySecurityBootstrapPayload(payload, {
                    logPrefix: '[useRemoteSurfaceAuthGate]',
                  });
                  const retryHasBootstrapMaterial = Boolean(
                    retryBootstrap.sessionId && retryBootstrap.sessionToken
                  );
                  const [retrySigningReady, retryEncryptionReady] = await Promise.all([
                    runtimeAPI.hasSecuritySigningKey().catch(() => false),
                    runtimeAPI.hasSecurityEncryptionKey().catch(() => false),
                  ]);
                  if (retryHasBootstrapMaterial && retrySigningReady && retryEncryptionReady) {
                    setDebugState({
                      phase: 'ready-after-existing-setup',
                      retryBootstrap,
                      retrySigningReady,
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
                  phase: 'authenticate:start',
                });
                const result = await runtimeAPI.authenticateAndCommitSecurityBootstrap({
                  clientInstanceId,
                  logPrefix: '[useRemoteSurfaceAuthGate]',
                  request: async authBody => {
                    const authenticateResult = await authenticateRemoteSurface({
                      deviceId,
                      body: {
                        ...authBody,
                        ...(deviceId ? { deviceId } : {}),
                      },
                    });
                    setDebugState({
                      phase: 'authenticate:done',
                      authenticateOk: authenticateResult.ok,
                      authenticateStatus: authenticateResult.status,
                      authenticatePayload: authenticateResult.payload,
                    });
                    return authenticateResult.ok &&
                      authenticateResult.payload?.authenticated === true
                      ? authenticateResult.payload
                      : null;
                  },
                });
                const authenticatePayload = result?.payload ?? null;
                setDebugState({
                  phase: 'authenticate:done',
                  authenticateOk: Boolean(result),
                  authenticateStatus: result ? 200 : null,
                  authenticatePayload,
                });

                if (authenticatePayload?.authenticated === true) {
                  setDebugState({
                    phase: 'authenticate-bootstrap:start',
                  });
                  const authenticatedBootstrap = result?.bootstrap ?? null;
                  if (!authenticatedBootstrap) {
                    return {
                      ready: false,
                      payload: authenticatePayload as RemoteSurfaceAuthPayload,
                      debug: { phase: 'error:missing-authenticated-key-material' },
                    };
                  }
                  const storedEncryptionInfo = await runtimeAPI
                    .getSecurityEncryptionKeyInfo()
                    .catch((error: unknown) => {
                      console.warn(
                        '[useRemoteSurfaceAuthGate] Failed to verify stored encryption keypair:',
                        error
                      );
                      return null;
                    });
                  const storedEncryptionMatches = storedEncryptionInfo?.hasServerKey === true;
                  const storedSigningReady = await runtimeAPI
                    .hasSecuritySigningKey()
                    .catch((error: unknown) => {
                      console.warn(
                        '[useRemoteSurfaceAuthGate] Failed to verify stored signing keypair:',
                        error
                      );
                      return false;
                    });

                  const completedBootstrap =
                    authenticatedBootstrap as PublicApiSecurityBootstrapResult | null;
                  if (
                    Boolean(completedBootstrap?.sessionId) &&
                    Boolean(completedBootstrap?.sessionToken) &&
                    storedSigningReady &&
                    storedEncryptionMatches
                  ) {
                    return {
                      ready: true,
                      payload: authenticatePayload as RemoteSurfaceAuthPayload,
                      debug: {
                        phase: 'ready-from-authenticate',
                        authenticatedBootstrap: completedBootstrap,
                        storedSigningReady,
                        storedEncryptionMatches,
                      },
                    };
                  }
                }

                return {
                  ready: false,
                  payload: authenticatePayload as RemoteSurfaceAuthPayload | null,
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
          // Only trust the server's explicit requiresTwoFactor flag for the 2FA challenge UI.
          // Setup reasons (no_encryption_key, invalid_session, e2e_decrypt_failed etc.)
          // indicate binding/encryption key issues and are handled by repairRemoteSessionAuth
          // + ensureFresh in RuntimeAPI (and the crypto layer). We do NOT force the two-factor
          // page for them, especially for managed devices where server-side 2FA is disabled.
          const serverRequiresTwoFactor = payload?.requiresTwoFactor === true;
          const requiresTwoFactor = serverRequiresTwoFactor;

          console.log('[useRemoteSurfaceAuthGate] authenticate not ready', {
            status,
            reason,
            requiresTwoFactor,
            serverRequiresTwoFactor,
            isSetupReason: reason !== null && isRemoteSessionSetupRequiredReason(reason),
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
    [enabled, routeContext?.deviceId]
  );

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || !detectMobileEmbed()) {
      return;
    }

    const handleMobileRuntimeUpdated = () => {
      const expectedMobileRemoteDeviceId =
        readTrimmedString(routeContext?.deviceId) ??
        readTrimmedString(useRemoteScopeStore.getState().deviceId);
      if (hasReadyMobileRuntimeBootstrap(expectedMobileRemoteDeviceId)) {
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
        void runtimeAPI
          .clearSecurityEncryptionKey()
          .catch((error: unknown) => {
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
