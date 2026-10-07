import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { SessionConversation, SessionMessage, ToolExecutionRecord } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { getPublicChatAuthSessionId } from '../../../config/api';
import { getRemoteRuntime } from '../../../config/remote-runtime';
import { p1_chatTools } from '../../../generated/tool-client';
import {
  mergeSessionContext,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';
import {
  conversationToEvents,
  dedupeSessionToolExecutions,
  dedupeToolExecutions,
  ensureDate,
  insertSessionEventByTimestamp,
  logRecentChatDebug,
  sanitizeConversationUserMessages,
} from './chatDialogStateHelpers';

export type SessionHistoryPaginationState = {
  loadedMessages: number;
  loadedToolExecutions: number;
  totalMessages: number;
  totalToolExecutions: number;
  hasOlderMessages: boolean;
  hasOlderToolExecutions: boolean;
  loadingOlder: boolean;
};

type UseSessionHistoryParams = {
  agentId: string;
  workspaceId?: string | null;
  deviceId?: string | null;
  sessionId: string | null;
  resolvedAgentId: string | null | undefined;
  currentSession: SessionConversation | null;
  sessionIdRef: MutableRefObject<string | null>;
  sessionEventsRef: MutableRefObject<Record<string, Array<any>>>;
  sessionContextRef: MutableRefObject<Record<string, any>>;
  historyPaginationBySession: Record<string, SessionHistoryPaginationState>;
  setHistoryPaginationBySession: Dispatch<
    SetStateAction<Record<string, SessionHistoryPaginationState>>
  >;
  setCurrentSession: Dispatch<SetStateAction<SessionConversation | null>>;
  olderSessionHistoryPageSize: number;
};

export const defaultHistoryPaginationState = (): SessionHistoryPaginationState => ({
  loadedMessages: 0,
  loadedToolExecutions: 0,
  totalMessages: 0,
  totalToolExecutions: 0,
  hasOlderMessages: false,
  hasOlderToolExecutions: false,
  loadingOlder: false,
});

export const useSessionHistory = ({
  agentId,
  workspaceId,
  deviceId,
  sessionId,
  resolvedAgentId,
  currentSession,
  sessionIdRef,
  sessionEventsRef,
  sessionContextRef,
  historyPaginationBySession,
  setHistoryPaginationBySession,
  setCurrentSession,
  olderSessionHistoryPageSize,
}: UseSessionHistoryParams) => {
  const deriveHistoryPaginationState = useCallback(
    (
      conversation: SessionConversation,
      current?: SessionHistoryPaginationState
    ): SessionHistoryPaginationState => {
      const context = conversation.sessionContext ?? {};
      const totalMessages =
        typeof context.totalMessages === 'number' && Number.isFinite(context.totalMessages)
          ? Math.max(0, Math.trunc(context.totalMessages))
          : (conversation.messages?.length ?? 0);
      const totalToolExecutions =
        typeof context.totalToolCalls === 'number' && Number.isFinite(context.totalToolCalls)
          ? Math.max(0, Math.trunc(context.totalToolCalls))
          : (conversation.toolExecutions?.length ?? 0);
      const loadedMessages =
        typeof context.nextMessageOffset === 'number' && Number.isFinite(context.nextMessageOffset)
          ? Math.max(0, Math.trunc(context.nextMessageOffset))
          : typeof context.loadedMessageCount === 'number' &&
              Number.isFinite(context.loadedMessageCount)
            ? Math.max(0, Math.trunc(context.loadedMessageCount))
            : (conversation.messages?.length ?? 0);
      const loadedToolExecutions =
        typeof context.nextToolExecutionOffset === 'number' &&
        Number.isFinite(context.nextToolExecutionOffset)
          ? Math.max(0, Math.trunc(context.nextToolExecutionOffset))
          : typeof context.loadedToolExecutionCount === 'number' &&
              Number.isFinite(context.loadedToolExecutionCount)
            ? Math.max(0, Math.trunc(context.loadedToolExecutionCount))
            : (conversation.toolExecutions?.length ?? 0);
      const hasOlderMessages =
        typeof context.hasOlderMessages === 'boolean'
          ? context.hasOlderMessages
          : loadedMessages < totalMessages;
      const hasOlderToolExecutions =
        typeof context.hasOlderToolExecutions === 'boolean'
          ? context.hasOlderToolExecutions
          : loadedToolExecutions < totalToolExecutions;

      return {
        loadedMessages: current ? Math.max(current.loadedMessages, loadedMessages) : loadedMessages,
        loadedToolExecutions: current
          ? Math.max(current.loadedToolExecutions, loadedToolExecutions)
          : loadedToolExecutions,
        totalMessages,
        totalToolExecutions,
        hasOlderMessages:
          current && current.loadedMessages > loadedMessages && current.hasOlderMessages
            ? true
            : hasOlderMessages,
        hasOlderToolExecutions:
          current &&
          current.loadedToolExecutions > loadedToolExecutions &&
          current.hasOlderToolExecutions
            ? true
            : hasOlderToolExecutions,
        loadingOlder: current?.loadingOlder === true,
      };
    },
    []
  );

  const markOlderHistoryRequestFinished = useCallback(
    (targetSessionId: string, exhausted: { messages?: boolean; toolExecutions?: boolean } = {}) => {
      setHistoryPaginationBySession(prev => {
        const current = prev[targetSessionId] ?? defaultHistoryPaginationState();
        return {
          ...prev,
          [targetSessionId]: {
            ...current,
            hasOlderMessages: exhausted.messages ? false : current.hasOlderMessages,
            hasOlderToolExecutions: exhausted.toolExecutions
              ? false
              : current.hasOlderToolExecutions,
            loadingOlder: false,
          },
        };
      });
    },
    [setHistoryPaginationBySession]
  );

  const loadOlderHistory = useCallback(async () => {
    const targetSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
    const targetAgentId = currentSession?.agentId ?? agentId ?? resolvedAgentId ?? null;
    if (!targetSessionId || !targetAgentId) {
      return;
    }

    const currentPaging =
      historyPaginationBySession[targetSessionId] ?? defaultHistoryPaginationState();
    const shouldLoadMessages = currentPaging.hasOlderMessages;
    const shouldLoadTools = currentPaging.hasOlderToolExecutions;

    if (currentPaging.loadingOlder || (!shouldLoadMessages && !shouldLoadTools)) {
      return;
    }

    logRecentChatDebug('Loading older history', {
      sessionId: targetSessionId,
      targetAgentId,
      shouldLoadMessages,
      shouldLoadTools,
      executionAgentId: 'root-agent',
    });
    setHistoryPaginationBySession(prev => ({
      ...prev,
      [targetSessionId]: {
        ...(prev[targetSessionId] ?? defaultHistoryPaginationState()),
        loadingOlder: true,
      },
    }));

    try {
      let olderChunk: SessionConversation | undefined;
      if (getPublicChatAuthSessionId() || getRemoteRuntime().workspaceId) {
        const runtimeResult = await getRuntimeAPI().getChat(
          targetSessionId,
          targetAgentId,
          {
            includeMessages: shouldLoadMessages,
            includeToolExecutions: shouldLoadTools,
            includeFullToolData: false,
            ...(shouldLoadMessages
              ? {
                  messageLimit: olderSessionHistoryPageSize,
                  messageOffset: currentPaging.loadedMessages,
                }
              : {}),
            ...(shouldLoadTools
              ? {
                  toolExecutionLimit: olderSessionHistoryPageSize,
                  toolExecutionOffset: currentPaging.loadedToolExecutions,
                }
              : {}),
          },
          workspaceId ?? undefined,
          deviceId ?? undefined
        );
        olderChunk = (runtimeResult as { conversation?: SessionConversation | null }).conversation
          ? ((runtimeResult as { conversation?: SessionConversation | null })
              .conversation as SessionConversation)
          : undefined;
      } else {
        const result = await p1_chatTools.chat(
          {
            action: 'get',
            session_id: targetSessionId,
            agent_id: targetAgentId,
            include_messages: shouldLoadMessages,
            include_tool_executions: shouldLoadTools,
            include_full_tool_data: false,
            ...(shouldLoadMessages
              ? {
                  message_limit: olderSessionHistoryPageSize,
                  message_offset: currentPaging.loadedMessages,
                }
              : {}),
            ...(shouldLoadTools
              ? {
                  tool_execution_limit: olderSessionHistoryPageSize,
                  tool_execution_offset: currentPaging.loadedToolExecutions,
                }
              : {}),
          },
          'UI: Load older session history',
          {
            agentId: 'root-agent',
            sessionId: targetSessionId,
          }
        );
        if (!result.success) {
          markOlderHistoryRequestFinished(targetSessionId, {
            messages: shouldLoadMessages,
            toolExecutions: shouldLoadTools,
          });
          return;
        }
        olderChunk = (result.data as any)?.conversation as SessionConversation | undefined;
      }
      if (!olderChunk) {
        markOlderHistoryRequestFinished(targetSessionId, {
          messages: shouldLoadMessages,
          toolExecutions: shouldLoadTools,
        });
        return;
      }

      const storeState = useSessionConversationStore.getState();
      const existingConversation = (
        sessionIdRef.current === targetSessionId && currentSession?.id === targetSessionId
          ? currentSession
          : storeState.getConversation(targetSessionId)
      ) as SessionConversation | null;
      const baseConversation = existingConversation ?? olderChunk;

      const buildMessageKey = (message: SessionMessage): string => {
        const timestamp = ensureDate(message.timestamp).getTime();
        const toolUseId = typeof message.toolUseId === 'string' ? message.toolUseId : '';
        const content =
          typeof message.content === 'string' ? message.content : String(message.content ?? '');
        const explicitId =
          typeof (message as { id?: string }).id === 'string'
            ? ((message as { id?: string }).id as string)
            : '';
        return `${message.role}:${timestamp}:${toolUseId}:${explicitId}:${content}`;
      };
      const buildToolKey = (tool: ToolExecutionRecord): string => {
        if (typeof tool.id === 'string' && tool.id.trim().length > 0) {
          return `id:${tool.id.trim()}`;
        }
        return `${tool.toolName}:${ensureDate(tool.timestamp).getTime()}`;
      };

      const existingMessages = existingConversation?.messages ?? [];
      const seenMessageKeys = new Set(existingMessages.map(buildMessageKey));
      const olderMessages = (olderChunk.messages ?? []).filter(message => {
        const key = buildMessageKey(message);
        if (seenMessageKeys.has(key)) {
          return false;
        }
        seenMessageKeys.add(key);
        return true;
      });

      const existingTools = existingConversation?.toolExecutions ?? [];
      const seenToolKeys = new Set(existingTools.map(buildToolKey));
      const olderTools = (olderChunk.toolExecutions ?? []).filter(tool => {
        const key = buildToolKey(tool);
        if (seenToolKeys.has(key)) {
          const existing = existingTools.find(entry => buildToolKey(entry) === key);
          return Boolean(
            (tool.metadata?.employeeTask && !existing?.metadata?.employeeTask) ||
            (tool.metadata?.taskMessage && !existing?.metadata?.taskMessage)
          );
        }
        seenToolKeys.add(key);
        return true;
      });
      const exhaustedMessages = shouldLoadMessages && olderMessages.length === 0;
      const exhaustedToolExecutions = shouldLoadTools && olderTools.length === 0;

      const mergedMessages = [...olderMessages, ...existingMessages];
      const mergedTools = dedupeToolExecutions(
        [...olderTools, ...existingTools],
        baseConversation.sessionContext?.providerSettings?.chatProvider ?? 'unknown'
      );
      const mergedContext = mergeSessionContext(
        baseConversation.sessionContext,
        olderChunk.sessionContext
      ) ?? {
        ...(baseConversation.sessionContext ?? {}),
        ...(olderChunk.sessionContext ?? {}),
      };
      const mergedLastActivity =
        ensureDate(baseConversation.lastActivity).getTime() >=
        ensureDate(olderChunk.lastActivity).getTime()
          ? ensureDate(baseConversation.lastActivity)
          : ensureDate(olderChunk.lastActivity);

      const mergedConversation = sanitizeConversationUserMessages(
        dedupeSessionToolExecutions({
          ...baseConversation,
          title: baseConversation.title || olderChunk.title,
          lastActivity: mergedLastActivity,
          messages: mergedMessages,
          toolExecutions: mergedTools,
          pausedAction: null,
          sessionContext: mergedContext,
          followUpSuggestions:
            baseConversation.followUpSuggestions ?? olderChunk.followUpSuggestions,
          bugs: baseConversation.bugs ?? olderChunk.bugs,
        })
      );
      const mergedSnapshots =
        olderChunk.liveStreamSnapshots ?? baseConversation.liveStreamSnapshots;

      const existingEvents = sessionEventsRef.current[targetSessionId] ?? [];
      const olderEvents = conversationToEvents(olderChunk);
      const seenEventMessages = new Set(
        existingEvents
          .filter(event => event.kind === 'message')
          .map(event => buildMessageKey(event.message))
      );
      const seenEventTools = new Set(
        existingEvents
          .filter(event => event.kind === 'tool_snapshot')
          .map(event => buildToolKey(event.record))
      );
      let mergedEvents = existingEvents;
      olderEvents.forEach(event => {
        if (event.kind === 'message') {
          const key = buildMessageKey(event.message);
          if (seenEventMessages.has(key)) {
            return;
          }
          seenEventMessages.add(key);
          mergedEvents = insertSessionEventByTimestamp(mergedEvents, event);
          return;
        }
        if (event.kind === 'tool_snapshot') {
          const key = buildToolKey(event.record);
          if (seenEventTools.has(key)) {
            if (event.record.metadata?.employeeTask || event.record.metadata?.taskMessage) {
              mergedEvents = mergedEvents.map(existing =>
                existing.kind === 'tool_snapshot' &&
                buildToolKey(existing.record) === key &&
                ((!existing.record.metadata?.employeeTask && event.record.metadata?.employeeTask) ||
                  (!existing.record.metadata?.taskMessage && event.record.metadata?.taskMessage))
                  ? event
                  : existing
              );
            }
            return;
          }
          seenEventTools.add(key);
          mergedEvents = insertSessionEventByTimestamp(mergedEvents, event);
        }
      });
      sessionEventsRef.current[targetSessionId] = mergedEvents;

      const context = sessionContextRef.current[targetSessionId];
      if (context) {
        sessionContextRef.current[targetSessionId] = {
          ...context,
          sessionContext: mergedConversation.sessionContext,
          title: mergedConversation.title,
          liveStreamSnapshots: mergedSnapshots,
        };
      }

      storeState.updateConversation(targetSessionId, mergedConversation);
      if (sessionIdRef.current === targetSessionId) {
        setCurrentSession(prev =>
          prev && prev.id === targetSessionId ? mergedConversation : prev
        );
      }

      setHistoryPaginationBySession(prev => {
        const derived = deriveHistoryPaginationState(
          mergedConversation,
          prev[targetSessionId] ?? defaultHistoryPaginationState()
        );
        return {
          ...prev,
          [targetSessionId]: {
            ...derived,
            hasOlderMessages: exhaustedMessages ? false : derived.hasOlderMessages,
            hasOlderToolExecutions: exhaustedToolExecutions
              ? false
              : derived.hasOlderToolExecutions,
            loadingOlder: false,
          },
        };
      });
    } catch (error) {
      console.warn('⚠️ Failed to load older session history:', error);
    } finally {
      setHistoryPaginationBySession(prev => ({
        ...prev,
        [targetSessionId]: {
          ...(prev[targetSessionId] ?? defaultHistoryPaginationState()),
          loadingOlder: false,
        },
      }));
    }
  }, [
    sessionIdRef,
    sessionId,
    currentSession,
    agentId,
    resolvedAgentId,
    workspaceId,
    deviceId,
    historyPaginationBySession,
    setHistoryPaginationBySession,
    olderSessionHistoryPageSize,
    sessionEventsRef,
    sessionContextRef,
    setCurrentSession,
    deriveHistoryPaginationState,
    markOlderHistoryRequestFinished,
  ]);

  return {
    deriveHistoryPaginationState,
    loadOlderHistory,
    defaultHistoryPaginationState,
  };
};
