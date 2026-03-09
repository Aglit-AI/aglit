/// <reference types="jest" />
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as { ReadableStream?: typeof ReadableStream }).ReadableStream ??= ReadableStream;
(globalThis as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as { MessageChannel?: typeof MessageChannel }).MessageChannel ??= MessageChannel;

import type { BrowserService } from '../../../../core/browser/browser-automation-service';
import type { BrowserProfileService } from '../../../../profile/browser-profile-service';
import { NavigateTool, resolveElectronAutomationAppId, resolveNavigateRuntime } from './navigate';

const createBrowserServiceMock = (): jest.Mocked<Partial<BrowserService>> => ({
  resolveSessionIdForAgent: jest.fn(),
  generateSessionId: jest.fn(() => 'session-1'),
  navigateToUrl: jest.fn(),
});

const createBrowserProfileServiceMock = (): jest.Mocked<Partial<BrowserProfileService>> => ({
  getProfile: jest.fn(),
});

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

  it('requires url for all navigate runtimes', () => {
    const tool = new NavigateTool(
      {} as unknown as BrowserService,
      {} as unknown as BrowserProfileService
    );
    expect(() => tool.validateArgs({ runtime: 'electron-automation' })).toThrow(
      'url parameter is required'
    );
    expect(() => tool.validateArgs({ runtime: 'chrome' })).toThrow('url parameter is required');
  });

  it('rejects explicit chrome runtime when the browser profile is restricted', async () => {
    const browserService = createBrowserServiceMock();
    const browserProfileService = createBrowserProfileServiceMock();
    browserProfileService.getProfile.mockResolvedValue({
      id: 'restricted-profile',
      settings: {
        securitySettings: {
          allowedOrigins: ['https://www.reddit.com/*'],
        },
      },
    } as any);

    const tool = new NavigateTool(
      browserService as unknown as BrowserService,
      browserProfileService as unknown as BrowserProfileService
    );

    const runResult = await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      url: 'https://www.reddit.com/search/?q=bikes',
      runtime: 'chrome',
      browserProfileId: 'restricted-profile',
    });

    expect(runResult.result.isError).toBe(true);
    expect(runResult.result.content?.[0]).toMatchObject({
      type: 'text',
    });
    expect((runResult.result.content?.[0] as any)?.text).toContain(
      'runtime "chrome" is broader than browser profile "restricted-profile" restrictions'
    );
    expect(browserService.navigateToUrl).not.toHaveBeenCalled();
  });

  it('rejects top-level navigation when the URL is outside the restricted profile allowlist', async () => {
    const browserService = createBrowserServiceMock();
    const browserProfileService = createBrowserProfileServiceMock();
    browserProfileService.getProfile.mockResolvedValue({
      id: 'restricted-profile',
      settings: {
        securitySettings: {
          allowedOrigins: ['https://chatgpt.com/*', 'https://*.oaistatic.com/*'],
        },
      },
    } as any);

    const tool = new NavigateTool(
      browserService as unknown as BrowserService,
      browserProfileService as unknown as BrowserProfileService
    );

    const runResult = await (tool as any).executeWithBrowser({
      agentId: 'root-agent',
      url: 'https://www.reddit.com/search/?q=bikes',
      browserProfileId: 'restricted-profile',
    });

    expect(runResult.result.isError).toBe(true);
    expect((runResult.result.content?.[0] as any)?.text).toContain(
      'is outside browser profile "restricted-profile" allowed origins'
    );
    expect((runResult.result as any)?._meta?.reason).toBe('origin_not_allowed');
    expect(browserService.navigateToUrl).not.toHaveBeenCalled();
  });
});
