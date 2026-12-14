import { PUBLIC_SESSION_ID_STORAGE_KEY } from '../config/mobileStorageKeys';
import { requestMobileBootstrapSessionTransfer, requestMobileBootstrapPublicSession as probeBootstrapPublicSession } from './mobileBootstrapSessionTransfer';
import { mobileDeviceIdentityStorageKey } from '../utils/mobileDeviceIdentity';
import { publicMobileSigningMaterial, publicMobileEncryptionMaterial } from '../utils/mobileWebViewSecurity';
import { AppState, Platform } from 'react-native';
import { useCallback, useEffect, useRef } from 'react';

import * as SecureStore from 'expo-secure-store';
import { createMobilePublicApiClient } from '../lib/publicApiClient';
import { injectSafeMobileJavaScript } from '../utils/mobileInjectedJavaScript';
import { injectMobileWebViewBridgeRepair } from '../utils/mobileWebViewBridgeRepair';
import { buildMobileWebViewAppStateScript } from '../utils/mobileWebViewDocumentBridge';
import { readMobileBootstrapStorage, readVerifiedStoredRemoteSessions } from './mobileBootstrapStorage';
import { markMobileStartup } from '../utils/mobileStartupTrace';
import {
  generateECDHKeyPair,
  generateEd25519KeyPair,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { deriveECDHPublicKeyBase64 } from '../utils/mobileSessionCrypto';

const resolveMountedTargetDeviceId = (
  target: { deviceId?: unknown } | null | undefined,
  fallbackDeviceId: string | null | undefined
): string | null => {
  if (typeof target?.deviceId === 'string' && target.deviceId.trim().length > 0) {
    return target.deviceId.trim();
  }
  return typeof fallbackDeviceId === 'string' && fallbackDeviceId.trim().length > 0
    ? fallbackDeviceId.trim()
    : null;
};

const normalizeStoredEncryptionKeys = (
  value: unknown,
  serverPublicKeyFallback: string | null
): {
  privateKeyBase64: string;
  publicKeyBase64: string;
  serverPublicKeyBase64?: string;
} | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as {
    privateKeyBase64?: unknown;
    publicKeyBase64?: unknown;
    serverPublicKeyBase64?: unknown;
  };
  const privateKeyBase64 =
    typeof record.privateKeyBase64 === 'string' && record.privateKeyBase64.trim().length > 0
      ? record.privateKeyBase64.trim()
      : null;
  if (!privateKeyBase64) {
    return null;
  }
  // Only the session map restored against a verified device pin may restore a server key.
  const serverPublicKeyBase64 = serverPublicKeyFallback ?? undefined;
  const publicKeyBase64 =
    typeof record.publicKeyBase64 === 'string' && record.publicKeyBase64.trim().length > 0
      ? record.publicKeyBase64.trim()
      : deriveECDHPublicKeyBase64(privateKeyBase64);
  return {
    privateKeyBase64,
    publicKeyBase64,
    serverPublicKeyBase64,
  };
};

const buildStoredPublicSessionHeaders = (
  sessionId: string | null | undefined,
  csrfToken: string | null | undefined
): Record<string, string> => {
  const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!normalizedSessionId) {
    return {};
  }

  const normalizedCsrfToken = typeof csrfToken === 'string' ? csrfToken.trim() : '';
  const cookieParts = [
    `aglit_session_id=${encodeURIComponent(normalizedSessionId)}`,
    `aglit_public_chat_session=${encodeURIComponent(normalizedSessionId)}`,
  ];
  if (normalizedCsrfToken) {
    cookieParts.push(`aglit_csrf_token=${encodeURIComponent(normalizedCsrfToken)}`);
  }

  return {
    Cookie: cookieParts.join('; '),
    'x-aglit-public-chat-session': normalizedSessionId,
    ...(normalizedCsrfToken ? { 'X-AGLIT-CSRF': normalizedCsrfToken } : {}),
  };
};

export const resolvePublicAuthInactiveSessionState = (
  preserveChatSurface: boolean | undefined
): { hasSession: boolean; requiresPublicLogin: true } => ({
  hasSession: Boolean(preserveChatSurface),
  requiresPublicLogin: true,
});

