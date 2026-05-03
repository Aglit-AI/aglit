/// <reference types="jest" />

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
      isOSASession: jest.fn().mockReturnValue(false),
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
});
