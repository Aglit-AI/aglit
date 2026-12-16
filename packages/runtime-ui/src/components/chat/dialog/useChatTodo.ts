import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { SessionConversation, SessionTodoItem } from '@aglit-ai/types';
import { p1_todoTools } from '../../../generated/tool-client';
import { publishSessionTodoProgress } from '../../../stores/sessionTodoProgressStore';
import { deriveQueuedTodoPendingCount, isTodoPendingLikeStatus } from './todoPendingCount';

const QUEUED_TODO_REFRESH_CACHE_MS = 1500;
const QUEUED_TODO_FORCE_REFRESH_COOLDOWN_MS = 1200;
const QUEUED_TODO_CACHE_MAX_AGE_MS = 10 * 60 * 1000;

type QueuedTodoSnapshot = {
  items: SessionTodoItem[];
  pendingCount: number;
  fetchedAt: number;
};

type UseChatTodoParams = {
  deviceId?: string | null;
  employeeId?: string | null | undefined;
  sessionId: string | null;
  sessionIdRef: MutableRefObject<string | null>;
  currentSession: SessionConversation | null;
  setQueuedMessages: Dispatch<SetStateAction<SessionTodoItem[]>>;
  setQueuedPendingCount: Dispatch<SetStateAction<number>>;
  queuedTodoRefreshCache: Map<string, QueuedTodoSnapshot>;
  queuedTodoRefreshInflight: Map<string, Promise<QueuedTodoSnapshot | null>>;
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;

const todoCancellation = {
  cancelledType: 'no_longer_needed',
  cancelledReason: 'Cancelled by user',
} as const;

export async function cancelSessionTodo(
  todoId: string,
  scope: { deviceId?: string; employeeId: string; sessionId: string }
): Promise<boolean> {
  const result = await p1_todoTools.todo(
    { action: 'mark_done', todoId, ...todoCancellation },
    'User cancelled todo item',
    { ...scope, source: 'user', userInitiated: true }
  );
  if (!result.success || result.isError) {
    throw new Error(result.error || 'Failed to cancel todo');
  }
  const receipt = asRecord(result.data);
  return receipt?.todoId === todoId && receipt.status === 'cancelled';
}

export function applyConfirmedTodoCancellation(
  items: SessionTodoItem[],
  todoId: string
): SessionTodoItem[] {
  const index = items.findIndex(item => item.id === todoId && isTodoPendingLikeStatus(item.status));
  if (index < 0) return items;

  const next = items.slice();
  next[index] = { ...items[index], status: 'cancelled', ...todoCancellation };
  return next;
}

export const normalizeTodos = (items: unknown[]): SessionTodoItem[] => {
  const nowIso = new Date().toISOString();

  return items.map(item => {
    const record = asRecord(item) ?? {};
    const createdAtRaw = record.createdAt;
    const createdAt =
      typeof createdAtRaw === 'string' && createdAtRaw.trim().length > 0 ? createdAtRaw : nowIso;
    const updatedAtRaw = record.updatedAt;
    const updatedAt =
      typeof updatedAtRaw === 'string' && updatedAtRaw.trim().length > 0 ? updatedAtRaw : createdAt;

    return {
      id:
        typeof record.id === 'string' && record.id.trim().length > 0
          ? record.id
          : crypto.randomUUID(),
      content: typeof record.content === 'string' ? record.content : '',
      status:
        typeof record.status === 'string' && record.status.trim().length > 0
          ? (record.status as SessionTodoItem['status'])
          : 'pending',
      proof: record.proof as SessionTodoItem['proof'],
      completedAt:
        typeof record.completedAt === 'string' && record.completedAt.trim().length > 0
          ? record.completedAt
          : undefined,
      completionSummary:
        typeof record.completionSummary === 'string' && record.completionSummary.trim().length > 0
          ? record.completionSummary
          : undefined,
      cancelledReason: record.cancelledReason as SessionTodoItem['cancelledReason'],
      cancelledType: record.cancelledType as SessionTodoItem['cancelledType'],
      reasonNotPossible: record.reasonNotPossible as SessionTodoItem['reasonNotPossible'],
      type: record.type as SessionTodoItem['type'],
      createdAt,
      updatedAt,
      order: typeof record.order === 'number' ? record.order : undefined,
      metadata: record.metadata as SessionTodoItem['metadata'],
    };
  });
};

export async function readFreshReviewTodos(scope: {
  signal?: AbortSignal;
  deviceId?: string;
  employeeId: string;
  sessionId: string;
}): Promise<SessionTodoItem[]> {
  const result = await p1_todoTools.todo({ action: 'view' }, 'Load session todos for review', {
    ...scope, source: 'user', userInitiated: true, persistExecution: false,
  });
  const data = result.success && !result.isError ? asRecord(result.data) : null;
  const items = Array.isArray(data?.todos) ? data.todos : data?.items;
  if (!Array.isArray(items)) throw new Error('To-dos could not be loaded.');
  return normalizeTodos(items);
}

export const useChatTodo = ({
  deviceId,
  employeeId,
  sessionId,
  sessionIdRef,
  currentSession,
  setQueuedMessages,
  setQueuedPendingCount,
  queuedTodoRefreshCache,
  queuedTodoRefreshInflight,
}: UseChatTodoParams) => {
  const refreshQueuedMessages = useCallback(
    async (targetSessionId?: string, options?: { force?: boolean; afterMutation?: boolean; onOpen?: boolean }) => {
      const activeSessionId =
        targetSessionId ?? sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
      // The route ref changes before the previous conversation is detached.
      const effectiveEmployeeId =
        currentSession?.id === activeSessionId ? currentSession?.employeeId ?? employeeId : employeeId;
      if (!activeSessionId) {
        setQueuedMessages([]);
        setQueuedPendingCount(0);
        return;
      }
      if (!effectiveEmployeeId) {
        return;
      }

      const computeRemainingCount = (items: SessionTodoItem[]): number =>
        (items ?? []).filter(item => isTodoPendingLikeStatus(item.status)).length;

      const updateFromResult = (items: SessionTodoItem[], pendingCountOverride?: number) => {
        const visibleSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
        if (visibleSessionId !== activeSessionId) return;
        const pendingCount =
          typeof pendingCountOverride === 'number'
            ? pendingCountOverride
            : computeRemainingCount(items);
        setQueuedMessages(items);
        setQueuedPendingCount(pendingCount);
        publishSessionTodoProgress(effectiveEmployeeId, activeSessionId, items);
      };

      const refreshKey = JSON.stringify([deviceId ?? null, effectiveEmployeeId, activeSessionId]);
      const forceRefresh = options?.force === true;
      if (options?.afterMutation) {
        queuedTodoRefreshCache.delete(refreshKey);
        queuedTodoRefreshInflight.delete(refreshKey);
      }
      for (const [key, snapshot] of queuedTodoRefreshCache.entries()) {
        if (Date.now() - snapshot.fetchedAt > QUEUED_TODO_CACHE_MAX_AGE_MS) {
          queuedTodoRefreshCache.delete(key);
        }
      }
      const cachedSnapshot = queuedTodoRefreshCache.get(refreshKey);
      if (cachedSnapshot) {
        // Restore this chat on remount while revalidating an older snapshot.
        updateFromResult(cachedSnapshot.items, cachedSnapshot.pendingCount);
        const maxAge = forceRefresh
          ? QUEUED_TODO_FORCE_REFRESH_COOLDOWN_MS
          : QUEUED_TODO_REFRESH_CACHE_MS;
        if (!options?.onOpen && Date.now() - cachedSnapshot.fetchedAt < maxAge) return;
      }

      try {
        let inflight = queuedTodoRefreshInflight.get(refreshKey);
        if (!inflight) {
          // Assigned before the first await resumes; the closure only compares it.
          let request!: Promise<QueuedTodoSnapshot | null>;
          request = (async () => {
            const result = await p1_todoTools.todo({ action: 'view' }, 'Load session todos from Console', {
              deviceId: deviceId ?? undefined,
              employeeId: effectiveEmployeeId,
              sessionId: activeSessionId,
              source: 'user',
              userInitiated: true,
              persistExecution: false,
            });
            if (!result.success || result.isError || !result.data) {
              return null;
            }

            const dataRecord = asRecord(result.data);
            const rawTodos = Array.isArray(dataRecord?.todos)
              ? dataRecord.todos
              : dataRecord?.items;
            if (!Array.isArray(rawTodos)) return null;
            const todos = normalizeTodos(rawTodos);
            const pendingCount = deriveQueuedTodoPendingCount({
              items: todos,
              pendingCount:
                typeof dataRecord?.pending === 'number' ? dataRecord.pending : undefined,
              summary: dataRecord?.summary as SessionTodoItem['metadata'] | undefined,
            });
            const snapshot: QueuedTodoSnapshot = {
              items: todos,
              pendingCount:
                typeof pendingCount === 'number' ? pendingCount : computeRemainingCount(todos),
              fetchedAt: Date.now(),
            };
            if (queuedTodoRefreshInflight.get(refreshKey) !== request) return null;
            const updatedCache = queuedTodoRefreshCache.get(refreshKey);
            if (updatedCache && updatedCache !== cachedSnapshot) return updatedCache;
            queuedTodoRefreshCache.set(refreshKey, snapshot);
            return snapshot;
          })().finally(() => {
            if (queuedTodoRefreshInflight.get(refreshKey) === request) {
              queuedTodoRefreshInflight.delete(refreshKey);
            }
          });
          inflight = request;
          queuedTodoRefreshInflight.set(refreshKey, inflight);
        }
        const snapshot = await inflight;
        if (snapshot) {
          updateFromResult(snapshot.items, snapshot.pendingCount);
        }
      } catch (error) {
        console.warn('⚠️ [ChatDialog] Failed to refresh todos:', error);
      }
    },
    [
      deviceId,
      currentSession?.id,
      currentSession?.employeeId,
      employeeId,
      queuedTodoRefreshCache,
      queuedTodoRefreshInflight,
      sessionId,
      sessionIdRef,
      setQueuedMessages,
      setQueuedPendingCount,
    ]
  );

  const confirmTodoCancellation = useCallback(
    (targetEmployeeId: string, targetSessionId: string, todoId: string) => {
      const key = JSON.stringify([deviceId ?? null, targetEmployeeId, targetSessionId]);
      const snapshot = queuedTodoRefreshCache.get(key);
      if (!snapshot?.items.some(item => item.id === todoId)) {
        return refreshQueuedMessages(targetSessionId, { afterMutation: true });
      }

      const items = applyConfirmedTodoCancellation(snapshot.items, todoId);
      if (items === snapshot.items) return;

      const pendingCount = deriveQueuedTodoPendingCount({ items }) ?? 0;
      const hadInflightRead = queuedTodoRefreshInflight.delete(key);
      // Preserve the freshness of the original full snapshot. Later reads and pushes
      // can reconcile edits to other todos.
      queuedTodoRefreshCache.set(key, { ...snapshot, items, pendingCount });
      const visibleSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
      if (visibleSessionId === targetSessionId) {
        setQueuedMessages(items);
        setQueuedPendingCount(pendingCount);
      }
      publishSessionTodoProgress(targetEmployeeId, targetSessionId, items);
      if (hadInflightRead && visibleSessionId === targetSessionId) {
        void refreshQueuedMessages(targetSessionId, { afterMutation: true });
      }
    },
    [
      deviceId,
      currentSession?.id,
      queuedTodoRefreshCache,
      queuedTodoRefreshInflight,
      refreshQueuedMessages,
      sessionId,
      sessionIdRef,
      setQueuedMessages,
      setQueuedPendingCount,
    ]
  );

  return {
    refreshQueuedMessages,
    confirmTodoCancellation,
  };
};
