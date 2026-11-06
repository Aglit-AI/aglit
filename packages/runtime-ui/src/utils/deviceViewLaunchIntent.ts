/** Presentation intent only. The registered inventory and native session still authorize access. */
export function readDeviceViewLaunchIntent(scope: {
  agentId?: string | null;
  employeeId?: string | null;
}): { registeredDeviceId: string | null; fullscreen: boolean } {
  const empty = { registeredDeviceId: null, fullscreen: false };
  if (typeof window === 'undefined') return empty;
  const url = new URL(window.location.href);
  const requestedAgent = url.searchParams.get('agentId')?.trim();
  if (requestedAgent && requestedAgent !== scope.agentId) return empty;
  const employeePath = /^\/employees\/([^/]+)(?:\/|$)/.exec(url.pathname);
  if (employeePath && scope.employeeId) {
    try { if (decodeURIComponent(employeePath[1]) !== scope.employeeId) return empty; }
    catch { return empty; }
  }
  const value = url.searchParams.get('registeredDeviceId')?.trim();
  return {
    registeredDeviceId: value && /^[A-Za-z0-9._:-]{1,128}$/.test(value) ? value : null,
    fullscreen: url.searchParams.get('desktopFullscreen') === '1',
  };
}


/** Keep an explicit device-view link aligned with a user-selected registered target. */
export function updateDeviceViewSelection(deviceId: string): void {
  if (typeof window === 'undefined' || !/^[A-Za-z0-9._:-]{1,128}$/.test(deviceId)) return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has('registeredDeviceId')) return;
  url.searchParams.set('registeredDeviceId', deviceId);
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}
