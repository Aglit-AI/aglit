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

let CloseTabTool: typeof import('./close-tab').CloseTabTool;

beforeAll(() => {
  jest.isolateModules(() => {
    CloseTabTool = require('./close-tab').CloseTabTool;
  });
});

describe('CloseTabTool', () => {
  it('does not capture another tab after closing a background tab', async () => {
    const browserService = {
      getSessionInfo: jest.fn().mockReturnValue({ windowId: 'tab-200' }),
      closePage: jest.fn().mockResolvedValue({ success: true, remainingPages: 1 }),
      getAllPages: jest.fn().mockResolvedValue([
        {
          index: 0,
          tabId: 100,
          windowId: 10,
          title: 'Existing tab',
          url: 'https://example.com',
          isActive: true,
        },
      ]),
      resolveSessionIdForAgent: jest.fn(),
    };
    const tool = new CloseTabTool(browserService as any);
    jest.spyOn(tool as any, 'getSessionForAgent').mockReturnValue({
      sessionId: 'session-1',
      page: { url: () => 'https://closed.example.com' },
    });

    const runResult = await (tool as any).executeWithBrowser(
      { tabId: 200, agentId: 'root-agent' },
      { sessionId: 'session-1', agentId: 'root-agent' } as ToolExecutionContext
    );

    expect(browserService.closePage).toHaveBeenCalledWith('session-1', 200, { tabId: 200 });
    expect(runResult.result.isError).toBe(false);
    expect(runResult.skipAutomaticCapture).toBe(true);
    expect(runResult.captureUrl).toBeUndefined();
  });
});
