import type { QueryClient } from '@tanstack/react-query';
import { subscribeTaskChanges } from './taskChangesSubscription';

export type LiveTaskQueryScope = {
  deviceId: string;
  queryKey: readonly unknown[];
  /**
   * Minimum time between stream-driven refreshes of this query. `tasks_changed`
   * carries no IDs and fires for any task on the device, so per-chat reads that
   * are not latency-critical set this to avoid re-reading on every event.
   */
  minIntervalMs?: number;
  reconcileOnSubscribe?: boolean;
};

type Entry = {
  users: number;
  release: () => void;
};

const subscriptions = new WeakMap<QueryClient, Map<string, Entry>>();

/** Share refresh ownership as well as the stream when several views read one query. */
export function subscribeTaskQueryChanges(
  identity: string,
  scope: LiveTaskQueryScope,
  queryClient: QueryClient
): () => void {
  let queries = subscriptions.get(queryClient);
  if (!queries) {
    queries = new Map();
    subscriptions.set(queryClient, queries);
  }
  const key = JSON.stringify([identity, scope.deviceId, scope.queryKey, scope.reconcileOnSubscribe === true]);
  let entry = queries.get(key);
  if (!entry) {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let dirty = false;
    let lastRefreshAt = 0;
    const minIntervalMs = Math.max(0, scope.minIntervalMs ?? 0);
    const nextDelay = () => Math.max(250, lastRefreshAt + minIntervalMs - Date.now());
    const refresh = async () => {
      timer = undefined;
      if (!active || running) return;
      running = true;
      lastRefreshAt = Date.now();
      // An independent in-flight fetch may predate this event. Retain one
      // trailing refresh, but do not manufacture one for another view's copy.
      dirty = queryClient.isFetching({ queryKey: scope.queryKey, exact: true }) > 0;
      try {
        await queryClient.invalidateQueries(
          { queryKey: scope.queryKey, exact: true },
          { cancelRefetch: false }
        );
      } finally {
        running = false;
        if (active && dirty) timer = setTimeout(() => void refresh(), nextDelay());
      }
    };
    const invalidate = () => {
      dirty = true;
      if (!running && !timer) timer = setTimeout(() => void refresh(), nextDelay());
    };
    const release = subscribeTaskChanges(identity, scope.deviceId ? scope : undefined, invalidate, () => {
      if (queryClient.getQueryState(scope.queryKey)?.status === 'error') invalidate();
    });
    if (scope.reconcileOnSubscribe && queryClient.getQueryData(scope.queryKey) !== undefined) {
      invalidate();
    }
    entry = {
      users: 0,
      release: () => {
        active = false;
        clearTimeout(timer);
        release();
      },
    };
    queries.set(key, entry);
  }
  const own = entry;
  own.users++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--own.users) return;
    own.release();
    queries.delete(key);
    if (!queries.size) subscriptions.delete(queryClient);
  };
}
