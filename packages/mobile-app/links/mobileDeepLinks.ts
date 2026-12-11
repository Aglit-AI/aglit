import {MOBILE_DEEP_LINK_SCHEME} from '../config/mobileAppIdentity';
import { type ChatModeParam, isValidChatModeParam, parseChatRoute, parseTeamInvitationUrl } from '@aglit-ai/types';

const PRIMARY_DEEP_LINK_SCHEME = MOBILE_DEEP_LINK_SCHEME;
const AGLIT_DEEP_LINK_SCHEMES = new Set(['aglit-ai:', 'aglit-ai-dev:', 'aglit-ai-staging:', `${PRIMARY_DEEP_LINK_SCHEME}:`]);

export const DEFAULT_VOICE_CHAT_MODE: ChatModeParam = 'voice';
export const DEFAULT_TEXT_CHAT_MODE: ChatModeParam = 'chat';

const readQueryParam = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return typeof value[0] === 'string' ? value[0] : undefined;
  }
  return undefined;
};

const parseNativeAglitUrl = (
  url: string
): { host: string; pathname: string; pathParts: string[]; queryParams: Record<string, string> } | null => {
  try {
    const parsed = new URL(url);
    if (!AGLIT_DEEP_LINK_SCHEMES.has(parsed.protocol) || parsed.username || parsed.password || parsed.port) {
      return null;
    }
    const queryParams: Record<string, string> = {};
    parsed.searchParams.forEach((value, key) => {
      queryParams[key] = value;
    });
    return {
      host: parsed.hostname.toLowerCase(),
      pathname: parsed.pathname,
      pathParts: parsed.pathname
        .split('/')
        .filter(Boolean)
        .map(part => decodeURIComponent(part)),
      queryParams,
    };
  } catch {
    return null;
  }
};

export type DeepLinkTarget =
  | { type: 'pipeline'; deviceId: string; employeeId: string; pipelineId: string; runId: string; attemptId: string }
  | { type: 'invitation'; teamId: string }
  | {
      type: 'session';
      employeeId: string;
      sessionId: string;
      mode: ChatModeParam | null;
      deviceId?: string | null;
      audit?: boolean;
      loginToken?: string | null;
      followUp?: string | null;
    }
  | {
      type: 'task';
      taskId: string;
      employeeId?: string | null;
      deviceId?: string | null;
    }
  | {
      type: 'remote-surface';
      deviceId: string;
      surface: 'computer' | 'terminal';
    }
  | {
      type: 'start';
      employeeId?: string | null;
      deviceId?: string | null;
      mode: ChatModeParam;
    }
  | null;

export const buildQuickLaunchUrl = (employeeId: string, mode: ChatModeParam): string => {
  const params = new URLSearchParams();
  if (employeeId) {
    params.set('employeeId', employeeId);
  }
  const host = mode === 'voice' || mode === 'speak' ? 'voice' : 'chat';
  return `${PRIMARY_DEEP_LINK_SCHEME}://${host}?${params.toString()}`;
};

