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

let BrowserClickTool: typeof import('./click').BrowserClickTool;

beforeAll(() => {
  jest.isolateModules(() => {
    BrowserClickTool = require('./click').BrowserClickTool;
  });
});

describe('BrowserClickTool', () => {
  const buildTool = () => {
    const browserService = {
      ensureSessionForAgent: jest.fn().mockResolvedValue({ windowId: '644920543' }),
      executeJavaScript: jest.fn(),
      clickAtCoordinates: jest.fn().mockResolvedValue({ success: true }),
      getSession: jest.fn(),
    };

    return {
      tool: new BrowserClickTool(browserService as any),
      browserService,
    };
  };

  it('accepts selector-only click arguments', () => {
    const { tool } = buildTool();
    expect(() =>
      tool.validateArgs({
        selector: 'a[href="/workspace#genMode-img3d"]',
      })
    ).not.toThrow();
  });

  it('rejects click arguments with neither coordinates nor selector', () => {
    const { tool } = buildTool();
    expect(() => tool.validateArgs({})).toThrow(
      'Either x and y coordinates or selector is required'
    );
  });

  it('uses a native pointer click for an unobstructed left-click selector', async () => {
    const { tool, browserService } = buildTool();
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        x: 111.4,
        y: 222.6,
        selector: 'button[data-action="save"]',
        matchIndex: 0,
        visibleOnly: true,
        totalMatched: 1,
        candidateCount: 1,
        tagName: 'button',
        obstructed: false,
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        selector: 'button[data-action="save"]',
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(browserService.executeJavaScript).toHaveBeenCalledWith(
      '644920543',
      expect.stringContaining('document.querySelectorAll'),
      { tabId: 644920543 }
    );
    const selectorScript = browserService.executeJavaScript.mock.calls[0]?.[1] as string;
    expect(selectorScript).toContain("scrollIntoView({ block: 'nearest', inline: 'nearest' })");
    expect(selectorScript).toContain('if (isOutsideViewport)');
    expect(selectorScript).not.toContain("scrollIntoView({ block: 'center'");
    expect(selectorScript).not.toContain('target.click()');
    expect(browserService.clickAtCoordinates).toHaveBeenCalledWith('session-1', 111, 223, {
      tabId: 644920543,
      clickType: 'left',
    });
    expect((runResult.result.content as Array<{ text: string }>)[0]?.text).toContain(
      'Clicked selector'
    );
  });

  it('can skip an intermediate preview without changing the native click', async () => {
    const { tool, browserService } = buildTool();
    const runResult = await (tool as any).executeWithBrowser(
      {
        x: 120,
        y: 240,
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
        skipPostActionPreview: true,
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );
    expect(runResult.result.isError).toBe(false);
    expect(runResult.skipAutomaticCapture).toBe(true);
    expect(browserService.clickAtCoordinates).toHaveBeenCalledWith('session-1', 120, 240, {
      tabId: 644920543,
      clickType: 'left',
    });
  });

  it('keeps non-left selector clicks on the native coordinate path', async () => {
    const { tool, browserService } = buildTool();
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        x: 111.4,
        y: 222.6,
        selector: 'button[data-action="menu"]',
        matchIndex: 0,
        visibleOnly: true,
        totalMatched: 1,
        candidateCount: 1,
        tagName: 'button',
        obstructed: false,
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        selector: 'button[data-action="menu"]',
        clickType: 'right',
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(browserService.clickAtCoordinates).toHaveBeenCalledWith('session-1', 111, 223, {
      tabId: 644920543,
      clickType: 'right',
    });
    const selectorScript = browserService.executeJavaScript.mock.calls[0]?.[1] as string;
    expect(selectorScript).not.toContain('target.click()');
  });

  it('rejects an obstructed selector before dispatching any click', async () => {
    const { tool, browserService } = buildTool();
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        x: 547.4,
        y: 629.6,
        selector: 'button[aria-label="Send message"]',
        matchIndex: 0,
        visibleOnly: true,
        totalMatched: 1,
        candidateCount: 1,
        tagName: 'button',
        obstructed: true,
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        selector: 'button[aria-label="Send message"]',
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(true);
    expect(browserService.clickAtCoordinates).not.toHaveBeenCalled();
    expect((runResult.result.content as Array<{ text: string }>)[0]?.text).toContain(
      'is obstructed at every tested point'
    );
  });

  it('returns a clear error when selector cannot be resolved to coordinates', async () => {
    const { tool, browserService } = buildTool();
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: false,
        error: 'No matching element found for selector',
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        selector: '#does-not-exist',
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(true);
    expect(browserService.clickAtCoordinates).not.toHaveBeenCalled();
    expect((runResult.result.content as Array<{ text: string }>)[0]?.text).toContain(
      'No matching element found for selector'
    );
  });

  it('distinguishes hidden matches from missing selectors', async () => {
    const { tool, browserService } = buildTool();
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: false,
        error: 'No matching element found for selector',
        totalMatched: 1,
        candidateCount: 0,
        sampleMatches: [{ tagName: 'option', visible: false, disabled: false, withinSelect: true }],
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        selector: '#hidden-option',
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(true);
    expect(browserService.clickAtCoordinates).not.toHaveBeenCalled();
    expect((runResult.result.content as Array<{ text: string }>)[0]?.text).toContain(
      'Selector matched 1 element(s), but none are visible; first matches: <option> (hidden, inside <select>)'
    );
  });

  it('reports when matchIndex exceeds the available visible candidates', async () => {
    const { tool, browserService } = buildTool();
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: false,
        error: 'No matching element found for selector',
        totalMatched: 1,
        candidateCount: 1,
        sampleMatches: [{ tagName: 'button', visible: true, disabled: false, withinSelect: false }],
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        selector: 'button.save',
        matchIndex: 2,
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(true);
    expect((runResult.result.content as Array<{ text: string }>)[0]?.text).toContain(
      'Selector has 1 candidate(s), but matchIndex 2 is out of range; first matches: <button> (visible)'
    );
  });

  it('still supports direct coordinate clicks without selector lookup', async () => {
    const { tool, browserService } = buildTool();

    expect(() =>
      tool.validateArgs({
        x: 44,
        y: 55,
      })
    ).not.toThrow();

    const runResult = await (tool as any).executeWithBrowser(
      {
        x: 44,
        y: 55,
        tabId: 644920543,
        windowId: '644920543',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(browserService.executeJavaScript).not.toHaveBeenCalled();
    expect(browserService.clickAtCoordinates).toHaveBeenCalledWith('session-1', 44, 55, {
      tabId: 644920543,
      clickType: 'left',
    });
  });
});

describe('styled native input hit testing', () => {
  it.each(['radio', 'checkbox'])('targets the visible associated label for a styled %s', type => {
    const tool = new BrowserClickTool({} as any);
    const rect = { left: 100, top: 100, right: 200, bottom: 140, width: 100, height: 40 };
    class Element {
      disabled = false;
      tagName = 'SPAN';
      type = '';
      labels: Element[] = [];
      control?: Element;
      getBoundingClientRect() {
        return rect;
      }
      contains(value: unknown) {
        return value === this || value === span;
      }
      closest() {
        return null;
      }
    }
    const input = new Element();
    input.tagName = 'INPUT';
    input.type = type;
    input.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 1,
      bottom: 1,
      width: 1,
      height: 1,
    });
    const label = new Element();
    label.tagName = 'LABEL';
    label.control = input;
    const span = new Element();
    input.labels = [label];
    const script = (tool as any).buildSelectorResolutionScript({
      selector: '#choice',
      matchIndex: 0,
      visibleOnly: true,
    });
    const evaluate = new Function('document', 'window', 'HTMLElement', 'return ' + script);
    const document = {
      querySelectorAll: () => [input],
      documentElement: {},
      elementFromPoint: (x: number) => (x >= 100 ? span : new Element()),
    };
    const window = {
      innerWidth: 1000,
      innerHeight: 800,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    };
    const result = evaluate(document, window, Element);
    expect(result.ok).toBe(true);
    expect(result.obstructed).toBe(false);
    expect(result.x).toBe(150);
    expect(result.y).toBe(120);
    // A link laid over the label remains an obstruction, never a forced click.
    span.closest = () => span as any;
    expect(evaluate(document, window, Element).obstructed).toBe(true);
    input.disabled = true;
    expect(evaluate(document, window, Element).error).toContain('disabled');
  });
});
