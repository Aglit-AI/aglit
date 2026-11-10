type CapturedDeviceView = {
  employeeId: string;
  nativeDeviceId: string;
  registeredDeviceId: string;
  fullscreen: boolean;
};
let capturedLaunchIntent: CapturedDeviceView | null = null;

/** Capture only presentation IDs before startup normalizes the route. No authentication material. */
export function captureDeviceViewLaunchIntent(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  const nativePath = /^\/devices\/([^/]+)(?:\/|$)/.exec(url.pathname);
  const employeeId = url.searchParams.get('employeeId')?.trim();
  const registeredDeviceId = url.searchParams.get('registeredDeviceId')?.trim();
  if (!nativePath || !employeeId || !registeredDeviceId ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(registeredDeviceId)) return;
  try {
    capturedLaunchIntent = { employeeId, nativeDeviceId: decodeURIComponent(nativePath[1]),
      registeredDeviceId, fullscreen: url.searchParams.get('desktopFullscreen') === '1' };
  } catch { /* A malformed route cannot select a device. */ }
}

/** Presentation intent only. The registered inventory and native session still authorize access. */
export function readDeviceViewLaunchIntent(scope: {
  employeeId?: string | null;
  deviceId?: string | null;
}): { registeredDeviceId: string | null; fullscreen: boolean } {
  const empty = { registeredDeviceId: null, fullscreen: false };
  if (typeof window === 'undefined') return empty;
  const url = new URL(window.location.href);
  const requestedEmployee = url.searchParams.get('employeeId')?.trim();
  if (requestedEmployee && requestedEmployee !== scope.employeeId) return empty;
  const devicePath = /^\/devices\/([^/]+)(?:\/|$)/.exec(url.pathname);
  if (devicePath && scope.deviceId) {
    try { if (decodeURIComponent(devicePath[1]) !== scope.deviceId) return empty; }
    catch { return empty; }
  }
  if (!url.searchParams.has('registeredDeviceId') && capturedLaunchIntent &&
      capturedLaunchIntent.employeeId === scope.employeeId &&
      capturedLaunchIntent.nativeDeviceId === scope.deviceId) {
    return { registeredDeviceId: capturedLaunchIntent.registeredDeviceId,
      fullscreen: capturedLaunchIntent.fullscreen };
  }
  const value = url.searchParams.get('registeredDeviceId')?.trim();
  return {
    registeredDeviceId: value && /^[A-Za-z0-9._:-]{1,128}$/.test(value) ? value : null,
    fullscreen: url.searchParams.get('desktopFullscreen') === '1',
  };
}


/** Keep device-view links aligned with a user-selected registered target. */
export function updateDeviceViewSelection(deviceId: string, scope?: {
  deviceId?: string | null;
  employeeId?: string | null;
}): void {
  if (typeof window === 'undefined' || !/^[A-Za-z0-9._:-]{1,128}$/.test(deviceId)) return;
  const url = new URL(window.location.href);
  const nativePath = /^\/devices\/([^/]+)(?:\/|$)/.exec(url.pathname);
  if (!nativePath) return;
  try {
    if (scope && (!scope.deviceId || decodeURIComponent(nativePath[1]) !== scope.deviceId)) return;
  } catch { return; }
  const requestedEmployee = url.searchParams.get('employeeId')?.trim();
  if (scope && requestedEmployee && requestedEmployee !== scope.employeeId) return;
  if (capturedLaunchIntent && /^\/devices\/([^/]+)(?:\/|$)/.exec(url.pathname)?.[1] ===
      encodeURIComponent(capturedLaunchIntent.nativeDeviceId))
    capturedLaunchIntent = { ...capturedLaunchIntent, registeredDeviceId: deviceId };
  // A normal device view may not have a selection parameter yet. Add it when
  // the user chooses a device so reloading or sharing restores that target.
  url.searchParams.set('registeredDeviceId', deviceId);
  if (scope?.employeeId) url.searchParams.set('employeeId', scope.employeeId);
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}
