import { useCallback, useEffect, useRef } from 'react';

import type { SessionConversation, SessionMessage, ToolExecutionRequest } from '@aglit-ai/types';

import { runtimeAPI } from '../../../api/runtime-api';
import { sseSubscriptionManager } from '../../../hooks/internal/sseSubscriptionManager';
import { useAgentStore } from '../../../stores/agentStore';
import {
  scopedConversationKey,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { useVoiceSessionStore } from '../../../stores/voiceSessionStore';
import { ensureClientMessageId } from './chatDialogStateHistory';
import { withLocalUserMessageIdentity } from './localUserMessage';
import {
  getPersistedQueuedMessages,
  persistQueuedMessage,
  removePersistedQueuedMessage,
} from './durableQueuedMessages';
import { resolveSessionActionAgentId } from './resolveInvocationAgentId';
import { resolveSessionActionDeviceId } from './resolveSessionActionDeviceId';
import { resolveRuntimeChatConversation } from './runtimeChatResponse';

const QUEUED_MESSAGE_DEDUPE_WINDOW_MS = 3000;
const QUEUED_MESSAGE_DELIVERY_TIMEOUT_MS = 15000;
const QUEUED_MESSAGE_LATCH_STALE_AFTER_MS = QUEUED_MESSAGE_DELIVERY_TIMEOUT_MS + 5000;
const REMOTE_QUEUE_RETRY_DELAYS_MS = [2000, 5000, 10000, 20000, 30000];
class QueueDeliveryAcknowledgementError extends Error {
  constructor(
    message: string,
    readonly originalError?: unknown
  ) {
    super(message);
    this.name = 'QueueDeliveryAcknowledgementError';
  }
}

const shouldRetryQueueDelivery = (error: unknown): boolean =>
  error instanceof QueueDeliveryAcknowledgementError ||
  runtimeAPI.isTransientRemoteTunnelError(error);

const DEFAULT_QUEUED_MESSAGE_PHRASES = [
  "Got it, I'll get to that next.",
  "Noted, I'll handle that shortly.",
  'Added to my queue.',
  "I'll address that in a moment.",
  'Queued up, one moment.',
];

const waitForQueueRetry = (delayMs: number): Promise<void> =>
  new Promise(resolve => {
    window.setTimeout(resolve, delayMs);
  });

export const isQueueSubmissionLatchStale = (startedAt: number | undefined, now: number): boolean =>
  typeof startedAt !== 'number' ||
  !Number.isFinite(startedAt) ||
  !Number.isFinite(now) ||
  now - startedAt > QUEUED_MESSAGE_LATCH_STALE_AFTER_MS;

type ToolExecutionResponse<T = unknown> = {
  jsonrpc: '2.0';
  id: string;
  result?: T;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
};

type ToolCallResult = {
  isError?: boolean;
  content?: Array<{ text?: string }>;
  _meta?: unknown;
};

const extractToolResultError = (toolResult: ToolCallResult | null | undefined): string => {
  const contentText = Array.isArray(toolResult?.content)
    ? toolResult.content.find(item => typeof item?.text === 'string' && item.text.trim())?.text
    : null;
  return contentText?.trim() || 'Failed to queue message';
};

type QueueMessageOptions = {
  sessionId?: string | null;
  agentId?: string | null;
  clearInput?: boolean;
  toast?: string;
  noSessionMessage?: string;
  toolReason: string;
  clientMessageId?: string;
  replayingPersistedMessage?: boolean;
  onDeliveryFailure?: () => void;
};

const hasQueuedUserMessage = (
  conversation: SessionConversation | null | undefined,
  message: string,
  now: number,
  options?: { includeRecentSent?: boolean }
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
    if (typeof candidate.content !== 'string' || candidate.content.trim() !== normalizedMessage) {
      continue;
    }
    if (candidate.status === 'queued') {
      return true;
    }
    if (!options?.includeRecentSent) {
      continue;
    }
    const timestamp = new Date(candidate.timestamp).getTime();
    return Math.abs(now - timestamp) < QUEUED_MESSAGE_DEDUPE_WINDOW_MS;
  }

  return false;
};

