export const REMOTE_DESKTOP_HOST_DEFAULT_SESSION_ID = 'remote-desktop-host';

export const isDedicatedRemoteDesktopHostPath = (pathname: string): boolean =>
  pathname === '/remote-desktop-host' || pathname.startsWith('/remote-desktop-host/');

export const isDefaultSelfViewerSessionId = (sessionId?: string | null): boolean => {
  const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  return (
    normalizedSessionId === REMOTE_DESKTOP_HOST_DEFAULT_SESSION_ID ||
    (normalizedSessionId.startsWith('stream-only-') &&
      normalizedSessionId.includes('-default-device-') &&
      normalizedSessionId.endsWith('-root-agent'))
  );
};
