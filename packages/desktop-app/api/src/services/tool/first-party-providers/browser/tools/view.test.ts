/// <reference types="jest" />
import 'reflect-metadata';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { isEffectivelyBlankProofImage } from '../../../proof-image-quality';

jest.mock('../../../proof-image-quality', () => ({
  isEffectivelyBlankProofImage: jest.fn().mockResolvedValue(false),
}));

jest.mock('../../../../core/browser/browser-automation-service', () => {
  class BrowserService {}
  return { BrowserService };
});

jest.mock('../../../../live-stream/live-stream-controller-service', () => {
  class LiveStreamControllerService {}
  return { LiveStreamControllerService };
});

jest.mock('../../../../core/desktop-automation-service', () => {
  class DesktopService {
    ensureDesktopStreamStarted = jest.fn();
  }
  return { DesktopService };
});

jest.mock('../../../../core/window/window-management-service', () => ({
  getWindowById: jest.fn(),
}));

jest.mock('../../common/capture-analysis-helper', () => ({
  prepareImageAttachment: jest.fn(),
}));

let BrowserViewTool: typeof import('./view').BrowserViewTool;

beforeAll(() => {
  jest.isolateModules(() => {
    BrowserViewTool = require('./view').BrowserViewTool;
  });
});

describe('BrowserViewTool', () => {
  beforeEach(() => {
    jest.mocked(isEffectivelyBlankProofImage).mockReset().mockResolvedValue(false);
  });

  it('reuses ensured tabId when args.tabId is missing for extension sessions', async () => {
    const browserService = {
      ensureSessionForAgent: jest.fn().mockResolvedValue({
        windowId: 'ext-session-1',
        tabId: 644951655,
      }),
      screenshot: jest.fn().mockResolvedValue({
        success: true,
        screenshotPath: '/tmp/browser-view.png',
      }),
      toSessionAssetUri: jest.fn().mockReturnValue('asset://browser-view.png'),
      publishBrowserViewFrame: jest.fn().mockResolvedValue(undefined),
      isExtensionSession: jest.fn().mockReturnValue(true),
      resolveExtensionStreamWindowId: jest.fn(
        (_sessionId: string, _windowId?: string, tabId?: number) =>
          typeof tabId === 'number' ? String(tabId) : undefined
      ),
      getExtensionAppId: jest.fn().mockReturnValue('com.google.Chrome'),
      getExtensionStreamId: jest.fn((windowId: string | number) => String(windowId)),
      getPageInfo: jest.fn().mockResolvedValue({
        url: 'https://github.com',
        title: 'GitHub',
      }),
      getSession: jest.fn(),
    };
    const sessionManager = {
      getSessionPath: jest.fn().mockReturnValue('/tmp/aglit-session'),
    };
    const tool = new BrowserViewTool(browserService as any, sessionManager as any);

    const runResult = await (tool as any).executeWithBrowser(
      {
        action: 'view',
        windowId: 'ext-session-1',
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(browserService.ensureSessionForAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-1',
        agentId: 'agent-1',
        windowId: 'ext-session-1',
        tabId: undefined,
      })
    );
    expect(browserService.screenshot).toHaveBeenCalledWith(
      'session-1',
      expect.stringContaining('/tmp/aglit-session/browsers/ext-session-1/screenshots/view-'),
      expect.objectContaining({
        tabId: 644951655,
        allowFocus: false,
      })
    );
    expect(runResult.result._meta?.tabId).toBe(644951655);
    expect(runResult.result._meta?.windowId).toBe('644951655');
    expect(runResult.result._meta?.streamId).toBe('644951655');
  });

  it('binds an explicit background tab before capturing it without focus', async () => {
    const browserService = {
      ensureSessionForAgent: jest.fn().mockResolvedValue({
        windowId: '694851157',
        tabId: 694851214,
      }),
      screenshot: jest.fn().mockResolvedValue({
        success: true,
        screenshotPath: '/tmp/browser-view-explicit.png',
      }),
      toSessionAssetUri: jest.fn().mockReturnValue('asset://browser-view-explicit.png'),
      publishBrowserViewFrame: jest.fn().mockResolvedValue(undefined),
      isExtensionSession: jest.fn().mockReturnValue(true),
      resolveExtensionStreamWindowId: jest.fn(
        (_sessionId: string, _windowId?: string, tabId?: number) =>
          typeof tabId === 'number' ? String(tabId) : undefined
      ),
      getExtensionAppId: jest.fn().mockReturnValue('com.google.Chrome'),
      getExtensionStreamId: jest.fn((windowId: string | number) => String(windowId)),
      getPageInfo: jest.fn().mockResolvedValue({
        url: 'https://console.aglit.app/',
        title: 'Aglit',
      }),
      getSession: jest.fn(),
    };
    const sessionManager = {
      getSessionPath: jest.fn().mockReturnValue('/tmp/aglit-session'),
    };
    const tool = new BrowserViewTool(browserService as any, sessionManager as any);

    const runResult = await (tool as any).executeWithBrowser(
      {
        action: 'view',
        windowId: '694851157',
        tabId: 694851214,
        background: true,
        focus_window: false,
        agentId: 'agent-1',
      },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(browserService.ensureSessionForAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-1',
        agentId: 'agent-1',
        windowId: '694851157',
        tabId: 694851214,
      })
    );
    expect(browserService.screenshot).toHaveBeenCalledWith(
      'session-1',
      expect.stringContaining('/tmp/aglit-session/browsers/694851157/screenshots/view-'),
      expect.objectContaining({
        tabId: 694851214,
        allowFocus: false,
      })
    );
    expect(runResult.result.isError).toBe(false);
  });

  it('retries one native timeout for an explicit view on the same tab', async () => {
    const browserService = {
      ensureSessionForAgent: jest.fn().mockResolvedValue({ windowId: 'browser-window', tabId: 123 }),
      screenshot: jest
        .fn()
        .mockResolvedValueOnce({ success: false, error: 'Native messaging timeout' })
        .mockResolvedValueOnce({ success: true, screenshotPath: '/tmp/recovered.png' }),
      toSessionAssetUri: jest.fn().mockReturnValue('asset://recovered.png'),
      publishBrowserViewFrame: jest.fn().mockResolvedValue(undefined),
      isExtensionSession: jest.fn().mockReturnValue(true),
      resolveExtensionStreamWindowId: jest.fn().mockReturnValue('123'),
      getExtensionAppId: jest.fn().mockReturnValue('com.google.Chrome'),
      getExtensionStreamId: jest.fn().mockReturnValue('123'),
      getPageInfo: jest.fn().mockResolvedValue({ url: 'https://example.com', title: 'Example' }),
      getSession: jest.fn(),
    };
    const tool = new BrowserViewTool(
      browserService as any,
      { getSessionPath: jest.fn().mockReturnValue('/tmp/aglit-session') } as any
    );

    const runResult = await (tool as any).executeWithBrowser(
      { action: 'view', windowId: 'browser-window', tabId: 123, agentId: 'agent-1' },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(browserService.screenshot).toHaveBeenCalledTimes(2);
    expect(browserService.screenshot.mock.calls[0][2]).toEqual(
      browserService.screenshot.mock.calls[1][2]
    );
  });

  it('recaptures a blank frame without focusing or publishing the blank image', async () => {
    jest
      .mocked(isEffectivelyBlankProofImage)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const browserService = {
      ensureSessionForAgent: jest
        .fn()
        .mockResolvedValue({ windowId: 'browser-window', tabId: 123 }),
      screenshot: jest
        .fn()
        .mockResolvedValueOnce({ success: true, screenshotPath: '/tmp/blank.png' })
        .mockResolvedValueOnce({ success: true, screenshotPath: '/tmp/painted.png' }),
      toSessionAssetUri: jest.fn().mockReturnValue('asset://painted.png'),
      publishBrowserViewFrame: jest.fn().mockResolvedValue(undefined),
      isExtensionSession: jest.fn().mockReturnValue(true),
      resolveExtensionStreamWindowId: jest.fn().mockReturnValue('123'),
      getExtensionAppId: jest.fn().mockReturnValue('com.google.Chrome'),
      getExtensionStreamId: jest.fn().mockReturnValue('123'),
      getPageInfo: jest
        .fn()
        .mockResolvedValue({ url: 'https://console.aglit.app/', title: 'Aglit' }),
      getSession: jest.fn(),
    };
    const tool = new BrowserViewTool(
      browserService as any,
      {
        getSessionPath: jest.fn().mockReturnValue('/tmp/aglit-session'),
      } as any
    );

    const runResult = await (tool as any).executeWithBrowser(
      { action: 'view', windowId: 'browser-window', tabId: 123, agentId: 'agent-1' },
      { sessionId: 'session-1', agentId: 'agent-1' } as ToolExecutionContext
    );

    expect(runResult.result.isError).toBe(false);
    expect(browserService.screenshot).toHaveBeenCalledTimes(2);
    expect(browserService.screenshot).toHaveBeenNthCalledWith(
      2,
      'session-1',
      expect.stringContaining('/view-'),
      expect.objectContaining({ tabId: 123, allowFocus: false })
    );
    expect(browserService.publishBrowserViewFrame).toHaveBeenCalledWith(
      expect.objectContaining({ screenshotPath: '/tmp/painted.png' })
    );
  });
});
