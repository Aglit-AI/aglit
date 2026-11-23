import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type {
  JsonValue,
  SessionConversation,
  SessionTodoItem,
  ActiveSessionSnapshot,
} from '@aglit-ai/types';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { publishSessionTodoProgress } from '../../../stores/sessionTodoProgressStore';
import { ENABLE_SESSION_DEBUG_LOGS, sessionDebugLog } from '../../../utils/debugFlags';
import { deriveQueuedTodoPendingCount, isTodoPendingLikeStatus } from './todoPendingCount';
import type { SessionHistoryPaginationState } from './useSessionHistory';

type SessionPreludeEventData = {
  items?: SessionTodoItem[];
  todos?: SessionTodoItem[];
  pendingCount?: number | null;
  summary?: JsonValue;
};

type SessionPreludeEvent = {
  type: string;
  sessionId?: string;
  snapshot?: ActiveSessionSnapshot;
  taskId?: string;
  ticketId?: string;
  ticketNumber?: number;
  queuedAt?: number;
  title?: string;
  data?: SessionPreludeEventData;
  pendingApprovals?: Array<{ id: string }>;
};

type UseSessionPreludeEventsParams = {
  deviceId?: string | null;
  employeeId: string | null | undefined;
  sessionId: string | null;
  currentSession: SessionConversation | null;
  followUpReceivedAtRef: MutableRefObject<Record<string, number>>;
  awaitingUserMessageRef: MutableRefObject<Record<string, boolean>>;
  sessionIdRef: MutableRefObject<string | null>;
  queuedMessageStartRef: MutableRefObject<Record<string, number>>;
  sessionEndedRef: MutableRefObject<boolean>;
  updateAwaitingUserMessageState: (sessionId: string) => void;
  markSessionActive: (
    sessionId: string,
    state: { lastActivity: number; isStreaming?: boolean; hasPendingApproval?: boolean }
  ) => void;
  setCurrentSession: Dispatch<SetStateAction<SessionConversation | null>>;
  setQueuedMessages: Dispatch<SetStateAction<SessionTodoItem[]>>;
  setQueuedPendingCount: Dispatch<SetStateAction<number>>;
  queuedTodoRefreshCache: Map<
    string,
    { items: SessionTodoItem[]; pendingCount: number; fetchedAt: number }
  >;
  queuedTodoRefreshInflight: Map<string, Promise<unknown>>;
  setSlowTextFillerPending: Dispatch<SetStateAction<boolean>>;
  setSlowTextFillerText: Dispatch<SetStateAction<string>>;
  setLoading: Dispatch<SetStateAction<boolean>>;
  setHistoryPaginationBySession?: Dispatch<
    SetStateAction<Record<string, SessionHistoryPaginationState>>
  >;
};

