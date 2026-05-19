import { useCallback, useEffect } from 'react';
import { Alert } from 'react-native';
import type { SessionConversation } from '@aglit-ai/types';

import { useApprovalsDialogStateStore } from '../stores/approvals-dialog-state-store';
import { useMobileChatHistoryStateStore } from '../stores/mobile-chat-history-state-store';
import { resolveConversationPreviewParts } from '../lib/mobilePreviewHelpers';

type ChatProviderOverride = 'codex' | 'claude' | 'gemini';

const firstLocalNonEmptyString = (...candidates: unknown[]): string | null => {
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

const buildOptimisticSessionSnapshot = ({
  agentId,
  agentName,
  message,
  sessionId,
  title,
}: {
  agentId: string;
  agentName: string;
  message: string;
  sessionId: string;
  title: string;
}): SessionConversation => {
  const now = new Date();
  return {
    id: sessionId,
    agentId,
    agentName,
    sessionPath: '',
    startTime: now,
    lastActivity: now,
    title,
    messages: [
      {
        role: 'user',
        content: message,
        timestamp: now,
        status: 'sent',
      },
    ],
    toolExecutions: [],
    pausedAction: null,
    sessionContext: {},
  };
};

const toValidDate = (value: unknown): Date => {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) {
      return parsed;
    }
  }
  return new Date();
};

const buildRecentConversationSnapshot = ({
  conversation,
  agentId,
  agentName,
  title,
}: {
  conversation: any;
  agentId: string;
  agentName: string;
  title: string;
}): SessionConversation | null => {
  const sessionId = firstLocalNonEmptyString(conversation?.id);
  if (!sessionId) {
    return null;
  }

  const previewParts = resolveConversationPreviewParts(conversation ?? {});
  const firstMessage = firstLocalNonEmptyString(previewParts.firstMessage);
  const latestMessage = firstLocalNonEmptyString(
    previewParts.latestMessage,
    previewParts.fallbackText
  );
  const messages: SessionConversation['messages'] = [];
  const timestamp = toValidDate(conversation?.lastActivity);

  if (firstMessage) {
    messages.push({
      role: 'user',
      content: firstMessage,
      timestamp,
      status: 'sent',
    });
  }
  if (latestMessage && latestMessage !== firstMessage) {
    messages.push({
      role: 'assistant',
      content: latestMessage,
      timestamp,
      messageType: previewParts.latestIsReasoning ? 'thought' : 'message',
    });
  }

  if (messages.length === 0) {
    return null;
  }

  return {
    id: sessionId,
    agentId,
    agentName,
    sessionPath: '',
    startTime: timestamp,
    lastActivity: timestamp,
    title,
    messages,
    toolExecutions: [],
    pausedAction: null,
    sessionContext: {
      ...(conversation?.sessionContext ?? {}),
      __aglitPlaceholderSnapshot: true,
      loadedMessageCount: messages.length,
      totalMessages:
        typeof conversation?.messageCount === 'number' ? conversation.messageCount : messages.length,
      loadedToolExecutionCount: 0,
      totalToolCalls:
        typeof conversation?.toolExecutionCount === 'number'
          ? conversation.toolExecutionCount
          : 0,
      hasOlderMessages:
        typeof conversation?.messageCount === 'number'
          ? conversation.messageCount > messages.length
          : true,
      hasOlderToolExecutions:
        typeof conversation?.toolExecutionCount === 'number'
          ? conversation.toolExecutionCount > 0
          : false,
    },
  };
};

