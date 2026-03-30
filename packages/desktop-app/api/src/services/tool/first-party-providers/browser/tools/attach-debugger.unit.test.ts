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
  it('requires a real OS windowId', () => {
    const tool = new AttachDebuggerTool({} as unknown as BrowserService);
    expect(() => tool.validateArgs({ action: 'attach_debugger' })).toThrow(
      'attach_debugger requires a real OS windowId'
    );
  });

  it('rejects synthetic electron targets', () => {
    const tool = new AttachDebuggerTool({} as unknown as BrowserService);
    expect(() =>
      tool.validateArgs({
        action: 'attach_debugger',
        windowId: 'electron-automation:aglit',
      })
    ).toThrow('requires a real OS windowId');
  });

  it('attaches via getOrCreateSession using a real window id', async () => {
    const getOrCreateSession = jest.fn().mockResolvedValue({
      sessionId: 'session-1',
      windowId: '4312',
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
        windowId: '4312',
      },
      context
    );

    expect(getOrCreateSession).toHaveBeenCalledTimes(1);
    expect(runResult.result.isError).toBe(false);
    const contentText = (runResult.result.content || [])
      .filter(item => item.type === 'text')
      .map(item => item.text)
      .join('\n');
    expect(contentText).toContain('Attached to electron automation window "4312".');
  });

  it('does not reuse the chat session id when attaching to an electron window', async () => {
    const resolveSessionIdForAgent = jest.fn().mockReturnValue(undefined);
    const getOrCreateSession = jest.fn().mockResolvedValue({
      sessionId: 'browser-session-4312',
      windowId: '4312',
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
      resolveSessionIdForAgent,
      generateSessionId: jest.fn().mockReturnValue('browser-session-4312'),
      getOrCreateSession,
      getLightweightMetadata,
      toSharedPath: jest.fn().mockImplementation((value: string) => value),
    } as unknown as BrowserService;

    const tool = new AttachDebuggerTool(browserService);
    const context = { agentId: 'agent-1', sessionId: 'chat-session-1' } as ToolExecutionContext;

    await (tool as any).executeWithBrowser(
      {
        action: 'attach_debugger',
        windowId: '4312',
      },
      context
    );

    expect(resolveSessionIdForAgent).toHaveBeenCalledWith('agent-1', undefined, '4312');
    expect(getOrCreateSession).toHaveBeenCalledWith(
      'browser-session-4312',
      expect.any(Object),
      'agent-1',
      '4312'
    );
  });
});
