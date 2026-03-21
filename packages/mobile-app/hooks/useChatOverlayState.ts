import { type ChatModeParam, isValidChatModeParam } from '@aglit-ai/types';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { MutableRefObject } from 'react';
import { BackHandler, Platform } from 'react-native';
import type { ScrollView as ScrollViewType } from 'react-native';

import type { MobileAnalyticsParams } from '../analytics';
import { arrayBufferToBase64 } from '../crypto';
import {
  ANDROID_GA_MEASUREMENT_ID,
  CHAT_HOST_URL,
  IOS_GA_MEASUREMENT_ID,
  WEB_GA_MEASUREMENT_ID,
} from '../config/mobileRuntimeConfig';
import { buildMobileWebViewBridgeScript } from './useMobileWebViewBridgeScript';
import { parseCompositeAgentId } from '../lib/mobileAppHelpers';
import type { ActiveChatTarget } from '../types/mobileApp';

type ChatPathOptions = {
  sessionId?: string | null;
  context?: string | null;
  examplePhraseFilter?: string | string[] | null;
  mode?: ChatModeParam | null;
  deviceId?: string | null;
};

type ChatSource = {
  uri: string;
  headers?: Record<string, string>;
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
  remoteSessionTokenRef: MutableRefObject<string | null>;
  remoteSessionIdRef: MutableRefObject<string | null>;
  clientInstanceIdRef: MutableRefObject<string | null>;
  signingKeysRef: MutableRefObject<SigningKeysRecord | null>;
  encryptionKeysRef: MutableRefObject<EncryptionKeysRecord | null>;
  derivedAesKeyRef: MutableRefObject<ArrayBuffer | Uint8Array | null>;
  userEmail: string | null;
  loadedChatTargetKey: string | null;
  remoteSessionCookieResetKey: number;
  openBuilderChat: (target: ActiveChatTarget) => void;
  setChatReady: (ready: boolean) => void;
  setActiveChat: (target: ActiveChatTarget | null) => void;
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
  console.log('[buildRemoteChatPath] options:', {
    agentId: baseAgentId,
    sessionId: options.sessionId,
    context: options.context?.slice(0, 50),
    examplePhraseFilter: options.examplePhraseFilter,
  });
  if (options.sessionId && options.sessionId.trim().length > 0) {
    params.set('sessionId', options.sessionId.trim());
  }
  if (typeof options.deviceId === 'string' && options.deviceId.trim().length > 0) {
    params.set('deviceId', options.deviceId.trim());
  }
  appendContextParams(params, options);
  params.set('client', 'mobile');
  const path = `/remote-access/user?${params.toString()}`;
  console.log('[buildRemoteChatPath] result:', path);
  return path;
};

const buildChatUrl = (agentId: string, options?: string | ChatPathOptions) => {
  return `${CHAT_HOST_URL}${buildRemoteChatPath(agentId, options)}`;
};

