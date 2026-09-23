/// <reference types="jest" />
import 'reflect-metadata';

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

let ViewBrowserLogsTool: typeof import('./view-logs').ViewBrowserLogsTool;

beforeAll(() => {
  jest.isolateModules(() => {
    ViewBrowserLogsTool = require('./view-logs').ViewBrowserLogsTool;
  });
});

describe('ViewBrowserLogsTool', () => {
  const buildTool = () => {
    const browserService = {
      getSessionInfo: jest.fn().mockReturnValue({ windowId: '10' }),
      getSessionForAgent: jest.fn().mockReturnValue({ sessionId: 'chat-session-1' }),
      ensureSessionForAgent: jest.fn().mockResolvedValue({
        sessionId: 'chat-session-1',
        windowId: '10',
        tabId: 77,
      }),
      resolveSessionIdForAgent: jest.fn().mockReturnValue('chat-session-1'),
      isOSASession: jest.fn().mockReturnValue(false),
      isExtensionSession: jest.fn().mockReturnValue(false),
      ensureDeveloperConsoleVisible: jest.fn().mockResolvedValue(undefined),
      getConsoleLogSnapshot: jest.fn().mockResolvedValue({
        sessionId: 'browser-session-1',
        page: 1,
        pageSize: 25,
        total: 1,
        totalPages: 1,
        hasMore: false,
        countsByLevel: { error: 1 },
        filters: { search: 'boom' },
        entries: [
          {
            index: 0,
            timestamp: '2026-05-03T00:00:00.000Z',
            level: 'error',
            message: 'boom',
            location: 'https://www.reddit.com/:10',
          },
        ],
        file: {
          hostPath: '/tmp/console-logs.json',
          assetPath: 'session-asset://console-logs.json',
          sharedPath: '/shared/console-logs.json',
        },
      }),
      getAllPages: jest.fn().mockResolvedValue([
        {
          index: 0,
          tabId: 77,
          url: 'https://www.reddit.com/r/programming/',
          title: 'programming - Reddit',
          isActive: true,
          windowId: 10,
        },
      ]),
    };

    return {
      tool: new ViewBrowserLogsTool(browserService as any),
      browserService,
    };
  };

  it('attaches active-tab site context to log snapshots', async () => {
    const { tool, browserService } = buildTool();
    const runResult = await (tool as any).executeWithBrowser(
      {
        action: 'view_logs',
        windowId: '10',
        search: 'boom',
      },
      {
        sessionId: 'chat-session-1',
        agentId: 'agent-1',
      } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(runResult.skipAutomaticCapture).toBe(true);
    expect(browserService.getAllPages).toHaveBeenCalledWith('chat-session-1');

    const meta = runResult.result._meta as Record<string, unknown>;
    expect(meta.tabId).toBe(77);
    expect(meta.url).toBe('https://www.reddit.com/r/programming/');
    expect(meta.title).toBe('programming - Reddit');
    expect(meta.tabName).toBe('programming - Reddit');
  });

  it('does not open a Playwright developer console for an extension tab', async () => {
    const { tool, browserService } = buildTool();
    browserService.isExtensionSession.mockReturnValue(true);

    const runResult = await (tool as any).executeWithBrowser({ action: 'view_logs', tabId: 77 }, {
      sessionId: 'chat-session-1',
      agentId: 'agent-1',
    } as ToolExecutionContext);

    expect(runResult.result.isError).toBe(false);
    expect(browserService.ensureSessionForAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'chat-session-1',
        agentId: 'agent-1',
        tabId: 77,
      })
    );
    expect(browserService.ensureDeveloperConsoleVisible).not.toHaveBeenCalled();
    expect(browserService.getConsoleLogSnapshot).toHaveBeenCalledWith(
      'chat-session-1',
      expect.objectContaining({ agentId: 'agent-1' })
    );
    expect((runResult.result._meta as Record<string, unknown>).tabId).toBe(77);
  });

  it('recovers an exact extension tab after a failed capture without adopting another session', async () => {
    const { tool, browserService } = buildTool();
    browserService.isExtensionSession.mockReturnValue(true);
    browserService.getSessionForAgent.mockReturnValue(undefined);

    const runResult = await (tool as any).executeWithBrowser({ action: 'view_logs', tabId: 77 }, {
      sessionId: 'chat-session-1',
      agentId: 'agent-1',
    } as ToolExecutionContext);

    expect(runResult.result.isError).toBe(false);
    expect(browserService.ensureSessionForAgent).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'chat-session-1', agentId: 'agent-1', tabId: 77 })
    );
    expect(browserService.resolveSessionIdForAgent).not.toHaveBeenCalled();
    expect(browserService.getConsoleLogSnapshot).toHaveBeenCalledWith(
      'chat-session-1',
      expect.objectContaining({ agentId: 'agent-1' })
    );
  });

  it('rejects a missing exact tab before reading another tab’s logs', async () => {
    const { tool, browserService } = buildTool();
    browserService.isExtensionSession.mockReturnValue(true);
    browserService.getSessionForAgent.mockReturnValue(undefined);
    browserService.getAllPages.mockResolvedValue([]);

    const runResult = await (tool as any).executeWithBrowser({ action: 'view_logs', tabId: 77 }, {
      sessionId: 'chat-session-1',
      agentId: 'agent-1',
    } as ToolExecutionContext);

    expect(runResult.result.isError).toBe(true);
    expect(browserService.getConsoleLogSnapshot).not.toHaveBeenCalled();
  });

  it('refuses to inspect another session when the requested tab cannot be recovered', async () => {
    const { tool, browserService } = buildTool();
    browserService.getSessionForAgent.mockReturnValue(undefined);

    const runResult = await (tool as any).executeWithBrowser({ action: 'view_logs', tabId: 77 }, {
      sessionId: 'chat-session-1',
      agentId: 'agent-1',
    } as ToolExecutionContext);

    expect(runResult.result.isError).toBe(true);
    expect(browserService.resolveSessionIdForAgent).not.toHaveBeenCalled();
    expect(browserService.getConsoleLogSnapshot).not.toHaveBeenCalled();
  });
});
