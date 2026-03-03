/// <reference types="jest" />
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as { ReadableStream?: typeof ReadableStream }).ReadableStream ??= ReadableStream;
(globalThis as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as { MessageChannel?: typeof MessageChannel }).MessageChannel ??= MessageChannel;

import type { BrowserService } from '../../../../core/browser/browser-automation-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { NavigateTool, resolveElectronAutomationAppId, resolveNavigateRuntime } from './navigate';

describe('NavigateTool electron automation runtime', () => {
  it('resolves runtime to electron-automation for legacy and canonical identifiers', () => {
    expect(resolveNavigateRuntime({ runtime: 'electron-automation' })).toBe('electron-automation');
    expect(resolveNavigateRuntime({ runtime: 'aglit-self' })).toBe('electron-automation');
    expect(resolveNavigateRuntime({}, 'electron-automation:aglit')).toBe('electron-automation');
    expect(resolveNavigateRuntime({}, 'aglit-self:meridian')).toBe('electron-automation');
    expect(resolveNavigateRuntime({ runtime: 'chrome' })).toBe('chrome');
  });

  it('resolves electron automation app ids for aglit and meridian window ids', () => {
    expect(resolveElectronAutomationAppId({}, 'electron-automation:aglit')).toBe('aglit');
    expect(resolveElectronAutomationAppId({}, 'aglit-self:meridian')).toBe('meridian');
    expect(resolveElectronAutomationAppId({ electronAutomationAppId: 'meridian-staging' })).toBe(
      'meridian-staging'
    );
  });

  it('allows missing url when runtime is electron-automation', () => {
    const tool = new NavigateTool({} as unknown as BrowserService);
    expect(() => tool.validateArgs({ runtime: 'electron-automation' })).not.toThrow();
    expect(() => tool.validateArgs({ runtime: 'chrome' })).toThrow('url parameter is required');
  });

  it('attaches without navigation when runtime is electron-automation and url is omitted', async () => {
    const getOrCreateSession = jest.fn().mockResolvedValue({
      sessionId: 'session-1',
      windowId: 'electron-automation:meridian',
      page: {
        url: () => 'app://meridian',
        title: async () => 'Meridian',
      },
    });
    const navigateToUrl = jest.fn();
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
      navigateToUrl,
      getLightweightMetadata,
      toSharedPath: jest.fn().mockImplementation((value: string) => value),
    } as unknown as BrowserService;

    const tool = new NavigateTool(browserService);
    const context = { agentId: 'agent-1' } as ToolExecutionContext;

    const runResult = await (tool as any).executeWithBrowser(
      {
        agentId: 'agent-1',
        runtime: 'electron-automation',
        electronAutomationAppId: 'meridian',
      },
      context
    );

    expect(getOrCreateSession).toHaveBeenCalledTimes(1);
    expect(navigateToUrl).not.toHaveBeenCalled();
    expect(runResult.result.isError).toBe(false);
    const contentText = (runResult.result.content || [])
      .filter(item => item.type === 'text')
      .map(item => item.text)
      .join('\n');
    expect(contentText).toContain('Attached to electron automation target "meridian".');
  });
});
