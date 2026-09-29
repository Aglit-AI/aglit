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
import { prepareImageAttachment } from '../../common/capture-analysis-helper';
import { isEffectivelyBlankProofImage } from '../../../proof-image-quality';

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
  const trimmed = windowId.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const isLikelyImageUrl = (value?: string | null): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed.toLowerCase().startsWith('data:image/')) {
    return true;
  }
  return /\.(png|jpe?g|webp|gif|bmp|svg|heic|heif|avif)(?:$|[?#])/i.test(trimmed);
};

const PROVIDERS_WITH_VIEW_IMAGE_TOOL = new Set(['codex']);
// Exclude Gemini and Grok: both prefer native read_file on the local screenshot path
// rather than sending base64 image blobs in tool results.
const PROVIDERS_SUPPORTING_TOOL_RESULT_IMAGES = new Set(['claude', 'qwen']);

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
      tabId: this.getTabId(args),
      browserProfileId: args?.browserProfileId,
      suppressControlIndicator:
        context?.suppressControlIndicator === true || context?.isRemoteSession === true,
    });
    const resolvedWindowId = ensured.windowId ?? windowId;
    const resolvedTabId = this.getTabId(args) ?? ensured.tabId;

    const sanitizedWindowId = sanitizeWindowIdForPath(resolvedWindowId);
    const sessionPath = this.sessionManager.getSessionPath(agentId, sessionId);
    const screenshotsDir = path.join(sessionPath, 'browsers', sanitizedWindowId, 'screenshots');
    await fs.promises.mkdir(screenshotsDir, { recursive: true });
    const captureDeadline = Date.now() + 5000;
    const capture = () =>
      this.browserService.screenshot(
        sessionId,
        path.join(screenshotsDir, `view-${Date.now()}.png`),
        { format: 'png', allowFocus: false, tabId: resolvedTabId }
      );
    let screenshot = await capture();
    // A view is read-only. A native-host roundtrip can time out even though the
    // extension and tab are still healthy; retry this explicit capture once on
    // the same tab. Do not retry clicks or background action captures here.
    if (!screenshot.success && /Native messaging timeout/i.test(screenshot.error || '')) {
      screenshot = await capture();
    }
    let blankCapture = false;
    while (screenshot.success && screenshot.screenshotPath) {
      blankCapture = await isEffectivelyBlankProofImage(screenshot.screenshotPath);
      if (!blankCapture || Date.now() >= captureDeadline) {
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 400));
      screenshot = await this.browserService.screenshot(
        sessionId,
        path.join(screenshotsDir, `view-${Date.now()}.png`),
        { format: 'png', allowFocus: false, tabId: resolvedTabId }
      );
    }

    if (!screenshot.success || !screenshot.screenshotPath || blankCapture) {
      const errorMessage =
        !screenshot.success || !screenshot.screenshotPath
          ? screenshot.error || 'Failed to capture browser screenshot.'
          : 'The target tab remained visually blank after capture retries.';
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
      this.browserService.toSessionAssetUri(screenshot.screenshotPath) ?? screenshot.screenshotPath;

    const isExtensionSession = this.browserService.isExtensionSession(
      sessionId,
      agentId,
      resolvedWindowId
    );

    const normalizedWindowId = normalizeExtensionWindowId(resolvedWindowId) ?? resolvedWindowId;
    const extensionStreamWindowId = isExtensionSession
      ? this.browserService.resolveExtensionStreamWindowId(
          sessionId,
          normalizedWindowId,
          resolvedTabId
        )
      : undefined;
    const metadataWindowId = extensionStreamWindowId ?? normalizedWindowId;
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
      ? extensionStreamWindowId
        ? this.browserService.getExtensionStreamId(resolvedTabId ?? extensionStreamWindowId)
        : undefined
      : resolvedWindowId;

    const isUserInitiated = args?.__userInitiated === true;
    const provider = context?.provider ?? null;
    const providerHasViewImageTool = provider
      ? PROVIDERS_WITH_VIEW_IMAGE_TOOL.has(provider)
      : false;
    const shouldInlineImageForAssistant =
      !isUserInitiated &&
      Boolean(provider) &&
      !providerHasViewImageTool &&
      PROVIDERS_SUPPORTING_TOOL_RESULT_IMAGES.has(provider as any);

    let inlineImageContent: {
      type: 'image';
      data: string;
      mimeType: string;
      _meta?: Record<string, unknown>;
    } | null = null;

    if (shouldInlineImageForAssistant) {
      try {
        const prepared = await prepareImageAttachment(screenshot.screenshotPath);
        inlineImageContent = {
          type: 'image',
          data: prepared.base64,
          mimeType: prepared.mimeType,
          _meta: {
            audience: ['assistant'],
            source: 'p1_browser_view',
            screenshotPath: screenshot.screenshotPath,
          },
        };
      } catch (error) {
        console.warn('[BrowserViewTool] Failed to inline image content:', error);
      }
    }

    const sessionRelativeScreenshotPath =
      sessionPath && screenshot.screenshotPath.startsWith(sessionPath)
        ? './' + path.relative(sessionPath, screenshot.screenshotPath)
        : screenshot.screenshotPath;

    const pageInfo = await this.browserService.getPageInfo(sessionId).catch(() => null);
    const currentPageUrl =
      (typeof pageInfo?.url === 'string' && pageInfo.url.trim().length > 0
        ? pageInfo.url.trim()
        : this.browserService.getSession(sessionId)?.page?.url()?.trim()) ?? '';
    const currentPageTitle =
      typeof pageInfo?.title === 'string' && pageInfo.title.trim().length > 0
        ? pageInfo.title.trim()
        : undefined;

    await this.browserService.publishBrowserViewFrame({
      sessionId,
      agentId,
      windowId: metadataWindowId,
      tabId: resolvedTabId,
      screenshotPath: screenshot.screenshotPath,
      pageUrl: currentPageUrl,
      pageTitle: currentPageTitle,
    });

    const guidanceLines: string[] = ['🖼️ Captured browser view.'];
    guidanceLines.push(`Proof imageAssetUri: ${sharedScreenshotPath}`);
    // Provide a local path so vision-capable providers with native file tools (Gemini/Grok read_file)
    // can load the image without base64.
    guidanceLines.push(`Local screenshot path: ${sessionRelativeScreenshotPath}`);

    const previewImageUrl = isLikelyImageUrl(currentPageUrl) ? currentPageUrl : undefined;
    if (previewImageUrl) {
      guidanceLines.push(`Page image preview: ${previewImageUrl}`);
    }

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: guidanceLines.join('\n'),
        },
        ...(inlineImageContent ? [inlineImageContent] : []),
        {
          type: 'resource_link',
          name: 'Browser view',
          uri: sharedScreenshotPath,
          description: 'Browser view screenshot',
          _meta: {
            'x-type-subtype': 'image',
            sessionAssetUri: sharedScreenshotPath,
            imageAssetUri: sharedScreenshotPath,
            appId,
            windowId: metadataWindowId,
            streamId,
          },
        },
        ...(previewImageUrl
          ? [
              {
                type: 'resource_link' as const,
                name: 'Page image preview',
                uri: previewImageUrl,
                description: 'Image currently displayed in the active browser tab',
                _meta: {
                  'x-type-subtype': 'image',
                  appId,
                  windowId: metadataWindowId,
                  streamId,
                  preview: true,
                },
              },
            ]
          : []),
      ],
      isError: false,
      _meta: {
        action: 'view',
        agentId,
        windowId: metadataWindowId,
        tabId: resolvedTabId,
        ...(currentPageUrl ? { url: currentPageUrl, currentUrl: currentPageUrl } : {}),
        ...(currentPageTitle ? { title: currentPageTitle, tabTitle: currentPageTitle } : {}),
        appId,
        streamId,
        screenshotPath: sharedScreenshotPath,
        sessionAssetUri: sharedScreenshotPath,
        imageAssetUri: sharedScreenshotPath,
        thumbnailPath: previewImageUrl ?? sharedScreenshotPath,
        ...(previewImageUrl ? { previewImageUrl } : {}),
        localScreenshotPath: screenshot.screenshotPath,
        sessionRelativeScreenshotPath,
      },
    };

    return {
      result,
      sessionId,
      captureUrl: undefined,
      skipAutomaticCapture: true,
    };
  }
}
