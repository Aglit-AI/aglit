import { REMOTE_SESSION_TOKEN_STORAGE_KEY, REMOTE_SESSION_ID_STORAGE_KEY, SIGNING_KEYS_STORAGE_KEY, ENCRYPTION_KEYS_STORAGE_KEY } from '../config/mobileStorageKeys';
import { buildMobileSessionMaterialScript } from '../utils/mobileSessionMaterialScript';
import { signVerifiedMobileDeviceRequest } from '../utils/signVerifiedMobileDeviceRequest';
import { assertMobileRequestProof } from '../utils/mobileRequestProof';
import { verifyNativeClientEnrollment } from '../utils/mobileDeviceIdentity';
import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { AppState, DeviceEventEmitter, NativeEventEmitter, Platform } from 'react-native';
import type { WebViewMessageEvent } from 'react-native-webview';

import * as ExpoCrypto from 'expo-crypto';
import { keepScreenOnForLargeSend } from '../utils/largeSendKeepAwake';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { readChatSessionTarget } from '@aglit-ai/types';
import {
  decideRemoteSessionRepair,
  isRemoteSessionSetupRequiredReason,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';

import { injectSafeMobileJavaScript } from '../utils/mobileInjectedJavaScript';
import { TRUSTED_MOBILE_WEB_ORIGIN } from '../config/mobileWebViewSecurity';
import { REMOTE_ACCESS_API_URL } from '../config/mobileRuntimeConfig';
import { isTrustedMobileWebUrl, publicMobileSigningMaterial, publicMobileEncryptionMaterial } from '../utils/mobileWebViewSecurity';
import { createMobileNativeWebAuthn } from '../utils/mobileNativeWebAuthn';
import { createMobileNativeCrypto } from '../utils/mobileNativeCrypto';
import { MobileVoiceSessionModule } from '../config/mobileAppConstants';
import { useAnywhereAccessStore } from '../stores/anywhere-access-store';
import { useMobileActiveSessionsStore } from '../stores/mobile-active-sessions-store';
import { upsertMobileCachedConversation } from '../stores/mobile-home-resource-store';
import { reconcileNotificationChatTargetForSession } from '../utils/mobileNotificationChatTarget';
import { shouldIgnoreRemoteSessionAuthEventForChat } from '../utils/mobileRemoteSessionAuthEvents';
import { resolveTargetDeviceId } from '../utils/mobileRemoteSessionTarget';
import { setOwnDeviceVerificationActive } from '../notifications/mobileSignInChallenge';
import { deliverMobileEmployeeRouteTarget } from '../utils/mobileRemoteRouteChange';
import {
  applyMobileWebViewRuntimeFailureRecovery,
  shouldRecoverMobileWebViewHydration,
} from '../utils/mobileWebViewRuntimeRecovery';

// The name itself becomes a Firebase dimension. Never use arbitrary WebView text here.
const mobileConsoleEvents = new Set([
  'page_view', 'tool_execution', 'browser_visited', 'provider_error', 'chat_session_start',
  'chat_session_end', 'message_sent', 'chat_respond_to_user', 'agent_usage', 'feature_usage',
  'mcp_server', 'remote_access', 'app_handled_error', 'app_unhandled_error',
  'app_unhandled_rejection', 'chat_attachment_failed', 'chat_attachment_preview_opened',
  'chat_attachment_removed', 'chat_attachment_selected', 'chat_created',
  'chat_header_approval_mode_changed', 'chat_input_lag_detected', 'chat_provider_chip_clicked',
  'chat_queue_dialog_closed', 'chat_queue_dialog_opened', 'chat_quota_notice_clicked',
  'chat_settings_opened', 'chat_sketch_attach_clicked', 'chat_sketch_attach_failed',
  'chat_sketch_attach_succeeded', 'chat_speak_button_clicked', 'chat_stop_button_clicked',
  'chat_title_edit_started', 'chat_title_save_clicked', 'chat_title_save_failed',
  'chat_title_save_succeeded', 'chat_window_close_clicked', 'download_click',
  'remote_chat_email_login_prompt_shown', 'session_provider_settings_changed',
]);

const MOBILE_COMPOSER_DRAFT_STORAGE_PREFIX = 'aglit_mobile_composer_draft_';

type MobileComposerDraftWriteState = {
  draft: string;
  draftScopeKey: string;
  writePromise: Promise<void> | null;
};

const mobileComposerDraftWriteStates = new Map<string, MobileComposerDraftWriteState>();

const buildMobileComposerDraftStorageKey = (draftKey: string): string => {
  let hash = 2_166_136_261;
  for (let index = 0; index < draftKey.length; index += 1) {
    hash ^= draftKey.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return `${MOBILE_COMPOSER_DRAFT_STORAGE_PREFIX}${(hash >>> 0).toString(16)}`;
};

const persistMobileComposerDraft = async (
  storageKey: string,
  draftScopeKey: string,
  draft: string
): Promise<void> => {
  const existing = mobileComposerDraftWriteStates.get(storageKey);
  const state: MobileComposerDraftWriteState = existing ?? {
    draft,
    draftScopeKey,
    writePromise: null,
  };
  state.draft = draft;
  state.draftScopeKey = draftScopeKey;
  mobileComposerDraftWriteStates.set(storageKey, state);

  if (!state.writePromise) {
    state.writePromise = (async () => {
      let persistedDraft: string | null = null;
      while (persistedDraft !== state.draft) {
        const nextDraft: string = state.draft;
        if (nextDraft) {
          await SecureStore.setItemAsync(
            storageKey,
            JSON.stringify({ draftScopeKey: state.draftScopeKey, draft: nextDraft })
          );
        } else {
          await SecureStore.deleteItemAsync(storageKey);
        }
        persistedDraft = nextDraft;
      }
    })().finally(() => {
      state.writePromise = null;
      if (mobileComposerDraftWriteStates.get(storageKey) === state) {
        mobileComposerDraftWriteStates.delete(storageKey);
      }
    });
  }

  await state.writePromise;
};

let lastIgnoredChatAuthEventAt = 0;

export function useMobileChatWebViewBridge(props: any) {
  const {
    chatWebViewRef,
    webViewRef,
    nativeSessionScopeRef,
    onNativeDeviceRead,
    remoteSessionByDeviceRef,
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
    acceptWebSessionSnapshot,
    onWebSessionRepairResult,
    closeChatModal,
    toAbsoluteUrl,
    setRemoteSessionCookieResetKey,
    setLoadedChatTargetKey,
    setChatReady,
    setActiveChat,
    setNotificationChatTarget,
    normalizeEmployeeIdForMatch,
    setNotificationsEnabled,
    buildAuthHeaders,
    transferPublicAuthSession,
    repairRemoteSessionAuth,
    runtime,
    isRemoteSurface = false,
    mountedChatTarget,
    closeCurrentView,
    setRemoteSurfaceChatOpen,
    setWebViewDebugLabel,
    onMobileDesktopStreamStateChange,
    onMobileSessionReplyResult,
    onMobileRemoteRouteChanged,
    onMobileExternalRouteApplied,
    clearAuthState,
    onNativeRealtimeVoiceMessage,
  } = props;
  const activeWebViewRef = webViewRef ?? chatWebViewRef;
  const runtimeErrorRecoveryKeyRef = useRef<string | null>(null);
  const runtimeHasHydratedRef = useRef(false);
  const mobileDesktopStreamFullscreenRef = useRef<boolean | null>(null);
  const closeActiveView =
    typeof closeCurrentView === 'function' ? closeCurrentView : closeChatModal;
  const closeForFatalAuthFailure = isRemoteSurface ? () => {} : closeActiveView;
  const reconcileNotificationSessionTarget = useCallback(
    (sessionId: string, employeeId: string | null) => {
      if (typeof setNotificationChatTarget !== 'function') {
        return;
      }
      const deviceId = resolveTargetDeviceId(
        mountedChatTarget,
        runtime.activeRemoteDeviceIdRef?.current
      );
      setNotificationChatTarget((previous: any) =>
        reconcileNotificationChatTargetForSession(previous, {
          deviceId,
          sessionId,
          employeeId,
        })
      );
    },
    [mountedChatTarget, runtime.activeRemoteDeviceIdRef, setNotificationChatTarget]
  );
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
  const nativeCryptoContextRef = useRef<any>(null);
  const nativeDeviceReadCountRef = useRef(0);
  // Settings can run for a minute, so they are counted apart from chat reads and approvals.
  const nativeDeviceSettingsCountRef = useRef(0);
  const nativeDeviceSettingsCancelRef = useRef(new Map<string, AbortController>());
  // Requests the page may have posted twice (postUntilAnswered in useMobileWebViewBridgeScript).
  const receivedRequestsRef = useRef(new Set<string>());
  nativeCryptoContextRef.current = () => {
    const scope = nativeSessionScopeRef?.current;
    const candidate = scope?.deviceId ? remoteSessionByDeviceRef?.current?.[scope.deviceId] : null;
    const session = candidate?.verifiedAccountId === scope?.accountId &&
      /^[0-9a-f]{64}$/.test(candidate?.verifiedIdentityFingerprint ?? '') ? candidate : null;
    return {
      scopeId: scope?.scopeId ?? '', accountId: scope?.accountId ?? null,
      deviceId: scope?.deviceId ?? null, sessionId: session?.sessionId ?? null,
      sessionToken: session?.sessionToken ?? null,
      privateKeyBase64: encryptionKeysRef.current?.privateKeyBase64,
      publicKeyBase64: encryptionKeysRef.current?.publicKeyBase64,
      serverPublicKeyBase64: session?.serverPublicKey,
    };
  };
  const nativeCryptoRef = useRef<ReturnType<typeof createMobileNativeCrypto> | null>(null);
  if (!nativeCryptoRef.current) {
    nativeCryptoRef.current = createMobileNativeCrypto(() => nativeCryptoContextRef.current());
  }

  const nativeWebAuthnRef = useRef<ReturnType<typeof createMobileNativeWebAuthn> | null>(null);
  useEffect(() => {
    const bridge = createMobileNativeWebAuthn(() => {
      const context = nativeCryptoContextRef.current();
      return { scopeId: context.scopeId, accountId: context.accountId, deviceId: context.deviceId,
        sessionId: context.sessionId, sessionToken: context.sessionToken };
    });
    nativeWebAuthnRef.current = bridge;
    return () => { bridge.dispose(); if (nativeWebAuthnRef.current === bridge) nativeWebAuthnRef.current = null; };
  }, []);

  const markNativeChatSessionActive = (
    sessionId: string | null,
    employeeId: string | null,
    title?: string | null
  ) => {
    const normalizedSessionId =
      typeof sessionId === 'string' && sessionId.trim().length > 0 ? sessionId.trim() : null;
    if (!normalizedSessionId) {
      return;
    }
    const normalizedEmployeeId =
      typeof employeeId === 'string' && employeeId.trim().length > 0 ? employeeId.trim() : null;
    const now = Date.now();
    upsertMobileCachedConversation({
      id: normalizedSessionId,
      employeeId: normalizedEmployeeId ?? undefined,
      agentName:
        (typeof title === 'string' && title.trim().length > 0 ? title.trim() : null) ??
        normalizedEmployeeId ??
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
        employeeId: normalizedEmployeeId ?? existing?.employeeId ?? '',
        startTime: existing?.startTime ?? now,
        status: 'active',
        lastActivity: now,
        agentName: existing?.agentName ?? normalizedEmployeeId ?? 'Assistant',
        title:
          (typeof title === 'string' && title.trim().length > 0 ? title.trim() : null) ??
          existing?.title ??
          'Active chat',
        hasPendingApproval: existing?.hasPendingApproval === true,
      });
      return next;
    });
  };

  useEffect(() => {
    runtimeErrorRecoveryKeyRef.current = null;
    runtimeHasHydratedRef.current = false;
  }, [renderedChatTargetKey]);

  const recoverFromWebViewRuntimeFailure = useCallback(
    (kind: string, detail: unknown, sourceIsRemoteSurface = isRemoteSurface) => {
      runtimeErrorRecoveryKeyRef.current = applyMobileWebViewRuntimeFailureRecovery({
        sourceIsRemoteSurface,
        renderedChatTargetKey,
        kind,
        detail,
        previousRecoveryKey: runtimeErrorRecoveryKeyRef.current,
        hasHydrated: runtimeHasHydratedRef.current,
        markNotReady: () => {
          if (typeof setChatReady === 'function') {
            setChatReady(false);
          }
        },
        notifyWebView: () => {
          if (activeWebViewRef.current?.injectJavaScript) {
            injectSafeMobileJavaScript(
              activeWebViewRef.current,
              'webview-runtime-failure-observed',
              `
                window.dispatchEvent(new CustomEvent('aglitMobileBridgeRuntimeUpdated', {
                  detail: {
                    source: 'webViewRuntimeFailureObserved',
                    kind: ${JSON.stringify(kind)}
                  }
                }));
                true;
              `
            );
          }
        },
      });
    },
    [
      activeWebViewRef,
      isRemoteSurface,
      renderedChatTargetKey,
      setChatReady,
      setLoadedChatTargetKey,
    ]
  );

  const handleWebViewMessage = useCallback(
    async (
      event: WebViewMessageEvent,
      sourceWebViewRef?: MutableRefObject<any> | null,
      options?: { isRemoteSurface?: boolean }
    ) => {
      if (!event?.nativeEvent?.data || Platform.OS === 'web' ||
          !isTrustedMobileWebUrl(event.nativeEvent.url, TRUSTED_MOBILE_WEB_ORIGIN)) {
        return;
      }
      const responseWebViewRef = sourceWebViewRef ?? activeWebViewRef;
      const messageIsRemoteSurface = options?.isRemoteSurface ?? isRemoteSurface;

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

      if ((parsed.type === 'signRequest' || parsed.type === 'remoteSessionCrypto') &&
          typeof parsed.id === 'string') {
        // Signing ids restart in a new document, so the nonce tells them apart.
        const key = `${parsed.type}:${parsed.id}:${typeof parsed.nonce === 'string' ? parsed.nonce : ''}`;
        const seen = receivedRequestsRef.current;
        if (seen.has(key)) return;
        seen.add(key);
        if (seen.size > 500) seen.delete(seen.values().next().value as string);
      }

      if (event.nativeEvent.data.length >= 64 * 1024 && (parsed.type === 'signRequest' ||
          (parsed.type === 'remoteSessionCrypto' && parsed.operation === 'encrypt'))) {
        keepScreenOnForLargeSend(event.nativeEvent.data.length);
      }

      if (parsed.type === 'mobileExternalRouteApplied') {
        onMobileExternalRouteApplied?.(parsed);
        return;
      }

      if (parsed.type === 'nativeWebAuthn') {
        if (typeof parsed.id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(parsed.id) || !responseWebViewRef.current) return;
        const destination = responseWebViewRef.current;
        let result: unknown = null;
        let error: string | null = null;
        try {
          if (!nativeWebAuthnRef.current) throw new Error('NotSupportedError');
          result = await nativeWebAuthnRef.current.request(parsed);
        } catch (failure) {
          const reason = failure instanceof Error ? failure.message : 'NotAllowedError';
          error = ['AbortError','SecurityError','NotSupportedError','InvalidStateError','DataError','NotAllowedError'].includes(reason) ? reason : 'NotAllowedError';
        }
        if (responseWebViewRef.current !== destination) return;
        injectSafeMobileJavaScript(destination, 'native-webauthn-response',
          `window.__AGLIT_HANDLE_NATIVE_WEB_AUTHN_RESPONSE__ && window.__AGLIT_HANDLE_NATIVE_WEB_AUTHN_RESPONSE__(${JSON.stringify({ id: parsed.id, result, error })}); true;`);
        return;
      }

      if (parsed.type === 'remoteSessionCrypto') {
        const id = typeof parsed.id === 'string' ? parsed.id : null;
        const destination = responseWebViewRef.current;
        if (!id || !destination) return;
        let result: unknown = null;
        let error: string | null = null;
        try {
          if (parsed.operation === 'commitBootstrap') {
            const scope = nativeSessionScopeRef?.current;
            if (!scope?.accountId || parsed.scopeId !== scope.scopeId || parsed.deviceId !== scope.deviceId ||
                parsed.payload?.scopeId !== scope.scopeId || parsed.payload?.deviceId !== scope.deviceId) {
              throw new Error('native_crypto_scope_mismatch');
            }
            if (!acceptWebSessionSnapshot || !await acceptWebSessionSnapshot(parsed.payload)) {
              throw new Error('native_crypto_bootstrap_rejected');
            }
            result = true;
          } else {
            result = await nativeCryptoRef.current!.request(parsed);
          }
        } catch (failure) {
          error = failure instanceof Error ? failure.message : 'native_crypto_failed';
        }
        if (responseWebViewRef.current !== destination) return;
        injectSafeMobileJavaScript(destination, 'native-crypto-response',
          `window.__AGLIT_HANDLE_MOBILE_CRYPTO_RESPONSE__ && window.__AGLIT_HANDLE_MOBILE_CRYPTO_RESPONSE__(${JSON.stringify({ id, result, error })}); true;`);
        return;
      }

      if (parsed.type === 'nativeDeviceSettingsCancel') {
        nativeDeviceSettingsCancelRef.current.get(parsed.id)?.abort();
        return;
      }

      if (parsed.type === 'nativeDeviceAssetRead' || parsed.type === 'nativeDeviceRecentChats' ||
          parsed.type === 'nativeDeviceTaskCancel' || parsed.type === 'nativeDeviceTaskList' ||
          parsed.type === 'nativeDeviceSettings' ||
          parsed.type === 'nativeNotificationDeviceAction') {
        const destination = responseWebViewRef.current;
        if (!destination || typeof parsed.id !== 'string' || !/^[A-Za-z0-9-]{1,100}$/.test(parsed.id)) return;
        let result: unknown = null;
        let error: { message: string; status: number; code?: string } | null = null;
        const settings = parsed.type === 'nativeDeviceSettings';
        const count = settings ? nativeDeviceSettingsCountRef : nativeDeviceReadCountRef;
        const admitted = count.current < 4;
        if (admitted) count.current += 1;
        const cancel = new AbortController();
        if (settings) nativeDeviceSettingsCancelRef.current.set(parsed.id, cancel);
        try {
          if (!admitted) throw Object.assign(new Error('native_read_busy'), { status: 429 });
          if (typeof onNativeDeviceRead !== 'function') throw Object.assign(new Error('native_read_unavailable'), { status: 403 });
          result = await onNativeDeviceRead(parsed, false, cancel.signal);
        } catch (failure) {
          const status = Number((failure as { status?: unknown })?.status);
          const reason = failure instanceof Error ? failure.message.slice(0, 160) : 'unknown';
          console.warn('[native-device-read] failed', parsed.type, status, reason,
            typeof parsed.deviceId === 'string' ? parsed.deviceId.slice(0, 128) : 'unknown',
            (failure as { diagnostic?: unknown } | null)?.diagnostic ?? '');
          // The page may call a change refused only when the computer itself answered.
          const code = !settings ? undefined
            : status === 428 || /^(?:Device pairing required|verified_device_session_required|Device authentication failed HTTP 401\b)/.test(reason)
            ? 'MOBILE_DEVICE_VERIFICATION_REQUIRED'
            : reason === 'native_read_busy' ? 'native_request_not_sent'
            : (failure as { diagnostic?: unknown } | null)?.diagnostic === 'reason=desktop_updating' ? 'desktop_updating'
            : /^(?:native_asset_read_failed_|Device authentication failed HTTP )\d{3}\b/.test(reason) ? 'device_answered' : undefined;
          error = { message: parsed.type === 'nativeDeviceTaskCancel' ? 'Device action could not be confirmed' : 'Device read failed',
            status: Number.isInteger(status) && status >= 400 && status <= 599 ? status : 403,
            ...(code ? { code } : {}) };
        } finally {
          if (admitted) count.current -= 1;
          if (settings) nativeDeviceSettingsCancelRef.current.delete(parsed.id);
        }
        if (responseWebViewRef.current !== destination) return;
        injectSafeMobileJavaScript(destination, 'native-device-read-response',
          `window.__AGLIT_HANDLE_NATIVE_DEVICE_READ_RESPONSE__ && window.__AGLIT_HANDLE_NATIVE_DEVICE_READ_RESPONSE__(${JSON.stringify({ id: parsed.id, result, error })}); true;`);
        return;
      }

      if (parsed.type === 'mobileOpenAccountSettings') {
        if (AppState.currentState === 'active' && responseWebViewRef.current) DeviceEventEmitter.emit('mobileOpenAccountSettings');
        return;
      }
      if (parsed.type === 'mobileAccountSignOut') {
        if (typeof clearAuthState === 'function') {
          await clearAuthState(parsed.enrollmentPending === true
            ? 'Signed out here. Team device revocation is pending or could not be confirmed.'
            : undefined, { explicitSignOut: true });
        }
        return;
      }

      if (deliverMobileEmployeeRouteTarget(parsed, onMobileRemoteRouteChanged)) {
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
        recoverFromWebViewRuntimeFailure('runtime-error', parsed.message, messageIsRemoteSurface);
        return;
      }

      if (parsed.type === 'webViewUnhandledRejection') {
        console.warn('[WebViewUnhandledRejection]', {
          reason: parsed.reason,
        });
        recoverFromWebViewRuntimeFailure(
          'unhandled-rejection',
          parsed.reason,
          messageIsRemoteSurface
        );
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
        });
        return;
      }

      if (parsed.type === 'mobileDesktopStreamState') {
        const fullscreen = parsed.fullscreen === true;
        if (mobileDesktopStreamFullscreenRef.current === fullscreen) {
          return;
        }
        mobileDesktopStreamFullscreenRef.current = fullscreen;
        if (typeof onMobileDesktopStreamStateChange === 'function') {
          onMobileDesktopStreamStateChange(fullscreen);
        }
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
        if (parsed.hasMainDebug === true) {
          if (!messageIsRemoteSurface) runtimeHasHydratedRef.current = true;
          if (typeof setChatReady === 'function') {
            setChatReady(true, mountedChatTarget);
          }
        } else if (
          shouldRecoverMobileWebViewHydration({
            hasMainDebug: parsed.hasMainDebug,
            hasEmployeeSelector: parsed.hasEmployeeSelector,
            hasAuthChallenge: parsed.hasAuthChallenge,
            bridgeElapsedMs: parsed.bridgeElapsedMs,
          })
        ) {
          recoverFromWebViewRuntimeFailure(
            'hydration-timeout',
            typeof parsed.href === 'string' ? parsed.href : 'unknown-route',
            messageIsRemoteSurface
          );
        }
        if (typeof setWebViewDebugLabel === 'function') {
          const videos = Array.isArray(parsed.videoState) ? parsed.videoState : [];
          const firstVideo = videos[0] as
            | {
                readyState?: unknown;
                currentTime?: unknown;
                videoWidth?: unknown;
                videoHeight?: unknown;
                hasSrcObject?: unknown;
              }
            | undefined;
          const webRtcDebug =
            parsed.remoteDesktopWebRtcDebug && typeof parsed.remoteDesktopWebRtcDebug === 'object'
              ? (parsed.remoteDesktopWebRtcDebug as {
                  viewerSteps?: unknown;
                  player?: {
                    hasRemoteStream?: unknown;
                    hasRenderableVideo?: unknown;
                    hasConnectedRemoteVideoTrack?: unknown;
                    showFallbackFrame?: unknown;
                    webRtcConnected?: unknown;
                  };
                })
              : null;
          const mainDebug =
            parsed.mainDebug && typeof parsed.mainDebug === 'object'
              ? (parsed.mainDebug as {
                  sourceMarker?: unknown;
                  remoteScopedAgentReady?: unknown;
                })
              : null;
          const streamDebug =
            parsed.newChatStreamDebug && typeof parsed.newChatStreamDebug === 'object'
              ? (parsed.newChatStreamDebug as {
                  startStreamCount?: unknown;
                  visibleConfiguredStreamIds?: unknown;
                  focusedConfiguredStreamIds?: unknown;
                  primaryStreamId?: unknown;
                  liveStreamIds?: unknown;
                })
              : null;
          const viewerSteps = Array.isArray(webRtcDebug?.viewerSteps)
            ? webRtcDebug.viewerSteps
            : [];
          const lastStep = viewerSteps.at(-1) as
            | { step?: unknown; webrtcSessionId?: unknown }
            | undefined;
          const player = webRtcDebug?.player;
          const href = typeof parsed.href === 'string' ? parsed.href : '';
          const route = href ? href.replace(/^https?:\/\/[^/]+/, '') : 'unknown-route';
          const videoSummary = firstVideo
            ? `v=${firstVideo.videoWidth ?? 0}x${firstVideo.videoHeight ?? 0} t=${Number(
                firstVideo.currentTime ?? 0
              ).toFixed(
                1
              )} rs=${firstVideo.readyState ?? 'n/a'} src=${firstVideo.hasSrcObject ? 1 : 0}`
            : 'v=none';
          const playerSummary = player
            ? `remote=${player.hasRemoteStream ? 1 : 0} track=${
                player.hasConnectedRemoteVideoTrack ? 1 : 0
              } render=${player.hasRenderableVideo ? 1 : 0} fallback=${
                player.showFallbackFrame ? 1 : 0
              } connected=${player.webRtcConnected ? 1 : 0}`
            : 'player=none';
          const stepSummary =
            typeof lastStep?.step === 'string'
              ? `step=${lastStep.step} sid=${String(lastStep.webrtcSessionId ?? '').slice(0, 24)}`
              : 'step=none';
          const liveStreamIds = Array.isArray(streamDebug?.liveStreamIds)
            ? streamDebug.liveStreamIds
            : [];
          const visibleConfiguredStreamIds = Array.isArray(streamDebug?.visibleConfiguredStreamIds)
            ? streamDebug.visibleConfiguredStreamIds
            : [];
          const streamSummary = streamDebug
            ? `streams=${liveStreamIds.length}/${streamDebug.startStreamCount ?? 'n/a'} primary=${
                streamDebug.primaryStreamId ?? 'none'
              } cfg=${visibleConfiguredStreamIds.join(',') || 'none'}`
            : 'streams=none';
          setWebViewDebugLabel(
            `Loaded ${route}\n${videoSummary}\n${playerSummary}\n${stepSummary}\n${streamSummary}`
          );
        }
        console.log('[webViewDocumentState]', {
          hasMainDebug: parsed.hasMainDebug,
          hasAuthChallenge: parsed.hasAuthChallenge,
          mainDebug: parsed.mainDebug,
          newChatStreamDebug: parsed.newChatStreamDebug,
          remoteAuthDebug: parsed.remoteAuthDebug,
          remoteTerminalDebug: parsed.remoteTerminalDebug,
          remoteComputerDebug: parsed.remoteComputerDebug,
          remoteDesktopWebRtcDebug: parsed.remoteDesktopWebRtcDebug,
          sourceMarker:
            parsed.mainDebug && typeof parsed.mainDebug === 'object'
              ? (parsed.mainDebug as { sourceMarker?: unknown }).sourceMarker
              : null,
          title: parsed.title,
          href: parsed.href,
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
        recoverFromWebViewRuntimeFailure(
          'module-bootstrap-error',
          parsed.message,
          messageIsRemoteSurface
        );
        return;
      }

      if (parsed.type === 'remoteSessionCookiesCleared') {
        setRemoteSessionCookieResetKey(0);
        return;
      }

      if (parsed.type === 'analyticsEvent') {
        const eventName = parsed.eventName;
        if (typeof eventName !== 'string' || !mobileConsoleEvents.has(eventName)) return;
        const params =
          parsed.params && typeof parsed.params === 'object'
            ? parsed.params
            : ({} as Record<string, unknown>);
        logAppEvent(eventName, { ...params, analytics_source: 'webview' });
        return;
      }

      if (parsed.type === 'requestCameraPermission') {
        const granted = await requestCameraPermission();
        logAppEvent('camera_permission_requested', { granted });
        if (responseWebViewRef.current?.injectJavaScript) {
          const detailJson = JSON.stringify({ granted });
          injectSafeMobileJavaScript(
            responseWebViewRef.current,
            'camera-permission-response',
            `window.dispatchEvent(new CustomEvent('aglit-native-camera-permission', { detail: ${detailJson} })); true;`
          );
        }
        return;
      }
      if (parsed.type === 'requestMicrophonePermission') {
        const granted = await requestMicrophonePermission();
        logAppEvent('microphone_permission_requested', { granted });
        if (responseWebViewRef.current?.injectJavaScript) {
          const detailJson = JSON.stringify({ granted });
          injectSafeMobileJavaScript(
            responseWebViewRef.current,
            'microphone-permission-response',
            `window.dispatchEvent(new CustomEvent('aglit-native-microphone-permission', { detail: ${detailJson} })); true;`
          );
        }
        return;
      }
      if (parsed.type === 'persistMobileComposerDraft') {
        const draftKey = typeof parsed.draftKey === 'string' ? parsed.draftKey.trim() : '';
        const draft = typeof parsed.draft === 'string' ? parsed.draft : '';
        if (!draftKey) {
          return;
        }
        // The WebView owns the durable composer scope. Native render-target state can be
        // transient while a remote surface is remounted, so replacing this key can make a
        // relaunch read a different SecureStore record than the one written before background.
        const draftScopeKey = draftKey;
        const storageKey = buildMobileComposerDraftStorageKey(draftScopeKey);
        await persistMobileComposerDraft(storageKey, draftScopeKey, draft);
        logAppEvent('mobile_composer_draft_persisted', {
          storageKey,
          draftLength: draft.length,
        });
        return;
      }
      if (parsed.type === 'requestMobileComposerDraft') {
        const draftKey = typeof parsed.draftKey === 'string' ? parsed.draftKey.trim() : '';
        if (!draftKey || !responseWebViewRef.current?.injectJavaScript) {
          return;
        }
        const draftScopeKey = draftKey;
        let draft: string | null = null;
        try {
          const raw = await SecureStore.getItemAsync(
            buildMobileComposerDraftStorageKey(draftScopeKey)
          );
          const stored = raw
            ? (JSON.parse(raw) as { draftScopeKey?: unknown; draft?: unknown })
            : null;
          if (stored && stored.draftScopeKey === draftScopeKey && typeof stored.draft === 'string') {
            draft = stored.draft;
          }
        } catch {
          draft = null;
        }
        logAppEvent('mobile_composer_draft_restored', {
          storageKey: buildMobileComposerDraftStorageKey(draftScopeKey),
          draftLength: draft?.length ?? 0,
        });
        const detailJson = JSON.stringify({ draftKey, draft });
        injectSafeMobileJavaScript(
          responseWebViewRef.current,
          'mobile-composer-draft-response',
          `window.dispatchEvent(new CustomEvent('aglitMobileComposerDraftRestored', { detail: ${detailJson} })); true;`
        );
        return;
      }
      if (parsed.type === 'requestRemoteSessionMaterial') {
        if (!responseWebViewRef.current?.injectJavaScript) {
          return;
        }
        const activeRemoteDeviceId =
          typeof runtime.activeRemoteDeviceIdRef?.current === 'string' &&
          runtime.activeRemoteDeviceIdRef.current.trim().length > 0
            ? runtime.activeRemoteDeviceIdRef.current.trim()
            : null;
        const requestedRemoteDeviceId =
          typeof parsed.deviceId === 'string' && parsed.deviceId.trim().length > 0
            ? parsed.deviceId.trim()
            : null;
        const targetRemoteDeviceId =
          requestedRemoteDeviceId ?? resolveTargetDeviceId(mountedChatTarget, activeRemoteDeviceId);
        // An employee switch posts this request before native re-renders its scope.
        // Wait briefly for the scope to catch up instead of leaving the page waiting out its timeout.
        for (let waited = 0; targetRemoteDeviceId && nativeSessionScopeRef?.current?.deviceId !== targetRemoteDeviceId && waited < 5000; waited += 50) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        if (!nativeSessionScopeRef?.current?.accountId || targetRemoteDeviceId !== nativeSessionScopeRef.current.deviceId) {
          console.warn('[mobile-remote-session] Session material request skipped', { requestedDeviceId: targetRemoteDeviceId, scopedDeviceId: nativeSessionScopeRef?.current?.deviceId ?? null });
          return;
        }
        let deviceRemoteSession =
          targetRemoteDeviceId && runtime.remoteSessionByDeviceRef?.current
            ? runtime.remoteSessionByDeviceRef.current[targetRemoteDeviceId]
            : null;
        let hasCompleteDeviceRemoteSession = Boolean(
          deviceRemoteSession &&
          deviceRemoteSession.verifiedAccountId === nativeSessionScopeRef.current.accountId &&
          /^[0-9a-f]{64}$/.test(deviceRemoteSession.verifiedIdentityFingerprint ?? '') &&
          typeof deviceRemoteSession.sessionId === 'string' &&
          deviceRemoteSession.sessionId.trim().length > 0 &&
          typeof deviceRemoteSession.sessionToken === 'string' &&
          deviceRemoteSession.sessionToken.trim().length > 0 &&
          typeof deviceRemoteSession.serverPublicKey === 'string' &&
          deviceRemoteSession.serverPublicKey.trim().length > 0
        );
        if (
          targetRemoteDeviceId &&
          !hasCompleteDeviceRemoteSession &&
          typeof repairRemoteSessionAuth === 'function'
        ) {
          const repaired = await repairRemoteSessionAuth('native_material', targetRemoteDeviceId);
          deviceRemoteSession =
            runtime.remoteSessionByDeviceRef?.current?.[targetRemoteDeviceId] ?? null;
          hasCompleteDeviceRemoteSession = Boolean(
            repaired &&
            deviceRemoteSession &&
            typeof deviceRemoteSession.sessionId === 'string' &&
            deviceRemoteSession.sessionId.trim().length > 0 &&
            typeof deviceRemoteSession.sessionToken === 'string' &&
            deviceRemoteSession.sessionToken.trim().length > 0 &&
            typeof deviceRemoteSession.serverPublicKey === 'string' &&
            deviceRemoteSession.serverPublicKey.trim().length > 0
          );
        }
        if (targetRemoteDeviceId && !hasCompleteDeviceRemoteSession) {
          injectSafeMobileJavaScript(
            responseWebViewRef.current,
            'remote-session-material-clear-stale',
            `
              (function() {
                var requestedDeviceId = ${JSON.stringify(targetRemoteDeviceId)};
                try { delete window.__AGLIT_RESTORED_REMOTE_SESSION_ID__; } catch (error) { window.__AGLIT_RESTORED_REMOTE_SESSION_ID__ = undefined; }
                try { delete window.__AGLIT_REMOTE_SESSION_ID__; } catch (error) { window.__AGLIT_REMOTE_SESSION_ID__ = undefined; }
                try { delete window.__AGLIT_REMOTE_SESSION_TOKEN__; } catch (error) { window.__AGLIT_REMOTE_SESSION_TOKEN__ = undefined; }
                try { delete window.__AGLIT_REMOTE_SESSION_DEVICE_ID__; } catch (error) { window.__AGLIT_REMOTE_SESSION_DEVICE_ID__ = undefined; }
                try { delete window.__AGLIT_RESTORED_ENCRYPTION_KEYS__; } catch (error) { window.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = undefined; }
                try { window.localStorage.removeItem('aglit.remoteSession.sessionId'); } catch (error) {}
                try { window.localStorage.removeItem('aglit.remoteSession.token'); } catch (error) {}
                try { window.localStorage.removeItem('aglit.remoteSession.deviceId'); } catch (error) {}
                try { document.cookie = 'aglit_remote_session=; path=/; Max-Age=0; SameSite=Lax'; } catch (error) {}
                try { document.cookie = 'aglit_remote_session_token=; path=/; Max-Age=0; SameSite=Lax'; } catch (error) {}
                window.dispatchEvent(new CustomEvent('aglitMobileBridgeRuntimeUpdated', {
                  detail: { source: 'requestRemoteSessionMaterial', ready: false, deviceId: requestedDeviceId }
                }));
                window.dispatchEvent(new CustomEvent('remoteSessionAuthRequired', {
                  detail: {
                    source: 'requestRemoteSessionMaterial',
                    reason: 'missing_session',
                    deviceId: requestedDeviceId
                  }
                }));
              })();
              true;
            `
          );
          console.warn('[mobile-web-shell] Missing requested remote session material', {
            requestedRemoteDeviceId: targetRemoteDeviceId,
            hasDeviceRemoteSession: Boolean(deviceRemoteSession),
          });
          return;
        }
        const remoteSessionId =
          typeof deviceRemoteSession?.sessionId === 'string' &&
          deviceRemoteSession.sessionId.trim().length > 0
            ? deviceRemoteSession.sessionId.trim()
            : remoteSessionIdRef.current;
        const remoteSessionToken =
          typeof deviceRemoteSession?.sessionToken === 'string' &&
          deviceRemoteSession.sessionToken.trim().length > 0
            ? deviceRemoteSession.sessionToken.trim()
            : remoteSessionTokenRef.current;
        const serverPublicKey =
          typeof deviceRemoteSession?.serverPublicKey === 'string' &&
          deviceRemoteSession.serverPublicKey.trim().length > 0
            ? deviceRemoteSession.serverPublicKey.trim()
            : null;
        const encryptionKeys = encryptionKeysRef.current;
        const encryptionKeysWithServer = encryptionKeys
          ? {
              ...encryptionKeys,
              ...(serverPublicKey ? { serverPublicKeyBase64: serverPublicKey } : {}),
            }
          : encryptionKeys;
        const material = {
          remoteDeviceId: targetRemoteDeviceId,
          remoteSessionId,
          remoteSessionToken,
          clientInstanceId: runtime.clientInstanceIdRef?.current ?? null,
          verifiedIdentity: deviceRemoteSession?.verifiedAccountId === nativeSessionScopeRef.current.accountId &&
            /^[0-9a-f]{64}$/.test(deviceRemoteSession.verifiedIdentityFingerprint ?? '')
            ? { accountId: deviceRemoteSession.verifiedAccountId, fingerprint: deviceRemoteSession.verifiedIdentityFingerprint! }
            : undefined,
          signingKeys: publicMobileSigningMaterial(signingKeysRef.current),
          encryptionKeys: publicMobileEncryptionMaterial(encryptionKeysWithServer),
        };
        injectSafeMobileJavaScript(
          responseWebViewRef.current,
          'remote-session-material-response',
          buildMobileSessionMaterialScript(material)
        );
        return;
      }

      if (
        parsed.type === 'nativeRealtimeVoiceStart' ||
        parsed.type === 'nativeRealtimeVoiceStop' ||
        parsed.type === 'nativeRealtimeVoicePreview'
      ) {
        if (!messageIsRemoteSurface && typeof onNativeRealtimeVoiceMessage === 'function') {
          await onNativeRealtimeVoiceMessage(parsed);
        }
        return;
      }

      if (parsed.type === 'nativeVoiceTransportStart') {
        const id = typeof parsed.id === 'string' ? parsed.id : null;
        const payload = parsed.payload && typeof parsed.payload === 'object' ? parsed.payload : {};
        const respond = (result: unknown, error?: string) => {
          if (!id || !responseWebViewRef.current?.injectJavaScript) {
            return;
          }
          injectSafeMobileJavaScript(
            responseWebViewRef.current,
            'native-voice-transport-start-response',
            `window.__AGLIT_HANDLE_NATIVE_VOICE_TRANSPORT_RESPONSE__ && window.__AGLIT_HANDLE_NATIVE_VOICE_TRANSPORT_RESPONSE__(${JSON.stringify({ id, result, error: error ?? null })}); true;`
          );
        };
        if (!MobileVoiceSessionModule?.startVoiceTransport) {
          respond(null, 'native_voice_transport_unavailable');
          return;
        }
        try {
          const nativeAuthHeaders =
            typeof buildAuthHeaders === 'function' ? buildAuthHeaders({ type: 'voice_ws' }) : {};
          const nativeVoiceHeaders: Record<string, string> = {};
          Object.entries(nativeAuthHeaders).forEach(([key, value]) => {
            if (
              typeof value === 'string' &&
              value.length > 0 &&
              /^(cookie|authorization|x-aglit-authorization|x-aglit-csrf|x-aglit-public-chat-session|x-aglit-user-email|x-cloudflare-oauth-email)$/i.test(
                key
              )
            ) {
              nativeVoiceHeaders[key] = value;
            }
          });
          let sanitizedWsUrl: Record<string, unknown> | null = null;
          if (typeof payload.wsUrl === 'string' && payload.wsUrl.length > 0) {
            try {
              const wsUrl = new URL(payload.wsUrl);
              const queryKeys: string[] = [];
              wsUrl.searchParams.forEach((_value, key) => {
                queryKeys.push(key);
              });
              queryKeys.sort();
              sanitizedWsUrl = {
                origin: wsUrl.origin,
                pathname: wsUrl.pathname,
                queryKeys,
                hasToken: wsUrl.searchParams.has('token'),
                hasRemoteSession: wsUrl.searchParams.has('remoteSession'),
                hasSession: wsUrl.searchParams.has('session'),
                hasSignature: wsUrl.searchParams.has('_sig'),
              };
            } catch (urlError) {
              sanitizedWsUrl = {
                parseError: urlError instanceof Error ? urlError.message : String(urlError),
              };
            }
          }
          console.log('[mobile voice] Starting native transport', {
            wsUrl: sanitizedWsUrl,
            hasConfig: typeof payload.configJson === 'string' && payload.configJson.length > 0,
            hasE2eKey: typeof payload.aesKeyBase64 === 'string' && payload.aesKeyBase64.length > 0,
            headerKeys: Object.keys(nativeVoiceHeaders).sort(),
            hasCookieHeader: Object.keys(nativeVoiceHeaders).some(
              key => key.toLowerCase() === 'cookie'
            ),
            hasPublicSessionHeader: Object.keys(nativeVoiceHeaders).some(
              key => key.toLowerCase() === 'x-aglit-public-chat-session'
            ),
            hasCsrfHeader: Object.keys(nativeVoiceHeaders).some(
              key => key.toLowerCase() === 'x-aglit-csrf'
            ),
            employeeId: typeof payload.employeeId === 'string' ? payload.employeeId : null,
            sessionId: typeof payload.sessionId === 'string' ? payload.sessionId : null,
          });
          const voiceUrl = new URL(payload.wsUrl);
          const configuredApi = new URL(REMOTE_ACCESS_API_URL);
          const expectedProtocol = configuredApi.protocol === 'https:' ? 'wss:' : 'ws:';
          if (voiceUrl.protocol !== expectedProtocol || voiceUrl.host !== configuredApi.host ||
              voiceUrl.username || voiceUrl.password || voiceUrl.searchParams.get('e2e') !== '1' ||
              !voiceUrl.pathname.startsWith('/remote-access/') || !voiceUrl.pathname.includes('/voice/')) {
            throw new Error('native_voice_untrusted_endpoint');
          }
          const nativeVoiceKey = nativeCryptoRef.current!.resolveNativeVoiceKey({
            scopeId: parsed.scopeId, deviceId: parsed.deviceId, sessionId: parsed.remoteSessionId,
          }, payload.aesKeyBase64);
          const scopedVoice = nativeCryptoContextRef.current();
          if (!scopedVoice.sessionToken || scopedVoice.deviceId !== parsed.deviceId ||
              scopedVoice.sessionId !== parsed.remoteSessionId) {
            throw new Error('native_voice_session_mismatch');
          }
          nativeVoiceHeaders['x-aglit-remote-session'] = scopedVoice.sessionToken;
          const nativeBearer = nativeVoiceHeaders.Authorization ?? nativeVoiceHeaders.authorization;
          if (typeof nativeBearer === 'string' && /^Bearer\s+\S+$/i.test(nativeBearer.trim())) {
            nativeVoiceHeaders['x-aglit-user-token'] = nativeBearer.trim().replace(/^Bearer\s+/i, '');
          }
          const result = await MobileVoiceSessionModule.startVoiceTransport({
            wsUrl: typeof payload.wsUrl === 'string' ? payload.wsUrl : '',
            configJson: typeof payload.configJson === 'string' ? payload.configJson : '{}',
            headers: nativeVoiceHeaders,
            aesKeyBase64: nativeVoiceKey,
            employeeId: typeof payload.employeeId === 'string' ? payload.employeeId : null,
            sessionId: typeof payload.sessionId === 'string' ? payload.sessionId : null,
            title: typeof payload.title === 'string' ? payload.title : null,
          });
          logAppEvent('mobile_voice_native_transport_started', {
            session_id: typeof payload.sessionId === 'string' ? payload.sessionId : undefined,
            employee_id: typeof payload.employeeId === 'string' ? payload.employeeId : undefined,
            has_e2e_key:
              typeof payload.aesKeyBase64 === 'string' && payload.aesKeyBase64.length > 0,
          });
          respond(result);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.warn('[mobile voice] Native transport start failed');
          logAppEvent('mobile_voice_native_transport_failed');
          respond(null, message);
        }
        return;
      }

      if (parsed.type === 'nativeVoiceTransportStop') {
        const id = typeof parsed.id === 'string' ? parsed.id : null;
        const respond = (result: unknown, error?: string) => {
          if (!id || !responseWebViewRef.current?.injectJavaScript) {
            return;
          }
          injectSafeMobileJavaScript(
            responseWebViewRef.current,
            'native-voice-transport-stop-response',
            `window.__AGLIT_HANDLE_NATIVE_VOICE_TRANSPORT_RESPONSE__ && window.__AGLIT_HANDLE_NATIVE_VOICE_TRANSPORT_RESPONSE__(${JSON.stringify({ id, result, error: error ?? null })}); true;`
          );
        };
        if (!MobileVoiceSessionModule?.stopVoiceTransport) {
          respond(false, 'native_voice_transport_unavailable');
          return;
        }
        try {
          const result = await MobileVoiceSessionModule.stopVoiceTransport();
          logAppEvent('mobile_voice_native_transport_stopped');
          respond(result);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.warn('[mobile voice] Native transport stop failed', error);
          respond(false, message);
        }
        return;
      }

      if (parsed.type === 'nativeVoiceTransportSendMessage') {
        if (!MobileVoiceSessionModule?.sendVoiceTransportMessage) {
          return;
        }
        const messageJson =
          typeof parsed.messageJson === 'string' && parsed.messageJson.length > 0
            ? parsed.messageJson
            : '{}';
        try {
          await MobileVoiceSessionModule.sendVoiceTransportMessage(messageJson);
        } catch (error) {
          console.warn('[mobile voice] Native transport send failed', error);
        }
        return;
      }

      if (parsed.type === 'REMOTE_CHAT_READY') {
        if (!messageIsRemoteSurface) runtimeHasHydratedRef.current = true;
        console.log('[chat] REMOTE_CHAT_READY received', {
          targetKey: renderedChatTargetKey,
          isRemoteSurface: messageIsRemoteSurface,
          sessionId: parsed.sessionId ?? null,
          employeeId: parsed.employeeId ?? null,
        });
        if (renderedChatTargetKey) {
          setLoadedChatTargetKey(renderedChatTargetKey);
        }
        if (!messageIsRemoteSurface) {
          const nextSessionId = typeof parsed.sessionId === 'string' ? parsed.sessionId.trim() : '';
          const nextEmployeeId = normalizeEmployeeIdForMatch(
            typeof parsed.employeeId === 'string' ? parsed.employeeId : null
          );
          if (nextSessionId) {
            setActiveChat((previous: any) => {
              if (!previous) {
                return previous;
              }
              const previousEmployeeId = normalizeEmployeeIdForMatch(previous.employeeId);
              if (nextEmployeeId && previousEmployeeId && nextEmployeeId !== previousEmployeeId) {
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
            markNativeChatSessionActive(nextSessionId, nextEmployeeId);
            reconcileNotificationSessionTarget(nextSessionId, nextEmployeeId);
          }
        }
        setChatReady(true, {
          sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : null,
          employeeId: typeof parsed.employeeId === 'string' ? parsed.employeeId : null,
        });
        logAppEvent('chat_webview_ready');
        return;
      }

      if (parsed.type === 'mobileSessionReplyResult') {
        if (typeof onMobileSessionReplyResult === 'function') {
          onMobileSessionReplyResult(parsed);
        }
        return;
      }

      if (parsed.type === 'deviceVerificationActive') {
        setOwnDeviceVerificationActive(parsed.active === true);
        return;
      }

      if (parsed.type === 'mobileBackTapped') {
        logAppEvent('chat_mobile_back_tapped');
        if (typeof setRemoteSurfaceChatOpen === 'function') {
          setRemoteSurfaceChatOpen(false);
        }
        if (isRemoteSurface) {
          closeChatModal();
          return;
        }
        closeActiveView();
        return;
      }

      if (parsed.type === 'mobileRemoteSurfaceBackTapped') {
        logAppEvent('remote_surface_mobile_back_tapped');
        if (typeof setRemoteSurfaceChatOpen === 'function') {
          setRemoteSurfaceChatOpen(false);
        }
        closeChatModal();
        return;
      }

      if (parsed.type === 'mobileRemoteSurfaceOpenChat') {
        logAppEvent('remote_surface_open_chat_tapped', {
          source: messageIsRemoteSurface ? 'remote_surface' : 'chat_webview',
        });
        if (typeof setRemoteSurfaceChatOpen === 'function') {
          setRemoteSurfaceChatOpen(true);
        }
        if (!messageIsRemoteSurface) {
          closeActiveView();
        }
        return;
      }

      if (parsed.type === 'mobileRemoteSurfaceChatState') {
        if (typeof setRemoteSurfaceChatOpen === 'function') {
          setRemoteSurfaceChatOpen(parsed.open === true);
        }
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
        const nextEmployeeId = normalizeEmployeeIdForMatch(
          typeof parsed.employeeId === 'string' ? parsed.employeeId : null
        );

        if (messageIsRemoteSurface) {
          if (nextSessionId) {
            markNativeChatSessionActive(nextSessionId, nextEmployeeId);
          }
          return;
        }

        setActiveChat((previous: any) => {
          if (!previous) {
            return previous;
          }
          const previousEmployeeId = normalizeEmployeeIdForMatch(previous.employeeId);
          if (
            !messageIsRemoteSurface &&
            nextEmployeeId &&
            previousEmployeeId &&
            nextEmployeeId !== previousEmployeeId
          ) {
            return previous;
          }
          if (!nextSessionId) {
            if (previous.sessionId) {
              console.log('[mobile-chat-debug] Ignoring empty remoteChatSessionChanged', {
                previousSessionId: previous.sessionId,
                employeeId: previous.employeeId,
              });
            }
            return previous;
          }
          if (
            previous.sessionId === nextSessionId &&
            (!nextEmployeeId || previousEmployeeId === nextEmployeeId)
          ) {
            return previous;
          }
          return {
            ...previous,
            sessionId: nextSessionId,
            ...(nextEmployeeId ? { employeeId: nextEmployeeId } : {}),
          };
        });
        if (nextSessionId) {
          markNativeChatSessionActive(nextSessionId, nextEmployeeId);
          reconcileNotificationSessionTarget(nextSessionId, nextEmployeeId);
        }
        return;
      }

      if (parsed.type === 'remoteSessionCommitted') {
        // Legacy one-way commits cannot establish a session; the awaited crypto operation does.
        return;
      }
      if (parsed.type === 'remoteSessionRepairResult') {
        onWebSessionRepairResult?.(parsed);
        return;
      }
      if (['remoteSessionToken', 'remoteSessionId', 'serverEncryptionPublicKey', 'signingKeys'].includes(parsed.type)) {
        // Session/key adoption only happens through the verified, awaited commitBootstrap operation.
        return;
      }

      if (parsed.type === 'remoteSessionWebRepairSucceeded') {
        console.log('[remote auth] WebView remote session repair succeeded', {
          reason: parsed.reason ?? null,
          sessionId: parsed.sessionId ?? null,
        });
        authRepairInProgressRef.current = false;
        pendingSilentTwoFactorRequestRef.current = false;
        reconnectAttemptRef.current = 0;
        if (reconnectTimeoutRef.current) {
          clearTimeout(reconnectTimeoutRef.current);
          reconnectTimeoutRef.current = null;
        }
        if (responseWebViewRef.current?.injectJavaScript) {
          injectSafeMobileJavaScript(
            responseWebViewRef.current,
            'remote-session-web-repair-complete',
            `
              window.dispatchEvent(new CustomEvent('aglitMobileBridgeRuntimeUpdated', {
                detail: { source: 'remoteSessionWebRepairSucceeded' }
              }));
              true;
            `
          );
        }
        return;
      }

      if (parsed.type === 'remoteSessionWebRepairFailed') {
        // This is an expected handoff to the native authenticated repair path
        // when an embedded/local WebView does not own the public auth cookie.
        // Keep it as diagnostic telemetry without triggering the Expo warning
        // overlay, which can cover the mobile stream controls during real QA.
        console.log('[remote auth] WebView remote session repair deferred', {
          reason: parsed.reason ?? null,
          status: parsed.status ?? null,
          payloadReason: parsed.payloadReason ?? null,
          payloadMessage: parsed.payloadMessage ?? null,
          errorMessage: parsed.errorMessage ?? null,
        });
        return;
      }

      if (parsed.type === 'signRequest') {
        const rejectStaleSigningRequest = () => {
          if (typeof parsed.id !== 'string' || !responseWebViewRef.current?.injectJavaScript) return;
          // Only reject the originating scope; request counters can overlap in a
          // replacement document. Never sign or rebind a mismatched request.
          const request = JSON.stringify({ id: parsed.id, scopeId: parsed.scopeId,
            deviceId: parsed.deviceId, error: 'native_crypto_scope_mismatch' });
          injectSafeMobileJavaScript(responseWebViewRef.current, 'sign-scope-rejected', `
            (function() {
              var response = ${request};
              if (window.__AGLIT_NATIVE_SESSION_SCOPE__ !== response.scopeId ||
                  window.__AGLIT_REMOTE_DEVICE_ID__ !== response.deviceId) return;
              window.__AGLIT_HANDLE_SIGN_RESPONSE__ && window.__AGLIT_HANDLE_SIGN_RESPONSE__(response);
            })(); true;
          `);
          console.info('[native signing] Rejected stale signing scope');
        };
        const signingScope = nativeSessionScopeRef?.current;
        if (!signingScope?.accountId || !signingScope.deviceId ||
            parsed.scopeId !== signingScope.scopeId || parsed.deviceId !== signingScope.deviceId) {
          rejectStaleSigningRequest();
          return;
        }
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

        // The system hashes a large body in the background. In JavaScript it takes longer
        // than encrypting it, and nothing else in the app can run meanwhile.
        const bodySha256 = bodyJson.length >= 64 * 1024
          ? await ExpoCrypto.digestStringAsync(ExpoCrypto.CryptoDigestAlgorithm.SHA256, bodyJson).catch(error => {
              console.warn('[native signing] System SHA-256 failed:', error);
              return undefined;
            })
          : undefined;
        if (nativeSessionScopeRef?.current?.scopeId !== signingScope.scopeId) {
          rejectStaleSigningRequest();
          return;
        }
        if (!id || !signingKeys?.privateKeyBase64) {
          errorMessage = 'missing_signing_keys';
        } else {
          try {
            const currentSession = remoteSessionByDeviceRef?.current?.[signingScope.deviceId];
            const enrollmentBody = JSON.parse(bodyJson);
            if (dataToSign && nonce && enrollmentBody?.certificate &&
              Object.keys(enrollmentBody).sort().join(',') === 'certificate,targetDeviceId' &&
              enrollmentBody.targetDeviceId === signingScope.deviceId) {
              await verifyNativeClientEnrollment(enrollmentBody.certificate, {
                account: signingScope.accountId, targetDeviceId: signingScope.deviceId,
                signingPublicKey: signingKeys.publicKeyBase64,
                encryptionPublicKey: encryptionKeysRef.current?.publicKeyBase64 ?? '',
              });
              const proof = JSON.parse(dataToSign);
              if (proof?.[1] !== 'POST' || proof?.[2] !== '/auth/enrollment') throw Error('Native enrollment proof scope mismatch');
              assertMobileRequestProof(dataToSign, nonce, enrollmentBody.certificate.signature, signingScope.deviceId, bodyJson);
              if (nativeSessionScopeRef?.current?.scopeId !== signingScope.scopeId ||
                signingKeysRef.current?.publicKeyBase64 !== signingKeys.publicKeyBase64)
                throw Error('Native enrollment scope changed');
            } else {
            signature = signVerifiedMobileDeviceRequest({
              accountId: signingScope.accountId, deviceId: signingScope.deviceId, session: currentSession,
              signing: signingKeys, dataToSign: dataToSign ?? '', nonce: nonce ?? '', bodyJson, bodySha256,
            }, signRawWithKey);
            }
            if (signature === null) signature = signRawWithKey(signingKeys.privateKeyBase64, dataToSign, signingKeys.algorithm ?? 'Ed25519');
          } catch (error) {
            errorMessage = String(error);
          }
        }

        if (responseWebViewRef.current?.injectJavaScript && id) {
          const payload = JSON.stringify({
            id,
            signature,
            error: errorMessage,
          });
          injectSafeMobileJavaScript(
            responseWebViewRef.current,
            'sign-response',
            `window.__AGLIT_HANDLE_SIGN_RESPONSE__ && window.__AGLIT_HANDLE_SIGN_RESPONSE__(${payload}); true;`
          );
        }
        return;
      }

      if (parsed.type === 'remoteSessionAuthRequired') {
        const reason = typeof parsed.detail?.reason === 'string' ? parsed.detail.reason.trim() : '';
        if (!reason || !isRemoteSessionSetupRequiredReason(reason)) {
          console.warn('[2FA] Auth required from WebView, reason:', reason);
          console.warn('[2FA] Auth event without actionable reason; leaving current state intact');
          return;
        }

        if (
          shouldIgnoreRemoteSessionAuthEventForChat({
            reason,
            isRemoteSurface: messageIsRemoteSurface,
            mountedChatTarget,
            webRepairFailed: parsed.detail?.webRepairFailed === true,
          })
        ) {
          const now = Date.now();
          if (now - lastIgnoredChatAuthEventAt > 5000) {
            lastIgnoredChatAuthEventAt = now;
            console.log('[2FA] Ignoring E2E auth event for chat WebView', {
              reason,
              hasMountedChatTarget: Boolean(mountedChatTarget),
              surface: mountedChatTarget?.surface ?? 'chat',
              sessionId: mountedChatTarget?.sessionId ?? null,
            });
          }
          return;
        }

        if (authRepairInProgressRef.current) {
          console.log('[2FA] Remote auth reset already in progress, ignoring duplicate event');
          return;
        }

        const repairDecision = decideRemoteSessionRepair({ reason });
        const canAttemptSessionReauth =
          reason === 'missing_session' ||
          reason === 'invalid_session' ||
          reason === 'expired' ||
          reason === 'revoked';
        const canRepairSilently =
          repairDecision.action === 'bootstrap_or_regenerate_keys' ||
          (canAttemptSessionReauth && typeof repairRemoteSessionAuth === 'function');
        const shouldKeepSilentRefreshMounted =
          pendingSilentTwoFactorRequestRef.current &&
          (reason === 'invalid_session' ||
            reason === 'missing_session' ||
            reason === 'encryption_required' ||
            reason === 'no_signing_key');
        if (shouldKeepSilentRefreshMounted) {
          console.log('[remote auth] Ignoring transient auth event during silent refresh', {
            reason,
            isRemoteSurface: messageIsRemoteSurface,
          });
          return;
        }
        console.log(
          canRepairSilently
            ? '[remote auth] Remote session material rejected; attempting silent repair'
            : '[remote auth] Remote session material rejected; clearing device auth',
          { reason }
        );
        if (reconnectTimeoutRef.current) {
          clearTimeout(reconnectTimeoutRef.current);
          reconnectTimeoutRef.current = null;
        }
        authRepairInProgressRef.current = true;
        reconnectAttemptRef.current = 0;
        forceNewChallengeRef.current = repairDecision.forceNewChallenge;

        // A client-key mismatch cannot be repaired with the rejected keypair.
        // Clear it before the silent bootstrap so the native repair path creates
        // and persists a fresh signing/encryption identity on its first attempt.
        if (repairDecision.clearDeviceKeys && typeof resetRemoteAccessCredentials === 'function') {
          resetRemoteAccessCredentials(reason, { clearDeviceKeys: true });
        }

        if (canRepairSilently) {
          const repaired =
            typeof repairRemoteSessionAuth === 'function'
              ? acceptWebSessionSnapshot
                ? await repairRemoteSessionAuth(reason).catch(() => false)
                : await Promise.race([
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
            if (responseWebViewRef.current?.injectJavaScript) {
              injectSafeMobileJavaScript(
                responseWebViewRef.current,
                'remote-session-native-repair-complete',
                `
                  window.dispatchEvent(new CustomEvent('aglitMobileBridgeRuntimeUpdated', {
                    detail: { source: 'remoteSessionNativeRepairSucceeded' }
                  }));
                  true;
                `
              );
            }
            authRepairInProgressRef.current = false;
            return;
          }

          if (acceptWebSessionSnapshot) {
            // A shared repair can fail transiently or finish after the bridge
            // deadline. Keep the vault intact; server authorization remains the
            // authority, and the next request may retry the complete binding.
            authRepairInProgressRef.current = false;
            return;
          }

          if (reason === 'no_encryption_key' || repairDecision.forceNewChallenge) {
            console.log('[remote auth] Silent repair failed; requiring device re-approval', {
              reason,
              isRemoteSurface: messageIsRemoteSurface,
            });
          } else {
            console.log('[remote auth] Remote session repair deferred to silent auth refresh', {
              reason,
              isRemoteSurface: messageIsRemoteSurface,
            });
            pendingSilentTwoFactorRequestRef.current = true;
            setTwoFactorChallenge(null);
            setTwoFactorCode('');
            setTwoFactorError(null);
            autoTwoFactorRequestedRef.current = false;
            openedAnywhereAccessDialogRef.current = false;
            setShowAnywhereAccessDialog(false);
            setRemoteSessionCookieResetKey((value: number) => value + 1);
            if (responseWebViewRef.current?.injectJavaScript) {
              injectSafeMobileJavaScript(
                responseWebViewRef.current,
                'remote-session-repair-deferred',
                `
                  window.dispatchEvent(new CustomEvent('aglitMobileBridgeRuntimeUpdated', {
                    detail: { source: 'remoteSessionRepairDeferred' }
                  }));
                  true;
                `
              );
            }
            authRepairInProgressRef.current = false;
            return;
          }
        }

        remoteSessionIdRef.current = null;
        remoteSessionTokenRef.current = null;

        if (typeof resetRemoteAccessCredentials === 'function') {
          resetRemoteAccessCredentials(reason, {
            clearDeviceKeys: repairDecision.clearDeviceKeys,
          });
        } else {
          void SecureStore.deleteItemAsync(REMOTE_SESSION_ID_STORAGE_KEY).catch(() => {});
          void SecureStore.deleteItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY).catch(() => {});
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

      if (messageIsRemoteSurface) {
        return;
      }

      const payload = parsed.payload ?? {};
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : null;
      const isCompletedStatus = payload.status === 'completed' || payload.status === 'ended';
      if (!sessionId || !isCompletedStatus) {
        return;
      }
      upsertMobileCachedConversation({
        id: sessionId,
        employeeId: typeof payload.employeeId === 'string' ? payload.employeeId : undefined,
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

      // Overview updates include chats from other computers. An older bridge
      // message can use the mounted device only when it identifies that chat.
      const mountedDeviceId =
        mountedChatTarget?.sessionId === sessionId &&
        mountedChatTarget.employeeId === payload.employeeId
          ? mountedChatTarget.deviceId
          : undefined;
      const notificationTarget = readChatSessionTarget({
        sessionId,
        employeeId: payload.employeeId,
        deviceId: (typeof payload.deviceId === 'string' && payload.deviceId.trim()) || mountedDeviceId,
      });
      if (!notificationTarget) return;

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
        const notificationDeepLink =
          typeof payload.deepLink === 'string' && payload.deepLink.trim().length > 0
            ? payload.deepLink.trim()
            : null;

        await Notifications.scheduleNotificationAsync({
          content: {
            title,
            body,
            categoryIdentifier: 'local_chat_reply',
            data: {
              ...notificationTarget,
              status: payload.status,
              thumbnailUrl: absoluteThumbnailUrl ?? null,
              deepLink: notificationDeepLink,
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
      acceptWebSessionSnapshot,
      onWebSessionRepairResult,
      closeChatModal,
      closeActiveView,
      closeForFatalAuthFailure,
      clearAuthState,
      deriveAESKey,
      derivedAesKeyRef,
      encryptionKeysRef,
      ENCRYPTION_KEYS_STORAGE_KEY,
      forceNewChallengeRef,
      handledSessionNotificationsRef,
      inferSigningAlgorithm,
      logAppEvent,
      normalizeEmployeeIdForMatch,
      notificationsEnabled,
      openedAnywhereAccessDialogRef,
      onMobileDesktopStreamStateChange,
      onMobileRemoteRouteChanged,
      onMobileExternalRouteApplied,
      onMobileSessionReplyResult,
      onNativeRealtimeVoiceMessage,
      pendingSilentTwoFactorRequestRef,
      reconnectAttemptRef,
      reconnectTimeoutRef,
      recoverFromWebViewRuntimeFailure,
      resetRemoteAccessCredentials,
      repairRemoteSessionAuth,
      remoteSessionIdRef,
      REMOTE_SESSION_ID_STORAGE_KEY,
      remoteSessionTokenRef,
      REMOTE_SESSION_TOKEN_STORAGE_KEY,
      reconcileNotificationSessionTarget,
      renderedChatTargetKey,
      requestCameraPermission,
      requestMicrophonePermission,
      isRemoteSurface,
      setRemoteSurfaceChatOpen,
      setActiveChat,
      setChatReady,
      setLoadedChatTargetKey,
      setNotificationsEnabled,
      setRemoteSessionCookieResetKey,
      setShowAnywhereAccessDialog,
      setTwoFactorChallenge,
      setTwoFactorCode,
      setTwoFactorError,
      sharedKeychainModule,
      showAnywhereAccessDialog,
      signRawWithKey,
      signRequestWithKey,
      signingKeysRef,
      SIGNING_KEYS_STORAGE_KEY,
      nativeSessionScopeRef,
      onNativeDeviceRead,
      remoteSessionByDeviceRef,
      suppressAutoTwoFactorDialogRef,
      syncRemoteSessionMapForActiveDevice,
      toAbsoluteUrl,
      twoFactorFlowRef,
    ]
  );

  useEffect(() => {
    if (!MobileVoiceSessionModule || Platform.OS === 'web') {
      return;
    }
    const emitter = new NativeEventEmitter(MobileVoiceSessionModule as any);
    const subscription = emitter.addListener('MobileVoiceTransportEvent', payload => {
      if (!activeWebViewRef.current?.injectJavaScript) {
        return;
      }
      injectSafeMobileJavaScript(
        activeWebViewRef.current,
        'native-voice-transport-event',
        `window.dispatchEvent(new CustomEvent('aglit-native-voice-transport-event', { detail: ${JSON.stringify(payload ?? {})} })); true;`
      );
    });
    return () => {
      subscription.remove();
    };
  }, [activeWebViewRef]);

  return {
    handleWebViewMessage,
  };
}
