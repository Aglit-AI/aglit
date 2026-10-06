/// <reference types="jest" />
import { container } from 'tsyringe';

jest.mock('../core/desktop-automation-service', () => {
  class DesktopService {
    getCaptureTarget = jest.fn();
    captureAppFrame = jest.fn();
    captureDesktopFrame = jest.fn();
    ensureDesktopStreamStarted = jest.fn();
  }
  return { DesktopService };
});

jest.mock('../core/window', () => {
  class WindowManagementService {
    resolveWindow = jest.fn();
  }
  return { WindowManagementService };
});

jest.mock('../live-stream/live-stream-controller-service', () => {
  class LiveStreamControllerService {
    getStreamState = jest.fn();
  }
  return { LiveStreamControllerService };
});

jest.mock('../agent/agent-management-service', () => {
  class AgentManagementService {
    getAgent = jest.fn();
  }
  return { AgentManagementService };
});

jest.mock('../profile/desktop-app-profile-service', () => {
  class DesktopAppProfileService {
    getAllowedAppIds = jest.fn();
  }
  return { DesktopAppProfileService };
});

jest.mock('../core/browser/browser-automation-service', () => {
  class BrowserService {
    isExtensionSession = jest.fn();
    resolveExtensionStreamWindowId = jest.fn(
      (_: string, windowId?: string, tabId?: string) => tabId ?? windowId
    );
    getExtensionStreamId = jest.fn((windowId: string) => windowId);
    getExtensionAppId = jest.fn(() => 'com.google.Chrome');
    captureExtensionLiveFrameNow = jest.fn().mockResolvedValue(undefined);
  }
  return { BrowserService };
});

import { ToolExecutionStreamingInterceptor } from './tool-execution-streaming-interceptor';
import { DesktopService } from '../core/desktop-automation-service';
import { WindowManagementService } from '../core/window';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import { AgentManagementService } from '../agent/agent-management-service';
import { DesktopAppProfileService } from '../profile/desktop-app-profile-service';
import { BrowserService } from '../core/browser/browser-automation-service';

