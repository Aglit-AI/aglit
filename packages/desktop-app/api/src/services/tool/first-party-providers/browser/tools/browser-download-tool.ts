import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';
import { BrowserDownloadManager } from '../browser-download-manager';

interface BrowserStreamDownloadArgs {
  url: string;
  file_name?: string;
  sessionId?: string;
  windowId?: string;
  reason?: string;
  x_aglit_ai_tool_reason?: string;
}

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

  get description(): string {
    return 'Navigates to a given URL in the active browser context to start a file download. This tool returns immediately with a stream ID. Use p1_browser_check_download_progress to monitor the status.';
  }

  get shortDescription(): string {
    return 'Download via browser session (async)';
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
          description: 'HTTP or HTTPS URL to navigate to and attempt to stream download.',
        },
        file_name: {
          type: 'string',
          description:
            'Optional filename to save as. If omitted, inferred from the URL or response headers.',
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
      throw new Error('Browser stream download requires a session context.');
    }

    const page = session?.page;
    const downloadReason = extractReasonFromArgs(args);

    // If this is a desktop (OSA) session, trigger the download in the existing window/tab
    if (this.browserService.isOSASession(sessionId, agentId, windowId)) {
      try {
        await this.browserService.triggerDesktopDownload(sessionId, args.url, { newTab: true });

        return {
          result: {
            content: [
              {
                type: 'text',
                text: `✅ Download started in native browser window ${windowId}. The browser will save the file to your system Downloads folder.\n\n⚠️ Note: Progress tracking (p1_browser_check_download_progress) is not available for native browser downloads. Check ~/Downloads or the browser's download manager to monitor progress.`,
              },
            ],
            isError: false,
            _meta: {
              sessionId,
              windowId,
              agentId,
              action: 'browser_stream_download',
              reason: downloadReason,
              url: args.url,
              nativeBrowser: true,
              progressTrackingAvailable: false,
            },
          },
          sessionId,
          skipAutomaticCapture: true,
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return {
          result: {
            content: [
              {
                type: 'text',
                text: `❌ Failed to trigger download in desktop browser: ${errorMessage}`,
              },
            ],
            isError: true,
            _meta: {
              sessionId,
              windowId,
              agentId,
              action: 'browser_stream_download',
              url: args.url,
              reason: downloadReason,
            },
          },
          sessionId,
          skipAutomaticCapture: true,
        };
      }
    }

    if (!page) {
      throw new Error('Browser page is not available. Open a page before attempting to download.');
    }

    try {
      const result = await this.downloadManager.startDownload({
        url: args.url,
        fileName: args.file_name,
        agentId,
        sessionId,
        windowId,
        reason: downloadReason,
        page,
      });

      return {
        result: {
          content: [
            {
              type: 'text',
              text: `✅ ${result.status}. Stream ID: ${result.streamId}. Saving to: ${result.filePath}. Use p1_browser_check_download_progress to check status.`,
            },
          ],
          isError: false,
          _meta: {
            sessionId,
            windowId,
            agentId,
            action: 'browser_stream_download',
            streamId: result.streamId,
            fileName: result.fileName,
            filePath: result.filePath,
            reason: downloadReason,
            url: args.url,
          },
        },
        sessionId,
        skipAutomaticCapture: true,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        result: {
          content: [{ type: 'text', text: `❌ ${errorMessage}` }],
          isError: true,
          _meta: {
            sessionId,
            windowId,
            agentId,
            action: 'browser_stream_download',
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