export function parseDeepLink(url: string): DeepLinkTarget {
  const teamId = parseTeamInvitationUrl(url);
  if (teamId) return { type: 'invitation', teamId };
  try {
    if (url.startsWith('/chats?')) {
      const relative = new URL(url, 'https://relative.invalid');
      const chat = parseChatRoute(relative.pathname, relative.searchParams);
      if (!chat?.employeeId || !chat.sessionId || !chat.deviceId) return null;
      const mode = relative.searchParams.get('mode');
      return {
        type: 'session',
        employeeId: chat.employeeId,
        deviceId: chat.deviceId,
        sessionId: chat.sessionId,
        mode: isValidChatModeParam(mode) ? mode : null,
      };
    }
    const parsed = parseNativeAglitUrl(url);
    if (!parsed) {
      return null;
    }
    const { host, pathname, pathParts, queryParams } = parsed;
    const modeParam = readQueryParam(queryParams.mode);
    const mode = isValidChatModeParam(modeParam) ? modeParam : null;
    const deviceId = readQueryParam(queryParams.deviceId) ?? null;
    const audit = readQueryParam(queryParams.audit) === '1';
    const loginToken = readQueryParam(queryParams.loginToken) ?? null;
    const followUp = readQueryParam(queryParams.followup) ?? null;
    const taskId = readQueryParam(queryParams.taskId) ?? null;

    if (host === 'dashboard' && queryParams.settings === 'pipelines') {
      const { employeeId, pipelineId, pipelineRunId: runId, pipelineAttemptId: attemptId } = queryParams;
      if (!deviceId || ![deviceId, employeeId, pipelineId, runId, attemptId].every(value =>
        typeof value === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(value))) return null;
      return { type: 'pipeline', deviceId, employeeId, pipelineId, runId, attemptId };
    }
    if ((host === 'dashboard' || host === 'home') && taskId) {
      return {
        type: 'task',
        taskId,
        employeeId: readQueryParam(queryParams.employeeId) ?? null,
        deviceId,
      };
    }

    if (host === 'voice') {
      const employeeIdFromPath = pathParts[0];
      const employeeIdFromQuery = readQueryParam(queryParams.employeeId);
      return {
        type: 'start',
        employeeId: employeeIdFromPath || employeeIdFromQuery || null,
        deviceId,
        mode: mode ?? DEFAULT_VOICE_CHAT_MODE,
      };
    }

    if (host === 'chat' || host === 'text') {
      const employeeIdFromPath = pathParts[0];
      const employeeIdFromQuery = readQueryParam(queryParams.employeeId);
      return {
        type: 'start',
        employeeId: employeeIdFromPath || employeeIdFromQuery || null,
        deviceId,
        mode: mode ?? DEFAULT_TEXT_CHAT_MODE,
      };
    }

    if (host === 'dashboard' || host === 'home') {
      return {
        type: 'start',
        deviceId,
        mode: mode ?? DEFAULT_TEXT_CHAT_MODE,
      };
    }

    const chat = parseChatRoute(`/${host}${pathname}`, new URL(url).searchParams);
    if (chat) {
      const { employeeId, sessionId, deviceId: chatDeviceId } = chat;
      if (sessionId) return employeeId
        ? { type: 'session', employeeId, sessionId, mode, deviceId: chatDeviceId, audit, loginToken, followUp }
        : null;
      return { type: 'start', employeeId, deviceId: chatDeviceId, mode: mode ?? DEFAULT_TEXT_CHAT_MODE };
    }

    if (host === 'employees' && /^\/[^/]+\/chats(?:\/[^/]+)?\/?$/.test(pathname)) {
      const employeeId = pathParts[0].trim();
      const sessionId = pathParts[2]?.trim();
      if (!employeeId || (pathParts.length === 3 && !sessionId)) return null;
      if (sessionId) return { type: 'session', employeeId, sessionId, mode, deviceId, audit, loginToken, followUp };
      return { type: 'start', employeeId, deviceId, mode: mode ?? DEFAULT_TEXT_CHAT_MODE };
    }

    if (host !== 'session' || pathParts.length < 2) {
      if (host === 'remote' && pathParts.length >= 2) {
        const surface = pathParts[0];
        const deviceId = pathParts.slice(1).join('/');
        if (
          (surface === 'computer' || surface === 'terminal') &&
          typeof deviceId === 'string' &&
          deviceId.trim().length > 0
        ) {
          return {
            type: 'remote-surface',
            surface,
            deviceId,
          };
        }
      }
      return null;
    }

    const employeeId = pathParts[0];
    const sessionId = pathParts[1];
    return {
      type: 'session',
      employeeId,
      sessionId,
      mode,
      deviceId,
      audit,
      loginToken,
      followUp,
    };
  } catch {
    return null;
  }
}
