import { CloudflareRealtimeViewer } from './cloudflareRealtimeViewer';

const VIEWER_HANDOFF_GRACE_MS = 5_000;

type ViewerHandoffScope = {
  deviceId: string;
  streamId: string;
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
  requestedSourceHandoffs.delete(key);
  if (expiresAt < Date.now()) {
    return false;
  }
  return true;
};

export const buildCloudflareRealtimeViewerHandoffKey = (scope: ViewerHandoffScope): string =>
  [scope.deviceId, scope.streamId]
    .map(value => value.trim())
    .filter(Boolean)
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
