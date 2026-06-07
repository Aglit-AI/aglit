import { useCallback, useRef } from 'react';

import type { SessionConversation, SessionMessage } from '@aglit-ai/types';

import { getRemoteRuntime } from '@/config/remote-runtime';

import { p1_chatTools } from '../../../generated/tool-client';
import { useAgentStore } from '../../../stores/agentStore';
import { useRemoteResolvedContextStore } from '../../../stores/remoteResolvedContextStore';
import { useRemoteRouteStore } from '../../../stores/remoteRouteStore';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { useVoiceSessionStore } from '../../../stores/voiceSessionStore';
import { ensureClientMessageId } from './chatDialogStateHistory';

const QUEUED_MESSAGE_DEDUPE_WINDOW_MS = 3000;
const DEFAULT_QUEUED_MESSAGE_PHRASES = [
  "Got it, I'll get to that next.",
  "Noted, I'll handle that shortly.",
  'Added to my queue.',
  "I'll address that in a moment.",
  'Queued up, one moment.',
];

const readTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

type QueueMessageOptions = {
  sessionId?: string | null;
  agentId?: string | null;
  clearInput?: boolean;
  toast?: string;
  noSessionMessage?: string;
  toolReason: string;
};

const hasRecentQueuedUserMessage = (
  conversation: SessionConversation | null | undefined,
  message: string,
  now: number
): boolean => {
  if (!conversation?.messages?.length || !message) {
    return false;
  }

  const normalizedMessage = message.trim();
  if (!normalizedMessage) {
    return false;
  }

  for (let index = conversation.messages.length - 1; index >= 0; index -= 1) {
    const candidate = conversation.messages[index];
    if (!candidate || candidate.role !== 'user') {
      continue;
    }
    if (candidate.status !== 'queued') {
      break;
    }
    if (typeof candidate.content !== 'string' || candidate.content.trim() !== normalizedMessage) {
      continue;
    }
    const timestamp = new Date(candidate.timestamp).getTime();
    return Math.abs(now - timestamp) < QUEUED_MESSAGE_DEDUPE_WINDOW_MS;
  }

  return false;
};

