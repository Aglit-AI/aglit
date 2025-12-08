import { inject, singleton } from 'tsyringe';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserDownloadManager, formatFileSize } from '../browser-download-manager';

@singleton()
export class BrowserCheckDownloadProgressTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService,
    @inject(BrowserDownloadManager) private downloadManager: BrowserDownloadManager
  ) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_check_download_progress';
  }

  get name(): string {
    return 'p1_browser_check_download_progress';
  }

  get displayName(): string {
    return 'Check Download Progress';
  }

  get description(): string {
    return 'Checks the progress of a file download started by p1_browser_download_file. Monitors the ~/Downloads folder for the file.';
  }

  get shortDescription(): string {
    return 'Check download progress';
  }

  get categories(): string[] {
    return ['Browser', 'Download'];
  }

  get providerId(): string {
    return 'browser';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        streamId: {
          type: 'string',
          description: 'The stream ID returned by the p1_browser_download_file tool.',
        },
      },
      required: ['streamId'],
    };
  }

  validateArgs(args: any): void {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.streamId !== 'string' || !args.streamId.trim()) {
      throw new Error('streamId is required.');
    }
  }

  protected async executeWithBrowser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    this.validateArgs(args);
    const { streamId } = args;

    // Check progress using filesystem-based tracking
    const state = this.downloadManager.checkDownloadProgress(streamId);

    if (!state) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: `❌ Download with stream ID "${streamId}" not found. Make sure you're using the stream ID returned by p1_browser_download_file.`,
            },
          ],
          isError: true,
        },
        sessionId: context?.sessionId,
        skipAutomaticCapture: true,
      };
    }

    let message = '';
    let isError = false;

    switch (state.status) {
      case 'pending':
        message = `⏳ Download pending: ${state.expectedFileName}\n\nThe browser is starting the download. Check again in a few seconds.`;
        break;

      case 'running': {
        const progress =
          state.totalBytesExpected > 0
            ? `${Math.round((state.totalBytesDownloaded / state.totalBytesExpected) * 100)}%`
            : formatFileSize(state.totalBytesDownloaded);
        message = `⏳ Download in progress: ${state.expectedFileName}\n\nProgress: ${progress} downloaded\nLocation: ${state.filePath}`;
        break;
      }

      case 'completed':
        message = `✅ Download completed: ${state.fileName}\n\nSize: ${formatFileSize(state.totalBytesDownloaded)}\nLocation: ${state.filePath}`;
        break;

      case 'error':
        message = `❌ Download failed: ${state.expectedFileName}\n\nError: ${state.error || 'Unknown error'}`;
        isError = true;
        break;
    }

    return {
      result: {
        content: [{ type: 'text', text: message }],
        isError,
        _meta: {
          // Use windowId as streamId for proof matching (matches browser live stream)
          // Fall back to downloadStreamId if windowId not available (legacy downloads)
          windowId: state.windowId || state.streamId,
          streamId: state.windowId || state.streamId,
          downloadStreamId: state.streamId,
          status: state.status,
          fileName: state.fileName,
          filePath: state.filePath,
          bytesDownloaded: state.totalBytesDownloaded,
          bytesExpected: state.totalBytesExpected,
        },
      },
      sessionId: context?.sessionId,
      skipAutomaticCapture: true,
    };
  }
}
