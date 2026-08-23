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

const readTrimmedId = (value?: string | null): string =>
  typeof value === 'string' ? value.trim() : '';

export const resolveSelectedRemoteDesktopDeviceId = ({
  headerDeviceId,
  routeDeviceId,
  scopeDeviceId,
}: {
  headerDeviceId?: string | null;
  routeDeviceId?: string | null;
  scopeDeviceId?: string | null;
}): string | null => {
  return (
    readTrimmedId(headerDeviceId) ||
    readTrimmedId(routeDeviceId) ||
    readTrimmedId(scopeDeviceId) ||
    null
  );
};

export const liveStreamSessionBelongsToRemoteDevice = ({
  sessionId,
  deviceId,
}: {
  sessionId?: string | null;
  deviceId?: string | null;
}): boolean => {
  const normalizedSessionId = readTrimmedId(sessionId);
  if (!normalizedSessionId) {
    return false;
  }
  const normalizedDeviceId = readTrimmedId(deviceId);
  if (!normalizedDeviceId) {
    return true;
  }
  return normalizedSessionId.includes(normalizedDeviceId);
};
