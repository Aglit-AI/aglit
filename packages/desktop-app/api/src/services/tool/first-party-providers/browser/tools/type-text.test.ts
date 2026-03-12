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

let BrowserTypeTextTool: typeof import('./type-text').BrowserTypeTextTool;

beforeAll(() => {
  jest.isolateModules(() => {
    BrowserTypeTextTool = require('./type-text').BrowserTypeTextTool;
  });
});

describe('BrowserTypeTextTool', () => {
  const buildTool = () => {
    const browserService = {
      ensureSessionForAgent: jest.fn().mockResolvedValue({ windowId: '644920543' }),
      executeJavaScript: jest.fn(),
      typeWithSpecialKeys: jest
        .fn()
        .mockResolvedValue({ success: true, typingMethod: 'cdp-dispatch' }),
      getSession: jest.fn(),
    };

    return {
      tool: new BrowserTypeTextTool(browserService as any),
      browserService,
    };
  };

  it('focuses selector target before typing when selector is provided', async () => {
    const { tool, browserService } = buildTool();
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        selector: 'textarea[placeholder*="Search"]',
        matchIndex: 0,
        visibleOnly: true,
        totalMatched: 2,
        candidateCount: 1,
        tagName: 'textarea',
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        text: 'hello world',
        selector: 'textarea[placeholder*="Search"]',
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(browserService.executeJavaScript).toHaveBeenCalledWith(
      '644920543',
      expect.stringContaining('No editable element found for selector'),
      { tabId: 644920543 }
    );
    expect(browserService.typeWithSpecialKeys).toHaveBeenCalledTimes(1);
    expect(browserService.typeWithSpecialKeys).toHaveBeenCalledWith('session-1', 'hello world', {
      clearBehavior: 'none',
      pressEnter: false,
      tabId: 644920543,
    });
  });

  it('accepts submit/clear aliases used by browser callers', async () => {
    const { tool, browserService } = buildTool();
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        selector: '#composer',
        matchIndex: 0,
        visibleOnly: true,
        totalMatched: 1,
        candidateCount: 1,
        tagName: 'textarea',
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        text: 'hello world',
        selector: '#composer',
        submit: true,
        clear: true,
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(browserService.typeWithSpecialKeys).toHaveBeenCalledWith('session-1', 'hello world', {
      clearBehavior: 'selectAllDelete',
      pressEnter: true,
      tabId: 644920543,
    });
  });

  it('auto-focuses first visible editable and retries when no active element is editable', async () => {
    const { tool, browserService } = buildTool();
    browserService.typeWithSpecialKeys
      .mockRejectedValueOnce(new Error('No active element'))
      .mockResolvedValueOnce({ success: true, typingMethod: 'synthetic-fallback' });
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        selector: 'input[type="text"], textarea',
        matchIndex: 0,
        visibleOnly: true,
        totalMatched: 3,
        candidateCount: 2,
        tagName: 'input',
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        text: 'recovered',
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(browserService.typeWithSpecialKeys).toHaveBeenCalledTimes(2);
    expect((runResult.result.content as Array<{ text: string }>)[0]?.text).toContain(
      'auto-focused target'
    );
  });

  it('re-focuses selector target and retries when selector typing loses active editable focus', async () => {
    const { tool, browserService } = buildTool();
    browserService.typeWithSpecialKeys
      .mockRejectedValueOnce(new Error('No active element is editable (active=button)'))
      .mockResolvedValueOnce({ success: true, typingMethod: 'cdp-dispatch' });
    browserService.executeJavaScript
      .mockResolvedValueOnce({
        success: true,
        returnValue: {
          ok: true,
          selector: '#prompt-textarea',
          matchIndex: 0,
          visibleOnly: true,
          totalMatched: 1,
          candidateCount: 1,
          tagName: 'div',
          inputType: '',
        },
      })
      .mockResolvedValueOnce({
        success: true,
        returnValue: {
          ok: true,
          selector: '#prompt-textarea',
          matchIndex: 0,
          visibleOnly: true,
          totalMatched: 1,
          candidateCount: 1,
          tagName: 'div',
          inputType: '',
        },
      });

    const runResult = await (tool as any).executeWithBrowser(
      {
        text: 'retry selector',
        selector: '#prompt-textarea',
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(browserService.executeJavaScript).toHaveBeenCalledTimes(2);
    expect(browserService.typeWithSpecialKeys).toHaveBeenCalledTimes(2);
    expect((runResult.result.content as Array<{ text: string }>)[0]?.text).toContain(
      'selector refocus retry'
    );
  });

  it('fails fast when no editable is focusable during auto-focus recovery', async () => {
    const { tool, browserService } = buildTool();
    browserService.typeWithSpecialKeys.mockRejectedValueOnce(new Error('No active element'));
    browserService.executeJavaScript.mockResolvedValueOnce({
      success: true,
      returnValue: {
        ok: false,
        error: 'No editable element found for selector',
        totalMatched: 0,
        candidateCount: 0,
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        text: 'recovered via reveal',
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(true);
    expect(browserService.executeJavaScript).toHaveBeenCalledTimes(1);
    expect(browserService.typeWithSpecialKeys).toHaveBeenCalledTimes(1);
    expect((runResult.result.content as Array<{ text: string }>)[0]?.text).toContain(
      'No active element'
    );
  });

  it('skips search-input auto-focus candidates and retries with a better editable target', async () => {
    const { tool, browserService } = buildTool();
    browserService.typeWithSpecialKeys
      .mockRejectedValueOnce(new Error('No active element'))
      .mockResolvedValueOnce({ success: true, typingMethod: 'synthetic-fallback' });
    browserService.executeJavaScript
      .mockResolvedValueOnce({
        success: true,
        returnValue: {
          ok: true,
          selector: 'input[type="text"], textarea',
          matchIndex: 0,
          visibleOnly: true,
          totalMatched: 2,
          candidateCount: 2,
          tagName: 'input',
          className: 'global-toolbar-search',
          inputType: 'search',
          ariaLabel: 'Search',
          placeholder: 'Search',
        },
      })
      .mockResolvedValueOnce({
        success: true,
        returnValue: {
          ok: true,
          selector: 'input[type="text"], textarea',
          matchIndex: 1,
          visibleOnly: true,
          totalMatched: 2,
          candidateCount: 2,
          tagName: 'input',
          className: 'query-editor-input',
          inputType: 'text',
          ariaLabel: 'Metric query',
          placeholder: 'Enter metric',
        },
      });

    const runResult = await (tool as any).executeWithBrowser(
      {
        text: 'aglit.provider.error',
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(browserService.executeJavaScript).toHaveBeenCalledTimes(2);
    expect(browserService.typeWithSpecialKeys).toHaveBeenCalledTimes(2);
    expect((runResult.result.content as Array<{ text: string }>)[0]?.text).toContain(
      'auto-focused target'
    );
  });
});
