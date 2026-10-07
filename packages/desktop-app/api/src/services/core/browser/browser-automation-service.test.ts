/// <reference types="jest" />

import 'reflect-metadata';

import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import { container } from 'tsyringe';

(globalThis as unknown as { ReadableStream?: typeof ReadableStream }).ReadableStream ??=
  ReadableStream;
(globalThis as unknown as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as unknown as { MessageChannel?: typeof MessageChannel }).MessageChannel ??=
  MessageChannel;

import { BrowserAutomationService } from './browser-automation-service';
import { CdpBrowserAutomationService } from './cdp-browser-automation-service';
import { PlaywrightBrowserProvider } from './playwright-browser-provider';

type PrivateBrowserAutomationService = any;

const createService = (): PrivateBrowserAutomationService => {
  const service = Object.create(
    BrowserAutomationService.prototype
  ) as PrivateBrowserAutomationService;
  service.browserProfileServiceRef = {
    getProfile: jest.fn(),
  };
  service.extensionSessions = new Map();
  service.extensionSessionsByTabId = new Map();
  service.desktopSessions = new Map();
  service.desktopSessionsByWindowId = new Map();
  service.extensionAgentNameCache = new Map();
  service.extensionAgentNameLookupInFlight = new Map();
  service.extensionCaptureInFlight = new Map();
  service.extensionLastCaptureAt = new Map();
  service.playwrightCaptureInFlight = new Map();
  service.playwrightLastCaptureAt = new Map();
  service.extensionTabOperationSequenceLocks = new Map();
  service.extensionTabTypingSequenceLocks = new Map();
  service.persistExtensionOwnership = jest.fn();
  service.removePersistedExtensionOwnership = jest.fn();
  service.getSessionByWindowIdentifier = jest.fn().mockReturnValue(null);
  service.storageManagerRef = {
    get: jest.fn().mockResolvedValue({}),
  };
  service.desktopProvider = {
    hasSession: jest.fn().mockReturnValue(false),
    executeJavaScript: jest.fn(),
  };
  service.navigateWithChromeExtension = jest.fn();
  return service;
};

describe('BrowserAutomationService recorded tab restoration', () => {
  const savedTarget = {
    agentId: 'agent-1',
    sessionId: 'session-1',
    windowId: '7',
    browserType: 'chrome',
    tabId: 101,
    browserWindowId: 7,
  };

  const setup = (otherAgent = 'agent-1', otherWindow = 7) => {
    const service = createService();
    service.readExtensionOwnership = jest.fn().mockReturnValue([savedTarget]);
    service.trackExtensionSession(
      'session-2',
      otherAgent,
      String(otherWindow),
      'chrome',
      undefined,
      101,
      otherWindow
    );
    service.chromeExtensionService = {
      listTabs: jest.fn().mockResolvedValue([{ id: 101, windowId: 7 }]),
    };
    return service;
  };

  it('restores a recorded tab after another session of the same agent uses it', async () => {
    const service = setup();
    await expect(
      service.restoreOwnedExtensionTarget('agent-1', 'session-1', 101, '7')
    ).resolves.toBe(true);
    expect(service.getExtensionSession('session-1').tabId).toBe(101);
    expect(service.getExtensionSession('session-2').tabId).toBe(101);
    expect(service.extensionSessionsByTabId.get('101')).toBe('session-1');
  });

  it('does not adopt another session tab without its own persisted record', async () => {
    const service = setup();
    service.readExtensionOwnership.mockReturnValue([]);
    await expect(service.restoreOwnedExtensionTarget('agent-1', 'session-1', 101)).resolves.toBe(
      false
    );
    expect(service.chromeExtensionService.listTabs).not.toHaveBeenCalled();
    expect(service.extensionSessionsByTabId.get('101')).toBe('session-2');
  });

  it.each([
    ['agent-2', 7],
    ['agent-1', 8],
  ])('rejects a conflicting agent or window (%s, %s)', async (agent, window) => {
    const service = setup(agent, window);
    await expect(service.restoreOwnedExtensionTarget('agent-1', 'session-1', 101)).rejects.toThrow(
      'belongs to another session'
    );
    expect(service.chromeExtensionService.listTabs).not.toHaveBeenCalled();
    expect(service.extensionSessionsByTabId.get('101')).toBe('session-2');
  });

  it('does not substitute another live tab when the recorded target has closed', async () => {
    const service = setup();
    service.chromeExtensionService.listTabs.mockResolvedValue([{ id: 202, windowId: 7 }]);
    await expect(service.restoreOwnedExtensionTarget('agent-1', 'session-1', 101)).rejects.toThrow(
      'no longer present'
    );
    expect(service.extensionSessionsByTabId.get('101')).toBe('session-2');
  });

  it('does not restore across conflicting browser profile policies', async () => {
    const service = setup();
    service.getExtensionSession('session-2').browserProfileId = 'restricted-profile';
    await expect(service.restoreOwnedExtensionTarget('agent-1', 'session-1', 101)).rejects.toThrow(
      'belongs to another session'
    );
    expect(service.chromeExtensionService.listTabs).not.toHaveBeenCalled();
    expect(service.extensionSessionsByTabId.get('101')).toBe('session-2');
  });
});

