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
      getSessionForAgent: jest.fn().mockReturnValue(undefined),
      getSessionInfo: jest.fn().mockReturnValue(null),
      resolveSessionIdForAgent: jest.fn().mockReturnValue('browser-session-1'),
      getAllPages: jest.fn().mockResolvedValue([]),
    };

    return {
      tool: new ListTabsTool(browserService as any),
      browserService,
    };
  };

  it('does not pass a chat session id as requested browser session id', async () => {
    const { tool, browserService } = buildTool();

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
});
