export const REMOTE_DESKTOP_HOST_DEFAULT_SESSION_ID = 'remote-desktop-host';

export const isDedicatedRemoteDesktopHostPath = (pathname: string): boolean =>
  pathname === '/remote-desktop-host' || pathname.startsWith('/remote-desktop-host/');

export const isIsolatedRemoteDesktopHostRenderer = (
  location?: { pathname?: string | null; search?: string | null } | null
): boolean => {
  const pathname = typeof location?.pathname === 'string' ? location.pathname : '';
  if (
    isDedicatedRemoteDesktopHostPath(pathname) ||
    pathname === '/host-remote-desktop' ||
    pathname.startsWith('/host-remote-desktop/')
  ) {
    return true;
  }
  const search = typeof location?.search === 'string' ? location.search : '';
  try {
    return new URLSearchParams(search).get('aglitRemoteDesktopHost') === '1';
  } catch {
    return false;
  }
};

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

export const buildRemoteDesktopStreamSessionId = ({
  agentId,
  deviceId,
  remoteScoped,
  workspaceId,
}: {
  agentId?: string | null;
  deviceId?: string | null;
  remoteScoped: boolean;
  workspaceId?: string | null;
}): string =>
  [
    'stream-only',
    readTrimmedId(workspaceId) || 'workspace',
    readTrimmedId(deviceId) || 'device',
    // Remote desktop is a workspace/device source shared by chat presentations.
    // Keep the local Electron suffix for its legacy self-viewer detection only.
    ...(remoteScoped ? [] : [readTrimmedId(agentId) || 'agent']),
  ]
    .join('-')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 180);

/** Device desktop media is shared by chat presentations and late agent metadata. */
export const isDeviceScopedRemoteDesktopStream = (scope: {
  deviceId?: string | null;
  workspaceId?: string | null;
  sessionId?: string | null;
  streamType: string;
}): boolean =>
  scope.streamType === 'desktop' &&
  Boolean(readTrimmedId(scope.deviceId) && readTrimmedId(scope.workspaceId)) &&
  scope.sessionId === buildRemoteDesktopStreamSessionId({ ...scope, remoteScoped: true });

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
    readTrimmedId(routeDeviceId) ||
    readTrimmedId(headerDeviceId) ||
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
