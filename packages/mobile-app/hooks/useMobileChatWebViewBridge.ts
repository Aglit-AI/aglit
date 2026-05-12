import { useCallback } from 'react';
import { Platform } from 'react-native';
import type { WebViewMessageEvent } from 'react-native-webview';

import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';

import {
  CONNECTION_LOST,
  MAX_RECONNECT_ATTEMPTS,
  RECONNECT_BACKOFF_MS,
} from '../config/mobileRuntimeConfig';
import { useAnywhereAccessStore } from '../stores/anywhere-access-store';

const REMOTE_SESSION_TOKEN_STORAGE_KEY = 'aglit_remote_session_token';
const REMOTE_SESSION_ID_STORAGE_KEY = 'aglit_remote_session_id';
const SIGNING_KEYS_STORAGE_KEY = 'aglit_signing_keys';
const ENCRYPTION_KEYS_STORAGE_KEY = 'aglit_encryption_keys';
const REMOTE_SESSION_REPAIRABLE_REASONS = new Set([
  'signing_key_missing',
  'signature_required',
  'invalid_signature',
  'missing_session',
  'invalid_session',
  'challenge_required',
  'no_encryption_key',
  'encryption_required',
  'client_key_mismatch',
  'e2e_decrypt_failed',
  'no_signing_key',
]);

