import { type ChatModeParam, isValidChatModeParam } from '@aglit-ai/types';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { MutableRefObject } from 'react';
import { BackHandler, Platform } from 'react-native';
import type { ScrollView as ScrollViewType } from 'react-native';

import type { MobileAnalyticsParams } from '../analytics';
import { arrayBufferToBase64 } from '../crypto';
import {
  ANDROID_GA_MEASUREMENT_ID,
  IOS_GA_MEASUREMENT_ID,
  REMOTE_SURFACE_HOST_URL,
  WEB_GA_MEASUREMENT_ID,
} from '../config/mobileRuntimeConfig';
import { buildMobileWebViewBridgeScript } from './useMobileWebViewBridgeScript';
import { getCachedChatHtmlBySession } from './useMobileChatHtmlPrefetch';
import { parseCompositeAgentId } from '../lib/mobileAppHelpers';
import type { ActiveChatTarget } from '../types/mobileApp';

type ChatPathOptions = {
  sessionId?: string | null;
  workspaceId?: string | null;
  context?: string | null;
  examplePhraseFilter?: string | string[] | null;
  mode?: ChatModeParam | null;
  deviceId?: string | null;
};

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

type SigningKeysRecord = {
  privateKeyBase64?: string;
  publicKeyBase64?: string;
  algorithm?: string;
};

