import type { SessionTodoItem } from '@aglit-ai/types';
import { create } from 'zustand';

type TodoCounts = { completed: number; total: number; latestTodoUpdate: number };

const MAX_CACHED_SESSIONS = 200;
const sessionKey = (employeeId: string, sessionId: string) => JSON.stringify([employeeId, sessionId]);

const useTodoCountsStore = create<{ counts: Map<string, TodoCounts> }>(() => ({ counts: new Map() }));

export function publishSessionTodoProgress(employeeId: string, sessionId: string, items: SessionTodoItem[]) {
  const key = sessionKey(employeeId, sessionId);
  let total = 0;
  let completed = 0;
  let latestTodoUpdate = 0;
  for (const item of items) {
    if (item.type && item.type !== 'todo') continue;
    total++;
    if (item.status === 'completed' || item.status === 'cancelled') completed++;
    latestTodoUpdate = Math.max(latestTodoUpdate, Date.parse(item.updatedAt) || 0);
  }
  useTodoCountsStore.setState(state => {
    const previous = state.counts.get(key);
    if (previous && total > 0 && previous.latestTodoUpdate > latestTodoUpdate) return state;
    const revision = total === 0 ? previous?.latestTodoUpdate ?? 0 : latestTodoUpdate;
    if (
      previous?.total === total &&
      previous.completed === completed &&
      previous.latestTodoUpdate === revision
    ) return state;
    const counts = new Map(state.counts);
    counts.delete(key);
    counts.set(key, { completed, total, latestTodoUpdate: revision });
    if (counts.size > MAX_CACHED_SESSIONS) {
      const oldest = counts.keys().next();
      if (!oldest.done) counts.delete(oldest.value);
    }
    return { counts };
  });
}

export function useSessionTodoProgress(employeeId?: string, sessionId?: string) {
  const key = employeeId && sessionId ? sessionKey(employeeId, sessionId) : undefined;
  return useTodoCountsStore(state => (key ? state.counts.get(key) : undefined));
}