export function useMobileChatWebViewBridge(props: any) {
  const {
    chatWebViewRef,
    renderedChatTargetKey,
    notificationsEnabled,
    sharedKeychainModule,
    inferSigningAlgorithm,
    deriveAESKey,
    signRawWithKey,
    signRequestWithKey,
    requestCameraPermission,
    requestMicrophonePermission,
    syncRemoteSessionMapForActiveDevice,
    closeChatModal,
    toAbsoluteUrl,
    setRemoteSessionCookieResetKey,
    setLoadedChatTargetKey,
    setChatReady,
    setActiveChat,
    normalizeAgentIdForMatch,
    setNotificationsEnabled,
    activeRemoteDeviceIdRef,
    remoteSessionByDeviceRef,
    runtime,
  } = props;
  const showAnywhereAccessDialog = useAnywhereAccessStore(state => state.showAnywhereAccessDialog);
  const dialogBindings = useAnywhereAccessStore(state => state.dialogBindings);
  const setShowAnywhereAccessDialog = useAnywhereAccessStore(
    state => state.setShowAnywhereAccessDialog
  );
  const setTwoFactorChallenge = useAnywhereAccessStore(state => state.setTwoFactorChallenge);
  const setTwoFactorCode = useAnywhereAccessStore(state => state.setTwoFactorCode);
  const setTwoFactorError = useAnywhereAccessStore(state => state.setTwoFactorError);
  const {
    allowAnyDeviceForTwoFactorRef,
    twoFactorFlowRef,
    autoTwoFactorRequestedRef,
    openedAnywhereAccessDialogRef,
    suppressAutoTwoFactorDialogRef,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    forceNewChallengeRef,
    authRepairInProgressRef,
    handledSessionNotificationsRef,
    reconnectAttemptRef,
    reconnectTimeoutRef,
    hadValidSessionRef,
    setAgentsError,
    setChatsError,
    setWebViewReloadKey,
    logAppEvent,
  } = runtime;

  const handleWebViewMessage = useCallback(
    async (event: WebViewMessageEvent) => {
      if (!event?.nativeEvent?.data || Platform.OS === 'web') {
        return;
      }

      let parsed: any;
      try {
        parsed = JSON.parse(event.nativeEvent.data);
      } catch (error) {
        console.warn('[notifications] Failed to parse message from WebView', error);
        return;
      }

      if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
        return;
      }

      if (parsed.type === 'webViewRuntimeError') {
        const locationParts = [
          typeof parsed.filename === 'string' && parsed.filename.trim().length > 0
            ? parsed.filename.trim()
            : null,
          typeof parsed.lineno === 'number' ? String(parsed.lineno) : null,
          typeof parsed.colno === 'number' ? String(parsed.colno) : null,
        ].filter(Boolean);
        const locationSuffix = locationParts.length > 0 ? ` @ ${locationParts.join(':')}` : '';
        console.warn(
          `[WebViewRuntimeError] ${String(parsed.message ?? 'unknown_error')}${locationSuffix}`,
          {
            errorName: parsed.errorName ?? null,
            stack: parsed.stack ?? null,
            recentErrors: Array.isArray(parsed.recentErrors) ? parsed.recentErrors : [],
          }
        );
        return;
      }

      if (parsed.type === 'webViewUnhandledRejection') {
        console.warn('[WebViewUnhandledRejection]', {
          reason: parsed.reason,
        });
        return;
      }

      if (parsed.type === 'mobileBridgeApplied') {
        console.log('[mobileBridgeApplied]', {
          surfaceMode: parsed.surfaceMode,
          hasRemoteSessionId: parsed.hasRemoteSessionId,
          hasRemoteSessionToken: parsed.hasRemoteSessionToken,
          hasSigningBridge: parsed.hasSigningBridge,
          hasEncryptionKeys: parsed.hasEncryptionKeys,
          workspaceId: parsed.workspaceId ?? null,
        });
        return;
      }

      if (parsed.type === 'webViewOnLoadEndPing') {
        console.log('[webViewOnLoadEndPing]');
        return;
      }

      if (parsed.type === 'webViewModuleScriptStarted') {
        console.log('[webViewModuleScriptStarted]', {
          assetBase: parsed.assetBase,
          entryUrl: parsed.entryUrl,
        });
        return;
      }

      if (parsed.type === 'webViewDocumentState') {
        console.log('[webViewDocumentState]', {
          hasMainDebug: parsed.hasMainDebug,
          mainDebug: parsed.mainDebug,
          remoteComputerDebug: parsed.remoteComputerDebug,
          remoteDesktopWebRtcDebug: parsed.remoteDesktopWebRtcDebug,
          sourceMarker:
            parsed.mainDebug && typeof parsed.mainDebug === 'object'
              ? (parsed.mainDebug as { sourceMarker?: unknown }).sourceMarker
              : null,
          title: parsed.title,
          text: parsed.text,
        });
        return;
      }

      if (parsed.type === 'mobileDevReloadRequested') {
        console.log('[mobileDevReloadRequested]', {
          source: parsed.source ?? null,
        });
        setWebViewReloadKey((prev: number) => prev + 1);
        return;
      }

      if (parsed.type === 'webViewModuleBootstrapError') {
        console.warn('[WebViewModuleBootstrapError]', {
          message: parsed.message,
          stack: parsed.stack,
        });
        return;
      }

      if (parsed.type === 'remoteSessionCookiesCleared') {
        setRemoteSessionCookieResetKey(0);
        return;
      }

      if (parsed.type === 'analyticsEvent') {
        const eventName =
          typeof parsed.eventName === 'string' ? parsed.eventName : 'unknown_analytics_event';
        const params =
          parsed.params && typeof parsed.params === 'object'
            ? parsed.params
            : ({} as Record<string, unknown>);
        const timestamp = typeof parsed.timestamp === 'number' ? parsed.timestamp : Date.now();
        logAppEvent(eventName, {
          analytics_source: 'webview',
          webview_event_ts: timestamp,
          ...params,
        });
        console.log('[WebViewAnalytics]', eventName, { timestamp, ...params });
        return;
      }

      if (parsed.type === 'requestCameraPermission') {
        const granted = await requestCameraPermission();
        logAppEvent('camera_permission_requested', { granted });
        if (chatWebViewRef.current?.injectJavaScript) {
          const detailJson = JSON.stringify({ granted });
          chatWebViewRef.current.injectJavaScript(
            `window.dispatchEvent(new CustomEvent('aglit-native-camera-permission', { detail: ${detailJson} })); true;`
          );
        }
        return;
      }
      if (parsed.type === 'requestMicrophonePermission') {
        const granted = await requestMicrophonePermission();
        logAppEvent('microphone_permission_requested', { granted });
        if (chatWebViewRef.current?.injectJavaScript) {
          const detailJson = JSON.stringify({ granted });
          chatWebViewRef.current.injectJavaScript(
            `window.dispatchEvent(new CustomEvent('aglit-native-microphone-permission', { detail: ${detailJson} })); true;`
          );
        }
        return;
      }

      if (parsed.type === 'REMOTE_CHAT_READY') {
        console.log('[chat] REMOTE_CHAT_READY received', {
          targetKey: renderedChatTargetKey,
        });
        if (renderedChatTargetKey) {
          setLoadedChatTargetKey(renderedChatTargetKey);
        }
        setChatReady(true);
        logAppEvent('chat_webview_ready');
        return;
      }

      if (parsed.type === 'mobileBackTapped') {
        logAppEvent('chat_mobile_back_tapped');
        closeChatModal();
        return;
      }

      if (parsed.type === 'openAnywhereAccessDialog') {
        console.log('[2FA] Opening native Anywhere Access dialog from WebView', {
          showAnywhereAccessDialog,
          renderedChatTargetKey,
        });
        if (!showAnywhereAccessDialog) {
          allowAnyDeviceForTwoFactorRef.current = true;
          twoFactorFlowRef.current = 'connect';
          setTwoFactorChallenge(null);
          setTwoFactorCode('');
          setTwoFactorError(null);
          autoTwoFactorRequestedRef.current = false;
          openedAnywhereAccessDialogRef.current = true;
          setShowAnywhereAccessDialog(true);
        }
        return;
      }

      if (parsed.type === 'remoteChatSessionChanged') {
        const nextSessionId = typeof parsed.sessionId === 'string' ? parsed.sessionId.trim() : '';
        const nextAgentId = normalizeAgentIdForMatch(
          typeof parsed.agentId === 'string' ? parsed.agentId : null
        );

        setActiveChat((previous: any) => {
          if (!previous) {
            return previous;
          }
          const previousAgentId = normalizeAgentIdForMatch(previous.agentId);
          if (nextAgentId && previousAgentId && nextAgentId !== previousAgentId) {
            return previous;
          }
          if (!nextSessionId) {
            if (!previous.sessionId) {
              return previous;
            }
            return {
              ...previous,
              sessionId: undefined,
            };
          }
          if (previous.sessionId === nextSessionId) {
            return previous;
          }
          return {
            ...previous,
            sessionId: nextSessionId,
          };
        });
        return;
      }

      if (parsed.type === 'remoteSessionToken') {
        const token = typeof parsed.token === 'string' ? parsed.token.trim() : null;
        if (token && token.length > 0) {
          console.log('[2FA] Received remote session token from WebView');
          remoteSessionTokenRef.current = token;
          void SecureStore.setItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY, token).catch(err =>
            console.warn('[2FA] Failed to persist remote session token:', err)
          );
          syncRemoteSessionMapForActiveDevice(undefined, token);
        }
        return;
      }

      if (parsed.type === 'remoteSessionId') {
        const sessionId = typeof parsed.sessionId === 'string' ? parsed.sessionId.trim() : null;
        if (sessionId && sessionId.length > 0) {
          console.log('[2FA] Received remote session id from WebView');
          remoteSessionIdRef.current = sessionId;
          void SecureStore.setItemAsync(REMOTE_SESSION_ID_STORAGE_KEY, sessionId).catch(err =>
            console.warn('[2FA] Failed to persist remote session id:', err)
          );
          syncRemoteSessionMapForActiveDevice(sessionId, undefined);
        }
        return;
      }

      if (parsed.type === 'serverEncryptionPublicKey') {
        const serverPublicKey =
          typeof parsed.serverPublicKeyBase64 === 'string'
            ? parsed.serverPublicKeyBase64.trim()
            : null;
        const privateKeyBase64 = encryptionKeysRef.current?.privateKeyBase64?.trim() || null;
        if (serverPublicKey && privateKeyBase64) {
          console.log('[2FA] Received updated server encryption key from WebView');
          const nextEncryptionKeys = {
            privateKeyBase64,
            publicKeyBase64: encryptionKeysRef.current?.publicKeyBase64 ?? '',
            serverPublicKeyBase64: serverPublicKey,
          };
          encryptionKeysRef.current = nextEncryptionKeys;
          derivedAesKeyRef.current = deriveAESKey(privateKeyBase64, serverPublicKey);
          void SecureStore.setItemAsync(
            ENCRYPTION_KEYS_STORAGE_KEY,
            JSON.stringify(nextEncryptionKeys)
          ).catch(err =>
            console.warn('[2FA] Failed to persist updated server encryption key:', err)
          );
          syncRemoteSessionMapForActiveDevice(undefined, undefined, serverPublicKey);
        }
        return;
      }

      if (parsed.type === 'signRequest') {
        const id = typeof parsed.id === 'string' ? parsed.id : null;
        const nonce = typeof parsed.nonce === 'string' ? parsed.nonce : null;
        const bodyJson = typeof parsed.bodyJson === 'string' ? parsed.bodyJson : '{}';
        const dataToSign =
          typeof parsed.dataToSign === 'string' && parsed.dataToSign.length > 0
            ? parsed.dataToSign
            : null;
        let signingKeys = signingKeysRef.current;
        let signature: string | null = null;
        let errorMessage: string | null = null;

        if (!signingKeys?.privateKeyBase64) {
          try {
            const storedSigningKeys = await SecureStore.getItemAsync(SIGNING_KEYS_STORAGE_KEY);
            if (storedSigningKeys) {
              const parsedSigningKeys = JSON.parse(storedSigningKeys);
              if (
                parsedSigningKeys &&
                typeof parsedSigningKeys.privateKeyBase64 === 'string' &&
                typeof parsedSigningKeys.publicKeyBase64 === 'string'
              ) {
                const algorithm =
                  parsedSigningKeys.algorithm === 'RSA-SHA256'
                    ? 'RSA-SHA256'
                    : parsedSigningKeys.algorithm === 'Ed25519'
                      ? 'Ed25519'
                      : inferSigningAlgorithm(parsedSigningKeys.publicKeyBase64);
                signingKeys = {
                  privateKeyBase64: parsedSigningKeys.privateKeyBase64,
                  publicKeyBase64: parsedSigningKeys.publicKeyBase64,
                  algorithm,
                };
                signingKeysRef.current = signingKeys;
                console.log('[2FA] Restored signing keys from SecureStore for mobile signer');
              }
            }
          } catch (error) {
            console.warn('[2FA] Failed to restore signing keys for mobile signer:', error);
          }
        }

        if (!id || !signingKeys?.privateKeyBase64) {
          errorMessage = 'missing_signing_keys';
        } else {
          try {
            if (dataToSign) {
              signature = signRawWithKey(
                signingKeys.privateKeyBase64,
                dataToSign,
                signingKeys.algorithm ?? 'Ed25519'
              );
            } else {
              if (!nonce) {
                throw new Error('missing_nonce');
              }
              let body: unknown = {};
              try {
                body = bodyJson ? JSON.parse(bodyJson) : {};
              } catch {
                body = bodyJson;
              }
              signature = signRequestWithKey(
                signingKeys.privateKeyBase64,
                body,
                nonce,
                signingKeys.algorithm ?? 'Ed25519'
              );
            }
          } catch (error) {
            errorMessage = String(error);
          }
        }

        if (chatWebViewRef.current?.injectJavaScript && id) {
          const payload = JSON.stringify({
            id,
            signature,
            error: errorMessage,
          });
          chatWebViewRef.current.injectJavaScript(
            `window.__AGLIT_HANDLE_SIGN_RESPONSE__ && window.__AGLIT_HANDLE_SIGN_RESPONSE__(${payload}); true;`
          );
        }
        return;
      }

      if (parsed.type === 'signingKeys') {
        const sessionId = typeof parsed.sessionId === 'string' ? parsed.sessionId.trim() : null;
        const privateKeyBase64 =
          typeof parsed.privateKeyBase64 === 'string' ? parsed.privateKeyBase64.trim() : null;
        const publicKeyBase64 =
          typeof parsed.publicKeyBase64 === 'string' ? parsed.publicKeyBase64.trim() : null;
        const algorithm =
          parsed.algorithm === 'RSA-SHA256'
            ? 'RSA-SHA256'
            : parsed.algorithm === 'Ed25519'
              ? 'Ed25519'
              : inferSigningAlgorithm(publicKeyBase64);

        if (privateKeyBase64 && publicKeyBase64) {
          console.log('[2FA] Received signing keys from WebView');
          signingKeysRef.current = { privateKeyBase64, publicKeyBase64, algorithm };
          void SecureStore.setItemAsync(
            SIGNING_KEYS_STORAGE_KEY,
            JSON.stringify({ privateKeyBase64, publicKeyBase64, algorithm })
          ).catch(err => console.warn('[2FA] Failed to persist signing keys:', err));
        }
        if (sessionId) {
          remoteSessionIdRef.current = sessionId;
          void SecureStore.setItemAsync(REMOTE_SESSION_ID_STORAGE_KEY, sessionId).catch(err =>
            console.warn('[2FA] Failed to persist remote session id:', err)
          );
        }
        syncRemoteSessionMapForActiveDevice(sessionId, undefined);
        return;
      }

      if (parsed.type === 'remoteSessionAuthRequired') {
        const reason = parsed.detail?.reason as string | undefined;
        console.warn('[2FA] Auth required from WebView, reason:', reason);

        if (!reason || !REMOTE_SESSION_REPAIRABLE_REASONS.has(reason)) {
          console.warn('[2FA] Auth event without actionable reason; skipping native repair');
          return;
        }

        if (authRepairInProgressRef.current) {
          console.log('[2FA] Auth repair already in progress, ignoring');
          return;
        }

        if (reconnectTimeoutRef.current) {
          clearTimeout(reconnectTimeoutRef.current);
          reconnectTimeoutRef.current = null;
        }

        const isConnectionLost = hadValidSessionRef.current;
        const currentAttempt = reconnectAttemptRef.current;

        if (isConnectionLost && currentAttempt >= MAX_RECONNECT_ATTEMPTS) {
          console.warn(
            `[2FA] Max reconnect attempts (${MAX_RECONNECT_ATTEMPTS}) exceeded, showing connection lost dialog`
          );
          signingKeysRef.current = null;
          encryptionKeysRef.current = null;
          derivedAesKeyRef.current = null;
          forceNewChallengeRef.current = true;
          void SecureStore.deleteItemAsync(SIGNING_KEYS_STORAGE_KEY).catch(() => {});
          void SecureStore.deleteItemAsync(ENCRYPTION_KEYS_STORAGE_KEY).catch(() => {});
          void SecureStore.deleteItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY).catch(() => {});
          remoteSessionTokenRef.current = null;
          setAgentsError(CONNECTION_LOST);
          setChatsError(CONNECTION_LOST);
          closeChatModal();
          return;
        }

        const hasSigningKeysInMemory = Boolean(signingKeysRef.current?.privateKeyBase64);
        const hasEncryptionKeysInMemory =
          derivedAesKeyRef.current !== null && encryptionKeysRef.current !== null;

        if (
          reason === 'signing_key_missing' &&
          !hasSigningKeysInMemory &&
          hasEncryptionKeysInMemory
        ) {
          try {
            const storedSigningKeys = await SecureStore.getItemAsync(SIGNING_KEYS_STORAGE_KEY);
            if (storedSigningKeys) {
              const signingParsed = JSON.parse(storedSigningKeys);
              if (signingParsed.privateKeyBase64 && signingParsed.publicKeyBase64) {
                const algorithm =
                  signingParsed.algorithm === 'RSA-SHA256'
                    ? 'RSA-SHA256'
                    : signingParsed.algorithm === 'Ed25519'
                      ? 'Ed25519'
                      : inferSigningAlgorithm(signingParsed.publicKeyBase64);
                signingKeysRef.current = {
                  privateKeyBase64: signingParsed.privateKeyBase64,
                  publicKeyBase64: signingParsed.publicKeyBase64,
                  algorithm,
                };
                console.log(
                  '[2FA] Restored signing keys from SecureStore after WebView auth failure'
                );
                reconnectAttemptRef.current = 1;
                setWebViewReloadKey((prev: number) => prev + 1);
                return;
              }
            }
          } catch (restoreSigningError) {
            console.warn(
              '[2FA] Failed to restore signing keys from SecureStore:',
              restoreSigningError
            );
          }
        }

        if (
          hasSigningKeysInMemory &&
          hasEncryptionKeysInMemory &&
          reason === 'signature_required'
        ) {
          if (typeof dialogBindings.bootstrapKeys === 'function') {
            try {
              console.log(
                '[2FA] Attempting silent session bootstrap after signature_required to refresh signing material'
              );
              const bootstrapped = await dialogBindings.bootstrapKeys();
              if (
                bootstrapped &&
                signingKeysRef.current?.privateKeyBase64 &&
                encryptionKeysRef.current?.privateKeyBase64 &&
                derivedAesKeyRef.current
              ) {
                console.log('[2FA] Silent session bootstrap succeeded after signature_required');
                reconnectAttemptRef.current = 1;
                setWebViewReloadKey((prev: number) => prev + 1);
                return;
              }
            } catch (bootstrapError) {
              console.warn(
                '[2FA] Silent session bootstrap failed after signature_required:',
                bootstrapError
              );
            }
          }

          if (currentAttempt === 0) {
            console.log('[2FA] Falling back to re-injecting existing auth material', {
              reason,
            });
            reconnectAttemptRef.current = 1;
            setWebViewReloadKey((prev: number) => prev + 1);
            return;
          }

          reconnectAttemptRef.current = currentAttempt + 1;
          const backoffDelay =
            RECONNECT_BACKOFF_MS[Math.min(currentAttempt, RECONNECT_BACKOFF_MS.length - 1)];
          console.log(
            `[2FA] Signature repair retry ${currentAttempt + 1}/${MAX_RECONNECT_ATTEMPTS} in ${backoffDelay}ms`
          );
          reconnectTimeoutRef.current = setTimeout(() => {
            reconnectTimeoutRef.current = null;
            setWebViewReloadKey((prev: number) => prev + 1);
          }, backoffDelay);
          return;
        }

        if (hasSigningKeysInMemory && hasEncryptionKeysInMemory && reason === 'no_encryption_key') {
          if (currentAttempt === 0) {
            console.log('[2FA] Attempting repair by re-injecting existing auth material', {
              reason,
            });
            reconnectAttemptRef.current = 1;
            setWebViewReloadKey((prev: number) => prev + 1);
            return;
          }
          reconnectAttemptRef.current = currentAttempt + 1;
          const backoffDelay =
            RECONNECT_BACKOFF_MS[Math.min(currentAttempt, RECONNECT_BACKOFF_MS.length - 1)];
          console.log(
            `[2FA] Re-injected keys failed, scheduling retry ${currentAttempt + 1}/${MAX_RECONNECT_ATTEMPTS} in ${backoffDelay}ms`
          );
          reconnectTimeoutRef.current = setTimeout(() => {
            reconnectTimeoutRef.current = null;
            setWebViewReloadKey((prev: number) => prev + 1);
          }, backoffDelay);
          return;
        }

        console.log('[2FA] Auth material missing or stale, checking persisted credentials...', {
          reason,
          hasSigningKeysInMemory,
          hasEncryptionKeysInMemory,
        });
        authRepairInProgressRef.current = true;
        void (async () => {
          try {
            if (
              (reason === 'invalid_signature' ||
                reason === 'invalid_session' ||
                reason === 'signature_required') &&
              typeof dialogBindings.bootstrapKeys === 'function'
            ) {
              try {
                console.log('[2FA] Attempting silent session bootstrap for WebView auth repair', {
                  reason,
                });
                const bootstrapped = await dialogBindings.bootstrapKeys();
                if (
                  bootstrapped &&
                  signingKeysRef.current?.privateKeyBase64 &&
                  encryptionKeysRef.current?.privateKeyBase64 &&
                  derivedAesKeyRef.current
                ) {
                  console.log(
                    '[2FA] Silent session bootstrap succeeded after WebView auth failure'
                  );
                  authRepairInProgressRef.current = false;
                  reconnectAttemptRef.current = 1;
                  setWebViewReloadKey((prev: number) => prev + 1);
                  return;
                }
              } catch (silentBootstrapError) {
                console.warn(
                  '[2FA] Silent session bootstrap failed during WebView auth repair:',
                  silentBootstrapError
                );
              }
            }

            const storedEncryptionKeys = await SecureStore.getItemAsync(
              ENCRYPTION_KEYS_STORAGE_KEY
            );
            if (storedEncryptionKeys) {
              const storedParsed = JSON.parse(storedEncryptionKeys);
              if (
                storedParsed.privateKeyBase64 &&
                storedParsed.publicKeyBase64 &&
                storedParsed.serverPublicKeyBase64
              ) {
                console.log('[2FA] Found keys in SecureStore, restoring to memory');
                encryptionKeysRef.current = {
                  privateKeyBase64: storedParsed.privateKeyBase64,
                  publicKeyBase64: storedParsed.publicKeyBase64,
                  serverPublicKeyBase64: storedParsed.serverPublicKeyBase64,
                };
                derivedAesKeyRef.current = deriveAESKey(
                  storedParsed.privateKeyBase64,
                  storedParsed.serverPublicKeyBase64
                );
                if (sharedKeychainModule) {
                  void sharedKeychainModule
                    .storeEncryptionKey(storedParsed.privateKeyBase64)
                    .catch((err: unknown) =>
                      console.warn('[2FA] Failed to sync encryption key to shared keychain:', err)
                    );
                }
                const storedSigningKeys = await SecureStore.getItemAsync(SIGNING_KEYS_STORAGE_KEY);
                if (storedSigningKeys) {
                  const signingParsed = JSON.parse(storedSigningKeys);
                  if (signingParsed.privateKeyBase64 && signingParsed.publicKeyBase64) {
                    const algorithm =
                      signingParsed.algorithm === 'RSA-SHA256'
                        ? 'RSA-SHA256'
                        : signingParsed.algorithm === 'Ed25519'
                          ? 'Ed25519'
                          : inferSigningAlgorithm(signingParsed.publicKeyBase64);
                    signingKeysRef.current = {
                      privateKeyBase64: signingParsed.privateKeyBase64,
                      publicKeyBase64: signingParsed.publicKeyBase64,
                      algorithm,
                    };
                    console.log('[2FA] Also restored signing keys');
                  }
                }
                authRepairInProgressRef.current = false;
                reconnectAttemptRef.current = 1;
                setWebViewReloadKey((prev: number) => prev + 1);
                return;
              }
            }
            const activeDeviceId =
              typeof activeRemoteDeviceIdRef?.current === 'string'
                ? activeRemoteDeviceIdRef.current.trim()
                : '';
            const activeDeviceSession =
              activeDeviceId && remoteSessionByDeviceRef?.current
                ? remoteSessionByDeviceRef.current[activeDeviceId]
                : null;
            const activeServerPublicKey =
              activeDeviceSession && typeof activeDeviceSession.serverPublicKey === 'string'
                ? activeDeviceSession.serverPublicKey.trim()
                : '';
            if (sharedKeychainModule && activeServerPublicKey) {
              try {
                const sharedPrivateKeyBase64 = await sharedKeychainModule.getEncryptionKey();
                if (sharedPrivateKeyBase64 && sharedPrivateKeyBase64.trim().length > 0) {
                  console.log('[2FA] Restored encryption key from shared keychain');
                  encryptionKeysRef.current = {
                    privateKeyBase64: sharedPrivateKeyBase64.trim(),
                    publicKeyBase64: encryptionKeysRef.current?.publicKeyBase64 ?? '',
                    serverPublicKeyBase64: activeServerPublicKey,
                  };
                  derivedAesKeyRef.current = deriveAESKey(
                    sharedPrivateKeyBase64.trim(),
                    activeServerPublicKey
                  );
                  authRepairInProgressRef.current = false;
                  reconnectAttemptRef.current = 1;
                  setWebViewReloadKey((prev: number) => prev + 1);
                  return;
                }
              } catch (sharedKeyError) {
                console.warn(
                  '[2FA] Failed to restore encryption key from shared keychain:',
                  sharedKeyError
                );
              }
            }
            authRepairInProgressRef.current = false;
            if (typeof dialogBindings.bootstrapKeys === 'function') {
              try {
                console.log('[2FA] Attempting silent key bootstrap before forcing re-auth');
                const bootstrapped = await dialogBindings.bootstrapKeys();
                if (
                  bootstrapped &&
                  signingKeysRef.current?.privateKeyBase64 &&
                  encryptionKeysRef.current?.privateKeyBase64 &&
                  derivedAesKeyRef.current
                ) {
                  console.log('[2FA] Silent key bootstrap succeeded after missing local keys');
                  reconnectAttemptRef.current = 1;
                  setWebViewReloadKey((prev: number) => prev + 1);
                  return;
                }
              } catch (silentBootstrapError) {
                console.warn(
                  '[2FA] Silent key bootstrap failed after missing local keys:',
                  silentBootstrapError
                );
              }
            }
            if (isConnectionLost) {
              console.warn('[2FA] Keys not in SecureStore but had valid session - connection lost');
              setAgentsError(CONNECTION_LOST);
              setChatsError(CONNECTION_LOST);
            } else {
              console.warn('[2FA] Keys not in SecureStore, forcing re-auth');
              forceNewChallengeRef.current = true;
            }
            signingKeysRef.current = null;
            encryptionKeysRef.current = null;
            derivedAesKeyRef.current = null;
            void SecureStore.deleteItemAsync(SIGNING_KEYS_STORAGE_KEY).catch(() => {});
            void SecureStore.deleteItemAsync(ENCRYPTION_KEYS_STORAGE_KEY).catch(() => {});
            void SecureStore.deleteItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY).catch(() => {});
            remoteSessionTokenRef.current = null;
            closeChatModal();
          } catch (err) {
            console.warn('[2FA] Failed to check SecureStore:', err);
            authRepairInProgressRef.current = false;
            signingKeysRef.current = null;
            encryptionKeysRef.current = null;
            derivedAesKeyRef.current = null;
            forceNewChallengeRef.current = true;
            closeChatModal();
          }
        })();
        return;
      }

      if (parsed.type !== 'publicChatSessionStatus') {
        return;
      }

      const payload = parsed.payload ?? {};
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : null;
      if (!sessionId || payload.status !== 'completed') {
        return;
      }

      const handledSessions = handledSessionNotificationsRef.current;
      if (handledSessions.has(sessionId)) {
        return;
      }
      handledSessions.add(sessionId);

      try {
        let permissionStatus: string | null = notificationsEnabled ? 'granted' : null;
        if (!notificationsEnabled) {
          const existing = await Notifications.getPermissionsAsync();
          permissionStatus = existing.status;
          if (existing.status === 'granted') {
            setNotificationsEnabled(true);
          }
        }

        if (permissionStatus !== 'granted') {
          return;
        }

        const agentName =
          typeof payload.agentName === 'string' ? payload.agentName.trim() : undefined;
        const title =
          typeof payload.title === 'string' && payload.title.trim().length > 0
            ? payload.title
            : agentName && agentName.length > 0
              ? `${agentName} conversation`
              : 'Conversation complete';

        const body =
          agentName && agentName.length > 0
            ? `${agentName} finished responding.`
            : 'Chat session finished. Tap to review the answer.';

        const thumbnailUrl =
          typeof payload.thumbnailUrl === 'string' ? payload.thumbnailUrl.trim() : null;
        const absoluteThumbnailUrl = toAbsoluteUrl(thumbnailUrl);
        const attachments =
          absoluteThumbnailUrl && Platform.OS === 'ios'
            ? [{ identifier: 'preview', url: absoluteThumbnailUrl, type: 'image' as const }]
            : undefined;

        await Notifications.scheduleNotificationAsync({
          content: {
            title,
            body,
            data: {
              sessionId,
              agentId: payload.agentId ?? null,
              status: payload.status,
              thumbnailUrl: absoluteThumbnailUrl ?? null,
            },
            attachments,
          },
          trigger: null,
        });
      } catch (error) {
        console.warn('[notifications] Failed to schedule completion notification', error);
      }
    },
    [
      allowAnyDeviceForTwoFactorRef,
      authRepairInProgressRef,
      chatWebViewRef,
      closeChatModal,
      CONNECTION_LOST,
      deriveAESKey,
      dialogBindings,
      derivedAesKeyRef,
      encryptionKeysRef,
      ENCRYPTION_KEYS_STORAGE_KEY,
      forceNewChallengeRef,
      handledSessionNotificationsRef,
      hadValidSessionRef,
      inferSigningAlgorithm,
      logAppEvent,
      MAX_RECONNECT_ATTEMPTS,
      normalizeAgentIdForMatch,
      notificationsEnabled,
      openedAnywhereAccessDialogRef,
      reconnectAttemptRef,
      RECONNECT_BACKOFF_MS,
      reconnectTimeoutRef,
      remoteSessionIdRef,
      REMOTE_SESSION_ID_STORAGE_KEY,
      remoteSessionTokenRef,
      REMOTE_SESSION_TOKEN_STORAGE_KEY,
      renderedChatTargetKey,
      requestCameraPermission,
      requestMicrophonePermission,
      activeRemoteDeviceIdRef,
      remoteSessionByDeviceRef,
      setActiveChat,
      setAgentsError,
      setChatReady,
      setChatsError,
      setLoadedChatTargetKey,
      setNotificationsEnabled,
      setRemoteSessionCookieResetKey,
      setShowAnywhereAccessDialog,
      setTwoFactorChallenge,
      setTwoFactorCode,
      setTwoFactorError,
      setWebViewReloadKey,
      sharedKeychainModule,
      showAnywhereAccessDialog,
      signRawWithKey,
      signRequestWithKey,
      signingKeysRef,
      SIGNING_KEYS_STORAGE_KEY,
      suppressAutoTwoFactorDialogRef,
      syncRemoteSessionMapForActiveDevice,
      toAbsoluteUrl,
      twoFactorFlowRef,
    ]
  );

  return {
    handleWebViewMessage,
  };
}