export const useChatInputQueue = (runtime: any) => {
  const replayedPersistedMessageIdsRef = useRef(new Set<string>());
  const {
    resolvedAgent,
    conversationScope,
    deviceId,
    workspaceId,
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
      if (!activeSessionId) {
        console.warn('[ChatDialogController] Queue message aborted: missing session id', {
          toolReason: options.toolReason,
        });
        showError(options.noSessionMessage ?? 'Start the session before queuing a message.');
        return false;
      }

      if (queueSubmittingRef.current[activeSessionId]) {
        const queueStartedAt = queuedMessageStartRef.current[activeSessionId];
        const queueClockNow = performance.now();
        if (!isQueueSubmissionLatchStale(queueStartedAt, queueClockNow)) {
          console.warn('[ChatDialogController] Queue message skipped: submission in progress', {
            sessionId: activeSessionId,
          });
          return false;
        }
        console.warn('[ChatDialogController] Recovering stale queue submission latch', {
          sessionId: activeSessionId,
          queueStartedAt,
          elapsedMs:
            typeof queueStartedAt === 'number' ? Math.max(0, queueClockNow - queueStartedAt) : null,
        });
        queueSubmittingRef.current[activeSessionId] = false;
        delete queuedMessageStartRef.current[activeSessionId];
      }

      const now = Date.now();
      const storeState = useSessionConversationStore.getState();
      const storeConversation = storeState.getConversation(activeSessionId, conversationScope);
      const actionDeviceId = resolveSessionActionDeviceId(
        storeConversation,
        currentSession?.id === activeSessionId ? currentSession : null,
        deviceId
      );
      if (
        (runtimeAPI.hasScopedRemoteContext() || runtimeAPI.isSharedRemoteContext()) &&
        !actionDeviceId
      ) {
        showError('Unable to send message because the session device could not be resolved.');
        return false;
      }
      const activeAgentId = resolveSessionActionAgentId(
        activeSessionId,
        storeConversation,
        currentSession,
        null
      );
      if (!activeAgentId) {
        showError('Unable to send message because the session agent could not be resolved.');
        return false;
      }
      const actionWorkspaceId = storeConversation?.sessionContext?.workspaceId ?? workspaceId;
      const actionCacheKey =
        actionDeviceId && actionWorkspaceId
          ? scopedConversationKey(activeSessionId, {
              deviceId: actionDeviceId,
              workspaceId: actionWorkspaceId,
              agentId: activeAgentId,
            })
          : activeSessionId;
      // The submission latch above protects one in-flight draft. A new submission gets
      // its own client ID even when its text matches an earlier queued or sent input.

      lastQueuedMessageRef.current[activeSessionId] = {
        message: trimmed,
        timestamp: now,
      };
      queueSubmittingRef.current[activeSessionId] = true;
      setQueueSubmitting(true);
      const rollbackLocalTurn = sseSubscriptionManager.beginLocalTurn(
        activeSessionId,
        activeAgentId
      );
      useSessionStreamingStore.getState().clearLocalStoppedSession(activeSessionId);
      markSessionActive(activeSessionId, {
        agentId: activeAgentId ?? undefined,
        agentName: currentSession?.agentName ?? resolvedAgent?.name ?? activeAgentId ?? undefined,
        lastActivity: now,
        isStreaming: true,
        awaitingUserMessage: false,
      });
      updateLocalSessionContext(activeSessionId, {
        awaitingUserMessage: false,
        hiddenUntilUserMessage: false,
      });
      const queuedMessage: SessionMessage = withLocalUserMessageIdentity({
        role: 'user',
        content: trimmed,
        timestamp: new Date(),
        metadata: {
          source: 'queued_user_message',
        },
        status: 'queued',
        ...(options.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
      });
      const clientMessageId = ensureClientMessageId(queuedMessage);
      // This mounted composer owns delivery; rerenders must not replay its outbox entry.
      replayedPersistedMessageIdsRef.current.add(clientMessageId);
      persistQueuedMessage({
        sessionId: activeSessionId,
        agentId: activeAgentId,
        clientMessageId,
        message: trimmed,
        createdAt: now,
      });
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
      storeState.appendMessage(activeSessionId, queuedMessage, {
        agentId: activeAgentId,
        deviceId: actionDeviceId,
        workspaceId: storeConversation?.sessionContext?.workspaceId ?? workspaceId,
      });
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
      // The optimistic row is now the durable UI representation of this draft. Clear the
      // composer immediately instead of waiting for a remote acknowledgement, which can take
      // several seconds. A hard failure restores this text only when the user has not started a
      // newer draft.
      if (options.clearInput) {
        setMessage('');
      }

      const removeQueuedMessage = () => {
        removeMessageFromSessionEvents(activeSessionId, clientMessageId);
        pendingClientMessagesRef.current[activeSessionId] = (
          pendingClientMessagesRef.current[activeSessionId] ?? []
        ).filter((message: SessionMessage) => message.clientMessageId !== clientMessageId);
        if (pendingClientMessagesRef.current[activeSessionId]?.length === 0) {
          delete pendingClientMessagesRef.current[activeSessionId];
        }
        storeState.removeMessageByClientId(actionCacheKey, clientMessageId);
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
      };

      const failQueuedMessage = (error: unknown) => {
        removePersistedQueuedMessage(clientMessageId);
        removeQueuedMessage();
        delete queuedMessageStartRef.current[activeSessionId];
        if (
          lastQueuedMessageRef.current[activeSessionId]?.message === trimmed &&
          lastQueuedMessageRef.current[activeSessionId]?.timestamp === now
        ) {
          delete lastQueuedMessageRef.current[activeSessionId];
        }
        if (options.clearInput) {
          setMessage((current: string) => (current.trim().length > 0 ? current : trimmed));
        }
        options.onDeliveryFailure?.();
        markSessionActive(activeSessionId, {
          lastActivity: Date.now(),
          isStreaming: false,
          awaitingUserMessage: false,
        });
        rollbackLocalTurn();
        console.error('❌ [ChatDialog] Queued message retry exhausted:', error);
        showError('Failed to send follow-up message. Please try again.');
      };

      const markQueuedMessageDelivered = (toast?: string) => {
        removePersistedQueuedMessage(clientMessageId);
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
        useSessionConversationStore.getState().markMessageAsSent(actionCacheKey, clientMessageId);
        lastQueuedMessageRef.current[activeSessionId] = {
          message: trimmed,
          timestamp: Date.now(),
        };
        if (toast) {
          info(toast);
        }
      };

      const confirmPersistedDelivery = async (): Promise<boolean | null> => {
        try {
          // Read the owning runtime, not the selected employee or the optimistic cache.
          // A failed acknowledgement can arrive after this exact turn was persisted.
          const receipt = await runtimeAPI.instance.getChat(
            activeSessionId,
            activeAgentId,
            { includeMessages: true, includeToolExecutions: false, messageLimit: 256 },
            storeConversation?.sessionContext?.workspaceId ?? workspaceId,
            actionDeviceId
          );
          const conversation = resolveRuntimeChatConversation(receipt);
          if (
            receipt.success === false ||
            !conversation ||
            conversation.id !== activeSessionId ||
            conversation.agentId !== activeAgentId
          ) {
            return null;
          }
          const receiptDeviceId = resolveSessionActionDeviceId(conversation, null, null);
          if (actionDeviceId && receiptDeviceId && receiptDeviceId !== actionDeviceId) return null;
          return Boolean(
            conversation.messages?.some(
              message =>
                message.role === 'user' &&
                (message.clientMessageId === clientMessageId ||
                  message.metadata?.clientMessageId === clientMessageId)
            )
          );
        } catch (receiptError) {
          console.warn('[ChatDialogController] Could not reconcile queue delivery receipt', {
            sessionId: activeSessionId,
            clientMessageId,
            error: receiptError,
          });
          return null;
        }
      };

      const deliverQueuedMessage = async () => {
        const requestId = `queue:${activeSessionId}:${clientMessageId}`;
        const request = {
          jsonrpc: '2.0',
          id: requestId,
          method: 'tools/call',
          params: {
            name: 'p1_chat',
            arguments: {
              action: 'queue_message',
              session_id: activeSessionId,
              message: trimmed,
              client_message_id: clientMessageId,
              resume_inactive_session: true,
              ...(activeAgentId ? { agent_id: activeAgentId } : {}),
              x_aglit_ai_tool_reason: options.toolReason,
              x_aglit_ai_risk_score: 20,
              __userInitiated: true,
            },
          },
          context: {
            sessionId: activeSessionId,
            agentId: activeAgentId ?? 'root-agent',
            userHidden: true,
          },
          _meta: {
            sessionId: activeSessionId,
            conversationSessionId: activeSessionId,
            stream: false,
            source: 'user',
            hiddenFromConversation: true,
          },
        } as unknown as ToolExecutionRequest;
        const controller = new AbortController();
        const timeoutId = window.setTimeout(
          () => controller.abort(),
          QUEUED_MESSAGE_DELIVERY_TIMEOUT_MS
        );
        let response: ToolExecutionResponse<ToolCallResult>;
        try {
          response = await runtimeAPI.executeTool<ToolExecutionResponse<ToolCallResult>>(
            request,
            activeAgentId ?? undefined,
            actionDeviceId,
            {
              sessionId: activeSessionId,
              remoteTunnelRetryLimit: 0,
              signal: controller.signal,
            }
          );
        } catch (error) {
          if (controller.signal.aborted) {
            throw new QueueDeliveryAcknowledgementError(
              'Timed out while confirming follow-up delivery',
              error
            );
          }
          // The runtime can accept and persist an idempotent queue_message before the
          // tunneled response is interrupted. Treat an unconfirmed acknowledgement as
          // retryable so a delivered message is not rolled back or reported as failed.
          throw new QueueDeliveryAcknowledgementError(
            'Could not confirm follow-up delivery',
            error
          );
        } finally {
          window.clearTimeout(timeoutId);
        }
        if (response.error) {
          throw new Error(response.error.message || 'Failed to queue message');
        }
        if (response.result?.isError) {
          throw new Error(extractToolResultError(response.result));
        }
      };

      // Local acceptance is complete. Network acknowledgement must not lock the composer:
      // a subsequent draft gets its own durable ID and may be submitted immediately.
      queueSubmittingRef.current[activeSessionId] = false;
      setQueueSubmitting(false);
      try {
        await deliverQueuedMessage();
        markQueuedMessageDelivered(options.toast);
        return true;
      } catch (error) {
        const persistedDelivery = await confirmPersistedDelivery();
        if (persistedDelivery === true) {
          markQueuedMessageDelivered(options.toast);
          return true;
        }
        if (persistedDelivery === null || shouldRetryQueueDelivery(error)) {
          console.warn('[ChatDialogController] Queue delivery acknowledgement delayed', {
            sessionId: activeSessionId,
            clientMessageId,
            error,
          });
          void (async () => {
            let lastError: unknown = null;
            for (let attempt = 0; attempt < REMOTE_QUEUE_RETRY_DELAYS_MS.length; attempt += 1) {
              const delayMs = REMOTE_QUEUE_RETRY_DELAYS_MS[attempt];
              await waitForQueueRetry(delayMs);
              try {
                await deliverQueuedMessage();
                console.log('[ChatDialogController] Queued message delivered after tunnel retry', {
                  sessionId: activeSessionId,
                  clientMessageId,
                  retryAttempt: attempt + 1,
                });
                markQueuedMessageDelivered();
                return;
              } catch (retryError) {
                const persistedDelivery = await confirmPersistedDelivery();
                lastError =
                  persistedDelivery === null
                    ? new QueueDeliveryAcknowledgementError(
                        'Could not confirm follow-up rejection',
                        retryError
                      )
                    : retryError;
                if (persistedDelivery === true) {
                  markQueuedMessageDelivered();
                  return;
                }
                if (!shouldRetryQueueDelivery(lastError)) {
                  break;
                }
                console.warn('[ChatDialogController] Queue retry awaiting acknowledgement', {
                  sessionId: activeSessionId,
                  clientMessageId,
                  retryAttempt: attempt + 1,
                  delayMs,
                  error: retryError,
                });
              }
            }
            if (shouldRetryQueueDelivery(lastError)) {
              // Keep the original durable ID and queued row until a receipt confirms delivery.
              // Removing the outbox or marking it sent here could silently lose an unaccepted turn.
              console.warn('[ChatDialogController] Queue delivery remains unconfirmed', {
                sessionId: activeSessionId,
                clientMessageId,
                error: lastError,
              });
              info('Follow-up saved locally. Delivery is still awaiting confirmation.');
              return;
            }
            failQueuedMessage(lastError);
          })();
          return true;
        }
        console.error('❌ [ChatDialog] Failed to queue message:', error);
        failQueuedMessage(error);
        return false;
      }
    },
    [
      deviceId,
      conversationScope,
      workspaceId,
      appendMessageToSessionEvents,
      currentSession,
      info,
      lastQueuedMessageRef,
      markSessionActive,
      pendingClientMessagesRef,
      queueSubmittingRef,
      queuedMessageStartRef,
      removeMessageFromSessionEvents,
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

  useEffect(() => {
    const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
    if (!activeSessionId) return;
    const persisted = getPersistedQueuedMessages(activeSessionId);
    void (async () => {
      for (const queued of persisted) {
        if (replayedPersistedMessageIdsRef.current.has(queued.clientMessageId)) continue;
        replayedPersistedMessageIdsRef.current.add(queued.clientMessageId);
        const delivered = await queueMessageToSession(queued.message, {
          sessionId: queued.sessionId,
          agentId: queued.agentId,
          clearInput: false,
          toolReason: 'Resume queued follow-up after reload',
          clientMessageId: queued.clientMessageId,
          replayingPersistedMessage: true,
        });
        if (!delivered) {
          replayedPersistedMessageIdsRef.current.delete(queued.clientMessageId);
        }
      }
    })();
  }, [currentSession?.id, queueMessageToSession, sessionId, sessionIdRef]);

  const appendQueuedMessageLocally = useCallback(
    (text: string, targetSessionId: string | null, options?: { currentUser?: boolean }) => {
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
      const conversation = storeState.getConversation(targetSessionId, conversationScope);
      const targetAgentId = resolveSessionActionAgentId(
        targetSessionId,
        conversation,
        currentSession,
        null
      );
      if (!targetAgentId) {
        return;
      }
      if (hasQueuedUserMessage(conversation, trimmed, now, { includeRecentSent: true })) {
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
      if (options?.currentUser) {
        Object.assign(queuedMessage, withLocalUserMessageIdentity(queuedMessage));
      }
      const clientMessageId = ensureClientMessageId(queuedMessage);
      appendMessageToSessionEvents(targetSessionId, queuedMessage);
      storeState.appendMessage(targetSessionId, queuedMessage, {
        agentId: targetAgentId,
        deviceId: conversation?.sessionContext?.deviceId ?? deviceId,
        workspaceId: conversation?.sessionContext?.workspaceId ?? workspaceId,
      });
      pendingClientMessagesRef.current[targetSessionId] = [
        ...(pendingClientMessagesRef.current[targetSessionId] ?? []),
        queuedMessage,
      ];
      queuedMessageStartRef.current[targetSessionId] = performance.now();
      lastQueuedMessageRef.current[targetSessionId] = {
        message: trimmed,
        timestamp: now,
      };
      useSessionStreamingStore.getState().clearLocalStoppedSession(targetSessionId);
      markSessionActive(targetSessionId, {
        agentId: targetAgentId ?? undefined,
        agentName:
          conversation?.agentName ??
          currentSession?.agentName ??
          resolvedAgent?.name ??
          targetAgentId ??
          undefined,
        lastActivity: now,
        isStreaming: true,
        awaitingUserMessage: false,
      });
      storeState.markMessageAsSent(
        conversationScope
          ? scopedConversationKey(targetSessionId, conversationScope)
          : targetSessionId,
        clientMessageId
      );
    },
    [
      appendMessageToSessionEvents,
      currentSession,
      currentSession?.agentName,
      conversationScope,
      deviceId,
      workspaceId,
      lastQueuedMessageRef,
      markSessionActive,
      pendingClientMessagesRef,
      queuedMessageStartRef,
      resolvedAgent?.name,
    ]
  );

  return {
    queueMessageToSession,
    appendQueuedMessageLocally,
  };
};
