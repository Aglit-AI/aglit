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
      clickAtCoordinates: jest.fn().mockResolvedValue({ success: true, tabId: 644920543 }),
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

  it('rejects invalid typing delays before any browser side effects', () => {
    const { tool, browserService } = buildTool();
    for (const typingDelayMs of [-1, 1001, NaN, '70']) {
      expect(() => tool.validateArgs({ text: 'hello', typingDelayMs })).toThrow('typingDelayMs');
    }
    expect(() => tool.validateArgs({ text: 'hello', typingDelayMs: 0 })).not.toThrow();
    expect(() => tool.validateArgs({ text: 'hello', typingDelayMs: 70 })).not.toThrow();
    expect(browserService.typeWithSpecialKeys).not.toHaveBeenCalled();
  });

  it('focuses explicit coordinates in the target tab before background typing', async () => {
    const { tool, browserService } = buildTool();

    const runResult = await (tool as any).executeWithBrowser(
      {
        text: 'Background tab text',
        typingDelayMs: 70,
        x: 120,
        y: 640,
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(browserService.clickAtCoordinates).toHaveBeenCalledWith('session-1', 120, 640, {
      tabId: 644920543,
    });
    expect(browserService.typeWithSpecialKeys).toHaveBeenCalledWith(
      'session-1',
      'Background tab text',
      expect.objectContaining({ tabId: 644920543, typingDelayMs: 70 })
    );
    expect(runResult.result._meta.coordinates).toEqual({ x: 120, y: 640 });
  });

  it('can skip an intermediate preview while still typing through CDP', async () => {
    const { tool, browserService } = buildTool();
    const runResult = await (tool as any).executeWithBrowser(
      {
        text: 'Fast input',
        x: 120,
        y: 640,
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
        skipPostActionPreview: true,
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );
    expect(runResult.result.isError).toBe(false);
    expect(runResult.skipAutomaticCapture).toBe(true);
    expect(browserService.typeWithSpecialKeys).toHaveBeenCalledWith(
      'session-1',
      'Fast input',
      expect.objectContaining({ tabId: 644920543 })
    );
  });

  it('focuses an explicit selector and preserves supplied text exactly', async () => {
    const { tool, browserService } = buildTool();
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        x: 120,
        y: 640,
        selector: '#composer',
        matchIndex: 0,
        visibleOnly: true,
        totalMatched: 1,
        candidateCount: 1,
        tagName: 'textarea',
      },
    });
    const exactText =
      '  Keep terminal periods. Questions? Exclamations! Colons: semicolons; commas, and quotes.  ';

    const runResult = await (tool as any).executeWithBrowser(
      {
        text: exactText,
        selector: '#composer',
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(browserService.executeJavaScript).toHaveBeenCalledTimes(2);
    expect(browserService.clickAtCoordinates).toHaveBeenCalledWith('session-1', 120, 640, {
      tabId: 644920543,
    });
    expect(browserService.typeWithSpecialKeys).toHaveBeenCalledTimes(1);
    expect(browserService.typeWithSpecialKeys).toHaveBeenCalledWith('session-1', exactText, {
      clearBehavior: 'none',
      pressEnter: false,
      tabId: 644920543,
      abortSignal: undefined,
      typingDelayMs: undefined,
    });
    expect(runResult.result._meta.textLength).toBe(exactText.length);
  });

  it('accepts submit and clear aliases without mutating text', async () => {
    const { tool, browserService } = buildTool();
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        x: 120,
        y: 640,
        selector: '#composer',
        matchIndex: 0,
        visibleOnly: true,
        totalMatched: 1,
        candidateCount: 1,
        tagName: 'textarea',
      },
    });
    const exactText = 'Finish this sentence.';

    await (tool as any).executeWithBrowser(
      {
        text: exactText,
        selector: '#composer',
        submit: true,
        clear: true,
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(browserService.typeWithSpecialKeys).toHaveBeenCalledWith('session-1', exactText, {
      clearBehavior: 'selectAllDelete',
      pressEnter: true,
      tabId: 644920543,
      abortSignal: undefined,
      typingDelayMs: undefined,
    });
  });

  it('does not auto-focus or retry when no active editable exists', async () => {
    const { tool, browserService } = buildTool();
    browserService.typeWithSpecialKeys.mockRejectedValue(
      new Error('No active element is editable (active=body)')
    );

    const runResult = await (tool as any).executeWithBrowser(
      {
        text: 'Do not steal focus.',
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(true);
    expect(browserService.typeWithSpecialKeys).toHaveBeenCalledTimes(1);
    expect(browserService.executeJavaScript).not.toHaveBeenCalled();
    expect(runResult.result._meta).not.toHaveProperty('recoveredByAutoFocus');
    expect(runResult.result._meta).not.toHaveProperty('recoveredBySelectorRefocus');
  });

  it('does not refocus and retry after selector-target typing loses focus', async () => {
    const { tool, browserService } = buildTool();
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        x: 120,
        y: 640,
        selector: '#composer',
        matchIndex: 0,
        visibleOnly: true,
        totalMatched: 1,
        candidateCount: 1,
        tagName: 'textarea',
      },
    });
    browserService.typeWithSpecialKeys.mockRejectedValue(
      new Error('No active element is editable (active=body)')
    );

    const runResult = await (tool as any).executeWithBrowser(
      {
        text: 'One attempt only.',
        selector: '#composer',
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(true);
    expect(browserService.executeJavaScript).toHaveBeenCalledTimes(2);
    expect(browserService.typeWithSpecialKeys).toHaveBeenCalledTimes(1);
  });
  it('waits for intended focus without replaying the native click', async () => {
    const { tool, browserService } = buildTool();
    browserService.executeJavaScript
      .mockResolvedValueOnce({ success: true, returnValue: { ok: true, x: 10, y: 20 } })
      .mockResolvedValueOnce({ success: true, returnValue: { ok: false } })
      .mockResolvedValueOnce({ success: true, returnValue: { ok: true } });
    const result = await (tool as any).executeWithBrowser(
      { text: 'exact', selector: '#field', tabId: 42, windowId: '42' },
      { sessionId: 'test', agentId: 'agent-1' }
    );
    expect(result.result.isError).toBe(false);
    expect(browserService.clickAtCoordinates).toHaveBeenCalledTimes(1);
    expect(browserService.typeWithSpecialKeys).toHaveBeenCalledTimes(1);
  });

  it('never types when the acknowledged click leaves the intended field unfocused', async () => {
    const { tool, browserService } = buildTool();
    browserService.executeJavaScript
      .mockResolvedValueOnce({ success: true, returnValue: { ok: true, x: 10, y: 20 } })
      .mockResolvedValue({ success: true, returnValue: { ok: false } });
    const result = await (tool as any).executeWithBrowser(
      { text: 'exact', selector: '#field', tabId: 42, windowId: '42' },
      { sessionId: 'test', agentId: 'agent-1' }
    );
    expect(result.result.isError).toBe(true);
    expect(browserService.clickAtCoordinates).toHaveBeenCalledTimes(1);
    expect(browserService.typeWithSpecialKeys).not.toHaveBeenCalled();
  });
});