export function useMobileBootstrapAndWebViewRuntime(props: any) {
  const {
    mountedChatTarget,
    userEmail,
    accessTokenVersion,
    chatWebViewRef,
    accessTokenRef,
    publicSessionIdRef,
    remoteSessionIdRef,
    remoteSessionTokenRef,
    clientInstanceIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    hadValidSessionRef,
    remoteSessionByDeviceRef,
    activeRemoteDeviceIdRef,
    oauthProviderRef,
    refreshTokenRef,
    refreshInFlightRef,
    webViewAuthVersionRef,
    webViewUserEmailRef,
    sharedKeychainModule,
    inferSigningAlgorithm,
    deriveAESKey,
    generateNonce,
    clearRefreshTimer,
    refreshAccessToken,
    setUserEmail,
    setRemoteSessionByDevice,
    setActiveRemoteDeviceId,
    setHasSession,
    setIsPublicLoginRequired,
    setAuthError,
    setIsRestoringSession,
    setRemoteAuthBootstrapReady,
    setAccessTokenVersion,
    setAppLifecycleState,
    setChatReady,
    setWebViewReloadKey,
    closeChatModal,
    refreshTokenStorageKey,
    userEmailStorageKey,
    oauthProviderStorageKey,
    csrfTokenStorageKey,
    remoteSessionTokenStorageKey,
    remoteSessionIdStorageKey,
    remoteSessionMapStorageKey,
    activeRemoteDeviceStorageKey,
    clientInstanceStorageKey,
    signingKeysStorageKey,
    encryptionKeysStorageKey,
    csrfTokenRef,
    apiBaseUrl,
  } = props;
  const didBootstrapRef = useRef(false);
  const syncMountedWebViewBridgeStateRef = useRef<(reason: string) => boolean>(() => false);

  const markPublicAuthInactive = useCallback(
    (reason: string, options?: { preserveChatSurface?: boolean }) => {
      setAuthError(null);
      setIsRestoringSession(false);
      if (options?.preserveChatSurface) {
        console.info(
          '[auth] Public auth inactive; remote material restored but public login is required',
          {
            reason,
          }
        );
      }
      const inactiveState = resolvePublicAuthInactiveSessionState(options?.preserveChatSurface);
      setHasSession(inactiveState.hasSession);
      setIsPublicLoginRequired(inactiveState.requiresPublicLogin);
      if (!options?.preserveChatSurface) {
        setChatReady(false);
        if (typeof closeChatModal === 'function') {
          closeChatModal();
        }
        injectMobileWebViewBridgeRepair(chatWebViewRef, 'public-auth-inactive');
        console.info('[auth] Public auth inactive; cleared stale mobile chat surface', { reason });
      }
    },
    [
      closeChatModal,
      chatWebViewRef,
      setAuthError,
      setChatReady,
      setHasSession,
      setIsPublicLoginRequired,
      setIsRestoringSession,
      setWebViewReloadKey,
    ]
  );

  const hasCurrentPublicAuthMaterial = useCallback(
    (): boolean =>
      Boolean(
        refreshTokenRef.current ||
        (publicSessionIdRef.current && publicSessionIdRef.current.trim().length > 0)
      ),
    [publicSessionIdRef, refreshTokenRef]
  );

  const markBootstrapPublicAuthInactive = useCallback(
    (reason: string, options?: { preserveChatSurface?: boolean }) => {
      if (hasCurrentPublicAuthMaterial()) {
        console.warn('[auth] Ignoring stale bootstrap public-auth inactive result', { reason });
        setAuthError(null);
        setIsRestoringSession(false);
        return;
      }
      markPublicAuthInactive(reason, options);
    },
    [hasCurrentPublicAuthMaterial, markPublicAuthInactive, setAuthError, setIsRestoringSession]
  );

  const syncMountedWebViewBridgeState = useCallback(
    (reason: string): boolean => {
      if (!mountedChatTarget || !chatWebViewRef.current?.injectJavaScript) {
        return false;
      }

      const accessToken = accessTokenRef.current || '';
      const publicSessionId = publicSessionIdRef.current || '';
      const csrfToken = csrfTokenRef.current || '';
      const normalizedEmail = userEmail ? userEmail.trim().toLowerCase() : '';
      const signingKeys = signingKeysRef.current;
      const normalizedSigningKeys =
        signingKeys && signingKeys.publicKeyBase64
          ? {
              ...publicMobileSigningMaterial(signingKeys),
              algorithm:
                signingKeys.algorithm ?? inferSigningAlgorithm(signingKeys.publicKeyBase64),
            }
          : null;
      const targetDeviceId = resolveMountedTargetDeviceId(
        mountedChatTarget,
        activeRemoteDeviceIdRef.current
      );
      const targetRemoteSession = targetDeviceId
        ? remoteSessionByDeviceRef.current[targetDeviceId]
        : null;
      const targetRemoteSessionId =
        typeof targetRemoteSession?.sessionId === 'string' &&
        targetRemoteSession.sessionId.trim().length > 0
          ? targetRemoteSession.sessionId.trim()
          : null;
      const targetRemoteSessionToken =
        typeof targetRemoteSession?.sessionToken === 'string' &&
        targetRemoteSession.sessionToken.trim().length > 0
          ? targetRemoteSession.sessionToken.trim()
          : null;
      const targetServerPublicKey =
        typeof targetRemoteSession?.serverPublicKey === 'string' &&
        targetRemoteSession.serverPublicKey.trim().length > 0
          ? targetRemoteSession.serverPublicKey.trim()
          : null;
      const encryptionKeys =
        encryptionKeysRef.current && targetServerPublicKey
          ? {
              ...encryptionKeysRef.current,
              serverPublicKeyBase64: targetServerPublicKey,
            }
          : encryptionKeysRef.current;
      const mobileAppState = AppState.currentState;
      const runtimeUpdateScript = `
(function () {
  try {
    var accessToken = ${JSON.stringify(accessToken)};
    if (accessToken && accessToken.length > 0) {
      var rawAccessToken = accessToken.startsWith('Bearer ') ? accessToken.slice(7) : accessToken;
      window.__AGLIT_REMOTE_USER_TOKEN__ = rawAccessToken;
      document.cookie =
        'aglit_access_token=' + encodeURIComponent(rawAccessToken) + '; path=/; SameSite=Lax';
    }
    var publicSessionId = ${JSON.stringify(publicSessionId)};
    if (publicSessionId && publicSessionId.length > 0) {
      document.cookie =
        'aglit_session_id=' + encodeURIComponent(publicSessionId) + '; path=/; SameSite=Lax';
      document.cookie =
        'aglit_public_chat_session=' + encodeURIComponent(publicSessionId) + '; path=/; SameSite=Lax';
    }
    var csrfToken = ${JSON.stringify(csrfToken)};
    if (csrfToken && csrfToken.length > 0) {
      document.cookie =
        'aglit_csrf_token=' + encodeURIComponent(csrfToken) + '; path=/; SameSite=Lax';
    }
    var userEmail = ${JSON.stringify(normalizedEmail)};
    if (userEmail && userEmail.length > 0) {
      window.__AGLIT_REMOTE_USER_EMAIL__ = userEmail;
      try {
        window.localStorage.setItem('aglit.remoteUser.email', userEmail);
      } catch (error) {
      }
    }
    var remoteSessionId = ${JSON.stringify(targetRemoteSessionId ?? remoteSessionIdRef.current)};
    if (remoteSessionId) {
      window.__AGLIT_RESTORED_REMOTE_SESSION_ID__ = remoteSessionId;
    }
    var remoteSessionToken = ${JSON.stringify(
      targetRemoteSessionToken ?? remoteSessionTokenRef.current
    )};
    if (remoteSessionToken) {
      window.__AGLIT_REMOTE_SESSION_TOKEN__ = remoteSessionToken;
      if (window.__REMOTE_RUNTIME__ && typeof window.__REMOTE_RUNTIME__ === 'object') {
        window.__REMOTE_RUNTIME__.authReady = true;
      }
    }
    var remoteClientId = ${JSON.stringify(clientInstanceIdRef.current)};
    if (remoteClientId) {
      window.__AGLIT_REMOTE_CLIENT_ID__ = remoteClientId;
    }
    var signingKeys = ${JSON.stringify(normalizedSigningKeys)};
    if (signingKeys) {
      window.__AGLIT_RESTORED_SIGNING_KEYS__ = signingKeys;
    }
    window.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = ${JSON.stringify(publicMobileEncryptionMaterial(encryptionKeys))};
    ${buildMobileWebViewAppStateScript(mobileAppState, reason)}
    if (typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent('aglitMobileBridgeRuntimeUpdated', {
          detail: { reason: ${JSON.stringify(reason)} },
        })
      );
    }
  } catch (error) {
    console.warn('aglit-mobile-runtime-sync-error', error);
  }
})();
true;
      `;

      return injectSafeMobileJavaScript(
        chatWebViewRef.current,
        `bridge-runtime-sync:${reason}`,
        runtimeUpdateScript
      );
    },
    [
      accessTokenRef,
      activeRemoteDeviceIdRef,
      chatWebViewRef,
      clientInstanceIdRef,
      derivedAesKeyRef,
      encryptionKeysRef,
      inferSigningAlgorithm,
      mountedChatTarget,
      publicSessionIdRef,
      remoteSessionByDeviceRef,
      remoteSessionIdRef,
      remoteSessionTokenRef,
      signingKeysRef,
      csrfTokenRef,
      userEmail,
    ]
  );

  const syncMountedWebViewAppState = useCallback(
    (nextState: string, reason: string): boolean => {
      if (!mountedChatTarget || !chatWebViewRef.current?.injectJavaScript) {
        return false;
      }

      return injectSafeMobileJavaScript(
        chatWebViewRef.current,
        `app-state-sync:${reason}`,
        buildMobileWebViewAppStateScript(nextState, reason)
      );
    },
    [chatWebViewRef, mountedChatTarget]
  );

  useEffect(() => {
    syncMountedWebViewBridgeStateRef.current = syncMountedWebViewBridgeState;
  }, [syncMountedWebViewBridgeState]);

  useEffect(() => {
    if (!mountedChatTarget) {
      return;
    }
    if (!accessTokenRef.current) {
      return;
    }
    if (webViewAuthVersionRef.current === accessTokenVersion) {
      return;
    }
    webViewAuthVersionRef.current = accessTokenVersion;
    if (!syncMountedWebViewBridgeState('access-token-updated')) {
      injectMobileWebViewBridgeRepair(chatWebViewRef, 'access-token-updated');
    }
  }, [
    accessTokenRef,
    accessTokenVersion,
    chatWebViewRef,
    mountedChatTarget,
    syncMountedWebViewBridgeState,
    webViewAuthVersionRef,
  ]);

  useEffect(() => {
    if (!mountedChatTarget) {
      return;
    }
    const normalizedEmail = userEmail ? userEmail.trim().toLowerCase() : null;
    if (!normalizedEmail) {
      return;
    }
    if (webViewUserEmailRef.current === normalizedEmail) {
      return;
    }
    webViewUserEmailRef.current = normalizedEmail;
    if (!syncMountedWebViewBridgeState('user-email-updated')) {
      injectMobileWebViewBridgeRepair(chatWebViewRef, 'user-email-updated');
    }
  }, [
    chatWebViewRef,
    mountedChatTarget,
    syncMountedWebViewBridgeState,
    userEmail,
    webViewUserEmailRef,
  ]);

  useEffect(() => {
    if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
      return undefined;
    }

    const subscription = AppState.addEventListener('change', nextState => {
      setAppLifecycleState(nextState);
      void syncMountedWebViewAppState(nextState, 'app-state-change');
    });

    return () => subscription.remove();
  }, [setAppLifecycleState, syncMountedWebViewAppState]);

  useEffect(() => {
    if (didBootstrapRef.current) {
      return () => {
        clearRefreshTimer();
      };
    }
    didBootstrapRef.current = true;

    const bootstrap = async () => {
      const bootstrapStartedAt = Date.now();
      try {
        const storage = readMobileBootstrapStorage(
          {
            refreshToken: refreshTokenStorageKey,
            userEmail: userEmailStorageKey,
            oauthProvider: oauthProviderStorageKey,
            publicSessionId: PUBLIC_SESSION_ID_STORAGE_KEY,
            csrfToken: csrfTokenStorageKey,
            remoteSessionMap: remoteSessionMapStorageKey,
            activeRemoteDevice: activeRemoteDeviceStorageKey,
            clientInstance: clientInstanceStorageKey,
            signingKeys: signingKeysStorageKey,
            encryptionKeys: encryptionKeysStorageKey,
          },
          SecureStore.getItemAsync
        );
        const startStoredSessionProbe = (sessionId: string, csrfToken: string | null) => {
          const client = createMobilePublicApiClient(apiBaseUrl);
          const headers = buildStoredPublicSessionHeaders(sessionId, csrfToken);
          console.info('[bootstrap] public session probe started', { elapsedMs: Date.now() - bootstrapStartedAt });
          const pending = probeBootstrapPublicSession(client, { headers, credentials: 'omit' })
            .then(result => result, error => ({ error }));
          return { client, headers, pending, sessionId, csrfToken };
        };
        // The probe can run while the keychain reads the remaining values.
        // Credentials are still published through the existing bootstrap path.
        const earlyProbe = storage.publicSession.then(({ storedPublicSessionId, storedCsrfToken }) => {
          const sessionId = publicSessionIdRef.current || storedPublicSessionId?.trim();
          return sessionId
            ? startStoredSessionProbe(sessionId, csrfTokenRef.current || storedCsrfToken)
            : null;
        }).catch(() => null);
        const [{ storedPublicSessionId, storedCsrfToken }, {
          storedRefreshToken,
          storedEmail,
          storedProvider,
          storedSessionMap,
          storedActiveDeviceId,
          storedClientInstanceId,
          storedSigningKeys,
          storedEncryptionKeys,
        }] = await Promise.all([storage.publicSession, storage.remaining]);
        markMobileStartup('native-keychain-restored', { phaseMs: Date.now() - bootstrapStartedAt });
        console.info('[bootstrap] secure storage restored', {
          durationMs: Date.now() - bootstrapStartedAt,
          readCount: 10,
          concurrency: 'parallel',
        });

        if (storedEmail && !userEmail) {
          setUserEmail(storedEmail);
        }
        if (
          storedProvider === 'google' ||
          storedProvider === 'apple' ||
          storedProvider === 'facebook' ||
          storedProvider === 'x' ||
          storedProvider === 'email'
        ) {
          oauthProviderRef.current = storedProvider;
        }
        let restoredPublicAuthMaterial = false;
        if (storedCsrfToken && !csrfTokenRef.current) {
          csrfTokenRef.current = storedCsrfToken;
          restoredPublicAuthMaterial = true;
        }
        if (
          storedPublicSessionId &&
          storedPublicSessionId.trim().length > 0 &&
          !publicSessionIdRef.current
        ) {
          publicSessionIdRef.current = storedPublicSessionId.trim();
          restoredPublicAuthMaterial = true;
        }
        if (restoredPublicAuthMaterial) {
          setAccessTokenVersion((version: number) => version + 1);
        }
        if (storedSessionMap) {
          try {
            const parsed = JSON.parse(storedSessionMap);
            if (parsed && typeof parsed === 'object') {
              const accountId = (userEmail || storedEmail || '').trim().toLowerCase();
              const pinRestoreStartedAt = Date.now();
              const restored = await readVerifiedStoredRemoteSessions(parsed, accountId,
                deviceId => SecureStore.getItemAsync(mobileDeviceIdentityStorageKey(accountId, deviceId)));
              remoteSessionByDeviceRef.current = restored.sessions;
              setRemoteSessionByDevice(restored.sessions);
              markMobileStartup('native-device-trust-restored', { phaseMs: Date.now() - pinRestoreStartedAt });
              console.info('[bootstrap] device trust restored', {
                durationMs: Date.now() - pinRestoreStartedAt,
                readCount: restored.readCount,
                maximumConcurrency: 4,
              });
            }
          } catch (parseError) {
            console.warn('[auth] Failed to parse stored remote session map:', parseError);
          }
        }

        const normalizedStoredActiveDeviceId =
          storedActiveDeviceId && storedActiveDeviceId.trim().length > 0
            ? storedActiveDeviceId.trim()
            : null;
        if (normalizedStoredActiveDeviceId && normalizedStoredActiveDeviceId !== 'legacy') {
          activeRemoteDeviceIdRef.current = normalizedStoredActiveDeviceId;
          setActiveRemoteDeviceId(activeRemoteDeviceIdRef.current);
        }
        const activeSession =
          activeRemoteDeviceIdRef.current &&
          remoteSessionByDeviceRef.current[activeRemoteDeviceIdRef.current]
            ? remoteSessionByDeviceRef.current[activeRemoteDeviceIdRef.current]
            : null;
        const activeServerPublicKey =
          activeSession?.serverPublicKey && typeof activeSession.serverPublicKey === 'string'
            ? activeSession.serverPublicKey
            : null;

        if (activeSession?.sessionToken && activeSession.sessionId) {
          remoteSessionTokenRef.current = activeSession.sessionToken;
          remoteSessionIdRef.current = activeSession.sessionId;
          if (
            !syncMountedWebViewBridgeStateRef.current('bootstrap-restore-active-remote-session')
          ) {
            injectMobileWebViewBridgeRepair(
              chatWebViewRef,
              'bootstrap-restore-active-remote-session'
            );
          }
        } else {
          remoteSessionTokenRef.current = null;
          remoteSessionIdRef.current = null;
          derivedAesKeyRef.current = null;
        }
        if (storedClientInstanceId && storedClientInstanceId.trim().length > 0) {
          clientInstanceIdRef.current = storedClientInstanceId.trim();
        } else if (!clientInstanceIdRef.current) {
          const newClientId = generateNonce();
          clientInstanceIdRef.current = newClientId;
          void SecureStore.setItemAsync(clientInstanceStorageKey, newClientId).catch(() => {});
        }

        if (storedSigningKeys) {
          try {
            const parsed = JSON.parse(storedSigningKeys);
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
              console.log('[auth] Restored device signing keys from storage');
              if (!syncMountedWebViewBridgeStateRef.current('bootstrap-restore-signing-keys')) {
                injectMobileWebViewBridgeRepair(chatWebViewRef, 'bootstrap-restore-signing-keys');
              }
            }
          } catch (parseError) {
            console.warn('[auth] Failed to parse stored signing keys:', parseError);
          }
        }

        if (storedEncryptionKeys) {
          try {
            const parsed = JSON.parse(storedEncryptionKeys);
            const normalizedEncryptionKeys = normalizeStoredEncryptionKeys(
              parsed,
              activeServerPublicKey
            );
            if (normalizedEncryptionKeys) {
              encryptionKeysRef.current = normalizedEncryptionKeys;
              derivedAesKeyRef.current = normalizedEncryptionKeys.serverPublicKeyBase64 ? deriveAESKey(
                normalizedEncryptionKeys.privateKeyBase64,
                normalizedEncryptionKeys.serverPublicKeyBase64
              ) : null;
              console.log('[auth] Restored device encryption keys from storage');
              hadValidSessionRef.current = true;
              if (
                parsed.publicKeyBase64 !== normalizedEncryptionKeys.publicKeyBase64 ||
                parsed.serverPublicKeyBase64 !== normalizedEncryptionKeys.serverPublicKeyBase64
              ) {
                void SecureStore.setItemAsync(
                  encryptionKeysStorageKey,
                  JSON.stringify(normalizedEncryptionKeys)
                ).catch(() => {});
              }

              if (!syncMountedWebViewBridgeStateRef.current('bootstrap-restore-encryption-keys')) {
                injectMobileWebViewBridgeRepair(
                  chatWebViewRef,
                  'bootstrap-restore-encryption-keys'
                );
              }
            }
          } catch (parseError) {
            console.warn('[auth] Failed to parse stored encryption keys:', parseError);
          }
        }
        if (
          !encryptionKeysRef.current?.privateKeyBase64 &&
          sharedKeychainModule &&
          activeServerPublicKey
        ) {
          try {
            const sharedPrivateKeyBase64 = await sharedKeychainModule.getEncryptionKey();
            if (sharedPrivateKeyBase64 && sharedPrivateKeyBase64.trim().length > 0) {
              encryptionKeysRef.current = {
                privateKeyBase64: sharedPrivateKeyBase64.trim(),
                publicKeyBase64: deriveECDHPublicKeyBase64(sharedPrivateKeyBase64.trim()),
                serverPublicKeyBase64: activeServerPublicKey,
              };
              derivedAesKeyRef.current = deriveAESKey(
                sharedPrivateKeyBase64.trim(),
                activeServerPublicKey
              );
              console.log('[auth] Restored device encryption key from shared keychain');
              if (
                !syncMountedWebViewBridgeStateRef.current('bootstrap-restore-shared-encryption-key')
              ) {
                injectMobileWebViewBridgeRepair(
                  chatWebViewRef,
                  'bootstrap-restore-shared-encryption-key'
                );
              }
            }
          } catch (sharedKeyError) {
            console.warn(
              '[auth] Failed to restore device encryption key from shared keychain:',
              sharedKeyError
            );
          }
        }
        if (
          activeServerPublicKey &&
          encryptionKeysRef.current?.privateKeyBase64 &&
          encryptionKeysRef.current.serverPublicKeyBase64 !== activeServerPublicKey
        ) {
          encryptionKeysRef.current = {
            ...encryptionKeysRef.current,
            serverPublicKeyBase64: activeServerPublicKey,
          };
          derivedAesKeyRef.current = deriveAESKey(
            encryptionKeysRef.current.privateKeyBase64,
            activeServerPublicKey
          );
          void SecureStore.setItemAsync(
            encryptionKeysStorageKey,
            JSON.stringify(encryptionKeysRef.current)
          ).catch(() => {});
          if (!syncMountedWebViewBridgeStateRef.current('bootstrap-refresh-server-public-key')) {
            injectMobileWebViewBridgeRepair(chatWebViewRef, 'bootstrap-refresh-server-public-key');
          }
        }
        if (
          remoteSessionTokenRef.current &&
          (!encryptionKeysRef.current?.serverPublicKeyBase64 || !derivedAesKeyRef.current)
        ) {
          const activeDeviceId = activeRemoteDeviceIdRef.current;
          if (activeDeviceId && remoteSessionByDeviceRef.current[activeDeviceId]) {
            const nextMap = { ...remoteSessionByDeviceRef.current };
            delete nextMap[activeDeviceId];
            remoteSessionByDeviceRef.current = nextMap;
            setRemoteSessionByDevice(nextMap);
            if (Object.keys(nextMap).length > 0) {
              void SecureStore.setItemAsync(
                remoteSessionMapStorageKey,
                JSON.stringify(nextMap)
              ).catch(() => {});
            } else {
              void SecureStore.deleteItemAsync(remoteSessionMapStorageKey).catch(() => {});
            }
          }
          remoteSessionTokenRef.current = null;
          remoteSessionIdRef.current = null;
          void SecureStore.deleteItemAsync(remoteSessionTokenStorageKey).catch(() => {});
          void SecureStore.deleteItemAsync(remoteSessionIdStorageKey).catch(() => {});
          console.warn(
            '[auth] Cleared unusable remote session restored without ECDH server material'
          );
        }
        // Generate and persist client keys in the native process before the WebView can bootstrap.
        // A first-time pairing has no server key yet; that is learned only from a pinned signed proof.
        const keyPersistence: Promise<void>[] = [];
        if (!signingKeysRef.current?.privateKeyBase64) {
          signingKeysRef.current = { ...generateEd25519KeyPair(), algorithm: 'Ed25519' };
          keyPersistence.push(SecureStore.setItemAsync(signingKeysStorageKey, JSON.stringify(signingKeysRef.current)));
        }
        if (!encryptionKeysRef.current?.privateKeyBase64) {
          encryptionKeysRef.current = generateECDHKeyPair();
          keyPersistence.push(SecureStore.setItemAsync(encryptionKeysStorageKey, JSON.stringify(encryptionKeysRef.current)));
        }
        await Promise.all(keyPersistence);
        const recoverCookieBackedSessionTransfer = async (
          publicApiClient: ReturnType<typeof createMobilePublicApiClient>,
          headers: Record<string, string> = {}
        ): Promise<boolean> => {
          const transfer = await requestMobileBootstrapSessionTransfer(publicApiClient, headers)
            .catch(error => {
              const status = (error as { status?: unknown } | null)?.status;
              const message =
                error instanceof Error ? error.message : typeof error === 'string' ? error : '';
              const isExpectedMissingAuth =
                status === 401 && message.toLowerCase().includes('missing authentication');
              if (isExpectedMissingAuth) {
                console.log('[auth] No cookie-backed session transfer available');
              } else {
                console.warn('[auth] Failed to recover cookie-backed session transfer:', error);
              }
              return null;
            });
          if (!transfer || typeof transfer !== 'object') {
            return false;
          }
          const payload = transfer as {
            sessionId?: unknown;
            csrfToken?: unknown;
            accessToken?: unknown;
            refreshToken?: unknown;
            accessTokenExpiresAt?: unknown;
          };
          if (
            typeof payload.sessionId !== 'string' ||
            payload.sessionId.trim().length === 0 ||
            typeof payload.csrfToken !== 'string' ||
            payload.csrfToken.trim().length === 0
          ) {
            return false;
          }
          const sessionId = payload.sessionId.trim();
          const csrfToken = payload.csrfToken.trim();
          publicSessionIdRef.current = sessionId;
          csrfTokenRef.current = csrfToken;
          await SecureStore.setItemAsync(PUBLIC_SESSION_ID_STORAGE_KEY, sessionId);
          await SecureStore.setItemAsync(csrfTokenStorageKey, csrfToken);
          if (typeof payload.accessToken === 'string' && payload.accessToken.trim().length > 0) {
            accessTokenRef.current = payload.accessToken.trim();
          }
          if (typeof payload.refreshToken === 'string' && payload.refreshToken.trim().length > 0) {
            refreshTokenRef.current = payload.refreshToken.trim();
            await SecureStore.setItemAsync(refreshTokenStorageKey, payload.refreshToken.trim());
          }
          setAccessTokenVersion((version: number) => version + 1);
          console.log('[auth] Recovered cookie-backed session transfer for native requests');
          return true;
        };
        const storedProviderUsesOAuthRefresh =
          storedProvider === 'email' ||
          storedProvider === 'google' ||
          storedProvider === 'apple' ||
          storedProvider === 'facebook' ||
          storedProvider === 'x';
        const canRestoreWithStoredRefreshToken = Boolean(
          storedRefreshToken && storedProviderUsesOAuthRefresh
        );
        const restoreWithStoredRefreshToken = async (): Promise<boolean> => {
          if (!storedRefreshToken || !storedProviderUsesOAuthRefresh) {
            return false;
          }
          refreshTokenRef.current = storedRefreshToken;
          setHasSession(true);
          setAuthError(null);
          setIsRestoringSession(true);
          await refreshAccessToken();
          return true;
        };
        const earlySession = await earlyProbe;
        const sessionId = publicSessionIdRef.current;
        const csrfToken = csrfTokenRef.current;
        const cookieSession = !sessionId ? null
          : earlySession?.sessionId === sessionId && earlySession?.csrfToken === csrfToken
            ? earlySession
            : startStoredSessionProbe(sessionId, csrfToken);

        if (canRestoreWithStoredRefreshToken && !cookieSession) {
          await restoreWithStoredRefreshToken();
        } else if (cookieSession) {
          const { client: publicApiClient, headers: cookieHeaders } = cookieSession;

          try {
            const probe = await cookieSession.pending;
            if (publicSessionIdRef.current !== sessionId) return;
            if ('error' in probe) throw probe.error;
            const response = probe.response;
            if (!response.ok) {
              const isExplicitlyInvalidSession = response.status === 401 || response.status === 403;
              if (isExplicitlyInvalidSession) {
                console.warn(
                  `[auth] Stored cookie-backed session was rejected by /users/me (${response.status}), clearing it`
                );
                publicSessionIdRef.current = null;
                csrfTokenRef.current = null;
                await SecureStore.deleteItemAsync(PUBLIC_SESSION_ID_STORAGE_KEY);
                await SecureStore.deleteItemAsync(csrfTokenStorageKey);
                if (await restoreWithStoredRefreshToken()) {
                  console.warn(
                    `[auth] Stored cookie-backed session was rejected by /users/me (${response.status}); refreshed OAuth session instead`
                  );
                  return;
                }
                markBootstrapPublicAuthInactive(`stored_cookie_rejected:${response.status}`);
                return;
              }
              console.warn(
                `[auth] Cookie-backed session probe returned ${response.status}; preserving existing session state`
              );
              setHasSession(true);
              setAuthError(null);
              setIsRestoringSession(false);
              return;
            }
            const payload = probe.payload;
            const recoveredEmail =
              typeof payload?.user?.email === 'string' && payload.user.email.trim().length > 0
                ? payload.user.email.trim().toLowerCase()
                : null;
            if (recoveredEmail) {
              setUserEmail(recoveredEmail);
              if (recoveredEmail !== storedEmail) {
                await SecureStore.setItemAsync(userEmailStorageKey, recoveredEmail);
              }
            }
            setHasSession(true);
            setAuthError(null);
            setIsRestoringSession(false);
            // The server has validated this public session. Start the scoped
            // WebView now; device authentication still gates its protected UI.
            setRemoteAuthBootstrapReady(true);
            // Complete stored cookie/CSRF material already supports native and
            // WebView requests. Transfer only partial restores, alongside load.
            const recoveredSessionTransfer = csrfTokenRef.current
              ? false
              : await recoverCookieBackedSessionTransfer(publicApiClient, cookieHeaders);
            console.log('[auth] Restored validated cookie-backed session via /users/me', {
              recoveredSessionTransfer,
            });
          } catch (error) {
            console.warn(
              '[auth] Cookie-backed session probe failed locally; preserving existing session state:',
              error
            );
            setHasSession(true);
            setAuthError(null);
            setIsRestoringSession(false);
          }
        } else {
          const hasRecoverableLocalSessionState = () =>
            Boolean(
              remoteSessionTokenRef.current ||
              remoteSessionIdRef.current ||
              Object.keys(remoteSessionByDeviceRef.current).length > 0
            );
          try {
            const publicApiClient = createMobilePublicApiClient(apiBaseUrl);
            const { response, payload } = await probeBootstrapPublicSession(publicApiClient);
            if (response.ok) {
              const recoveredEmail =
                typeof payload?.user?.email === 'string' && payload.user.email.trim().length > 0
                  ? payload.user.email.trim().toLowerCase()
                  : null;
              if (recoveredEmail) {
                setUserEmail(recoveredEmail);
                await SecureStore.setItemAsync(userEmailStorageKey, recoveredEmail);
              }
              const recoveredSessionTransfer = await recoverCookieBackedSessionTransfer(
                publicApiClient,
                buildStoredPublicSessionHeaders(publicSessionIdRef.current, csrfTokenRef.current)
              );
              setHasSession(true);
              setAuthError(null);
              setIsRestoringSession(false);
              console.log('[auth] Restored cookie-backed session via /users/me bootstrap probe', {
                recoveredSessionTransfer,
              });
            } else {
              if (hasRecoverableLocalSessionState()) {
                console.info(
                  `[auth] /users/me bootstrap probe returned ${response.status}; preserving the chat surface while public auth is repaired`
                );
                markBootstrapPublicAuthInactive(`bootstrap_probe_rejected:${response.status}`, {
                  preserveChatSurface: true,
                });
                return;
              }
              markBootstrapPublicAuthInactive(`bootstrap_probe_rejected:${response.status}`);
            }
          } catch (error) {
            console.warn('[auth] Failed cookie-backed bootstrap probe:', error);
            if (hasRecoverableLocalSessionState()) {
              console.warn(
                '[auth] Remote material is present after bootstrap probe failure, but public login is required'
              );
              markBootstrapPublicAuthInactive(
                'bootstrap_probe_failed_with_recoverable_remote_state',
                {
                  preserveChatSurface: true,
                }
              );
              return;
            }
            markBootstrapPublicAuthInactive('bootstrap_probe_failed');
          }
        }
      } catch (error) {
        console.warn('Failed to bootstrap auth tokens', error);
        markBootstrapPublicAuthInactive('bootstrap_exception');
      } finally {
        markMobileStartup('native-bootstrap-finished', { phaseMs: Date.now() - bootstrapStartedAt });
        console.info('[bootstrap] native preparation finished', {
          durationMs: Date.now() - bootstrapStartedAt,
        });
        setRemoteAuthBootstrapReady(true);
      }
    };

    void bootstrap();

    return () => {
      clearRefreshTimer();
    };
  }, [
    activeRemoteDeviceIdRef,
    clearRefreshTimer,
    clientInstanceIdRef,
    clientInstanceStorageKey,
    csrfTokenRef,
    csrfTokenStorageKey,
    deriveAESKey,
    derivedAesKeyRef,
    encryptionKeysRef,
    encryptionKeysStorageKey,
    generateNonce,
    hadValidSessionRef,
    inferSigningAlgorithm,
    markBootstrapPublicAuthInactive,
    oauthProviderRef,
    oauthProviderStorageKey,
    publicSessionIdRef,
    refreshAccessToken,
    refreshTokenRef,
    refreshTokenStorageKey,
    remoteSessionByDeviceRef,
    remoteSessionIdRef,
    remoteSessionIdStorageKey,
    remoteSessionMapStorageKey,
    remoteSessionTokenRef,
    remoteSessionTokenStorageKey,
    setActiveRemoteDeviceId,
    setAuthError,
    setHasSession,
    setIsRestoringSession,
    setChatReady,
    setRemoteAuthBootstrapReady,
    setAccessTokenVersion,
    setRemoteSessionByDevice,
    setUserEmail,
    sharedKeychainModule,
    signingKeysRef,
    signingKeysStorageKey,
    activeRemoteDeviceStorageKey,
    apiBaseUrl,
    userEmailStorageKey,
  ]);

  useEffect(
    () => () => {
      refreshInFlightRef.current = null;
    },
    [refreshInFlightRef]
  );
}
