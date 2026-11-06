import {
  buildRemoteBrowserRoutePath,
  type ChatModeParam,
  isValidChatModeParam,
} from '@aglit-ai/types';

import {
  getRemoteSurfaceHostUrl,
} from '../config/mobileRuntimeConfig';
import { parseCompositeEmployeeId } from './mobileAppHelpers';

const trimNonEmpty = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

type RemoteControlSurface = 'computer' | 'terminal';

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
      deviceId: normalizedDeviceId,
    });
  }
  return buildRemoteBrowserRoutePath('deviceHome', {
    deviceId: normalizedDeviceId,
  });
};

export const buildMobileRemoteSurfacePath = (options: {
  deviceId?: string | null;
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

  return buildCanonicalRemoteDeviceViewPath(deviceId, options.surface);
};

export const buildMobileRemoteSurfaceUrl = (options: {
  deviceId?: string | null;
  surface: RemoteControlSurface;
  urlPath?: string | null;
  sessionId?: string | null;
  employeeId?: string | null;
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
    const employeeId = trimNonEmpty(options.employeeId);
    if (employeeId) {
      url.searchParams.set('employeeId', parseCompositeEmployeeId(employeeId).employeeId);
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
  const employeeId = trimNonEmpty(options.employeeId);
  if (employeeId) {
    url.searchParams.set('employeeId', parseCompositeEmployeeId(employeeId).employeeId);
  }
  const cacheBust = trimNonEmpty(String(options.cacheBust ?? ''));
  if (cacheBust) {
    url.searchParams.set('_mobileSurface', cacheBust);
  }
  return url.toString();
};

export type MobileRemoteChatPathOptions = {
  sessionId?: string | null;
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
  employeeId: string,
  sessionIdOrOptions?: string | MobileRemoteChatPathOptions
): string => {
  const options = normalizeChatOptions(sessionIdOrOptions);
  const parsedAgent = parseCompositeEmployeeId(employeeId);
  const normalizedEmployeeId = trimNonEmpty(parsedAgent.employeeId);
  const deviceId = trimNonEmpty(options.deviceId);
  const sessionId = trimNonEmpty(options.sessionId);
  const params = new URLSearchParams();

  if (normalizedEmployeeId) {
    params.set('employeeId', normalizedEmployeeId);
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
      deviceId: deviceId,
      sessionId,
    });
  } else if (deviceId) {
    path = buildRemoteBrowserRoutePath('deviceChat', {
      deviceId: deviceId,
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
  employeeId: string,
  options?: string | MobileRemoteChatPathOptions
): string => `${resolveMobileRemoteSurfaceHost()}${buildMobileRemoteChatPath(employeeId, options)}`;
