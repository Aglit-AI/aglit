import type { CallToolResult } from '@aglit-ai/types';

type QueueMessageExecution = {
  expiresAt: number;
  promise: Promise<CallToolResult>;
};

type QueueMessageIdempotencyState = {
  executions: Map<string, QueueMessageExecution>;
};

const STATE_KEY = '__aglit_chat_queue_idempotency_state__';
const ENTRY_TTL_MS = 10 * 60_000;
const globalState = globalThis as typeof globalThis & {
  [STATE_KEY]?: QueueMessageIdempotencyState;
};

const state =
  globalState[STATE_KEY] ??
  (globalState[STATE_KEY] = {
    executions: new Map<string, QueueMessageExecution>(),
  });

const pruneExpiredExecutions = (now: number): void => {
  for (const [key, entry] of state.executions) {
    if (entry.expiresAt <= now) {
      state.executions.delete(key);
    }
  }
};

export const runIdempotentQueuedChatMessage = (
  key: string | null,
  execute: () => Promise<CallToolResult>
): Promise<CallToolResult> => {
  if (!key) {
    return execute();
  }

  const now = Date.now();
  pruneExpiredExecutions(now);
  const existing = state.executions.get(key);
  if (existing) {
    return existing.promise;
  }

  const promise = execute().then(
    result => {
      if (result.isError) {
        state.executions.delete(key);
      }
      return result;
    },
    error => {
      state.executions.delete(key);
      throw error;
    }
  );
  state.executions.set(key, {
    expiresAt: now + ENTRY_TTL_MS,
    promise,
  });
  return promise;
};