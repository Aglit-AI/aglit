/// <reference types="jest" />
import type { ToolExecutionContext } from '../../../tool-provider-types';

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

let ListTabsTool: typeof import('./list-tabs').ListTabsTool;

beforeAll(() => {
  jest.isolateModules(() => {
    ListTabsTool = require('./list-tabs').ListTabsTool;
  });
});

describe('ListTabsTool', () => {
  const buildTool = () => {
    const browserService = {
      getBrowserProfileSessionMode: jest.fn().mockResolvedValue('ephemeral-sandbox'),
      getSessionForAgent: jest.fn().mockReturnValue(undefined),
      getSessionInfo: jest.fn().mockReturnValue(null),
      resolveSessionIdForAgent: jest.fn().mockReturnValue('browser-session-1'),
      attachToOpenBrowserWindowForAgent: jest.fn().mockResolvedValue(null),
      getAllPages: jest.fn().mockResolvedValue([]),
    };

    return {
      tool: new ListTabsTool(browserService as any),
      browserService,
    };
  };

  it('does not enumerate global Chrome tabs for an unresolved explicit profile', async () => {
    const { tool, browserService } = buildTool();
    const listTabs = jest.fn().mockResolvedValue([{ id: 999, windowId: 7 }]);
    Object.assign(browserService, {
      chromeExtensionService: { listTabs },
      getActiveWindowsForSecurityProfile: jest.fn().mockReturnValue([]),
    });
    const result = await (tool as any).executeWithBrowser(
      {
        browserProfileId: 'isolated-review',
        windowId: '1799',
      },
      { agentId: 'agent-1', sessionId: 'chat-session-1' }
    );
    expect(result.result.isError).toBe(true);
    expect(listTabs).not.toHaveBeenCalled();
    expect(browserService.getAllPages).not.toHaveBeenCalled();
  });

  it('lists only the exact owned profile session', async () => {
    const { tool, browserService } = buildTool();
    const listTabs = jest.fn();
    Object.assign(browserService, {
      chromeExtensionService: { listTabs },
      getActiveWindowsForSecurityProfile: jest.fn().mockReturnValue([
        { agentId: 'agent-1', sessionId: 'isolated-session', windowId: '1799' },
        { agentId: 'other-agent', sessionId: 'other-session', windowId: '1799' },
      ]),
    });
    browserService.getAllPages.mockResolvedValue([
      { tabId: 12, windowId: 1799, url: 'https://example.com/', index: 0 },
    ]);
    const result = await (tool as any).executeWithBrowser(
      {
        browserProfileId: 'isolated-review',
        windowId: '1799',
      },
      { agentId: 'agent-1', sessionId: 'chat-session-1' }
    );
    expect(result.result.isError).not.toBe(true);
    expect(result.sessionId).toBe('isolated-session');
    expect(listTabs).not.toHaveBeenCalled();
    expect(browserService.getAllPages).toHaveBeenCalledWith('isolated-session', expect.any(Object));
  });

  it('does not pass a chat session id as requested browser session id', async () => {
    const { tool, browserService } = buildTool();
    browserService.getAllPages.mockResolvedValue([
      {
        index: 0,
        url: 'https://example.com',
        title: 'Example Domain',
        isActive: true,
        tabId: 101,
      },
    ]);

    const runResult = await (tool as any).executeWithBrowser(
      {
        agentId: 'agent-1',
        windowId: 'browser-window-1',
        includeAllWindows: true,
      },
      {
        agentId: 'agent-1',
        sessionId: 'chat-session-1',
      } as ToolExecutionContext
    );

    expect(browserService.resolveSessionIdForAgent).toHaveBeenCalledWith(
      'agent-1',
      undefined,
      'browser-window-1'
    );
    expect(browserService.getAllPages).toHaveBeenCalledWith('browser-session-1', {
      browserWindowId: undefined,
      includeAllWindows: true,
    });
    expect(runResult.result.isError).toBe(false);
  });

  it('uses context session id only when it is a browser session', async () => {
    const { tool, browserService } = buildTool();
    browserService.getSessionInfo.mockReturnValue({
      sessionId: 'browser-session-ctx',
      agentId: 'agent-1',
      windowId: 'browser-window-1',
      isActive: true,
      browserType: 'chrome',
    });

    await (tool as any).executeWithBrowser(
      {
        agentId: 'agent-1',
        windowId: 'browser-window-1',
      },
      {
        agentId: 'agent-1',
        sessionId: 'browser-session-ctx',
      } as ToolExecutionContext
    );

    expect(browserService.resolveSessionIdForAgent).toHaveBeenCalledWith(
      'agent-1',
      'browser-session-ctx',
      'browser-window-1'
    );
  });

  it('fails closed instead of advertising an empty desktop fallback as extension tabs', async () => {
    const { tool } = buildTool();
    const runResult = await (tool as any).executeWithBrowser(
      {
        agentId: 'agent-1',
        windowId: 'browser-window-1',
      },
      {
        agentId: 'agent-1',
      } as ToolExecutionContext
    );

    const firstContent = runResult.result.content?.[0];
    expect(firstContent?.type).toBe('text');
    if (!firstContent || firstContent.type !== 'text') {
      throw new Error('Expected text content');
    }
    const parsed = JSON.parse(firstContent.text);
    expect(parsed.action).toBe('list_tabs');
    expect(parsed.success).toBe(false);
    expect(parsed.error).toContain('No addressable Chrome extension tabs are registered');
  });

  it('returns the shared structured unavailable state when no background Chrome window exists', async () => {
    const { tool, browserService } = buildTool();
    browserService.resolveSessionIdForAgent.mockReturnValue(undefined);

    const runResult = await (tool as any).executeWithBrowser(
      { agentId: 'agent-1', action: 'list_tabs' },
      { agentId: 'agent-1' } as ToolExecutionContext
    );

    const firstContent = runResult.result.content?.[0];
    expect(firstContent?.type).toBe('text');
    if (!firstContent || firstContent.type !== 'text') throw new Error('Expected text content');
    const parsed = JSON.parse(firstContent.text);
    expect(parsed).toMatchObject({
      action: 'list_tabs',
      success: false,
      status: 'unavailable',
      code: 'no_safe_background_window',
    });
    expect(parsed.error).not.toContain('navigate');
    expect(runResult.result._meta).toMatchObject({
      status: 'unavailable',
      code: 'no_safe_background_window',
    });
  });

  it('returns JSON text for populated tab lists', async () => {
    const { tool, browserService } = buildTool();
    browserService.getAllPages.mockResolvedValue([
      {
        index: 0,
        url: 'https://example.com',
        title: 'Example Domain',
        isActive: true,
        tabId: 101,
        windowId: 44,
      },
      {
        index: 1,
        url: 'https://example.org',
        title: 'Example Org',
        isActive: false,
        tabId: 102,
        windowId: 44,
      },
    ]);

    const runResult = await (tool as any).executeWithBrowser(
      {
        agentId: 'agent-1',
        windowId: 'browser-window-1',
      },
      {
        agentId: 'agent-1',
      } as ToolExecutionContext
    );

    const firstContent = runResult.result.content?.[0];
    expect(firstContent?.type).toBe('text');
    if (!firstContent || firstContent.type !== 'text') {
      throw new Error('Expected text content');
    }
    const parsed = JSON.parse(firstContent.text);
    expect(parsed.action).toBe('list_tabs');
    expect(parsed.success).toBe(true);
    expect(parsed.totalTabs).toBe(2);
    expect(parsed.activeTabIndex).toBe(0);
    expect(parsed.tabs).toHaveLength(2);
    expect(parsed.tabs[0]).toMatchObject({
      tabId: 101,
      isActive: true,
      url: 'https://example.com/',
    });
  });

  it('rejects populated desktop fallback tabs without extension tab identity', async () => {
    const { tool, browserService } = buildTool();
    browserService.getAllPages.mockResolvedValue([
      {
        index: 0,
        url: 'https://example.com',
        title: 'Example Domain',
        isActive: true,
      },
    ]);

    const runResult = await (tool as any).executeWithBrowser(
      { agentId: 'agent-1', action: 'list_tabs' },
      { agentId: 'agent-1' } as ToolExecutionContext
    );

    const firstContent = runResult.result.content?.[0];
    if (!firstContent || firstContent.type !== 'text') {
      throw new Error('Expected text content');
    }
    const parsed = JSON.parse(firstContent.text);
    expect(parsed.success).toBe(false);
    expect(parsed.error).toContain('refusing unaddressable desktop fallback');
  });

  it('scopes list_tabs to the requested native browser window id', async () => {
    const { tool, browserService } = buildTool();

    await (tool as any).executeWithBrowser(
      {
        agentId: 'agent-1',
        windowId: 'browser-window-1',
        browserWindowId: '44',
      },
      {
        agentId: 'agent-1',
      } as ToolExecutionContext
    );

    expect(browserService.getAllPages).toHaveBeenCalledWith('browser-session-1', {
      browserWindowId: 44,
      includeAllWindows: false,
    });
  });

  it('defaults to the current open browser session when windowId is omitted', async () => {
    const { tool, browserService } = buildTool();
    browserService.getSessionForAgent.mockReturnValue({
      sessionId: 'browser-session-open',
      windowId: 'browser-window-open',
    });
    browserService.resolveSessionIdForAgent.mockReturnValue('browser-session-open');

    const runResult = await (tool as any).executeWithBrowser(
      {
        agentId: 'agent-1',
        action: 'list_tabs',
      },
      {
        agentId: 'agent-1',
        sessionId: 'chat-session-1',
      } as ToolExecutionContext
    );

    expect(browserService.getSessionForAgent).toHaveBeenCalledWith('agent-1', undefined, undefined);
    expect(browserService.getAllPages).toHaveBeenCalledWith('browser-session-open', {
      browserWindowId: undefined,
      includeAllWindows: false,
    });
    expect(runResult.result.content?.[0]?.type).toBe('text');
  });

  it('does not register a desktop fallback when no extension browser session exists', async () => {
    const { tool, browserService } = buildTool();
    browserService.resolveSessionIdForAgent.mockReturnValue(undefined);
    browserService.attachToOpenBrowserWindowForAgent.mockResolvedValue({
      sessionId: 'browser-session-attached',
      windowId: 'browser-window-attached',
      runtime: 'desktop',
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        agentId: 'agent-1',
        action: 'list_tabs',
      },
      {
        agentId: 'agent-1',
        sessionId: 'chat-session-1',
      } as ToolExecutionContext
    );

    expect(browserService.attachToOpenBrowserWindowForAgent).not.toHaveBeenCalled();
    expect(browserService.getAllPages).not.toHaveBeenCalled();
    expect(runResult.result.isError).toBe(true);
  });
});
