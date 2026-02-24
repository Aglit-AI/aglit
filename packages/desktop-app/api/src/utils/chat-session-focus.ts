import { APP_SCHEME } from '../config/app-scheme';
import { DesktopService } from '../services/core/desktop-automation-service';

const TRUTHY_FOCUS_VALUES = new Set(['1', 'true', 'yes', 'on']);

export interface OpenChatSessionResult {
  requested: boolean;
  deepLinkUrl: string | null;
  opened: boolean;
  error?: string;
}

export const parseSessionFocusFlag = (value: unknown): boolean => {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return value === 1;
  }
  if (typeof value === 'string') {
    return TRUTHY_FOCUS_VALUES.has(value.trim().toLowerCase());
  }
  return false;
};

export const buildChatSessionDeepLink = ({
  agentId,
  sessionId,
  mode = 'text',
}: {
  agentId: string;
  sessionId: string;
  mode?: 'text' | 'voice';
}): string => {
  const query = new URLSearchParams({
    agentId,
    mode,
  }).toString();
  return `${APP_SCHEME}://chats/${encodeURIComponent(sessionId)}?${query}`;
};

export const openChatSessionDeepLink = async ({
  desktopService,
  agentId,
  sessionId,
  focusRequested,
  mode = 'text',
}: {
  desktopService: DesktopService | undefined;
  agentId: string;
  sessionId: string;
  focusRequested: boolean;
  mode?: 'text' | 'voice';
}): Promise<OpenChatSessionResult> => {
  if (!focusRequested) {
    return {
      requested: false,
      deepLinkUrl: null,
      opened: false,
    };
  }

  if (!desktopService) {
    return {
      requested: true,
      deepLinkUrl: null,
      opened: false,
      error: 'DesktopService unavailable',
    };
  }

  const deepLinkUrl = buildChatSessionDeepLink({ agentId, sessionId, mode });
  const openResult = await desktopService.openUrl(deepLinkUrl);

  return {
    requested: true,
    deepLinkUrl,
    opened: openResult?.success === true,
    error: openResult?.success === true ? undefined : openResult?.error || 'Failed to open URL',
  };
};
