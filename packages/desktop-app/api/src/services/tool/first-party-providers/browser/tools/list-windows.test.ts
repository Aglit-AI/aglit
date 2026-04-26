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

let ListWindowsTool: typeof import('./list-windows').ListWindowsTool;

beforeAll(() => {
  jest.isolateModules(() => {
    ListWindowsTool = require('./list-windows').ListWindowsTool;
  });
});

describe('ListWindowsTool', () => {
  const buildTool = () => {
    const browserService = {
      getSessionForAgent: jest.fn().mockReturnValue(undefined),
      getSessionInfo: jest.fn().mockReturnValue(null),
      resolveSessionIdForAgent: jest.fn().mockReturnValue('browser-session-1'),
      attachToOpenBrowserWindowForAgent: jest.fn().mockResolvedValue(null),
      getAllPages: jest.fn().mockResolvedValue([]),
    };

    return {
      tool: new ListWindowsTool(browserService as any),
      browserService,
    };
  };

  it('does not pass a chat session id as requested browser session id', async () => {
    const { tool, browserService } = buildTool();

    const runResult = await (tool as any).executeWithBrowser(
      {
        agentId: 'agent-1',
        windowId: 'browser-window-1',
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

  it('returns grouped native browser windows', async () => {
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
      {
        index: 0,
        url: 'https://example.net',
        title: 'Example Net',
        isActive: true,
        tabId: 201,
        windowId: 45,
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
    expect(parsed.action).toBe('list_windows');
    expect(parsed.success).toBe(true);
    expect(parsed.totalWindows).toBe(2);
    expect(parsed.activeWindowIndex).toBe(0);
    expect(parsed.windows).toHaveLength(2);
    expect(parsed.windows[0]).toMatchObject({
      browserWindowId: 44,
      totalTabs: 2,
      activeTabId: 101,
      activeTabUrl: 'https://example.com',
    });
    expect(parsed.windows[1]).toMatchObject({
      browserWindowId: 45,
      totalTabs: 1,
      activeTabId: 201,
      activeTabUrl: 'https://example.net',
    });
  });

  it('scopes list_windows to the requested native browser window id', async () => {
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
        action: 'list_windows',
      },
      {
        agentId: 'agent-1',
        sessionId: 'chat-session-1',
      } as ToolExecutionContext
    );

    expect(browserService.getSessionForAgent).toHaveBeenCalledWith('agent-1', undefined, undefined);
    expect(browserService.getAllPages).toHaveBeenCalledWith('browser-session-open', {
      browserWindowId: undefined,
      includeAllWindows: true,
    });
    expect(runResult.result.isError).toBe(false);
  });

  it('attaches to the current open browser window when no browser session exists', async () => {
    const { tool, browserService } = buildTool();
    browserService.resolveSessionIdForAgent.mockReturnValue(undefined);
    browserService.attachToOpenBrowserWindowForAgent.mockResolvedValue({
      sessionId: 'browser-session-attached',
      windowId: 'browser-window-attached',
      runtime: 'desktop',
    });

    await (tool as any).executeWithBrowser(
      {
        agentId: 'agent-1',
        action: 'list_windows',
      },
      {
        agentId: 'agent-1',
        sessionId: 'chat-session-1',
      } as ToolExecutionContext
    );

    expect(browserService.attachToOpenBrowserWindowForAgent).toHaveBeenCalledWith({
      agentId: 'agent-1',
      sessionId: undefined,
      windowId: undefined,
    });
    expect(browserService.getAllPages).toHaveBeenCalledWith('browser-session-attached', {
      browserWindowId: undefined,
      includeAllWindows: true,
    });
  });
});
