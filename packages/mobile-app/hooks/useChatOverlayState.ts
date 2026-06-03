import { useCallback, useEffect, useMemo, useState } from 'react';
import type { MutableRefObject } from 'react';
import { BackHandler, Platform } from 'react-native';
import type { ScrollView as ScrollViewType } from 'react-native';

import type { MobileAnalyticsParams } from '../analytics';
import { arrayBufferToBase64 } from '@aglit-ai/public-api-client/mobile-remote-session-client';
import {
  ANDROID_GA_MEASUREMENT_ID,
  IOS_GA_MEASUREMENT_ID,
  WEB_GA_MEASUREMENT_ID,
  resolveRemoteAccessApiUrlForDevice,
} from '../config/mobileRuntimeConfig';
import { buildMobileRemoteChatUrl, buildMobileRemoteSurfaceUrl } from '../lib/mobileRemoteRoutes';
import { buildMobileWebViewBridgeScript } from './useMobileWebViewBridgeScript';
import { getCachedChatHtmlBySession } from './useMobileChatHtmlPrefetch';
import { parseCompositeAgentId } from '../lib/mobileAppHelpers';
import type { ActiveChatTarget } from '../types/mobileApp';

const resolveTargetDeviceId = (
  target: ActiveChatTarget | null,
  fallbackDeviceId: string | null
): string | null => {
  if (typeof target?.deviceId === 'string' && target.deviceId.trim().length > 0) {
    return target.deviceId.trim();
  }
  return typeof fallbackDeviceId === 'string' && fallbackDeviceId.trim().length > 0
    ? fallbackDeviceId.trim()
    : null;
};

type ChatSource = {
  uri?: string;
  headers?: Record<string, string>;
  html?: string;
  baseUrl?: string;
};

const MOBILE_REMOTE_WEBVIEW_HEADERS = {
  'X-Aglit-Mobile-Client': '1',
};

type SigningKeysRecord = {
  privateKeyBase64?: string;
  publicKeyBase64?: string;
  algorithm?: string;
};

type EncryptionKeysRecord = {
  publicKeyBase64?: string;
  privateKeyBase64?: string;
  serverPublicKeyBase64?: string;
};

type RemoteSessionRecord = {
  sessionId?: string | null;
  sessionToken?: string | null;
  serverPublicKey?: string | null;
};

type UseChatOverlayStateProps = {
  activeChat: ActiveChatTarget | null;
  warmingChatTarget: ActiveChatTarget | null;
  mountedChatTarget: ActiveChatTarget | null;
  hasSession: boolean;
  chatReady: boolean;
  activeRemoteDeviceId: string | null;
  accessTokenVersion: number;
  accessTokenRef: MutableRefObject<string | null>;
  publicSessionIdRef: MutableRefObject<string | null>;
  csrfTokenRef: MutableRefObject<string | null>;
  spoofTokenRef: MutableRefObject<string | null>;
  remoteSessionTokenRef: MutableRefObject<string | null>;
  remoteSessionIdRef: MutableRefObject<string | null>;
  remoteSessionByDeviceRef: MutableRefObject<Record<string, RemoteSessionRecord>>;
  remoteSessionByDevice: Record<string, RemoteSessionRecord>;
  clientInstanceIdRef: MutableRefObject<string | null>;
  signingKeysRef: MutableRefObject<SigningKeysRecord | null>;
  encryptionKeysRef: MutableRefObject<EncryptionKeysRecord | null>;
  derivedAesKeyRef: MutableRefObject<ArrayBuffer | Uint8Array | null>;
  userEmail: string | null;
  spoofEmail?: string | null;
  loadedChatTargetKey: string | null;
  remoteSessionCookieResetKey: number;
  chatHtmlContent: string | null;
  chatHtmlTargetKey: string | null;
  chatHtmlFailedTargetKey: string | null;
  chatHtmlSessionId: string | null;
  chatHtmlDeviceId: string | null;
  chatHtmlBaseUrl: string | null;
  buildAuthHeaders: (body?: unknown) => Record<string, string>;
  openBuilderChat: (target: ActiveChatTarget) => void;
  setChatReady: (ready: boolean) => void;
  setActiveChat: (target: ActiveChatTarget | null) => void;
  setMountedChatTarget: (target: ActiveChatTarget | null) => void;
  setWarmingChatTarget: (target: ActiveChatTarget | null) => void;
  warmChatOpenTimeoutRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  mainScrollViewRef: MutableRefObject<ScrollViewType | null>;
  clearRefreshState: () => void;
  setIsRestoringSession: (value: boolean) => void;
  setAgentsLoading: (value: boolean) => void;
  setChatsLoading: (value: boolean) => void;
  requestMicrophonePermission: () => Promise<boolean>;
  requestCameraPermission: () => Promise<boolean>;
  logAppEvent: (eventName: string, params?: MobileAnalyticsParams) => void;
};

