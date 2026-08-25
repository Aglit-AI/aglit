/**
 * Concurrent viewers of the same desktop stream each have their own
 * Cloudflare viewer session. Keep every requested session that is still
 * discovered or still has an open input channel; do not treat a newer
 * viewer as a replacement for the others.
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
    if (requested.has(viewerSessionId)) keep.add(viewerSessionId);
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
