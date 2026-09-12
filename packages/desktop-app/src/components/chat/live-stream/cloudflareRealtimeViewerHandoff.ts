import { CloudflareRealtimeViewer } from './cloudflareRealtimeViewer';

const VIEWER_HANDOFF_GRACE_MS = 5_000;

type ViewerHandoffScope = {
  agentId: string;
  deviceId: string;
  streamId: string;
  workspaceId: string;
};

type ViewerHandoffEntry = {
  viewer: CloudflareRealtimeViewer;
  cleanupTimer: ReturnType<typeof setTimeout>;
};

const parkedViewers = new Map<string, ViewerHandoffEntry>();
const requestedSourceHandoffs = new Map<string, number>();

export const requestCloudflareRealtimeViewerHandoff = (scope: ViewerHandoffScope): void => {
  const key = buildCloudflareRealtimeViewerHandoffKey(scope);
  if (!key) {
    return;
  }
  requestedSourceHandoffs.set(key, Date.now() + VIEWER_HANDOFF_GRACE_MS);
};

export const consumeCloudflareRealtimeViewerHandoffRequest = (key: string): boolean => {
  const expiresAt = requestedSourceHandoffs.get(key) ?? 0;
  if (expiresAt < Date.now()) {
    requestedSourceHandoffs.delete(key);
    return false;
  }
  return true;
};

export const buildCloudflareRealtimeViewerHandoffKey = (scope: ViewerHandoffScope): string =>
  [scope.workspaceId, scope.agentId, scope.deviceId, scope.streamId]
    .map(value => value.trim())
    .filter(Boolean)
    .join(':');

export const parkCloudflareRealtimeViewer = (
  key: string,
  viewer: CloudflareRealtimeViewer
): void => {
  const existing = parkedViewers.get(key);
  if (existing) {
    if (existing.viewer !== viewer) {
      if (existing.viewer.handoffMediaPriority > viewer.handoffMediaPriority) {
        void viewer.close();
        return;
      }
      clearTimeout(existing.cleanupTimer);
      void existing.viewer.close();
    } else {
      clearTimeout(existing.cleanupTimer);
    }
  }

  viewer.detachEventHandlers();
  const cleanupTimer = setTimeout(() => {
    const parked = parkedViewers.get(key);
    if (parked?.viewer !== viewer) {
      return;
    }
    parkedViewers.delete(key);
    void viewer.close();
  }, VIEWER_HANDOFF_GRACE_MS);
  parkedViewers.set(key, { viewer, cleanupTimer });
};

export const claimCloudflareRealtimeViewer = (key: string): CloudflareRealtimeViewer | null => {
  const parked = parkedViewers.get(key);
  if (!parked) {
    return null;
  }
  parkedViewers.delete(key);
  clearTimeout(parked.cleanupTimer);
  if (!parked.viewer.isReusable) {
    void parked.viewer.close();
    return null;
  }
  requestedSourceHandoffs.delete(key);
  return parked.viewer;
};

export const claimPendingCloudflareRealtimeViewer = async (
  key: string,
  waitMs = 250
): Promise<CloudflareRealtimeViewer | null> => {
  const claimed = claimCloudflareRealtimeViewer(key);
  if (claimed || !consumeCloudflareRealtimeViewerHandoffRequest(key) || waitMs <= 0) {
    return claimed;
  }

  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await new Promise<void>(resolve => setTimeout(resolve, 16));
    const parked = claimCloudflareRealtimeViewer(key);
    if (parked) {
      return parked;
    }
    if (!consumeCloudflareRealtimeViewerHandoffRequest(key)) {
      return null;
    }
  }
  return claimCloudflareRealtimeViewer(key);
};
