import { BrowserGetStateTool } from './get-state';
import { resolveBrowserStateElement } from '../browser-state-store';

jest.mock('../../../../core/browser/browser-automation-service', () => {
  class BrowserService {}
  return { BrowserService };
});
jest.mock('../../../../live-stream/live-stream-controller-service', () => {
  class LiveStreamControllerService {}
  return { LiveStreamControllerService };
});
jest.mock('../../../../core/desktop-automation-service', () => {
  class DesktopService {}
  return { DesktopService };
});
jest.mock('../../../../core/window/window-management-service', () => ({
  getWindowById: jest.fn(),
  getWindowIdentity: jest.fn(),
}));

describe('BrowserGetStateTool', () => {
  it('returns compact control IDs for the active owned tab and keeps frame capture enabled', async () => {
    const browserService = {
      getSessionInfo: jest.fn().mockReturnValue(null),
      ensureSessionForAgent: jest.fn().mockResolvedValue({
        windowId: 'window-1',
        tabId: 42,
        runtime: 'extension',
      }),
      getAllPages: jest.fn().mockResolvedValue([{ tabId: 42, isActive: true }]),
      executeJavaScript: jest.fn().mockResolvedValue({
        success: true,
        returnValue: {
          url: 'https://example.com/',
          title: 'Example',
          headings: ['Welcome'],
          totalElements: 1,
          truncated: false,
          elements: [{ role: 'button', name: 'Continue', selector: '#continue' }],
        },
      }),
    };
    const tool = new BrowserGetStateTool(browserService as any);
    const run = await (tool as any).executeWithBrowser(
      { action: 'get_state', captureFrame: true },
      { agentId: 'agent-1', sessionId: 'session-1', windowId: 'window-1' }
    );
    expect(run.skipAutomaticCapture).toBe(false);
    expect(browserService.executeJavaScript).toHaveBeenCalledWith('window-1', expect.any(String), {
      tabId: 42,
      timeoutMs: 15_000,
    });
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM(
      '<h1>Welcome</h1><button id="continue">Continue</button><input type="password" value="secret">',
      {
        url: 'https://example.com/',
        runScripts: 'outside-only',
      }
    );
    dom.window.CSS = { escape: (value: string) => value };
    dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({
      width: 100,
      height: 20,
      top: 0,
      left: 0,
      right: 100,
      bottom: 20,
    });
    const script = browserService.executeJavaScript.mock.calls[0][1];
    const evaluated = dom.window.eval(script);
    expect(evaluated.elements).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Continue', selector: '#continue' })])
    );
    expect(JSON.stringify(evaluated)).not.toContain('secret');
    dom.window.document.body.innerHTML =
      '<button>Background</button>'.repeat(90) +
      '<section role="dialog" aria-modal="true"><h2>Invite teammate</h2>' +
      '<input aria-label="Invite email"><button aria-disabled="true">Send invitation</button>' +
      '<div aria-hidden="true"><button>Hidden</button></div></section>';
    const modal = dom.window.eval(script);
    expect(modal.elements.map((element: any) => element.name)).toEqual([
      'Invite email',
      'Send invitation',
    ]);
    expect(modal.elements[1].disabled).toBe(true);
    expect(modal.headings).toEqual(['Invite teammate']);
    expect(modal.truncated).toBe(false);
    dom.window.close();
    const state = run.result._meta.browserState;
    expect(state.elements[0]).toMatchObject({
      role: 'button',
      name: 'Continue',
    });
    expect(state.elements[0]).not.toHaveProperty('selector');
    expect(resolveBrowserStateElement(state.elements[0].id, 'agent-1', 'session-1')).toMatchObject({
      tabId: 42,
      element: { selector: '#continue' },
    });
  });
});
