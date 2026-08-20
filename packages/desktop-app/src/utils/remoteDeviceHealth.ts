export const REMOTE_DEVICE_REACHABLE_EVENT = 'aglit:remote-device-reachable';

export type RemoteDeviceReachableEventDetail = {
  deviceId: string | null;
  workspaceId: string | null;
  source: 'desktop-video';
};

const REACHABLE_EVENT_MIN_INTERVAL_MS = 2_000;
const lastReachableEventAtByScope = new Map<string, number>();

export const reportRemoteDeviceReachable = (
  detail: RemoteDeviceReachableEventDetail
): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const scopeKey = `${detail.deviceId ?? ''}:${detail.workspaceId ?? ''}:${detail.source}`;
  const now = Date.now();
  const lastReportedAt = lastReachableEventAtByScope.get(scopeKey) ?? 0;
  if (now - lastReportedAt < REACHABLE_EVENT_MIN_INTERVAL_MS) {
    return;
  }
  lastReachableEventAtByScope.set(scopeKey, now);
  window.dispatchEvent(
    new CustomEvent<RemoteDeviceReachableEventDetail>(REMOTE_DEVICE_REACHABLE_EVENT, { detail })
  );
};
