import {
  buildRemoteBrowserRoutePath,
  type ChatModeParam,
  isValidChatModeParam,
} from '@aglit-ai/types';

import {
  getRemoteSurfaceHostUrl,
} from '../config/mobileRuntimeConfig';
import { parseCompositeAgentId } from './mobileAppHelpers';

const trimNonEmpty = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const parseWorkspaceIdFromScopedAgentId = (
  agentId: string | null | undefined
): string | null => {
  const trimmed = trimNonEmpty(agentId);
  if (!trimmed || !trimmed.startsWith('ws_')) {
    return null;
  }
  const separatorIndex = trimmed.indexOf('-');
  if (separatorIndex <= 3) {
    return null;
  }
  return trimNonEmpty(trimmed.slice(3, separatorIndex));
};

type RemoteWorkspaceSurface = 'new-chat' | 'home' | 'chat' | 'container' | 'computer' | 'terminal';
type RemoteControlSurface = 'computer' | 'terminal';

const appendRouteQuery = (path: string, key: string, value: string): string => {
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
};

export const buildCanonicalRemoteWorkspacePath = (options: {
  deviceId: string;
  workspaceId: string;
}): string => {
  const deviceId = trimNonEmpty(options.deviceId);
  const workspaceId = trimNonEmpty(options.workspaceId);
  if (!deviceId || !workspaceId) {
    throw new Error('Canonical remote workspace paths require both deviceId and workspaceId.');
  }

  return appendRouteQuery(
    buildRemoteBrowserRoutePath('deviceHome', { employeeId: deviceId }),
    'workspaceId',
    workspaceId
  );
};

export const buildCanonicalRemoteDeviceViewPath = (
  deviceId: string,
  surface?: 'computer' | 'terminal'
): string => {
  const normalizedDeviceId = trimNonEmpty(deviceId);
  if (!normalizedDeviceId) {
    throw new Error('Canonical remote device paths require deviceId.');
  }
  if (surface === 'computer' || surface === 'terminal') {
    return buildRemoteBrowserRoutePath('deviceChat', {
      employeeId: normalizedDeviceId,
    });
  }
  return buildRemoteBrowserRoutePath('deviceHome', {
    employeeId: normalizedDeviceId,
  });
};

export const buildCanonicalRemoteWorkspaceViewPath = (options: {
  deviceId: string;
  workspaceId: string;
  surface?: RemoteWorkspaceSurface;
  sessionId?: string | null;
}): string => {
  const basePath = buildCanonicalRemoteWorkspacePath(options);
  if (options.surface === 'home') {
    return basePath;
  }
  if (
    options.surface === 'container' ||
    options.surface === 'computer' ||
    options.surface === 'terminal'
  ) {
    return appendRouteQuery(
      buildRemoteBrowserRoutePath('deviceChat', { employeeId: options.deviceId }),
      'workspaceId',
      options.workspaceId
    );
  }
  const sessionId = trimNonEmpty(options.sessionId);
  if (options.surface === 'chat' && sessionId) {
    return appendRouteQuery(
      buildRemoteBrowserRoutePath('deviceChatSession', {
        employeeId: options.deviceId,
        sessionId,
      }),
      'workspaceId',
      options.workspaceId
    );
  }
  return appendRouteQuery(
    buildRemoteBrowserRoutePath('deviceChat', { employeeId: options.deviceId }),
    'workspaceId',
    options.workspaceId
  );
};

export const buildCanonicalRemoteWorkspaceSurfacePath = (options: {
  deviceId: string;
  workspaceId: string;
  surface: RemoteControlSurface;
}): string => buildCanonicalRemoteWorkspaceViewPath(options);

export const buildMobileRemoteSurfacePath = (options: {
  deviceId?: string | null;
  workspaceId?: string | null;
  surface: RemoteControlSurface;
  urlPath?: string | null;
}): string => {
  const explicitPath = trimNonEmpty(options.urlPath);
  if (explicitPath) {
    return explicitPath;
  }

  const deviceId = trimNonEmpty(options.deviceId);
  if (!deviceId) {
    throw new Error('Remote surface paths require deviceId.');
  }

  const workspaceId = trimNonEmpty(options.workspaceId);
  if (!workspaceId) {
    return buildCanonicalRemoteDeviceViewPath(deviceId, options.surface);
  }
  return buildCanonicalRemoteWorkspaceSurfacePath({
    deviceId,
    workspaceId,
    surface: options.surface,
  });
};