type EncryptionKeysRecord = {
  publicKeyBase64?: string;
  privateKeyBase64?: string;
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

const normalizeChatOptions = (sessionIdOrOptions?: string | ChatPathOptions): ChatPathOptions => {
  if (!sessionIdOrOptions) {
    return {};
  }
  if (typeof sessionIdOrOptions === 'string') {
    return { sessionId: sessionIdOrOptions };
  }
  return sessionIdOrOptions;
};

const appendContextParams = (params: URLSearchParams, options: ChatPathOptions) => {
  const { context, examplePhraseFilter, mode } = options;
  if (typeof context === 'string' && context.trim().length > 0) {
    params.set('context', context.trim());
  }
  if (isValidChatModeParam(mode)) {
    params.set('mode', mode);
  }
  if (!examplePhraseFilter) {
    return;
  }
  const filters = Array.isArray(examplePhraseFilter) ? examplePhraseFilter : [examplePhraseFilter];
  filters
    .map(filter => (typeof filter === 'string' ? filter.trim() : ''))
    .filter(Boolean)
    .forEach(filter => params.append('examplePhraseFilter', filter));
};

const buildRemoteChatPath = (agentId: string, sessionIdOrOptions?: string | ChatPathOptions) => {
  const params = new URLSearchParams();
  const { agentId: baseAgentId } = parseCompositeAgentId(agentId);
  params.set('agentId', baseAgentId);
  const options = normalizeChatOptions(sessionIdOrOptions);
  if (options.sessionId && options.sessionId.trim().length > 0) {
    params.set('sessionId', options.sessionId.trim());
  }
  if (typeof options.deviceId === 'string' && options.deviceId.trim().length > 0) {
    params.set('deviceId', options.deviceId.trim());
  }
  if (typeof options.workspaceId === 'string' && options.workspaceId.trim().length > 0) {
    params.set('workspaceId', options.workspaceId.trim());
  }
  appendContextParams(params, options);
  params.set('client', 'mobile');
  return `/remote-access?${params.toString()}`;
};

const buildChatUrl = (agentId: string, options?: string | ChatPathOptions) => {
  return `${REMOTE_SURFACE_HOST_URL}${buildRemoteChatPath(agentId, options)}`;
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
  return JSON.stringify({
    agentId: baseAgentId,
    sessionId: target.sessionId ?? null,
    workspaceId: target.workspaceId ?? null,
    context: target.context ?? null,
    examplePhraseFilter: target.examplePhraseFilter ?? null,
    mode: target.mode ?? null,
    surface: target.surface ?? 'chat',
    deviceId: resolvedDeviceId,
    urlPath: target.urlPath ?? null,
  });
};

const buildRemoteSurfaceUrl = (
  target: ActiveChatTarget,
  fallbackDeviceId: string | null
): string | null => {
  const surface = target.surface ?? 'chat';
  if (surface === 'chat') {
    return null;
  }
  const basePath =
    typeof target.urlPath === 'string' && target.urlPath.trim().length > 0
      ? target.urlPath.trim()
      : null;
  if (!basePath) {
    return null;
  }
  const url = new URL(basePath, REMOTE_SURFACE_HOST_URL);
  if (!url.searchParams.has('client')) {
    url.searchParams.set('client', 'mobile');
  }
  const resolvedDeviceId = resolveTargetDeviceId(target, fallbackDeviceId);
  if (resolvedDeviceId && !url.searchParams.has('deviceId')) {
    url.searchParams.set('deviceId', resolvedDeviceId);
  }
  if (
    typeof target.workspaceId === 'string' &&
    target.workspaceId.trim().length > 0 &&
    !url.searchParams.has('workspaceId')
  ) {
    url.searchParams.set('workspaceId', target.workspaceId.trim());
  }
  return url.toString();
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
}: UseChatOverlayStateProps): {
  renderedChatTarget: ActiveChatTarget | null;
  renderedChatTargetKey: string | null;
  chatSource: ChatSource | null;
  webViewBridgeScript: string;
  closeChatModal: () => void;
} {
  const renderedChatTarget = mountedChatTarget ?? activeChat ?? warmingChatTarget;

  const activeChatTargetKey = useMemo(
    () => buildChatTargetCacheKey(activeChat, activeRemoteDeviceId),
    [activeChat, activeRemoteDeviceId]
  );
  const renderedChatTargetKey = useMemo(
    () => buildChatTargetCacheKey(renderedChatTarget, activeRemoteDeviceId),
    [renderedChatTarget, activeRemoteDeviceId]
  );
  const renderedChatSessionId =
    typeof renderedChatTarget?.sessionId === 'string' &&
    renderedChatTarget.sessionId.trim().length > 0
      ? renderedChatTarget.sessionId.trim()
      : null;
  const normalizedActiveRemoteDeviceId = resolveTargetDeviceId(
    renderedChatTarget,
    activeRemoteDeviceId
  );
  const cachedPrefetchedHtmlEntry = useMemo(
    () => getCachedChatHtmlBySession(renderedChatSessionId),
    [renderedChatSessionId]
  );
  const effectiveChatHtmlContent = chatHtmlContent ?? cachedPrefetchedHtmlEntry?.html ?? null;
  const effectiveChatHtmlSessionId =
    chatHtmlSessionId ?? cachedPrefetchedHtmlEntry?.sessionId ?? null;
  const effectiveChatHtmlDeviceId = chatHtmlDeviceId ?? cachedPrefetchedHtmlEntry?.deviceId ?? null;
  const effectiveChatHtmlBaseUrl = cachedPrefetchedHtmlEntry?.baseUrl ?? null;
  const hasPrefetchedHtml = Boolean(effectiveChatHtmlContent);
  const isRemoteControlSurface = (renderedChatTarget?.surface ?? 'chat') !== 'chat';
  const shouldPreferPrefetchedHtml = Platform.OS !== 'web' && Boolean(activeChat);

  const chatSource = useMemo(() => {
    if (!renderedChatTarget) {
      return null;
    }

    const isRemoteSurface = (renderedChatTarget.surface ?? 'chat') !== 'chat';
    if (!hasSession && !isRemoteSurface) {
      return null;
    }

    if (Platform.OS !== 'web' && hasPrefetchedHtml && shouldPreferPrefetchedHtml) {
      const prefetchedBaseUrl =
        effectiveChatHtmlBaseUrl ??
        ((renderedChatTarget.surface ?? 'chat') === 'chat'
          ? buildChatUrl(renderedChatTarget.agentId, {
              sessionId: renderedChatTarget.sessionId,
              workspaceId: renderedChatTarget.workspaceId,
              context: renderedChatTarget.context,
              examplePhraseFilter: renderedChatTarget.examplePhraseFilter,
              mode: renderedChatTarget.mode ?? undefined,
              deviceId: resolveTargetDeviceId(renderedChatTarget, activeRemoteDeviceId),
            })
          : (buildRemoteSurfaceUrl(renderedChatTarget, activeRemoteDeviceId) ??
            REMOTE_SURFACE_HOST_URL));
      return {
        html: effectiveChatHtmlContent as string,
        baseUrl: prefetchedBaseUrl,
      };
    }

    if ((renderedChatTarget.surface ?? 'chat') !== 'chat') {
      const uri = buildRemoteSurfaceUrl(renderedChatTarget, activeRemoteDeviceId);
      if (!uri) {
        return null;
      }
      const authHeaders = buildAuthHeaders();
      if (Object.keys(authHeaders).length === 0) {
        return { uri };
      }
      return { uri, headers: authHeaders };
    }

    const uri = buildChatUrl(renderedChatTarget.agentId, {
      sessionId: renderedChatTarget.sessionId,
      workspaceId: renderedChatTarget.workspaceId,
      context: renderedChatTarget.context,
      examplePhraseFilter: renderedChatTarget.examplePhraseFilter,
      mode: renderedChatTarget.mode ?? undefined,
      deviceId: resolveTargetDeviceId(renderedChatTarget, activeRemoteDeviceId),
    });
    const authHeaders = buildAuthHeaders();
    return Object.keys(authHeaders).length > 0 ? { uri, headers: authHeaders } : { uri };
  }, [
    renderedChatTarget?.agentId,
    renderedChatTarget?.context,
    renderedChatTarget?.examplePhraseFilter,
    renderedChatTarget?.mode,
    renderedChatTarget?.workspaceId,
    renderedChatTarget?.sessionId,
    hasSession,
    accessTokenVersion,
    activeRemoteDeviceId,
    cachedPrefetchedHtmlEntry,
    chatHtmlContent,
    chatHtmlDeviceId,
    chatHtmlFailedTargetKey,
    chatHtmlSessionId,
    effectiveChatHtmlContent,
    effectiveChatHtmlBaseUrl,
    effectiveChatHtmlDeviceId,
    effectiveChatHtmlSessionId,
    buildAuthHeaders,
    hasPrefetchedHtml,
    renderedChatTargetKey,
    renderedChatSessionId,
    activeChat,
    isRemoteControlSurface,
    shouldPreferPrefetchedHtml,
    chatHtmlTargetKey,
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

  const remoteSessionIdToRestore = remoteSessionIdRef.current;
  const remoteSessionTokenToRestore = remoteSessionTokenRef.current;
  const publicSessionIdToRestore = publicSessionIdRef.current;
  const csrfTokenToRestore = csrfTokenRef.current;
  const signingKeysToRestore = signingKeysRef.current;
  const encryptionKeysToRestore = encryptionKeysRef.current;
  const clientInstanceIdToRestore = clientInstanceIdRef.current;
  const derivedAesKeyBase64ToRestore = derivedAesKeyRef.current
    ? arrayBufferToBase64(derivedAesKeyRef.current)
    : null;

  const webViewBridgeScript = useMemo(() => {
    return buildMobileWebViewBridgeScript({
      currentAccessToken: spoofTokenRef.current || accessTokenRef.current,
      userEmail: spoofEmail ?? userEmail,
      publicSessionIdToRestore,
      csrfTokenToRestore,
      renderedChatTarget,
      surfaceMode: (renderedChatTarget?.surface ?? 'chat') === 'chat' ? 'chat' : 'remote-control',
      parseCompositeAgentId,
      remoteSessionIdToRestore,
      remoteSessionTokenToRestore,
      remoteSessionCookieResetKey,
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
    remoteSessionCookieResetKey,
    remoteSessionIdToRestore,
    remoteSessionTokenToRestore,
    renderedChatTarget?.agentId,
    renderedChatTarget?.initialSessionSnapshot,
    renderedChatTarget?.mode,
    renderedChatTarget?.sessionId,
    renderedChatTarget?.surface,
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
    if (!activeChatTargetKey) {
      return;
    }
    if (!chatSource?.html) {
      return;
    }
    if (loadedChatTargetKey !== activeChatTargetKey) {
      setChatReady(true);
    }
  }, [activeChatTargetKey, chatSource?.html, loadedChatTargetKey, setChatReady]);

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
      closeChatModal();
      return true;
    });
    return () => backHandler.remove();
  }, [activeChat, closeChatModal]);

  useEffect(() => {
    if (chatReady) {
      return;
    }
    if ((activeChat?.surface ?? 'chat') !== 'chat') {
      return;
    }
    const timer = setTimeout(() => {
      setChatReady(true);
    }, 15000);
    return () => clearTimeout(timer);
  }, [activeChat?.surface, chatReady, setChatReady]);

  return {
    renderedChatTarget,
    renderedChatTargetKey,
    chatSource,
    webViewBridgeScript,
    closeChatModal,
  };
}
