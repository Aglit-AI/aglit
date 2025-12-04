import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserDownloadManager } from '../browser-download-manager';
import { formatFileSize } from '../../file/file-tool-service';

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

  get description(): string {
    return 'Checks the progress of an active or completed file download initiated by p1_browser_download_file.';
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
          description: 'The stream ID returned by the download tool.',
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
    let state = this.downloadManager.getDownloadState(streamId);

    // Recover state if the process restarted and in-memory tracking was lost
    if (!state) {
      state = this.downloadManager.recoverDownloadState(
        streamId,
        context?.agentId,
        context?.sessionId
      );
    }

    if (!state) {
      return {
        result: {
          content: [{ type: 'text', text: `❌ Download with stream ID "${streamId}" not found.` }],
          isError: true,
        },
        sessionId: context?.sessionId,
        skipAutomaticCapture: true,
      };
    }

    const percent =
      state.totalBytesExpected > 0
        ? Math.round((state.totalBytesDownloaded / state.totalBytesExpected) * 100)
        : 0;

    const progressStr =
      state.totalBytesExpected > 0
        ? `${percent}% (${formatFileSize(state.totalBytesDownloaded)} / ${formatFileSize(state.totalBytesExpected)})`
        : `${formatFileSize(state.totalBytesDownloaded)} downloaded`;

    let message = '';
    if (state.status === 'running') {
      message = `⏳ Download in progress: ${state.fileName}\nProgress: ${progressStr}`;
    } else if (state.status === 'completed') {
      message = `✅ Download completed: ${state.fileName}\nSize: ${formatFileSize(state.totalBytesDownloaded)}\nPath: ${state.filePath}`;
    } else {
      message = `❌ Download failed: ${state.fileName}\nError: ${state.error}`;
    }

    return {
      result: {
        content: [{ type: 'text', text: message }],
        isError: state.status === 'error',
        _meta: {
          streamId: state.streamId,
          status: state.status,
          progress: percent,
          fileName: state.fileName,
        },
      },
      sessionId: context?.sessionId,
      skipAutomaticCapture: true,
    };
  }
}