const buildChatTargetCacheKey = (
  target: ActiveChatTarget | null,
  deviceId: string | null
): string | null => {
  if (!target) {
    return null;
  }
  return JSON.stringify({
    agentId: target.agentId,
    sessionId: target.sessionId ?? null,
    context: target.context ?? null,
    examplePhraseFilter: target.examplePhraseFilter ?? null,
    mode: target.mode ?? null,
    deviceId: typeof deviceId === 'string' && deviceId.trim().length > 0 ? deviceId.trim() : null,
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
  remoteSessionTokenRef,
  remoteSessionIdRef,
  clientInstanceIdRef,
  signingKeysRef,
  encryptionKeysRef,
  derivedAesKeyRef,
  userEmail,
  loadedChatTargetKey,
  remoteSessionCookieResetKey,
  openBuilderChat,
  setChatReady,
  setActiveChat,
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
  const [didRequestChatPermissions, setDidRequestChatPermissions] = useState(false);
  const renderedChatTarget = activeChat ?? warmingChatTarget ?? mountedChatTarget;

  const activeChatTargetKey = useMemo(
    () => buildChatTargetCacheKey(activeChat, activeRemoteDeviceId),
    [activeChat, activeRemoteDeviceId]
  );
  const renderedChatTargetKey = useMemo(
    () => buildChatTargetCacheKey(renderedChatTarget, activeRemoteDeviceId),
    [renderedChatTarget, activeRemoteDeviceId]
  );

  const chatSource = useMemo(() => {
    console.log(
      '[chatSource] computing, renderedChat:',
      renderedChatTarget?.agentId,
      renderedChatTarget?.sessionId
    );
    if (!renderedChatTarget || !hasSession) {
      return null;
    }

    const token = accessTokenRef.current;
    const remoteSessionToken = remoteSessionTokenRef.current;
    const uri = buildChatUrl(renderedChatTarget.agentId, {
      sessionId: renderedChatTarget.sessionId,
      context: renderedChatTarget.context,
      examplePhraseFilter: renderedChatTarget.examplePhraseFilter,
      mode: renderedChatTarget.mode ?? undefined,
      deviceId: activeRemoteDeviceId,
    });
    let source: ChatSource = { uri };
    if (token && token.length > 0) {
      const bearerToken = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      const headers: Record<string, string> = {
        Authorization: bearerToken,
        'X-Aglit-Authorization': bearerToken,
      };
      if (remoteSessionToken && remoteSessionToken.length > 0) {
        headers['X-Aglit-Remote-Session'] = remoteSessionToken;
      }
      source = { uri, headers };
    }
    console.log('[chatSource] Fallback to URL loading:', source.uri);
    return source;
  }, [
    renderedChatTarget?.agentId,
    renderedChatTarget?.context,
    renderedChatTarget?.examplePhraseFilter,
    renderedChatTarget?.mode,
    renderedChatTarget?.sessionId,
    hasSession,
    accessTokenVersion,
    activeRemoteDeviceId,
    accessTokenRef,
    remoteSessionTokenRef,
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
    setWarmingChatTarget,
    warmChatOpenTimeoutRef,
  ]);

  const webViewBridgeScript = useMemo(() => {
    return buildMobileWebViewBridgeScript({
      currentAccessToken: accessTokenRef.current,
      userEmail,
      renderedChatTarget,
      parseCompositeAgentId,
      remoteSessionIdToRestore: remoteSessionIdRef.current,
      remoteSessionTokenToRestore: remoteSessionTokenRef.current,
      remoteSessionCookieResetKey,
      clientInstanceIdToRestore: clientInstanceIdRef.current,
      signingKeysToRestore: signingKeysRef.current,
      encryptionKeysToRestore: encryptionKeysRef.current,
      derivedAesKeyBase64: derivedAesKeyRef.current
        ? arrayBufferToBase64(derivedAesKeyRef.current)
        : null,
      webGaMeasurementId: WEB_GA_MEASUREMENT_ID,
      iosGaMeasurementId: IOS_GA_MEASUREMENT_ID,
      androidGaMeasurementId: ANDROID_GA_MEASUREMENT_ID,
    });
  }, [
    accessTokenRef,
    accessTokenVersion,
    clientInstanceIdRef,
    derivedAesKeyRef,
    encryptionKeysRef,
    remoteSessionCookieResetKey,
    remoteSessionIdRef,
    remoteSessionTokenRef,
    renderedChatTarget?.agentId,
    renderedChatTarget?.initialSessionSnapshot,
    renderedChatTarget?.mode,
    renderedChatTarget?.sessionId,
    signingKeysRef,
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
  }, [
    activeChat,
    activeRemoteDeviceId,
    loadedChatTargetKey,
    openBuilderChat,
    warmingChatTarget,
  ]);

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
    if (!activeChat || Platform.OS !== 'android' || didRequestChatPermissions) {
      return;
    }
    setDidRequestChatPermissions(true);
    Promise.all([requestMicrophonePermission(), requestCameraPermission()]).then(
      ([micGranted, cameraGranted]) => {
        if (!micGranted) {
          console.warn('[permissions] Microphone permission denied for WebView');
        }
        if (!cameraGranted) {
          console.warn('[permissions] Camera permission denied for WebView');
        }
      }
    );
  }, [activeChat, didRequestChatPermissions, requestCameraPermission, requestMicrophonePermission]);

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
    webViewBridgeScript,
    closeChatModal,
  };
}
