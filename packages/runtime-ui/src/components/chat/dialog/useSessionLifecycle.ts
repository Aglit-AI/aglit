import { useCallback, useEffect, useRef } from 'react';

import type { SessionConversation } from '@aglit-ai/types';
import { normalizeProviderInput } from '@aglit-ai/types';
import { getRuntimeAPI, type GetChatResponse } from '../../../api/runtime-api';
import { isPrivateNativeRuntimeView } from '../../../api/private-native-runtime';
import { getPublicChatAuthSessionId } from '../../../config/api';
import { getRemoteRuntime } from '../../../config/remote-runtime';
import { p1_chatTools } from '../../../generated/tool-client';
import { typedApi } from '../../../api/desktop-api';
import { sessionEventsManager } from '../../../hooks/internal/sessionEventsManager';
import { isRemoteSessionSetupRequiredReason } from '@aglit-ai/public-api-client';
import {
  areConversationsEquivalent,
  mergeSessionContext,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import {
  INITIAL_LATEST_TOOL_EXECUTION_LIMIT,
  INITIAL_SESSION_HISTORY_PAGE_SIZE,
  RECENT_TOOL_HYDRATION_FORCE_COOLDOWN_MS,
  SESSION_CONVERSATION_CACHE_TTL_MS,
  SESSION_HYDRATION_FORCE_COOLDOWN_MS,
  shouldSkipSessionHydrationFetch,
  asRecord,
  buildConversationFromEvents,
  conversationToEvents,
  dedupeSessionToolExecutions,
  dedupeToolExecutions,
  ensureDate,
  logRecentChatDebug,
  resolveAuthoritativePausedAction,
  resolveLatestAssistantFinalMessageMs,
  resolveTimestampMs,
  sanitizeConversationUserMessages,
  stripConversationSnapshots,
} from './chatDialogStateHelpers';
import { resolveRuntimeChatConversation } from './runtimeChatResponse';
import { matchesSessionConversationScope } from './sessionConversationScope';
import { getMessageIdentityKeys, isSameSessionMessage } from '../../../stores/dedupeSessionMessages';

const resolveLatestMessageMs = (
  messages: Array<{ timestamp?: unknown }> | undefined
): number | null => {
  let latest: number | null = null;
  for (const message of messages ?? []) {
    const timestampMs = resolveTimestampMs(message.timestamp);
    if (!Number.isFinite(timestampMs)) {
      continue;
    }
    if (latest === null || timestampMs > latest) {
      latest = timestampMs;
    }
  }
  return latest;
};

const defaultHistoryPaginationState = () => ({
  loadedMessages: 0,
  loadedToolExecutions: 0,
  totalMessages: 0,
  totalToolExecutions: 0,
  hasOlderMessages: false,
  hasOlderToolExecutions: false,
  loadingOlder: false,
});

type UseSessionLifecycleParams = any;

const buildHydrationEventKey = (event: any): string => {
  if (event?.kind === 'message' && event.message) {
    const message = event.message as {
      id?: string;
      role?: string;
      content?: string;
      messageType?: string;
      clientMessageId?: string;
      toolUseId?: string;
      timestamp?: unknown;
    };
    const timestamp = resolveTimestampMs(message.timestamp);
    return [
      'message',
      message.id ?? '',
      message.clientMessageId ?? '',
      message.role ?? '',
      message.messageType ?? '',
      message.toolUseId ?? '',
      Number.isFinite(timestamp) ? timestamp : '',
      typeof message.content === 'string' ? message.content.trim() : '',
    ].join(':');
  }
  if (event?.kind === 'tool_snapshot' && event.record) {
    const record = event.record as { id?: string; toolName?: string; timestamp?: unknown };
    const timestamp = resolveTimestampMs(record.timestamp);
    return [
      'tool',
      record.id ?? '',
      record.toolName ?? '',
      Number.isFinite(timestamp) ? timestamp : '',
    ].join(':');
  }
  const timestamp = resolveTimestampMs(event?.timestamp);
  return [
    event?.kind ?? event?.type ?? 'event',
    Number.isFinite(timestamp) ? timestamp : '',
    JSON.stringify(event ?? null),
  ].join(':');
};

const mergeHydrationEvents = (existingEvents: any[], incomingEvents: any[]): any[] => {
  if (existingEvents.length === 0) {
    return incomingEvents;
  }
  if (incomingEvents.length === 0) {
    return existingEvents;
  }
  const seen = new Set(incomingEvents.map(buildHydrationEventKey));
  const incomingMessageIds = new Set<string>();
  const incomingMessagesByTime = new Map<number, Array<any>>();
  for (const event of incomingEvents) {
    if (event?.kind !== 'message') continue;
    for (const key of getMessageIdentityKeys(event.message))
      incomingMessageIds.add(`${event.message.role}:${key}`);
    const time = resolveTimestampMs(event.message.timestamp);
    const messages = incomingMessagesByTime.get(time) ?? [];
    messages.push(event.message);
    incomingMessagesByTime.set(time, messages);
  }
  const missingExistingEvents = existingEvents.filter(event => {
    if (event?.kind === 'message') {
      if (getMessageIdentityKeys(event.message).some(key =>
        incomingMessageIds.has(`${event.message.role}:${key}`)
      )) return false;
      const candidates = incomingMessagesByTime.get(resolveTimestampMs(event.message.timestamp)) ?? [];
      if (candidates.some(message => isSameSessionMessage(event.message, message))) return false;
    }
    const key = buildHydrationEventKey(event);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
  if (missingExistingEvents.length === 0) {
    return incomingEvents;
  }
  return [...incomingEvents, ...missingExistingEvents].sort((left, right) => {
    const leftTimestamp = resolveTimestampMs(left?.timestamp);
    const rightTimestamp = resolveTimestampMs(right?.timestamp);
    if (Number.isFinite(leftTimestamp) && Number.isFinite(rightTimestamp)) {
      return leftTimestamp - rightTimestamp;
    }
    return buildHydrationEventKey(left).localeCompare(buildHydrationEventKey(right));
  });
};

export const useSessionLifecycle = (params: UseSessionLifecycleParams) => {
  const {
    agentId,
    deviceId,
    sessionId,
    currentSession,
    resolvedAgent,
    sessionApiConfig,
    normalizeSessionId,
    normalizedSessionContext,
    setSessionId,
    setCurrentSession,
    setStreamingOutput,
    syntheticFillerTextRef,
    streamingBufferRef,
    sessionIdRef,
    sessionEventsRef,
    sessionContextRef,
    pendingClientMessagesRef,
    awaitingUserMessageRef,
    hiddenUntilUserMessageRef,
    processedEventCursorsRef,
    liveProcessedEventBufferRef,
    lastLiveEventSignatureRef,
    hydratedSessionsRef,
    hydrationCompletedAtRef,
    hydrationInflightRef,
    hydrationRetryAttemptsRef,
    recentToolHydratedSessionsRef,
    recentToolHydrationCompletedAtRef,
    recentToolHydrationInflightRef,
    hydrateSessionLiveStreams,
    applySnapshotsToLiveStreamStore,
    rebuildConversationFromEvents,
    appendPendingMessages,
    deriveHistoryPaginationState,
    setHistoryPaginationBySession,
    setHydratingSession,
    initialSession,
    setLoading,
    markSessionActive,
    updateAwaitingUserMessageState,
    windowed,
  } = params as any;
  const primedRuntimeHistorySessionsRef = useRef<Set<string>>(new Set());
  const pendingTerminalHydrationsRef = useRef<Set<string>>(new Set());
  useEffect(() => () => {
    pendingTerminalHydrationsRef.current.clear();
  }, [agentId, deviceId]);
  const currentSessionRef = useRef<SessionConversation | null>(currentSession);
  currentSessionRef.current = currentSession;

  const initializeSessionFromConversation = useCallback(
    (conversation: SessionConversation, options?: { fromServer?: boolean }) => {
      const normalized = sanitizeConversationUserMessages(
        dedupeSessionToolExecutions(conversation)
      );
      if (!matchesSessionConversationScope(normalized, deviceId, agentId)) {
        // Employee switches can briefly retain an older snapshot. Reject it before
        // mutating history without throwing out of a React effect and crashing the app.
        return;
      }
      const normalizedSnapshots = normalized.liveStreamSnapshots ?? undefined;

      sessionContextRef.current[normalized.id] = {
        sessionId: normalized.id,
        agentId: normalized.agentId,
        agentName: normalized.agentName,
        sessionPath: normalized.sessionPath,
        startTime: normalized.startTime,
        sessionContext: normalized.sessionContext,
        title: normalized.title,
        liveStreamSnapshots: normalizedSnapshots,
      };
      if (typeof normalized.sessionContext?.awaitingUserMessage === 'boolean') {
        awaitingUserMessageRef.current[normalized.id] =
          normalized.sessionContext.awaitingUserMessage;
        if (
          normalized.sessionContext.awaitingUserMessage &&
          sessionIdRef.current === normalized.id
        ) {
          setLoading(false);
        }
      }
      if (typeof normalized.sessionContext?.hiddenUntilUserMessage === 'boolean') {
        hiddenUntilUserMessageRef.current[normalized.id] =
          normalized.sessionContext.hiddenUntilUserMessage;
      }
      const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
      if (normalized.id === activeSessionId) {
        updateAwaitingUserMessageState(normalized.id);
      }
      const events = conversationToEvents(normalized);
      const existingEvents = sessionEventsRef.current[normalized.id] ?? [];
      sessionEventsRef.current[normalized.id] = options?.fromServer
        ? mergeHydrationEvents(existingEvents, events)
        : events;
      // Only append and consume pending messages when data comes from server.
      // Local initialization (handleStream) already includes the user message in
      // the conversation, so appending would mark it as consumed prematurely.
      // This prevents messages from disappearing when server hydration races with
      // the local optimistic update.

      // Check for pending messages BEFORE appending so we know if we need to rebuild
      const hadPendingMessages =
        options?.fromServer && (pendingClientMessagesRef.current[normalized.id]?.length ?? 0) > 0;

      if (options?.fromServer) {
        appendPendingMessages(normalized.id);
      }

      // Determine which data to use for state updates:
      // - If pending messages were appended (fromServer with pending), rebuild from events to include them
      // - Otherwise, use normalized data directly (avoids redundant conversion)
      let conversationForState = normalized;
      if (hadPendingMessages) {
        // Pending messages were added to events - rebuild to include them
        const context = sessionContextRef.current[normalized.id];
        if (context) {
          const rebuiltEvents = sessionEventsRef.current[normalized.id] ?? [];
          conversationForState = buildConversationFromEvents(context, rebuiltEvents);
        }
      }
      conversationForState = stripConversationSnapshots(conversationForState);
      if (deviceId) {
        conversationForState = {
          ...conversationForState,
          sessionContext: {
            ...conversationForState.sessionContext,
            deviceId,
          },
        };
      }

      // Always sync to cross-window store for overlay windows
      // This ensures conversation data is available even when switching modes
      useSessionConversationStore
        .getState()
        .updateConversation(normalized.id, conversationForState);
      conversationForState =
        useSessionConversationStore
          .getState()
          .getConversation(normalized.id, deviceId ? { deviceId, agentId } : undefined) ??
        conversationForState;

      const authoritativeActivity = useSessionStreamingStore
        .getState()
        .getActivityState(normalized.id);
      if (
        options?.fromServer &&
        sessionIdRef.current === normalized.id &&
        !authoritativeActivity.isRunActive
      ) {
        setLoading(false);
        setStreamingOutput('');
        syntheticFillerTextRef.current = null;
        streamingBufferRef.current = '';
      }

      // Only update local state if this is the currently active session in this controller
      if (sessionIdRef.current === normalized.id) {
        setCurrentSession((prev: any) => {
          if (prev && areConversationsEquivalent(prev, conversationForState)) {
            return prev;
          }
          if (!prev || prev.id !== normalized.id) {
            return conversationForState;
          }
          const prevCount = prev.messages?.length ?? 0;
          const nextCount = conversationForState.messages?.length ?? 0;
          if (options?.fromServer && prevCount > 0 && nextCount === 0) {
            return prev;
          }
          if (options?.fromServer && prevCount > nextCount) {
            const prevLastMs = resolveLatestMessageMs(prev.messages ?? []);
            const nextLastMs = resolveLatestMessageMs(conversationForState.messages ?? []);
            if (nextLastMs !== null && (prevLastMs === null || nextLastMs > prevLastMs)) {
              return conversationForState;
            }
            const nextFinalMessageMs = resolveLatestAssistantFinalMessageMs(
              conversationForState.messages ?? []
            );
            if (nextFinalMessageMs !== null) {
              const prevHasTrailingThoughtAfterFinal = (prev.messages ?? []).some(
                (message: any) => {
                  if (!message || message.role !== 'assistant') {
                    return false;
                  }
                  const metadata = asRecord(message.metadata);
                  const metadataMessageType =
                    typeof metadata?.messageType === 'string'
                      ? metadata.messageType.trim().toLowerCase()
                      : '';
                  const isThoughtMessage =
                    message.messageType === 'thought' ||
                    metadataMessageType === 'thought' ||
                    metadata?.isReasoning === true;
                  if (!isThoughtMessage) {
                    return false;
                  }
                  const timestampMs = resolveTimestampMs(message.timestamp);
                  return Number.isFinite(timestampMs) && timestampMs > nextFinalMessageMs;
                }
              );
              if (prevHasTrailingThoughtAfterFinal) {
                return conversationForState;
              }
            }
            return prev;
          }
          return conversationForState;
        });
      }

      // Pending approvals are recovered from tool execution records.

      // Align processed cursor to the live session event cursor so hydration snapshots
      // do not replay historical events (which can re-open stale approval dialogs).
      processedEventCursorsRef.current[normalized.id] = Math.min(
        processedEventCursorsRef.current[normalized.id] ?? 0,
        Math.max(0, Math.trunc(sessionEventsManager.getEventCursor(normalized.id)))
      );
      delete liveProcessedEventBufferRef.current[normalized.id];
      delete lastLiveEventSignatureRef.current[normalized.id];
      applySnapshotsToLiveStreamStore(normalized.id, normalized.agentId, normalizedSnapshots, {
        assumeFinalized: true,
      });
      if (normalizedSnapshots && sessionContextRef.current[normalized.id]) {
        sessionContextRef.current[normalized.id] = {
          ...sessionContextRef.current[normalized.id],
          liveStreamSnapshots: undefined,
        };
      }
    },
    [
      appendPendingMessages,
      rebuildConversationFromEvents,
      applySnapshotsToLiveStreamStore,
      currentSession?.id,
      sessionId,
      updateAwaitingUserMessageState,
      windowed,
      deviceId,
      agentId,
    ]
  );

  const shouldUseRuntimeChatHistory = useCallback((): boolean => {
    if (sessionApiConfig) {
      return true;
    }
    return Boolean(getPublicChatAuthSessionId() || getRemoteRuntime().enabled || deviceId);
  }, [sessionApiConfig, deviceId]);
  const hydrateRecentToolWindow = useCallback(
    async (targetSessionId: string, targetAgentId: string, { force }: { force?: boolean } = {}) => {
      if (!targetSessionId || !targetAgentId) {
        return;
      }
      const storeState = useSessionConversationStore.getState();
      const activeCurrentSession = currentSessionRef.current;
      const existingConversation = (
        sessionIdRef.current === targetSessionId && activeCurrentSession?.id === targetSessionId
          ? activeCurrentSession
          : storeState.getConversation(
              targetSessionId,
              deviceId ? { deviceId, agentId } : undefined
            )
      ) as SessionConversation | null;
      if (
        force &&
        existingConversation &&
        Date.now() - (recentToolHydrationCompletedAtRef.current[targetSessionId] ?? 0) <
          RECENT_TOOL_HYDRATION_FORCE_COOLDOWN_MS
      ) {
        return;
      }
      if (!force && recentToolHydratedSessionsRef.current.has(targetSessionId)) {
        return;
      }
      if (recentToolHydrationInflightRef.current[targetSessionId]) {
        return;
      }

      recentToolHydrationInflightRef.current[targetSessionId] = true;
      try {
        logRecentChatDebug('hydrating recent tool history', {
          targetSessionId,
          targetAgentId,
          force: force === true,
        });
        const useRuntimeChatHistory = shouldUseRuntimeChatHistory();
        const toolResult = useRuntimeChatHistory
          ? await getRuntimeAPI().getChat(
              targetSessionId,
              targetAgentId,
              {
                includeMessages: false,
                includeToolExecutions: true,
                includeFullToolData: false,
                toolExecutionLimit: INITIAL_LATEST_TOOL_EXECUTION_LIMIT,
                toolExecutionOffset: 0,
              },
              deviceId ?? undefined
            )
          : await p1_chatTools.chat(
              {
                action: 'get',
                session_id: targetSessionId,
                agent_id: targetAgentId,
                include_messages: false,
                include_tool_executions: true,
                include_full_tool_data: false,
                tool_execution_limit: INITIAL_LATEST_TOOL_EXECUTION_LIMIT,
                tool_execution_offset: 0,
              },
              'UI: Hydrate recent tool history',
              {
                agentId: 'root-agent',
                sessionId: targetSessionId,
              }
            );
        if (
          (useRuntimeChatHistory && (toolResult as any)?.success === false) ||
          (!useRuntimeChatHistory && (!(toolResult as any)?.success || !(toolResult as any)?.data))
        ) {
          return;
        }

        const toolChunk = useRuntimeChatHistory
          ? resolveRuntimeChatConversation(toolResult as GetChatResponse)
          : (((toolResult as any)?.data?.conversation as SessionConversation | undefined) ??
            undefined);
        if (!toolChunk) {
          return;
        }
        logRecentChatDebug('received recent tool history', {
          targetSessionId,
          toolExecutions: toolChunk.toolExecutions?.length ?? 0,
          loadedToolExecutions: toolChunk.sessionContext?.loadedToolExecutionCount,
          totalToolExecutions: toolChunk.sessionContext?.totalToolCalls,
          hasOlderToolExecutions: toolChunk.sessionContext?.hasOlderToolExecutions,
        });

        recentToolHydratedSessionsRef.current.add(targetSessionId);
        recentToolHydrationCompletedAtRef.current[targetSessionId] = Date.now();

        const baseConversation = existingConversation ?? toolChunk;

        const mergedTools = dedupeToolExecutions(
          [...(existingConversation?.toolExecutions ?? []), ...(toolChunk.toolExecutions ?? [])],
          baseConversation.sessionContext?.providerSettings?.chatProvider ?? 'unknown'
        );
        const mergedContext = mergeSessionContext(
          baseConversation.sessionContext,
          toolChunk.sessionContext
        ) ?? {
          ...(baseConversation.sessionContext ?? {}),
          ...(toolChunk.sessionContext ?? {}),
        };
        const mergedLastActivity =
          ensureDate(baseConversation.lastActivity).getTime() >=
          ensureDate(toolChunk.lastActivity).getTime()
            ? ensureDate(baseConversation.lastActivity)
            : ensureDate(toolChunk.lastActivity);

        const mergedConversation = sanitizeConversationUserMessages(
          dedupeSessionToolExecutions({
            ...baseConversation,
            title: baseConversation.title || toolChunk.title,
            lastActivity: mergedLastActivity,
            messages:
              (existingConversation?.messages?.length ?? 0) > 0
                ? existingConversation!.messages
                : (baseConversation.messages ?? []),
            toolExecutions: mergedTools,
            // Chat history is the authoritative approval snapshot. In particular, an explicit
            // null must invalidate an older sessionStorage approval after refresh.
            pausedAction: resolveAuthoritativePausedAction(toolChunk),
            sessionContext: mergedContext,
            followUpSuggestions:
              baseConversation.followUpSuggestions ?? toolChunk.followUpSuggestions,
            bugs: baseConversation.bugs ?? toolChunk.bugs,
          })
        );
        const mergedSnapshots =
          toolChunk.liveStreamSnapshots ?? baseConversation.liveStreamSnapshots;
        if (mergedSnapshots && sessionContextRef.current[targetSessionId]) {
          sessionContextRef.current[targetSessionId] = {
            ...sessionContextRef.current[targetSessionId],
            liveStreamSnapshots: mergedSnapshots,
          };
        }

        storeState.updateConversation(targetSessionId, mergedConversation);
        if (sessionIdRef.current === targetSessionId) {
          setCurrentSession((prev: any) => {
            if (!prev || prev.id !== targetSessionId) {
              return prev;
            }
            return areConversationsEquivalent(prev, mergedConversation) ? prev : mergedConversation;
          });
        }

        setHistoryPaginationBySession((prev: any) => ({
          ...prev,
          [targetSessionId]: deriveHistoryPaginationState(
            mergedConversation,
            prev[targetSessionId] ?? defaultHistoryPaginationState()
          ),
        }));
      } catch (error) {
        console.warn('⚠️ Failed to hydrate recent tool history:', error);
      } finally {
        recentToolHydrationInflightRef.current[targetSessionId] = false;
      }
    },
    // Hydration writes a fresh currentSession object. Reading it through a ref keeps this callback
    // stable so the open-hydration effect cannot recursively re-enter cached initialization.
    [deriveHistoryPaginationState]
  );

  const hydrateSession = useCallback(
    async (
      targetSessionId: string,
      { force, terminal }: { force?: boolean; terminal?: boolean } = {}
    ) => {
      if (!targetSessionId) {
        return;
      }
      const useRuntimeChatHistory = shouldUseRuntimeChatHistory();
      const shouldHydrateToolsInBackground = false;

      const conversationStore = useSessionConversationStore.getState();
      const existingConversation = conversationStore.getConversation(
        targetSessionId,
        deviceId ? { deviceId, agentId } : undefined
      );
      const cachedMessageCount = existingConversation?.messages?.length ?? 0;
      const lastStoreHydratedAt = conversationStore.hydratedAtBySessionId[targetSessionId] ?? 0;
      const targetAgentId =
        existingConversation?.agentId ||
        currentSession?.agentId ||
        initialSession?.agentId ||
        sessionContextRef.current[targetSessionId]?.agentId ||
        resolvedAgent?.id ||
        agentId;
      if (!targetAgentId) {
        return;
      }
      const terminalHydrationKey = JSON.stringify([deviceId ?? null, targetAgentId, targetSessionId]);
      if (terminal && hydrationInflightRef.current[targetSessionId]) {
        // A terminal event invalidates the snapshot already being read. Retain one
        // trailing read rather than dropping the persisted answer with that event.
        pendingTerminalHydrationsRef.current.add(terminalHydrationKey);
        return;
      }

      const matchingInitialSession =
        initialSession?.id === targetSessionId &&
        (initialSession.messages?.length ?? 0) > 0 &&
        matchesSessionConversationScope(initialSession, deviceId, agentId)
          ? initialSession
          : null;
      if (!force && !terminal && matchingInitialSession && !hydratedSessionsRef.current.has(targetSessionId)) {
        // RemoteChatPage already owns the concrete route preload. Adopt that bounded message
        // window synchronously instead of fetching the same offset again when ChatDialog mounts.
        hydratedSessionsRef.current.add(targetSessionId);
        hydrationCompletedAtRef.current[targetSessionId] = Date.now();
        initializeSessionFromConversation(matchingInitialSession, { fromServer: true });
        useSessionConversationStore
          .getState()
          .markConversationHydrated(targetSessionId, Date.now());
        if ((matchingInitialSession.toolExecutions?.length ?? 0) > 0) {
          recentToolHydratedSessionsRef.current.add(targetSessionId);
          recentToolHydrationCompletedAtRef.current[targetSessionId] = Date.now();
        } else {
          void hydrateRecentToolWindow(targetSessionId, targetAgentId);
        }
        return;
      }
      if (cachedMessageCount > 0 && existingConversation) {
        initializeSessionFromConversation(existingConversation, { fromServer: false });
        if (
          !force &&
          shouldSkipSessionHydrationFetch({
            cachedMessageCount,
            lastHydratedAt: lastStoreHydratedAt || hydrationCompletedAtRef.current[targetSessionId],
          })
        ) {
          return;
        }
      }
      const lastCompletedAt =
        hydrationCompletedAtRef.current[targetSessionId] ?? lastStoreHydratedAt ?? 0;
      // Empty new chats hydrate with zero messages. That used to skip the cache
      // TTL and refetch on every ChatDialog render, flooding getChat.
      if (
        !force &&
        hydratedSessionsRef.current.has(targetSessionId) &&
        lastCompletedAt > 0 &&
        Date.now() - lastCompletedAt < SESSION_CONVERSATION_CACHE_TTL_MS
      ) {
        return;
      }
      if (
        force && !terminal &&
        lastCompletedAt > 0 &&
        Date.now() - lastCompletedAt < SESSION_HYDRATION_FORCE_COOLDOWN_MS
      ) {
        return;
      }

      // A local cache is only a paint hint. After the TTL expires, refetch even if this
      // dialog instance already adopted that cache, or the transcript stays frozen.

      // Skip if request is already inflight to prevent duplicate concurrent requests
      if (hydrationInflightRef.current[targetSessionId]) {
        return;
      }

      // Note: No delay on initial load - only retry delay for 404 cases

      // Mark as inflight
      hydrationInflightRef.current[targetSessionId] = true;
      if (cachedMessageCount === 0) {
        setHydratingSession(true);
      }
      // Note: Don't activate stop latch here. Historical sessions don't need a stop button,
      // and active sessions will get stopAvailable=true from isChatActive or SSE state.
      // Calling activateStopLatch() here caused a momentary flash of the stop button when
      logRecentChatDebug('hydrating session history', {
        sessionId: targetSessionId,
        targetAgentId,
        includeMessages: true,
        includeToolExecutions: !shouldHydrateToolsInBackground,
        force: force === true,
        executionAgentId: 'root-agent',
      });
      // reopening any session (including historical ones).

      try {
        if (
          useRuntimeChatHistory &&
          !primedRuntimeHistorySessionsRef.current.has(targetSessionId)
        ) {
          try {
            await getRuntimeAPI().checkAuth(targetSessionId);
            primedRuntimeHistorySessionsRef.current.add(targetSessionId);
          } catch (error) {
            console.warn('⚠️ Failed to prime runtime chat history auth:', error);
          }
        }
        const result = useRuntimeChatHistory
          ? await getRuntimeAPI().getChat(
              targetSessionId,
              targetAgentId,
              {
                includeMessages: true,
                includeToolExecutions: !shouldHydrateToolsInBackground,
                includeFullToolData: false,
                messageLimit: INITIAL_SESSION_HISTORY_PAGE_SIZE,
                messageOffset: 0,
                ...(!shouldHydrateToolsInBackground
                  ? {
                      toolExecutionLimit: INITIAL_LATEST_TOOL_EXECUTION_LIMIT,
                      toolExecutionOffset: 0,
                    }
                  : {}),
              },
              deviceId ?? undefined
            )
          : await p1_chatTools.chat(
              {
                action: 'get',
                session_id: targetSessionId,
                agent_id: targetAgentId,
                include_messages: true,
                include_tool_executions: !shouldHydrateToolsInBackground,
                include_full_tool_data: false,
                message_limit: INITIAL_SESSION_HISTORY_PAGE_SIZE,
                message_offset: 0,
                ...(!shouldHydrateToolsInBackground
                  ? {
                      tool_execution_limit: INITIAL_LATEST_TOOL_EXECUTION_LIMIT,
                      tool_execution_offset: 0,
                    }
                  : {}),
              },
              'UI: Hydrate session history',
              {
                agentId: 'root-agent',
                sessionId: targetSessionId,
              }
            );
        const conversation = useRuntimeChatHistory
          ? resolveRuntimeChatConversation(result as GetChatResponse)
          : ((result as any)?.data?.conversation as SessionConversation | undefined);
        const requestSucceeded = useRuntimeChatHistory
          ? (result as any)?.success !== false && Boolean(conversation)
          : Boolean((result as any)?.success && (result as any)?.data);

        if (requestSucceeded) {
          if (conversation) {
            logRecentChatDebug('received session history', {
              sessionId: targetSessionId,
              messageCount: conversation.messages?.length ?? 0,
              toolExecutionCount: conversation.toolExecutions?.length ?? 0,
              loadedMessages: conversation.sessionContext?.loadedMessageCount,
              totalMessages: conversation.sessionContext?.totalMessages,
              hasOlderMessages: conversation.sessionContext?.hasOlderMessages,
              loadedToolExecutions: conversation.sessionContext?.loadedToolExecutionCount,
              totalToolExecutions: conversation.sessionContext?.totalToolCalls,
              hasOlderToolExecutions: conversation.sessionContext?.hasOlderToolExecutions,
            });
            hydratedSessionsRef.current.add(targetSessionId);
            hydrationRetryAttemptsRef.current[targetSessionId] = 0;
            hydrationCompletedAtRef.current[targetSessionId] = Date.now();
            initializeSessionFromConversation(conversation, { fromServer: true });
            useSessionConversationStore
              .getState()
              .markConversationHydrated(targetSessionId, Date.now());
            setHistoryPaginationBySession((prev: any) => ({
              ...prev,
              [targetSessionId]: deriveHistoryPaginationState(
                conversation,
                prev[targetSessionId] ?? defaultHistoryPaginationState()
              ),
            }));
            const streamsAgentId = conversation.agentId ?? targetAgentId;
            if (streamsAgentId) {
              void hydrateSessionLiveStreams(streamsAgentId, targetSessionId);
            }
            if ((conversation.toolExecutions?.length ?? 0) > 0) {
              recentToolHydratedSessionsRef.current.add(targetSessionId);
              recentToolHydrationCompletedAtRef.current[targetSessionId] = Date.now();
            } else if (streamsAgentId) {
              void hydrateRecentToolWindow(targetSessionId, streamsAgentId);
            }
          } else {
            const resultRecord = useRuntimeChatHistory
              ? ((result as unknown as Record<string, unknown>) ?? {})
              : (((result as any)?.data as Record<string, unknown>) ?? {});
            logRecentChatDebug('hydrate returned success without conversation payload', {
              sessionId: targetSessionId,
              resultKeys: Object.keys(resultRecord),
            });
            hydratedSessionsRef.current.add(targetSessionId);
            hydrationRetryAttemptsRef.current[targetSessionId] = 0;
            hydrationCompletedAtRef.current[targetSessionId] = Date.now();
            useSessionConversationStore
              .getState()
              .markConversationHydrated(targetSessionId, Date.now());
          }
        } else {
          logRecentChatDebug('hydrate returned no data', {
            sessionId: targetSessionId,
            success: (result as any)?.success ?? null,
            hasData: useRuntimeChatHistory ? Boolean(conversation) : Boolean((result as any)?.data),
            error: (result as any)?.error ?? null,
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('404') || message.includes('not found')) {
          // Session not yet persisted; allow future attempts
          hydratedSessionsRef.current.delete(targetSessionId);
          recentToolHydratedSessionsRef.current.delete(targetSessionId);
          const currentAttempts = hydrationRetryAttemptsRef.current[targetSessionId] ?? 0;
          if (currentAttempts < 10) {
            hydrationRetryAttemptsRef.current[targetSessionId] = currentAttempts + 1;
            const retryDelay = Math.min(4000, 600 * (currentAttempts + 1));
            setTimeout(() => {
              void hydrateSession(targetSessionId, { force: true });
            }, retryDelay);
          }
          return;
        }

        // Handle 502/500 errors - don't retry tunnel errors, just wait for next poll
        const is5xxError =
          message.includes('502') || message.includes('500') || message.includes('Bad Gateway');
        if (is5xxError) {
          hydratedSessionsRef.current.delete(targetSessionId);
          hydrationRetryAttemptsRef.current[targetSessionId] = 0;
          return;
        }

        console.warn('⚠️ Failed to hydrate session history:', error);
      } finally {
        // Always clear inflight flag when request completes
        hydrationInflightRef.current[targetSessionId] = false;
        const anyHydrating = Object.values(hydrationInflightRef.current).some(Boolean);
        setHydratingSession(anyHydrating);
        if (pendingTerminalHydrationsRef.current.delete(terminalHydrationKey)) {
          void hydrateSession(targetSessionId, { force: true, terminal: true });
        }
      }
    },
    [
      agentId,
      deviceId,
      currentSession?.agentId,
      deriveHistoryPaginationState,
      hydrateRecentToolWindow,
      hydrateSessionLiveStreams,
      initialSession,
      initialSession?.agentId,
      initializeSessionFromConversation,
      resolvedAgent?.id,
      shouldUseRuntimeChatHistory,
    ]
  );
  const syncSessionId = useCallback(
    (nextSessionId: string) => {
      const trimmed = normalizeSessionId(nextSessionId);
      if (!trimmed) {
        return;
      }

      const currentKnownId = sessionIdRef.current ?? sessionId ?? null;
      if (currentKnownId === trimmed) {
        return;
      }

      sessionIdRef.current = trimmed;
      setSessionId(trimmed);
      if (currentSession?.id && normalizeSessionId(currentSession.id) !== trimmed) {
        setCurrentSession(null);
        setStreamingOutput('');
        syntheticFillerTextRef.current = null;
        streamingBufferRef.current = '';
      }

      const targetAgentId = currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
      if (targetAgentId && !sessionEventsManager.isSubscribed(trimmed)) {
        sessionEventsManager.subscribeToSession(trimmed, targetAgentId).catch(error => {
          console.warn('[ChatDialogController] Failed to subscribe after voice session_created', {
            trimmed,
            targetAgentId,
            error,
          });
        });
      }

      void hydrateSession(trimmed, { force: true });
      if (targetAgentId) {
        void hydrateSessionLiveStreams(targetAgentId, trimmed, { force: false });
      }
    },
    [
      agentId,
      currentSession?.agentId,
      hydrateSession,
      hydrateSessionLiveStreams,
      normalizeSessionId,
      resolvedAgent?.id,
      sessionId,
      windowed,
    ]
  );

  // Ensure a chat session exists before starting voice mode.
  const ensureSessionForVoice = useCallback(async (): Promise<string | null> => {
    const existing =
      normalizeSessionId(sessionIdRef.current) ??
      normalizeSessionId(sessionId) ??
      normalizeSessionId(currentSession?.id) ??
      normalizeSessionId(initialSession?.id) ??
      null;
    if (existing) {
      const shouldAdopt = sessionIdRef.current !== existing || !sessionId;
      if (shouldAdopt) {
        sessionIdRef.current = existing;
        if (!sessionId) {
          setSessionId(existing);
        }
        const targetAgentId = currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
        if (targetAgentId && !sessionEventsManager.isSubscribed(existing)) {
          sessionEventsManager.subscribeToSession(existing, targetAgentId).catch(error => {
            console.warn('[ensureSessionForVoice] Failed to subscribe to existing session', {
              trimmedExisting: existing,
              targetAgentId,
              error,
            });
          });
        }
        void hydrateSession(existing, { force: true });
        if (targetAgentId) {
          void hydrateSessionLiveStreams(targetAgentId, existing, { force: false });
        }
      }
      return existing;
    }
    if (!agentId) {
      return null;
    }

    try {
      const isRemoteChat = !!sessionApiConfig?.buildInitSessionPath;
      let init: { success?: boolean; sessionId?: string; prewarmed?: boolean };

      if (isPrivateNativeRuntimeView()) {
        init = await getRuntimeAPI().initSession({
          agentId,
          ...(normalizedSessionContext ? { context: normalizedSessionContext } : {}),
          userInitiated: true,
          focus: false,
        });
      } else if (isRemoteChat) {
        const sessionProvider =
          normalizeProviderInput(resolvedAgent?.providerSettings?.chatProvider) ?? 'claude';
        const sessionModel = resolvedAgent?.providerSettings?.chatModel;
        const initPath = sessionApiConfig?.buildInitSessionPath?.(agentId, sessionProvider);
        if (!initPath) {
          return null;
        }
        init = await typedApi.call<{ success?: boolean; sessionId?: string; prewarmed?: boolean }>({
          method: 'POST',
          path: initPath,
          body: {
            agentId,
            provider: sessionProvider,
            ...(sessionModel ? { model: sessionModel } : {}),
            ...(normalizedSessionContext ? { context: normalizedSessionContext } : {}),
            userInitiated: true,
            remotelyInitiated: true,
          },
        });
      } else {
        init = await typedApi.post(
          '/sessions/init',
          normalizedSessionContext
            ? { agentId, context: normalizedSessionContext, userInitiated: true }
            : { agentId, userInitiated: true }
        );
      }

      const newSessionId =
        init && typeof init.sessionId === 'string' && init.sessionId.trim().length > 0
          ? init.sessionId.trim()
          : null;

      if (!newSessionId) {
        console.error('❌ [ensureSessionForVoice] Session init failed:', init);
        return null;
      }

      sessionIdRef.current = newSessionId;
      setSessionId(newSessionId);

      // Register prewarmed sessions without forcing streaming.
      // Streaming/loading should only start once we see real message/tool activity.
      markSessionActive(newSessionId, {
        agentId,
        agentName: resolvedAgent?.name ?? agentId,
        title: resolvedAgent?.name || agentId,
        provider:
          normalizeProviderInput(resolvedAgent?.providerSettings?.chatProvider) ?? undefined,
        lastActivity: Date.now(),
        isStreaming: false,
        prewarm: init?.prewarmed === true,
      });

      // Clear any stale cached conversation data for this session ID
      // (warm sessions may reuse IDs, so the store might have old data)
      useSessionConversationStore.getState().clearConversation(newSessionId);

      const baseSession: SessionConversation = {
        id: newSessionId,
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
          ...(deviceId ? { deviceId } : {}),
          providerSettings: {
            chatProvider:
              normalizeProviderInput(resolvedAgent?.providerSettings?.chatProvider) ?? undefined,
            chatModel: resolvedAgent?.providerSettings?.chatModel ?? undefined,
            visionProvider: resolvedAgent?.providerSettings?.visionProvider ?? undefined,
            visionModel: resolvedAgent?.providerSettings?.visionModel ?? undefined,
          },
        },
      };

      initializeSessionFromConversation(baseSession);

      // Subscribe and hydrate streams for the new session
      if (!sessionEventsManager.isSubscribed(newSessionId)) {
        sessionEventsManager.subscribeToSession(newSessionId, agentId).catch(error => {
          console.warn('[ensureSessionForVoice] Failed to subscribe to session events', {
            newSessionId,
            agentId,
            error,
          });
        });
      }
      void hydrateSession(newSessionId, { force: true });
      void hydrateSessionLiveStreams(agentId, newSessionId, { force: false });

      return newSessionId;
    } catch (error) {
      const reason = (error as any)?.body?.reason ?? (error as any)?.reason ?? null;
      if (isRemoteSessionSetupRequiredReason(reason)) {
        console.warn(
          '[ensureSessionForVoice] Remote session setup required (pending 2FA or binding not complete); auth event dispatched by lower layers. Voice start will be skipped while 2FA form is shown.'
        );
        return null;
      }
      console.error('❌ [ensureSessionForVoice] Failed to init session for voice mode:', error);
      return null;
    }
  }, [
    agentId,
    currentSession?.id,
    hydrateSessionLiveStreams,
    initialSession?.id,
    normalizedSessionContext,
    deviceId,
    resolvedAgent?.name,
    resolvedAgent?.providerSettings?.chatModel,
    resolvedAgent?.providerSettings?.chatProvider,
    resolvedAgent?.providerSettings?.visionModel,
    resolvedAgent?.providerSettings?.visionProvider,
    sessionApiConfig?.buildInitSessionPath,
    sessionId,
    windowed,
  ]);

  return {
    initializeSessionFromConversation,
    hydrateRecentToolWindow,
    hydrateSession,
    syncSessionId,
    ensureSessionForVoice,
  };
};
