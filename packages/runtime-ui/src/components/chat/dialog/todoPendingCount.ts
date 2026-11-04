export const isTodoPendingLikeStatus = (status: unknown): boolean =>
  status === 'pending' || status === 'in_progress' || status === 'processing';

export const deriveQueuedTodoPendingCount = (params: {
  items?: Array<{ status?: unknown }> | null;
  pendingCount?: unknown;
  summary?: { pending?: unknown; inProgress?: unknown } | null;
}): number | null => {
  const items = Array.isArray(params.items) ? params.items : [];
  if (items.length > 0) {
    // Prefer item-level truth to avoid stale summary/pending counters.
    return items.filter(item => isTodoPendingLikeStatus(item?.status)).length;
  }
  const summaryPending = params.summary?.pending;
  const summaryInProgress = params.summary?.inProgress;
  if (typeof summaryPending === 'number' && typeof summaryInProgress === 'number') {
    return summaryPending + summaryInProgress;
  }
  if (typeof summaryPending === 'number') {
    return summaryPending;
  }
  if (typeof params.pendingCount === 'number') {
    return params.pendingCount;
  }
  return null;
};
