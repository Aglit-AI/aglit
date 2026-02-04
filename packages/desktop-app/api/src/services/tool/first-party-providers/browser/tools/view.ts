import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import * as fs from 'fs';
import * as path from 'path';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { getWindowById } from '../../../../core/window/window-management-service';
import {
  getBrowserBundleId,
  SupportedBrowserType,
} from '../../../../core/browser/desktop-automation-browser-provider';
import { SessionManager } from '../../../../core/session-manager';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

const SUPPORTED_BROWSER_TYPES: ReadonlySet<SupportedBrowserType> = new Set([
  'chrome',
  'safari',
  'firefox',
  'edge',
]);

const isSupportedBrowserType = (value: unknown): value is SupportedBrowserType =>
  typeof value === 'string' && SUPPORTED_BROWSER_TYPES.has(value as SupportedBrowserType);

const sanitizeWindowIdForPath = (windowId: string): string => {
  const trimmed = typeof windowId === 'string' ? windowId.trim() : '';
  return (trimmed || 'window').replace(/[\\/:*?"<>|]+/g, '_');
};

const normalizeExtensionWindowId = (windowId?: string): string | undefined => {
  if (!windowId) {
    return undefined;
  }
  return windowId.replace(/^browser-tab:/i, '').trim();
};

@singleton()
export class BrowserViewTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService,
    @inject('SessionManager') private sessionManager: SessionManager
  ) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_view';
  }

  get name(): string {
    return 'p1_browser_view';
  }

  get shortDescription(): string {
    return 'Capture a screenshot of the current browser tab';
  }

  get categories(): string[] {
    return ['Browser', 'View'];
  }

  get providerId(): string {
    return 'browser';
  }

  validateArgs(args: any): void {
    if (args?.tabId !== undefined && this.getTabId(args) === undefined) {
      throw new Error('tabId must be a number');
    }
    if (args?.tabIndex !== undefined) {
      if (
        typeof args.tabIndex !== 'number' ||
        args.tabIndex < 0 ||
        !Number.isInteger(args.tabIndex)
      ) {
        throw new Error('tabIndex must be a non-negative integer');
      }
    }
  }

  protected async executeWithBrowser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const agentId = this.resolveAgentId(args, context);
    const sessionId =
      (typeof args.sessionId === 'string' && args.sessionId.trim().length > 0
        ? args.sessionId.trim()
        : undefined) ?? context?.sessionId;
    const windowId = this.getBrowserTabOrWindowId(args, context);

    if (!sessionId) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'Browser view failed: sessionId is required.',
          },
        ],
        isError: true,
        _meta: {
          action: 'view',
          agentId,
          windowId,
        },
      };
      return { result, skipAutomaticCapture: true };
    }

    const ensured = await this.browserService.ensureSessionForAgent({
      sessionId,
      agentId,
      windowId,
      browserProfileId: args?.browserProfileId,
    });
    const resolvedWindowId = ensured.windowId ?? windowId;

    const sanitizedWindowId = sanitizeWindowIdForPath(resolvedWindowId);
    const sessionPath = this.sessionManager.getSessionPath(agentId, sessionId);
    const screenshotsDir = path.join(sessionPath, 'browsers', sanitizedWindowId, 'screenshots');
    await fs.promises.mkdir(screenshotsDir, { recursive: true });
    const screenshotPath = path.join(screenshotsDir, `view-${Date.now()}.png`);

    const screenshot = await this.browserService.screenshot(sessionId, screenshotPath, {
      format: 'png',
    });

    if (!screenshot.success || !screenshot.screenshotPath) {
      const errorMessage = screenshot.error || 'Failed to capture browser screenshot.';
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Browser view failed: ${errorMessage}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'view',
          agentId,
          windowId: resolvedWindowId,
        },
      };
      return { result, sessionId, skipAutomaticCapture: true };
    }

    const sharedScreenshotPath =
      this.browserService.toSharedPath(screenshot.screenshotPath) ?? screenshot.screenshotPath;

    const isExtensionSession = this.browserService.isExtensionSession(
      sessionId,
      agentId,
      resolvedWindowId
    );

    const normalizedWindowId = normalizeExtensionWindowId(resolvedWindowId) ?? resolvedWindowId;
    let appId: string | undefined;
    if (isExtensionSession) {
      appId = this.browserService.getExtensionAppId();
    } else {
      try {
        const windowInfo = await getWindowById(resolvedWindowId);
        appId = windowInfo?.appId ?? undefined;
      } catch {
        appId = undefined;
      }
      const browserType = isSupportedBrowserType(args.browserType) ? args.browserType : undefined;
      if (!appId && browserType) {
        appId = getBrowserBundleId(browserType);
      }
    }

    const streamId = isExtensionSession
      ? this.browserService.getExtensionStreamId(normalizedWindowId)
      : resolvedWindowId;

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `🖼️ Captured browser view.`,
        },
        {
          type: 'resource_link',
          name: 'Browser view',
          uri: sharedScreenshotPath,
          description: 'Browser view screenshot',
          _meta: {
            'x-type-subtype': 'image',
            sessionAssetUri: sharedScreenshotPath,
            appId,
            windowId: normalizedWindowId,
            streamId,
          },
        },
      ],
      isError: false,
      _meta: {
        action: 'view',
        agentId,
        windowId: normalizedWindowId,
        appId,
        streamId,
        screenshotPath: sharedScreenshotPath,
      },
    };

    return {
      result,
      sessionId,
      captureUrl: undefined,
    };
  }
}
