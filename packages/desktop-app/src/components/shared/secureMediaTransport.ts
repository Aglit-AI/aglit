/** Durable proof reads must not inherit the selected chat's retained runtime generation. */
export const fetchDeviceScopedMedia = async (
  path: string,
  selectedDeviceId: string | null | undefined,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<Response | null> => {
  const target = new URL(path, window.location.origin);
  const deviceId = target.searchParams.get('deviceId');
  if (!deviceId || (!target.pathname.includes('/session-assets/') && deviceId === selectedDeviceId)) {
    return null;
  }
  const { requestScopedRemoteRaw } = await import('../../api/scoped-remote-request');
  // A fresh device handshake with no chat pin reaches the active serving generation.
  return requestScopedRemoteRaw({ deviceId }, path, { headers, signal });
};
