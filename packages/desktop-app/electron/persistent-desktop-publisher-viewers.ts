/**
 * Concurrent viewers of the same desktop stream share one publisher-local
 * DataChannel and identify themselves with hello. Channel heartbeat expiry
 * runs before openInputViewerSessionIds is collected. Requested discovery and
 * pending attachment membership retain orchestration intent, not liveness:
 * pruneViewerInputs must still expire their heartbeat. Heartbeat-live viewers
 * survive independently, including concurrent stream-only viewers.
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

export const isPersistentPublisherScopeExpired = (
  lastSeenAt: number | undefined,
  expiryCutoff: number,
  liveInputViewerCount = 0
): boolean => liveInputViewerCount === 0 && (lastSeenAt ?? 0) < expiryCutoff;
