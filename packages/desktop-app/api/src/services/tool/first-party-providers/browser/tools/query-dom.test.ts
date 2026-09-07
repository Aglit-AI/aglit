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

let QueryDomTool: typeof import('./query-dom').QueryDomTool;

beforeAll(() => {
  jest.isolateModules(() => {
    QueryDomTool = require('./query-dom').QueryDomTool;
  });
});

describe('QueryDomTool', () => {
  const buildTool = () => {
    const browserService = {
      ensureSessionForAgent: jest.fn().mockResolvedValue({ windowId: 'window-123' }),
      executeJavaScript: jest.fn(),
      getAllPages: jest.fn().mockResolvedValue([]),
    };

    return {
      tool: new QueryDomTool(browserService as any),
      browserService,
    };
  };

  it('passes the explicit tab identity and stops before reading on target mismatch', async () => {
    const { tool, browserService } = buildTool();
    browserService.ensureSessionForAgent.mockRejectedValue(new Error('target mismatch'));
    await expect((tool as any).executeWithBrowser({
      tabId: '1799', windowId: 'isolated-window', selector: 'body',
      browserProfileId: 'isolated-profile',
    }, { agentId: 'agent-1', sessionId: 'chat-session' })).rejects.toThrow('target mismatch');
    expect(browserService.ensureSessionForAgent).toHaveBeenCalledWith(expect.objectContaining({
      tabId: 1799, browserProfileId: 'isolated-profile',
    }));
    expect(browserService.executeJavaScript).not.toHaveBeenCalled();
  });

  it('rejects unsupported attributes in validateArgs', () => {
    const { tool } = buildTool();

    expect(() =>
      tool.validateArgs({
        selector: 'a',
        attributes: ['href', 'onclick'],
      })
    ).toThrow('Unsupported attribute');
  });

  it('accepts width/height attributes for image picking flows', () => {
    const { tool } = buildTool();

    expect(() =>
      tool.validateArgs({
        selector: 'img',
        attributes: ['src', 'width', 'height', 'alt'],
      })
    ).not.toThrow();
  });

  it('returns an error when sessionId is missing', async () => {
    const { tool } = buildTool();
    const runResult = await (tool as any).executeWithBrowser(
      {
        selector: 'a',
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

  it('sanitizes unsafe URLs and strips non-allowlisted attributes', async () => {
    const { tool, browserService } = buildTool();
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        url: 'https://example.com/path',
        title: 'Example',
        totalMatched: 1,
        returnedCount: 1,
        truncated: false,
        matches: [
          {
            index: 0,
            tagName: 'a',
            text: ' Hello   world ',
            attributes: {
              href: 'javascript:alert(1)',
              title: '  Some    title ',
              onclick: 'evil()',
            },
          },
        ],
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        selector: 'a',
        attributes: ['href', 'title'],
        windowId: 'window-123',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(runResult.skipAutomaticCapture).toBe(true);
    expect(browserService.executeJavaScript).toHaveBeenCalledTimes(1);
    expect(browserService.executeJavaScript.mock.calls[0][1]).toContain(
      'document.querySelectorAll'
    );

    const meta = runResult.result._meta as Record<string, any>;
    expect(meta.queryDom.matches[0].attributes).toEqual({
      href: '',
      title: 'Some title',
    });
    expect(meta.queryDom.matches[0].text).toBe('Hello world');
    expect(meta.url).toBe('https://example.com/path');
    expect(meta.title).toBe('Example');
    expect(meta.tabName).toBe('Example');
    expect((runResult.result.content as Array<{ text: string }>)[0]?.text).toContain(
      'DOM query completed'
    );
  });

  it('includes sanitized element coordinates for click handoff', async () => {
    const { tool, browserService } = buildTool();
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        url: 'https://example.com/path',
        title: 'Example',
        totalMatched: 1,
        returnedCount: 1,
        truncated: false,
        matches: [
          {
            index: 0,
            tagName: 'button',
            text: 'Submit',
            x: 120.45678,
            y: 451.23456,
            center: { x: 120.45678, y: 451.23456 },
            bounds: {
              left: 80,
              top: 420,
              right: 160,
              bottom: 480,
              width: 80,
              height: 60,
            },
            visible: true,
          },
        ],
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        selector: 'button',
        includeCoordinates: true,
        windowId: 'window-123',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    const meta = runResult.result._meta as Record<string, any>;
    expect(meta.queryDom.matches[0].x).toBe(120.457);
    expect(meta.queryDom.matches[0].y).toBe(451.235);
    expect(meta.queryDom.matches[0].visible).toBe(true);
    expect(meta.queryDom.matches[0].bounds.width).toBe(80);
    expect((runResult.result.content as Array<{ text: string }>)[0]?.text).toContain(
      '@ (120.457, 451.235)'
    );
  });

  it('forwards tabIndex to Playwright-backed query execution', async () => {
    const { tool, browserService } = buildTool();
    browserService.ensureSessionForAgent.mockResolvedValue({
      windowId: 'window-123',
      runtime: 'playwright',
    });
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        url: 'https://www.reddit.com/search/?q=browser+automation&sort=new',
        title: 'browser automation - Reddit Search!',
        totalMatched: 0,
        returnedCount: 0,
        truncated: false,
        matches: [],
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        selector: 'a[href*="/comments/"]',
        tabIndex: 1,
        windowId: 'window-123',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(browserService.executeJavaScript).toHaveBeenCalledWith(
      'window-123',
      expect.any(String),
      { tabId: 1 }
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
      {
        index: 1,
        tabId: 202,
        url: 'https://www.reddit.com/search/?q=browser+automation&sort=new',
        title: 'browser automation - Reddit Search!',
        isActive: false,
      },
    ]);
    browserService.executeJavaScript.mockResolvedValue({
      success: true,
      returnValue: {
        ok: true,
        url: 'https://www.reddit.com/search/?q=browser+automation&sort=new',
        title: 'browser automation - Reddit Search!',
        totalMatched: 0,
        returnedCount: 0,
        truncated: false,
        matches: [],
      },
    });

    const runResult = await (tool as any).executeWithBrowser(
      {
        selector: 'a[href*="/comments/"]',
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

  it('marks query_dom as read-only/auto-executable in tool schema', () => {
    const schema = getToolSchema('p1_browser');
    const isReadOnly = schema?.isReadOnly;

    expect(Array.isArray(isReadOnly)).toBe(true);
    expect((isReadOnly as string[]).includes('query_dom')).toBe(true);
    expect((isReadOnly as string[]).includes('scroll')).toBe(true);
  });
});