type ChatOverlayState = {
  renderedChatTarget: ActiveChatTarget | null;
  renderedChatTargetKey: string | null;
  chatSource: ChatSource | null;
  pairedChatTarget: ActiveChatTarget | null;
  pairedChatTargetKey: string | null;
  pairedChatSource: ChatSource | null;
  pairedChatWebViewBridgeScript: string | null;
  webViewBridgeScript: string;
  closeChatModal: () => void;
};

const isLoopbackHostname = (hostname: string | null | undefined) => {
  const normalized = String(hostname || '')
    .trim()
    .toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '[::1]'
  );
};

const isLocalDevRemoteChatUrl = (value: string | null | undefined) => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
};

const buildChatTargetCacheKey = (
  target: ActiveChatTarget | null,
  deviceId: string | null
): string | null => {
  if (!target) {
    return null;
  }
  const { agentId: baseAgentId } = parseCompositeAgentId(target.agentId);
  const resolvedDeviceId = resolveTargetDeviceId(target, deviceId);
  const sessionId =
    typeof target.sessionId === 'string' && target.sessionId.trim().length > 0
      ? target.sessionId.trim()
      : null;
  const stableSessionKey = {
    agentId: baseAgentId,
    sessionId,
    workspaceId: target.workspaceId ?? null,
    surface: target.surface ?? 'chat',
    deviceId: resolvedDeviceId,
    urlPath: target.urlPath ?? null,
  };
  if (sessionId) {
    return JSON.stringify(stableSessionKey);
  }
  return JSON.stringify({
    ...stableSessionKey,
    title: target.title,
    context: target.context ?? null,
    examplePhraseFilter: target.examplePhraseFilter ?? null,
    mode: target.mode ?? null,
    reloadNonce: target.reloadNonce ?? null,
  });
};