export const buildMobileRemoteSurfaceUrl = (options: {
  deviceId?: string | null;
  workspaceId?: string | null;
  surface: RemoteControlSurface;
  urlPath?: string | null;
  sessionId?: string | null;
  agentId?: string | null;
  cacheBust?: string | number | null;
}): string => {
  const explicitPath = trimNonEmpty(options.urlPath);
  if (explicitPath && /^https?:\/\//i.test(explicitPath)) {
    const sourceUrl = new URL(explicitPath);
    const url = new URL(
      `${sourceUrl.pathname}${sourceUrl.search}${sourceUrl.hash}`,
      getRemoteSurfaceHostUrl()
    );
    url.searchParams.set('client', 'mobile');
    url.searchParams.set('embed', 'mobile');
    const sessionId = trimNonEmpty(options.sessionId);
    if (sessionId) {
      url.searchParams.set('sessionId', sessionId);
    }
    const agentId = trimNonEmpty(options.agentId);
    if (agentId) {
      url.searchParams.set('agentId', parseCompositeAgentId(agentId).agentId);
    }
    const cacheBust = trimNonEmpty(String(options.cacheBust ?? ''));
    if (cacheBust) {
      url.searchParams.set('_mobileSurface', cacheBust);
    }
    return url.toString();
  }
  const url = new URL(`${getRemoteSurfaceHostUrl()}${buildMobileRemoteSurfacePath(options)}`);
  url.searchParams.set('client', 'mobile');
  url.searchParams.set('embed', 'mobile');
  const sessionId = trimNonEmpty(options.sessionId);
  if (sessionId) {
    url.searchParams.set('sessionId', sessionId);
  }
  const agentId = trimNonEmpty(options.agentId);
  if (agentId) {
    url.searchParams.set('agentId', parseCompositeAgentId(agentId).agentId);
  }
  const cacheBust = trimNonEmpty(String(options.cacheBust ?? ''));
  if (cacheBust) {
    url.searchParams.set('_mobileSurface', cacheBust);
  }
  return url.toString();
};

export type MobileRemoteChatPathOptions = {
  sessionId?: string | null;
  workspaceId?: string | null;
  title?: string | null;
  context?: string | null;
  examplePhraseFilter?: string | string[] | null;
  mode?: ChatModeParam | null;
  deviceId?: string | null;
  audit?: boolean | null;
  loginToken?: string | null;
  cacheBust?: string | number | null;
};

const normalizeChatOptions = (
  sessionIdOrOptions?: string | MobileRemoteChatPathOptions
): MobileRemoteChatPathOptions => {
  if (!sessionIdOrOptions) {
    return {};
  }
  if (typeof sessionIdOrOptions === 'string') {
    return { sessionId: sessionIdOrOptions };
  }
  return sessionIdOrOptions;
};

const appendChatContextParams = (
  params: URLSearchParams,
  options: MobileRemoteChatPathOptions
): void => {
  const title = trimNonEmpty(options.title);
  if (title) {
    params.set('title', title);
  }
  const context = trimNonEmpty(options.context);
  if (context) {
    params.set('context', context);
  }
  if (isValidChatModeParam(options.mode)) {
    params.set('mode', options.mode);
  }
  const filters = Array.isArray(options.examplePhraseFilter)
    ? options.examplePhraseFilter
    : options.examplePhraseFilter
      ? [options.examplePhraseFilter]
      : [];
  filters
    .map(trimNonEmpty)
    .filter((value): value is string => Boolean(value))
    .forEach(filter => params.append('examplePhraseFilter', filter));
};

export const buildMobileRemoteChatPath = (
  agentId: string,
  sessionIdOrOptions?: string | MobileRemoteChatPathOptions
): string => {
  const options = normalizeChatOptions(sessionIdOrOptions);
  const parsedAgent = parseCompositeAgentId(agentId);
  const normalizedAgentId = trimNonEmpty(parsedAgent.agentId);
  const deviceId = trimNonEmpty(options.deviceId);
  const workspaceId = trimNonEmpty(options.workspaceId);
  const sessionId = trimNonEmpty(options.sessionId);
  const params = new URLSearchParams();

  if (normalizedAgentId) {
    params.set('agentId', normalizedAgentId);
  }
  if (workspaceId) {
    params.set('workspaceId', workspaceId);
  }
  appendChatContextParams(params, options);
  if (options.audit === true) {
    params.set('audit', '1');
  }
  const loginToken = trimNonEmpty(options.loginToken);
  if (loginToken) {
    params.set('loginToken', loginToken);
  }
  const cacheBust = trimNonEmpty(String(options.cacheBust ?? ''));
  if (cacheBust) {
    params.set('_mobileSurface', cacheBust);
  }
  params.set('client', 'mobile');

  let path: string;
  if (deviceId && sessionId) {
    path = buildRemoteBrowserRoutePath('deviceChatSession', {
      employeeId: deviceId,
      sessionId,
    });
  } else if (deviceId) {
    path = buildRemoteBrowserRoutePath('deviceChat', {
      employeeId: deviceId,
    });
  } else {
    path = '/remote-access';
    if (sessionId) {
      params.set('sessionId', sessionId);
    }
  }

  const query = params.toString();
  return query ? `${path}?${query}` : path;
};

const resolveMobileRemoteSurfaceHost = (): string => {
  const host = getRemoteSurfaceHostUrl().replace(/\/+$/, '').trim();
  return host.length > 0 ? host : 'https://console.aglit.app';
};

export const buildMobileRemoteChatUrl = (
  agentId: string,
  options?: string | MobileRemoteChatPathOptions
): string => `${resolveMobileRemoteSurfaceHost()}${buildMobileRemoteChatPath(agentId, options)}`;