export const useChatInputQueue = (runtime: any) => {
  const queueSubmittingCountRef = useRef<Record<string, number>>({});
  const {
    resolvedAgent,
    agentId,
    currentSession,
    resolvedApiAgent,
    sessionId,
    sessionIdRef,
    showError,
    info,
    markSessionActive,
    updateAwaitingUserMessageState,
    updateLocalSessionContext,
    appendMessageToSessionEvents,
    removeMessageFromSessionEvents,
    pendingClientMessagesRef,
    queuedMessageStartRef,
    lastQueuedMessageRef,
    queueSubmittingRef,
    setCurrentSession,
    setMessage,
    setQueueSubmitting,
  } = runtime;

  const queueMessageToSession = useCallback(
    async (text: string, options: QueueMessageOptions) => {
      const trimmed = text.trim();
      if (!trimmed) {
        return false;
      }

      const activeSessionId =
        options.sessionId ?? sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
      const storeState = useSessionConversationStore.getState();
      const storeConversation = activeSessionId
        ? storeState.getConversation(activeSessionId)
        : null;
      const remoteRouteState = useRemoteRouteStore.getState();
      const remoteResolvedContext = useRemoteResolvedContextStore.getState().activeContext;
      const activeAgentId =
        readTrimmedString(options.agentId) ??
        readTrimmedString(currentSession?.agentId) ??
        readTrimmedString(storeConversation?.agentId) ??
        readTrimmedString(agentId) ??
        readTrimmedString(resolvedAgent?.id) ??
        readTrimmedString(remoteRouteState.sessionInitAgentId) ??
        readTrimmedString(remoteRouteState.agentId) ??
        readTrimmedString(remoteResolvedContext?.resolvedAgentId) ??
        readTrimmedString(resolvedApiAgent?.id);
      if (!activeSessionId) {
        console.warn('[ChatDialogController] Queue message aborted: missing session id', {
          toolReason: options.toolReason,
        });
        showError(options.noSessionMessage ?? 'Start the session before queuing a message.');
        return false;
      }

      const now = Date.now();
      const lastQueued = lastQueuedMessageRef.current[activeSessionId];
      if (
        lastQueued &&
        lastQueued.message === trimmed &&
        now - lastQueued.timestamp < QUEUED_MESSAGE_DEDUPE_WINDOW_MS
      ) {
        console.warn('[ChatDialogController] Queue message skipped: recent duplicate', {
          sessionId: activeSessionId,
          text: trimmed,
        });
        return false;
      }

      if (hasRecentQueuedUserMessage(storeConversation, trimmed, now)) {
        console.warn('[ChatDialogController] Queue message skipped: already queued', {
          sessionId: activeSessionId,
          text: trimmed,
        });
        return false;
      }
      const lastMessage =
        storeConversation?.messages?.[storeConversation.messages.length - 1] ?? undefined;
      if (
        lastMessage?.role === 'user' &&
        typeof lastMessage.content === 'string' &&
        lastMessage.content.trim() === trimmed
      ) {
        const lastTimestamp = new Date(lastMessage.timestamp).getTime();
        if (Number.isFinite(lastTimestamp) && now - lastTimestamp < 1500) {
          console.warn('[ChatDialogController] Queue message skipped: last message match', {
            sessionId: activeSessionId,
            text: trimmed,
          });
          return false;
        }
      }

      lastQueuedMessageRef.current[activeSessionId] = {
        message: trimmed,
        timestamp: now,
      };
      queueSubmittingCountRef.current[activeSessionId] =
        (queueSubmittingCountRef.current[activeSessionId] ?? 0) + 1;
      queueSubmittingRef.current[activeSessionId] = true;
      updateLocalSessionContext(activeSessionId, {
        awaitingUserMessage: false,
        hiddenUntilUserMessage: false,
      });
      const queuedMessage: SessionMessage = {
        role: 'user',
        content: trimmed,
        timestamp: new Date(),
        metadata: {
          source: 'queued_user_message',
        },
        status: 'queued',
      };
      const clientMessageId = ensureClientMessageId(queuedMessage);
      appendMessageToSessionEvents(activeSessionId, queuedMessage);
      if (currentSession?.id === activeSessionId) {
        const storeMsgCount = storeConversation?.messages?.length ?? 0;
        const storeToolCount = storeConversation?.toolExecutions?.length ?? 0;
        const localMsgCount = currentSession.messages?.length ?? 0;
        const localToolCount = currentSession.toolExecutions?.length ?? 0;
        if (!storeConversation || storeMsgCount + storeToolCount < localMsgCount + localToolCount) {
          storeState.updateConversation(activeSessionId, currentSession);
        }
        setCurrentSession((prev: SessionConversation | null) => {
          if (!prev || prev.id !== activeSessionId) {
            return prev;
          }
          const existing = prev.messages ?? [];
          if (existing.some(msg => msg.clientMessageId === clientMessageId)) {
            return prev;
          }
          return {
            ...prev,
            messages: [...existing, queuedMessage],
            lastActivity: new Date(),
          };
        });
      }
      storeState.appendMessage(activeSessionId, queuedMessage);
      const voiceSessionState = useVoiceSessionStore.getState().sessions[activeSessionId];
      if (voiceSessionState?.isVoiceMode) {
        const queuedPhraseSource =
          (activeAgentId
            ? useAgentStore.getState().agents.find(candidate => candidate.id === activeAgentId)
            : null) ?? resolvedApiAgent;
        const rawQueuedPhrases = queuedPhraseSource?.queuedMessagePhrases;
        const configuredQueuedPhrases = Array.isArray(rawQueuedPhrases)
          ? rawQueuedPhrases.filter(
              (phrase): phrase is string => typeof phrase === 'string' && phrase.trim().length > 0
            )
          : [];
        const phrasePool =
          configuredQueuedPhrases.length > 0
            ? configuredQueuedPhrases
            : DEFAULT_QUEUED_MESSAGE_PHRASES;
        const filler = phrasePool[Math.floor(Math.random() * phrasePool.length)];
        useVoiceSessionStore.getState().triggerQueuedMessageFiller(activeSessionId, filler);
      }
      console.log('[ChatDialogController] Queued message locally', {
        sessionId: activeSessionId,
        clientMessageId,
        text: trimmed,
      });
      pendingClientMessagesRef.current[activeSessionId] = [
        ...(pendingClientMessagesRef.current[activeSessionId] ?? []),
        queuedMessage,
      ];
      queuedMessageStartRef.current[activeSessionId] = performance.now();

      setQueueSubmitting(true);
      try {
        const remoteRuntime = getRemoteRuntime();
        const scopedWorkspaceId =
          typeof remoteRuntime.workspaceId === 'string' && remoteRuntime.workspaceId.trim()
            ? remoteRuntime.workspaceId.trim()
            : null;
        if (scopedWorkspaceId && !activeAgentId) {
          throw new Error('Agent ID is required to queue a scoped remote chat message');
        }
        const queuePayload = {
          action: 'queue_message' as const,
          session_id: activeSessionId,
          message: trimmed,
          resume_inactive_session: true,
          ...(activeAgentId ? { agent_id: activeAgentId } : {}),
        };
        const toolOptions = scopedWorkspaceId
          ? {
              ...(activeAgentId ? { agentId: activeAgentId } : {}),
              sessionId: activeSessionId,
              workspaceId: scopedWorkspaceId,
            }
          : undefined;
        const result = await p1_chatTools.chat(queuePayload, options.toolReason, toolOptions);
        if (!result.success) {
          throw new Error(result.error || 'Failed to queue message');
        }
        console.log('[ChatDialogController] Queue message delivered to backend', {
          sessionId: activeSessionId,
          clientMessageId,
          toolReason: options.toolReason,
        });
        markSessionActive(activeSessionId, {
          lastActivity: Date.now(),
          isStreaming: true,
        });
        updateAwaitingUserMessageState(activeSessionId);
        useSessionConversationStore.getState().markMessageAsSent(activeSessionId, clientMessageId);
        lastQueuedMessageRef.current[activeSessionId] = {
          message: trimmed,
          timestamp: Date.now(),
        };
        if (options.clearInput) {
          setMessage('');
        }
        if (options.toast) {
          info(options.toast);
        }
        return true;
      } catch (error) {
        console.error('❌ [ChatDialog] Failed to queue message:', error);
        showError('Failed to queue message. Please try again.');
        removeMessageFromSessionEvents(activeSessionId, clientMessageId);
        const existingConversation = storeState.getConversation(activeSessionId);
        if (existingConversation?.messages) {
          const filteredMessages = existingConversation.messages.filter(
            msg => msg.clientMessageId !== clientMessageId
          );
          storeState.updateConversation(activeSessionId, {
            ...existingConversation,
            messages: filteredMessages,
          });
        }
        setCurrentSession((prev: SessionConversation | null) => {
          if (!prev || prev.id !== activeSessionId) {
            return prev;
          }
          const existing = prev.messages ?? [];
          const filtered = existing.filter(msg => msg.clientMessageId !== clientMessageId);
          if (filtered.length === existing.length) {
            return prev;
          }
          return { ...prev, messages: filtered, lastActivity: new Date() };
        });
        const pendingMessages = pendingClientMessagesRef.current[activeSessionId];
        if (pendingMessages?.length) {
          const nextPendingMessages = pendingMessages.filter(
            (msg: SessionMessage) => msg.clientMessageId !== clientMessageId
          );
          if (nextPendingMessages.length > 0) {
            pendingClientMessagesRef.current[activeSessionId] = nextPendingMessages;
          } else {
            delete pendingClientMessagesRef.current[activeSessionId];
          }
        }
        return false;
      } finally {
        const remainingCount = Math.max(
          0,
          (queueSubmittingCountRef.current[activeSessionId] ?? 1) - 1
        );
        if (remainingCount > 0) {
          queueSubmittingCountRef.current[activeSessionId] = remainingCount;
          queueSubmittingRef.current[activeSessionId] = true;
        } else {
          delete queueSubmittingCountRef.current[activeSessionId];
          queueSubmittingRef.current[activeSessionId] = false;
        }
        setQueueSubmitting(Object.values(queueSubmittingCountRef.current).some(count => count > 0));
      }
    },
    [
      agentId,
      appendMessageToSessionEvents,
      currentSession,
      info,
      lastQueuedMessageRef,
      markSessionActive,
      pendingClientMessagesRef,
      queueSubmittingRef,
      queuedMessageStartRef,
      removeMessageFromSessionEvents,
      resolvedAgent?.id,
      resolvedApiAgent,
      sessionId,
      sessionIdRef,
      setCurrentSession,
      setMessage,
      setQueueSubmitting,
      showError,
      updateAwaitingUserMessageState,
      updateLocalSessionContext,
    ]
  );

  const appendQueuedMessageLocally = useCallback(
    (text: string, targetSessionId: string | null) => {
      const trimmed = text.trim();
      if (!trimmed || !targetSessionId) {
        return;
      }

      const now = Date.now();
      const lastQueued = lastQueuedMessageRef.current[targetSessionId];
      if (
        lastQueued &&
        lastQueued.message === trimmed &&
        now - lastQueued.timestamp < QUEUED_MESSAGE_DEDUPE_WINDOW_MS
      ) {
        return;
      }

      const storeState = useSessionConversationStore.getState();
      const conversation = storeState.getConversation(targetSessionId);
      if (hasRecentQueuedUserMessage(conversation, trimmed, now)) {
        return;
      }
      const lastMessage = conversation?.messages?.[conversation.messages.length - 1];
      if (
        lastMessage?.role === 'user' &&
        typeof lastMessage.content === 'string' &&
        lastMessage.content.trim() === trimmed
      ) {
        const lastTimestamp = new Date(lastMessage.timestamp).getTime();
        if (Number.isFinite(lastTimestamp) && now - lastTimestamp < 1500) {
          return;
        }
      }

      const queuedMessage: SessionMessage = {
        role: 'user',
        content: trimmed,
        timestamp: new Date(),
        metadata: {
          source: 'queued_user_message',
        },
        status: 'queued',
      };
      const clientMessageId = ensureClientMessageId(queuedMessage);
      appendMessageToSessionEvents(targetSessionId, queuedMessage);
      storeState.appendMessage(targetSessionId, queuedMessage);
      pendingClientMessagesRef.current[targetSessionId] = [
        ...(pendingClientMessagesRef.current[targetSessionId] ?? []),
        queuedMessage,
      ];
      queuedMessageStartRef.current[targetSessionId] = performance.now();
      lastQueuedMessageRef.current[targetSessionId] = {
        message: trimmed,
        timestamp: now,
      };
      storeState.markMessageAsSent(targetSessionId, clientMessageId);
    },
    [
      appendMessageToSessionEvents,
      lastQueuedMessageRef,
      pendingClientMessagesRef,
      queuedMessageStartRef,
    ]
  );

  return {
    queueMessageToSession,
    appendQueuedMessageLocally,
  };
};
