import { AppState, Platform } from 'react-native';
import { useCallback, useEffect, useRef } from 'react';

import * as SecureStore from 'expo-secure-store';
import { createMobilePublicApiClient } from '../lib/publicApiClient';
import { injectSafeMobileJavaScript } from '../utils/mobileInjectedJavaScript';
import { injectMobileWebViewBridgeRepair } from '../utils/mobileWebViewBridgeRepair';
import {
  arrayBufferToBase64,
  deriveECDHPublicKeyBase64,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';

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
  serverPublicKeyBase64: string;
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
  const serverPublicKeyBase64 =
    typeof record.serverPublicKeyBase64 === 'string' &&
    record.serverPublicKeyBase64.trim().length > 0
      ? record.serverPublicKeyBase64.trim()
      : serverPublicKeyFallback;
  if (!serverPublicKeyBase64) {
    return null;
  }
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

const buildMobileAppStateResumeScript = (
  nextStateExpression: string,
  reasonExpression: string,
  options?: { dispatchRuntimeUpdated?: boolean }
): string => `
    var mobileAppState = ${nextStateExpression};
    var mobileAppStateReason = ${reasonExpression};
    window.__AGLIT_MOBILE_APP_STATE__ = mobileAppState;
    var dispatchMobileResumeEvent = function(type, event) {
      try {
        if (typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(event || new Event(type));
        }
      } catch (dispatchError) {
      }
    };
    var pulseMobileForegroundResume = function() {
      if (mobileAppState !== 'active') {
        return;
      }
      var fireForegroundResumeEvents = function() {
        dispatchMobileResumeEvent('visibilitychange');
        dispatchMobileResumeEvent('pageshow');
        dispatchMobileResumeEvent('focus');
        dispatchMobileResumeEvent('resize');
        dispatchMobileResumeEvent(
          'aglitMobileForegroundResume',
          new CustomEvent('aglitMobileForegroundResume', {
            detail: { state: mobileAppState, reason: mobileAppStateReason },
          })
        );
      };
      if (Array.isArray(window.__AGLIT_MOBILE_FOREGROUND_RESUME_TIMERS__)) {
        window.__AGLIT_MOBILE_FOREGROUND_RESUME_TIMERS__.forEach(function(timerId) {
          try {
            clearTimeout(timerId);
          } catch (clearError) {
          }
        });
      }
      window.__AGLIT_MOBILE_FOREGROUND_RESUME_TIMERS__ = [];
      [0, 250, 1000, 3000].forEach(function(delay) {
        if (delay === 0) {
          fireForegroundResumeEvents();
          return;
        }
        window.__AGLIT_MOBILE_FOREGROUND_RESUME_TIMERS__.push(
          setTimeout(fireForegroundResumeEvents, delay)
        );
      });
    };
    ${options?.dispatchRuntimeUpdated ? "dispatchMobileResumeEvent('aglitMobileBridgeRuntimeUpdated', new CustomEvent('aglitMobileBridgeRuntimeUpdated', { detail: { reason: mobileAppStateReason } }));" : ''}
    dispatchMobileResumeEvent(
      'aglitMobileAppStateChange',
      new CustomEvent('aglitMobileAppStateChange', {
        detail: {
          state: mobileAppState,
          reason: mobileAppStateReason
        },
      })
    );
    pulseMobileForegroundResume();
`;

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
    setAuthError,
    setIsRestoringSession,
    setRemoteAuthBootstrapReady,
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
  const appStateRef = useRef(AppState.currentState);
  const foregroundRuntimeSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const markPublicAuthInactive = useCallback(
    (reason: string, options?: { preserveChatSurface?: boolean }) => {
      setHasSession(false);
      setAuthError(null);
      setIsRestoringSession(false);
      if (options?.preserveChatSurface) {
        console.warn('[auth] Public auth inactive; preserving mobile chat surface', { reason });
        return;
      }
      setChatReady(false);
      if (typeof closeChatModal === 'function') {
        closeChatModal();
      }
      if (typeof setWebViewReloadKey === 'function') {
        setWebViewReloadKey((key: number) => key + 1);
      }
      console.warn('[auth] Public auth inactive; cleared stale mobile chat surface', { reason });
    },
    [
      closeChatModal,
      setAuthError,
      setChatReady,
      setHasSession,
      setIsRestoringSession,
      setWebViewReloadKey,
    ]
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
              ...signingKeys,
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
      const aesKeyBase64 =
        derivedAesKeyRef.current &&
        (!targetServerPublicKey ||
          encryptionKeysRef.current?.serverPublicKeyBase64 === targetServerPublicKey)
          ? arrayBufferToBase64(derivedAesKeyRef.current)
          : null;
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
      window.__AGLIT_REMOTE_SESSION_ID__ = remoteSessionId;
      try {
        window.localStorage.setItem('aglit.remoteSession.sessionId', remoteSessionId);
      } catch (error) {
      }
    }
    var remoteSessionToken = ${JSON.stringify(
      targetRemoteSessionToken ?? remoteSessionTokenRef.current
    )};
    if (remoteSessionToken) {
      window.__AGLIT_REMOTE_SESSION_TOKEN__ = remoteSessionToken;
      try {
        window.localStorage.setItem('aglit.remoteSession.token', remoteSessionToken);
      } catch (error) {
      }
      document.cookie =
        'aglit_remote_session=' + encodeURIComponent(remoteSessionToken) + '; path=/; SameSite=Lax';
      document.cookie =
        'aglit_remote_session_token=' +
        encodeURIComponent(remoteSessionToken) +
        '; path=/; SameSite=Lax';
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
    var aesKeyBase64 = ${JSON.stringify(aesKeyBase64)};
    var encryptionKeys = ${JSON.stringify(encryptionKeys)};
    if (
      aesKeyBase64 ||
      (encryptionKeys &&
        typeof encryptionKeys.privateKeyBase64 === 'string' &&
        encryptionKeys.privateKeyBase64.length > 0 &&
        typeof encryptionKeys.serverPublicKeyBase64 === 'string' &&
        encryptionKeys.serverPublicKeyBase64.length > 0)
    ) {
      window.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = {
        aesKeyBase64: aesKeyBase64 || undefined,
        privateKeyBase64:
          encryptionKeys && encryptionKeys.privateKeyBase64
            ? encryptionKeys.privateKeyBase64
            : undefined,
        serverPublicKeyBase64:
          encryptionKeys && encryptionKeys.serverPublicKeyBase64
            ? encryptionKeys.serverPublicKeyBase64
            : undefined,
        publicKeyBase64:
          encryptionKeys && encryptionKeys.publicKeyBase64
            ? encryptionKeys.publicKeyBase64
            : undefined,
      };
    }
${buildMobileAppStateResumeScript(
  JSON.stringify(mobileAppState),
  JSON.stringify(reason),
  { dispatchRuntimeUpdated: true }
)}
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

      const runtimeUpdateScript = `
(function () {
  try {
${buildMobileAppStateResumeScript(JSON.stringify(nextState), JSON.stringify(reason))}
  } catch (error) {
    console.warn('aglit-mobile-app-state-sync-error', error);
  }
})();
true;
      `;

      return injectSafeMobileJavaScript(
        chatWebViewRef.current,
        `app-state-sync:${reason}`,
        runtimeUpdateScript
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
      const previousState = appStateRef.current;
      appStateRef.current = nextState;
      setAppLifecycleState(nextState);
      void syncMountedWebViewAppState(nextState, 'app-state-change');
      if (nextState !== 'active' || previousState === 'active') {
        return;
      }

      if (foregroundRuntimeSyncTimerRef.current) {
        clearTimeout(foregroundRuntimeSyncTimerRef.current);
      }
      foregroundRuntimeSyncTimerRef.current = setTimeout(() => {
        foregroundRuntimeSyncTimerRef.current = null;
        if (!syncMountedWebViewBridgeState('app-foreground')) {
          injectMobileWebViewBridgeRepair(chatWebViewRef, 'app-foreground');
        }
      }, 150);
    });

    return () => {
      subscription.remove();
      if (foregroundRuntimeSyncTimerRef.current) {
        clearTimeout(foregroundRuntimeSyncTimerRef.current);
        foregroundRuntimeSyncTimerRef.current = null;
      }
    };
  }, [
    chatWebViewRef,
    setAppLifecycleState,
    syncMountedWebViewAppState,
    syncMountedWebViewBridgeState,
  ]);

  useEffect(() => {
    if (didBootstrapRef.current) {
      return () => {
        clearRefreshTimer();
      };
    }
    didBootstrapRef.current = true;

    const bootstrap = async () => {
      try {
        const storedRefreshToken = await SecureStore.getItemAsync(refreshTokenStorageKey);
        const storedEmail = await SecureStore.getItemAsync(userEmailStorageKey);
        const storedProvider = await SecureStore.getItemAsync(oauthProviderStorageKey);
        const storedPublicSessionId = await SecureStore.getItemAsync('aglit_public_session_id');
        const storedCsrfToken = await SecureStore.getItemAsync(csrfTokenStorageKey);
        const storedRemoteSessionToken = await SecureStore.getItemAsync(
          remoteSessionTokenStorageKey
        );
        const storedRemoteSessionId = await SecureStore.getItemAsync(remoteSessionIdStorageKey);
        const storedSessionMap = await SecureStore.getItemAsync(remoteSessionMapStorageKey);
        const storedActiveDeviceId = await SecureStore.getItemAsync(activeRemoteDeviceStorageKey);
        const storedClientInstanceId = await SecureStore.getItemAsync(clientInstanceStorageKey);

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
        if (storedCsrfToken && !csrfTokenRef.current) {
          csrfTokenRef.current = storedCsrfToken;
        }
        if (
          storedPublicSessionId &&
          storedPublicSessionId.trim().length > 0 &&
          !publicSessionIdRef.current
        ) {
          publicSessionIdRef.current = storedPublicSessionId.trim();
        }
        if (storedSessionMap) {
          try {
            const parsed = JSON.parse(storedSessionMap);
            if (parsed && typeof parsed === 'object') {
              remoteSessionByDeviceRef.current = parsed;
              setRemoteSessionByDevice(remoteSessionByDeviceRef.current);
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
        } else if (storedRemoteSessionToken && !remoteSessionTokenRef.current) {
          remoteSessionTokenRef.current = storedRemoteSessionToken;
          if (
            !syncMountedWebViewBridgeStateRef.current('bootstrap-restore-legacy-remote-session')
          ) {
            injectMobileWebViewBridgeRepair(
              chatWebViewRef,
              'bootstrap-restore-legacy-remote-session'
            );
          }
        }
        if (storedClientInstanceId && storedClientInstanceId.trim().length > 0) {
          clientInstanceIdRef.current = storedClientInstanceId.trim();
        } else if (!clientInstanceIdRef.current) {
          const newClientId = generateNonce();
          clientInstanceIdRef.current = newClientId;
          void SecureStore.setItemAsync(clientInstanceStorageKey, newClientId).catch(() => {});
        }

        const storedSigningKeys = await SecureStore.getItemAsync(signingKeysStorageKey);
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

        const storedEncryptionKeys = await SecureStore.getItemAsync(encryptionKeysStorageKey);
        if (storedEncryptionKeys) {
          try {
            const parsed = JSON.parse(storedEncryptionKeys);
            const normalizedEncryptionKeys = normalizeStoredEncryptionKeys(
              parsed,
              activeServerPublicKey
            );
            if (normalizedEncryptionKeys) {
              encryptionKeysRef.current = normalizedEncryptionKeys;
              derivedAesKeyRef.current = deriveAESKey(
                normalizedEncryptionKeys.privateKeyBase64,
                normalizedEncryptionKeys.serverPublicKeyBase64
              );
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
              if (sharedKeychainModule) {
                void sharedKeychainModule
                  .storeEncryptionKey(normalizedEncryptionKeys.privateKeyBase64)
                  .catch((err: unknown) =>
                    console.warn('[auth] Failed to sync encryption key to shared keychain:', err)
                  );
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
        if (!remoteSessionIdRef.current && storedRemoteSessionId) {
          remoteSessionIdRef.current = storedRemoteSessionId;
          console.log('[auth] Restored remote session ID from legacy storage');
        }
        const recoverCookieBackedSessionTransfer = async (
          publicApiClient: ReturnType<typeof createMobilePublicApiClient>,
          headers: Record<string, string> = {}
        ): Promise<boolean> => {
          const transfer = await publicApiClient
            .invoke('/users/me/session-transfer', {}, { headers, credentials: 'include' })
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
          await SecureStore.setItemAsync('aglit_public_session_id', sessionId);
          await SecureStore.setItemAsync(csrfTokenStorageKey, csrfToken);
          if (typeof payload.accessToken === 'string' && payload.accessToken.trim().length > 0) {
            accessTokenRef.current = payload.accessToken.trim();
          }
          if (typeof payload.refreshToken === 'string' && payload.refreshToken.trim().length > 0) {
            refreshTokenRef.current = payload.refreshToken.trim();
            await SecureStore.setItemAsync(refreshTokenStorageKey, payload.refreshToken.trim());
          }
          console.log('[auth] Recovered cookie-backed session transfer for native requests');
          return true;
        };
        const storedProviderUsesOAuthRefresh =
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
        const canRestoreCookieBackedSession = Boolean(publicSessionIdRef.current);

        if (storedRefreshToken && storedProvider === 'email') {
          refreshTokenRef.current = null;
          await SecureStore.deleteItemAsync(refreshTokenStorageKey);
        }
        if (canRestoreWithStoredRefreshToken && !canRestoreCookieBackedSession) {
          await restoreWithStoredRefreshToken();
        } else if (canRestoreCookieBackedSession) {
          const publicApiClient = createMobilePublicApiClient(apiBaseUrl);
          const sessionId = publicSessionIdRef.current;
          const csrfToken = csrfTokenRef.current;
          const cookieHeaders: Record<string, string> = {};
          if (sessionId) {
            const cookieParts = [`aglit_session_id=${encodeURIComponent(sessionId)}`];
            if (csrfToken) {
              cookieParts.push(`aglit_csrf_token=${encodeURIComponent(csrfToken)}`);
              cookieHeaders['X-AGLIT-CSRF'] = csrfToken;
            }
            cookieHeaders.Cookie = cookieParts.join('; ');
          }

          try {
            const response = await publicApiClient.request(
              '/users/me',
              {},
              {
                headers: cookieHeaders,
                credentials: 'omit',
              }
            );
            if (!response.ok) {
              const isExplicitlyInvalidSession = response.status === 401 || response.status === 403;
              if (isExplicitlyInvalidSession) {
                console.warn(
                  `[auth] Stored cookie-backed session was rejected by /users/me (${response.status}), clearing it`
                );
                publicSessionIdRef.current = null;
                csrfTokenRef.current = null;
                await SecureStore.deleteItemAsync('aglit_public_session_id');
                await SecureStore.deleteItemAsync(csrfTokenStorageKey);
                if (await restoreWithStoredRefreshToken()) {
                  console.warn(
                    `[auth] Stored cookie-backed session was rejected by /users/me (${response.status}); refreshed OAuth session instead`
                  );
                  return;
                }
                markPublicAuthInactive(`stored_cookie_rejected:${response.status}`);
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
            const payload = await response.json().catch(() => null);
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
              cookieHeaders
            );
            setHasSession(true);
            setAuthError(null);
            setIsRestoringSession(false);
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
              hadValidSessionRef.current ||
              remoteSessionTokenRef.current ||
              remoteSessionIdRef.current ||
              signingKeysRef.current?.privateKeyBase64 ||
              encryptionKeysRef.current?.privateKeyBase64
            );
          try {
            const publicApiClient = createMobilePublicApiClient(apiBaseUrl);
            const response = await publicApiClient.request('/users/me', {});
            if (response.ok) {
              const payload = await response.json().catch(() => null);
              const recoveredEmail =
                typeof payload?.user?.email === 'string' && payload.user.email.trim().length > 0
                  ? payload.user.email.trim().toLowerCase()
                  : null;
              if (recoveredEmail) {
                setUserEmail(recoveredEmail);
                await SecureStore.setItemAsync(userEmailStorageKey, recoveredEmail);
              }
              const recoveredSessionTransfer =
                await recoverCookieBackedSessionTransfer(publicApiClient);
              setHasSession(true);
              setAuthError(null);
              setIsRestoringSession(false);
              console.log('[auth] Restored cookie-backed session via /users/me bootstrap probe', {
                recoveredSessionTransfer,
              });
            } else {
              if (hasRecoverableLocalSessionState()) {
                console.warn(
                  `[auth] /users/me bootstrap probe returned ${response.status}; preserving locally restored remote session state without marking public auth as active`
                );
                markPublicAuthInactive(`bootstrap_probe_rejected:${response.status}`, {
                  preserveChatSurface: true,
                });
                return;
              }
              markPublicAuthInactive(`bootstrap_probe_rejected:${response.status}`, {
                preserveChatSurface: true,
              });
            }
          } catch (error) {
            console.warn('[auth] Failed cookie-backed bootstrap probe:', error);
            if (hasRecoverableLocalSessionState()) {
              console.warn(
                '[auth] Preserving locally restored remote session state after bootstrap probe failure without marking public auth as active'
              );
              markPublicAuthInactive('bootstrap_probe_failed_with_recoverable_remote_state', {
                preserveChatSurface: true,
              });
              return;
            }
            markPublicAuthInactive('bootstrap_probe_failed', {
              preserveChatSurface: true,
            });
          }
        }
      } catch (error) {
        console.warn('Failed to bootstrap auth tokens', error);
        markPublicAuthInactive('bootstrap_exception');
      } finally {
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
    markPublicAuthInactive,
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
