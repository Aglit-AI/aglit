import { useCallback, useEffect } from 'react';
import { InteractionManager } from 'react-native';

import { useMobileAccountDrawerStore } from '../stores/mobile-account-drawer-store';
import { useMobileNavDrawerStore } from '../stores/mobile-nav-drawer-store';

const buildChatTargetCacheKey = (
  target: {
    agentId: string;
    sessionId?: string;
    context?: string | null;
    examplePhraseFilter?: string | string[] | null;
    mode?: string | null;
    surface?: 'chat' | 'computer' | 'terminal';
    deviceId?: string | null;
    urlPath?: string | null;
    reloadNonce?: string | null;
  } | null,
  activeDeviceId: string | null
): string | null => {
  if (!target) {
    return null;
  }
  const resolvedDeviceId =
    typeof target.deviceId === 'string' && target.deviceId.trim().length > 0
      ? target.deviceId.trim()
      : typeof activeDeviceId === 'string' && activeDeviceId.trim().length > 0
        ? activeDeviceId.trim()
        : null;
  return JSON.stringify({
    agentId: target.agentId,
    sessionId: target.sessionId ?? null,
    context: target.context ?? null,
    examplePhraseFilter: target.examplePhraseFilter ?? null,
    mode: target.mode ?? null,
    surface: target.surface ?? 'chat',
    deviceId: resolvedDeviceId,
    urlPath: target.urlPath ?? null,
    reloadNonce: target.reloadNonce ?? null,
  });
};

