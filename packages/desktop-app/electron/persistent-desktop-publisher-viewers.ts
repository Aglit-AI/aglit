/**
 * Concurrent viewers of the same desktop stream share one publisher-local
 * DataChannel and identify themselves with hello. Keep every requested
 * session that is still discovered or attaching, and keep every viewer
 * already live on that shared channel even when stream-only orchestration
 * never listed them.
 */
export const selectPersistentPublisherViewersToKeep = (input: {
  requestedViewerSessionIds: Iterable<string>;
  discoveredViewerSessionIds: Iterable<string>;
  openInputViewerSessionIds: Iterable<string>;
  pendingViewerSessionIds?: Iterable<string>;
}): Set<string> => {
  const requested = new Set(
    [...input.requestedViewerSessionIds].filter(viewerSessionId => viewerSessionId.length > 0)
  );
  const keep = new Set<string>();
  for (const viewerSessionId of input.discoveredViewerSessionIds) {
    if (requested.has(viewerSessionId)) keep.add(viewerSessionId);
  }
  for (const viewerSessionId of input.openInputViewerSessionIds) {
    if (viewerSessionId.length > 0) keep.add(viewerSessionId);
  }
  for (const viewerSessionId of input.pendingViewerSessionIds ?? []) {
    if (requested.has(viewerSessionId)) keep.add(viewerSessionId);
  }
  return keep;
};

export const shouldStopIdlePersistentPublisher = (input: {
  orchestrationScopeCount: number;
  requestedViewerCount: number;
}): boolean => input.orchestrationScopeCount === 0 && input.requestedViewerCount === 0;

export const isPersistentPublisherScopeExpired = (
  lastSeenAt: number | undefined,
  expiryCutoff: number,
  liveInputViewerCount = 0
): boolean => liveInputViewerCount === 0 && (lastSeenAt ?? 0) < expiryCutoff;
