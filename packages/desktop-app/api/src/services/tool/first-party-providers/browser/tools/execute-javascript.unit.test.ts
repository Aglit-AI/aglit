/// <reference types="jest" />
import 'reflect-metadata';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as unknown as { ReadableStream?: typeof ReadableStream }).ReadableStream ??=
  ReadableStream;
(globalThis as unknown as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as unknown as { MessageChannel?: typeof MessageChannel }).MessageChannel ??=
  MessageChannel;

import { ExecuteJavaScriptTool } from './execute-javascript';

describe('ExecuteJavaScriptTool browser bridge failure', () => {
  it('returns a native timeout without another capture request or an ineffective timeout hint', async () => {
    const browserService = {
      executeJavaScript: jest.fn().mockResolvedValue({
        success: false,
        error: 'Native message "executeScript" timed out after 8000ms',
      }),
    };
    const tool = new ExecuteJavaScriptTool(browserService as any, {} as any);
    const captureFrameAfterAction = jest.fn();
    (tool as any).captureFrameAfterAction = captureFrameAfterAction;

    const outcome = await (tool as any).executeWithBrowser(
      {
        windowId: 'window-1',
        code: 'document.title',
      },
      { agentId: 'agent-1' }
    );

    expect(browserService.executeJavaScript).toHaveBeenCalledTimes(1);
    expect(captureFrameAfterAction).not.toHaveBeenCalled();
    expect(outcome.result.isError).toBe(true);
    expect(outcome.result.content[0].text).toContain(
      'args.timeout does not change the native bridge timeout'
    );
  });
});
