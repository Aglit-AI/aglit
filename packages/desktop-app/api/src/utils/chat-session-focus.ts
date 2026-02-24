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
  skipIntroPhrase = false,
  hideLiveStreams = false,
  scheme = APP_SCHEME,
}: {
  agentId: string;
  sessionId: string;
  mode?: 'text' | 'voice';
  skipIntroPhrase?: boolean;
  hideLiveStreams?: boolean;
  scheme?: string;
}): string => {
  const queryParams: Record<string, string> = {
    agentId,
    mode,
  };
  if (skipIntroPhrase) {
    queryParams.skipIntroPhrase = '1';
  }
  if (hideLiveStreams) {
    queryParams.hideLiveStreams = '1';
  }
  const query = new URLSearchParams(queryParams).toString();
  return `${scheme}://chats/${encodeURIComponent(sessionId)}?${query}`;
};

const getAlternateAppScheme = (scheme: string): string | null => {
  if (scheme === 'aglit-ai') return 'aglit-ai-dev';
  if (scheme === 'aglit-ai-dev') return 'aglit-ai';
  return null;
};

export const openChatSessionDeepLink = async ({
  desktopService,
  agentId,
  sessionId,
  focusRequested,
  mode = 'text',
  skipIntroPhrase = false,
  hideLiveStreams = false,
}: {
  desktopService: DesktopService | undefined;
  agentId: string;
  sessionId: string;
  focusRequested: boolean;
  mode?: 'text' | 'voice';
  skipIntroPhrase?: boolean;
  hideLiveStreams?: boolean;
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

  const deepLinkUrl = buildChatSessionDeepLink({
    agentId,
    sessionId,
    mode,
    skipIntroPhrase,
    hideLiveStreams,
    scheme: APP_SCHEME,
  });
  const openResult = await desktopService.openUrl(deepLinkUrl);
  if (openResult?.success === true) {
    return {
      requested: true,
      deepLinkUrl,
      opened: true,
    };
  }

  const alternateScheme = getAlternateAppScheme(APP_SCHEME);
  if (alternateScheme) {
    const alternateDeepLinkUrl = buildChatSessionDeepLink({
      agentId,
      sessionId,
      mode,
      skipIntroPhrase,
      hideLiveStreams,
      scheme: alternateScheme,
    });
    const alternateOpenResult = await desktopService.openUrl(alternateDeepLinkUrl);
    if (alternateOpenResult?.success === true) {
      return {
        requested: true,
        deepLinkUrl: alternateDeepLinkUrl,
        opened: true,
      };
    }

    const primaryError = openResult?.error || 'Failed to open URL';
    const alternateError = alternateOpenResult?.error || 'Failed to open URL';
    return {
      requested: true,
      deepLinkUrl: alternateDeepLinkUrl,
      opened: false,
      error: `primary(${APP_SCHEME}): ${primaryError}; alternate(${alternateScheme}): ${alternateError}`,
    };
  }

  return {
    requested: true,
    deepLinkUrl,
    opened: false,
    error: openResult?.error || 'Failed to open URL',
  };
};
