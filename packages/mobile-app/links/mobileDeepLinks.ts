import {MOBILE_DEEP_LINK_SCHEME} from '../config/mobileAppIdentity';
import { type ChatModeParam, isValidChatModeParam, parseTeamInvitationUrl } from '@aglit-ai/types';

const AGLIT_DEEP_LINK_PREFIXES = ['aglit-ai://', 'aglit-ai-dev://', 'aglit-ai-staging://'];
const PRIMARY_DEEP_LINK_SCHEME = MOBILE_DEEP_LINK_SCHEME;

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
): { host: string; pathParts: string[]; queryParams: Record<string, string> } | null => {
  try {
    const parsed = new URL(url);
    if (!['aglit-ai:', 'aglit-ai-dev:', 'aglit-ai-staging:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.port) {
      return null;
    }
    const queryParams: Record<string, string> = {};
    parsed.searchParams.forEach((value, key) => {
      queryParams[key] = value;
    });
    return {
      host: parsed.hostname.toLowerCase(),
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
    if (!AGLIT_DEEP_LINK_PREFIXES.some(prefix => url.startsWith(prefix))) {
      return null;
    }

    const parsed = parseNativeAglitUrl(url);
    if (!parsed) {
      return null;
    }
    const { host, pathParts, queryParams } = parsed;
    const modeParam = readQueryParam(queryParams.mode);
    const mode = isValidChatModeParam(modeParam) ? modeParam : null;
    const deviceId = readQueryParam(queryParams.deviceId) ?? null;
    const audit = readQueryParam(queryParams.audit) === '1';
    const loginToken = readQueryParam(queryParams.loginToken) ?? null;
    const followUp = readQueryParam(queryParams.followup) ?? null;
    const taskId = readQueryParam(queryParams.taskId) ?? null;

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

    if (host === 'devices' && pathParts.length >= 2) {
      const [deviceIdFromPath, chatsSegment, sessionIdFromPath] = pathParts;
      if (deviceIdFromPath.trim() && chatsSegment === 'chats') {
        const employeeIdFromQuery = readQueryParam(queryParams.employeeId);
        if (sessionIdFromPath?.trim()) {
          return {
            type: 'session',
            employeeId: employeeIdFromQuery || '',
            sessionId: sessionIdFromPath.trim(),
            mode,
            deviceId: deviceIdFromPath.trim(),
            audit,
            loginToken,
            followUp,
          };
        }
        return {
          type: 'start',
          ...(employeeIdFromQuery ? { employeeId: employeeIdFromQuery } : {}),
          deviceId: deviceIdFromPath.trim(),
          mode: mode ?? DEFAULT_TEXT_CHAT_MODE,
        };
      }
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
