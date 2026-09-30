/// <reference types="jest" />
import 'reflect-metadata';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as unknown as { ReadableStream?: typeof ReadableStream }).ReadableStream ??=
  ReadableStream;
(globalThis as unknown as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as unknown as { MessageChannel?: typeof MessageChannel }).MessageChannel ??=
  MessageChannel;

import type { BrowserService } from '../../../../core/browser/browser-automation-service';
import type { BrowserProfileService } from '../../../../profile/browser-profile-service';
import {
  awaitNavigationCommit,
  awaitNavigationPaint,
  NavigateTool,
  resolveNavigateRuntime,
} from './navigate';

describe('navigation commit verification', () => {
  const staleResult = {
    success: true,
    sessionId: 'session-1',
    tabId: 123,
    url: 'https://example.com/',
    title: 'Example',
  };

  it('waits for the tracked tab to leave the previous page before returning capture metadata', async () => {
    const readPageInfo = jest
      .fn()
      .mockResolvedValueOnce({ url: 'https://example.com/', title: 'Example' })
      .mockResolvedValueOnce({ url: 'https://console.aglit.app/', title: 'Aglit' });

    await expect(
      awaitNavigationCommit(
        staleResult,
        'https://example.com/',
        'https://console.aglit.app/',
        readPageInfo,
        1000
      )
    ).resolves.toMatchObject({ url: 'https://console.aglit.app/', title: 'Aglit', tabId: 123 });
    expect(readPageInfo).toHaveBeenCalledTimes(2);
  });

  it('fails rather than returning stale page proof when the tab never commits', async () => {
    await expect(
      awaitNavigationCommit(
        staleResult,
        'https://example.com/',
        'https://console.aglit.app/',
        async () => ({ url: 'https://example.com/' }),
        1
      )
    ).rejects.toThrow('did not commit navigation');
  });

  it('accepts a reset redirect back to the same URL only when its document changed', async () => {
    const readPageInfo = jest
      .fn()
      .mockResolvedValueOnce({ url: staleResult.url, timeOrigin: 100 })
      .mockResolvedValueOnce({ url: staleResult.url, timeOrigin: 200 });
    await expect(
      awaitNavigationCommit(
        staleResult,
        staleResult.url,
        'https://example.com/ClearSession',
        readPageInfo,
        1000,
        100
      )
    ).resolves.toMatchObject({ url: staleResult.url });
    expect(readPageInfo).toHaveBeenCalledTimes(2);
  });

  it('does not accept unchanged document state as a completed reset', async () => {
    await expect(
      awaitNavigationCommit(
        staleResult,
        staleResult.url,
        'https://example.com/ClearSession',
        async () => ({ url: staleResult.url, timeOrigin: 100 }),
        1,
        100
      )
    ).rejects.toThrow('did not commit navigation');
  });

  it('does not mistake an already committed redirect for a stale navigation', async () => {
    const readPageInfo = jest.fn();
    const redirected = { ...staleResult, url: 'https://accounts.google.com/' };

    await expect(
      awaitNavigationCommit(
        redirected,
        'https://example.com/',
        'https://console.aglit.app/',
        readPageInfo,
        1000
      )
    ).resolves.toBe(redirected);
    expect(readPageInfo).not.toHaveBeenCalled();
  });

  it('waits for the destination document rather than accepting a newly timestamped old frame', async () => {
    const readDocument = jest
      .fn()
      .mockResolvedValueOnce({
        success: true,
        returnValue: { url: 'https://example.com/', readyState: 'complete', hasContent: true },
      })
      .mockResolvedValueOnce({
        success: true,
        returnValue: {
          url: 'https://console.aglit.app/',
          readyState: 'loading',
          hasContent: false,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        returnValue: {
          url: 'https://console.aglit.app/',
          readyState: 'complete',
          hasContent: true,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        returnValue: {
          url: 'https://console.aglit.app/',
          readyState: 'complete',
          hasContent: true,
        },
      });

    await awaitNavigationPaint('https://console.aglit.app/', readDocument, 1000);
    expect(readDocument).toHaveBeenCalledTimes(4);
  });

  it('fails explicitly when the destination document does not paint', async () => {
    await expect(
      awaitNavigationPaint('https://console.aglit.app/', async () => ({ success: false }), 1)
    ).rejects.toThrow('not ready for a browser capture');
  });

  it('accepts a stable interactive document with visible content while resources keep loading', async () => {
    const readDocument = jest.fn().mockResolvedValue({
      success: true,
      returnValue: {
        url: 'https://www.kdor.ks.gov/Apps/Misc/Miscellaneous/CertDefaultCheckRegNum',
        readyState: 'interactive',
        hasContent: true,
      },
    });

    await awaitNavigationPaint(
      'https://www.kdor.ks.gov/Apps/Misc/Miscellaneous/CertDefaultCheckRegNum',
      readDocument,
      1000
    );
    expect(readDocument).toHaveBeenCalledTimes(2);
  });

  it('waits for content after a new tab redirects within the authenticated app', async () => {
    const readDocument = jest
      .fn()
      .mockResolvedValueOnce({
        success: true,
        returnValue: { url: 'about:blank', readyState: 'complete', hasContent: false },
      })
      .mockResolvedValueOnce({
        success: true,
        returnValue: {
          url: 'https://console.aglit.app/devices/device-1/workspaces/workspace-1/chats',
          readyState: 'complete',
          hasContent: true,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        returnValue: {
          url: 'https://console.aglit.app/devices/device-1/workspaces/workspace-1/chats',
          readyState: 'complete',
          hasContent: true,
        },
      });

    await awaitNavigationPaint('https://console.aglit.app/', readDocument, 1000, true);
    expect(readDocument).toHaveBeenCalledTimes(3);
  });

  it('does not accept content on the entry page when it redirects during paint', async () => {
    const readDocument = jest
      .fn()
      .mockResolvedValueOnce({
        success: true,
        returnValue: {
          url: 'https://console.aglit.app/',
          readyState: 'complete',
          hasContent: true,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        returnValue: {
          url: 'https://console.aglit.app/chats',
          readyState: 'loading',
          hasContent: false,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        returnValue: {
          url: 'https://console.aglit.app/chats',
          readyState: 'complete',
          hasContent: true,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        returnValue: {
          url: 'https://console.aglit.app/chats',
          readyState: 'complete',
          hasContent: true,
        },
      });

    await awaitNavigationPaint('https://console.aglit.app/', readDocument, 1500, true);
    expect(readDocument).toHaveBeenCalledTimes(4);
  });
});

const createBrowserServiceMock = (): jest.Mocked<
  Pick<
    BrowserService,
    | 'resolveSessionIdForAgent'
    | 'generateSessionId'
    | 'navigateToUrl'
    | 'getPageInfo'
    | 'executeJavaScript'
    | 'getLightweightMetadata'
  >
> => ({
  resolveSessionIdForAgent: jest.fn(),
  generateSessionId: jest.fn(() => 'session-1'),
  navigateToUrl: jest.fn(),
  getPageInfo: jest.fn().mockResolvedValue({ url: '', title: '' }),
  executeJavaScript: jest.fn().mockResolvedValue({
    success: true,
    returnValue: { url: 'https://console.aglit.app/', readyState: 'complete', hasContent: true },
  }),
  getLightweightMetadata: jest.fn(),
});

const createBrowserProfileServiceMock = (): jest.Mocked<
  Pick<BrowserProfileService, 'getProfile'>
> => ({
  getProfile: jest.fn(),
});

describe('NavigateTool electron automation runtime', () => {
  it('waits for a new Chrome tab to paint before returning capture metadata', async () => {
    const browserService = createBrowserServiceMock();
    browserService.navigateToUrl.mockResolvedValue({
      success: true,
      sessionId: 'session-1',
      tabId: 123,
      windowId: 'browser-window',
      url: 'https://console.aglit.app/',
      title: 'Aglit',
    } as any);
    browserService.getLightweightMetadata.mockRejectedValue(new Error('test stop'));

    const tool = new NavigateTool(
      browserService as unknown as BrowserService,
      createBrowserProfileServiceMock() as unknown as BrowserProfileService
    );
    await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      url: 'https://console.aglit.app/',
      runtime: 'chrome',
    });

    expect(browserService.executeJavaScript).toHaveBeenCalledWith(
      'browser-window',
      expect.stringContaining('document.readyState'),
      expect.objectContaining({ tabId: 123 })
    );
  });

  it('passes the committed exact-tab URL to capture instead of a stale navigation response', async () => {
    const browserService = createBrowserServiceMock();
    browserService.resolveSessionIdForAgent.mockReturnValue('session-1');
    browserService.executeJavaScript
      .mockResolvedValueOnce({
        success: true,
        returnValue: { url: 'https://example.com/', title: 'Example', timeOrigin: 100 },
      })
      .mockResolvedValue({
        success: true,
        returnValue: {
          url: 'https://console.aglit.app/',
          title: 'Aglit',
          timeOrigin: 200,
          readyState: 'complete',
          hasContent: true,
        },
      });
    browserService.navigateToUrl.mockResolvedValue({
      success: true,
      sessionId: 'session-1',
      tabId: 123,
      windowId: 'browser-window',
      url: 'https://example.com/',
      title: 'Example',
    } as any);
    browserService.getLightweightMetadata = jest.fn().mockRejectedValue(new Error('test stop'));

    const tool = new NavigateTool(
      browserService as unknown as BrowserService,
      createBrowserProfileServiceMock() as unknown as BrowserProfileService
    );
    await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      windowId: 'browser-window',
      tabId: 123,
      url: 'https://console.aglit.app/',
    });

    expect(browserService.getPageInfo).not.toHaveBeenCalled();
    expect(browserService.executeJavaScript).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('document.readyState'),
      expect.objectContaining({ tabId: 123 })
    );
    expect(browserService.getLightweightMetadata).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ url: 'https://console.aglit.app/', title: 'Aglit' })
    );
  });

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