describe('BrowserAutomationService live stream presentation', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('uses the browser icon when a page has no declared favicon', async () => {
    const service = createService();
    service.windowManagementServiceRef = {
      getAppIconBase64: jest.fn().mockResolvedValue('data:image/png;base64,chrome-icon'),
    };

    const presentation = await service.resolveBrowserStreamPresentation({
      browserType: 'chrome',
      pageUrl: 'https://app.aglit.dev/',
      pageTitle: 'Aglit',
    });

    expect(presentation.appIcon).toBe('data:image/png;base64,chrome-icon');
    expect(presentation.appName).toBe('Google Chrome');
  });

  it('uses the page favicon when one is declared', async () => {
    const service = createService();
    service.windowManagementServiceRef = {
      getAppIconBase64: jest.fn().mockResolvedValue('data:image/png;base64,chrome-icon'),
    };

    const presentation = await service.resolveBrowserStreamPresentation({
      browserType: 'chrome',
      pageUrl: 'https://console.aglit.app/',
      standardFaviconUrl: 'https://console.aglit.app/favicon.png',
    });

    expect(presentation.appIcon).toBe('https://console.aglit.app/favicon.png');
  });

  it.each(['screenshot', 'live frame'])(
    'refuses a missing explicit tab for %s even when its window has an active tab',
    async mode => {
      const service = createService();
      service.trackExtensionSession('session-1', 'agent-1', '17', 'chrome', undefined, 42, 17);
      service.chromeExtensionService = {
        listTabs: jest
          .fn()
          .mockResolvedValue([
            { id: 99, windowId: 17, active: true, url: 'https://example.com/other' },
          ]),
        captureScreenshot: jest.fn(),
      };

      if (mode === 'screenshot') {
        await expect(
          service.screenshot('session-1', '/unused-wrong-tab.png', { tabId: 42 })
        ).resolves.toEqual({
          success: false,
          error: expect.stringContaining('refusing to capture another tab'),
        });
      } else {
        await service.captureExtensionLiveFrameNow('session-1', 'agent-1', '17', 'view', 42);
      }

      expect(service.chromeExtensionService.captureScreenshot).not.toHaveBeenCalled();
      expect(service.extensionSessions.get('session-1').tabId).toBe(42);
    }
  );

  it('captures an exact owned background tab before its URL metadata is available', async () => {
    const service = createService();
    service.trackExtensionSession('session-1', 'agent-1', '17', 'chrome', undefined, 42, 17);
    service.buildExtensionControllerMetadataForSession = jest.fn().mockResolvedValue({});
    service.chromeExtensionService = {
      listTabs: jest
        .fn()
        .mockResolvedValue([{ id: 42, windowId: 17, active: false, url: undefined }]),
      captureScreenshot: jest
        .fn()
        .mockResolvedValue({ success: true, dataUrl: 'data:image/png;base64,AA==' }),
    };
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-owned-background-'));
    const screenshotPath = path.join(tempDir, 'owned.png');

    try {
      await expect(
        service.screenshot('session-1', screenshotPath, { tabId: 42, allowFocus: false })
      ).resolves.toEqual({
        success: true,
        screenshotPath,
        format: 'png',
      });
      expect(service.chromeExtensionService.captureScreenshot).toHaveBeenCalledWith(
        expect.objectContaining({ tabId: 42, allowFocus: false, format: 'png' })
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('saves PNG bytes when an older native host returns JPEG for a PNG capture', async () => {
    const service = createService();
    service.trackExtensionSession('session-1', 'agent-1', '17', 'chrome', undefined, 42, 17);
    service.buildExtensionControllerMetadataForSession = jest.fn().mockResolvedValue({});
    const jpeg = await sharp({
      create: { width: 2, height: 2, channels: 3, background: '#ffffff' },
    })
      .jpeg()
      .toBuffer();
    service.chromeExtensionService = {
      listTabs: jest.fn().mockResolvedValue([{ id: 42, windowId: 17, active: false }]),
      captureScreenshot: jest.fn().mockResolvedValue({
        success: true,
        dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
      }),
    };
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-png-capture-'));
    const screenshotPath = path.join(tempDir, 'owned.png');
    try {
      await expect(
        service.screenshot('session-1', screenshotPath, { format: 'png', tabId: 42 })
      ).resolves.toEqual({ success: true, screenshotPath, format: 'png' });
      expect(fs.readFileSync(screenshotPath).subarray(0, 8)).toEqual(
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('reacquires the same owned background tab when navigation invalidates its debugger capture', async () => {
    const service = createService();
    service.trackExtensionSession('session-1', 'agent-1', '17', 'chrome', undefined, 42, 17);
    service.buildExtensionControllerMetadataForSession = jest.fn().mockResolvedValue({});
    service.chromeExtensionService = {
      listTabs: jest
        .fn()
        .mockResolvedValue([
          { id: 42, windowId: 17, active: false, url: 'https://example.com/new' },
        ]),
      captureScreenshot: jest
        .fn()
        .mockResolvedValueOnce({
          success: false,
          error: 'CDP screenshot failed; allowFocus is false, refusing to use captureVisibleTab.',
        })
        .mockResolvedValueOnce({ success: true, dataUrl: 'data:image/png;base64,AA==' }),
      resetDebugger: jest.fn().mockResolvedValue({ success: true }),
    };
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-navigated-background-'));
    const screenshotPath = path.join(tempDir, 'owned.png');

    try {
      await expect(
        service.screenshot('session-1', screenshotPath, { tabId: 42, allowFocus: false })
      ).resolves.toEqual({ success: true, screenshotPath, format: 'png' });
      expect(service.chromeExtensionService.listTabs).toHaveBeenCalledTimes(2);
      expect(service.chromeExtensionService.captureScreenshot).toHaveBeenCalledTimes(2);
      expect(service.chromeExtensionService.resetDebugger).toHaveBeenCalledWith(42);
      expect(service.chromeExtensionService.captureScreenshot).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ tabId: 42, allowFocus: false })
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('clears post-navigation contention and keeps consecutive views on the same tab', async () => {
    const service = createService();
    service.trackExtensionSession('session-1', 'agent-1', '17', 'chrome', undefined, 42, 17);
    service.buildExtensionControllerMetadataForSession = jest.fn().mockResolvedValue({});
    service.chromeExtensionService = {
      listTabs: jest
        .fn()
        .mockResolvedValue([
          { id: 42, windowId: 17, active: false, url: 'https://example.com/new' },
        ]),
      captureScreenshot: jest
        .fn()
        .mockResolvedValueOnce({
          success: false,
          error:
            'Screenshot skipped because the target tab is busy with another debugger operation.',
        })
        .mockResolvedValue({ success: true, dataUrl: 'data:image/png;base64,AA==' }),
      resetDebugger: jest.fn().mockResolvedValue({ success: true, tabId: 42 }),
    };
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-navigation-contention-'));
    const firstPath = path.join(tempDir, 'first.png');
    const secondPath = path.join(tempDir, 'second.png');

    try {
      await expect(
        service.screenshot('session-1', firstPath, { tabId: 42, allowFocus: false })
      ).resolves.toEqual({ success: true, screenshotPath: firstPath, format: 'png' });
      await expect(
        service.screenshot('session-1', secondPath, { tabId: 42, allowFocus: false })
      ).resolves.toEqual({ success: true, screenshotPath: secondPath, format: 'png' });
      expect(service.chromeExtensionService.resetDebugger).toHaveBeenCalledTimes(1);
      expect(service.chromeExtensionService.resetDebugger).toHaveBeenCalledWith(42);
      expect(service.chromeExtensionService.captureScreenshot).toHaveBeenCalledTimes(3);
      for (const call of service.chromeExtensionService.captureScreenshot.mock.calls) {
        expect(call[0]).toEqual(expect.objectContaining({ tabId: 42, allowFocus: false }));
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('resets only the retained background tab after a screenshot deadline expires', async () => {
    const service = createService();
    service.trackExtensionSession('session-1', 'agent-1', '17', 'chrome', undefined, 42, 17);
    service.buildExtensionControllerMetadataForSession = jest.fn().mockResolvedValue({});
    service.chromeExtensionService = {
      listTabs: jest.fn().mockResolvedValue([{ id: 42, windowId: 17, active: false }]),
      captureScreenshot: jest
        .fn()
        .mockResolvedValueOnce({
          success: false,
          error:
            'Screenshot deadline exceeded; allowFocus is false, refusing to use captureVisibleTab.',
        })
        .mockResolvedValueOnce({ success: true, dataUrl: 'data:image/png;base64,AA==' }),
      resetDebugger: jest.fn().mockResolvedValue({ success: true }),
    };
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-deadline-background-'));
    const screenshotPath = path.join(tempDir, 'owned.png');

    try {
      await expect(
        service.screenshot('session-1', screenshotPath, { tabId: 42, allowFocus: false })
      ).resolves.toEqual({ success: true, screenshotPath, format: 'png' });
      expect(service.chromeExtensionService.resetDebugger).toHaveBeenCalledWith(42);
      expect(service.chromeExtensionService.captureScreenshot).toHaveBeenCalledTimes(2);
      expect(service.chromeExtensionService.captureScreenshot).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ tabId: 42, allowFocus: false })
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('does not capture another tab when an explicit screenshot target closes during capture', async () => {
    const service = createService();
    service.extensionSessions.set('session-1', {
      agentId: 'agent-1',
      sessionId: 'session-1',
      windowId: '17',
      browserType: 'chrome',
      tabId: 42,
      browserWindowId: 17,
    });
    service.buildExtensionControllerMetadataForSession = jest.fn().mockResolvedValue({});
    service.resolveChromeExtensionTabId = jest
      .fn()
      .mockResolvedValueOnce(42)
      .mockResolvedValueOnce(99);
    service.chromeExtensionService = {
      captureScreenshot: jest
        .fn()
        .mockResolvedValueOnce({ success: false, error: 'No tab with id: 42' })
        .mockResolvedValueOnce({ success: true, dataUrl: 'data:image/png;base64,AA==' }),
    };

    const result = await service.screenshot('session-1', '/unused-wrong-tab.png', {
      tabId: 42,
      allowFocus: false,
    });

    expect(result).toEqual({ success: false, error: 'No tab with id: 42' });
    expect(service.chromeExtensionService.captureScreenshot).toHaveBeenCalledTimes(1);
    expect(service.chromeExtensionService.captureScreenshot).toHaveBeenCalledWith(
      expect.objectContaining({ tabId: 42, allowFocus: false })
    );
    expect(service.resolveChromeExtensionTabId).toHaveBeenCalledTimes(1);
  });

  it('publishes website identity for extension background captures instead of generic browser identity', async () => {
    const service = createService();
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-live-stream-ext-'));
    service.storageManagerRef = {
      getFullFilePath: jest.fn().mockImplementation((parts: string[]) => {
        const resolved = path.join(tempDir, ...parts);
        fs.mkdirSync(resolved, { recursive: true });
        return resolved;
      }),
    };
    service.windowManagementServiceRef = {
      getAppIconBase64: jest.fn().mockResolvedValue('data:image/png;base64,chrome-icon'),
    };
    service.extensionSessions.set('session-1', {
      agentId: 'agent-1',
      sessionId: 'session-1',
      windowId: '17',
      browserType: 'chrome',
      tabId: 2001,
      browserWindowId: 17,
    });
    service.buildExtensionControllerMetadata = jest.fn().mockResolvedValue({});
    service.chromeExtensionService = {
      captureScreenshot: jest
        .fn()
        .mockResolvedValue({ success: true, dataUrl: 'data:image/png;base64,AA==' }),
      executeJavaScript: jest.fn(),
      getPageInfo: jest.fn().mockResolvedValue({
        title: 'ChatGPT',
        url: 'https://chatgpt.com/c/example',
      }),
    };
    service.getPageInfo = jest.fn().mockResolvedValue({
      title: 'unused',
      url: 'https://example.invalid',
    });
    service.toSessionAssetUri = jest
      .fn()
      .mockImplementation((hostPath: string) => `/session-assets/${path.basename(hostPath)}`);
    service.probeExtensionPagePresentation = jest.fn().mockResolvedValue({
      siteName: 'ChatGPT',
      faviconUrl: 'https://www.google.com/s2/favicons?sz=64&domain_url=https%3A%2F%2Fchatgpt.com',
    });

    const publishEvent = jest.fn().mockResolvedValue(undefined);
    const persistStreamSnapshot = jest.fn().mockResolvedValue(undefined);
    jest.spyOn(container, 'resolve').mockReturnValue({
      publishEvent,
      persistStreamSnapshot,
    } as any);

    await service.captureExtensionLiveFrameNow('session-1', 'agent-1', '17', 'click');

    expect(service.probeExtensionPagePresentation).toHaveBeenCalledWith(2001);
    expect(service.chromeExtensionService.getPageInfo).toHaveBeenCalledTimes(1);
    expect(service.getPageInfo).not.toHaveBeenCalled();
    expect(publishEvent).toHaveBeenCalledWith(
      'agent-1',
      'session-1',
      expect.objectContaining({
        appName: 'Google Chrome',
        appIcon: 'https://www.google.com/s2/favicons?sz=64&domain_url=https%3A%2F%2Fchatgpt.com',
        tabName: 'ChatGPT',
        url: 'https://chatgpt.com/c/example',
        tabUrl: 'https://chatgpt.com/c/example',
        windowName: 'ChatGPT',
      })
    );
    expect(persistStreamSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshot: expect.objectContaining({
          appName: 'Google Chrome',
          appIcon: 'https://www.google.com/s2/favicons?sz=64&domain_url=https%3A%2F%2Fchatgpt.com',
          tabName: 'ChatGPT',
          url: 'https://chatgpt.com/c/example',
          tabUrl: 'https://chatgpt.com/c/example',
          windowName: 'ChatGPT',
        }),
      })
    );
  });

  it('publishes website identity for playwright background captures instead of generic browser identity', async () => {
    const service = createService();
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-live-stream-pw-'));
    service.storageManagerRef = {
      getFullFilePath: jest.fn().mockImplementation((parts: string[]) => {
        const resolved = path.join(tempDir, ...parts);
        fs.mkdirSync(resolved, { recursive: true });
        return resolved;
      }),
    };
    service.windowManagementServiceRef = {
      getAppIconBase64: jest.fn().mockResolvedValue('data:image/png;base64,chrome-icon'),
    };
    service.getSessionInfo = jest.fn().mockReturnValue({
      browserType: 'chrome',
      windowId: '77',
    });
    service.screenshot = jest.fn().mockResolvedValue({
      success: true,
      screenshotPath: path.join(tempDir, 'frame.jpg'),
    });
    service.getPageInfo = jest.fn().mockResolvedValue({
      title: 'OpenAI',
      url: 'https://openai.com/index/hello',
    });
    service.toSessionAssetUri = jest
      .fn()
      .mockImplementation((hostPath: string) => `/session-assets/${path.basename(hostPath)}`);
    service.resolveStandardBrowserSiteMetadata = jest.fn().mockResolvedValue({
      siteName: 'OpenAI',
      faviconUrl: 'https://www.google.com/s2/favicons?sz=64&domain_url=https%3A%2F%2Fopenai.com',
    });

    const publishEvent = jest.fn().mockResolvedValue(undefined);
    const persistStreamSnapshot = jest.fn().mockResolvedValue(undefined);
    jest.spyOn(container, 'resolve').mockReturnValue({
      publishEvent,
      persistStreamSnapshot,
    } as any);

    await service.captureBrowserLiveFrameNow('session-2', 'agent-2', '77', 'click');

    expect(publishEvent).toHaveBeenCalledWith(
      'agent-2',
      'session-2',
      expect.objectContaining({
        appName: 'Google Chrome',
        appIcon: 'https://www.google.com/s2/favicons?sz=64&domain_url=https%3A%2F%2Fopenai.com',
        tabName: 'OpenAI',
        url: 'https://openai.com/index/hello',
        tabUrl: 'https://openai.com/index/hello',
        windowName: 'OpenAI',
      })
    );
    expect(persistStreamSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshot: expect.objectContaining({
          appName: 'Google Chrome',
          appIcon: 'https://www.google.com/s2/favicons?sz=64&domain_url=https%3A%2F%2Fopenai.com',
          tabName: 'OpenAI',
          url: 'https://openai.com/index/hello',
          tabUrl: 'https://openai.com/index/hello',
          windowName: 'OpenAI',
        }),
      })
    );
  });

  it('publishes explicit browser view frames with their scoped session asset URI', async () => {
    const service = createService();
    service.extensionSessions.set('session-3', {
      agentId: 'agent-3',
      sessionId: 'session-3',
      windowId: '17',
      browserType: 'chrome',
      tabId: 2003,
      browserWindowId: 17,
    });
    service.windowManagementServiceRef = {
      getAppIconBase64: jest.fn().mockResolvedValue('data:image/png;base64,chrome-icon'),
    };
    service.toSessionAssetUri = jest
      .fn()
      .mockReturnValue('/session-assets/agent-3/session-3/browsers/17/screenshots/view.png');
    service.toSharedPath = jest.fn().mockReturnValue('~/.aglit-ai/legacy-view.png');
    service.probeExtensionPagePresentation = jest.fn().mockResolvedValue({
      siteName: 'Aglit',
      faviconUrl: 'https://console.aglit.app/favicon.png',
    });

    const publishEvent = jest.fn().mockResolvedValue(undefined);
    const persistStreamSnapshot = jest.fn().mockResolvedValue(undefined);
    jest.spyOn(container, 'resolve').mockReturnValue({
      getStreamState: jest.fn().mockReturnValue({}),
      publishEvent,
      persistStreamSnapshot,
    } as any);

    await service.publishBrowserViewFrame({
      sessionId: 'session-3',
      agentId: 'agent-3',
      windowId: '17',
      tabId: 2003,
      screenshotPath: '/tmp/view.png',
      pageUrl: 'https://console.aglit.app/',
      pageTitle: 'Aglit',
    });

    expect(service.probeExtensionPagePresentation).toHaveBeenCalledWith(2003);
    expect(publishEvent).toHaveBeenCalledWith(
      'agent-3',
      'session-3',
      expect.objectContaining({
        appName: 'Google Chrome',
        appIcon: 'https://console.aglit.app/favicon.png',
        tabName: 'Aglit',
        frames: [
          expect.objectContaining({
            path: '/session-assets/agent-3/session-3/browsers/17/screenshots/view.png',
          }),
        ],
      }),
      { forceFrameBroadcast: true }
    );
    expect(service.toSharedPath).not.toHaveBeenCalled();
  });
});

describe('BrowserAutomationService browser profile session modes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('routes sandbox profiles through the shared extension-backed Chrome process', async () => {
    const service = createService();
    service.browserProfileServiceRef.getProfile.mockResolvedValue({
      id: 'sandbox-profile',
      settings: { sessionOptions: { mode: 'reusable-sandbox' } },
    });
    const desktopNavigation = jest
      .spyOn(service as any, 'navigateWithDesktopAutomation')
      .mockResolvedValue({ success: true, sessionId: 'session-1' });
    const playwrightNavigation = jest
      .spyOn(PlaywrightBrowserProvider.prototype, 'navigateToUrl')
      .mockResolvedValue({
        success: true,
        sessionId: 'session-1',
        url: 'https://example.com',
        title: 'Example Domain',
      });
    service.chromeExtensionService = {};
    service.navigateWithChromeExtension.mockResolvedValue({
      success: true,
      sessionId: 'session-1',
      windowId: '17',
      tabId: 42,
      url: 'https://example.com',
      title: 'Example Domain',
    });

    const result = await service.navigateToUrl(
      'session-1',
      undefined,
      'https://example.com',
      { browserProfileId: 'sandbox-profile', startInFocus: false },
      'root-agent'
    );

    expect(result.success).toBe(true);
    expect(desktopNavigation).not.toHaveBeenCalled();
    expect(service.navigateWithChromeExtension).toHaveBeenCalledTimes(1);
    expect(playwrightNavigation).not.toHaveBeenCalled();
  });

  it('fails closed when ordinary Chrome extension navigation fails', async () => {
    const service = createService();
    service.chromeExtensionService = {};
    service.browserProfileServiceRef.getProfile.mockResolvedValue({
      id: 'browser-profile-no-sandbox',
      settings: {},
    });
    service.navigateWithChromeExtension.mockResolvedValue({
      success: false,
      sessionId: 'session-1',
      url: 'https://example.com',
      title: '',
      error: 'extension unavailable',
    });
    const desktopNavigation = jest.spyOn(service as any, 'navigateWithDesktopAutomation');
    const playwrightNavigation = jest.spyOn(PlaywrightBrowserProvider.prototype, 'navigateToUrl');

    const result = await service.navigateToUrl(
      'session-1',
      undefined,
      'https://example.com',
      { browserProfileId: 'browser-profile-no-sandbox', startInFocus: false },
      'root-agent'
    );

    expect(result).toEqual(
      expect.objectContaining({ success: false, error: 'extension unavailable' })
    );
    expect(desktopNavigation).not.toHaveBeenCalled();
    expect(playwrightNavigation).not.toHaveBeenCalled();
  });

  it('fails closed instead of using Playwright when the extension session is unavailable', async () => {
    const service = createService();
    service.chromeExtensionService = {};
    service.browserProfileServiceRef.getProfile.mockResolvedValue(null);
    service.navigateWithChromeExtension.mockResolvedValue({
      success: false,
      sessionId: 'session-1',
      url: 'https://example.com/',
      title: '',
      error: 'extension unavailable',
    });
    const playwrightNavigation = jest
      .spyOn(PlaywrightBrowserProvider.prototype, 'navigateToUrl')
      .mockResolvedValue({
        success: true,
        sessionId: 'session-1',
        windowId: 'controlled-chrome-window',
        url: 'https://example.com/',
        title: 'Example Domain',
      });

    const result = await service.navigateToUrl(
      'session-1',
      undefined,
      'https://example.com/',
      { runtime: 'chrome', startInFocus: false },
      'root-agent'
    );

    expect(result).toEqual(
      expect.objectContaining({ success: false, error: 'extension unavailable' })
    );
    expect(playwrightNavigation).not.toHaveBeenCalled();
  });

  it('prefers the tracked browser window id when resolving extension stream window identity', () => {
    const service = createService();
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: 'ext-session-1',
      browserType: 'chrome',
      tabId: 644907453,
      browserWindowId: 2001,
    });

    expect(service.resolveExtensionStreamWindowId('session-1', '2001', 644907453)).toBe('2001');
    expect(service.resolveExtensionStreamWindowId('session-1', '2001', '644907454')).toBe('2001');
  });

  it('does not collapse extension session window identity to tabId when both are known', () => {
    const service = createService();

    expect(
      service.resolveExtensionSessionWindowId({
        preferredWindowId: '644948116',
        tabId: 644948116,
        browserWindowId: 644948094,
      })
    ).toBe('644948094');
  });

  it('resolves legacy real profiles without treating unknown profiles as real', async () => {
    const service = createService();
    service.browserProfileServiceRef.getProfile.mockResolvedValueOnce({ settings: {} });
    expect(await service.getBrowserProfileSessionMode('legacy-real')).toBe('real');
    service.browserProfileServiceRef.getProfile.mockResolvedValueOnce(null);
    expect(await service.getBrowserProfileSessionMode('unknown-profile')).toBeUndefined();
  });

  it('rejects an unresolved window mismatch without switching to the tracked window', async () => {
    const service = createService();
    service.shouldUseExtensionAutomation = jest.fn().mockResolvedValue(true);
    service.chromeExtensionService = {
      listTabs: jest.fn().mockResolvedValue([
        {
          id: 101,
          index: 0,
          url: 'https://example.com',
          title: 'Example',
          active: true,
          windowId: 7,
        },
      ]),
    };
    service.trackExtensionSession('session-1', 'agent-1', '101', 'chrome', undefined, 101, 7);
    service.hasSession = jest.fn(() => true);
    service.getSessionInfo = jest.fn(() => ({
      sessionId: 'session-1',
      agentId: 'agent-1',
      windowId: '7',
    }));

    await expect(
      service.ensureSessionForAgent({
        sessionId: 'session-1',
        agentId: 'agent-1',
        windowId: '202',
        browserType: 'chrome',
      })
    ).rejects.toThrow('refusing fallback to another window');

    const tracked = service.extensionSessions.get('session-1');
    expect(tracked?.windowId).toBe('7');
    expect(tracked?.tabId).toBe(101);
    expect(tracked?.browserWindowId).toBe(7);
  });

  it('rebinds to an explicitly requested tabId when the tracked extension tab differs', async () => {
    const service = createService();
    service.shouldUseExtensionAutomation = jest.fn().mockResolvedValue(true);
    service.trackExtensionSession('session-1', 'agent-1', '101', 'chrome', undefined, 101, 7);
    service.hasSession = jest.fn(() => true);
    service.getSessionInfo = jest.fn(() => ({
      sessionId: 'session-1',
      agentId: 'agent-1',
      windowId: '7',
    }));
    service.chromeExtensionService = {
      listTabs: jest.fn().mockResolvedValue([
        {
          id: 101,
          index: 0,
          url: 'https://example.com/one',
          title: 'One',
          active: false,
          windowId: 7,
        },
        {
          id: 202,
          index: 1,
          url: 'https://example.com/two',
          title: 'Two',
          active: true,
          windowId: 8,
        },
      ]),
    };

    const ensured = await service.ensureSessionForAgent({
      sessionId: 'session-1',
      agentId: 'agent-1',
      tabId: 202,
      browserType: 'chrome',
    });

    expect(ensured.runtime).toBe('extension');
    expect(ensured.windowId).toBe('8');
    expect(ensured.tabId).toBe(202);
    const tracked = service.extensionSessions.get('session-1');
    expect(tracked?.windowId).toBe('8');
    expect(tracked?.tabId).toBe(202);
    expect(tracked?.browserWindowId).toBe(8);
  });

  it('rebinds an existing stale non-extension session to an explicitly requested live extension tab', async () => {
    const service = createService();
    service.shouldUseExtensionAutomation = jest.fn().mockResolvedValue(true);
    service.hasSession = jest.fn(() => true);
    service.getSessionInfo = jest.fn(() => ({
      sessionId: 'session-1',
      agentId: 'agent-1',
      windowId: 'stale-playwright-window',
    }));
    service.chromeExtensionService = {
      listTabs: jest.fn().mockResolvedValue([
        {
          id: 202,
          index: 0,
          url: 'https://console.aglit.app/',
          title: 'Aglit',
          active: true,
          windowId: 8,
        },
      ]),
    };

    const ensured = await service.ensureSessionForAgent({
      sessionId: 'session-1',
      agentId: 'agent-1',
      tabId: 202,
      browserType: 'chrome',
    });

    expect(ensured).toEqual({
      sessionId: 'session-1',
      windowId: '8',
      tabId: 202,
      runtime: 'extension',
    });
    expect(service.extensionSessions.get('session-1')).toEqual(
      expect.objectContaining({
        agentId: 'agent-1',
        sessionId: 'session-1',
        windowId: '8',
        tabId: 202,
        browserWindowId: 8,
      })
    );
  });

  it('keeps extension session identity on the real browser window id when updating tab metadata', () => {
    const service = createService();
    service.trackExtensionSession('session-1', 'agent-1', '101', 'chrome', undefined, 101, 7);

    service.updateExtensionSessionTab('session-1', 202, 8);

    const tracked = service.extensionSessions.get('session-1');
    expect(tracked?.windowId).toBe('8');
    expect(tracked?.tabId).toBe(202);
    expect(tracked?.browserWindowId).toBe(8);
  });

  it('preserves explicit requested tabId when mismatch recovery cannot resolve that tab', async () => {
    const service = createService();
    service.shouldUseExtensionAutomation = jest.fn().mockResolvedValue(true);
    service.trackExtensionSession('session-1', 'agent-1', '101', 'chrome', undefined, 101, 7);
    service.hasSession = jest.fn(() => true);
    service.getSessionInfo = jest.fn(() => ({
      sessionId: 'session-1',
      agentId: 'agent-1',
      windowId: '7',
    }));
    service.chromeExtensionService = {
      listTabs: jest.fn().mockResolvedValue([
        {
          id: 101,
          index: 0,
          url: 'https://example.com/one',
          title: 'One',
          active: true,
          windowId: 7,
        },
      ]),
    };

    const ensured = await service.ensureSessionForAgent({
      sessionId: 'session-1',
      agentId: 'agent-1',
      tabId: 202,
      browserType: 'chrome',
    });

    expect(ensured.runtime).toBe('extension');
    expect(ensured.tabId).toBe(202);
    expect(ensured.windowId).toBe('7');
    const tracked = service.extensionSessions.get('session-1');
    expect(tracked?.tabId).toBe(202);
    expect(tracked?.windowId).toBe('7');
  });

  it('does not rebind to an unrelated active tab when ensureSessionForAgent is given a missing tab id', async () => {
    const service = createService();
    service.shouldUseExtensionAutomation = jest.fn().mockResolvedValue(true);
    service.hasSession = jest.fn(() => false);
    service.chromeExtensionService = {
      listTabs: jest.fn().mockResolvedValue([
        {
          id: 1555,
          index: 0,
          url: 'https://example.com',
          title: 'Example',
          active: true,
          windowId: 17,
        },
      ]),
    };

    const ensured = await service.ensureSessionForAgent({
      sessionId: 'session-1',
      agentId: 'agent-1',
      windowId: '99999',
      browserType: 'chrome',
    });

    expect(ensured.sessionId).toBe('session-1');
    expect(ensured.windowId).toBe('99999');
    expect(ensured.runtime).toBeUndefined();
    expect(service.extensionSessions.get('session-1')).toBeUndefined();
  });

  it('does not register legacy extension window aliases when tracking tab sessions', () => {
    const service = createService();
    service.trackExtensionSession(
      'session-1',
      'agent-1',
      'web-auto-target',
      'chrome',
      undefined,
      101
    );

    expect(service.extensionSessionsByTabId.get('101')).toBe('session-1');
    expect(Array.from(service.extensionSessionsByTabId.keys())).toEqual(['101']);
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

  it('uses managed defaults when persisted profile data omits the real-browser mode', async () => {
    const service = createService();
    service.browserProfileServiceRef.getProfile.mockResolvedValue({
      id: 'browser-profile-myra-personalization-restricted',
      settings: {},
    });

    const playwrightSpy = jest
      .spyOn(PlaywrightBrowserProvider.prototype, 'navigateToUrl')
      .mockResolvedValue({
        sessionId: 'session-1',
        url: 'https://chatgpt.com/images',
        title: 'fallback',
        success: true,
      });

    const result = await service.navigateToUrl(
      'session-1',
      'window-1',
      'https://chatgpt.com/images',
      {
        browserProfileId: 'browser-profile-myra-personalization-restricted',
      },
      'myra-personalization'
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('real browser');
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

  it('opens a background tab without creating or focusing a Chrome window for synthetic web tools', async () => {
    const service = createService();
    const openTab = jest.fn().mockResolvedValue({ success: true, tabId: 2001 });
    const listTabs = jest
      .fn()
      .mockResolvedValueOnce([
        {
          id: 1555,
          index: 0,
          url: 'https://www.google.com/search?q=most+populate+browsers+ranked',
          title: 'most populate browsers ranked - Google Search',
          active: true,
          windowId: 17,
        },
      ])
      .mockResolvedValue([
        {
          id: 2001,
          index: 0,
          url: 'https://suno.com/home',
          title: 'Suno | AI Music Generator',
          active: false,
          windowId: 91,
        },
        {
          id: 1555,
          index: 1,
          url: 'https://www.google.com/search?q=most+populate+browsers+ranked',
          title: 'most populate browsers ranked - Google Search',
          active: true,
          windowId: 17,
        },
      ]);
    service.chromeExtensionService = {
      openTab,
      listTabs,
    };

    jest.spyOn(service as any, 'resolveChromeExtensionAllowedOrigins').mockResolvedValue(null);
    jest.spyOn(service as any, 'applyChromeExtensionNetworkPolicy').mockResolvedValue(undefined);
    let releaseSnapshot!: () => void;
    const snapshotFinished = new Promise<void>(resolve => {
      releaseSnapshot = resolve;
    });
    jest.spyOn(service as any, 'captureExtensionHtmlSnapshot').mockReturnValue(snapshotFinished);

    let navigationSettled = false;
    const resultPromise = (BrowserAutomationService.prototype as any).navigateWithChromeExtension
      .call(
        service,
        'session-1',
        'web-auto-custom-web-suno-myra-session-1',
        'https://suno.com/create',
        {
          openInNewTab: true,
          openInBackground: true,
          timeoutMs: 8000,
        },
        'root-agent'
      )
      .then((result: any) => {
        navigationSettled = true;
        return result;
      });
    await Promise.resolve();
    expect(navigationSettled).toBe(false);
    releaseSnapshot();
    const result = await resultPromise;

    expect(openTab).toHaveBeenCalledWith(
      'https://suno.com/create',
      expect.objectContaining({
        active: false,
        windowId: 17,
        allowWindowBootstrap: false,
      })
    );
    expect(openTab.mock.calls[0]?.[1]).not.toHaveProperty('newWindow');
    expect(result.success).toBe(true);
    expect(result.windowId).toBe('web-auto-custom-web-suno-myra-session-1');
    expect(service.extensionSessions.get('session-1')).toEqual(
      expect.objectContaining({
        tabId: 2001,
        browserWindowId: 91,
      })
    );
  });

  it('returns structured unavailable when background openTab reports no current window', async () => {
    const service = createService();
    const openTab = jest.fn().mockResolvedValue({ success: false, error: 'No current window' });
    const listTabs = jest.fn().mockResolvedValue([
      {
        id: 1555,
        index: 1,
        url: 'https://www.google.com/',
        title: 'Google',
        active: true,
        windowId: 17,
      },
    ]);
    service.chromeExtensionService = { openTab, listTabs };

    jest.spyOn(service as any, 'resolveChromeExtensionAllowedOrigins').mockResolvedValue(null);

    const result = await (
      BrowserAutomationService.prototype as any
    ).navigateWithChromeExtension.call(
      service,
      'session-1',
      'web-auto-cold-background-session-1',
      'https://console.aglit.app/',
      { openInNewTab: true, openInBackground: true, timeoutMs: 8000 },
      'root-agent'
    );

    expect(openTab).toHaveBeenCalledTimes(1);
    expect(openTab).toHaveBeenCalledWith(
      'https://console.aglit.app/',
      expect.objectContaining({
        active: false,
        windowId: 17,
        allowWindowBootstrap: false,
      })
    );
    expect(openTab.mock.calls[0]?.[1]).not.toHaveProperty('newWindow');
    expect(result).toEqual(
      expect.objectContaining({
        success: false,
        error: expect.stringContaining('No safe background Chrome window is available'),
      })
    );
    expect(service.extensionSessions.get('session-1')).toBeUndefined();
  });

  it('fails new-tab Chrome extension navigation when openTab does not return a tab id', async () => {
    const service = createService();
    const openTab = jest.fn().mockResolvedValue({ success: true });
    service.chromeExtensionService = {
      openTab,
      listTabs: jest.fn(),
    };

    jest.spyOn(service as any, 'resolveChromeExtensionAllowedOrigins').mockResolvedValue(null);
    jest.spyOn(service as any, 'applyChromeExtensionNetworkPolicy').mockResolvedValue(undefined);
    jest.spyOn(service as any, 'captureExtensionHtmlSnapshot').mockResolvedValue(undefined);

    const result = await (
      BrowserAutomationService.prototype as any
    ).navigateWithChromeExtension.call(
      service,
      'session-1',
      undefined,
      'https://chatgpt.com/images',
      {
        openInNewTab: true,
        openInBackground: true,
        timeoutMs: 8000,
      },
      'root-agent'
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('did not return a tab id');
    expect(service.extensionSessions.get('session-1')).toBeUndefined();
  });

  it('fails new-tab Chrome extension navigation when openTab reuses the tracked tab', async () => {
    const service = createService();
    const openTab = jest.fn().mockResolvedValue({ success: true, tabId: 2001 });
    service.chromeExtensionService = {
      openTab,
      listTabs: jest.fn(),
    };
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '2001',
      tabId: 2001,
      browserWindowId: 17,
    });

    jest.spyOn(service as any, 'resolveChromeExtensionAllowedOrigins').mockResolvedValue(null);
    jest.spyOn(service as any, 'applyChromeExtensionNetworkPolicy').mockResolvedValue(undefined);
    jest.spyOn(service as any, 'captureExtensionHtmlSnapshot').mockResolvedValue(undefined);

    const result = await (
      BrowserAutomationService.prototype as any
    ).navigateWithChromeExtension.call(
      service,
      'session-1',
      undefined,
      'https://chatgpt.com/images',
      {
        openInNewTab: true,
        openInBackground: true,
        timeoutMs: 8000,
      },
      'root-agent'
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('reused the current tracked tab');
    expect(service.extensionSessions.get('session-1')).toEqual(
      expect.objectContaining({
        tabId: 2001,
        browserWindowId: 17,
      })
    );
  });

  it('fails new-tab Chrome extension navigation when openTab reuses an existing tab and fallback is disallowed', async () => {
    const service = createService();
    const openTab = jest.fn().mockResolvedValue({ success: true, tabId: 1555 });
    const listTabs = jest.fn().mockResolvedValue([
      {
        id: 1555,
        index: 1,
        url: 'https://www.google.com/search?q=most+populate+browsers+ranked',
        title: 'most populate browsers ranked - Google Search',
        active: true,
        windowId: 17,
      },
    ]);
    service.chromeExtensionService = {
      openTab,
      listTabs,
    };

    jest.spyOn(service as any, 'resolveChromeExtensionAllowedOrigins').mockResolvedValue(null);
    jest.spyOn(service as any, 'applyChromeExtensionNetworkPolicy').mockResolvedValue(undefined);
    jest.spyOn(service as any, 'captureExtensionHtmlSnapshot').mockResolvedValue(undefined);

    const result = await (
      BrowserAutomationService.prototype as any
    ).navigateWithChromeExtension.call(
      service,
      'session-1',
      undefined,
      'https://chatgpt.com/images',
      {
        tabId: 1555,
        openInNewTab: true,
        openInBackground: true,
        timeoutMs: 8000,
      },
      'root-agent'
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('Refusing to take over an existing tab');
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(listTabs).toHaveBeenCalledTimes(1);
    expect(service.extensionSessions.get('session-1')).toBeUndefined();
  });

  it('does not issue tab activation after opening a background extension tab', async () => {
    const service = createService();
    const openTab = jest.fn().mockResolvedValue({ success: true, tabId: 2001 });
    const listTabs = jest
      .fn()
      .mockResolvedValueOnce([
        {
          id: 1555,
          index: 1,
          url: 'https://www.google.com/search?q=most+populate+browsers+ranked',
          title: 'most populate browsers ranked - Google Search',
          active: true,
          windowId: 17,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 2001,
          index: 0,
          url: 'https://chatgpt.com/images',
          title: 'ChatGPT Images | AI Image Generator',
          active: false,
          windowId: 17,
        },
        {
          id: 1555,
          index: 1,
          url: 'https://www.google.com/search?q=most+populate+browsers+ranked',
          title: 'most populate browsers ranked - Google Search',
          active: true,
          windowId: 17,
        },
      ])
      .mockResolvedValue([
        {
          id: 2001,
          index: 0,
          url: 'https://chatgpt.com/images',
          title: 'ChatGPT Images | AI Image Generator',
          active: false,
          windowId: 17,
        },
        {
          id: 1555,
          index: 1,
          url: 'https://www.google.com/search?q=most+populate+browsers+ranked',
          title: 'most populate browsers ranked - Google Search',
          active: true,
          windowId: 17,
        },
      ]);
    const activateTab = jest.fn().mockResolvedValue({ success: true });
    service.chromeExtensionService = {
      openTab,
      listTabs,
      activateTab,
    };

    jest.spyOn(service as any, 'resolveChromeExtensionAllowedOrigins').mockResolvedValue(null);
    jest.spyOn(service as any, 'applyChromeExtensionNetworkPolicy').mockResolvedValue(undefined);
    jest.spyOn(service as any, 'captureExtensionHtmlSnapshot').mockResolvedValue(undefined);

    const result = await (
      BrowserAutomationService.prototype as any
    ).navigateWithChromeExtension.call(
      service,
      'session-1',
      undefined,
      'https://chatgpt.com/images',
      {
        openInNewTab: true,
        openInBackground: true,
        timeoutMs: 8000,
      },
      'root-agent'
    );

    expect(result.success).toBe(true);
    expect(openTab).toHaveBeenCalledWith(
      'https://chatgpt.com/images',
      expect.objectContaining({
        active: false,
      })
    );
    expect(activateTab).not.toHaveBeenCalled();
    expect(service.extensionSessions.get('session-1')).toEqual(
      expect.objectContaining({
        tabId: 2001,
        browserWindowId: 17,
      })
    );
  });

  it('does not reactivate Chrome tabs after creating a background extension page', async () => {
    const service = createService();
    const openTab = jest.fn().mockResolvedValue({ success: true, tabId: 2001 });
    const listTabs = jest.fn().mockResolvedValue([
      {
        id: 2001,
        index: 0,
        url: 'https://chatgpt.com/images',
        title: 'ChatGPT Images | AI Image Generator',
        active: false,
        windowId: 17,
      },
      {
        id: 1555,
        index: 1,
        url: 'https://www.google.com/search?q=most+populate+browsers+ranked',
        title: 'most populate browsers ranked - Google Search',
        active: true,
        windowId: 17,
      },
    ]);
    const activateTab = jest.fn().mockResolvedValue({ success: true });
    service.chromeExtensionService = {
      openTab,
      listTabs,
      activateTab,
    };
    jest.spyOn(service as any, 'resolveRuntime').mockReturnValue('extension');
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '1555',
      tabId: 1555,
      browserWindowId: 17,
    });
    service.extensionSessionsByTabId.set('1555', 'session-1');
    service.extensionSessionsByTabId.set('1555', 'session-1');

    const result = await service.createNewPage('session-1', 'https://chatgpt.com/images', {
      active: false,
    });

    expect(result.success).toBe(true);
    expect(openTab).toHaveBeenCalledWith(
      'https://chatgpt.com/images',
      expect.objectContaining({
        active: false,
      })
    );
    expect(activateTab).not.toHaveBeenCalled();
    expect(service.extensionSessions.get('session-1')).toEqual(
      expect.objectContaining({
        tabId: 2001,
        browserWindowId: 17,
      })
    );
  });

  it('keeps extension tab selection scoped to the same browser window after close_tab', async () => {
    const service = createService();
    const listTabs = jest
      .fn()
      .mockResolvedValueOnce([
        {
          id: 1555,
          index: 1,
          url: 'https://example.com',
          title: 'Example',
          active: true,
          windowId: 17,
        },
        {
          id: 2001,
          index: 0,
          url: 'https://chatgpt.com/images',
          title: 'ChatGPT Images',
          active: false,
          windowId: 91,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 1555,
          index: 1,
          url: 'https://example.com',
          title: 'Example',
          active: true,
          windowId: 17,
        },
        {
          id: 2002,
          index: 0,
          url: 'https://chatgpt.com/images',
          title: 'ChatGPT Images',
          active: false,
          windowId: 91,
        },
      ]);
    service.chromeExtensionService = {
      listTabs,
      closeTab: jest.fn().mockResolvedValue({ success: true }),
    };
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '2001',
      tabId: 2001,
      browserWindowId: 91,
    });
    service.extensionSessionsByTabId.set('2001', 'session-1');
    service.extensionSessionsByTabId.set('2001', 'session-1');

    jest.spyOn(service as any, 'resolveRuntime').mockReturnValue('extension');

    const result = await service.closePage('session-1', 0, { tabId: 2001 });

    expect(result.success).toBe(true);
    expect(service.extensionSessions.get('session-1')).toEqual(
      expect.objectContaining({
        tabId: 2002,
        browserWindowId: 91,
      })
    );
  });

  it('scopes extension tab listing to the tracked browser window', async () => {
    const service = createService();
    service.chromeExtensionService = {
      listTabs: jest.fn().mockResolvedValue([
        {
          id: 644937629,
          index: 8,
          url: 'https://www.google.com/search?q=most+populate+browsers+ranked',
          title: 'most populate browsers ranked - Google Search',
          active: true,
          windowId: 17,
        },
        {
          id: 644937632,
          index: 0,
          url: 'https://suno.com/home',
          title: 'Suno | AI Music Generator',
          active: true,
          windowId: 91,
        },
        {
          id: 644937633,
          index: 1,
          url: 'chrome://extensions/',
          title: 'Extensions',
          active: false,
          windowId: 91,
        },
      ]),
    };
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '644937632',
      tabId: 644937632,
      browserWindowId: 91,
    });

    jest.spyOn(service as any, 'resolveRuntime').mockReturnValue('extension');

    const pages = await service.getAllPages('session-1');

    expect(pages).toEqual([
      {
        index: 0,
        tabId: 644937632,
        url: 'https://suno.com/home',
        title: 'Suno | AI Music Generator',
        isActive: true,
      },
      {
        index: 1,
        tabId: 644937633,
        url: 'chrome://extensions/',
        title: 'Extensions',
        isActive: false,
      },
    ]);
  });

  it('lists extension tabs across all browser windows when includeAllWindows=true', async () => {
    const service = createService();
    service.chromeExtensionService = {
      listTabs: jest.fn().mockResolvedValue([
        {
          id: 644937629,
          index: 8,
          url: 'https://www.google.com/search?q=most+populate+browsers+ranked',
          title: 'most populate browsers ranked - Google Search',
          active: true,
          windowId: 17,
        },
        {
          id: 644937632,
          index: 0,
          url: 'https://suno.com/home',
          title: 'Suno | AI Music Generator',
          active: true,
          windowId: 91,
        },
      ]),
    };
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '644937632',
      tabId: 644937632,
      browserWindowId: 91,
    });

    jest.spyOn(service as any, 'resolveRuntime').mockReturnValue('extension');

    const pages = await service.getAllPages('session-1', { includeAllWindows: true });

    expect(pages).toEqual([
      {
        index: 8,
        tabId: 644937629,
        url: 'https://www.google.com/search?q=most+populate+browsers+ranked',
        title: 'most populate browsers ranked - Google Search',
        isActive: true,
        windowId: 17,
      },
      {
        index: 0,
        tabId: 644937632,
        url: 'https://suno.com/home',
        title: 'Suno | AI Music Generator',
        isActive: true,
        windowId: 91,
      },
    ]);
  });

  it('filters extension tab listing by explicit browserWindowId when requested', async () => {
    const service = createService();
    service.chromeExtensionService = {
      listTabs: jest.fn().mockResolvedValue([
        {
          id: 644937629,
          index: 8,
          url: 'https://www.google.com/search?q=most+populate+browsers+ranked',
          title: 'most populate browsers ranked - Google Search',
          active: true,
          windowId: 17,
        },
        {
          id: 644937632,
          index: 0,
          url: 'https://suno.com/home',
          title: 'Suno | AI Music Generator',
          active: true,
          windowId: 91,
        },
      ]),
    };
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '644937632',
      tabId: 644937632,
      browserWindowId: 91,
    });

    jest.spyOn(service as any, 'resolveRuntime').mockReturnValue('extension');

    const pages = await service.getAllPages('session-1', { browserWindowId: 17 });

    expect(pages).toEqual([
      {
        index: 8,
        tabId: 644937629,
        url: 'https://www.google.com/search?q=most+populate+browsers+ranked',
        title: 'most populate browsers ranked - Google Search',
        isActive: true,
        windowId: 17,
      },
    ]);
  });

  it('rehydrates a stale extension session onto live tabs after Chrome restarts', async () => {
    const service = createService();
    service.chromeExtensionService = {
      listTabs: jest.fn().mockResolvedValue([
        {
          id: 9001,
          index: 0,
          url: 'https://console.aglit.ai/employees/device/chats',
          title: 'Aglit Workspace',
          active: true,
          windowId: 101,
        },
      ]),
    };
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '694838843',
      browserType: 'chrome',
      tabId: 694838919,
      browserWindowId: 694838843,
    });
    service.extensionSessionsByTabId.set('694838919', 'session-1');
    jest.spyOn(service as any, 'resolveRuntime').mockReturnValue('extension');

    const pages = await service.getAllPages('session-1');

    expect(pages).toEqual([
      {
        index: 0,
        tabId: 9001,
        url: 'https://console.aglit.ai/employees/device/chats',
        title: 'Aglit Workspace',
        isActive: true,
      },
    ]);
    expect(service.extensionSessions.get('session-1')).toEqual(
      expect.objectContaining({ tabId: 9001, browserWindowId: 101 })
    );
    expect(service.extensionSessionsByTabId.has('694838919')).toBe(false);
    expect(service.extensionSessionsByTabId.get('9001')).toBe('session-1');
  });

  it('invalidates stale extension targets instead of returning a phantom empty tab', async () => {
    const service = createService();
    service.chromeExtensionService = { listTabs: jest.fn().mockResolvedValue([]) };
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '694838843',
      browserType: 'chrome',
      tabId: 694838919,
      browserWindowId: 694838843,
    });
    service.extensionSessionsByTabId.set('694838919', 'session-1');
    service.getPageInfo = jest.fn().mockResolvedValue({ url: '', title: '' });
    jest.spyOn(service as any, 'resolveRuntime').mockReturnValue('extension');

    await expect(service.getAllPages('session-1')).resolves.toEqual([]);
    expect(service.getPageInfo).not.toHaveBeenCalled();
    expect(service.extensionSessions.get('session-1')).toEqual(
      expect.objectContaining({
        windowId: 'ext-session-1',
        tabId: undefined,
        browserWindowId: undefined,
      })
    );
    expect(service.extensionSessionsByTabId.has('694838919')).toBe(false);
  });

  it('keeps the requested chat session for concrete window ids', () => {
    const service = createService();
    const baseResolveSpy = jest
      .spyOn(PlaywrightBrowserProvider.prototype, 'resolveSessionIdForAgent')
      .mockImplementation((_agentId, requestedSessionId) => {
        if (requestedSessionId) {
          return requestedSessionId;
        }
        return 'attached-meridian-session';
      });

    const resolved = service.resolveSessionIdForAgent(
      'import6ce4fd8b7a_meridian-lucas',
      'chat-mmjwewm0-fc4d2y1y',
      '4312'
    );

    expect(resolved).toBe('chat-mmjwewm0-fc4d2y1y');
    expect(baseResolveSpy).toHaveBeenCalledWith(
      'import6ce4fd8b7a_meridian-lucas',
      'chat-mmjwewm0-fc4d2y1y',
      '4312'
    );
  });

  it('resolves synthetic tab aliases back to their owned Chrome session', () => {
    const service = createService();
    jest
      .spyOn(PlaywrightBrowserProvider.prototype, 'resolveSessionIdForAgent')
      .mockReturnValue(undefined);
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '1549080761',
      browserType: 'chrome',
      tabId: 894766525,
      browserWindowId: 1549080761,
    });
    service.extensionSessionsByTabId.set('894766525', 'session-1');

    expect(service.resolveSessionIdForAgent('root-agent', undefined, 'tab-894766525')).toBe(
      'session-1'
    );
  });

  it('does not retry background extension file uploads on extension-side rejection', async () => {
    const service = createService();
    const activateTab = jest.fn().mockResolvedValue({ success: true });
    const setFileInputFiles = jest.fn().mockResolvedValueOnce({
      success: false,
      error: 'Not allowed',
    });
    const refreshAvailability = jest.fn();
    const listTabs = jest.fn().mockResolvedValue([
      {
        id: 2001,
        index: 0,
        url: 'https://chatgpt.com/images',
        title: 'ChatGPT Images | AI Image Generator',
        active: false,
        windowId: 17,
      },
    ]);
    service.chromeExtensionService = {
      activateTab,
      setFileInputFiles,
      refreshAvailability,
      listTabs,
    };
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '2001',
      tabId: 2001,
      browserWindowId: 17,
    });
    service.extensionSessionsByTabId.set('2001', 'session-1');
    service.extensionSessionsByTabId.set('2001', 'session-1');
    jest.spyOn(service as any, 'shouldUseChromeExtension').mockResolvedValue(true);
    jest
      .spyOn(service as any, 'withExtensionAvailability')
      .mockImplementation((value: any) => value);

    const result = await service.setFileInputFiles('2001', 'input[type=\"file\"]', [
      '/tmp/image.png',
    ]);

    expect(result.success).toBe(false);
    expect(result.error).toContain('Not allowed');
    expect(setFileInputFiles).toHaveBeenCalledTimes(1);
    expect(refreshAvailability).not.toHaveBeenCalled();
    expect(activateTab).not.toHaveBeenCalled();
  });

  it('fails cleanly when no scriptable tab is available for upload', async () => {
    const service = createService();
    const openTab = jest.fn();
    const setFileInputFiles = jest.fn();
    const listTabs = jest.fn().mockResolvedValue([]);
    service.chromeExtensionService = {
      openTab,
      setFileInputFiles,
      listTabs,
      refreshAvailability: jest.fn(),
    };
    jest.spyOn(service as any, 'shouldUseChromeExtension').mockResolvedValue(true);
    jest
      .spyOn(service as any, 'withExtensionAvailability')
      .mockImplementation((value: any) => value);

    const result = await service.setFileInputFiles('', 'input[type="file"]', ['/tmp/upload.txt']);

    expect(result.success).toBe(false);
    expect(result.backend).toBe('extension');
    expect(result.error).toContain('No scriptable browser tab is available for file upload');
    expect(openTab).not.toHaveBeenCalled();
    expect(setFileInputFiles).not.toHaveBeenCalled();
  });

  it('routes Safari navigation through the Safari extension backend', async () => {
    const service = createService();
    service.browserProfileServiceRef.getProfile.mockResolvedValue(undefined);
    service.safariExtensionBridgeService = {
      enqueueCommand: jest.fn(),
    };
    const safariNavigateSpy = jest
      .spyOn(service as any, 'navigateWithSafariExtension')
      .mockResolvedValue({
        sessionId: 'session-1',
        windowId: '9001',
        url: 'https://example.com',
        title: 'Example Domain',
        success: true,
      });
    const chromeNavigateSpy = jest.spyOn(service as any, 'navigateWithChromeExtension');

    const result = await service.navigateToUrl(
      'session-1',
      undefined,
      'https://example.com',
      {
        browserType: 'safari',
      },
      'root-agent'
    );

    expect(result.success).toBe(true);
    expect(safariNavigateSpy).toHaveBeenCalledTimes(1);
    expect(chromeNavigateSpy).not.toHaveBeenCalled();
  });

  it('executes JavaScript via the Safari extension bridge', async () => {
    const service = createService();
    service.safariExtensionBridgeService = {
      enqueueCommand: jest.fn().mockResolvedValue({
        ok: true,
        result: {
          ok: true,
          tab: {
            id: 42,
            windowId: 7,
          },
          execution: {
            ok: true,
            value: 2,
          },
        },
      }),
    };
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '42',
      browserType: 'safari',
      tabId: 42,
      browserWindowId: 7,
    });
    service.extensionSessionsByTabId.set('42', 'session-1');
    service.extensionSessionsByTabId.set('42', 'session-1');

    const result = await service.executeJavaScript('42', 'return 1 + 1');

    expect(result).toEqual({
      success: true,
      returnValue: 2,
    });
    expect(service.safariExtensionBridgeService.enqueueCommand).toHaveBeenCalledWith(
      'executeScript',
      expect.objectContaining({
        tabId: 42,
      }),
      15000
    );
  });

  it('requires an owned Chrome extension/CDP target when no session is tracked', async () => {
    const service = createService();

    const result = await service.executeJavaScript('window-42', 'return 1 + 1');

    expect(result.success).toBe(false);
    expect(result.error).toContain('No owned Chrome extension/CDP target');
    expect(service.desktopProvider.executeJavaScript).not.toHaveBeenCalled();
  });

  it('returns the Chrome extension timeout without adding fallback text', async () => {
    const service = createService();
    service.buildExtensionControllerMetadataForSession = jest.fn().mockResolvedValue({});
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: 'window-42',
      browserType: 'chrome',
      tabId: 42,
      browserWindowId: 7,
    });
    service.chromeExtensionService = {
      listTabs: jest
        .fn()
        .mockResolvedValue([{ id: 42, url: 'https://example.com', active: true, windowId: 7 }]),
      executeJavaScript: jest.fn().mockResolvedValue({
        success: false,
        error: 'Native message "executeScript" timed out after 8000ms',
      }),
    };

    const result = await service.executeJavaScript('window-42', 'location.pathname');

    expect(result).toEqual({
      success: false,
      error: 'Native message "executeScript" timed out after 8000ms',
    });
    expect(service.desktopProvider.executeJavaScript).not.toHaveBeenCalled();
  });

  it('does not use desktop AppleScript for tracked Chrome desktop sessions', async () => {
    const service = createService();
    service.desktopSessionsByWindowId.set('window-42', 'session-42');
    service.desktopProvider.hasSession.mockReturnValue(true);
    service.desktopProvider.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: 2,
    });

    const result = await service.executeJavaScript('window-42', 'return 1 + 1');

    expect(result.success).toBe(false);
    expect(result.error).toContain('No owned Chrome extension/CDP target');
    expect(service.desktopProvider.executeJavaScript).not.toHaveBeenCalled();
  });

  it('does not fall back to desktop execution when Chrome loses the tracked tab', async () => {
    const service = createService();
    service.buildExtensionControllerMetadata = jest.fn().mockResolvedValue({});
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: 'window-42',
      browserType: 'chrome',
      tabId: 42,
      browserWindowId: 7,
    });
    service.desktopSessionsByWindowId.set('window-42', 'session-42');
    service.desktopProvider.hasSession.mockReturnValue(true);
    service.desktopProvider.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: 2,
    });
    service.chromeExtensionService = {
      listTabs: jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: 42,
            index: 0,
            url: 'https://suno.com/create',
            title: 'Suno | AI Music',
            active: true,
            windowId: 7,
          },
        ])
        .mockResolvedValueOnce([]),
      executeJavaScript: jest.fn().mockResolvedValue({
        success: false,
        error: 'No tab with id: 42',
      }),
    };

    const result = await service.executeJavaScript('window-42', 'return 1 + 1');

    expect(result.success).toBe(false);
    expect(result.error).toContain('No owned Chrome extension/CDP target');
    expect(service.desktopProvider.executeJavaScript).not.toHaveBeenCalled();
  });

  it('prefers an attached electron-automation session over extension tab lookup for numeric window ids', async () => {
    const service = createService();
    const evaluate = jest.fn().mockResolvedValue(2);
    const mainFrame = {
      evaluate,
    };
    service.chromeExtensionService = {
      listTabs: jest.fn().mockResolvedValue([
        {
          id: 2081,
          index: 0,
          url: 'https://example.com',
          title: 'Example',
          active: true,
          windowId: 77,
        },
      ]),
      executeJavaScript: jest.fn().mockResolvedValue({
        success: false,
        error:
          'Target browser tab could not be resolved for the requested window. Refusing to fall back to the active tab.',
      }),
    };
    service.extensionSessions.set('session-ext', {
      agentId: 'root-agent',
      sessionId: 'session-ext',
      windowId: '77',
      browserType: 'chrome',
      tabId: 2081,
      browserWindowId: 77,
    });
    service.extensionSessionsByTabId.set('2081', 'session-ext');
    service.getSessionByWindowIdentifier.mockReturnValue({
      runtime: 'electron-automation',
      page: {
        mainFrame: () => mainFrame,
        frames: () => [mainFrame],
      },
      context: {
        pages: () => [],
      },
      lastActivity: 0,
    });

    const result = await service.executeJavaScript('2081', 'return 1 + 1');

    expect(result).toEqual({
      success: true,
      returnValue: 2,
    });
    expect(service.chromeExtensionService.executeJavaScript).not.toHaveBeenCalled();
    expect(evaluate).toHaveBeenCalled();
  });

  it('fails Safari coordinate clicks without JS injection fallback', async () => {
    const service = createService();
    service.chromeExtensionService = {
      dispatchMouseClick: jest.fn(),
    };
    service.safariExtensionBridgeService = {
      enqueueCommand: jest.fn(),
    };
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '42',
      browserType: 'safari',
      tabId: 42,
      browserWindowId: 7,
    });
    service.extensionSessionsByTabId.set('42', 'session-1');
    service.extensionSessionsByTabId.set('42', 'session-1');

    const result = await service.clickAtCoordinates('session-1', 12, 18);

    expect(result.success).toBe(false);
    expect(result.error).toContain('unsupported');
    expect(service.chromeExtensionService.dispatchMouseClick).not.toHaveBeenCalled();
    expect(service.safariExtensionBridgeService.enqueueCommand).not.toHaveBeenCalled();
  });

  it('captures screenshots via the Safari extension bridge', async () => {
    const service = createService();
    service.safariExtensionBridgeService = {
      enqueueCommand: jest.fn().mockResolvedValue({
        ok: true,
        result: {
          ok: true,
          dataUrl: 'data:image/png;base64,aGVsbG8=',
        },
      }),
    };
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '42',
      browserType: 'safari',
      tabId: 42,
      browserWindowId: 7,
    });

    const screenshotPath = path.join(os.tmpdir(), `browser-automation-safari-${Date.now()}.png`);
    try {
      const result = await service.screenshot('session-1', screenshotPath);

      expect(result).toEqual({
        success: true,
        screenshotPath,
        format: 'png',
      });
      expect(fs.existsSync(screenshotPath)).toBe(true);
      expect(service.safariExtensionBridgeService.enqueueCommand).toHaveBeenCalledWith(
        'captureVisibleTab',
        {},
        10000
      );
    } finally {
      fs.rmSync(screenshotPath, { force: true });
    }
  });

  it('serializes extension typing sequences on the same tab to preserve text order', async () => {
    const service = createService();
    service.chromeExtensionService = {
      executeJavaScript: jest.fn().mockResolvedValue({
        success: true,
        tabId: 42,
        result: {
          hasActive: true,
          isEditable: true,
          tagName: 'textarea',
          id: '',
          role: '',
        },
      }),
      dispatchKeyEvent: jest.fn().mockResolvedValue({
        success: true,
        tabId: 42,
      }),
      insertText: jest.fn().mockResolvedValue({
        success: true,
        tabId: 42,
      }),
    };
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '42',
      browserType: 'chrome',
      tabId: 42,
      browserWindowId: 7,
    });
    service.extensionSessionsByTabId.set('42', 'session-1');

    const order: string[] = [];
    let releaseFirst: () => void = () => undefined;
    const firstSequenceGate = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });

    const typingSpy = jest.spyOn(CdpBrowserAutomationService, 'runCdpTypingSequence');
    typingSpy
      .mockImplementationOnce(async () => {
        order.push('first:start');
        await firstSequenceGate;
        order.push('first:end');
      })
      .mockImplementationOnce(async () => {
        order.push('second:start');
        order.push('second:end');
      });

    const first = service.typeWithSpecialKeys('session-1', 'first prompt', {
      tabId: 42,
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    const second = service.typeWithSpecialKeys('session-1', 'second prompt', {
      tabId: 42,
    });

    await new Promise(resolve => setTimeout(resolve, 10));
    expect(order).toEqual(['first:start']);
    expect(service.chromeExtensionService.executeJavaScript).toHaveBeenCalledTimes(1);

    releaseFirst?.();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult.success).toBe(true);
    expect(secondResult.success).toBe(true);
    expect(order).toEqual(['first:start', 'first:end', 'second:start', 'second:end']);
  });

  it('dispatches full key events when human-like typing is requested', async () => {
    const service = createService();
    service.chromeExtensionService = {
      getExtensionStatus: jest.fn().mockResolvedValue({ capabilities: [] }),
      executeJavaScript: jest.fn().mockResolvedValue({
        success: true,
        tabId: 42,
        result: {
          hasActive: true,
          isEditable: true,
          tagName: 'textarea',
          id: '',
          role: '',
        },
      }),
      dispatchKeyEvent: jest.fn().mockResolvedValue({
        success: true,
        tabId: 42,
      }),
      insertText: jest.fn().mockResolvedValue({
        success: true,
        tabId: 42,
      }),
      sendDebuggerCommand: jest.fn().mockResolvedValue({
        success: true,
        tabId: 42,
      }),
    };
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '42',
      browserType: 'chrome',
      tabId: 42,
      browserWindowId: 7,
    });
    service.extensionSessionsByTabId.set('42', 'session-1');

    const result = await service.typeWithSpecialKeys('session-1', 'ab', { tabId: 42, typingDelayMs: 1 });

    expect(result.success).toBe(true);
    expect(result.typingMethod).toBe('cdp-dispatch');
    expect(service.chromeExtensionService.insertText).not.toHaveBeenCalled();
    expect(
      service.chromeExtensionService.dispatchKeyEvent.mock.calls.map(
        ([event]: any[]) => `${event.type}:${event.key}`
      )
    ).toEqual(['rawKeyDown:a', 'char:a', 'keyUp:a', 'rawKeyDown:b', 'char:b', 'keyUp:b']);
    expect(service.chromeExtensionService.sendDebuggerCommand).not.toHaveBeenCalled();
  });

