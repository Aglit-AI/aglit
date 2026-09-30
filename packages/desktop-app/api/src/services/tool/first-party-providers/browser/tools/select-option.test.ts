/// <reference types="jest" />
import { JSDOM } from 'jsdom';

import { BrowserSelectOptionTool } from './select-option';

describe('BrowserSelectOptionTool', () => {
  const context = { sessionId: 'session-1', agentId: 'agent-1' } as any;
  const args = {
    action: 'select_option',
    selector: '#document-type',
    value: 'SITE',
    tabId: 123,
    windowId: '123',
    agentId: 'agent-1',
  };

  const build = (html: string) => {
    const dom = new JSDOM(html, { runScripts: 'outside-only' });
    for (const select of dom.window.document.querySelectorAll('select')) {
      select.getBoundingClientRect = () => ({ width: 100, height: 24 }) as DOMRect;
    }
    const browserService = {
      ensureSessionForAgent: jest.fn().mockResolvedValue({ windowId: '123', tabId: 123 }),
      executeJavaScript: jest.fn().mockImplementation(async (_windowId: string, code: string) => ({
        success: true,
        returnValue: dom.window.eval(code),
      })),
      getSession: jest.fn(),
    };
    return { dom, browserService, tool: new BrowserSelectOptionTool(browserService as any) };
  };

  it.each([false, true])('selects a native option with sequence preview suppression %s', async skipPostActionPreview => {
    const { dom, tool, browserService } = build(`
      <select id="document-type">
        <option value="">Required</option>
        <option value="SITE">Sales &amp; Use Permit</option>
      </select>
    `);
    const select = dom.window.document.querySelector('select')!;
    const events: string[] = [];
    select.addEventListener('input', () => events.push('input'));
    select.addEventListener('change', () => events.push('change'));

    const run = await (tool as any).executeWithBrowser({ ...args, skipPostActionPreview }, context);

    expect(run.result.isError).toBe(false);
    expect(run.skipAutomaticCapture).toBe(skipPostActionPreview);
    expect(select.value).toBe('SITE');
    expect(events).toEqual(['input', 'change']);
    expect(browserService.executeJavaScript).toHaveBeenCalledWith('123', expect.any(String), {
      tabId: 123,
      controlIndicatorMutation: true,
    });
  });

  it('does not change the form when the option is missing', async () => {
    const { dom, tool } = build(
      '<select id="document-type"><option value="">Required</option></select>'
    );
    const run = await (tool as any).executeWithBrowser(args, context);
    expect(run.result.isError).toBe(true);
    expect(dom.window.document.querySelector('select')?.value).toBe('');
  });
});
