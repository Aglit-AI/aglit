import { useCallback } from 'react';
import { Platform } from 'react-native';
import type { WebViewMessageEvent } from 'react-native-webview';

import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';

import { injectSafeMobileJavaScript } from '../utils/mobileInjectedJavaScript';
import { useAnywhereAccessStore } from '../stores/anywhere-access-store';
import { useMobileActiveSessionsStore } from '../stores/mobile-active-sessions-store';
import { upsertMobileCachedConversation } from '../stores/mobile-home-resource-store';

const REMOTE_SESSION_TOKEN_STORAGE_KEY = 'aglit_remote_session_token';
const REMOTE_SESSION_ID_STORAGE_KEY = 'aglit_remote_session_id';
const SIGNING_KEYS_STORAGE_KEY = 'aglit_signing_keys';
const ENCRYPTION_KEYS_STORAGE_KEY = 'aglit_encryption_keys';
const REMOTE_SESSION_INVALIDATION_REASONS = new Set([
  'signing_key_missing',
  'signature_required',
  'invalid_signature',
  'missing_session',
  'invalid_session',
  'challenge_required',
  'encryption_required',
  'client_key_mismatch',
  'e2e_decrypt_failed',
  'no_signing_key',
]);

export function useMobileChatWebViewBridge(props: any) {
  const {
    chatWebViewRef,
    webViewRef,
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
    repairRemoteSessionAuth,
    setWebViewReloadKey,
    runtime,
    isRemoteSurface = false,
    closeCurrentView,
  } = props;
  const activeWebViewRef = webViewRef ?? chatWebViewRef;
  const closeActiveView =
    typeof closeCurrentView === 'function' ? closeCurrentView : closeChatModal;
  const closeForFatalAuthFailure = isRemoteSurface ? () => {} : closeActiveView;
  const showAnywhereAccessDialog = useAnywhereAccessStore(state => state.showAnywhereAccessDialog);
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
    pendingSilentTwoFactorRequestRef,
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
    resetRemoteAccessCredentials,
    logAppEvent,
  } = runtime;

  const markNativeChatSessionActive = (
    sessionId: string | null,
    agentId: string | null,
    title?: string | null
  ) => {
    const normalizedSessionId =
      typeof sessionId === 'string' && sessionId.trim().length > 0 ? sessionId.trim() : null;
    if (!normalizedSessionId) {
      return;
    }
    const normalizedAgentId =
      typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : null;
    const now = Date.now();
    upsertMobileCachedConversation({
      id: normalizedSessionId,
      agentId: normalizedAgentId ?? undefined,
      agentName:
        (typeof title === 'string' && title.trim().length > 0 ? title.trim() : null) ??
        normalizedAgentId ??
        'Assistant',
      title:
        (typeof title === 'string' && title.trim().length > 0 ? title.trim() : null) ??
        'Active chat',
      lastActivity: new Date(now).toISOString(),
      status: 'active',
    });
    useMobileActiveSessionsStore.getState().setActiveSessions(previous => {
      const next = new Map(previous);
      const existing = next.get(normalizedSessionId);
      next.set(normalizedSessionId, {
        ...existing,
        streamId: existing?.streamId ?? normalizedSessionId,
        sessionId: normalizedSessionId,
        agentId: normalizedAgentId ?? existing?.agentId ?? '',
        startTime: existing?.startTime ?? now,
        status: 'active',
        lastActivity: now,
        agentName: existing?.agentName ?? normalizedAgentId ?? 'Assistant',
        title:
          (typeof title === 'string' && title.trim().length > 0 ? title.trim() : null) ??
          existing?.title ??
          'Active chat',
        hasPendingApproval: existing?.hasPendingApproval === true,
      });
      return next;
    });
  };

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

      if (parsed.type === 'mobileInjectedJavaScriptError') {
        console.warn('[MobileInjectedJavaScriptError]', {
          label: parsed.label ?? null,
          message: parsed.message ?? null,
          stack: parsed.stack ?? null,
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
          remoteAuthDebug: parsed.remoteAuthDebug,
          remoteTerminalDebug: parsed.remoteTerminalDebug,
          remoteComputerDebug: parsed.remoteComputerDebug,
          remoteDesktopWebRtcDebug: parsed.remoteDesktopWebRtcDebug,
          sourceMarker:
            parsed.mainDebug && typeof parsed.mainDebug === 'object'
              ? (parsed.mainDebug as { sourceMarker?: unknown }).sourceMarker
              : null,
          title: parsed.title,
          text: parsed.text,
        });
        if (parsed.remoteComputerDebug || parsed.remoteDesktopWebRtcDebug || parsed.videoState) {
          try {
            console.log(
              '[webViewDocumentState:remoteSurface]',
              JSON.stringify({
                remoteComputerDebug: parsed.remoteComputerDebug ?? null,
                remoteDesktopWebRtcDebug: parsed.remoteDesktopWebRtcDebug ?? null,
                videoState: parsed.videoState ?? null,
                visibilityState: parsed.visibilityState ?? null,
                isSecureContext: parsed.isSecureContext ?? null,
              })
            );
          } catch {
            // Best-effort diagnostics only.
          }
        }
        return;
      }

      if (parsed.type === 'remoteTerminalDebug') {
        console.log('[remoteTerminalDebug]', parsed.remoteTerminalDebug);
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
        if (activeWebViewRef.current?.injectJavaScript) {
          const detailJson = JSON.stringify({ granted });
          injectSafeMobileJavaScript(
            activeWebViewRef.current,
            'camera-permission-response',
            `window.dispatchEvent(new CustomEvent('aglit-native-camera-permission', { detail: ${detailJson} })); true;`
          );
        }
        return;
      }
      if (parsed.type === 'requestMicrophonePermission') {
        const granted = await requestMicrophonePermission();
        logAppEvent('microphone_permission_requested', { granted });
        if (activeWebViewRef.current?.injectJavaScript) {
          const detailJson = JSON.stringify({ granted });
          injectSafeMobileJavaScript(
            activeWebViewRef.current,
            'microphone-permission-response',
            `window.dispatchEvent(new CustomEvent('aglit-native-microphone-permission', { detail: ${detailJson} })); true;`
          );
        }
        return;
      }

      if (parsed.type === 'REMOTE_CHAT_READY') {
        console.log('[chat] REMOTE_CHAT_READY received', {
          targetKey: renderedChatTargetKey,
          isRemoteSurface,
          sessionId: parsed.sessionId ?? null,
          agentId: parsed.agentId ?? null,
        });
        if (renderedChatTargetKey) {
          setLoadedChatTargetKey(renderedChatTargetKey);
        }
        if (!isRemoteSurface) {
          const nextSessionId = typeof parsed.sessionId === 'string' ? parsed.sessionId.trim() : '';
          const nextAgentId = normalizeAgentIdForMatch(
            typeof parsed.agentId === 'string' ? parsed.agentId : null
          );
          if (nextSessionId) {
            setActiveChat((previous: any) => {
              if (!previous) {
                return previous;
              }
              const previousAgentId = normalizeAgentIdForMatch(previous.agentId);
              if (nextAgentId && previousAgentId && nextAgentId !== previousAgentId) {
                return previous;
              }
              if (previous.sessionId === nextSessionId) {
                return previous;
              }
              return {
                ...previous,
                sessionId: nextSessionId,
              };
            });
            markNativeChatSessionActive(nextSessionId, nextAgentId);
          }
        }
        setChatReady(true);
        logAppEvent('chat_webview_ready');
        return;
      }

      if (parsed.type === 'mobileBackTapped') {
        logAppEvent('chat_mobile_back_tapped');
        closeActiveView();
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
        if (isRemoteSurface) {
          return;
        }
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
        if (nextSessionId) {
          markNativeChatSessionActive(nextSessionId, nextAgentId);
        }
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

        if (activeWebViewRef.current?.injectJavaScript && id) {
          const payload = JSON.stringify({
            id,
            signature,
            error: errorMessage,
          });
          injectSafeMobileJavaScript(
            activeWebViewRef.current,
            'sign-response',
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
        const reason =
          typeof parsed.detail?.reason === 'string' ? parsed.detail.reason.trim() : '';
        if (!reason || !REMOTE_SESSION_INVALIDATION_REASONS.has(reason)) {
          console.warn('[2FA] Auth required from WebView, reason:', reason);
          console.warn('[2FA] Auth event without actionable reason; leaving current state intact');
          return;
        }

        if (authRepairInProgressRef.current) {
          console.log('[2FA] Remote auth reset already in progress, ignoring duplicate event');
          return;
        }

        const canRepairSilently =
          reason === 'client_key_mismatch' || reason === 'e2e_decrypt_failed';
        const shouldKeepSilentRefreshMounted =
          pendingSilentTwoFactorRequestRef.current &&
          (reason === 'invalid_session' ||
            reason === 'missing_session' ||
            reason === 'encryption_required' ||
            reason === 'no_signing_key');
        if (shouldKeepSilentRefreshMounted) {
          console.warn('[2FA] Ignoring transient auth event during silent refresh', {
            reason,
            isRemoteSurface,
          });
          return;
        }
        console.warn(
          canRepairSilently
            ? '[2FA] Remote session material rejected; attempting silent repair'
            : '[2FA] Remote session material rejected; clearing device auth',
          { reason }
        );
        if (reconnectTimeoutRef.current) {
          clearTimeout(reconnectTimeoutRef.current);
          reconnectTimeoutRef.current = null;
        }
        authRepairInProgressRef.current = true;
        reconnectAttemptRef.current = 0;
        forceNewChallengeRef.current = true;

        if (canRepairSilently) {
          const repaired =
            typeof repairRemoteSessionAuth === 'function'
              ? await Promise.race([
                  repairRemoteSessionAuth(reason),
                  new Promise<boolean>(resolve => {
                    setTimeout(() => resolve(false), 3500);
                  }),
                ])
              : false;
          console.log('[2FA] Remote session silent repair result', {
            reason,
            repaired,
            isRemoteSurface,
          });
          if (repaired) {
            setTwoFactorChallenge(null);
            setTwoFactorCode('');
            setTwoFactorError(null);
            autoTwoFactorRequestedRef.current = false;
            openedAnywhereAccessDialogRef.current = false;
            setShowAnywhereAccessDialog(false);
            setRemoteSessionCookieResetKey((value: number) => value + 1);
            if (typeof setWebViewReloadKey === 'function') {
              setWebViewReloadKey((value: number) => value + 1);
            } else if (activeWebViewRef.current?.reload) {
              activeWebViewRef.current.reload();
            }
            authRepairInProgressRef.current = false;
            return;
          }

          console.warn('[2FA] Remote session repair deferred to silent auth refresh', {
            reason,
            isRemoteSurface,
          });
          pendingSilentTwoFactorRequestRef.current = true;
          setTwoFactorChallenge(null);
          setTwoFactorCode('');
          setTwoFactorError(null);
          autoTwoFactorRequestedRef.current = false;
          openedAnywhereAccessDialogRef.current = false;
          setShowAnywhereAccessDialog(false);
          setRemoteSessionCookieResetKey((value: number) => value + 1);
          reconnectTimeoutRef.current = setTimeout(() => {
            if (typeof setWebViewReloadKey === 'function') {
              setWebViewReloadKey((value: number) => value + 1);
            } else if (activeWebViewRef.current?.reload) {
              activeWebViewRef.current.reload();
            }
          }, 1200);
          authRepairInProgressRef.current = false;
          return;
        }

        signingKeysRef.current = null;
        encryptionKeysRef.current = null;
        derivedAesKeyRef.current = null;
        remoteSessionIdRef.current = null;
        remoteSessionTokenRef.current = null;

        if (typeof resetRemoteAccessCredentials === 'function') {
          resetRemoteAccessCredentials(reason);
        } else {
          void SecureStore.deleteItemAsync(SIGNING_KEYS_STORAGE_KEY).catch(() => {});
          void SecureStore.deleteItemAsync(ENCRYPTION_KEYS_STORAGE_KEY).catch(() => {});
          void SecureStore.deleteItemAsync(REMOTE_SESSION_ID_STORAGE_KEY).catch(() => {});
          void SecureStore.deleteItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY).catch(() => {});
          if (sharedKeychainModule?.deleteEncryptionKey) {
            void sharedKeychainModule.deleteEncryptionKey().catch((err: unknown) => {
              console.warn('[2FA] Failed to clear shared encryption key:', err);
            });
          }
          setRemoteSessionCookieResetKey((value: number) => value + 1);
        }

        setTwoFactorChallenge(null);
        setTwoFactorCode('');
        setTwoFactorError(null);
        autoTwoFactorRequestedRef.current = false;
        openedAnywhereAccessDialogRef.current = true;
        closeForFatalAuthFailure();
        setShowAnywhereAccessDialog(true);
        authRepairInProgressRef.current = false;
        return;
      }

      if (parsed.type !== 'publicChatSessionStatus') {
        return;
      }

      if (isRemoteSurface) {
        return;
      }

      const payload = parsed.payload ?? {};
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : null;
      if (!sessionId || payload.status !== 'completed') {
        return;
      }
      upsertMobileCachedConversation({
        id: sessionId,
        agentId: typeof payload.agentId === 'string' ? payload.agentId : undefined,
        agentName: typeof payload.agentName === 'string' ? payload.agentName : undefined,
        title: typeof payload.title === 'string' ? payload.title : undefined,
        lastActivity:
          typeof payload.completedAt === 'string' ? payload.completedAt : new Date().toISOString(),
        status: 'completed',
        recentPreviewFramePath:
          typeof payload.thumbnailUrl === 'string' ? payload.thumbnailUrl : undefined,
        sessionContext:
          typeof payload.thumbnailUrl === 'string'
            ? { recentPreviewFramePath: payload.thumbnailUrl }
            : undefined,
      });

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
      activeWebViewRef,
      closeChatModal,
      closeActiveView,
      closeForFatalAuthFailure,
      deriveAESKey,
      derivedAesKeyRef,
      encryptionKeysRef,
      ENCRYPTION_KEYS_STORAGE_KEY,
      forceNewChallengeRef,
      handledSessionNotificationsRef,
      inferSigningAlgorithm,
      logAppEvent,
      normalizeAgentIdForMatch,
      notificationsEnabled,
      openedAnywhereAccessDialogRef,
      pendingSilentTwoFactorRequestRef,
      reconnectAttemptRef,
      reconnectTimeoutRef,
      resetRemoteAccessCredentials,
      repairRemoteSessionAuth,
      remoteSessionIdRef,
      REMOTE_SESSION_ID_STORAGE_KEY,
      remoteSessionTokenRef,
      REMOTE_SESSION_TOKEN_STORAGE_KEY,
      renderedChatTargetKey,
      requestCameraPermission,
      requestMicrophonePermission,
      isRemoteSurface,
      setActiveChat,
      setChatReady,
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
