/// <reference types="jest" />
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as { ReadableStream?: typeof ReadableStream }).ReadableStream ??= ReadableStream;
(globalThis as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as { MessageChannel?: typeof MessageChannel }).MessageChannel ??= MessageChannel;

import type { BrowserService } from '../../../../core/browser/browser-automation-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { AttachDebuggerTool } from './attach-debugger';

describe('AttachDebuggerTool', () => {
  it('requires electronAutomationAppId or electron windowId', () => {
    const tool = new AttachDebuggerTool({} as unknown as BrowserService);
    expect(() => tool.validateArgs({ action: 'attach_debugger' })).toThrow(
      'attach_debugger requires electronAutomationAppId or an electron-automation windowId'
    );
  });

  it('rejects mismatched app id and window id target', () => {
    const tool = new AttachDebuggerTool({} as unknown as BrowserService);
    expect(() =>
      tool.validateArgs({
        action: 'attach_debugger',
        electronAutomationAppId: 'meridian',
        windowId: 'electron-automation:aglit',
      })
    ).toThrow('does not match windowId target');
  });

  it('attaches via getOrCreateSession using canonical app id', async () => {
    const getOrCreateSession = jest.fn().mockResolvedValue({
      sessionId: 'session-1',
      windowId: 'electron-automation:meridian',
      page: {
        url: () => 'app://meridian',
        title: async () => 'Meridian',
      },
    });
    const getLightweightMetadata = jest.fn().mockResolvedValue({
      metadata: {
        sessionStats: { consoleLogs: 0 },
        pageOverview: { activity: { consoleLogs: [] } },
        paths: {},
      },
      preview: 'attached',
    });

    const browserService = {
      resolveSessionIdForAgent: jest.fn().mockReturnValue(undefined),
      generateSessionId: jest.fn().mockReturnValue('session-1'),
      getOrCreateSession,
      getLightweightMetadata,
      toSharedPath: jest.fn().mockImplementation((value: string) => value),
    } as unknown as BrowserService;

    const tool = new AttachDebuggerTool(browserService);
    const context = { agentId: 'agent-1' } as ToolExecutionContext;

    const runResult = await (tool as any).executeWithBrowser(
      {
        action: 'attach_debugger',
        electronAutomationAppId: 'meridian',
      },
      context
    );

    expect(getOrCreateSession).toHaveBeenCalledTimes(1);
    expect(runResult.result.isError).toBe(false);
    const contentText = (runResult.result.content || [])
      .filter(item => item.type === 'text')
      .map(item => item.text)
      .join('\n');
    expect(contentText).toContain('Attached to electron automation target "meridian".');
  });
});
