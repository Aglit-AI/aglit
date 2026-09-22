/// <reference types="jest" />
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as { ReadableStream?: typeof ReadableStream }).ReadableStream ??= ReadableStream;
(globalThis as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as { MessageChannel?: typeof MessageChannel }).MessageChannel ??= MessageChannel;

import type { BrowserService } from '../../../../core/browser/browser-automation-service';
import { OpenTabTool } from './open-tab';

const createBrowserServiceMock = (): jest.Mocked<Partial<BrowserService>> => ({
  getSessionForAgent: jest.fn().mockReturnValue({ sessionId: 'browser-session-1' }),
  resolveSessionIdForAgent: jest.fn().mockReturnValue('browser-session-1'),
  createNewPage: jest.fn().mockResolvedValue({
    success: true,
    pageIndex: 1,
    tabId: 202,
    title: 'Example',
    url: 'https://example.com/',
  }),
  switchToPage: jest.fn().mockResolvedValue({
    success: true,
    pageIndex: 1,
    tabId: 202,
    title: 'Example',
    url: 'https://example.com/',
  }),
  getAllPages: jest.fn().mockResolvedValue([
    {
      index: 0,
      tabId: 101,
      title: 'Current',
      url: 'https://current.example.com/',
      isActive: true,
    },
  ]),
});

describe('OpenTabTool', () => {
  it('opens new tabs in the background by default', async () => {
    const browserService = createBrowserServiceMock();
    const tool = new OpenTabTool(browserService as unknown as BrowserService);

    const runResult = await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      windowId: 'browser-window-1',
      url: 'https://example.com/',
    });

    expect(browserService.createNewPage).toHaveBeenCalledWith(
      'browser-session-1',
      'https://example.com/',
      { active: false }
    );
    expect(runResult.captureUrl).toBeUndefined();
    expect(runResult.result._meta).toMatchObject({
      active: false,
      background: true,
      tabId: 202,
      targetTabId: '202',
    });
  });

  it('honors an explicit foreground request', async () => {
    const browserService = createBrowserServiceMock();
    const tool = new OpenTabTool(browserService as unknown as BrowserService);

    const runResult = await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      windowId: 'browser-window-1',
      url: 'https://example.com/',
      active: true,
    });

    expect(browserService.createNewPage).toHaveBeenCalledWith(
      'browser-session-1',
      'https://example.com/',
      { active: true }
    );
    expect(runResult.captureUrl).toBe('https://example.com/');
    expect(runResult.result._meta).toMatchObject({
      active: true,
      background: false,
    });
  });

  it('preserves explicit background open-tab requests', async () => {
    const browserService = createBrowserServiceMock();
    const tool = new OpenTabTool(browserService as unknown as BrowserService);

    const runResult = await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      windowId: 'browser-window-1',
      url: 'https://example.com/',
      background: true,
    });

    expect(browserService.createNewPage).toHaveBeenCalledWith(
      'browser-session-1',
      'https://example.com/',
      { active: false }
    );
    expect(runResult.captureUrl).toBeUndefined();
    expect(runResult.result._meta).toMatchObject({
      active: false,
      background: true,
    });
  });

  it('returns the shared unavailable state for cold background open-tab', async () => {
    const browserService = createBrowserServiceMock();
    browserService.getSessionForAgent = jest.fn().mockReturnValue(undefined);
    browserService.resolveSessionIdForAgent = jest.fn().mockReturnValue(undefined);
    const tool = new OpenTabTool(browserService as unknown as BrowserService);

    const runResult = await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      windowId: 'browser-window-1',
      url: 'https://example.com/',
      openInBackground: true,
    });

    expect(runResult.result.isError).toBe(true);
    expect(runResult.result._meta).toMatchObject({
      status: 'unavailable',
      code: 'no_safe_background_window',
    });
    expect((runResult.result.content?.[0] as any)?.text).not.toContain('navigate tool first');
    expect(browserService.createNewPage).not.toHaveBeenCalled();
  });

  it('allocates a new background target when the URL already exists', async () => {
    const browserService = createBrowserServiceMock();
    browserService.getAllPages = jest.fn().mockResolvedValue([
      {
        index: 1,
        tabId: 202,
        title: 'Aglit AI',
        url: 'http://localhost:6173/',
        isActive: false,
      },
    ]);
    const tool = new OpenTabTool(browserService as unknown as BrowserService);

    const runResult = await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      windowId: 'browser-window-1',
      url: 'http://localhost:6173/',
    });

    expect(browserService.createNewPage).toHaveBeenCalledWith(
      'browser-session-1',
      'http://localhost:6173/',
      { active: false }
    );
    expect(browserService.switchToPage).not.toHaveBeenCalled();
    expect(runResult.captureUrl).toBeUndefined();
    expect(runResult.result._meta).toMatchObject({
      action: 'open_tab',
      active: false,
      background: true,
      tabId: 202,
      targetTabId: '202',
    });
  });
});