it('inserts a long email body in one native call by default', async () => {
    const service = createService();
    service.chromeExtensionService = {
      getExtensionStatus: jest.fn().mockResolvedValue({ capabilities: [] }),
      executeJavaScript: jest.fn().mockResolvedValue({
        success: true,
        tabId: 42,
        result: {
          hasActive: true,
          isEditable: true,
          tagName: 'textarea',
          id: '',
          role: '',
        },
      }),
      dispatchKeyEvent: jest.fn().mockResolvedValue({
        success: true,
        tabId: 42,
      }),
      insertText: jest.fn().mockResolvedValue({
        success: true,
        tabId: 42,
      }),
      sendDebuggerCommand: jest.fn().mockResolvedValue({
        success: true,
        tabId: 42,
      }),
    };
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '42',
      browserType: 'chrome',
      tabId: 42,
      browserWindowId: 7,
    });
    service.extensionSessionsByTabId.set('42', 'session-1');

    const result = await service.typeWithSpecialKeys('session-1', 'a'.repeat(2502), { tabId: 42 });

    expect(result.success).toBe(true);
    expect(result.typingMethod).toBe('cdp-insert-text');
    expect(service.chromeExtensionService.insertText).toHaveBeenCalledTimes(1);
    expect(service.chromeExtensionService.insertText).toHaveBeenCalledWith(expect.objectContaining({ text: 'a'.repeat(2502), tabId: 42 }));
    expect(service.chromeExtensionService.dispatchKeyEvent).not.toHaveBeenCalled();
    expect(service.chromeExtensionService.sendDebuggerCommand).not.toHaveBeenCalled();
  });

  it('dispatches keys to a focused remote desktop control surface', async () => {
    const service = createService();
    service.chromeExtensionService = {
      executeJavaScript: jest.fn().mockResolvedValue({
        success: true,
        tabId: 42,
        result: {
          hasActive: true,
          isEditable: false,
          isRemoteControlSurface: true,
          tagName: 'div',
          id: '',
          role: 'application',
        },
      }),
      dispatchKeyEvent: jest.fn().mockResolvedValue({ success: true, tabId: 42 }),
      insertText: jest.fn().mockResolvedValue({ success: true, tabId: 42 }),
    };
    service.extensionSessions.set('session-1', {
      agentId: 'root-agent',
      sessionId: 'session-1',
      windowId: '42',
      browserType: 'chrome',
      tabId: 42,
      browserWindowId: 7,
    });
    service.extensionSessionsByTabId.set('42', 'session-1');

    const result = await service.typeWithSpecialKeys('session-1', 'Z8', { tabId: 42 });

    expect(result).toMatchObject({ success: true, typingMethod: 'cdp-dispatch' });
    expect(service.chromeExtensionService.dispatchKeyEvent).toHaveBeenCalledTimes(6);
  });

  it('keeps typing parallel across different extension tabs', async () => {
    const service = createService();
    service.chromeExtensionService = {
      executeJavaScript: jest.fn().mockImplementation(async (_code: string, options: any) => ({
        success: true,
        tabId: options.tabId,
        result: {
          hasActive: true,
          isEditable: true,
          tagName: 'textarea',
          id: '',
          role: '',
        },
      })),
      dispatchKeyEvent: jest.fn().mockImplementation(async (options: any) => ({
        success: true,
        tabId: options.tabId,
      })),
      insertText: jest.fn().mockImplementation(async (options: any) => ({
        success: true,
        tabId: options.tabId,
      })),
    };
    service.extensionSessions.set('session-a', {
      agentId: 'root-agent',
      sessionId: 'session-a',
      windowId: '42',
      browserType: 'chrome',
      tabId: 42,
      browserWindowId: 7,
    });
    service.extensionSessionsByTabId.set('42', 'session-a');
    service.extensionSessions.set('session-b', {
      agentId: 'root-agent',
      sessionId: 'session-b',
      windowId: '43',
      browserType: 'chrome',
      tabId: 43,
      browserWindowId: 7,
    });
    service.extensionSessionsByTabId.set('43', 'session-b');

    const order: string[] = [];
    let releaseFirst: () => void = () => undefined;
    const firstSequenceGate = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });

    const typingSpy = jest.spyOn(CdpBrowserAutomationService, 'runCdpTypingSequence');
    typingSpy.mockImplementation(async options => {
      if (options.text === 'tab-42') {
        order.push('tab42:start');
        await firstSequenceGate;
        order.push('tab42:end');
        return;
      }
      order.push('tab43:start');
      order.push('tab43:end');
    });

    const tab42 = service.typeWithSpecialKeys('session-a', 'tab-42', { tabId: 42 });
    await new Promise(resolve => setTimeout(resolve, 10));
    const tab43 = service.typeWithSpecialKeys('session-b', 'tab-43', { tabId: 43 });

    await new Promise(resolve => setTimeout(resolve, 20));
    expect(order).toContain('tab43:start');
    expect(order).toContain('tab43:end');
    expect(order).not.toContain('tab42:end');

    releaseFirst?.();
    const [tab42Result, tab43Result] = await Promise.all([tab42, tab43]);
    expect(tab42Result.success).toBe(true);
    expect(tab43Result.success).toBe(true);
  });

  it('serializes extension live frame capture behind in-flight same-tab javascript execution', async () => {
    const service = createService();
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-live-stream-lock-'));
    service.storageManagerRef = {
      getFullFilePath: jest.fn().mockImplementation((parts: string[]) => {
        const resolved = path.join(tempDir, ...parts);
        fs.mkdirSync(resolved, { recursive: true });
        return resolved;
      }),
      get: jest.fn().mockResolvedValue({}),
    };
    service.windowManagementServiceRef = {
      getAppIconBase64: jest.fn().mockResolvedValue('data:image/png;base64,chrome-icon'),
    };
    service.extensionSessions.set('session-1', {
      agentId: 'agent-1',
      sessionId: 'session-1',
      windowId: '42',
      browserType: 'chrome',
      tabId: 42,
      browserWindowId: 7,
    });
    service.extensionSessionsByTabId.set('42', 'session-1');
    service.getExtensionSession = jest
      .fn()
      .mockImplementation((sessionId: string) => service.extensionSessions.get(sessionId) ?? null);
    service.isExtensionAutomationSession = jest.fn().mockReturnValue(true);
    service.buildExtensionControllerMetadata = jest.fn().mockResolvedValue({});
    service.toSessionAssetUri = jest
      .fn()
      .mockImplementation((hostPath: string) => `/session-assets/${path.basename(hostPath)}`);
    service.resolveStandardBrowserSiteMetadata = jest.fn().mockResolvedValue({
      siteName: 'ChatGPT',
      faviconUrl: 'https://chatgpt.com/favicon.ico',
    });
    service.resolveBrowserStreamPresentation = jest.fn().mockResolvedValue({
      appId: 'chatgpt',
      appName: 'ChatGPT',
      appIcon: 'https://chatgpt.com/favicon.ico',
      tabName: 'ChatGPT',
      windowName: 'ChatGPT',
    });
    service.getPageInfo = jest.fn().mockResolvedValue({
      title: 'ChatGPT',
      url: 'https://chatgpt.com/c/example',
    });

    let releaseForeground: () => void = () => undefined;
    const foregroundGate = new Promise<void>(resolve => {
      releaseForeground = resolve;
    });
    const operationOrder: string[] = [];
    const executeJavaScript = jest
      .fn()
      .mockImplementationOnce(async () => {
        operationOrder.push('foreground:start');
        await foregroundGate;
        operationOrder.push('foreground:end');
        return { success: true, tabId: 42, result: 'ok' };
      })
      .mockResolvedValue({ success: true, tabId: 42, result: 'ok' });
    const captureScreenshot = jest.fn().mockImplementation(async () => {
      operationOrder.push('capture:start');
      operationOrder.push('capture:end');
      return { success: true, dataUrl: 'data:image/png;base64,AA==' };
    });
    service.chromeExtensionService = {
      executeJavaScript,
      captureScreenshot,
    };

    const publishEvent = jest.fn().mockResolvedValue(undefined);
    const persistStreamSnapshot = jest.fn().mockResolvedValue(undefined);
    jest.spyOn(container, 'resolve').mockReturnValue({
      publishEvent,
      persistStreamSnapshot,
    } as any);

    const foreground = service.tryExecuteViaExtension('42', '1 + 1', 42);
    await new Promise(resolve => setTimeout(resolve, 10));

    service.triggerBackgroundCapture('session-1', undefined, 'view', 'agent-1', '42');
    await new Promise(resolve => setTimeout(resolve, 25));

    expect(operationOrder).toEqual(['foreground:start']);
    expect(captureScreenshot).not.toHaveBeenCalled();

    releaseForeground?.();
    await foreground;
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(operationOrder).toEqual([
      'foreground:start',
      'foreground:end',
      'capture:start',
      'capture:end',
    ]);
    expect(captureScreenshot).toHaveBeenCalledTimes(1);
  });
});

