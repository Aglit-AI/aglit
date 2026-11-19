import {
  buildRemoteBrowserRoutePath,
  buildEmployeeChatPath,
  type ChatModeParam,
  isValidChatModeParam,
} from '@aglit-ai/types';

import {
  getRemoteSurfaceHostUrl,
} from '../config/mobileRuntimeConfig';
import { parseCompositeEmployeeId } from './mobileAppHelpers';
import type { PipelineNavigationTarget } from '../types/mobileApp';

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
  _surface?: 'computer' | 'terminal'
): string => {
  const normalizedDeviceId = trimNonEmpty(deviceId);
  if (!normalizedDeviceId) {
    throw new Error('Canonical remote device paths require deviceId.');
  }
  return buildRemoteBrowserRoutePath('deviceHome', {
    deviceId: normalizedDeviceId,
  });
};

export const buildMobileRemoteSurfacePath = (options: {
  deviceId?: string | null;
  surface: RemoteControlSurface;
  urlPath?: string | null;
  employeeId?: string | null;
}): string => {
  const explicitPath = trimNonEmpty(options.urlPath);
  if (explicitPath) {
    return explicitPath;
  }

  const deviceId = trimNonEmpty(options.deviceId);
  if (!deviceId) {
    throw new Error('Remote surface paths require deviceId.');
  }

  const employeeId = parseCompositeEmployeeId(options.employeeId ?? '').employeeId;
  return employeeId ? buildEmployeeChatPath(employeeId, { deviceId })
    : buildCanonicalRemoteDeviceViewPath(deviceId, options.surface);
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
    if (employeeId && !url.pathname.startsWith('/employees/')) {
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
  if (employeeId && !url.pathname.startsWith('/employees/')) {
    url.searchParams.set('employeeId', parseCompositeEmployeeId(employeeId).employeeId);
  }
  const cacheBust = trimNonEmpty(String(options.cacheBust ?? ''));
  if (cacheBust) {
    url.searchParams.set('_mobileSurface', cacheBust);
  }
  return url.toString();
};

export type MobileRemoteChatPathOptions = {
  pipeline?: PipelineNavigationTarget;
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

  if (deviceId && normalizedEmployeeId) params.set('deviceId', deviceId);
  appendChatContextParams(params, options);
  if (options.pipeline) {
    params.set('settings', 'pipelines');
    params.set('pipelineId', options.pipeline.pipelineId);
    params.set('pipelineRunId', options.pipeline.runId);
    params.set('pipelineAttemptId', options.pipeline.attemptId);
  }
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
  if (normalizedEmployeeId) {
    path = buildEmployeeChatPath(normalizedEmployeeId, { sessionId });
  } else {
    path = deviceId ? buildCanonicalRemoteDeviceViewPath(deviceId) : '/remote-access';
    if (sessionId) params.set('sessionId', sessionId);
  }

  const query = params.toString();
  return query ? `${path}?${query}` : path;
};

export const buildMobileRemoteChatUrl = (
  employeeId: string,
  options?: string | MobileRemoteChatPathOptions
): string => `${getRemoteSurfaceHostUrl()}${buildMobileRemoteChatPath(employeeId, options)}`;
