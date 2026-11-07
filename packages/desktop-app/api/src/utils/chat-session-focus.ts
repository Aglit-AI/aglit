import { APP_SCHEME } from '@aglit-ai/runtime-api/node/conversations/app-scheme';
import { DesktopService } from '../services/core/desktop-automation-service';
import { assertSourceDevelopmentSdkOwner, isSourceDevelopmentSdkRuntime } from '../../source-development-sdk-operator';
import { PathManager } from './path-manager';
import fs from 'node:fs';
import path from 'node:path';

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
  employeeId,
  sessionId,
  mode = 'text',
  skipIntroPhrase = false,
  scheme = APP_SCHEME,
}: {
  employeeId: string;
  sessionId: string;
  mode?: 'text' | 'voice';
  skipIntroPhrase?: boolean;
  scheme?: string;
}): string => {
  const queryParams: Record<string, string> = {
    employeeId,
    mode,
  };
  if (skipIntroPhrase) {
    queryParams.skipIntroPhrase = '1';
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
  employeeId,
  sessionId,
  focusRequested,
  mode = 'text',
  skipIntroPhrase = false,
}: {
  desktopService: DesktopService | undefined;
  employeeId: string;
  sessionId: string;
  focusRequested: boolean;
  mode?: 'text' | 'voice';
  skipIntroPhrase?: boolean;
}): Promise<OpenChatSessionResult> => {
  if (!focusRequested) {
    return {
      requested: false,
      deepLinkUrl: null,
      opened: false,
    };
  }

  // An OS protocol handler can select another installation. A private source
  // Computer Use owner must navigate through its own existing native bridge.
  if (isSourceDevelopmentSdkRuntime()) {
    try {
      assertSourceDevelopmentSdkOwner();
      const receipt = require('../../../shared/computer-use-development.cjs').readComputerUseDevelopment();
      if (!receipt || receipt.profile !== PathManager.getUserDataPath() ||
          String(receipt.ports[4]) !== process.env.ELECTRON_BRIDGE_PORT) {
        throw new Error('Owning source Electron bridge unavailable');
      }
      const config = JSON.parse(fs.readFileSync(path.join(receipt.profile, 'ipc', 'sdk-ipc.json'), 'utf8'));
      const response = await fetch(`http://127.0.0.1:${receipt.ports[4]}/bridge/open-chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-aglit-bridge-token': config.token },
        body: JSON.stringify({ employeeId, sessionId, mode, skipIntroPhrase, focus: true }),
        signal: AbortSignal.timeout(5000),
      });
      const result = await response.json() as { success?: boolean };
      if (!response.ok || result.success !== true) throw new Error('Owning source Electron navigation failed');
      return { requested: true, deepLinkUrl: null, opened: true };
    } catch {
      return { requested: true, deepLinkUrl: null, opened: false, error: 'Owning source Electron navigation unavailable' };
    }
  }

  if (!desktopService) {
    return {
      requested: true,
      deepLinkUrl: null,
      opened: false,
      error: 'DesktopService unavailable',
    };
  }
  if (typeof desktopService.openUrl !== 'function') {
    return {
      requested: true,
      deepLinkUrl: null,
      opened: false,
      error: 'DesktopService openUrl unavailable',
    };
  }

  const deepLinkUrl = buildChatSessionDeepLink({
    employeeId,
    sessionId,
    mode,
    skipIntroPhrase,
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
      employeeId,
      sessionId,
      mode,
      skipIntroPhrase,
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
