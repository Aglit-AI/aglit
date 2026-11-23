// Old /code links open Projects. Imported first so every route reader sees /projects,
// which keeps its computer in history state rather than in the URL.
if (typeof window !== 'undefined' && /^\/code\/*$/.test(window.location.pathname)) {
  const url = new URL(window.location.href);
  const deviceId = url.searchParams.get('deviceId')?.trim() || null;
  url.searchParams.delete('deviceId');
  window.history.replaceState(deviceId ? {
    ...window.history.state,
    aglitRemoteRouteScope: { deviceId, employeeId: null, sessionId: null },
  } : window.history.state, '', `/projects${url.search}${url.hash}`);
}
