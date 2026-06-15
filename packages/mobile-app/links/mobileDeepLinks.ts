import { type ChatModeParam, isValidChatModeParam } from '@aglit-ai/types';
import * as Linking from 'expo-linking';

const AGLIT_DEEP_LINK_PREFIXES = ['aglit-ai://'];
const PRIMARY_DEEP_LINK_SCHEME = 'aglit-ai';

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

export type DeepLinkTarget =
  | {
      type: 'session';
      agentId: string;
      sessionId: string;
      mode: ChatModeParam | null;
      deviceId?: string | null;
      workspaceId?: string | null;
      audit?: boolean;
      loginToken?: string | null;
    }
  | {
      type: 'remote-surface';
      deviceId: string;
      surface: 'computer' | 'terminal';
    }
  | {
      type: 'start';
      agentId?: string | null;
      deviceId?: string | null;
      mode: ChatModeParam;
      workspaceId?: string | null;
    }
  | null;

export const buildQuickLaunchUrl = (agentId: string, mode: ChatModeParam): string => {
  const params = new URLSearchParams();
  if (agentId) {
    params.set('agentId', agentId);
  }
  const host = mode === 'voice' || mode === 'speak' ? 'voice' : 'chat';
  return `${PRIMARY_DEEP_LINK_SCHEME}://${host}?${params.toString()}`;
};

export function parseDeepLink(url: string): DeepLinkTarget {
  try {
    if (!AGLIT_DEEP_LINK_PREFIXES.some(prefix => url.startsWith(prefix))) {
      return null;
    }

    const parsed = Linking.parse(url);
    const host = (parsed.hostname || '').toLowerCase();
    const pathParts = (parsed.path || '').split('/').filter(Boolean);
    const queryParams = parsed.queryParams ?? {};
    const modeParam = readQueryParam(queryParams.mode);
    const mode = isValidChatModeParam(modeParam) ? modeParam : null;
    const deviceId = readQueryParam(queryParams.deviceId) ?? null;
    const workspaceId = readQueryParam(queryParams.workspaceId) ?? null;
    const audit = readQueryParam(queryParams.audit) === '1';
    const loginToken = readQueryParam(queryParams.loginToken) ?? null;

    if (host === 'voice') {
      const agentIdFromPath = pathParts[0];
      const agentIdFromQuery = readQueryParam(queryParams.agentId);
      return {
        type: 'start',
        agentId: agentIdFromPath || agentIdFromQuery || null,
        deviceId,
        mode: mode ?? DEFAULT_VOICE_CHAT_MODE,
        workspaceId,
      };
    }

    if (host === 'chat' || host === 'text') {
      const agentIdFromPath = pathParts[0];
      const agentIdFromQuery = readQueryParam(queryParams.agentId);
      return {
        type: 'start',
        agentId: agentIdFromPath || agentIdFromQuery || null,
        deviceId,
        mode: mode ?? DEFAULT_TEXT_CHAT_MODE,
        workspaceId,
      };
    }

    if (host === 'dashboard' || host === 'home') {
      return {
        type: 'start',
        deviceId,
        mode: mode ?? DEFAULT_TEXT_CHAT_MODE,
        workspaceId,
      };
    }

    if (host === 'devices' && pathParts.length >= 4) {
      const [deviceIdFromPath, workspacesSegment, workspaceIdFromPath, chatsSegment] = pathParts;
      if (
        typeof deviceIdFromPath === 'string' &&
        deviceIdFromPath.trim().length > 0 &&
        workspacesSegment === 'workspaces' &&
        typeof workspaceIdFromPath === 'string' &&
        workspaceIdFromPath.trim().length > 0 &&
        chatsSegment === 'chats'
      ) {
        return {
          type: 'start',
          deviceId: deviceIdFromPath.trim(),
          mode: mode ?? DEFAULT_TEXT_CHAT_MODE,
          workspaceId: workspaceIdFromPath.trim(),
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

    const agentId = pathParts[0];
    const sessionId = pathParts[1];
    return { type: 'session', agentId, sessionId, mode, deviceId, workspaceId, audit, loginToken };
  } catch {
    return null;
  }
}
