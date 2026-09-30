import 'reflect-metadata';
import { SwitchTabTool } from './switch-tab';
import type { BrowserService } from '../../../../core/browser/browser-automation-service';

describe('switch tab acknowledgement', () => {
  const createTool = (success: boolean) => {
    const service = {
      getSessionForAgent: jest.fn(() => ({ sessionId: 'chat-1', windowId: 'tab-41' })),
      switchToPage: jest.fn(async () => ({
        success,
        url: success ? 'https://example.com' : '',
        title: 'Tab',
        tabId: 41,
      })),
      getAllPages: jest.fn(async () => []),
    };
    return { tool: new SwitchTabTool(service as unknown as BrowserService), service };
  };

  it('reports a rejected tab activation as an error without claiming successful focus', async () => {
    const { tool, service } = createTool(false);
    const response = await (tool as any).executeWithBrowser(
      { tabId: 41, windowId: 'tab-41', agentId: 'agent-1', focus_window: true },
      { agentId: 'agent-1', sessionId: 'chat-1' }
    );
    expect(response.result.isError).toBe(true);
    expect(response.skipAutomaticCapture).toBe(true);
    expect(service.getAllPages).not.toHaveBeenCalled();
  });

  it('reports success only after the exact tab activation is acknowledged', async () => {
    const { tool, service } = createTool(true);
    const response = await (tool as any).executeWithBrowser(
      { tabId: 41, windowId: 'tab-41', agentId: 'agent-1', focus_window: true },
      { agentId: 'agent-1', sessionId: 'chat-1' }
    );
    expect(response.result.isError).toBe(false);
    expect(service.switchToPage).toHaveBeenCalledWith('chat-1', 41, {
      tabId: 41,
      focusWindow: true,
    });
    expect(service.getAllPages).toHaveBeenCalledWith('chat-1');
  });
});