describe('BrowserAutomationService extension-only input guards', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('reports a failed targeted wheel instead of scrolling the page root', async () => {
    const service = createService();
    service.trackExtensionSession('session-1', 'agent-1', '17', 'chrome', undefined, 42, 17);
    service.buildExtensionControllerMetadataForSession = jest.fn().mockResolvedValue({});
    const executeJavaScript = jest.fn();
    service.chromeExtensionService = {
      dispatchMouseWheel: jest.fn().mockResolvedValue({ success: false, error: 'Unknown method' }),
      executeJavaScript,
    };

    await expect(
      service.scrollBy('session-1', { deltaX: 150 }, { tabId: 42, x: 789, y: 209 })
    ).rejects.toThrow('Unknown method');
    expect(executeJavaScript).not.toHaveBeenCalled();
  });

  it('refuses click, type, and scroll when only a desktop fallback session is addressable', async () => {
    const service = createService();
    const click = jest.fn().mockResolvedValue({ success: true });
    const type = jest.fn().mockResolvedValue({ success: true });
    const scroll = jest.fn().mockResolvedValue(undefined);
    service.desktopProvider = {
      hasSession: jest.fn().mockReturnValue(true),
      executeJavaScript: jest.fn(),
      click,
      type,
      scroll,
    };
    service.desktopSessions.set('stale-desktop-session', {
      agentId: 'agent-1',
      sessionId: 'stale-desktop-session',
      windowId: '77',
    });
    service.desktopSessionsByWindowId.set('77', 'stale-desktop-session');

    const clickResult = await service.clickAtCoordinates('stale-desktop-session', 12, 18);
    const typeResult = await service.typeWithSpecialKeys('stale-desktop-session', 'do not leak', {
      pressEnter: true,
      clearBehavior: 'selectAllDelete',
    });
    await expect(
      service.scrollBy('stale-desktop-session', { deltaX: 0, deltaY: 240 })
    ).rejects.toThrow('requires an addressable extension tab');

    expect(clickResult).toEqual(
      expect.objectContaining({
        success: false,
        error: expect.stringContaining('requires an addressable extension tab'),
      })
    );
    expect(typeResult).toEqual(
      expect.objectContaining({
        success: false,
        error: expect.stringContaining('requires an addressable extension tab'),
        typingMethod: 'unsupported',
      })
    );
    expect(click).not.toHaveBeenCalled();
    expect(type).not.toHaveBeenCalled();
    expect(scroll).not.toHaveBeenCalled();
  });
});

