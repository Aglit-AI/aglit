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
import { getAppIconBase64 } from '../../../core/window/window-management-service';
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

describe('BaseBrowserTool extension stream metadata', () => {
  it('namespaces streamId for extension sessions to avoid collisions', async () => {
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
      getExtensionStreamId: jest.fn((windowId: string) => `browser-tab:${windowId}`),
      getExtensionAppId: jest.fn(() => 'com.google.Chrome'),
      toSharedPath: jest.fn(),
      triggerBackgroundCapture: jest.fn(),
      captureExtensionLiveFrameNow: jest.fn().mockResolvedValue(undefined),
    } as unknown as BrowserService;

    const tool = new TestBrowserTool(browserService);
    const context = { agentId: 'agent-1', sessionId: 'session-1' } as ToolExecutionContext;

    try {
      (getAppIconBase64 as jest.Mock).mockResolvedValue('chrome-icon-data');
      await tool.execute({ agentId: 'agent-1', windowId: 'browser-tab:644907453' }, context);

      expect(browserService.triggerBackgroundCapture).toHaveBeenCalledTimes(1);
      expect(browserService.triggerBackgroundCapture).toHaveBeenCalledWith(
        'session-1',
        undefined,
        'TestBrowserTool',
        'agent-1',
        'browser-tab:644907453'
      );
      expect(annotateStreamAction).toHaveBeenCalledTimes(1);
      const payload = annotateStreamAction.mock.calls[0]?.[0] as {
        streamId: string;
        toolResult: CallToolResult;
      };

      expect(browserService.resolveExtensionStreamWindowId).toHaveBeenCalledWith(
        'session-1',
        '644907453'
      );
      expect(browserService.getExtensionStreamId).toHaveBeenCalledWith('644907453');
      expect(payload.streamId).toBe('browser-tab:644907453');
      expect(payload.toolResult._meta?.streamId).toBe('browser-tab:644907453');
      expect(payload.toolResult._meta?.appId).toBe('com.google.Chrome');
      expect(payload.toolResult._meta?.appIcon).toBe('chrome-icon-data');
      expect(payload.toolResult._meta?.windowId).toBe('644907453');
      expect(payload.toolResult.metadata?.appIcon).toBe('chrome-icon-data');
    } finally {
      resolveSpy.mockRestore();
    }
  });
});
