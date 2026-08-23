import { CloudflareRealtimeViewer } from './cloudflareRealtimeViewer';

const VIEWER_HANDOFF_GRACE_MS = 5_000;

type ViewerHandoffScope = {
  agentId: string;
  deviceId: string;
  sessionId: string;
  streamId: string;
  workspaceId: string;
};

type ViewerHandoffEntry = {
  viewer: CloudflareRealtimeViewer;
  cleanupTimer: ReturnType<typeof setTimeout>;
};

const parkedViewers = new Map<string, ViewerHandoffEntry>();
const requestedSessionHandoffs = new Map<string, number>();

export const requestCloudflareRealtimeViewerHandoff = (sessionId: string): void => {
  const normalizedSessionId = sessionId.trim();
  if (!normalizedSessionId) {
    return;
  }
  requestedSessionHandoffs.set(normalizedSessionId, Date.now() + VIEWER_HANDOFF_GRACE_MS);
};

export const consumeCloudflareRealtimeViewerHandoffRequest = (sessionId: string): boolean => {
  const normalizedSessionId = sessionId.trim();
  const expiresAt = requestedSessionHandoffs.get(normalizedSessionId) ?? 0;
  if (expiresAt < Date.now()) {
    requestedSessionHandoffs.delete(normalizedSessionId);
    return false;
  }
  return true;
};

export const buildCloudflareRealtimeViewerHandoffKey = (scope: ViewerHandoffScope): string =>
  [scope.agentId, scope.deviceId, scope.sessionId, scope.streamId, scope.workspaceId]
    .map(value => value.trim())
    .join(':');

export const parkCloudflareRealtimeViewer = (
  key: string,
  viewer: CloudflareRealtimeViewer
): void => {
  const existing = parkedViewers.get(key);
  if (existing) {
    clearTimeout(existing.cleanupTimer);
    if (existing.viewer !== viewer) {
      void existing.viewer.close();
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
  return parked.viewer;
};