export function useMobileChatActivation(props: any) {
  const {
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    loadedChatTargetKey,
    pendingChatTargetRef,
    pendingChatInteractionRef,
    pendingChatTimeoutRef,
    warmChatOpenTimeoutRef,
    chatTransitionStartedAtRef,
    chatWarmOpenTimeoutMs,
    chatOpenFallbackDelayMs,
    rootAgentId,
    buildRootAgentSession,
    resolveAgentTarget,
    logAppEvent,
    setMountedChatTarget,
    setWarmingChatTarget,
    setActiveChat,
  } = props;
  const showNavDrawer = useMobileNavDrawerStore(state => state.showNavDrawer);
  const setShowNavDrawer = useMobileNavDrawerStore(state => state.setShowNavDrawer);
  const showAccountDrawer = useMobileAccountDrawerStore(state => state.showAccountDrawer);
  const setShowAccountDrawer = useMobileAccountDrawerStore(state => state.setShowAccountDrawer);

  const cancelPendingChatSchedule = useCallback(() => {
    const interactionHandle = pendingChatInteractionRef.current;
    if (interactionHandle && typeof interactionHandle.cancel === 'function') {
      interactionHandle.cancel();
    }
    pendingChatInteractionRef.current = null;
    if (pendingChatTimeoutRef.current) {
      clearTimeout(pendingChatTimeoutRef.current);
      pendingChatTimeoutRef.current = null;
    }
  }, [pendingChatInteractionRef, pendingChatTimeoutRef]);

  const cancelWarmChatOpen = useCallback(() => {
    if (warmChatOpenTimeoutRef.current) {
      clearTimeout(warmChatOpenTimeoutRef.current);
      warmChatOpenTimeoutRef.current = null;
    }
  }, [warmChatOpenTimeoutRef]);

  const openBuilderChat = useCallback(
    (target: any) => {
      cancelWarmChatOpen();
      chatTransitionStartedAtRef.current = Date.now();
      console.error('[chat] opening', {
        agentId: target.agentId,
        title: target.title,
        sessionId: target.sessionId ?? null,
        surface: target.surface ?? 'chat',
        deviceId: target.deviceId ?? null,
      });
      logAppEvent('chat_overlay_opened', {
        chat_mode: target.mode ?? 'chat',
        has_session_id: Boolean(target.sessionId),
        has_context: Boolean(target.context),
      });
      setMountedChatTarget(target);
      setWarmingChatTarget(target);
      setActiveChat(target);
    },
    [
      cancelWarmChatOpen,
      chatTransitionStartedAtRef,
      logAppEvent,
      setActiveChat,
      setMountedChatTarget,
      setWarmingChatTarget,
    ]
  );

  const flushPendingChatTarget = useCallback(() => {
    const target = pendingChatTargetRef.current;
    if (!target) {
      return;
    }
    pendingChatTargetRef.current = null;
    openBuilderChat(target);
  }, [openBuilderChat, pendingChatTargetRef]);

  const scheduleChatActivation = useCallback(
    (target: any, delayMs: number) => {
      pendingChatTargetRef.current = target;
      cancelPendingChatSchedule();
      if (!pendingChatTargetRef.current) {
        return;
      }

      pendingChatInteractionRef.current = InteractionManager.runAfterInteractions(() => {
        pendingChatInteractionRef.current = null;
        if (pendingChatTimeoutRef.current) {
          clearTimeout(pendingChatTimeoutRef.current);
          pendingChatTimeoutRef.current = null;
        }
        console.log('[chat] interaction complete, opening chat');
        flushPendingChatTarget();
      });

      pendingChatTimeoutRef.current = setTimeout(() => {
        if (
          pendingChatInteractionRef.current &&
          typeof pendingChatInteractionRef.current.cancel === 'function'
        ) {
          pendingChatInteractionRef.current.cancel();
          pendingChatInteractionRef.current = null;
        }
        console.log('[chat] fallback activation firing');
        flushPendingChatTarget();
        if (pendingChatTimeoutRef.current) {
          clearTimeout(pendingChatTimeoutRef.current);
          pendingChatTimeoutRef.current = null;
        }
      }, delayMs);
    },
    [
      cancelPendingChatSchedule,
      flushPendingChatTarget,
      pendingChatInteractionRef,
      pendingChatTargetRef,
      pendingChatTimeoutRef,
    ]
  );

  const createRootAgentChatTarget = useCallback(
    (
      contextId: string,
      title: string,
      options?: { extraContext?: string | null; sessionId?: string | null }
    ) => {
      const extraSegments = options?.extraContext ? [options.extraContext] : [];
      const session = buildRootAgentSession(contextId, extraSegments);
      console.log('[createRootAgentChatTarget] session:', {
        contextId,
        sessionContext: session.sessionContext?.slice(0, 50),
        examplePhraseTagFilter: session.examplePhraseTagFilter,
        definition: session.definition?.id,
      });
      const resolvedAgent = resolveAgentTarget(rootAgentId, activeRemoteDeviceIdRef.current);
      const target = {
        agentId: resolvedAgent.agentId,
        title,
        sessionId: options?.sessionId ?? undefined,
        context: session.sessionContext ?? null,
        examplePhraseFilter: session.examplePhraseTagFilter ?? null,
      };
      const builderType = contextId.startsWith('tool_builder')
        ? 'tool'
        : contextId.startsWith('agent_builder')
          ? 'agent'
          : contextId.startsWith('task_builder')
            ? 'task'
            : contextId.includes('browser')
              ? 'browser'
              : contextId.includes('container')
                ? 'container'
                : 'other';
      logAppEvent('builder_chat_started', {
        builder_context: contextId,
        builder_type: builderType,
      });
      if (builderType === 'tool') {
        logAppEvent('tool_builder_opened', {
          builder_context: contextId,
        });
      }
      console.log('[createRootAgentChatTarget] target:', {
        agentId: target.agentId,
        title: target.title,
        examplePhraseFilter: target.examplePhraseFilter,
      });
      return target;
    },
    [activeRemoteDeviceIdRef, buildRootAgentSession, logAppEvent, resolveAgentTarget, rootAgentId]
  );

  const queueActiveChat = useCallback(
    (target: any) => {
      const hadOverlay = showNavDrawer || showAccountDrawer;
      const targetKey = buildChatTargetCacheKey(target, activeRemoteDeviceId);
      const isRemoteControlSurface = (target.surface ?? 'chat') !== 'chat';
      const hasOptimisticSnapshot =
        Boolean(target.initialSessionSnapshot) &&
        ((target.initialSessionSnapshot?.messages?.length ?? 0) > 0 ||
          (target.initialSessionSnapshot?.toolExecutions?.length ?? 0) > 0);
      setShowNavDrawer(false);
      setShowAccountDrawer(false);
      setMountedChatTarget(target);
      setWarmingChatTarget(target);
      console.log('[chat] queue target', {
        agentId: target.agentId,
        sessionId: target.sessionId,
        examplePhraseFilter: target.examplePhraseFilter,
        context: target.context?.slice(0, 50),
        openLoadingImmediately: target.openLoadingImmediately === true,
        hadOverlay,
      });
      if (!hadOverlay) {
        cancelPendingChatSchedule();
        pendingChatTargetRef.current = null;
        if (
          isRemoteControlSurface ||
          hasOptimisticSnapshot ||
          target.openLoadingImmediately === true
        ) {
          openBuilderChat(target);
          return;
        }
        if (targetKey && loadedChatTargetKey === targetKey) {
          openBuilderChat(target);
          return;
        }
        cancelWarmChatOpen();
        setActiveChat(null);
        warmChatOpenTimeoutRef.current = setTimeout(() => {
          warmChatOpenTimeoutRef.current = null;
          console.log('[chat] warm fallback opening visible overlay', {
            agentId: target.agentId,
            sessionId: target.sessionId,
          });
          openBuilderChat(target);
        }, chatWarmOpenTimeoutMs);
        return;
      }

      cancelPendingChatSchedule();
      pendingChatTargetRef.current = target;
    },
    [
      activeRemoteDeviceId,
      cancelPendingChatSchedule,
      cancelWarmChatOpen,
      chatWarmOpenTimeoutMs,
      loadedChatTargetKey,
      openBuilderChat,
      pendingChatTargetRef,
      setActiveChat,
      setMountedChatTarget,
      setShowAccountDrawer,
      setShowNavDrawer,
      setWarmingChatTarget,
      showAccountDrawer,
      showNavDrawer,
      warmChatOpenTimeoutRef,
    ]
  );

  useEffect(() => {
    const pending = pendingChatTargetRef.current;
    if (!pending) {
      return;
    }
    if (showNavDrawer || showAccountDrawer) {
      return;
    }
    scheduleChatActivation(pending, chatOpenFallbackDelayMs);
  }, [
    chatOpenFallbackDelayMs,
    pendingChatTargetRef,
    scheduleChatActivation,
    showAccountDrawer,
    showNavDrawer,
  ]);

  useEffect(
    () => () => {
      cancelPendingChatSchedule();
      pendingChatTargetRef.current = null;
    },
    [cancelPendingChatSchedule, pendingChatTargetRef]
  );

  return {
    cancelPendingChatSchedule,
    cancelWarmChatOpen,
    createRootAgentChatTarget,
    openBuilderChat,
    queueActiveChat,
  };
}