export function useChatOverlayState({
  activeChat,
  warmingChatTarget,
  mountedChatTarget,
  hasSession,
  chatReady,
  activeRemoteDeviceId,
  accessTokenVersion,
  accessTokenRef,
  publicSessionIdRef,
  csrfTokenRef,
  spoofTokenRef,
  remoteSessionTokenRef,
  remoteSessionIdRef,
  remoteSessionByDeviceRef,
  remoteSessionByDevice,
  clientInstanceIdRef,
  signingKeysRef,
  encryptionKeysRef,
  derivedAesKeyRef,
  userEmail,
  spoofEmail,
  loadedChatTargetKey,
  remoteSessionCookieResetKey,
  chatHtmlContent,
  chatHtmlTargetKey,
  chatHtmlFailedTargetKey,
  chatHtmlSessionId,
  chatHtmlDeviceId,
  chatHtmlBaseUrl,
  buildAuthHeaders,
  openBuilderChat,
  setChatReady,
  setActiveChat,
  setMountedChatTarget,
  setWarmingChatTarget,
  warmChatOpenTimeoutRef,
  mainScrollViewRef,
  clearRefreshState,
  setIsRestoringSession,
  setAgentsLoading,
  setChatsLoading,
  requestMicrophonePermission,
  requestCameraPermission,
  logAppEvent,
}: UseChatOverlayStateProps): ChatOverlayState {
  const renderedChatTarget = mountedChatTarget ?? activeChat ?? warmingChatTarget;
  const pairedChatTarget =
    renderedChatTarget?.surface === 'computer' || renderedChatTarget?.surface === 'terminal'
      ? (renderedChatTarget.pairedChatTarget ?? null)
      : null;

  useEffect(() => {
    const activeDeviceId =
      typeof activeRemoteDeviceId === 'string' && activeRemoteDeviceId.trim().length > 0
        ? activeRemoteDeviceId.trim()
        : null;
    if (!activeDeviceId) {
      return;
    }
    const targetDeviceIds = [mountedChatTarget, activeChat, warmingChatTarget]
      .map(target =>
        typeof target?.deviceId === 'string' && target.deviceId.trim().length > 0
          ? target.deviceId.trim()
          : null
      )
      .filter((deviceId): deviceId is string => Boolean(deviceId));
    if (!targetDeviceIds.some(deviceId => deviceId !== activeDeviceId)) {
      return;
    }
    setMountedChatTarget(null);
    setActiveChat(null);
    setWarmingChatTarget(null);
    setChatReady(false);
  }, [
    activeChat,
    activeRemoteDeviceId,
    mountedChatTarget,
    setActiveChat,
    setChatReady,
    setMountedChatTarget,
    setWarmingChatTarget,
    warmingChatTarget,
  ]);

  const activeChatTargetKey = useMemo(
    () => buildChatTargetCacheKey(activeChat, activeRemoteDeviceId),
    [activeChat, activeRemoteDeviceId]
  );
  const renderedChatTargetKey = useMemo(
    () => buildChatTargetCacheKey(renderedChatTarget, activeRemoteDeviceId),
    [renderedChatTarget, activeRemoteDeviceId]
  );
  const pairedChatTargetKey = useMemo(
    () => buildChatTargetCacheKey(pairedChatTarget, activeRemoteDeviceId),
    [pairedChatTarget, activeRemoteDeviceId]
  );
  const renderedChatSessionId =
    typeof renderedChatTarget?.sessionId === 'string' &&
    renderedChatTarget.sessionId.trim().length > 0
      ? renderedChatTarget.sessionId.trim()
      : null;
  const isRenderedRemoteSurface =
    renderedChatTarget?.surface === 'computer' || renderedChatTarget?.surface === 'terminal';
  const renderedChatLoginToken =
    typeof renderedChatTarget?.loginToken === 'string' &&
    renderedChatTarget.loginToken.trim().length > 0
      ? renderedChatTarget.loginToken.trim()
      : null;
  const renderedTargetDeviceId = resolveTargetDeviceId(renderedChatTarget, activeRemoteDeviceId);
  const remoteApiBaseUrl = useMemo(
    () => resolveRemoteAccessApiUrlForDevice(renderedTargetDeviceId || null).replace(/\/+$/, ''),
    [renderedTargetDeviceId]
  );
  const cachedPrefetchedHtmlEntry = useMemo(
    () => (isRenderedRemoteSurface ? null : getCachedChatHtmlBySession(renderedChatSessionId)),
    [isRenderedRemoteSurface, renderedChatSessionId]
  );
  const canUseLivePrefetchedHtml = Boolean(
    !isRenderedRemoteSurface &&
    chatHtmlContent &&
    chatHtmlTargetKey &&
    renderedChatTargetKey &&
    chatHtmlTargetKey === renderedChatTargetKey
  );
  const effectiveChatHtmlContent =
    (canUseLivePrefetchedHtml ? chatHtmlContent : null) ?? cachedPrefetchedHtmlEntry?.html ?? null;
  const effectiveChatHtmlSessionId =
    (canUseLivePrefetchedHtml ? chatHtmlSessionId : null) ??
    cachedPrefetchedHtmlEntry?.sessionId ??
    null;
  const effectiveChatHtmlDeviceId =
    (canUseLivePrefetchedHtml ? chatHtmlDeviceId : null) ??
    cachedPrefetchedHtmlEntry?.deviceId ??
    null;
  const effectiveChatHtmlBaseUrl =
    (canUseLivePrefetchedHtml ? chatHtmlBaseUrl : null) ??
    cachedPrefetchedHtmlEntry?.baseUrl ??
    null;
  const hasPrefetchedHtml = Boolean(effectiveChatHtmlContent);
  const normalizedActiveRemoteDeviceIdForSource =
    typeof activeRemoteDeviceId === 'string' && activeRemoteDeviceId.trim().length > 0
      ? activeRemoteDeviceId.trim()
      : null;
  const sourceRemoteSession = renderedTargetDeviceId
    ? (remoteSessionByDevice[renderedTargetDeviceId] ??
      remoteSessionByDeviceRef.current[renderedTargetDeviceId])
    : null;
  const sourceRemoteSessionToken =
    typeof sourceRemoteSession?.sessionToken === 'string' &&
    sourceRemoteSession.sessionToken.trim().length > 0
      ? sourceRemoteSession.sessionToken.trim()
      : !renderedTargetDeviceId ||
          renderedTargetDeviceId === normalizedActiveRemoteDeviceIdForSource
        ? remoteSessionTokenRef.current
        : null;
  const sourceRemoteServerPublicKey =
    typeof sourceRemoteSession?.serverPublicKey === 'string' &&
    sourceRemoteSession.serverPublicKey.trim().length > 0
      ? sourceRemoteSession.serverPublicKey.trim()
      : !renderedTargetDeviceId ||
          renderedTargetDeviceId === normalizedActiveRemoteDeviceIdForSource
        ? encryptionKeysRef.current?.serverPublicKeyBase64
        : null;
  const canUseRemoteSessionForChatSource = Boolean(
    renderedChatTarget &&
    renderedChatTarget.surface !== 'computer' &&
    renderedChatTarget.surface !== 'terminal' &&
    renderedTargetDeviceId &&
    sourceRemoteSessionToken &&
    sourceRemoteServerPublicKey &&
    signingKeysRef.current?.privateKeyBase64 &&
    encryptionKeysRef.current?.privateKeyBase64
  );
  const directChatUri = useMemo(
    () =>
      renderedChatTarget
        ? isRenderedRemoteSurface
          ? buildMobileRemoteSurfaceUrl({
              deviceId: renderedTargetDeviceId,
              workspaceId: renderedChatTarget.workspaceId,
              surface: renderedChatTarget.surface === 'terminal' ? 'terminal' : 'computer',
              urlPath: renderedChatTarget.urlPath,
              sessionId: renderedChatTarget.sessionId,
              agentId: renderedChatTarget.agentId,
              cacheBust: renderedChatTarget.reloadNonce ?? renderedChatTargetKey ?? 'surface',
            })
          : buildMobileRemoteChatUrl(renderedChatTarget.agentId, {
              sessionId: renderedChatTarget.sessionId,
              workspaceId: renderedChatTarget.workspaceId,
              title: renderedChatTarget.title,
              context: renderedChatTarget.context,
              examplePhraseFilter: renderedChatTarget.examplePhraseFilter,
              mode: renderedChatTarget.mode ?? undefined,
              audit: renderedChatTarget.audit === true,
              loginToken: renderedChatTarget.loginToken ?? undefined,
              deviceId: renderedTargetDeviceId,
            })
        : null,
    [
      renderedTargetDeviceId,
      renderedChatTarget?.agentId,
      renderedChatTarget?.title,
      renderedChatTarget?.context,
      renderedChatTarget?.examplePhraseFilter,
      renderedChatTarget?.audit,
      renderedChatTarget?.loginToken,
      renderedChatTarget?.mode,
      renderedChatTarget?.sessionId,
      renderedChatTarget?.reloadNonce,
      renderedChatTarget?.surface,
      renderedChatTarget?.urlPath,
      renderedChatTarget?.workspaceId,
      renderedChatTargetKey,
      isRenderedRemoteSurface,
    ]
  );
  const shouldPreferPrefetchedHtml =
    Platform.OS === 'android' &&
    Boolean(activeChat) &&
    !isRenderedRemoteSurface &&
    !isLocalDevRemoteChatUrl(effectiveChatHtmlBaseUrl ?? directChatUri);

  useEffect(() => {
    if (!renderedChatTarget) {
      return;
    }
    const usingPrefetchedHtml =
      Platform.OS !== 'web' && hasPrefetchedHtml && shouldPreferPrefetchedHtml;
    console.log('[chatOverlay] source resolved', {
      targetKey: renderedChatTargetKey,
      sessionId: renderedChatSessionId,
      surface: renderedChatTarget.surface ?? 'chat',
      usingPrefetchedHtml,
      prefetchedHtmlSessionId: effectiveChatHtmlSessionId,
      prefetchedHtmlDeviceId: effectiveChatHtmlDeviceId,
      prefetchedHtmlBaseUrl: effectiveChatHtmlBaseUrl,
      directChatUri,
    });
  }, [
    directChatUri,
    effectiveChatHtmlBaseUrl,
    effectiveChatHtmlDeviceId,
    effectiveChatHtmlSessionId,
    hasPrefetchedHtml,
    isRenderedRemoteSurface,
    renderedChatSessionId,
    renderedChatTarget,
    renderedChatTargetKey,
    shouldPreferPrefetchedHtml,
  ]);

  const chatSource = useMemo<ChatSource | null>(() => {
    if (!renderedChatTarget) {
      return null;
    }

    if (!hasSession && !renderedChatLoginToken && !canUseRemoteSessionForChatSource) {
      return null;
    }

    if (Platform.OS !== 'web' && hasPrefetchedHtml && shouldPreferPrefetchedHtml) {
      const prefetchedBaseUrl = effectiveChatHtmlBaseUrl ?? directChatUri;
      return {
        html: effectiveChatHtmlContent as string,
        ...(prefetchedBaseUrl ? { baseUrl: prefetchedBaseUrl } : {}),
      };
    }

    const uri = directChatUri;
    const authHeaders = {
      ...buildAuthHeaders(),
      ...MOBILE_REMOTE_WEBVIEW_HEADERS,
    };
    return {
      ...(uri ? { uri } : {}),
      headers: authHeaders,
    };
  }, [
    hasSession,
    renderedChatLoginToken,
    canUseRemoteSessionForChatSource,
    accessTokenVersion,
    cachedPrefetchedHtmlEntry,
    chatHtmlContent,
    chatHtmlDeviceId,
    chatHtmlBaseUrl,
    chatHtmlFailedTargetKey,
    chatHtmlSessionId,
    effectiveChatHtmlContent,
    effectiveChatHtmlBaseUrl,
    effectiveChatHtmlDeviceId,
    effectiveChatHtmlSessionId,
    buildAuthHeaders,
    directChatUri,
    hasPrefetchedHtml,
    renderedChatTargetKey,
    renderedChatSessionId,
    activeChat,
    shouldPreferPrefetchedHtml,
    chatHtmlTargetKey,
  ]);

  const pairedChatSource = useMemo<ChatSource | null>(() => {
    if (!pairedChatTarget) {
      return null;
    }
    const pairedLoginToken =
      typeof pairedChatTarget.loginToken === 'string' &&
      pairedChatTarget.loginToken.trim().length > 0
        ? pairedChatTarget.loginToken.trim()
        : null;
    if (!hasSession && !pairedLoginToken && !sourceRemoteSessionToken) {
      return null;
    }
    return {
      uri: buildMobileRemoteChatUrl(pairedChatTarget.agentId, {
        sessionId: pairedChatTarget.sessionId,
        workspaceId: pairedChatTarget.workspaceId,
        title: pairedChatTarget.title,
        context: pairedChatTarget.context,
        examplePhraseFilter: pairedChatTarget.examplePhraseFilter,
        mode: pairedChatTarget.mode ?? undefined,
        audit: pairedChatTarget.audit === true,
        loginToken: pairedChatTarget.loginToken ?? undefined,
        deviceId: resolveTargetDeviceId(pairedChatTarget, activeRemoteDeviceId),
      }),
      headers: {
        ...buildAuthHeaders(),
        ...MOBILE_REMOTE_WEBVIEW_HEADERS,
      },
    };
  }, [
    activeRemoteDeviceId,
    buildAuthHeaders,
    hasSession,
    pairedChatTarget,
    sourceRemoteSessionToken,
  ]);

  const closeChatModal = useCallback(() => {
    logAppEvent('chat_overlay_closed', {
      had_active_chat: Boolean(activeChat),
    });
    if (warmChatOpenTimeoutRef.current) {
      clearTimeout(warmChatOpenTimeoutRef.current);
      warmChatOpenTimeoutRef.current = null;
    }
    setActiveChat(null);
    setMountedChatTarget(null);
    setWarmingChatTarget(null);
    setChatReady(false);
    clearRefreshState();
    setIsRestoringSession(false);
    setAgentsLoading(false);
    setChatsLoading(false);
    setTimeout(() => {
      mainScrollViewRef.current?.scrollTo({ y: 0, animated: false });
    }, 100);
  }, [
    activeChat,
    clearRefreshState,
    logAppEvent,
    mainScrollViewRef,
    setActiveChat,
    setAgentsLoading,
    setChatReady,
    setChatsLoading,
    setIsRestoringSession,
    setMountedChatTarget,
    setWarmingChatTarget,
    warmChatOpenTimeoutRef,
  ]);

  const renderedChatTargetDeviceId = resolveTargetDeviceId(
    renderedChatTarget,
    activeRemoteDeviceId
  );
  const renderedSurfaceMode =
    renderedChatTarget?.surface === 'computer' || renderedChatTarget?.surface === 'terminal'
      ? 'remote-surface'
      : 'chat';
  const targetRemoteSession = renderedChatTargetDeviceId
    ? (remoteSessionByDevice[renderedChatTargetDeviceId] ??
      remoteSessionByDeviceRef.current[renderedChatTargetDeviceId])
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
  const shouldRestoreEncryptionMaterial =
    renderedSurfaceMode === 'remote-surface' || !renderedChatTarget?.workspaceId;
  const targetServerPublicKey =
    shouldRestoreEncryptionMaterial &&
    typeof targetRemoteSession?.serverPublicKey === 'string' &&
    targetRemoteSession.serverPublicKey.trim().length > 0
      ? targetRemoteSession.serverPublicKey.trim()
      : null;
  const normalizedFallbackRemoteDeviceId =
    typeof activeRemoteDeviceId === 'string' && activeRemoteDeviceId.trim().length > 0
      ? activeRemoteDeviceId.trim()
      : null;
  const canUseCurrentRemoteSessionFallback =
    !renderedChatTargetDeviceId || renderedChatTargetDeviceId === normalizedFallbackRemoteDeviceId;
  const remoteSessionIdToRestore =
    targetRemoteSessionId ??
    (canUseCurrentRemoteSessionFallback ? remoteSessionIdRef.current : null);
  const remoteSessionTokenToRestore =
    targetRemoteSessionToken ??
    (canUseCurrentRemoteSessionFallback ? remoteSessionTokenRef.current : null);
  const publicSessionIdToRestore = publicSessionIdRef.current;
  const csrfTokenToRestore = csrfTokenRef.current;
  const shouldInjectRemoteSurfaceKeyMaterial = renderedSurfaceMode === 'remote-surface';
  const signingKeysToRestore =
    canUseCurrentRemoteSessionFallback || shouldInjectRemoteSurfaceKeyMaterial
      ? signingKeysRef.current
      : null;
  const encryptionKeysToRestore = !shouldRestoreEncryptionMaterial
    ? null
    : encryptionKeysRef.current && targetServerPublicKey
      ? {
          ...encryptionKeysRef.current,
          serverPublicKeyBase64: targetServerPublicKey,
        }
      : encryptionKeysRef.current;
  const clientInstanceIdToRestore = clientInstanceIdRef.current;
  const derivedAesKeyBase64ToRestore =
    shouldRestoreEncryptionMaterial &&
    derivedAesKeyRef.current &&
    (!targetServerPublicKey ||
      encryptionKeysRef.current?.serverPublicKeyBase64 === targetServerPublicKey)
      ? arrayBufferToBase64(derivedAesKeyRef.current)
      : null;

  const webViewBridgeScript = useMemo(() => {
    return buildMobileWebViewBridgeScript({
      currentAccessToken: spoofTokenRef.current || accessTokenRef.current,
      userEmail: spoofEmail ?? userEmail,
      publicSessionIdToRestore,
      csrfTokenToRestore,
      renderedChatTarget,
      surfaceMode: renderedSurfaceMode,
      remoteDeviceId: renderedChatTargetDeviceId,
      parseCompositeAgentId,
      remoteSessionIdToRestore,
      remoteSessionTokenToRestore,
      remoteSessionCookieResetKey,
      remoteApiBaseUrl,
      clientInstanceIdToRestore,
      signingKeysToRestore,
      encryptionKeysToRestore,
      derivedAesKeyBase64: derivedAesKeyBase64ToRestore,
      webGaMeasurementId: WEB_GA_MEASUREMENT_ID,
      iosGaMeasurementId: IOS_GA_MEASUREMENT_ID,
      androidGaMeasurementId: ANDROID_GA_MEASUREMENT_ID,
    });
  }, [
    accessTokenRef,
    accessTokenVersion,
    clientInstanceIdToRestore,
    csrfTokenToRestore,
    derivedAesKeyBase64ToRestore,
    encryptionKeysToRestore,
    publicSessionIdToRestore,
    remoteApiBaseUrl,
    renderedTargetDeviceId,
    remoteSessionCookieResetKey,
    remoteSessionIdToRestore,
    remoteSessionTokenToRestore,
    remoteSessionByDevice,
    remoteSessionByDeviceRef,
    renderedChatTarget?.agentId,
    renderedChatTarget?.deviceId,
    renderedChatTarget?.initialSessionSnapshot,
    renderedChatTarget?.launchIntent,
    renderedChatTarget?.audit,
    renderedChatTarget?.loginToken,
    renderedChatTarget?.mode,
    renderedChatTarget?.sessionId,
    renderedSurfaceMode,
    signingKeysToRestore,
    spoofEmail,
    spoofTokenRef,
    userEmail,
  ]);

  const pairedChatWebViewBridgeScript = useMemo(() => {
    if (!pairedChatTarget) {
      return null;
    }
    return buildMobileWebViewBridgeScript({
      currentAccessToken: spoofTokenRef.current || accessTokenRef.current,
      userEmail: spoofEmail ?? userEmail,
      publicSessionIdToRestore,
      csrfTokenToRestore,
      renderedChatTarget: pairedChatTarget,
      surfaceMode: 'chat',
      remoteDeviceId: resolveTargetDeviceId(pairedChatTarget, activeRemoteDeviceId),
      parseCompositeAgentId,
      remoteSessionIdToRestore,
      remoteSessionTokenToRestore,
      remoteSessionCookieResetKey,
      remoteApiBaseUrl,
      clientInstanceIdToRestore,
      signingKeysToRestore,
      encryptionKeysToRestore,
      derivedAesKeyBase64: derivedAesKeyBase64ToRestore,
      webGaMeasurementId: WEB_GA_MEASUREMENT_ID,
      iosGaMeasurementId: IOS_GA_MEASUREMENT_ID,
      androidGaMeasurementId: ANDROID_GA_MEASUREMENT_ID,
    });
  }, [
    accessTokenRef,
    activeRemoteDeviceId,
    clientInstanceIdToRestore,
    csrfTokenToRestore,
    derivedAesKeyBase64ToRestore,
    encryptionKeysToRestore,
    pairedChatTarget,
    publicSessionIdToRestore,
    remoteApiBaseUrl,
    remoteSessionCookieResetKey,
    remoteSessionIdToRestore,
    remoteSessionTokenToRestore,
    signingKeysToRestore,
    spoofEmail,
    spoofTokenRef,
    userEmail,
  ]);

  useEffect(() => {
    if (!activeChatTargetKey) {
      setChatReady(false);
      return;
    }
    const activeChatHasInitialSnapshot =
      Boolean(activeChat?.initialSessionSnapshot) &&
      ((activeChat?.initialSessionSnapshot?.messages?.length ?? 0) > 0 ||
        (activeChat?.initialSessionSnapshot?.toolExecutions?.length ?? 0) > 0);
    if (activeChatHasInitialSnapshot) {
      if (loadedChatTargetKey !== activeChatTargetKey) {
        setChatReady(false);
      }
      return;
    }
    setChatReady(loadedChatTargetKey === activeChatTargetKey);
  }, [activeChat, activeChatTargetKey, loadedChatTargetKey, setChatReady]);

  useEffect(() => {
    if (activeChat || !warmingChatTarget) {
      return;
    }
    const warmingTargetKey = buildChatTargetCacheKey(warmingChatTarget, activeRemoteDeviceId);
    if (!warmingTargetKey || loadedChatTargetKey !== warmingTargetKey) {
      return;
    }
    openBuilderChat(warmingChatTarget);
  }, [activeChat, activeRemoteDeviceId, loadedChatTargetKey, openBuilderChat, warmingChatTarget]);

  useEffect(() => {
    if (Platform.OS !== 'android') {
      return;
    }
    if (!activeChat) {
      return;
    }
    const backHandler = BackHandler.addEventListener('hardwareBackPress', () => {
      if (activeChat.surface === 'computer' || activeChat.surface === 'terminal') {
        const pairedTarget = activeChat.pairedChatTarget ?? null;
        if (pairedTarget) {
          openBuilderChat({
            ...pairedTarget,
            surface: 'chat',
            openLoadingImmediately: false,
            reloadNonce: pairedTarget.reloadNonce ?? null,
          });
          return true;
        }
      }
      closeChatModal();
      return true;
    });
    return () => backHandler.remove();
  }, [activeChat, closeChatModal, openBuilderChat]);

  useEffect(() => {
    if (chatReady) {
      return;
    }
    const timer = setTimeout(() => {
      setChatReady(true);
    }, 15000);
    return () => clearTimeout(timer);
  }, [chatReady, setChatReady]);

  return {
    renderedChatTarget,
    renderedChatTargetKey,
    chatSource,
    pairedChatTarget,
    pairedChatTargetKey,
    pairedChatSource,
    pairedChatWebViewBridgeScript,
    webViewBridgeScript,
    closeChatModal,
  };
}
