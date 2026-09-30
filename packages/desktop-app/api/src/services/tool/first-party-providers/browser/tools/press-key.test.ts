/// <reference types="jest" />
import { CdpBrowserAutomationService } from '../../../../core/browser/cdp-browser-automation-service';
import { BrowserPressKeyTool } from './press-key';

describe('BrowserPressKeyTool', () => {
  it.each([false, true])('passes Tab through the native key path with sequence preview suppression %s', async skipPostActionPreview => {
    const browserService = {
      ensureSessionForAgent: jest.fn().mockResolvedValue({ windowId: '123', tabId: 123 }),
      pressBrowserKey: jest.fn().mockResolvedValue({ success: true, tabId: 123 }),
    };
    const tool = new BrowserPressKeyTool(browserService as any);
    const run = await (tool as any).executeWithBrowser(
      { action: 'press_key', key: 'Tab', skipPostActionPreview, tabId: 123, windowId: '123', agentId: 'agent-1' },
      { sessionId: 'session-1', agentId: 'agent-1' } as any
    );
    expect(run.result.isError).toBe(false);
    expect(run.skipAutomaticCapture).toBe(skipPostActionPreview);
    expect(browserService.pressBrowserKey).toHaveBeenCalledWith('session-1', 'Tab', {
      tabId: 123,
      abortSignal: undefined,
    });
  });

  it('sends a real CDP key down and key up for Tab', async () => {
    const events: Array<{
      type: string;
      key: string;
      code: string;
      windowsVirtualKeyCode: number;
    }> = [];
    await CdpBrowserAutomationService.pressKeyViaCdp('Tab', async event => {
      events.push(event);
    });
    expect(events).toEqual([
      expect.objectContaining({
        type: 'rawKeyDown',
        key: 'Tab',
        code: 'Tab',
        windowsVirtualKeyCode: 9,
      }),
      expect.objectContaining({ type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }),
    ]);
  });
});
