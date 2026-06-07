import { useCallback, useEffect } from 'react';
import { InteractionManager } from 'react-native';

import { useMobileAccountDrawerStore } from '../stores/mobile-account-drawer-store';
import { useMobileActiveSessionsStore } from '../stores/mobile-active-sessions-store';
import { upsertMobileCachedConversation } from '../stores/mobile-home-resource-store';
import { useMobileNavDrawerStore } from '../stores/mobile-nav-drawer-store';
import { parseCompositeAgentId } from '../lib/mobileAppHelpers';

const toValidTime = (value: unknown): number | null => {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.getTime();
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value).getTime();
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
};

const firstNonEmptyString = (...candidates: unknown[]): string | null => {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const trimmed = candidate.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return null;
};

const buildChatTargetCacheKey = (
  target: {
    agentId: string;
    title?: string;
    sessionId?: string;
    workspaceId?: string | null;
    context?: string | null;
    examplePhraseFilter?: string | string[] | null;
    mode?: string | null;
    deviceId?: string | null;
    surface?: 'chat' | 'computer' | 'terminal' | null;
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
  const { agentId: baseAgentId } = parseCompositeAgentId(target.agentId);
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
    title: target.title ?? null,
    context: target.context ?? null,
    examplePhraseFilter: target.examplePhraseFilter ?? null,
    mode: target.mode ?? null,
    reloadNonce: target.reloadNonce ?? null,
  });
};

