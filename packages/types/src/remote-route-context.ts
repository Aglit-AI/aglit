export type RemoteRoutePage = 'new-chat' | 'home' | 'chat' | 'computer' | 'terminal';

export type RemoteRouteKind =
  | 'remote-chat-root'
  | 'remote-chat-session'
  | 'device-root'
  | 'device-computer'
  | 'device-terminal'
  | 'workspace-root'
  | 'workspace-dashboard'
  | 'workspace-chats'
  | 'workspace-chat-session'
  | 'legacy-workspaces'
  | 'public-workspaces'
  | 'unknown';

export type RemoteRouteContext = {
  kind: RemoteRouteKind;
  page: RemoteRoutePage;
  deviceId: string | null;
  workspaceId: string | null;
  sessionId: string | null;
  isRemoteRoute: boolean;
  isDeviceRoute: boolean;
  isWorkspaceRoute: boolean;
  isRemoteChatRoute: boolean;
};

const decodeRouteSegment = (value: string | null | undefined): string | null => {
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

const readQueryValue = (search: string | undefined, key: string): string | null => {
  if (!search) {
    return null;
  }
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    return decodeRouteSegment(params.get(key));
  } catch {
    return null;
  }
};

const buildUnknownRemoteRouteContext = (): RemoteRouteContext => ({
  kind: 'unknown',
  page: 'new-chat',
  deviceId: null,
  workspaceId: null,
  sessionId: null,
  isRemoteRoute: false,
  isDeviceRoute: false,
  isWorkspaceRoute: false,
  isRemoteChatRoute: false,
});

export const getRemoteRouteContext = (pathname: string, search?: string): RemoteRouteContext => {
  const normalizedPathname = (pathname || '').trim() || '/';
  const segments = normalizedPathname.split('/').filter(Boolean);
  const unknown = buildUnknownRemoteRouteContext();

  if (segments.length === 0) {
    return unknown;
  }

  if (segments[0] === 'devices') {
    const routeDeviceId = decodeRouteSegment(segments[1]);
    if (!routeDeviceId) {
      return {
        ...unknown,
        isRemoteRoute: true,
        isDeviceRoute: true,
        kind: 'device-root',
      };
    }

    if (segments[2] === 'workspaces') {
      const routeWorkspaceId = decodeRouteSegment(segments[3]);
      const tail0 = segments[4] ?? null;
      const tail1 = segments[5] ?? null;

      if (tail0 === 'dashboard') {
        return {
          kind: 'workspace-dashboard',
          page: 'home',
          deviceId: routeDeviceId,
          workspaceId: routeWorkspaceId,
          sessionId: null,
          isRemoteRoute: true,
          isDeviceRoute: true,
          isWorkspaceRoute: true,
          isRemoteChatRoute: false,
        };
      }

      if (tail0 === 'chats' && tail1) {
        return {
          kind: 'workspace-chat-session',
          page: 'chat',
          deviceId: routeDeviceId,
          workspaceId: routeWorkspaceId,
          sessionId: decodeRouteSegment(tail1),
          isRemoteRoute: true,
          isDeviceRoute: true,
          isWorkspaceRoute: true,
          isRemoteChatRoute: false,
        };
      }

      if (tail0 === 'chats') {
        return {
          kind: 'workspace-chats',
          page: 'new-chat',
          deviceId: routeDeviceId,
          workspaceId: routeWorkspaceId,
          sessionId: null,
          isRemoteRoute: true,
          isDeviceRoute: true,
          isWorkspaceRoute: true,
          isRemoteChatRoute: false,
        };
      }

      return {
        kind: 'workspace-root',
        page: 'new-chat',
        deviceId: routeDeviceId,
        workspaceId: routeWorkspaceId,
        sessionId: null,
        isRemoteRoute: true,
        isDeviceRoute: true,
        isWorkspaceRoute: true,
        isRemoteChatRoute: false,
      };
    }

    if (segments[2] === 'computer') {
      return {
        kind: 'device-computer',
        page: 'computer',
        deviceId: routeDeviceId,
        workspaceId: null,
        sessionId: null,
        isRemoteRoute: true,
        isDeviceRoute: true,
        isWorkspaceRoute: false,
        isRemoteChatRoute: false,
      };
    }

    if (segments[2] === 'terminal') {
      return {
        kind: 'device-terminal',
        page: 'terminal',
        deviceId: routeDeviceId,
        workspaceId: null,
        sessionId: null,
        isRemoteRoute: true,
        isDeviceRoute: true,
        isWorkspaceRoute: false,
        isRemoteChatRoute: false,
      };
    }

    return {
      kind: 'device-root',
      page: 'new-chat',
      deviceId: routeDeviceId,
      workspaceId: null,
      sessionId: null,
      isRemoteRoute: true,
      isDeviceRoute: true,
      isWorkspaceRoute: false,
      isRemoteChatRoute: false,
    };
  }

  if (segments[0] === 'chats') {
    return {
      kind: segments[1] ? 'remote-chat-session' : 'remote-chat-root',
      page: segments[1] ? 'chat' : 'new-chat',
      deviceId: readQueryValue(search, 'deviceId'),
      workspaceId: readQueryValue(search, 'workspaceId'),
      sessionId: decodeRouteSegment(segments[1]),
      isRemoteRoute: true,
      isDeviceRoute: false,
      isWorkspaceRoute: Boolean(readQueryValue(search, 'workspaceId')),
      isRemoteChatRoute: true,
    };
  }

  if (segments[0] === 'workspaces') {
    return {
      kind: 'legacy-workspaces',
      page: 'new-chat',
      deviceId: readQueryValue(search, 'deviceId'),
      workspaceId: readQueryValue(search, 'workspaceId'),
      sessionId: null,
      isRemoteRoute: true,
      isDeviceRoute: false,
      isWorkspaceRoute: true,
      isRemoteChatRoute: false,
    };
  }

  if (segments[0] === 'remote-access' && segments[1] === 'workspaces') {
    return {
      kind: 'public-workspaces',
      page: 'new-chat',
      deviceId: readQueryValue(search, 'deviceId'),
      workspaceId: readQueryValue(search, 'workspaceId'),
      sessionId: null,
      isRemoteRoute: true,
      isDeviceRoute: false,
      isWorkspaceRoute: true,
      isRemoteChatRoute: false,
    };
  }

  return unknown;
};
