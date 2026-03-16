/// <reference types="jest" />
import { getToolSchema } from '@aglit-ai/types';

import { ToolExecutionContext } from '../../../tool-provider-types';

jest.mock('../../../../core/browser/browser-automation-service', () => {
  class BrowserService {}
  return { BrowserService };
});

jest.mock('../../../../live-stream/live-stream-controller-service', () => {
  class LiveStreamControllerService {}
  return { LiveStreamControllerService };
});

jest.mock('../../../../core/desktop-automation-service', () => {
  class DesktopService {
    ensureDesktopStreamStarted = jest.fn();
  }
  return { DesktopService };
});

jest.mock('../../../../core/window/window-management-service', () => ({
  getWindowById: jest.fn(),
}));

let ViewAssetsTool: typeof import('./view-assets').ViewAssetsTool;

beforeAll(() => {
  jest.isolateModules(() => {
    ViewAssetsTool = require('./view-assets').ViewAssetsTool;
  });
});

describe('ViewAssetsTool', () => {
  const buildTool = () => {
    const browserService = {
      ensureSessionForAgent: jest.fn().mockResolvedValue({ windowId: 'window-123' }),
      executeJavaScript: jest.fn(),
      getAllPages: jest.fn().mockResolvedValue([]),
    };

    return {
      tool: new ViewAssetsTool(browserService as any),
      browserService,
    };
  };

  it('rejects unsupported asset types in validateArgs', () => {
    const { tool } = buildTool();

    expect(() =>
      tool.validateArgs({
        types: ['image', 'unknown_type'],
      })
    ).toThrow('Unsupported asset type');
  });

  it('rejects invalid pagination/search args in validateArgs', () => {
    const { tool } = buildTool();

    expect(() => tool.validateArgs({ offset: -1 })).toThrow('offset must be an integer');
    expect(() => tool.validateArgs({ search: 42 })).toThrow('search must be a string');
    expect(() => tool.validateArgs({ search: 'x'.repeat(161) })).toThrow(
      'search must be at most 160 characters'
    );
  });

  it('returns an error when sessionId is missing', async () => {
    const { tool } = buildTool();

    const runResult = await (tool as any).executeWithBrowser(
      {
        action: 'view_assets',
        windowId: 'window-123',
        agentId: 'agent-1',
      },
      { agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(true);
    expect(runResult.skipAutomaticCapture).toBe(true);
    expect((runResult.result.content as Array<{ text: string }>)[0]?.text).toContain(
      'sessionId is required'
    );
  });

  it('sanitizes unsafe URLs and unsupported types from page results', async () => {
    const { tool, browserService } = buildTool();

    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        url: 'https://example.com/path',
        title: 'Example',
        totalDiscovered: 4,
        returnedCount: 4,
        truncated: false,
        countsByType: {
          image: 2,
          script: 1,
          stylesheet: 1,
        },
        assets: [
          {
            index: 0,
            type: 'image',
            url: 'https://example.com/image-a.jpg',
            source: 'img.currentSrc',
            tag: 'img',
            visible: true,
            width: 1920,
            height: 1080,
          },
          {
            index: 1,
            type: 'image',
            url: 'javascript:alert(1)',
            source: 'img.src',
            tag: 'img',
            visible: true,
          },
          {
            index: 2,
            type: 'script',
            url: 'https://example.com/app.js',
            source: 'script.src',
            tag: 'script',
            visible: false,
          },
          {
            index: 3,
            type: 'bogus_type',
            url: 'https://example.com/ignore.dat',
            source: 'unknown',
          },
        ],
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        action: 'view_assets',
        windowId: 'window-123',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(runResult.skipAutomaticCapture).toBe(true);

    const meta = runResult.result._meta as Record<string, any>;
    expect(meta.viewAssets.assets).toHaveLength(2);
    expect(meta.viewAssets.assets[0].url).toBe('https://example.com/image-a.jpg');
    expect(meta.viewAssets.assets[1].url).toBe('https://example.com/app.js');
    expect(meta.viewAssets.assets[0].type).toBe('image');
    expect(meta.viewAssets.assets[1].type).toBe('script');
    expect(meta.viewAssets.countsByType.image).toBe(1);
    expect(meta.viewAssets.countsByType.script).toBe(1);
    expect((runResult.result.content as Array<{ text: string }>)[0]?.text).toContain(
      'Asset scan completed'
    );
  });

  it('maps extension tabIndex to extension tabId', async () => {
    const { tool, browserService } = buildTool();
    browserService.ensureSessionForAgent.mockResolvedValue({
      windowId: '999',
      runtime: 'extension',
    });
    browserService.getAllPages.mockResolvedValue([
      { index: 0, tabId: 101, url: 'about:blank', title: '', isActive: true },
      { index: 1, tabId: 202, url: 'https://example.com', title: 'Example', isActive: false },
    ]);
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        url: 'https://example.com',
        title: 'Example',
        totalDiscovered: 1,
        returnedCount: 1,
        truncated: false,
        countsByType: { image: 1 },
        assets: [
          {
            index: 0,
            type: 'image',
            url: 'https://example.com/logo.png',
            source: 'img.currentSrc',
          },
        ],
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        action: 'view_assets',
        tabIndex: 1,
        windowId: '999',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(browserService.getAllPages).toHaveBeenCalledWith('session-1');
    expect(browserService.executeJavaScript).toHaveBeenCalledWith('999', expect.any(String), {
      tabId: 202,
    });
  });

  it('defaults includeInvisible=true and supports search pagination metadata', async () => {
    const { tool, browserService } = buildTool();

    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        url: 'https://example.com',
        title: 'Example',
        totalDiscovered: 10,
        totalMatched: 3,
        returnedCount: 1,
        offset: 1,
        limit: 1,
        hasMore: true,
        searchQuery: 'audio',
        truncated: true,
        countsByType: { audio: 3 },
        assets: [
          {
            index: 1,
            type: 'audio',
            url: 'https://example.com/clip.mp3',
            source: 'performance',
          },
        ],
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        action: 'view_assets',
        offset: 1,
        limit: 1,
        search: 'audio',
        windowId: 'window-123',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    const script = browserService.executeJavaScript.mock.calls[0]?.[1] as string;
    expect(script).toContain('"includeInvisible":true');
    expect(script).toContain('"offset":1');
    expect(script).toContain('"search":"audio"');

    const meta = runResult.result._meta as Record<string, any>;
    expect(meta.viewAssets.totalMatched).toBe(3);
    expect(meta.viewAssets.offset).toBe(1);
    expect(meta.viewAssets.hasMore).toBe(true);
    expect(meta.viewAssets.searchQuery).toBe('audio');

    const text = (runResult.result.content as Array<{ text: string }>)[0]?.text || '';
    expect(text).toContain('Search: audio');
    expect(text).toContain('Pagination: offset=1, limit=1, hasMore=true');
  });

  it('marks view_assets as read-only/auto-executable in tool schema', () => {
    const schema = getToolSchema('p1_browser');
    const isReadOnly = schema?.isReadOnly;

    expect(Array.isArray(isReadOnly)).toBe(true);
    expect((isReadOnly as string[]).includes('view_assets')).toBe(true);
    expect((isReadOnly as string[]).includes('query_dom')).toBe(true);
  });
});
