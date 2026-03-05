/// <reference types="jest" />
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as { ReadableStream?: typeof ReadableStream }).ReadableStream ??= ReadableStream;
(globalThis as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as { MessageChannel?: typeof MessageChannel }).MessageChannel ??= MessageChannel;

import type { BrowserService } from '../../../../core/browser/browser-automation-service';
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
    expect(resolveElectronAutomationAppId({ electronAutomationAppId: 'meridian-staging' })).toBe('meridian-staging');
  });

  it('requires url for all navigate runtimes', () => {
    const tool = new NavigateTool({} as unknown as BrowserService);
    expect(() => tool.validateArgs({ runtime: 'electron-automation' })).toThrow(
      'url parameter is required'
    );
    expect(() => tool.validateArgs({ runtime: 'chrome' })).toThrow('url parameter is required');
  });
});