export const useSessionPreludeEvents = (params: UseSessionPreludeEventsParams) => {
  const {
    deviceId,
    employeeId,
    sessionId,
    currentSession,
    followUpReceivedAtRef,
    awaitingUserMessageRef,
    sessionIdRef,
    queuedMessageStartRef,
    sessionEndedRef,
    updateAwaitingUserMessageState,
    markSessionActive,
    setCurrentSession,
    setQueuedMessages,
    setQueuedPendingCount,
    queuedTodoRefreshCache,
    queuedTodoRefreshInflight,
    setSlowTextFillerPending,
    setSlowTextFillerText,
    setLoading,
  } = params;

  const handleSessionPreludeEvent = useCallback(
    (
      event: SessionPreludeEvent,
      normalizedEventType: string,
      trackedSessionId: string
    ): boolean => {
      if (event.type === 'session_activity') {
        const snapshot = event.snapshot;
        if (
          event.sessionId === trackedSessionId &&
          snapshot?.sessionId === trackedSessionId &&
          snapshot.employeeId === employeeId
        ) {
          useSessionStreamingStore
            .getState()
            .reconcileSessionSnapshot(
              snapshot,
              deviceId ? { deviceId, } : undefined
            );
          if (useSessionStreamingStore.getState().getActivityState(trackedSessionId).isRunActive) {
            sessionEndedRef.current = false;
          }
        }
        return true;
      }
      if (event.type === 'follow_up_received') {
        const now = performance.now();
        followUpReceivedAtRef.current[trackedSessionId] = now;
        const queuedAt = (event as { queuedAt?: number }).queuedAt;
        if (queuedAt) {
          console.log(
            `⏱️ [FE:TIMING] Follow-up queued -> server received: ${Math.round(
              Date.now() - queuedAt
            )}ms`
          );
        }
        return true;
      }

      if (
        normalizedEventType === 'tool_start' ||
        event.type === 'message_start' ||
        event.type === 'text_delta'
      ) {
        if (awaitingUserMessageRef.current[trackedSessionId]) {
          awaitingUserMessageRef.current[trackedSessionId] = false;
          const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
          if (trackedSessionId === activeSessionId) {
            updateAwaitingUserMessageState(trackedSessionId);
          }
        }
        const queuedAt = queuedMessageStartRef.current[trackedSessionId];
        if (queuedAt) {
          console.log(
            `⏱️ [FE:TIMING] Queued message -> first activity: ${Math.round(
              performance.now() - queuedAt
            )}ms`
          );
          delete queuedMessageStartRef.current[trackedSessionId];
        }
        const followUpAt = followUpReceivedAtRef.current[trackedSessionId];
        if (followUpAt) {
          console.log(
            `⏱️ [FE:TIMING] Follow-up received -> first activity: ${Math.round(
              performance.now() - followUpAt
            )}ms`
          );
          delete followUpReceivedAtRef.current[trackedSessionId];
        }
        if (event.type === 'message_start' || event.type === 'text_delta') {
          sessionEndedRef.current = false;
          markSessionActive(trackedSessionId, {
            lastActivity: Date.now(),
            isStreaming: true,
            hasPendingApproval: false,
          });
        }
      }

      if (event.type === 'session_title_updated') {
        const newTitle = event.title;
        if (typeof newTitle === 'string' && newTitle.trim().length > 0) {
          const title = newTitle.trim();
          const taskId = typeof event.taskId === 'string' ? event.taskId.trim() : '';
          const ticketId = typeof event.ticketId === 'string' ? event.ticketId.trim() : '';
          const ticketNumber =
            typeof event.ticketNumber === 'number' && Number.isFinite(event.ticketNumber)
              ? event.ticketNumber
              : null;
          const taskIdentity = {
            ...(taskId ? { taskId } : {}),
            ...(ticketId ? { ticketId } : {}),
            ...(ticketNumber !== null ? { ticketNumber } : {}),
          };
          const conversationStore = useSessionConversationStore.getState();
          const cachedConversation = conversationStore.getConversation(trackedSessionId);
          const conversation =
            cachedConversation ?? (currentSession?.id === trackedSessionId ? currentSession : null);
          if (conversation) {
            conversationStore.updateConversation(trackedSessionId, {
              ...conversation,
              title,
              sessionContext: {
                ...(conversation.sessionContext ?? {}),
                ...taskIdentity,
                titleSource: 'explicit',
              },
            });
          }
          setCurrentSession(prev => {
            if (!prev || prev.id !== trackedSessionId) return prev;
            return {
              ...prev,
              title,
              sessionContext: {
                ...(prev.sessionContext ?? {}),
                ...taskIdentity,
                titleSource: 'explicit',
              },
            };
          });
        }
        return true;
      }

      if (event.type === 'queued_messages_updated' || event.type === 'todos_updated') {
        const payload = event.data ?? {};
        const items = Array.isArray(payload?.items)
          ? payload.items
          : Array.isArray(payload?.todos)
            ? payload.todos
            : undefined;
        let nextPendingCount: number | null = null;
        const todoEmployeeId = currentSession?.id === trackedSessionId
          ? currentSession.employeeId ?? employeeId
          : employeeId;
        // Must match useChatTodo's refresh key, or a stale cached/in-flight
        // fetch overwrites this pushed snapshot until the todo dialog re-fetches.
        const cacheKey = todoEmployeeId
          ? JSON.stringify([deviceId ?? null, todoEmployeeId, trackedSessionId])
          : null;
        if (items) {
          setQueuedMessages(items);
          if (todoEmployeeId) publishSessionTodoProgress(todoEmployeeId, trackedSessionId, items);
        }
        const summaryRaw = payload?.summary;
        const normalizedSummary =
          summaryRaw && typeof summaryRaw === 'object' && !Array.isArray(summaryRaw)
            ? (summaryRaw as {
                pending?: string | number | boolean | null;
                inProgress?: string | number | boolean | null;
              })
            : null;
        const pendingCount = deriveQueuedTodoPendingCount({
          items: items ?? null,
          pendingCount: payload?.pendingCount ?? null,
          summary: normalizedSummary,
        });
        if (typeof pendingCount === 'number') {
          nextPendingCount = pendingCount;
          setQueuedPendingCount(nextPendingCount);
        } else if (items) {
          nextPendingCount = items.filter(item => isTodoPendingLikeStatus(item.status)).length;
          setQueuedPendingCount(nextPendingCount);
        }

        if (items && cacheKey) {
          // Drop any fetch that started before this change so it cannot land after it.
          queuedTodoRefreshInflight.delete(cacheKey);
          queuedTodoRefreshCache.set(cacheKey, {
            items,
            pendingCount:
              typeof nextPendingCount === 'number'
                ? nextPendingCount
                : items.filter(item => isTodoPendingLikeStatus(item.status)).length,
            fetchedAt: Date.now(),
          });
        } else if (cacheKey) {
          const cached = queuedTodoRefreshCache.get(cacheKey);
          if (cached && typeof nextPendingCount === 'number') {
            queuedTodoRefreshCache.set(cacheKey, {
              ...cached,
              pendingCount: nextPendingCount,
              fetchedAt: Date.now(),
            });
          }
        }
        return true;
      }

      if (event.type === 'message_stream_end') {
        if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog(
            '✅ [ChatDialogController] Message stream ended - awaiting completion event'
          );
        }
        const pendingApprovals = event.pendingApprovals;
        if (Array.isArray(pendingApprovals) && pendingApprovals.length > 0) {
          setSlowTextFillerPending(false);
          setSlowTextFillerText('');
          setLoading(false);
        }
        return true;
      }

      return false;
    },
    [
      employeeId,
      deviceId,
      currentSession?.id,
      currentSession?.employeeId,
      sessionId,
      markSessionActive,
      updateAwaitingUserMessageState,
      queuedTodoRefreshCache,
      queuedTodoRefreshInflight,
    ]
  );

  return { handleSessionPreludeEvent };
};
