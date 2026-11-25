import { matchRemoteRoute } from '../config/remote-route-paths';

/** Asks the page already streaming an employee's device to expand that desktop in place. */
export const EXPAND_DEVICE_DESKTOP_EVENT = 'aglit:expand-device-desktop';

const validDeviceId = (value: string | null | undefined): value is string =>
  Boolean(value && /^[A-Za-z0-9._:-]{1,128}$/.test(value));

type DeviceViewScope = {
  employeeId?: string | null;
  deviceId?: string | null;
};

function getDeviceViewRoute(scope: DeviceViewScope) {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  const route = matchRemoteRoute(url.pathname, url.search);
  const resolved = window.history.state?.aglitRemoteRouteScope;
  if (route.routeId === 'deviceHome' && route.deviceId && route.deviceId === scope.deviceId) return { url, route };
  if (route.routeId !== 'employeeChat' || !scope.employeeId) return null;
  if (route.employeeId && route.employeeId !== scope.employeeId) return null;
  if (!route.employeeId && (route.sessionId || !scope.deviceId || resolved?.employeeId !== scope.employeeId)) return null;
  if (resolved?.employeeId === scope.employeeId && resolved.deviceId && resolved.deviceId !== scope.deviceId) return null;
  return { url, route };
}

/** The registered inventory and original runtime still authorize the viewer. */
export function readDeviceViewLaunchIntent(scope: DeviceViewScope): { registeredDeviceId: string | null; fullscreen: boolean } {
  const scopedRoute = getDeviceViewRoute(scope);
  if (!scopedRoute) return { registeredDeviceId: null, fullscreen: false };
  const { url } = scopedRoute;
  const value = url.searchParams.get('deviceId')?.trim();
  return {
    registeredDeviceId: validDeviceId(value) && value !== scope.deviceId ? value : null,
    fullscreen: url.searchParams.get('desktopFullscreen') === '1',
  };
}

export function updateDeviceViewFullscreen(scope: DeviceViewScope, fullscreen: boolean, selectedDeviceId?: string | null): void {
  const scopedRoute = getDeviceViewRoute(scope);
  if (!scopedRoute) return;
  const { url, route } = scopedRoute;
  const previous = url.href;
  if (fullscreen) {
    if (route.routeId === 'employeeChat' && scope.employeeId) {
      if (!route.employeeId) url.searchParams.set('employeeId', scope.employeeId);
      if (validDeviceId(selectedDeviceId) && selectedDeviceId !== scope.deviceId) {
        url.searchParams.set('deviceId', selectedDeviceId);
      }
    }
    url.searchParams.set('desktopFullscreen', '1');
  } else if (url.searchParams.has('desktopFullscreen')) {
    url.searchParams.delete('desktopFullscreen');
  }
  if (url.href !== previous) window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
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
