import { matchRemoteRoute } from '../config/remote-route-paths';

/** Asks the page already streaming an employee's device to expand that desktop in place. */
export const EXPAND_DEVICE_DESKTOP_EVENT = 'aglit:expand-device-desktop';

const validDeviceId = (value: string | null | undefined): value is string =>
  Boolean(value && /^[A-Za-z0-9._:-]{1,128}$/.test(value));

/** The registered inventory and original runtime still authorize the viewer. */
export function readDeviceViewLaunchIntent(scope: {
  employeeId?: string | null;
  deviceId?: string | null;
}): { registeredDeviceId: string | null; fullscreen: boolean } {
  const empty = { registeredDeviceId: null, fullscreen: false };
  if (typeof window === 'undefined') return empty;
  const url = new URL(window.location.href);
  const route = matchRemoteRoute(url.pathname, url.search);
  const resolved = window.history.state?.aglitRemoteRouteScope;
  if (!route.employeeId || route.employeeId !== scope.employeeId ||
      (resolved?.employeeId === route.employeeId && resolved.deviceId && resolved.deviceId !== scope.deviceId)) return empty;
  const value = url.searchParams.get('deviceId')?.trim();
  return {
    registeredDeviceId: validDeviceId(value) && value !== scope.deviceId ? value : null,
    fullscreen: url.searchParams.get('desktopFullscreen') === '1',
  };
}

/** Persist only a non-default viewer selection for this employee. */
export function updateDeviceViewSelection(deviceId: string, scope?: {
  deviceId?: string | null;
  employeeId?: string | null;
}): void {
  if (typeof window === 'undefined' || !validDeviceId(deviceId) || !scope?.employeeId) return;
  const url = new URL(window.location.href);
  const route = matchRemoteRoute(url.pathname, url.search);
  const resolved = window.history.state?.aglitRemoteRouteScope;
  const defaultChat = route.routeId === 'employeeChat' && !route.employeeId && !route.sessionId &&
    scope.deviceId && resolved?.employeeId === scope.employeeId && resolved.deviceId === scope.deviceId;
  if (!defaultChat && route.employeeId !== scope.employeeId) return;
  if (resolved?.employeeId === scope.employeeId && resolved.deviceId && resolved.deviceId !== scope.deviceId) return;
  if (deviceId === scope.deviceId) url.searchParams.delete('deviceId');
  else {
    url.searchParams.set('employeeId', scope.employeeId);
    url.searchParams.set('deviceId', deviceId);
  }
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}
