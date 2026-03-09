/// <reference types="jest" />

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as { ReadableStream?: typeof ReadableStream }).ReadableStream ??= ReadableStream;
(globalThis as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as { MessageChannel?: typeof MessageChannel }).MessageChannel ??= MessageChannel;

import { BrowserAutomationService } from './browser-automation-service';
import { PlaywrightBrowserProvider } from './playwright-browser-provider';

type PrivateBrowserAutomationService = BrowserAutomationService & {
  browserProfileServiceRef: {
    getProfile: jest.Mock<Promise<any>, [string]>;
  };
  chromeExtensionService?: unknown;
  extensionSessions: Map<string, unknown>;
  extensionSessionsByWindowId: Map<string, string>;
  desktopSessions: Map<string, unknown>;
  desktopSessionsByWindowId: Map<string, string>;
  navigateWithChromeExtension: jest.Mock<Promise<any>, any>;
  untrackDesktopSession(sessionId: string): void;
  untrackExtensionSession(sessionId: string): void;
};

const createService = (): PrivateBrowserAutomationService => {
  const service = Object.create(
    BrowserAutomationService.prototype
  ) as PrivateBrowserAutomationService;
  service.browserProfileServiceRef = {
    getProfile: jest.fn(),
  };
  service.extensionSessions = new Map();
  service.extensionSessionsByWindowId = new Map();
  service.desktopSessions = new Map();
  service.desktopSessionsByWindowId = new Map();
  service.navigateWithChromeExtension = jest.fn();
  return service;
};

describe('BrowserAutomationService browser profile session modes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('fails fast for real-browser profiles when extension automation is unavailable', async () => {
    const service = createService();
    service.browserProfileServiceRef.getProfile.mockResolvedValue({
      id: 'real-profile',
      settings: {
        sessionOptions: {
          mode: 'real',
        },
      },
    });

    const playwrightSpy = jest
      .spyOn(PlaywrightBrowserProvider.prototype, 'navigateToUrl')
      .mockResolvedValue({
        sessionId: 'session-1',
        url: 'https://cbsnews.com',
        title: 'fallback',
        success: true,
      });

    const result = await service.navigateToUrl(
      'session-1',
      'window-1',
      'https://cbsnews.com',
      {
        browserProfileId: 'real-profile',
      },
      'root-agent'
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('real browser');
    expect(result.error).toContain('unavailable');
    expect(service.navigateWithChromeExtension).not.toHaveBeenCalled();
    expect(playwrightSpy).not.toHaveBeenCalled();
  });

  it('does not fall back to Playwright when real-browser extension navigation fails', async () => {
    const service = createService();
    service.chromeExtensionService = {};
    service.browserProfileServiceRef.getProfile.mockResolvedValue({
      id: 'real-profile',
      settings: {
        sessionOptions: {
          mode: 'real',
        },
      },
    });
    service.navigateWithChromeExtension.mockResolvedValue({
      sessionId: 'session-1',
      url: 'https://cbsnews.com',
      title: '',
      success: false,
      error: 'extension failed',
    });

    const playwrightSpy = jest
      .spyOn(PlaywrightBrowserProvider.prototype, 'navigateToUrl')
      .mockResolvedValue({
        sessionId: 'session-1',
        url: 'https://cbsnews.com',
        title: 'fallback',
        success: true,
      });

    const result = await service.navigateToUrl(
      'session-1',
      'window-1',
      'https://cbsnews.com',
      {
        browserProfileId: 'real-profile',
      },
      'root-agent'
    );

    expect(service.navigateWithChromeExtension).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(false);
    expect(result.error).toContain('extension failed');
    expect(playwrightSpy).not.toHaveBeenCalled();
  });
});
