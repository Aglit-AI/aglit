import { useCallback } from 'react';

import type { Provider, SessionConversation, SessionMessage } from '@aglit-ai/types';
import { p1_chatTools } from '../../../generated/tool-client';
import { chatAPI } from '../../../api/chat-api';
import { typedApi } from '../../../api/desktop-api';
import analyticsService from '../../../analytics';
import { sessionEventsManager } from '../../../hooks/internal/sessionEventsManager';
import { streamProviderInvocation } from '../../../hooks/useProviderInvocationStream';
import { useAgentStore } from '../../../stores/agentStore';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { useVoiceSessionStore } from '../../../stores/voiceSessionStore';
import { ENABLE_SESSION_DEBUG_LOGS, sessionDebugLog } from '../../../utils/debugFlags';

const QUEUED_MESSAGE_DEDUPE_WINDOW_MS = 3000;
const DEFAULT_QUEUED_MESSAGE_PHRASES = [
  "Got it, I'll get to that next.",
  "Noted, I'll handle that shortly.",
  'Added to my queue.',
  "I'll address that in a moment.",
  'Queued up, one moment.',
];

type AttachmentPayload = any;
type StreamEvent = any;
type UseChatInputParams = any;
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

export const useChatInput = (params: UseChatInputParams) => {
  const rawParams = (params as any) ?? {};
  const runtime = {
    // Primary shape: flat params object from ChatDialog.
    ...rawParams,
    // Backward-compatible nested shape used by a previous refactor.
    ...(rawParams.config ?? {}),
    ...(rawParams.state ?? {}),
    ...(rawParams.refs ?? {}),
    ...(rawParams.actions ?? {}),
    ...(rawParams.helpers ?? {}),
  } as any;
  const {
    resolvedAgent,
    agentId,
    currentSession,
    hydrateSession,
    processStreamEvent,
    sessionId,
    forkedFromSessionId,
    initialSession,
    normalizeSessionId,
    showError,
    info,
    isConnectionDegraded,
    streamPreferences,
    sessionApiConfig,
    clearLiveStream,
    clearStopLatch,
    initializeSessionFromConversation,
    effectiveModel,
    resolvedApiAgent,
    markSessionActive,
    endedSessionsMap,
    updateAwaitingUserMessageState,
    providerQuotaDialog,
    providerQuotaDialogOpen,
    promoteSketchAttachmentStreams,
    setProviderQuotaDialog,
    setProviderQuotaDialogOpen,
    sessionIdRef,
    awaitingUserMessageRef,
    hiddenUntilUserMessageRef,
    shouldQueueTextInputForPendingApproval,
    pendingToolApproval,
    storeActiveSession,
    streamingOutput,
    streamingBufferRef,
    liveStreamsRunning,
    sessionEndedRef,
    isSendingRef,
    activateStopLatch,
    setLoading,
    setSlowTextFillerPending,
    setSlowTextFillerText,
    setErrorBanner,
    setMessage,
    setCurrentSession,
    setQueueSubmitting,
    setLocallyAborted,
    normalizedSessionContext,
    setSessionId,
    hydratedSessionsRef,
    setForkedFromSessionId,
    forkHydratedRef,
    clearLocalStoppedSession,
    activeStreamControllerRef,
    ensureClientMessageId,
    pendingClientMessagesRef,
    updateStreamingOutput,
    serializeEvent,
    liveProcessedEventBufferRef,
    sessionContextRef,
    activeStreamIdRef,
    retryBackoffSessionsRef,
    normalizeProviderInput,
    appendMessageToSessionEvents,
    removeMessageFromSessionEvents,
    updateLocalSessionContext,
    queueSubmittingRef,
    lastQueuedMessageRef,
    queuedMessageStartRef,
  } = runtime;
  const effectiveStreamPreferences: {
    app: boolean;
    desktop: boolean;
    browser: boolean;
    terminal: boolean;
  } = {
    app: Boolean(streamPreferences?.app),
    desktop: Boolean(streamPreferences?.desktop),
    browser: Boolean(streamPreferences?.browser),
    terminal: Boolean(streamPreferences?.terminal),
  };

  const queueMessageToSession = useCallback(
    async (text: string, options: QueueMessageOptions) => {
      const trimmed = text.trim();
      if (!trimmed) {
        return false;
      }

      const activeSessionId =
        options.sessionId ?? sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
      const activeAgentId =
        options.agentId ?? currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
      if (!activeSessionId) {
        console.warn('[ChatDialogController] Queue message aborted: missing session id', {
          toolReason: options.toolReason,
        });
        showError(options.noSessionMessage ?? 'Start the session before queuing a message.');
        return false;
      }

      if (queueSubmittingRef.current[activeSessionId]) {
        console.warn('[ChatDialogController] Queue message skipped: submission in progress', {
          sessionId: activeSessionId,
        });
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

      const storeState = useSessionConversationStore.getState();
      const storeConversation = storeState.getConversation(activeSessionId);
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
      const clientMessageId = appendMessageToSessionEvents(activeSessionId, queuedMessage);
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
        const queuePayload = {
          action: 'queue_message' as const,
          session_id: activeSessionId,
          message: trimmed,
          // If the session is idle, immediately trigger a follow-up invocation instead of
          // leaving the user message parked in the pending queue.
          resume_inactive_session: true,
          ...(activeAgentId ? { agent_id: activeAgentId } : {}),
        };
        const result = await p1_chatTools.chat(queuePayload, options.toolReason);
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
        return false;
      } finally {
        queueSubmittingRef.current[activeSessionId] = false;
        setQueueSubmitting(false);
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
      const clientMessageId = appendMessageToSessionEvents(targetSessionId, queuedMessage);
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

  const handleStream = useCallback(
    async (payload: {
      message: string;
      suppressUserMessageLog?: boolean;
      recordUserMessage?: boolean;
      attachments?: AttachmentPayload[] | null;
      voiceMode?: boolean;
    }) => {
      // E2E Frontend timing
      const feTimingStart = performance.now();
      console.log(`⏱️ [FE:TIMING] handleStream started at ${new Date().toISOString()}`);

      const {
        message: userMessage,
        suppressUserMessageLog = false,
        recordUserMessage = true,
        attachments,
        voiceMode = false,
      } = payload;
      const trimmed = userMessage.trim();
      if (!trimmed) {
        return;
      }

      if (recordUserMessage !== false) {
        if (providerQuotaDialog) {
          setProviderQuotaDialog(null);
        }
        if (providerQuotaDialogOpen) {
          setProviderQuotaDialogOpen(false);
        }
      }

      const activeSessionId =
        sessionIdRef.current ?? sessionId ?? currentSession?.id ?? initialSession?.id ?? null;
      const isPublicRemoteContext = chatAPI.getContext() === 'public-remote';
      const awaitingUserMessage = activeSessionId
        ? awaitingUserMessageRef.current[activeSessionId] ||
          hiddenUntilUserMessageRef.current[activeSessionId]
        : false;
      if (awaitingUserMessage) {
        if (isPublicRemoteContext && activeSessionId) {
          console.warn(
            '[ChatDialogController] Clearing stale awaiting-user state for public remote send',
            {
              sessionId: activeSessionId,
            }
          );
          awaitingUserMessageRef.current[activeSessionId] = false;
          hiddenUntilUserMessageRef.current[activeSessionId] = false;
          updateLocalSessionContext(activeSessionId, {
            awaitingUserMessage: false,
            hiddenUntilUserMessage: false,
          });
          updateAwaitingUserMessageState(activeSessionId);
        } else {
          if (attachments && attachments.length > 0) {
            showError('Attachments are not supported while awaiting a prewarmed message.');
            return;
          }
          await queueMessageToSession(trimmed, {
            sessionId: activeSessionId,
            agentId: currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null,
            toolReason: 'UI: Queue message for awaiting prewarm session',
            toast: 'Message queued for the prewarmed session.',
          });
          return;
        }
      }

      const pendingApproval = shouldQueueTextInputForPendingApproval(pendingToolApproval?.status)
        ? pendingToolApproval
        : null;
      if (pendingApproval) {
        if (attachments && attachments.length > 0) {
          showError('Attachments are not supported while a tool approval is pending.');
          return;
        }
        if (isPublicRemoteContext && activeSessionId) {
          console.warn(
            '[ChatDialogController] Clearing stale pending-approval gate for public remote send',
            {
              sessionId: activeSessionId,
              approvalId: pendingApproval.id,
            }
          );
          markSessionActive(activeSessionId, {
            lastActivity: Date.now(),
            isStreaming: false,
          });
        } else {
          console.log('[ChatDialogController] Queueing follow-up while approval is pending', {
            sessionId: activeSessionId,
            approvalId: pendingApproval.id,
            approvalTool:
              pendingApproval.tool?.presentation?.resolvedToolId ?? pendingApproval.tool?.name,
            messagePreview: trimmed.slice(0, 120),
            voiceMode,
          });
          await queueMessageToSession(trimmed, {
            sessionId: activeSessionId,
            agentId: currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null,
            toolReason: 'UI: Queue follow-up while tool approval pending',
            toast: 'Message queued until the pending approval is resolved.',
            noSessionMessage: 'Start a session before sending another message.',
          });
          return;
        }
      }

      const streamingLastActivity =
        storeActiveSession?.streamingUpdatedAt ?? storeActiveSession?.lastActivity ?? 0;
      const isStreamingStale =
        streamingLastActivity > 0 && Date.now() - streamingLastActivity > 15000;
      const hasStreamingOutput =
        typeof storeActiveSession?.streamingOutput === 'string' &&
        storeActiveSession.streamingOutput.length > 0;
      let isSessionStreaming = Boolean(
        storeActiveSession &&
        (storeActiveSession.status === 'active' ||
          storeActiveSession.isStreaming ||
          storeActiveSession.hasPendingApproval)
      );
      if (
        isSessionStreaming &&
        storeActiveSession?.isStreaming &&
        !storeActiveSession?.hasPendingApproval &&
        isStreamingStale &&
        !streamingOutput &&
        !streamingBufferRef.current &&
        !liveStreamsRunning &&
        !hasStreamingOutput
      ) {
        console.warn('[ChatDialogController] Clearing stale streaming state', {
          sessionId: activeSessionId,
          streamingUpdatedAt: storeActiveSession.streamingUpdatedAt,
          lastActivity: storeActiveSession.lastActivity,
        });
        if (activeSessionId) {
          markSessionActive(activeSessionId, {
            lastActivity: Date.now(),
            isStreaming: false,
          });
        }
        isSessionStreaming = false;
      }
      if (isSessionStreaming) {
        if (isConnectionDegraded || isPublicRemoteContext) {
          console.warn(
            '[ChatDialogController] Bypassing queue_message and sending directly',
            {
              sessionId: activeSessionId,
              isPublicRemoteContext,
              isStreaming: storeActiveSession?.isStreaming,
              hasPendingApproval: storeActiveSession?.hasPendingApproval,
            }
          );
          if (activeSessionId) {
            markSessionActive(activeSessionId, {
              lastActivity: Date.now(),
              isStreaming: false,
            });
          }
        } else {
          if (attachments && attachments.length > 0) {
            showError('Attachments are not supported while a session is active.');
            return;
          }
          console.log('[ChatDialogController] Queueing follow-up due to active session', {
            sessionId: activeSessionId,
            isStreaming: storeActiveSession?.isStreaming,
            hasPendingApproval: storeActiveSession?.hasPendingApproval,
          });
          await queueMessageToSession(trimmed, {
            sessionId: activeSessionId,
            agentId: currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null,
            toolReason: 'UI: Queue follow-up while session active',
            toast: 'Message queued for the active session.',
            noSessionMessage: 'Start a session before sending another message.',
          });
          return;
        }
      }

      const normalizedSessionProvider = normalizeProviderInput(
        currentSession?.sessionContext?.providerSettings?.chatProvider ?? undefined
      );
      const invocationProvider: Provider = normalizedSessionProvider ?? 'claude';

      // Get vision provider/model from agent config (don't default to chat provider)
      const agentVisionProvider = resolvedApiAgent?.providerSettings?.visionProvider;
      const agentVisionModel = resolvedApiAgent?.providerSettings?.visionModel;

      sessionEndedRef.current = false;

      // Prevent duplicate submissions from rapid clicks (race condition guard)
      if (isSendingRef.current) {
        if (attachments && attachments.length > 0) {
          showError('Please wait for the current response before sending attachments.');
          return;
        }

        const activeSessionId = sessionId || currentSession?.id;
        await queueMessageToSession(trimmed, {
          sessionId: activeSessionId,
          agentId: currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null,
          toolReason: 'UI: Queue follow-up while session active',
          toast: 'Message queued for the next tool response.',
          noSessionMessage: 'Start a session before sending another message.',
        });
        return;
      }
      isSendingRef.current = true;

      const messageWithSystemPrompt = trimmed;

      const shouldRecordUser = recordUserMessage !== false;
      activateStopLatch();
      setLoading(true);
      setSlowTextFillerPending(true);
      setSlowTextFillerText('');
      setErrorBanner(null);
      setLocallyAborted(false); // Reset abort flag when starting new message

      let existingSessionId =
        normalizeSessionId(sessionIdRef.current) ??
        normalizeSessionId(sessionId) ??
        normalizeSessionId(currentSession?.id) ??
        normalizeSessionId(initialSession?.id) ??
        null;

      // Don't reuse ended sessions unless we already have conversation context for them.
      // This prevents accidental new sessions when reopening a known chat after restart.
      if (existingSessionId && endedSessionsMap[existingSessionId]) {
        const existingConversation = useSessionConversationStore
          .getState()
          .getConversation(existingSessionId);
        const hasConversationContext =
          Boolean(existingConversation) ||
          currentSession?.id === existingSessionId ||
          initialSession?.id === existingSessionId;

        if (!hasConversationContext) {
          existingSessionId = null;
        } else if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog(() => [
            '[ChatDialogController] Reusing ended session with loaded context',
            { existingSessionId },
          ]);
        }
      }

      if (forkedFromSessionId && existingSessionId === forkedFromSessionId) {
        existingSessionId = null;
      }
      let resolvedSessionId: string | null = existingSessionId;
      let sourceSession = currentSession;

      if (!resolvedSessionId) {
        try {
          // Check if we're in remote chat context (has custom init path builder)
          const isRemoteChat = !!sessionApiConfig?.buildInitSessionPath;

          let init: {
            success?: boolean;
            sessionId?: string;
            provider?: string;
            model?: string | null;
            prewarmed?: boolean;
          };

          const initStart = performance.now();
          if (isRemoteChat) {
            // Remote chat uses chatAPI which includes signing headers
            init = await chatAPI.initSession({
              agentId,
              context: normalizedSessionContext ?? undefined,
              userInitiated: true,
            });
          } else {
            // Standard desktop path - use typed API
            init = await typedApi.post(
              '/agents/{agentId}/sessions/init',
              // Don't pass provider or model - let backend derive from agent/system settings
              normalizedSessionContext
                ? { context: normalizedSessionContext, userInitiated: true }
                : { userInitiated: true },
              { params: { agentId } }
            );
          }
          console.log(
            `⏱️ [FE:TIMING] Session init API: ${(performance.now() - initStart).toFixed(0)}ms`
          );

          if (!(init?.success && typeof init.sessionId === 'string' && init.sessionId.trim())) {
            console.error('❌ [ChatDialog] Session init failed:', init);
            throw new Error('Unable to create session');
          }

          resolvedSessionId = init.sessionId.trim();

          // Use provider/model from init response (backend determines from system/agent settings)
          // Fall back to locally derived values only if init response is missing them
          const sessionProvider =
            (init.provider ? normalizeProviderInput(init.provider) : null) ?? invocationProvider;
          const sessionModel = init.model ?? effectiveModel ?? undefined;

          analyticsService.trackSession('session_start', {
            provider: sessionProvider ?? undefined,
            model: sessionModel ?? undefined,
            agentId,
            sessionId: resolvedSessionId,
          });
          analyticsService.trackEvent('chat_created', {
            agent_id: agentId,
            session_id: resolvedSessionId,
            provider_name: sessionProvider ?? undefined,
            model_name: sessionModel ?? undefined,
            source: isRemoteChat ? 'remote_chat' : 'desktop_chat',
          });

          sourceSession = {
            id: resolvedSessionId,
            agentId,
            agentName: resolvedAgent?.name ?? agentId,
            sessionPath: '',
            startTime: new Date(),
            lastActivity: new Date(),
            title: '',
            messages: [],
            toolExecutions: [],
            sessionContext: {
              providerSettings: {
                chatProvider: sessionProvider,
                chatModel: sessionModel,
                visionProvider: agentVisionProvider,
                visionModel: agentVisionModel,
              },
            },
            pausedAction: null,
          };
          sessionIdRef.current = resolvedSessionId;
          setSessionId(resolvedSessionId);

          // Immediately subscribe to SSE events BEFORE marking active.
          // This ensures the subscription is established before /chats/stream starts sending events,
          // preventing race conditions where events arrive before the subscription is ready.
          if (!sessionEventsManager.isSubscribed(resolvedSessionId)) {
            sessionEventsManager.subscribeToSession(resolvedSessionId, agentId).catch(error => {
              console.warn('[handleStream] Failed to subscribe to new session events', {
                sessionId: resolvedSessionId,
                agentId,
                error,
              });
            });
          }

          // Register prewarmed sessions without forcing streaming.
          // Streaming/loading should only start once we see real message/tool activity.
          markSessionActive(resolvedSessionId, {
            agentId,
            agentName: resolvedAgent?.name ?? agentId,
            title: messageWithSystemPrompt || resolvedAgent?.name || agentId,
            provider: sessionProvider,
            lastActivity: Date.now(),
            isStreaming: false,
            prewarm: init?.prewarmed === true,
          });

          if (!sourceSession) {
            sourceSession = {
              id: resolvedSessionId,
              agentId,
              agentName: resolvedAgent?.name ?? agentId,
              sessionPath: '',
              startTime: new Date(),
              lastActivity: new Date(),
              title: '',
              messages: [],
              toolExecutions: [],
              pausedAction: null,
              sessionContext: {
                providerSettings: {
                  chatProvider: sessionProvider,
                  chatModel: sessionModel,
                  visionProvider: agentVisionProvider,
                  visionModel: agentVisionModel,
                },
              },
            };
          }
          // Mark as hydrated immediately to prevent the useEffect from re-fetching
          // and potentially overwriting our optimistic user message with empty data
          hydratedSessionsRef.current.add(resolvedSessionId);
          if (forkedFromSessionId && forkedFromSessionId !== resolvedSessionId) {
            clearLiveStream(forkedFromSessionId);
          }
          setForkedFromSessionId(null);
          forkHydratedRef.current = false;
        } catch (error) {
          console.error('❌ Failed to initialise session', error);
          setLoading(false);
          isSendingRef.current = false;
          showError(
            error instanceof Error ? error.message : 'Unable to start session. Please try again.'
          );
          return;
        }
      }

      if (!resolvedSessionId) {
        setLoading(false);
        isSendingRef.current = false;
        return;
      }

      promoteSketchAttachmentStreams({
        attachments,
        targetSessionId: resolvedSessionId,
        targetAgentId: agentId,
        sourceSessionId: existingSessionId,
      });

      // Mark session active immediately so "thinking" banner shows in text mode
      // (voice mode does this in ChatDialog's onFinalTranscription callback)
      clearLocalStoppedSession(resolvedSessionId);
      markSessionActive(resolvedSessionId, {
        agentId,
        agentName: resolvedAgent?.name ?? agentId,
        lastActivity: Date.now(),
        isStreaming: true,
        prewarm: false,
      });

      // Clear awaiting-user-message state immediately so the stop button appears.
      // Without this, stopAvailable stays false (requires !awaitingUserMessage) until
      // the next tool/message activity event arrives, leaving a gap where Send shows instead of Stop.
      if (awaitingUserMessageRef.current[resolvedSessionId]) {
        awaitingUserMessageRef.current[resolvedSessionId] = false;
        updateAwaitingUserMessageState(resolvedSessionId);
      }

      const controller = new AbortController(); // For HTTP request cancellation only
      activeStreamControllerRef.current = controller;

      const uiAttachments =
        attachments && attachments.length > 0
          ? attachments.map(attachment => ({
              name: attachment.name,
              mimeType: attachment.mimeType,
              size: attachment.size,
              sessionAssetUri: attachment.sessionAssetUri,
              relativePath: attachment.relativePath,
              localUri: attachment.localUri,
              // Window identity metadata
              ...(attachment.appId ? { appId: attachment.appId } : {}),
              ...(attachment.appName ? { appName: attachment.appName } : {}),
              ...(attachment.windowId ? { windowId: attachment.windowId } : {}),
              ...(attachment.tabId ? { tabId: attachment.tabId } : {}),
              ...(attachment.tabName ? { tabName: attachment.tabName } : {}),
              ...(attachment.windowName ? { windowName: attachment.windowName } : {}),
              ...(attachment.appIcon ? { appIcon: attachment.appIcon } : {}),
            }))
          : null;

      const userMessageRecord: SessionMessage | null = shouldRecordUser
        ? ({
            role: 'user',
            content: trimmed,
            timestamp: new Date(),
            ...(uiAttachments && uiAttachments.length > 0 ? { attachments: uiAttachments } : {}),
          } as SessionMessage)
        : null;
      if (userMessageRecord) {
        ensureClientMessageId(userMessageRecord);
      }

      const baseMessages = sourceSession?.messages ?? [];
      const nextMessages =
        shouldRecordUser && userMessageRecord ? [...baseMessages, userMessageRecord] : baseMessages;

      const fallbackTitle = trimmed.substring(0, 60);
      const hasExistingTitle = Boolean(
        typeof sourceSession?.title === 'string' && sourceSession.title.trim().length > 0
      );
      const baseSession: SessionConversation = sourceSession
        ? {
            ...sourceSession,
            messages: nextMessages,
            lastActivity: new Date(),
            title: shouldRecordUser && !hasExistingTitle ? fallbackTitle : sourceSession.title,
          }
        : {
            id: resolvedSessionId,
            agentId,
            agentName: resolvedAgent?.name ?? agentId,
            sessionPath: '',
            startTime: new Date(),
            lastActivity: new Date(),
            title: shouldRecordUser ? fallbackTitle : fallbackTitle || 'Session',
            messages: nextMessages,
            toolExecutions: [],
            pausedAction: null,
            sessionContext: {
              providerSettings: {
                chatProvider: invocationProvider,
                chatModel: effectiveModel ?? undefined,
                visionProvider: agentVisionProvider,
                visionModel: agentVisionModel,
              },
            },
          };

      if (userMessageRecord) {
        const existingPending = pendingClientMessagesRef.current[resolvedSessionId] ?? [];
        pendingClientMessagesRef.current[resolvedSessionId] = [
          ...existingPending,
          userMessageRecord,
        ];
      }

      if (shouldRecordUser || !currentSession) {
        initializeSessionFromConversation(baseSession);
      }
      updateStreamingOutput(() => '');

      let receivedStreamEvent = false;

      const handleError = (error: unknown) => {
        const domExceptionCtor: typeof DOMException | undefined =
          typeof DOMException !== 'undefined' ? DOMException : undefined;
        const isAbortError =
          (domExceptionCtor && error instanceof domExceptionCtor && error.name === 'AbortError') ||
          (error instanceof Error && error.name === 'AbortError');

        if (isAbortError) {
          if (ENABLE_SESSION_DEBUG_LOGS) {
            sessionDebugLog('ℹ️ [ChatDialogController] Stream cancelled by user');
          }
          updateStreamingOutput(() => '');
          clearStopLatch();
          setErrorBanner(null);
          return;
        }

        console.error('❌ Stream error', error);
        const message =
          error instanceof Error ? error.message : 'Agent reported an error while processing.';
        setErrorBanner(message);
        updateStreamingOutput(() => '');
        clearStopLatch();
      };

      const processEventWrapper = (event: StreamEvent) => {
        // Skip processing events after stream was aborted (user pressed stop)
        if (controller.signal.aborted) {
          return;
        }

        try {
          receivedStreamEvent = true;
          const signature = serializeEvent(event);
          if (signature) {
            const buffer =
              liveProcessedEventBufferRef.current[resolvedSessionId!] ?? new Set<string>();
            buffer.add(signature);
            while (buffer.size > 500) {
              const iterator = buffer.values();
              const first = iterator.next();
              if (first.done || !first.value) {
                break;
              }
              buffer.delete(first.value);
            }
            liveProcessedEventBufferRef.current[resolvedSessionId!] = buffer;
          }
          processStreamEvent(event, { sessionId: resolvedSessionId! });
        } catch (error) {
          handleError(error);
        }
      };

      // No cleanup needed - backend manages session lifecycle via SSE
      const invokeProvider = async () => {
        const shouldEnableDesktopStream =
          effectiveStreamPreferences.app || effectiveStreamPreferences.desktop;
        let firstEventReceived = false;
        let firstEventTimeoutId: number | null = null;
        let earlyReconcileTimeoutId: number | null = null;
        const streamStartTime = performance.now();
        console.log(
          `⏱️ [FE:TIMING] Pre-stream setup: ${(streamStartTime - feTimingStart).toFixed(0)}ms`
        );

        earlyReconcileTimeoutId = window.setTimeout(() => {
          if (firstEventReceived || controller.signal.aborted || !resolvedSessionId) {
            return;
          }
          console.warn(
            '⚠️ [ChatDialogController] No early SSE events received, forcing session reconcile.'
          );
          void hydrateSession(resolvedSessionId, { force: true });
          const reconnectAgentId =
            currentSession?.agentId ??
            agentId ??
            resolvedAgent?.id ??
            sessionContextRef.current[resolvedSessionId]?.agentId ??
            null;
          if (reconnectAgentId) {
            void sessionEventsManager
              .forceReconnect(resolvedSessionId, reconnectAgentId)
              .catch(error => {
                console.warn(
                  '[ChatDialogController] Failed early reconnect during session reconcile',
                  {
                    sessionId: resolvedSessionId,
                    reconnectAgentId,
                    error,
                  }
                );
              });
          }
        }, 4000);

        firstEventTimeoutId = window.setTimeout(() => {
          if (firstEventReceived || controller.signal.aborted) {
            return;
          }
          console.warn('⚠️ [ChatDialogController] No SSE events received (timeout).');
          if (resolvedSessionId) {
            void hydrateSession(resolvedSessionId, { force: true });
          }
          try {
            controller.abort();
          } catch {
            /* ignore */
          }
          clearStopLatch();
          setLoading(false);
          if (resolvedSessionId) {
            markSessionActive(resolvedSessionId, {
              isStreaming: false,
              lastActivity: Date.now(),
            });
          }
        }, 15000);

        await streamProviderInvocation({
          agentId,
          body: {
            // Don't pass provider - let backend derive from agent/system settings
            query: messageWithSystemPrompt,
            ...(attachments && attachments.length > 0
              ? {
                  attachments: attachments.map(attachment => ({
                    name: attachment.name,
                    mimeType: attachment.mimeType,
                    size: attachment.size,
                    base64: attachment.base64,
                    // Window identity metadata
                    ...(attachment.appId ? { appId: attachment.appId } : {}),
                    ...(attachment.appName ? { appName: attachment.appName } : {}),
                    ...(attachment.windowId ? { windowId: attachment.windowId } : {}),
                    ...(attachment.tabId ? { tabId: attachment.tabId } : {}),
                    ...(attachment.tabName ? { tabName: attachment.tabName } : {}),
                    ...(attachment.windowName ? { windowName: attachment.windowName } : {}),
                    ...(attachment.appIcon ? { appIcon: attachment.appIcon } : {}),
                  })),
                }
              : {}),
            sessionId: resolvedSessionId ?? undefined,
            // Don't pass model - let backend derive from agent/system settings
            suppressUserMessageLog,
            enableBrowserStream: effectiveStreamPreferences.browser,
            enableDesktopStream: shouldEnableDesktopStream,
            enableBrowserStreaming: effectiveStreamPreferences.browser,
            enableDesktopStreaming: shouldEnableDesktopStream,
            // Voice mode prompts LLM to use speak tool for responses
            ...(voiceMode ? { voiceMode: true } : {}),
          },
          signal: controller.signal,
          onStart: streamId => {
            activeStreamIdRef.current = streamId;
            console.log(
              `⏱️ [FE:TIMING] Stream connection opened: ${(performance.now() - streamStartTime).toFixed(0)}ms`
            );
          },
          onEvent: event => {
            if (!firstEventReceived) {
              firstEventReceived = true;
              if (firstEventTimeoutId !== null) {
                clearTimeout(firstEventTimeoutId);
                firstEventTimeoutId = null;
              }
              if (earlyReconcileTimeoutId !== null) {
                clearTimeout(earlyReconcileTimeoutId);
                earlyReconcileTimeoutId = null;
              }
              const now = performance.now();
              console.log(
                `⏱️ [FE:TIMING] First SSE event (${event?.type}): ${(now - streamStartTime).toFixed(0)}ms`
              );
              console.log(
                `⏱️ [FE:TIMING] Total TTFT (from handleStream start): ${(now - feTimingStart).toFixed(0)}ms`
              );
              // Calculate total time from button press if available
              const sendPressedAt = (window as any).__lastSendPressedAt;
              if (sendPressedAt) {
                console.log(
                  `⏱️ [FE:TIMING] Total TTFT (from button press): ${(now - sendPressedAt).toFixed(0)}ms`
                );
              }
            }
            // Track first raw output event (includes JSON metadata from Claude)
            if (event?.type === 'output' && !(window as any).__firstOutputLogged) {
              (window as any).__firstOutputLogged = true;
              const now = performance.now();
              const sendPressedAt = (window as any).__lastSendPressedAt;
              console.log(
                `⏱️ [FE:TIMING] First OUTPUT event (raw stdout): ${(now - streamStartTime).toFixed(0)}ms from stream start`
              );
              if (sendPressedAt) {
                console.log(
                  `⏱️ [FE:TIMING] First OUTPUT (from button press): ${(now - sendPressedAt).toFixed(0)}ms`
                );
              }
            }
            // Track first text_delta event - this is actual visible text!
            if (event?.type === 'text_delta' && !(window as any).__firstTextDeltaLogged) {
              (window as any).__firstTextDeltaLogged = true;
              const now = performance.now();
              const sendPressedAt = (window as any).__lastSendPressedAt;
              console.log(
                `⏱️ [FE:TIMING] 🔤 First TEXT_DELTA (visible text): ${(now - streamStartTime).toFixed(0)}ms from stream start`
              );
              if (sendPressedAt) {
                console.log(
                  `⏱️ [FE:TIMING] 🔤 First TEXT_DELTA (from button press): ${(now - sendPressedAt).toFixed(0)}ms`
                );
              }
            }
            processEventWrapper(event);
          },
        });
        console.log(
          `⏱️ [FE:TIMING] Stream complete: ${(performance.now() - streamStartTime).toFixed(0)}ms`
        );
        if (earlyReconcileTimeoutId !== null) {
          clearTimeout(earlyReconcileTimeoutId);
        }
        if (firstEventTimeoutId !== null) {
          clearTimeout(firstEventTimeoutId);
        }
      };

      try {
        const maxRetries = 1;
        const retryDelayMs = 10000;

        for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
          try {
            await invokeProvider();
            await hydrateSession(resolvedSessionId, { force: true });
            break;
          } catch (error) {
            const domExceptionCtor: typeof DOMException | undefined =
              typeof DOMException !== 'undefined' ? DOMException : undefined;
            const isAbortError =
              (domExceptionCtor &&
                error instanceof domExceptionCtor &&
                error.name === 'AbortError') ||
              (error instanceof Error && error.name === 'AbortError');

            if (isAbortError) {
              handleError(error);
              break;
            }

            const hasRetryRemaining = attempt < maxRetries;
            if (!hasRetryRemaining) {
              handleError(error);
              break;
            }

            console.warn(
              `⚠️ [ChatDialogController] Provider invocation failed, retrying in ${Math.round(
                retryDelayMs / 1000
              )}s (attempt ${attempt + 1}/${maxRetries + 1})...`,
              error
            );

            if (resolvedSessionId) {
              retryBackoffSessionsRef.current.add(resolvedSessionId);
              markSessionActive(resolvedSessionId, {
                isStreaming: false,
                lastActivity: Date.now(),
              });
            }

            try {
              await new Promise(resolve => setTimeout(resolve, retryDelayMs));
            } finally {
              if (resolvedSessionId) {
                retryBackoffSessionsRef.current.delete(resolvedSessionId);
              }
            }

            if (controller.signal.aborted) {
              return;
            }

            if (resolvedSessionId) {
              markSessionActive(resolvedSessionId, {
                isStreaming: false,
                lastActivity: Date.now(),
              });
            }
          }
        }
      } finally {
        if (resolvedSessionId) {
          retryBackoffSessionsRef.current.delete(resolvedSessionId);
        }
        if (activeStreamControllerRef.current === controller) {
          activeStreamControllerRef.current = null;
        }
        // Reset the send guard so user can send again
        isSendingRef.current = false;
        const didReceiveEvents = receivedStreamEvent;
        // Session state is managed by SSE stream - isChatActive derives from that.
        // Fallback: if session_stop wasn't received via SSE within 2 seconds of
        // the HTTP response completing, reset loading to prevent stuck UI.
        const capturedSessionId = resolvedSessionId;
        setTimeout(() => {
          // Check current store state for session status
          const currentStoreState = useSessionStreamingStore.getState();
          const activeEntry = capturedSessionId
            ? currentStoreState.activeSessions[capturedSessionId]
            : undefined;
          const isStillActive = Boolean(activeEntry && activeEntry.isStreaming && didReceiveEvents);
          // Reset loading if session ended or is no longer active
          if (sessionEndedRef.current || !isStillActive) {
            setLoading(false);
          }
          if (!didReceiveEvents && capturedSessionId) {
            markSessionActive(capturedSessionId, {
              isStreaming: false,
              lastActivity: Date.now(),
            });
          }
        }, 2000);
      }
    },
    [
      resolvedAgent?.name,
      agentId,
      currentSession,
      hydrateSession,
      processStreamEvent,
      sessionId,
      forkedFromSessionId,
      initialSession?.id,
      normalizeSessionId,
      showError,
      info,
      queueMessageToSession,
      isConnectionDegraded,
      effectiveStreamPreferences.browser,
      effectiveStreamPreferences.app,
      effectiveStreamPreferences.desktop,
      effectiveStreamPreferences.terminal,
      sessionApiConfig,
      clearLiveStream,
      clearStopLatch,
      initializeSessionFromConversation,
      effectiveModel,
      resolvedApiAgent,
      markSessionActive,
      endedSessionsMap,
      updateAwaitingUserMessageState,
      providerQuotaDialog,
      providerQuotaDialogOpen,
      promoteSketchAttachmentStreams,
    ]
  );

  return {
    handleStream,
    queueMessageToSession,
    appendQueuedMessageLocally,
  };
};