describe('explicit tab execution ownership', () => {
  it('keeps conversations in the same Chrome window isolated during reads', async () => {
    const service = createService();
    service.trackExtensionSession('first', 'agent', '17', 'chrome', undefined, 41, 17);
    service.trackExtensionSession('second', 'agent', '17', 'chrome', undefined, 42, 17);
    service.shouldUseChromeExtension = jest.fn().mockResolvedValue(true);
    service.buildExtensionControllerMetadataForSession = jest.fn().mockResolvedValue({});
    service.withExtensionAvailability = (value: unknown) => value;
    service.chromeExtensionService = {
      executeJavaScript: jest.fn().mockResolvedValue({ success: true, result: 'ok', tabId: 42 }),
      listTabs: jest.fn().mockResolvedValue([
        { id: 41, windowId: 17, url: 'https://example.com', active: false },
        { id: 42, windowId: 17, url: 'https://example.com', active: true },
      ]),
    };
    const result = await service.tryExecuteViaChromeExtension('17', 'document.title', 42);
    expect(result.success).toBe(true);
    expect(service.extensionSessions.get('first').tabId).toBe(41);
    expect(service.extensionSessions.get('second').tabId).toBe(42);
    expect(service.extensionSessionsByTabId.get('41')).toBe('first');
    expect(service.extensionSessionsByTabId.get('42')).toBe('second');
    expect(service.buildExtensionControllerMetadataForSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'second' })
    );
  });
});