const isRemoteSurfaceTarget = (target: { surface?: string | null } | null | undefined): boolean =>
  target?.surface === 'computer' || target?.surface === 'terminal';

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
    setChatReady,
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

  const attachRemoteDeviceId = useCallback(
    (target: any | null) => {
      if (!target) {
        return null;
      }
      const resolvedDeviceId =
        typeof target.deviceId === 'string' && target.deviceId.trim().length > 0
          ? target.deviceId.trim()
          : typeof activeRemoteDeviceIdRef.current === 'string' &&
              activeRemoteDeviceIdRef.current.trim().length > 0
            ? activeRemoteDeviceIdRef.current.trim()
            : null;
      if (!resolvedDeviceId) {
        return null;
      }
      if (target.deviceId === resolvedDeviceId) {
        return target;
      }
      return {
        ...target,
        deviceId: resolvedDeviceId,
      };
    },
    [activeRemoteDeviceIdRef]
  );

  const openBuilderChat = useCallback(
    (target: any) => {
      const normalizedTarget = attachRemoteDeviceId(target);
      if (!normalizedTarget) {
        return;
      }
      cancelWarmChatOpen();
      chatTransitionStartedAtRef.current = Date.now();
      if (__DEV__) {
        console.log('[mobile chat activation] open', {
          surface: normalizedTarget.surface ?? 'chat',
          agentId: normalizedTarget.agentId,
          sessionId: normalizedTarget.sessionId ?? null,
          workspaceId: normalizedTarget.workspaceId ?? null,
          deviceId: normalizedTarget.deviceId ?? null,
        });
      }
      logAppEvent('chat_overlay_opened', {
        chat_mode: normalizedTarget.mode ?? 'chat',
        has_session_id: Boolean(normalizedTarget.sessionId),
        has_context: Boolean(normalizedTarget.context),
      });
      if (isRemoteSurfaceTarget(normalizedTarget)) {
        setChatReady(true);
        setMountedChatTarget(normalizedTarget);
        setWarmingChatTarget(null);
        setActiveChat(normalizedTarget);
        return;
      }
      const nextTargetKey = buildChatTargetCacheKey(
        normalizedTarget,
        activeRemoteDeviceIdRef.current ?? activeRemoteDeviceId
      );
      const canReuseLoadedChat =
        Boolean(nextTargetKey && loadedChatTargetKey && nextTargetKey === loadedChatTargetKey) ||
        Boolean(normalizedTarget.initialSessionSnapshot);
      setChatReady(canReuseLoadedChat);
      setMountedChatTarget(normalizedTarget);
      setWarmingChatTarget(normalizedTarget);
      setActiveChat(normalizedTarget);
    },
    [
      attachRemoteDeviceId,
      activeRemoteDeviceId,
      activeRemoteDeviceIdRef,
      cancelWarmChatOpen,
      chatTransitionStartedAtRef,
      loadedChatTargetKey,
      logAppEvent,
      setActiveChat,
      setMountedChatTarget,
      setWarmingChatTarget,
      setChatReady,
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
      const resolvedAgent = resolveAgentTarget(rootAgentId, activeRemoteDeviceIdRef.current);
      const target = {
        agentId: resolvedAgent.agentId,
        title,
        sessionId: options?.sessionId ?? undefined,
        context: session.sessionContext ?? null,
        examplePhraseFilter: session.examplePhraseTagFilter ?? null,
        deviceId: resolvedAgent.deviceId,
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
      return target;
    },
    [activeRemoteDeviceIdRef, buildRootAgentSession, logAppEvent, resolveAgentTarget, rootAgentId]
  );

  const queueActiveChat = useCallback(
    (target: any) => {
      const normalizedTarget = attachRemoteDeviceId(target);
      if (!normalizedTarget) {
        logAppEvent('chat_create_blocked', {
          source: 'mobile',
          reason: 'missing_remote_device',
        });
        return;
      }
      const hadOverlay = showNavDrawer || showAccountDrawer;
      const targetKey = buildChatTargetCacheKey(normalizedTarget, activeRemoteDeviceId);
      const hasOptimisticSnapshot =
        Boolean(normalizedTarget.initialSessionSnapshot) &&
        ((normalizedTarget.initialSessionSnapshot?.messages?.length ?? 0) > 0 ||
          (normalizedTarget.initialSessionSnapshot?.toolExecutions?.length ?? 0) > 0);
      if (__DEV__) {
        console.log('[mobile chat activation] queue', {
          surface: normalizedTarget.surface ?? 'chat',
          agentId: normalizedTarget.agentId,
          sessionId: normalizedTarget.sessionId ?? null,
          workspaceId: normalizedTarget.workspaceId ?? null,
          deviceId: normalizedTarget.deviceId ?? null,
          hadOverlay,
          openLoadingImmediately: normalizedTarget.openLoadingImmediately === true,
          hasOptimisticSnapshot,
        });
      }
      const normalizedSessionId =
        typeof normalizedTarget.sessionId === 'string' &&
        normalizedTarget.sessionId.trim().length > 0
          ? normalizedTarget.sessionId.trim()
          : null;
      if (
        normalizedSessionId &&
        (hasOptimisticSnapshot || normalizedTarget.openLoadingImmediately === true)
      ) {
        const now = Date.now();
        const snapshot = normalizedTarget.initialSessionSnapshot;
        const snapshotMessages = Array.isArray(snapshot?.messages) ? snapshot.messages : [];
        const snapshotToolExecutions = Array.isArray(snapshot?.toolExecutions)
          ? snapshot.toolExecutions
          : [];
        const snapshotContext =
          snapshot?.sessionContext && typeof snapshot.sessionContext === 'object'
            ? snapshot.sessionContext
            : {};
        const firstUserMessage = snapshotMessages.find(
          (message: any) =>
            message?.role === 'user' &&
            typeof message?.content === 'string' &&
            message.content.trim().length > 0
        )?.content;
        const latestMessage = [...snapshotMessages]
          .reverse()
          .find(
            (message: any) =>
              typeof message?.content === 'string' && message.content.trim().length > 0
          )?.content;
        const previewText = firstNonEmptyString(
          normalizedTarget.pendingLaunchMessage,
          latestMessage,
          firstUserMessage,
          snapshotContext.recentPreviewLatestMessage,
          snapshotContext.lastDialogContent,
          normalizedTarget.title,
          snapshot?.title
        );
        const snapshotLastActivity = toValidTime(snapshot?.lastActivity);
        const snapshotStartTime = toValidTime(snapshot?.startTime);
        const lastActivity = snapshotLastActivity ?? now;
        const totalMessages =
          typeof snapshotContext.totalMessages === 'number'
            ? snapshotContext.totalMessages
            : Math.max(snapshotMessages.length, previewText ? 1 : 0);
        const totalToolExecutions =
          typeof snapshotContext.totalToolCalls === 'number'
            ? snapshotContext.totalToolCalls
            : snapshotToolExecutions.length;
        const agentName = firstNonEmptyString(
          snapshot?.agentName,
          normalizedTarget.agentName,
          normalizedTarget.title,
          normalizedTarget.agentId
        );
        const title = firstNonEmptyString(snapshot?.title, normalizedTarget.title, previewText);
        upsertMobileCachedConversation({
          id: normalizedSessionId,
          agentId: snapshot?.agentId ?? normalizedTarget.agentId,
          agentName: agentName ?? 'Assistant',
          title: title ?? 'Active chat',
          workspaceId: normalizedTarget.workspaceId,
          preview: previewText ?? undefined,
          lastActivity: new Date(lastActivity).toISOString(),
          status: 'active',
          messageCount: totalMessages,
          toolExecutionCount: totalToolExecutions,
          sessionContext: {
            ...snapshotContext,
            ...(previewText ? { recentPreviewLatestMessage: previewText } : {}),
            ...(typeof firstUserMessage === 'string' && firstUserMessage.trim().length > 0
              ? { recentPreviewFirstMessage: firstUserMessage.trim() }
              : {}),
          },
        });
        useMobileActiveSessionsStore.getState().setActiveSessions(previous => {
          const next = new Map(previous);
          const existing = next.get(normalizedSessionId);
          next.set(normalizedSessionId, {
            ...existing,
            streamId: existing?.streamId ?? normalizedSessionId,
            agentId: existing?.agentId ?? snapshot?.agentId ?? normalizedTarget.agentId,
            sessionId: normalizedSessionId,
            startTime: existing?.startTime ?? snapshotStartTime ?? lastActivity,
            status: 'active',
            lastActivity,
            agentName: existing?.agentName ?? agentName ?? 'Assistant',
            title: title ?? existing?.title ?? 'Active chat',
            hasPendingApproval: existing?.hasPendingApproval === true,
          });
          return next;
        });
      }
      setShowNavDrawer(false);
      setShowAccountDrawer(false);
      if (isRemoteSurfaceTarget(normalizedTarget)) {
        cancelPendingChatSchedule();
        cancelWarmChatOpen();
        pendingChatTargetRef.current = null;
        openBuilderChat(normalizedTarget);
        return;
      }
      setMountedChatTarget(normalizedTarget);
      setWarmingChatTarget(normalizedTarget);
      if (hadOverlay) {
        cancelPendingChatSchedule();
        pendingChatTargetRef.current = null;
        if (hasOptimisticSnapshot || normalizedTarget.openLoadingImmediately === true) {
          openBuilderChat(normalizedTarget);
          return;
        }
        if (targetKey && loadedChatTargetKey === targetKey) {
          openBuilderChat(normalizedTarget);
          return;
        }
        cancelWarmChatOpen();
        setActiveChat(null);
        warmChatOpenTimeoutRef.current = setTimeout(() => {
          warmChatOpenTimeoutRef.current = null;
          openBuilderChat(normalizedTarget);
        }, chatWarmOpenTimeoutMs);
        return;
      }
      if (!hadOverlay) {
        cancelPendingChatSchedule();
        pendingChatTargetRef.current = null;
        if (hasOptimisticSnapshot || normalizedTarget.openLoadingImmediately === true) {
          openBuilderChat(normalizedTarget);
          return;
        }
        if (targetKey && loadedChatTargetKey === targetKey) {
          openBuilderChat(normalizedTarget);
          return;
        }
        cancelWarmChatOpen();
        setActiveChat(null);
        warmChatOpenTimeoutRef.current = setTimeout(() => {
          warmChatOpenTimeoutRef.current = null;
          openBuilderChat(normalizedTarget);
        }, chatWarmOpenTimeoutMs);
        return;
      }

      cancelPendingChatSchedule();
      pendingChatTargetRef.current = normalizedTarget;
    },
    [
      activeRemoteDeviceId,
      attachRemoteDeviceId,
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