describe('ToolExecutionStreamingInterceptor', () => {
  let interceptor: ToolExecutionStreamingInterceptor;
  let desktopService: DesktopService;
  let windowManager: WindowManagementService;
  let liveStreamController: LiveStreamControllerService;
  let agentManagementService: AgentManagementService;
  let desktopAppProfileService: DesktopAppProfileService;
  let browserService: BrowserService;

  beforeEach(() => {
    container.clearInstances();
    desktopService = {
      getCaptureTarget: jest.fn(),
      captureAppFrame: jest.fn(),
      captureDesktopFrame: jest.fn(),
      ensureDesktopStreamStarted: jest.fn(),
    } as unknown as DesktopService;
    windowManager = { resolveWindow: jest.fn() } as unknown as WindowManagementService;
    liveStreamController = { getStreamState: jest.fn() } as unknown as LiveStreamControllerService;
    agentManagementService = { getAgent: jest.fn() } as unknown as AgentManagementService;
    desktopAppProfileService = {
      getAllowedAppIds: jest.fn(),
    } as unknown as DesktopAppProfileService;
    browserService = {
      isExtensionSession: jest.fn(),
      resolveExtensionStreamWindowId: jest.fn(
        (_: string, windowId?: string, tabId?: string) => tabId ?? windowId
      ),
      getExtensionStreamId: jest.fn((windowId: string) => windowId),
      getExtensionAppId: jest.fn(() => 'com.google.Chrome'),
      captureExtensionLiveFrameNow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BrowserService;

    container.registerInstance(DesktopService, desktopService);
    container.registerInstance(WindowManagementService, windowManager);
    container.registerInstance(LiveStreamControllerService, liveStreamController);
    container.registerInstance(AgentManagementService, agentManagementService);
    container.registerInstance(DesktopAppProfileService, desktopAppProfileService);
    container.registerInstance(BrowserService, browserService);

    (agentManagementService.getAgent as jest.Mock).mockResolvedValue({
      securityConfig: { desktopAppProfileId: 'profile-1' },
    });
    (desktopAppProfileService.getAllowedAppIds as jest.Mock).mockResolvedValue(['*']);

    interceptor = new ToolExecutionStreamingInterceptor();
  });

  it('uses streamId for browser live frames', async () => {
    (browserService.isExtensionSession as jest.Mock).mockReturnValue(true);
    (liveStreamController.getStreamState as jest.Mock).mockReturnValue({
      '123': {
        frames: [{ type: 'visual', path: 'asset://frame.png', timestamp: 123 }],
      },
    });

    const result = await interceptor.onToolExecutionComplete(
      'p1_browser_click',
      {
        content: [],
        isError: false,
        _meta: {
          streamId: '123',
          appId: 'com.google.Chrome',
          windowId: '123',
          tabId: '123',
        },
      },
      { sessionId: 'session-1', agentId: 'agent-1', id: 'exec-1' }
    );

    const meta = (result as any)._meta ?? {};
    expect(meta.afterFrame?.streamId).toBe('123');
    expect(meta.afterFrame?.path).toBe('asset://frame.png');
    expect(desktopService.ensureDesktopStreamStarted).not.toHaveBeenCalled();
    expect(browserService.captureExtensionLiveFrameNow).toHaveBeenCalledTimes(1);
  });

  it('never captures a Mac application for an iPhone bundle or registered phone stream', async () => {
    const context = { id: 'phone-call', sessionId: 'chat', agentId: 'agent' };
    await interceptor.onBeforeToolExecution('p1_iphone', { action: 'tap', bundleId: 'ai.aglit.mobile' }, context);
    const result = { content: [], _meta: { appId: 'desktop', windowId: 'device:phone', registeredDeviceId: 'phone' } };
    expect(await interceptor.onToolExecutionComplete('p1_iphone', result, context)).toBe(result);
    expect(desktopService.captureAppFrame).not.toHaveBeenCalled();
    expect(desktopService.captureDesktopFrame).not.toHaveBeenCalled();
    expect(desktopService.ensureDesktopStreamStarted).not.toHaveBeenCalled();
    expect(windowManager.resolveWindow).not.toHaveBeenCalled();
  });

  it.each([
    'navigate',
    'list',
    'list_tabs',
    'list_windows',
    'list_history',
    'view',
    'query_dom',
    'execute_javascript',
    'view_logs',
    'view_assets',
  ])('does not reattach frame inventories to compact browser %s results', async action => {
    (browserService.isExtensionSession as jest.Mock).mockReturnValue(true);
    (liveStreamController.getStreamState as jest.Mock).mockReturnValue({
      '123': {
        frames: [{ type: 'visual', path: 'asset://frame.png', timestamp: 123 }],
      },
    });

    const result = await interceptor.onToolExecutionComplete(
      'p1_browser',
      {
        content: [
          { type: 'text', text: 'Compact result' },
          {
            type: 'resource_link',
            name: 'Browser proof',
            uri: '/session-assets/agent-1/session-1/frame.png',
          },
        ],
        isError: false,
        _meta: {
          action,
          streamId: '123',
          appId: 'com.google.Chrome',
          windowId: '100',
          tabId: '123',
          imageAssetUri: '/session-assets/agent-1/session-1/frame.png',
        },
      },
      { sessionId: 'session-1', agentId: 'agent-1', id: `exec-${action}` }
    );

    expect((result as any)._meta).toEqual(
      expect.objectContaining({
        action,
        imageAssetUri: '/session-assets/agent-1/session-1/frame.png',
      })
    );
    expect((result as any)._meta.beforeFrame).toBeUndefined();
    expect((result as any)._meta.afterFrame).toBeUndefined();
    expect((result as any)._meta.latestFrame).toBeUndefined();
  });

  it('forces a before capture for extension browser tools', async () => {
    (browserService.isExtensionSession as jest.Mock).mockReturnValue(true);
    (liveStreamController.getStreamState as jest.Mock).mockReturnValue({
      '123': {
        frames: [{ type: 'visual', path: 'asset://before.png', timestamp: 111 }],
      },
    });

    await interceptor.onBeforeToolExecution(
      'p1_browser_click',
      { windowId: '123', tabId: 123 },
      { sessionId: 'session-1', agentId: 'agent-1', id: 'exec-1' }
    );

    expect(browserService.captureExtensionLiveFrameNow).toHaveBeenCalledTimes(1);
  });

  it('resolves extension stream using tabId-only browser args', async () => {
    (browserService.isExtensionSession as jest.Mock).mockReturnValue(true);
    (browserService.resolveExtensionStreamWindowId as jest.Mock).mockReturnValue('100');
    (liveStreamController.getStreamState as jest.Mock).mockReturnValue({
      '789': {
        frames: [{ type: 'visual', path: 'asset://before-tab.png', timestamp: 222 }],
      },
    });

    await interceptor.onBeforeToolExecution(
      'p1_browser_click',
      { tabId: 789 },
      { sessionId: 'session-1', agentId: 'agent-1', id: 'exec-2' }
    );

    expect(browserService.resolveExtensionStreamWindowId).toHaveBeenCalledWith(
      'session-1',
      '789',
      '789'
    );
    expect(browserService.captureExtensionLiveFrameNow).toHaveBeenCalledWith(
      'session-1',
      'agent-1',
      '789',
      'ToolExecutionStreamingInterceptor',
      '789'
    );
  });

  it('extracts browser streaming target from result tabId when windowId is missing', () => {
    const target = (interceptor as any).extractStreamingTarget(
      'p1_browser_click',
      {
        content: [],
        isError: false,
        _meta: {
          appId: 'com.google.Chrome',
          tabId: 456,
        },
      },
      { sessionId: 'session-1', agentId: 'agent-1', id: 'exec-3' }
    ) as { appId?: string; windowId?: string; tabId?: string } | null;

    expect(target).toEqual(
      expect.objectContaining({
        appId: 'com.google.Chrome',
        windowId: '456',
        tabId: '456',
      })
    );
  });

  it('skips streaming for navigate results that look like download targets', async () => {
    const result = await interceptor.onToolExecutionComplete(
      'p1_browser_navigate',
      {
        content: [],
        isError: false,
        _meta: {
          action: 'navigate',
          appId: 'com.google.Chrome',
          windowId: '3480',
          title: '',
          url: 'https://dashboard.stripe.com/test/payments/download/file_abc123',
        },
      },
      { sessionId: 'session-1', agentId: 'agent-1', id: 'exec-2' }
    );

    expect(desktopService.ensureDesktopStreamStarted).not.toHaveBeenCalled();
    expect(windowManager.resolveWindow).not.toHaveBeenCalled();
    expect((result as any)._meta?.afterFrame).toBeUndefined();
  });

  it('skips browser stream extraction when navigate result has no tabId', async () => {
    (windowManager.resolveWindow as jest.Mock).mockResolvedValue({
      appId: 'com.google.Chrome',
      id: 1444,
      appName: 'Google Chrome',
      title: 'Untitled',
    });
    (liveStreamController.getStreamState as jest.Mock).mockReturnValue({});

    await interceptor.onToolExecutionComplete(
      'p1_browser_navigate',
      {
        content: [],
        isError: false,
        _meta: {
          action: 'navigate',
          appId: 'com.google.Chrome',
          windowId: '1444',
          title: 'Untitled',
          url: 'https://example.com/blank',
        },
      },
      { sessionId: 'session-1', agentId: 'agent-1', id: 'exec-3' }
    );

    expect(windowManager.resolveWindow).not.toHaveBeenCalled();
    expect(desktopService.ensureDesktopStreamStarted).not.toHaveBeenCalled();
    expect((interceptor as any).activeStreamKeys.has('1444')).toBe(false);
  });
});
