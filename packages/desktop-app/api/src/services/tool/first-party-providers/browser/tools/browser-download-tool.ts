import { inject, singleton } from 'tsyringe';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';
import { BrowserDownloadManager } from '../browser-download-manager';

@singleton()
export class BrowserDownloadTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService,
    @inject(BrowserDownloadManager) private downloadManager: BrowserDownloadManager
  ) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_download_file';
  }

  get name(): string {
    return 'p1_browser_download_file';
  }

  get displayName(): string {
    return 'Download File';
  }

  get description(): string {
    return 'Navigates to a given URL in the browser to start a file download. The file will be saved to ~/Downloads. Use p1_browser_check_download_progress with the returned stream ID to monitor status.';
  }

  get shortDescription(): string {
    return 'Download file via browser';
  }

  get categories(): string[] {
    return ['Browser', 'Download', 'Network'];
  }

  get providerId(): string {
    return 'browser';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        url: {
          type: 'string',
          description: 'HTTP or HTTPS URL to download.',
        },
        file_name: {
          type: 'string',
          description:
            'Optional filename hint. The browser may use a different name based on the server response.',
        },
        windowId: {
          type: 'string',
          description: 'Optional browser session identifier to reuse an existing browser.',
        },
        sessionId: {
          type: 'string',
          description: 'Optional session to target; defaults to the active session.',
        },
        reason: {
          type: 'string',
          description: 'Reason for the download (used for logging/annotations).',
        },
        x_aglit_ai_tool_reason: {
          type: 'string',
          description: 'Structured reason override (preferred).',
        },
      },
      required: ['url'],
    };
  }

  validateArgs(args: any): void {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.url !== 'string' || !args.url.trim()) {
      throw new Error('url is required and must be a non-empty string.');
    }
    const normalized = args.url.trim();
    if (!/^https?:\/\//i.test(normalized)) {
      throw new Error('url must start with http:// or https://');
    }
    if (args.file_name && typeof args.file_name !== 'string') {
      throw new Error('file_name must be a string when provided.');
    }
  }

  protected async executeWithBrowser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    this.validateArgs(args);
    const { agentId, windowId, session } = this.resolveSession(args, context, { required: true });
    const sessionId = session?.sessionId ?? context?.sessionId;
    if (!sessionId) {
      throw new Error('Browser download requires a session context.');
    }

    const downloadReason = extractReasonFromArgs(args);

    // Determine browser type from session info
    const sessionInfo = this.browserService.getSessionInfo(sessionId);
    const browserType = (sessionInfo?.browserType as 'chrome' | 'safari' | 'edge' | 'firefox') || 'chrome';

    // Register the download for tracking
    const { streamId, expectedFileName } = this.downloadManager.registerDownload({
      url: args.url,
      fileName: args.file_name,
      agentId,
      sessionId,
      browserType,
      windowId,
    });

    // For OSA (native browser) sessions, trigger via AppleScript
    if (this.browserService.isOSASession(sessionId, agentId, windowId)) {
      try {
        await this.browserService.triggerDesktopDownload(sessionId, args.url, { newTab: true });

        return {
          result: {
            content: [
              {
                type: 'text',
                text: `✅ Download started in browser. Expected file: ${expectedFileName}\n\nStream ID: ${streamId}\n\nThe file will be saved to ~/Downloads. Use p1_browser_check_download_progress with this stream ID to check progress.`,
              },
            ],
            isError: false,
            _meta: {
              sessionId,
              windowId,
              agentId,
              action: 'browser_download',
              streamId,
              expectedFileName,
              reason: downloadReason,
              url: args.url,
              browserType,
            },
          },
          sessionId,
          skipAutomaticCapture: true,
        };
      } catch (error) {
        // Remove the tracking entry on failure
        this.downloadManager.removeDownload(streamId);

        const errorMessage = error instanceof Error ? error.message : String(error);
        return {
          result: {
            content: [
              {
                type: 'text',
                text: `❌ Failed to trigger download in browser: ${errorMessage}`,
              },
            ],
            isError: true,
            _meta: {
              sessionId,
              windowId,
              agentId,
              action: 'browser_download',
              url: args.url,
              reason: downloadReason,
            },
          },
          sessionId,
          skipAutomaticCapture: true,
        };
      }
    }

    // For Playwright sessions, also trigger via navigation (simplified approach)
    const page = session?.page;
    if (!page) {
      this.downloadManager.removeDownload(streamId);
      throw new Error('Browser page is not available. Open a page before attempting to download.');
    }

    try {
      // Navigate to the URL - Playwright will handle the download
      await page.goto(args.url, { timeout: 60000, waitUntil: 'domcontentloaded' }).catch(() => {
        // Navigation may fail if it's a direct download, which is fine
      });

      return {
        result: {
          content: [
            {
              type: 'text',
              text: `✅ Download started in browser. Expected file: ${expectedFileName}\n\nStream ID: ${streamId}\n\nThe file will be saved to ~/Downloads. Use p1_browser_check_download_progress with this stream ID to check progress.`,
            },
          ],
          isError: false,
          _meta: {
            sessionId,
            windowId,
            agentId,
            action: 'browser_download',
            streamId,
            expectedFileName,
            reason: downloadReason,
            url: args.url,
            browserType,
          },
        },
        sessionId,
        skipAutomaticCapture: true,
      };
    } catch (error) {
      this.downloadManager.removeDownload(streamId);
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        result: {
          content: [{ type: 'text', text: `❌ ${errorMessage}` }],
          isError: true,
          _meta: {
            sessionId,
            windowId,
            agentId,
            action: 'browser_download',
            url: args.url,
            reason: downloadReason,
          },
        },
        sessionId,
        skipAutomaticCapture: true,
      };
    }
  }
}
