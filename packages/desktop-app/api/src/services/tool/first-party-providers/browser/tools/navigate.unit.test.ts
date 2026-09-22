/// <reference types="jest" />
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as { ReadableStream?: typeof ReadableStream }).ReadableStream ??= ReadableStream;
(globalThis as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as { MessageChannel?: typeof MessageChannel }).MessageChannel ??= MessageChannel;

import type { BrowserService } from '../../../../core/browser/browser-automation-service';
import type { BrowserProfileService } from '../../../../profile/browser-profile-service';
import { NavigateTool, resolveNavigateRuntime } from './navigate';

const createBrowserServiceMock = (): jest.Mocked<Partial<BrowserService>> => ({
  resolveSessionIdForAgent: jest.fn(),
  generateSessionId: jest.fn(() => 'session-1'),
  navigateToUrl: jest.fn(),
});

const createBrowserProfileServiceMock = (): jest.Mocked<Partial<BrowserProfileService>> => ({
  getProfile: jest.fn(),
});

describe('NavigateTool electron automation runtime', () => {
  it('resolves runtime to electron-automation for canonical identifiers', () => {
    expect(resolveNavigateRuntime({ runtime: 'electron-automation' })).toBe('electron-automation');
    expect(resolveNavigateRuntime({ runtime: 'chrome' })).toBe('chrome');
  });

  it('requires url for all navigate runtimes', () => {
    const tool = new NavigateTool(
      {} as unknown as BrowserService,
      {} as unknown as BrowserProfileService
    );
    expect(() => tool.validateArgs({ runtime: 'electron-automation' })).toThrow(
      'url parameter is required'
    );
    expect(() => tool.validateArgs({ runtime: 'chrome' })).toThrow('url parameter is required');
  });

  it('requires a real window id for electron automation runtime', () => {
    const tool = new NavigateTool(
      {} as unknown as BrowserService,
      {} as unknown as BrowserProfileService
    );
    expect(() =>
      tool.validateArgs({ runtime: 'electron-automation', url: 'https://example.com' })
    ).toThrow('windowId is required for runtime "electron-automation"');
    expect(() =>
      tool.validateArgs({
        runtime: 'electron-automation',
        url: 'https://example.com',
        windowId: 'electron-automation:com.meridian.desktop',
      })
    ).toThrow('windowId must be the real OS window id for runtime "electron-automation"');
  });

  it('returns the shared unavailable state for cold background navigation', async () => {
    const browserService = createBrowserServiceMock();
    const browserProfileService = createBrowserProfileServiceMock();
    browserService.navigateToUrl.mockResolvedValue({
      success: false,
      error:
        'No safe background Chrome window is available. Open an extension-bearing Chrome window and retry; foreground activation and window bootstrap are disabled.',
      sessionId: 'session-1',
      url: 'https://example.com/',
      title: '',
    } as any);
    const tool = new NavigateTool(
      browserService as unknown as BrowserService,
      browserProfileService as unknown as BrowserProfileService
    );

    const runResult = await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      url: 'https://example.com/',
      openInBackground: true,
    });

    expect(runResult.result.isError).toBe(true);
    expect(runResult.result._meta).toMatchObject({
      status: 'unavailable',
      code: 'no_safe_background_window',
    });
  });

  it('rejects explicit chrome runtime when the browser profile is restricted', async () => {
    const browserService = createBrowserServiceMock();
    const browserProfileService = createBrowserProfileServiceMock();
    browserProfileService.getProfile.mockResolvedValue({
      id: 'restricted-profile',
      settings: {
        securitySettings: {
          allowedOrigins: ['https://www.reddit.com/*'],
        },
      },
    } as any);

    const tool = new NavigateTool(
      browserService as unknown as BrowserService,
      browserProfileService as unknown as BrowserProfileService
    );

    const runResult = await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      url: 'https://www.reddit.com/search/?q=bikes',
      runtime: 'chrome',
      browserProfileId: 'restricted-profile',
    });

    expect(runResult.result.isError).toBe(true);
    expect(runResult.result.content?.[0]).toMatchObject({
      type: 'text',
    });
    expect((runResult.result.content?.[0] as any)?.text).toContain(
      'runtime "chrome" is broader than browser profile "restricted-profile" restrictions'
    );
    expect(browserService.navigateToUrl).not.toHaveBeenCalled();
  });

  it('rejects top-level navigation when the URL is outside the restricted profile allowlist', async () => {
    const browserService = createBrowserServiceMock();
    const browserProfileService = createBrowserProfileServiceMock();
    browserProfileService.getProfile.mockResolvedValue({
      id: 'restricted-profile',
      settings: {
        securitySettings: {
          allowedOrigins: ['https://chatgpt.com/*', 'https://*.oaistatic.com/*'],
        },
      },
    } as any);

    const tool = new NavigateTool(
      browserService as unknown as BrowserService,
      browserProfileService as unknown as BrowserProfileService
    );

    const runResult = await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      url: 'https://www.reddit.com/search/?q=bikes',
      browserProfileId: 'restricted-profile',
    });

    expect(runResult.result.isError).toBe(true);
    expect((runResult.result.content?.[0] as any)?.text).toContain(
      'is outside browser profile "restricted-profile" allowed origins'
    );
    expect((runResult.result as any)?._meta?.reason).toBe('origin_not_allowed');
    expect(browserService.navigateToUrl).not.toHaveBeenCalled();
  });

  it('uses a reusable sandbox without forcing a per-run fork', async () => {
    const browserService = createBrowserServiceMock();
    const browserProfileService = createBrowserProfileServiceMock();
    browserProfileService.getProfile.mockResolvedValue({
      id: 'reusable-profile',
      settings: {
        sessionOptions: {
          mode: 'reusable-sandbox',
        },
      },
    } as any);
    browserService.navigateToUrl.mockResolvedValue({
      success: false,
      error: 'expected test stop',
      sessionId: 'session-1',
      url: 'https://chatgpt.com',
      title: '',
    } as any);

    const tool = new NavigateTool(
      browserService as unknown as BrowserService,
      browserProfileService as unknown as BrowserProfileService
    );

    await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      url: 'https://chatgpt.com',
      browserProfileId: 'reusable-profile',
    });

    expect(browserService.navigateToUrl).toHaveBeenCalledTimes(1);
    expect(browserService.navigateToUrl.mock.calls[0]?.[3]).toMatchObject({
      browserProfileId: 'reusable-profile',
      forkProfile: false,
    });
  });

  it('leaves real-browser profiles unforced so the browser service can route them to extension automation', async () => {
    const browserService = createBrowserServiceMock();
    const browserProfileService = createBrowserProfileServiceMock();
    browserProfileService.getProfile.mockResolvedValue({
      id: 'real-profile',
      settings: {
        sessionOptions: {
          mode: 'real',
        },
      },
    } as any);
    browserService.navigateToUrl.mockResolvedValue({
      success: false,
      error: 'expected test stop',
      sessionId: 'session-1',
      url: 'https://cbsnews.com',
      title: '',
    } as any);

    const tool = new NavigateTool(
      browserService as unknown as BrowserService,
      browserProfileService as unknown as BrowserProfileService
    );

    await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      url: 'https://cbsnews.com',
      browserProfileId: 'real-profile',
    });

    expect(browserService.navigateToUrl).toHaveBeenCalledTimes(1);
    expect(browserService.navigateToUrl.mock.calls[0]?.[3]).toMatchObject({
      browserProfileId: 'real-profile',
    });
    expect(browserService.navigateToUrl.mock.calls[0]?.[3]?.forkProfile).toBeUndefined();
  });

  it('defaults navigate to opening a new tab when only windowId is provided', async () => {
    const browserService = createBrowserServiceMock();
    const browserProfileService = createBrowserProfileServiceMock();
    browserService.navigateToUrl.mockResolvedValue({
      success: false,
      error: 'expected test stop',
      sessionId: 'session-1',
      url: 'https://chatgpt.com',
      title: '',
    } as any);

    const tool = new NavigateTool(
      browserService as unknown as BrowserService,
      browserProfileService as unknown as BrowserProfileService
    );

    await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      url: 'https://chatgpt.com',
      windowId: '123',
    });

    expect(browserService.navigateToUrl).toHaveBeenCalledTimes(1);
    expect(browserService.navigateToUrl.mock.calls[0]?.[3]).toMatchObject({
      openInNewTab: true,
      openInBackground: true,
      startInFocus: false,
    });
    expect(browserService.navigateToUrl.mock.calls[0]?.[3]?.tabId).toBeUndefined();
  });

  it('preserves explicit background navigation requests', async () => {
    const browserService = createBrowserServiceMock();
    const browserProfileService = createBrowserProfileServiceMock();
    browserService.navigateToUrl.mockResolvedValue({
      success: false,
      error: 'expected test stop',
      sessionId: 'session-1',
      url: 'https://chatgpt.com',
      title: '',
    } as any);

    const tool = new NavigateTool(
      browserService as unknown as BrowserService,
      browserProfileService as unknown as BrowserProfileService
    );

    await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      url: 'https://chatgpt.com',
      windowId: '123',
      background: true,
    });

    expect(browserService.navigateToUrl).toHaveBeenCalledTimes(1);
    expect(browserService.navigateToUrl.mock.calls[0]?.[3]).toMatchObject({
      openInNewTab: true,
      openInBackground: true,
      startInFocus: false,
    });
  });

  it('reuses the tab when tabId is explicitly provided', async () => {
    const browserService = createBrowserServiceMock();
    const browserProfileService = createBrowserProfileServiceMock();
    browserService.navigateToUrl.mockResolvedValue({
      success: false,
      error: 'expected test stop',
      sessionId: 'session-1',
      url: 'https://chatgpt.com',
      title: '',
    } as any);

    const tool = new NavigateTool(
      browserService as unknown as BrowserService,
      browserProfileService as unknown as BrowserProfileService
    );

    await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      url: 'https://chatgpt.com',
      windowId: '123',
      tabId: 123,
    });

    expect(browserService.navigateToUrl).toHaveBeenCalledTimes(1);
    expect(browserService.navigateToUrl.mock.calls[0]?.[3]).toMatchObject({
      tabId: 123,
      openInNewTab: false,
    });
  });

  it('ignores context tabId unless tabId is explicitly passed in args', async () => {
    const browserService = createBrowserServiceMock();
    const browserProfileService = createBrowserProfileServiceMock();
    browserService.navigateToUrl.mockResolvedValue({
      success: false,
      error: 'expected test stop',
      sessionId: 'session-1',
      url: 'https://chatgpt.com',
      title: '',
    } as any);

    const tool = new NavigateTool(
      browserService as unknown as BrowserService,
      browserProfileService as unknown as BrowserProfileService
    );

    await (tool as any).executeWithBrowser(
      {
        agentId: 'root-agent',
        url: 'https://chatgpt.com',
      },
      {
        agentId: 'root-agent',
        sessionId: 'session-1',
        tabId: 987654,
      }
    );

    expect(browserService.navigateToUrl).toHaveBeenCalledTimes(1);
    expect(browserService.navigateToUrl.mock.calls[0]?.[3]).toMatchObject({
      openInNewTab: true,
    });
    expect(browserService.navigateToUrl.mock.calls[0]?.[3]?.tabId).toBeUndefined();
  });

  it('reuses any non-hidden context session id to keep browser tabs in the same window', async () => {
    const browserService = createBrowserServiceMock();
    const browserProfileService = createBrowserProfileServiceMock();
    browserService.navigateToUrl.mockResolvedValue({
      success: true,
      sessionId: '8c0f5614-3acf-4fea-9a8d-7b5bc2516ea2',
      windowId: '123',
      url: 'https://chatgpt.com',
      title: 'ChatGPT',
    } as any);
    (browserService as any).isExtensionSession = jest.fn(() => false);
    (browserService as any).getLightweightMetadata = jest.fn().mockResolvedValue({
      metadata: {
        sessionStats: { consoleLogs: 0 },
        pageOverview: { activity: { consoleLogs: [] } },
        paths: { capture: {}, session: {} },
      },
      preview: null,
    });
    (browserService as any).toSharedPath = jest.fn((value: string) => value);
    (browserService as any).normalizeWindowIdForDisplay = jest.fn((value: string) => value);

    const tool = new NavigateTool(
      browserService as unknown as BrowserService,
      browserProfileService as unknown as BrowserProfileService
    );

    await (tool as any).executeWithBrowser(
      {
        agentId: 'root-agent',
        url: 'https://chatgpt.com',
      },
      {
        agentId: 'root-agent',
        sessionId: '8c0f5614-3acf-4fea-9a8d-7b5bc2516ea2',
      }
    );

    expect(browserService.resolveSessionIdForAgent).toHaveBeenCalledWith(
      'root-agent',
      '8c0f5614-3acf-4fea-9a8d-7b5bc2516ea2',
      undefined
    );
    expect(browserService.generateSessionId).not.toHaveBeenCalled();
    expect(browserService.navigateToUrl).toHaveBeenCalled();
    expect(browserService.navigateToUrl?.mock.calls[0]?.[0]).toBe(
      '8c0f5614-3acf-4fea-9a8d-7b5bc2516ea2'
    );
  });

  it('does not synthesize a windowId from a returned tabId when navigation omits a real window id', async () => {
    const browserService = createBrowserServiceMock();
    const browserProfileService = createBrowserProfileServiceMock();
    browserService.navigateToUrl.mockResolvedValue({
      success: true,
      sessionId: 'session-1',
      tabId: 644948116,
      url: 'https://chatgpt.com',
      title: 'ChatGPT',
    } as any);
    (browserService as any).isExtensionSession = jest.fn(() => true);
    (browserService as any).getLightweightMetadata = jest.fn().mockResolvedValue({
      metadata: {
        sessionStats: { consoleLogs: 0 },
        pageOverview: { activity: { consoleLogs: [] } },
        paths: { capture: {}, session: {} },
      },
      preview: null,
    });
    (browserService as any).toSharedPath = jest.fn((value: string) => value);
    (browserService as any).normalizeWindowIdForDisplay = jest.fn((value: string) => value);

    const tool = new NavigateTool(
      browserService as unknown as BrowserService,
      browserProfileService as unknown as BrowserProfileService
    );

    const runResult = await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      url: 'https://chatgpt.com',
    });

    expect(runResult.result.isError).not.toBe(true);
    expect((runResult.result as any)?._meta?.windowId).toBeUndefined();
    expect((runResult.result as any)?._meta?.tabId).toBe(644948116);
  });
});
