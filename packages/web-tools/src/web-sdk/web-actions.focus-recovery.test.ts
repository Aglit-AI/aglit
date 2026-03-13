import { runWebSdkAction, type WebSdkToolConfig } from './web-actions';

describe('web-sdk prompt focus recovery', () => {
  it('recovers ChatGPT send_message when editable focus fails twice', async () => {
    const config: WebSdkToolConfig = {
      appId: 'chatgpt',
      baseUrl: 'https://chatgpt.com/',
      composerSelectors: ['#prompt-textarea'],
      responseSelectors: ['article'],
      sendActions: ['send_message'],
      uploadOnlyActions: [],
      mediaActions: [],
    };

    let typeAttempts = 0;
    const executeJavascriptReasons: string[] = [];
    const runtime = {
      runTool: async (request: {
        toolName: string;
        args: Record<string, unknown>;
        reason: string;
      }): Promise<unknown> => {
        if (request.toolName !== 'p1_browser') return {};
        const action = String(request.args.action || '');
        if (action === 'view') {
          return {
            tabId: 'tab-1',
            windowId: 'window-1',
            url: 'https://chatgpt.com/',
          };
        }
        if (action === 'click') {
          return {};
        }
        if (action === 'type_text') {
          typeAttempts += 1;
          if (typeAttempts <= 2) {
            throw new Error('No active element is editable (active=div#radix-_r_a_)');
          }
          return {};
        }
        if (action === 'execute_javascript') {
          const reason = String(request.reason || '');
          executeJavascriptReasons.push(reason);
          if (reason.includes('check login')) {
            return {
              returnValue: {
                loggedIn: true,
                adminBlocked: false,
                url: 'https://chatgpt.com/',
              },
            };
          }
          if (reason.includes('locate composer')) {
            return {
              returnValue: {
                found: true,
                selector: '#prompt-textarea',
                matchIndex: 0,
                x: 200,
                y: 300,
                w: 1280,
                h: 720,
              },
            };
          }
          if (reason.includes('ensure composer focused')) {
            return { returnValue: { focused: true } };
          }
          if (reason.includes('read user-turn summary')) {
            return { returnValue: { count: 0, lastText: '' } };
          }
          if (reason.includes('extract response')) {
            return {
              returnValue: {
                response: 'Assistant reply',
                urls: [],
              },
            };
          }
          return { returnValue: { ok: true } };
        }
        return {};
      },
      unwrapToolResult: (response: unknown): unknown => response,
      sleep: async (_ms: number): Promise<void> => {},
    };

    const result = await runWebSdkAction(
      {
        toolId: 'custom_web_chatgpt',
        action: 'send_message',
        input: { tabId: 'tab-1', prompt: 'hello' },
      },
      runtime,
      config
    );

    expect(typeAttempts).toBe(3);
    expect(
      executeJavascriptReasons.some(
        reason =>
          reason.includes('recover focus trap') || reason.includes('refocus after type failure')
      )
    ).toBe(true);
    expect(result.response).toContain('Assistant reply');
    expect(result.attachments).toEqual([]);
    expect(result.tabId).toBe('tab-1');
  });

});
