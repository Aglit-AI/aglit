import { isNativeViewerHidden } from '../../../utils/mobileAppLifecycle';
import { CloudflareRealtimeViewer } from './cloudflareRealtimeViewer';
import { getRemoteUserEmail } from '../../../config/api-auth-storage';

const VIEWER_HANDOFF_GRACE_MS = 5_000;
const EMPLOYEE_SWITCH_GRACE_MS = 30_000;
const MAX_PARKED_VIEWERS = 2;

type ViewerHandoffScope = {
  employeeId: string;
  deviceId: string;
  streamId: string;
};

type ViewerHandoffEntry = {
  viewer: CloudflareRealtimeViewer;
  cleanupTimer: ReturnType<typeof setTimeout>;
  account: string | null;
  employeeSwitch: boolean;
};

const parkedViewers = new Map<string, ViewerHandoffEntry>();
const requestedSourceHandoffs = new Map<string, number>();
let cleanupListenersInstalled = false;

const clearParkedViewers = (): void => {
  for (const entry of parkedViewers.values()) {
    clearTimeout(entry.cleanupTimer);
    void entry.viewer.close();
  }
  parkedViewers.clear();
  requestedSourceHandoffs.clear();
};

const installCleanupListeners = (): void => {
  if (cleanupListenersInstalled || typeof window === 'undefined') return;
  cleanupListenersInstalled = true;
  window.addEventListener('remoteSessionAuthRequired', clearParkedViewers);
  window.addEventListener('pagehide', clearParkedViewers);
  window.addEventListener('aglitMobileAppStateChange', () => {
    if (isNativeViewerHidden()) clearParkedViewers();
  });
  window.addEventListener('storage', event => {
    if (event.key === null || event.key === 'aglit.remoteUser.email' ||
        event.key?.startsWith('aglit.publicChat.')) clearParkedViewers();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') clearParkedViewers();
  });
};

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
  [getRemoteUserEmail() ?? '', scope.employeeId, scope.deviceId, scope.streamId]
    .map(value => value.trim())
    .filter(Boolean)
    .join(':');

export const parkCloudflareRealtimeViewer = (
  key: string,
  viewer: CloudflareRealtimeViewer,
  employeeSwitch = false
): void => {
  if (isNativeViewerHidden()) {
    void viewer.close();
    return;
  }
  installCleanupListeners();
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
  parkedViewers.delete(key);
  while (parkedViewers.size >= MAX_PARKED_VIEWERS) {
    const oldestKey = parkedViewers.keys().next().value;
    if (!oldestKey) break;
    const oldest = parkedViewers.get(oldestKey)!;
    clearTimeout(oldest.cleanupTimer);
    parkedViewers.delete(oldestKey);
    void oldest.viewer.close();
  }
  const cleanupTimer = setTimeout(() => {
    const parked = parkedViewers.get(key);
    if (parked?.viewer !== viewer) {
      return;
    }
    parkedViewers.delete(key);
    void viewer.close();
  }, employeeSwitch ? EMPLOYEE_SWITCH_GRACE_MS : VIEWER_HANDOFF_GRACE_MS);
  parkedViewers.set(key, { viewer, cleanupTimer, account: getRemoteUserEmail(), employeeSwitch });
};

export const claimCloudflareRealtimeViewer = (key: string): CloudflareRealtimeViewer | null => {
  const parked = parkedViewers.get(key);
  if (!parked) {
    return null;
  }
  parkedViewers.delete(key);
  clearTimeout(parked.cleanupTimer);
  if (parked.account !== getRemoteUserEmail() || !parked.viewer.isReusable ||
      (parked.employeeSwitch && !parked.viewer.canParkForEmployeeSwitch)) {
    void parked.viewer.close();
    return null;
  }
  requestedSourceHandoffs.delete(key);
  return parked.viewer;
};

export const claimPendingCloudflareRealtimeViewer = async (
  key: string,
  isCurrent: () => boolean,
  waitMs = 250
): Promise<CloudflareRealtimeViewer | null> => {
  if (!isCurrent()) return null;
  const claimed = claimCloudflareRealtimeViewer(key);
  if (claimed || !consumeCloudflareRealtimeViewerHandoffRequest(key) || waitMs <= 0) {
    return claimed;
  }

  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await new Promise<void>(resolve => setTimeout(resolve, 16));
    if (!isCurrent()) return null;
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