export function useMobileChatOpeners(props: any) {
  const {
    remoteSessionByDeviceRef,
    activeRemoteDeviceIdRef,
    applyRemoteSessionForDevice,
    remoteSessionIdRef,
    remoteSessionTokenRef,
    signingKeysRef,
    encryptionKeysRef,
    persistRemoteSessionMap,
    resolveAgentTarget,
    tryReuseServerSessionForDevice,
    openTwoFactorDialogForDevice,
    queuePendingChatTargetAfterAuth,
    logAppEvent,
    queueActiveChat,
    rootAgentId,
    selectedChatLandingAgentId,
    selectedChatLandingAgentName,
    chatLandingSubmitting,
    chatLandingDraft,
    setChatLandingSubmitting,
    setChatLandingDraft,
    initializeChatSession,
    executeChatTool,
    resolveSelectedWorkspaceId,
    t,
    chats,
    agents,
  } = props;
  const setShowApprovalDialog = useApprovalsDialogStateStore(state => state.setShowApprovalDialog);
  const setOpenApproval = useApprovalsDialogStateStore(state => state.setOpenApproval);
  const setDrawerInputState = useMobileChatHistoryStateStore(state => state.setDrawerInputState);

  const shouldOpenTwoFactorForMissingSession = useCallback(
    (result: { requiresTwoFactor?: boolean; reason?: string }) => {
      return (
        result.requiresTwoFactor === true ||
        result.reason === 'unauthenticated' ||
        result.reason === 'missing_session_fields' ||
        result.reason === 'missing_remote_session'
      );
    },
    []
  );

  const showRemoteSessionRecoveryError = useCallback(
    (context: string, result: { reason?: string }) => {
      console.warn(`[${context}] Unable to recover remote session before opening chat`, result);
      Alert.alert('Unable to connect to desktop', t('mobileApp.errors.pleaseTryAgain'));
    },
    [t]
  );

  const ensureRemoteSessionForDevice = useCallback(
    (deviceId: string | null) => {
      if (!deviceId) {
        return true;
      }

      const existing = remoteSessionByDeviceRef.current[deviceId];
      if (existing?.sessionId && existing?.sessionToken) {
        if (deviceId !== activeRemoteDeviceIdRef.current) {
          applyRemoteSessionForDevice(deviceId);
        }
        return true;
      }

      const sessionId = remoteSessionIdRef.current;
      const sessionToken = remoteSessionTokenRef.current;
      const canReuseActiveSession =
        activeRemoteDeviceIdRef.current === deviceId && !!sessionToken && !!signingKeysRef.current;

      if (canReuseActiveSession) {
        if (sessionId) {
          const serverPublicKey = encryptionKeysRef.current?.serverPublicKeyBase64;
          const nextMap = {
            ...remoteSessionByDeviceRef.current,
            [deviceId]: {
              sessionId: sessionId as string,
              sessionToken: sessionToken as string,
              serverPublicKey,
            },
          };
          persistRemoteSessionMap(nextMap);
          if (deviceId !== activeRemoteDeviceIdRef.current) {
            applyRemoteSessionForDevice(deviceId);
          }
        }
        return true;
      }

      return false;
    },
    [
      activeRemoteDeviceIdRef,
      applyRemoteSessionForDevice,
      encryptionKeysRef,
      persistRemoteSessionMap,
      remoteSessionByDeviceRef,
      remoteSessionIdRef,
      remoteSessionTokenRef,
      signingKeysRef,
    ]
  );

  const recoverRemoteSessionForDevice = useCallback(
    async (deviceId: string | null) => {
      if (ensureRemoteSessionForDevice(deviceId)) {
        return { ok: true };
      }

      if (!deviceId || typeof tryReuseServerSessionForDevice !== 'function') {
        return { ok: false, requiresTwoFactor: true, reason: 'missing_remote_session' };
      }

      const reuseResult = (await Promise.race([
        tryReuseServerSessionForDevice(deviceId),
        new Promise(resolve => {
          setTimeout(
            () =>
              resolve({
                ok: false,
                requiresTwoFactor: false,
                reason: 'reuse_timeout',
              }),
            2500
          );
        }),
      ])) as { ok?: boolean; requiresTwoFactor?: boolean; reason?: string };

      if (reuseResult?.ok || ensureRemoteSessionForDevice(deviceId)) {
        return { ok: true };
      }

      return {
        ok: false,
        requiresTwoFactor: Boolean(reuseResult?.requiresTwoFactor),
        reason: reuseResult?.reason ?? 'missing_remote_session',
      };
    },
    [ensureRemoteSessionForDevice, tryReuseServerSessionForDevice]
  );

  const openAgentChat = useCallback(
    async (agent: any, mode: any = 'chat') => {
      console.log('[openAgentChat] opening agent:', agent.id, agent.name);
      const resolvedAgent = resolveAgentTarget(agent.id, activeRemoteDeviceIdRef.current);
      const workspaceId = firstLocalNonEmptyString(resolveSelectedWorkspaceId?.());
      const analyticsMode = mode === 'speak' || mode === 'voice' ? 'voice' : 'text';
      const sessionReady = await recoverRemoteSessionForDevice(resolvedAgent.deviceId);
      if (!sessionReady.ok) {
        console.log(
          '[openAgentChat] Missing session for device after reuse probe:',
          resolvedAgent.deviceId,
          sessionReady.reason
        );
        if (!shouldOpenTwoFactorForMissingSession(sessionReady)) {
          showRemoteSessionRecoveryError('openAgentChat', sessionReady);
          return;
        }
        queuePendingChatTargetAfterAuth?.({
          agentId: resolvedAgent.agentId,
          title: agent.name,
          workspaceId: workspaceId ?? undefined,
          examplePhraseFilter: resolvedAgent.baseAgentId === rootAgentId ? 'hero' : undefined,
          mode,
        });
        logAppEvent('chat_create_blocked', {
          source: 'agent_card',
          chat_mode: analyticsMode,
          reason: sessionReady.reason ?? 'missing_remote_session',
        });
        openTwoFactorDialogForDevice(resolvedAgent.deviceId);
        return;
      }
      try {
        const initialized = await initializeChatSession({
          agentId: agent.id,
          deviceId: resolvedAgent.deviceId,
          workspaceId,
          userInitiated: true,
        });
        logAppEvent('chat_created', {
          source: 'agent_card',
          chat_mode: analyticsMode,
          agent_id: agent.id,
        });
        logAppEvent(analyticsMode === 'voice' ? 'voice_chat_created' : 'text_chat_created', {
          source: 'agent_card',
          agent_id: agent.id,
        });
        const examplePhraseFilter =
          resolvedAgent.baseAgentId === rootAgentId ? 'hero' : undefined;
        queueActiveChat({
          agentId: resolvedAgent.agentId,
          sessionId: initialized.sessionId,
          title: agent.name,
          workspaceId: initialized.workspaceId ?? workspaceId ?? undefined,
          examplePhraseFilter,
          mode,
          openLoadingImmediately: true,
        });
      } catch (error) {
        console.warn('Failed to start agent chat', error);
        Alert.alert(
          'Unable to start chat',
          error instanceof Error ? error.message : t('mobileApp.errors.pleaseTryAgain')
        );
      }
    },
    [
      activeRemoteDeviceIdRef,
      initializeChatSession,
      logAppEvent,
      openTwoFactorDialogForDevice,
      queuePendingChatTargetAfterAuth,
      queueActiveChat,
      recoverRemoteSessionForDevice,
      resolveAgentTarget,
      resolveSelectedWorkspaceId,
      rootAgentId,
      shouldOpenTwoFactorForMissingSession,
      showRemoteSessionRecoveryError,
      t,
    ]
  );

  const openChatLandingAgent = useCallback(
    async (mode: any = 'text') => {
      if (chatLandingSubmitting) {
        return;
      }
      console.log('[openChatLandingAgent] opening agent:', selectedChatLandingAgentId);
      const resolvedAgent = resolveAgentTarget(
        selectedChatLandingAgentId,
        activeRemoteDeviceIdRef.current
      );
      const workspaceId = firstLocalNonEmptyString(resolveSelectedWorkspaceId?.());
      const analyticsMode = mode === 'voice' ? 'voice' : 'text';
      const sessionReady = await recoverRemoteSessionForDevice(resolvedAgent.deviceId);
      if (!sessionReady.ok) {
        console.log(
          '[openChatLandingAgent] Missing session for device after reuse probe:',
          resolvedAgent.deviceId,
          sessionReady.reason
        );
        if (!shouldOpenTwoFactorForMissingSession(sessionReady)) {
          showRemoteSessionRecoveryError('openChatLandingAgent', sessionReady);
          return;
        }
        queuePendingChatTargetAfterAuth?.({
          agentId: resolvedAgent.agentId,
          title: selectedChatLandingAgentName,
          workspaceId: workspaceId ?? undefined,
          examplePhraseFilter: resolvedAgent.baseAgentId === rootAgentId ? 'hero' : undefined,
          mode,
        });
        logAppEvent('chat_create_blocked', {
          source: 'chat_home',
          chat_mode: analyticsMode,
          reason: sessionReady.reason ?? 'missing_remote_session',
        });
        openTwoFactorDialogForDevice(resolvedAgent.deviceId);
        return;
      }
      setChatLandingSubmitting(true);
      try {
        const initialized = await initializeChatSession({
          agentId: selectedChatLandingAgentId,
          deviceId: resolvedAgent.deviceId,
          workspaceId,
          userInitiated: true,
        });
        logAppEvent('chat_created', {
          source: 'chat_home',
          chat_mode: analyticsMode,
          agent_id: selectedChatLandingAgentId,
        });
        logAppEvent(analyticsMode === 'voice' ? 'voice_chat_created' : 'text_chat_created', {
          source: 'chat_home',
          agent_id: selectedChatLandingAgentId,
        });
        queueActiveChat({
          agentId: resolvedAgent.agentId,
          sessionId: initialized.sessionId,
          title: selectedChatLandingAgentName,
          workspaceId: initialized.workspaceId ?? workspaceId ?? undefined,
          examplePhraseFilter: resolvedAgent.baseAgentId === rootAgentId ? 'hero' : undefined,
          mode,
          openLoadingImmediately: true,
        });
      } catch (error) {
        console.warn('Failed to start chat from mobile chat home', error);
        Alert.alert(
          'Unable to start chat',
          error instanceof Error ? error.message : t('mobileApp.errors.pleaseTryAgain')
        );
      } finally {
        setChatLandingSubmitting(false);
      }
    },
    [
      activeRemoteDeviceIdRef,
      chatLandingSubmitting,
      initializeChatSession,
      logAppEvent,
      openTwoFactorDialogForDevice,
      queuePendingChatTargetAfterAuth,
      queueActiveChat,
      recoverRemoteSessionForDevice,
      resolveAgentTarget,
      resolveSelectedWorkspaceId,
      rootAgentId,
      selectedChatLandingAgentId,
      selectedChatLandingAgentName,
      setChatLandingSubmitting,
      shouldOpenTwoFactorForMissingSession,
      showRemoteSessionRecoveryError,
      t,
    ]
  );

  const handleSubmitChatLanding = useCallback(
    async (
      messageOverride?: string,
      options?: {
        provider?: ChatProviderOverride;
      }
    ) => {
      if (chatLandingSubmitting) {
        return;
      }

      const providerOverride = options?.provider;
      const trimmedMessage =
        typeof messageOverride === 'string' ? messageOverride.trim() : chatLandingDraft.trim();
      if (!trimmedMessage) {
        openChatLandingAgent('text');
        return;
      }

      const resolvedAgent = resolveAgentTarget(
        selectedChatLandingAgentId,
        activeRemoteDeviceIdRef.current
      );
      const workspaceId = firstLocalNonEmptyString(resolveSelectedWorkspaceId?.());
      const sessionReady = await recoverRemoteSessionForDevice(resolvedAgent.deviceId);
      if (!sessionReady.ok) {
        if (!shouldOpenTwoFactorForMissingSession(sessionReady)) {
          showRemoteSessionRecoveryError('handleSubmitChatLanding', sessionReady);
          return;
        }
        logAppEvent('chat_create_blocked', {
          source: 'chat_home',
          chat_mode: 'text',
          reason: sessionReady.reason ?? 'missing_remote_session',
        });
        openTwoFactorDialogForDevice(resolvedAgent.deviceId);
        return;
      }

      setChatLandingSubmitting(true);
      try {
        logAppEvent('chat_created', {
          source: 'chat_home',
          chat_mode: 'text',
          agent_id: selectedChatLandingAgentId,
        });
        logAppEvent('text_chat_created', {
          source: 'chat_home',
          agent_id: selectedChatLandingAgentId,
        });

        const initialized = await initializeChatSession({
          agentId: selectedChatLandingAgentId,
          deviceId: resolvedAgent.deviceId,
          workspaceId,
          userInitiated: true,
        });
        const sessionId = initialized.sessionId;

        const initialSessionSnapshot = buildOptimisticSessionSnapshot({
          agentId: selectedChatLandingAgentId,
          agentName: selectedChatLandingAgentName,
          message: trimmedMessage,
          sessionId,
          title: trimmedMessage,
        });
        setChatLandingDraft('');
        queueActiveChat({
          agentId: resolvedAgent.agentId,
          sessionId,
          title: trimmedMessage,
          workspaceId: workspaceId ?? undefined,
          mode: 'chat',
          initialSessionSnapshot,
        });
        void executeChatTool(
          {
            action: 'send_message',
            agent_id: selectedChatLandingAgentId,
            session_id: sessionId,
            message: trimmedMessage,
            await_response: false,
            ...(workspaceId ? { workspaceId } : {}),
            ...(providerOverride ? { provider: providerOverride } : {}),
          },
          'UI: Send initial mobile chat home message'
        ).catch((error: unknown) => {
          console.warn('Failed to dispatch initial chat message from mobile chat home', error);
          Alert.alert(
            'Unable to send message',
            error instanceof Error ? error.message : t('mobileApp.errors.pleaseTryAgain')
          );
        });
      } catch (error) {
        console.warn('Failed to start chat from mobile chat home', error);
        Alert.alert(
          'Unable to start chat',
          error instanceof Error ? error.message : t('mobileApp.errors.pleaseTryAgain')
        );
      } finally {
        setChatLandingSubmitting(false);
      }
    },
    [
      activeRemoteDeviceIdRef,
      chatLandingDraft,
      chatLandingSubmitting,
      executeChatTool,
      initializeChatSession,
      logAppEvent,
      openChatLandingAgent,
      openTwoFactorDialogForDevice,
      queueActiveChat,
      recoverRemoteSessionForDevice,
      resolveAgentTarget,
      resolveSelectedWorkspaceId,
      selectedChatLandingAgentId,
      selectedChatLandingAgentName,
      setChatLandingDraft,
      setChatLandingSubmitting,
      shouldOpenTwoFactorForMissingSession,
      showRemoteSessionRecoveryError,
      t,
    ]
  );

  const openConversationChat = useCallback(
    async (conversation: any, source: 'chat_list' | 'search' | 'approval' = 'chat_list') => {
      console.log('Opening conversation:', {
        agentId: conversation.agentId,
        sessionId: conversation.id,
        title: conversation.title || conversation.agentName,
      });
      const resolvedAgent = resolveAgentTarget(
        conversation.agentId,
        activeRemoteDeviceIdRef.current
      );
      const matchingAgent = Array.isArray(agents)
        ? agents.find((agent: any) => {
            const agentIds = [
              agent?.id,
              agent?.agentId,
              agent?.baseAgentId,
              agent?.managedSource?.agentId,
              agent?.managedSource?.resourceId,
            ];
            return agentIds.some(
              candidate =>
                typeof candidate === 'string' &&
                candidate.trim().length > 0 &&
                candidate.trim() === conversation.agentId
            );
          })
        : null;
      const workspaceId = firstLocalNonEmptyString(
        conversation.workspaceId,
        conversation.workspace_id,
        conversation.sessionContext?.workspaceId,
        conversation.sessionContext?.workspace_id,
        conversation.sessionContext?.remoteAuth?.workspaceId,
        conversation.sessionContext?.remoteAuth?.workspace_id,
        conversation.metadata?.workspaceId,
        conversation.metadata?.workspace_id,
        matchingAgent?.managedSource?.workspaceId,
        matchingAgent?.workspaceId,
        matchingAgent?.workspace_id
      );
      const initialSessionSnapshot = buildRecentConversationSnapshot({
        conversation,
        agentId: resolvedAgent.agentId,
        agentName: conversation.agentName || conversation.title || resolvedAgent.agentId,
        title: conversation.title || conversation.agentName,
      });
      const sessionReady = await recoverRemoteSessionForDevice(resolvedAgent.deviceId);
      if (!sessionReady.ok) {
        if (!shouldOpenTwoFactorForMissingSession(sessionReady)) {
          showRemoteSessionRecoveryError('openConversationChat', sessionReady);
          return;
        }
        queuePendingChatTargetAfterAuth?.({
          agentId: resolvedAgent.agentId,
          sessionId: conversation.id,
          title: conversation.title || conversation.agentName,
          workspaceId: workspaceId ?? undefined,
          mode: 'chat',
          initialSessionSnapshot,
        });
        console.log(
          '[openConversationChat] Missing session for device after reuse probe:',
          resolvedAgent.deviceId,
          sessionReady.reason
        );
        logAppEvent('chat_view_blocked', {
          source,
          reason: sessionReady.reason ?? 'missing_remote_session',
        });
        openTwoFactorDialogForDevice(resolvedAgent.deviceId);
        return;
      }
      logAppEvent('chat_viewed', {
        source,
        has_pending_approval: Boolean(conversation.hasPendingApproval),
        message_count: conversation.messageCount ?? 0,
      });
      queueActiveChat({
        agentId: resolvedAgent.agentId,
        sessionId: conversation.id,
        title: conversation.title || conversation.agentName,
        workspaceId: workspaceId ?? undefined,
        mode: 'chat',
        initialSessionSnapshot,
      });
    },
    [
      activeRemoteDeviceIdRef,
      agents,
      logAppEvent,
      openTwoFactorDialogForDevice,
      queuePendingChatTargetAfterAuth,
      queueActiveChat,
      recoverRemoteSessionForDevice,
      resolveAgentTarget,
      resolveSelectedWorkspaceId,
      shouldOpenTwoFactorForMissingSession,
      showRemoteSessionRecoveryError,
    ]
  );

  const handleOpenApproval = useCallback(
    async (approval: { sessionId: string; agentId: string }) => {
      try {
        const chat = chats.find((candidate: any) => candidate.id === approval.sessionId);
        if (chat) {
          openConversationChat(chat, 'approval');
          setShowApprovalDialog(false);
        }
      } catch (error) {
        console.warn('Failed to open approval:', error);
      }
    },
    [chats, openConversationChat, setShowApprovalDialog]
  );

  useEffect(() => {
    setOpenApproval(approval => {
      void handleOpenApproval(approval);
    });
  }, [handleOpenApproval, setOpenApproval]);

  useEffect(() => {
    setDrawerInputState({
      openConversationChat,
    });
  }, [openConversationChat, setDrawerInputState]);

  return {
    ensureRemoteSessionForDevice,
    openAgentChat,
    openChatLandingAgent,
    handleSubmitChatLanding,
    openConversationChat,
  };
}
