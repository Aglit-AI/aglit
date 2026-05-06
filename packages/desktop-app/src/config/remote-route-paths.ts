import { matchPath } from 'react-router-dom';

export const REMOTE_WORKSPACE_DEVICES_PATH_PREFIX = '/devices';
export const REMOTE_CHAT_ROUTE_PATH_PREFIX = '/chats';
export const REMOTE_WORKSPACE_LEGACY_PATH_PREFIX = '/workspaces';
export const REMOTE_WORKSPACE_PUBLIC_PATH_PREFIX = '/remote-access/workspaces';

export type RemoteRoutePage = 'new-chat' | 'home' | 'chat' | 'computer' | 'terminal';

const decodeRouteSegment = (value: string | undefined): string | null => {
  if (!value) {
    return null;
  }
  try {
    const decoded = decodeURIComponent(value).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
};

export const extractRemoteWorkspaceRouteParams = (
  pathname: string
): {
  deviceId: string | null;
  workspaceId: string | null;
} | null => {
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length < 2 || segments[0] !== 'devices') {
    return null;
  }
  if (segments.length >= 3 && segments[2] !== 'workspaces') {
    return null;
  }

  return {
    deviceId: decodeRouteSegment(segments[1]),
    workspaceId: segments[2] === 'workspaces' ? decodeRouteSegment(segments[3]) : null,
  };
};

export const isRemoteWorkspaceRoutePath = (pathname: string): boolean =>
  Boolean(extractRemoteWorkspaceRouteParams(pathname)) ||
  pathname === REMOTE_WORKSPACE_LEGACY_PATH_PREFIX ||
  pathname.startsWith(`${REMOTE_WORKSPACE_LEGACY_PATH_PREFIX}/`) ||
  pathname === REMOTE_WORKSPACE_PUBLIC_PATH_PREFIX ||
  pathname.startsWith(`${REMOTE_WORKSPACE_PUBLIC_PATH_PREFIX}/`);

export const isRemoteDeviceRoutePath = (pathname: string): boolean => {
  const segments = pathname.split('/').filter(Boolean);
  return (
    segments.length >= 3 &&
    segments[0] === 'devices' &&
    (segments[2] === 'computer' || segments[2] === 'terminal')
  );
};

export const isRemoteChatRoutePath = (pathname: string): boolean =>
  pathname === REMOTE_CHAT_ROUTE_PATH_PREFIX ||
  pathname.startsWith(`${REMOTE_CHAT_ROUTE_PATH_PREFIX}/`);

export const isCanonicalRemoteRoutePath = (pathname: string): boolean =>
  isRemoteWorkspaceRoutePath(pathname) ||
  isRemoteDeviceRoutePath(pathname) ||
  isRemoteChatRoutePath(pathname);

export const REMOTE_ROUTE_PATTERNS = {
  remoteChat: REMOTE_CHAT_ROUTE_PATH_PREFIX,
  remoteChatSession: `${REMOTE_CHAT_ROUTE_PATH_PREFIX}/:sessionId`,
  workspaceNewChat: `${REMOTE_WORKSPACE_DEVICES_PATH_PREFIX}/:deviceId/workspaces/:workspaceId/chats`,
  workspaceChatSession: `${REMOTE_WORKSPACE_DEVICES_PATH_PREFIX}/:deviceId/workspaces/:workspaceId/chats/:sessionId`,
  workspaceDashboard: `${REMOTE_WORKSPACE_DEVICES_PATH_PREFIX}/:deviceId/workspaces/:workspaceId/dashboard`,
  deviceComputer: `${REMOTE_WORKSPACE_DEVICES_PATH_PREFIX}/:deviceId/computer`,
  deviceTerminal: `${REMOTE_WORKSPACE_DEVICES_PATH_PREFIX}/:deviceId/terminal`,
} as const;

export const matchRemoteRoute = (
  pathname: string
): {
  page: RemoteRoutePage;
  sessionId: string | null;
  deviceId: string | null;
  workspaceId: string | null;
} => {
  const normalizedPath = pathname || '';

  const workspaceChatSession = matchPath(
    { path: REMOTE_ROUTE_PATTERNS.workspaceChatSession, end: true },
    normalizedPath
  );
  if (workspaceChatSession) {
    return {
      page: 'chat',
      sessionId: decodeRouteSegment(workspaceChatSession.params.sessionId) ?? null,
      deviceId: decodeRouteSegment(workspaceChatSession.params.deviceId) ?? null,
      workspaceId: decodeRouteSegment(workspaceChatSession.params.workspaceId) ?? null,
    };
  }

  const workspaceNewChat = matchPath(
    { path: REMOTE_ROUTE_PATTERNS.workspaceNewChat, end: true },
    normalizedPath
  );
  if (workspaceNewChat) {
    return {
      page: 'new-chat',
      sessionId: null,
      deviceId: decodeRouteSegment(workspaceNewChat.params.deviceId) ?? null,
      workspaceId: decodeRouteSegment(workspaceNewChat.params.workspaceId) ?? null,
    };
  }

  const workspaceDashboard = matchPath(
    { path: REMOTE_ROUTE_PATTERNS.workspaceDashboard, end: true },
    normalizedPath
  );
  if (workspaceDashboard) {
    return {
      page: 'home',
      sessionId: null,
      deviceId: decodeRouteSegment(workspaceDashboard.params.deviceId) ?? null,
      workspaceId: decodeRouteSegment(workspaceDashboard.params.workspaceId) ?? null,
    };
  }

  const deviceComputer = matchPath(
    { path: REMOTE_ROUTE_PATTERNS.deviceComputer, end: true },
    normalizedPath
  );
  if (deviceComputer) {
    return {
      page: 'computer',
      sessionId: null,
      deviceId: decodeRouteSegment(deviceComputer.params.deviceId) ?? null,
      workspaceId: null,
    };
  }

  const deviceTerminal = matchPath(
    { path: REMOTE_ROUTE_PATTERNS.deviceTerminal, end: true },
    normalizedPath
  );
  if (deviceTerminal) {
    return {
      page: 'terminal',
      sessionId: null,
      deviceId: decodeRouteSegment(deviceTerminal.params.deviceId) ?? null,
      workspaceId: null,
    };
  }

  const remoteChatSession = matchPath(
    { path: REMOTE_ROUTE_PATTERNS.remoteChatSession, end: true },
    normalizedPath
  );
  if (remoteChatSession) {
    return {
      page: 'chat',
      sessionId: decodeRouteSegment(remoteChatSession.params.sessionId) ?? null,
      deviceId: null,
      workspaceId: null,
    };
  }

  const remoteChat = matchPath(
    { path: REMOTE_ROUTE_PATTERNS.remoteChat, end: true },
    normalizedPath
  );
  if (remoteChat) {
    return {
      page: 'new-chat',
      sessionId: null,
      deviceId: null,
      workspaceId: null,
    };
  }

  return {
    page: 'new-chat',
    sessionId: null,
    deviceId: null,
    workspaceId: null,
  };
};
