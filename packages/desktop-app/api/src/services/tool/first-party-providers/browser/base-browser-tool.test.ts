/// <reference types="jest" />
import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';

jest.mock('../../../live-stream/live-stream-controller-service', () => {
  class LiveStreamControllerService {}
  return { LiveStreamControllerService };
});

jest.mock('../../../core/desktop-automation-service', () => {
  class DesktopService {
    ensureDesktopStreamStarted = jest.fn();
  }
  return { DesktopService };
});

jest.mock('../../../core/window/window-management-service', () => ({
  getWindowById: jest.fn(),
  getAppIconBase64: jest.fn(),
}));

import { BrowserService } from '../../../core/browser/browser-automation-service';
import { DesktopService } from '../../../core/desktop-automation-service';
import { getAppIconBase64, getWindowById } from '../../../core/window/window-management-service';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import { ToolExecutionContext } from '../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from './base-browser-tool';

class TestBrowserTool extends BaseBrowserTool {
  get id(): string {
    return 'p1_browser_test';
  }

  get name(): string {
    return 'p1_browser_test';
  }

  get shortDescription(): string {
    return 'Test browser tool';
  }

  get categories(): string[] {
    return ['Browser'];
  }

  get providerId(): string {
    return 'system';
  }

  protected async executeWithBrowser(args: Record<string, any>): Promise<BrowserToolRunResult> {
    const result: CallToolResult = {
      content: [],
      isError: false,
      _meta: {
        action: 'navigate',
        windowId: args.windowId,
        appId: 'com.google.Chrome',
      },
    };

    return {
      result,
      sessionId: 'session-1',
      skipAutomaticCapture: true,
    };
  }
}

class TestSwitchTabTool extends BaseBrowserTool {
  get id(): string {
    return 'p1_browser_switch_tab';
  }

  get name(): string {
    return 'p1_browser_switch_tab';
  }

  get shortDescription(): string {
    return 'Test switch tab browser tool';
  }

  get categories(): string[] {
    return ['Browser'];
  }

  get providerId(): string {
    return 'system';
  }

  protected async executeWithBrowser(args: Record<string, any>): Promise<BrowserToolRunResult> {
    const result: CallToolResult = {
      content: [],
      isError: false,
      _meta: {
        action: 'switch_tab',
        windowId: args.windowId,
        url: 'https://example.com/path',
      },
    };

    return {
      result,
      sessionId: 'session-switch',
      skipAutomaticCapture: true,
    };
  }
}

class TestListTabsTool extends BaseBrowserTool {
  get id(): string {
    return 'p1_browser_list_tabs';
  }

  get name(): string {
    return 'p1_browser_list_tabs';
  }

  get shortDescription(): string {
    return 'Test list tabs browser tool';
  }

  get categories(): string[] {
    return ['Browser'];
  }

  get providerId(): string {
    return 'system';
  }

  protected async executeWithBrowser(_args: Record<string, any>): Promise<BrowserToolRunResult> {
    const result: CallToolResult = {
      content: [],
      isError: false,
      _meta: {
        action: 'list_tabs',
      },
    };

    return {
      result,
      sessionId: 'session-list',
      skipAutomaticCapture: true,
    };
  }
}

class TestListWindowsTool extends BaseBrowserTool {
  get id(): string {
    return 'p1_browser_list_windows';
  }

  get name(): string {
    return 'p1_browser_list_windows';
  }

  get shortDescription(): string {
    return 'Test list windows browser tool';
  }

  get categories(): string[] {
    return ['Browser'];
  }

  get providerId(): string {
    return 'system';
  }

  protected async executeWithBrowser(_args: Record<string, any>): Promise<BrowserToolRunResult> {
    const result: CallToolResult = {
      content: [],
      isError: false,
      _meta: {
        action: 'list_windows',
      },
    };

    return {
      result,
      sessionId: 'session-list-windows',
      skipAutomaticCapture: true,
    };
  }
}

