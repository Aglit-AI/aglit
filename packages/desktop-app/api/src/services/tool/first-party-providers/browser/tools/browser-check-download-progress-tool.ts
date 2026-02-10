import { inject, singleton } from 'tsyringe';
import * as path from 'path';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ChromeExtensionService } from '../../../../core/browser/chrome-extension-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserDownloadManager, formatFileSize } from '../browser-download-manager';

@singleton()
export class BrowserCheckDownloadProgressTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService,
    @inject(BrowserDownloadManager) private downloadManager: BrowserDownloadManager,
    @inject(ChromeExtensionService) private extensionService: ChromeExtensionService
  ) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_check_download_progress';
  }

  get name(): string {
    return 'p1_browser_check_download_progress';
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

    const existingState = this.downloadManager.getDownloadState(streamId);

    if (
      existingState?.downloadId &&
      (existingState.browserType === 'chrome' || existingState.browserType === 'edge')
    ) {
      const progress = await this.extensionService.getDownloadProgress(existingState.downloadId);
      if (progress.success) {
        // chrome.downloads returns an absolute filename; normalize so our filesystem probes work.
        const absoluteFileName =
          typeof progress.fileName === 'string' && progress.fileName.trim().length > 0
            ? progress.fileName.trim()
            : undefined;
        const normalizedBaseName = absoluteFileName ? path.basename(absoluteFileName) : undefined;
        const normalizedFilePath =
          absoluteFileName && path.isAbsolute(absoluteFileName) ? absoluteFileName : undefined;

        if (typeof progress.totalBytes === 'number' && progress.totalBytes > 0) {
          this.downloadManager.updateExpectedSize(streamId, progress.totalBytes, 'inline');
        }
        this.downloadManager.updateDownloadMetadata(streamId, {
          totalBytesDownloaded:
            typeof progress.bytesReceived === 'number' ? progress.bytesReceived : undefined,
          status:
            progress.state === 'complete'
              ? 'completed'
              : progress.state === 'interrupted'
                ? 'error'
                : 'running',
          fileName: normalizedBaseName || undefined,
          expectedFileName: normalizedBaseName || undefined,
          filePath: normalizedFilePath || undefined,
          error: progress.state === 'interrupted' ? progress.error : undefined,
        });
      }
    }

    // Check progress using filesystem-based tracking
    const state = this.downloadManager.checkDownloadProgress(streamId);

    if (!state) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: `❌ Download with stream ID "${streamId}" not found. Make sure you're using the stream ID returned by p1_browser with action "download_file".`,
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
        const speedText =
          typeof state.averageBytesPerSecond === 'number' && state.averageBytesPerSecond > 0
            ? `${formatFileSize(state.averageBytesPerSecond)}/s`
            : null;
        const etaText =
          state.totalBytesExpected > 0 &&
          state.averageBytesPerSecond &&
          state.averageBytesPerSecond > 0
            ? this.formatEta(
                (state.totalBytesExpected - state.totalBytesDownloaded) /
                  state.averageBytesPerSecond
              )
            : null;
        const speedLine =
          speedText && etaText
            ? `\nSpeed: ${speedText} (ETA ~${etaText})`
            : speedText
              ? `\nSpeed: ${speedText}`
              : '';
        message = `⏳ Download in progress: ${state.expectedFileName}\n\nProgress: ${progress} downloaded${speedLine}\nLocation: ${state.filePath}`;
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
          bytesPerSecond: state.averageBytesPerSecond,
        },
      },
      sessionId: context?.sessionId,
      skipAutomaticCapture: true,
    };
  }

  private formatEta(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 1) {
      return '<1s';
    }
    const rounded = Math.ceil(seconds);
    const mins = Math.floor(rounded / 60);
    const secs = rounded % 60;
    if (mins === 0) {
      return `${secs}s`;
    }
    if (mins < 60) {
      return `${mins}m ${secs}s`;
    }
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `${hours}h ${remMins}m`;
  }
}