describe('BaseBrowserTool extension stream metadata', () => {
  beforeEach(() => {
    (getWindowById as jest.Mock).mockReset();
    (getAppIconBase64 as jest.Mock).mockReset();
  });

  it('uses plain tab-id stream identity for extension sessions', async () => {
    const annotateStreamAction = jest.fn().mockResolvedValue(undefined);
    const getLatestVisualFrameForIdentity = jest.fn().mockResolvedValue({ frame: null });
    const ensureDesktopStreamStarted = jest.fn().mockResolvedValue(undefined);
    const resolveSpy = jest.spyOn(container, 'resolve').mockImplementation(token => {
      if (token === LiveStreamControllerService) {
        return {
          annotateStreamAction,
          getLatestVisualFrameForIdentity,
        } as unknown as LiveStreamControllerService;
      }
      if (token === DesktopService) {
        return { ensureDesktopStreamStarted } as unknown as DesktopService;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const browserService = {
      isExtensionSession: jest.fn(() => true),
      resolveExtensionStreamWindowId: jest.fn(() => '644907453'),
      getExtensionStreamId: jest.fn((windowId: string) => windowId),
      getExtensionAppId: jest.fn(() => 'com.google.Chrome'),
      getSession: jest.fn(() => undefined),
      toSharedPath: jest.fn(),
      triggerBackgroundCapture: jest.fn(),
      captureExtensionLiveFrameNow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BrowserService;

    const tool = new TestBrowserTool(browserService);
    const context = { id: 'sequence-execution', agentId: 'agent-1', sessionId: 'session-1' } as ToolExecutionContext;

    try {
      (getAppIconBase64 as jest.Mock).mockResolvedValue('chrome-icon-data');
      await tool.execute({ agentId: 'agent-1', windowId: '644907453', tabId: 644907453 }, context);

      expect(annotateStreamAction).toHaveBeenCalledTimes(1);
      const payload = annotateStreamAction.mock.calls[0]?.[0] as {
        streamId: string;
        toolResult: CallToolResult;
      };

      expect(payload.streamId).toBe('644907453');
      expect(payload.toolResult._meta?.executionId).toBe('sequence-execution');
      expect(payload.toolResult._meta?.streamId).toBe('644907453');
      expect(payload.toolResult._meta?.appId).toBe('com.google.Chrome');
      expect(payload.toolResult._meta?.appIcon).toBe('https://www.google.com/chrome/static/images/chrome-logo-m100.svg');
      expect(payload.toolResult._meta?.windowId).toBe('644907453');
      expect(payload.toolResult._meta?.tabId).toBe('644907453');
      expect(payload.toolResult.metadata?.appIcon).toBe('https://www.google.com/chrome/static/images/chrome-logo-m100.svg');
      expect(payload.toolResult.metadata?.tabId).toBe('644907453');
    } finally {
      resolveSpy.mockRestore();
    }
  });

  it('prefers tab-id stream identity when extension window id differs', async () => {
    const annotateStreamAction = jest.fn().mockResolvedValue(undefined);
    const getLatestVisualFrameForIdentity = jest.fn().mockResolvedValue({ frame: null });
    const ensureDesktopStreamStarted = jest.fn().mockResolvedValue(undefined);
    const resolveSpy = jest.spyOn(container, 'resolve').mockImplementation(token => {
      if (token === LiveStreamControllerService) {
        return {
          annotateStreamAction,
          getLatestVisualFrameForIdentity,
        } as unknown as LiveStreamControllerService;
      }
      if (token === DesktopService) {
        return { ensureDesktopStreamStarted } as unknown as DesktopService;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const browserService = {
      isExtensionSession: jest.fn(() => true),
      resolveExtensionStreamWindowId: jest.fn(() => '100'),
      getExtensionStreamId: jest.fn((windowId: string) => windowId),
      getExtensionAppId: jest.fn(() => 'com.google.Chrome'),
      getSession: jest.fn(() => undefined),
      toSharedPath: jest.fn(),
      triggerBackgroundCapture: jest.fn(),
      captureExtensionLiveFrameNow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BrowserService;

    const tool = new TestBrowserTool(browserService);
    const context = { agentId: 'agent-1', sessionId: 'session-1' } as ToolExecutionContext;

    try {
      (getAppIconBase64 as jest.Mock).mockResolvedValue('chrome-icon-data');
      await tool.execute(
        { agentId: 'agent-1', windowId: 'ext-session', tabId: 644907453 },
        context
      );

      expect(annotateStreamAction).toHaveBeenCalledTimes(1);
      const payload = annotateStreamAction.mock.calls[0]?.[0] as {
        streamId: string;
        toolResult: CallToolResult;
      };

      expect(payload.streamId).toBe('644907453');
      expect(payload.toolResult._meta?.streamId).toBe('644907453');
      expect(payload.toolResult._meta?.windowId).toBe('100');
      expect(payload.toolResult._meta?.tabId).toBe('644907453');
      expect(payload.toolResult.metadata?.streamId).toBe('644907453');
      expect(payload.toolResult.metadata?.windowId).toBe('100');
      expect(payload.toolResult.metadata?.tabId).toBe('644907453');
    } finally {
      resolveSpy.mockRestore();
    }
  });

  it('uses website favicon for tab-targeted website actions', async () => {
    const annotateStreamAction = jest.fn().mockResolvedValue(undefined);
    const getLatestVisualFrameForIdentity = jest.fn().mockResolvedValue({ frame: null });
    const ensureDesktopStreamStarted = jest.fn().mockResolvedValue(undefined);
    const resolveSpy = jest.spyOn(container, 'resolve').mockImplementation(token => {
      if (token === LiveStreamControllerService) {
        return {
          annotateStreamAction,
          getLatestVisualFrameForIdentity,
        } as unknown as LiveStreamControllerService;
      }
      if (token === DesktopService) {
        return { ensureDesktopStreamStarted } as unknown as DesktopService;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const browserService = {
      isExtensionSession: jest.fn(() => false),
      resolveExtensionStreamWindowId: jest.fn(),
      getExtensionStreamId: jest.fn(),
      getExtensionAppId: jest.fn(() => 'com.google.Chrome'),
      getSessionInfo: jest.fn(() => ({
        sessionId: 'session-switch',
        agentId: 'agent-2',
        windowId: 'default',
        isActive: true,
        browserType: 'chrome',
      })),
      getSession: jest.fn(() => undefined),
      toSharedPath: jest.fn(),
      triggerBackgroundCapture: jest.fn(),
      captureExtensionLiveFrameNow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BrowserService;

    const tool = new TestSwitchTabTool(browserService);
    const context = { agentId: 'agent-2', sessionId: 'session-switch' } as ToolExecutionContext;

    try {
      (getWindowById as jest.Mock).mockResolvedValue(undefined);
      (getAppIconBase64 as jest.Mock).mockResolvedValue('chrome-app-icon');

      await tool.execute({ agentId: 'agent-2', windowId: 'default', tabId: 101 }, context);

      expect(annotateStreamAction).toHaveBeenCalledTimes(1);
      const payload = annotateStreamAction.mock.calls[0]?.[0] as {
        toolResult: CallToolResult;
      };
      const meta = payload.toolResult._meta as Record<string, unknown>;
      const metadata = payload.toolResult.metadata as Record<string, unknown>;

      expect(metadata.appId).toBe('com.google.Chrome');
      expect(meta.appIcon).toBe('https://www.google.com/chrome/static/images/chrome-logo-m100.svg');
      expect(metadata.appIcon).toBe('https://www.google.com/chrome/static/images/chrome-logo-m100.svg');
      expect(metadata.displayName).toBe('Example');
      expect(metadata.actionLabel).toBe('Switch Tab in Example');
    } finally {
      resolveSpy.mockRestore();
    }
  });

  it('does not annotate or start browser stream without tabId', async () => {
    const annotateStreamAction = jest.fn().mockResolvedValue(undefined);
    const getLatestVisualFrameForIdentity = jest.fn().mockResolvedValue({ frame: null });
    const ensureDesktopStreamStarted = jest.fn().mockResolvedValue(undefined);
    const resolveSpy = jest.spyOn(container, 'resolve').mockImplementation(token => {
      if (token === LiveStreamControllerService) {
        return {
          annotateStreamAction,
          getLatestVisualFrameForIdentity,
        } as unknown as LiveStreamControllerService;
      }
      if (token === DesktopService) {
        return { ensureDesktopStreamStarted } as unknown as DesktopService;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const browserService = {
      isExtensionSession: jest.fn(() => false),
      resolveExtensionStreamWindowId: jest.fn(),
      getExtensionStreamId: jest.fn(),
      getExtensionAppId: jest.fn(() => 'com.google.Chrome'),
      getSessionInfo: jest.fn(() => ({
        sessionId: 'session-switch',
        agentId: 'agent-2',
        windowId: 'default',
        isActive: true,
        browserType: 'chrome',
      })),
      getSession: jest.fn(() => undefined),
      toSharedPath: jest.fn(),
      triggerBackgroundCapture: jest.fn(),
      captureExtensionLiveFrameNow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BrowserService;

    const tool = new TestSwitchTabTool(browserService);
    const context = { agentId: 'agent-2', sessionId: 'session-switch' } as ToolExecutionContext;

    try {
      (getWindowById as jest.Mock).mockResolvedValue(undefined);
      (getAppIconBase64 as jest.Mock).mockResolvedValue('chrome-app-icon');

      await tool.execute({ agentId: 'agent-2', windowId: 'default' }, context);

      expect(annotateStreamAction).toHaveBeenCalledTimes(0);
      expect(ensureDesktopStreamStarted).toHaveBeenCalledTimes(0);
    } finally {
      resolveSpy.mockRestore();
    }
  });

  it('uses browser identity/icon for list_tabs even when windowId is unavailable', async () => {
    const annotateStreamAction = jest.fn().mockResolvedValue(undefined);
    const getLatestVisualFrameForIdentity = jest.fn().mockResolvedValue({ frame: null });
    const ensureDesktopStreamStarted = jest.fn().mockResolvedValue(undefined);
    const resolveSpy = jest.spyOn(container, 'resolve').mockImplementation(token => {
      if (token === LiveStreamControllerService) {
        return {
          annotateStreamAction,
          getLatestVisualFrameForIdentity,
        } as unknown as LiveStreamControllerService;
      }
      if (token === DesktopService) {
        return { ensureDesktopStreamStarted } as unknown as DesktopService;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const browserService = {
      isExtensionSession: jest.fn(() => false),
      resolveExtensionStreamWindowId: jest.fn(),
      getExtensionStreamId: jest.fn(),
      getExtensionAppId: jest.fn(() => 'com.google.Chrome'),
      getSessionInfo: jest.fn(() => ({
        sessionId: 'session-list',
        agentId: 'agent-3',
        isActive: true,
        browserType: 'chrome',
      })),
      getSession: jest.fn(() => undefined),
      toSharedPath: jest.fn(),
      triggerBackgroundCapture: jest.fn(),
      captureExtensionLiveFrameNow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BrowserService;

    const tool = new TestListTabsTool(browserService);
    const context = { agentId: 'agent-3', sessionId: 'session-list' } as ToolExecutionContext;

    try {
      (getAppIconBase64 as jest.Mock).mockResolvedValue(undefined);

      const result = await tool.execute({ agentId: 'agent-3' }, context);

      expect(annotateStreamAction).toHaveBeenCalledTimes(0);
      const meta = result._meta as Record<string, unknown>;
      const metadata = result.metadata as Record<string, unknown>;

      expect(metadata.appId).toBe('com.google.Chrome');
      expect(metadata.displayName).toBe('Browser');
      expect(metadata.actionLabel).toBe('List Tabs');
      expect(metadata.appIcon).toBe('https://www.google.com/chrome/static/images/chrome-logo-m100.svg');
    } finally {
      resolveSpy.mockRestore();
    }
  });

  it('uses browser-specific presentation for list_windows actions', async () => {
    const annotateStreamAction = jest.fn().mockResolvedValue(undefined);
    const getLatestVisualFrameForIdentity = jest.fn().mockResolvedValue({ frame: null });
    const ensureDesktopStreamStarted = jest.fn().mockResolvedValue(undefined);
    const resolveSpy = jest.spyOn(container, 'resolve').mockImplementation(token => {
      if (token === LiveStreamControllerService) {
        return {
          annotateStreamAction,
          getLatestVisualFrameForIdentity,
        } as unknown as LiveStreamControllerService;
      }
      if (token === DesktopService) {
        return { ensureDesktopStreamStarted } as unknown as DesktopService;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const browserService = {
      isExtensionSession: jest.fn(() => false),
      resolveExtensionStreamWindowId: jest.fn(),
      getExtensionStreamId: jest.fn(),
      getExtensionAppId: jest.fn(() => 'com.google.Chrome'),
      getSessionInfo: jest.fn(() => ({
        sessionId: 'session-list-windows',
        agentId: 'agent-4',
        isActive: true,
        browserType: 'chrome',
      })),
      getSession: jest.fn(() => undefined),
      toSharedPath: jest.fn(),
      triggerBackgroundCapture: jest.fn(),
      captureExtensionLiveFrameNow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BrowserService;

    const tool = new TestListWindowsTool(browserService);
    const context = {
      agentId: 'agent-4',
      sessionId: 'session-list-windows',
    } as ToolExecutionContext;

    try {
      (getAppIconBase64 as jest.Mock).mockResolvedValue(undefined);

      const result = await tool.execute({ agentId: 'agent-4' }, context);

      expect(annotateStreamAction).toHaveBeenCalledTimes(0);
      const metadata = result.metadata as Record<string, unknown>;

      expect(metadata.displayName).toBe('Chrome');
      expect(metadata.actionLabel).toBe('List Browser Windows');
      expect(metadata.appIcon).toBe('https://www.google.com/chrome/static/images/chrome-logo-m100.svg');
    } finally {
      resolveSpy.mockRestore();
    }
  });
});
