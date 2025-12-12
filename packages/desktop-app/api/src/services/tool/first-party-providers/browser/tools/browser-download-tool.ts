import { inject, singleton } from 'tsyringe';
import * as fs from 'fs';
import * as path from 'path';
import * as http from 'http';
import * as https from 'https';
import type { APIResponse, Download as PlaywrightDownload, Page } from 'playwright';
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
    return 'Navigates to a given URL in the browser to start a file download. The file will be saved inside the active session folder (downloads/). Use p1_browser_check_download_progress with the returned stream ID to monitor status.';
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
          description: 'Required browser window id to reuse an existing browser.',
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
      required: ['url', 'windowId'],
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

    // Try to learn the expected size up front (HEAD); if available we can report progress %
    const probedSize = await this.probeContentLength(args.url);
    if (probedSize && probedSize > 0) {
      this.downloadManager.updateExpectedSize(streamId, probedSize, 'head');
    }

    // Prefer Playwright sessions; otherwise fall back to a direct HTTP download.
    const page = session?.page;

    try {
      const savedFile = page
        ? await this.processPlaywrightDownload(page, args.url, streamId, expectedFileName)
        : await this.downloadViaHttp(args.url, streamId, expectedFileName);

      if (!savedFile) {
        throw new Error('Browser did not produce a downloadable file.');
      }

      this.downloadManager.finalizeSessionDownload(
        streamId,
        savedFile.filePath,
        savedFile.size,
        savedFile.fileName
      );

      return {
        result: {
          content: [
            {
              type: 'text',
              text: `✅ Download started. Saved as ${savedFile.fileName}\n\nStream ID: ${streamId}\n\nThe file will be saved to this session's downloads folder. Use p1_browser_check_download_progress with this stream ID to check progress.`,
            },
          ],
          isError: false,
          _meta: {
            sessionId,
            windowId,
            agentId,
            action: 'browser_download',
            streamId,
            expectedFileName: savedFile.fileName,
            reason: downloadReason,
            url: args.url,
            browserType,
            filePath: savedFile.filePath,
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
  private async processPlaywrightDownload(
    page: Page,
    url: string,
    streamId: string,
    expectedFileName: string
  ): Promise<{ filePath: string; fileName: string; size: number } | null> {
    const downloadPromise = page.waitForEvent('download', { timeout: 45000 }).catch(() => null);
    let navigationError: Error | null = null;
    await page
      .goto(url, { timeout: 60000, waitUntil: 'domcontentloaded' })
      .catch(error => {
        navigationError = error instanceof Error ? error : new Error(String(error));
      });

    const download = await downloadPromise;
    if (download) {
      return await this.savePlaywrightDownload(streamId, download, expectedFileName);
    }

    return await this.fetchViaBrowserContext(page, url, streamId, expectedFileName, navigationError);
  }

  private async savePlaywrightDownload(
    streamId: string,
    download: PlaywrightDownload,
    expectedFileName: string
  ): Promise<{ filePath: string; fileName: string; size: number }> {
    const suggestedName = download.suggestedFilename() || expectedFileName;
    const sessionPath = this.downloadManager.prepareSessionFilePath(streamId, suggestedName);
    await download.saveAs(sessionPath);
    const stats = await fs.promises.stat(sessionPath);
    return {
      filePath: sessionPath,
      fileName: path.basename(sessionPath),
      size: stats.size,
    };
  }

  private async fetchViaBrowserContext(
    page: Page,
    url: string,
    streamId: string,
    expectedFileName: string,
    navigationError: Error | null
  ): Promise<{ filePath: string; fileName: string; size: number }> {
    const response = await page
      .context()
      .request.get(url, { timeout: 60000 })
      .catch(error => {
        if (navigationError) {
          throw navigationError;
        }
        throw error;
      });

    if (!response.ok()) {
      throw new Error(
        `HTTP ${response.status()} while downloading file${
          navigationError ? ` (${navigationError.message})` : ''
        }`
      );
    }

    const resolvedFileName = this.deriveFileNameFromResponse(response, expectedFileName);
    const sessionPath = this.downloadManager.prepareSessionFilePath(streamId, resolvedFileName);
    const buffer = await response.body();
    await fs.promises.mkdir(path.dirname(sessionPath), { recursive: true });
    await fs.promises.writeFile(sessionPath, buffer);
    return {
      filePath: sessionPath,
      fileName: path.basename(sessionPath),
      size: buffer.length,
    };
  }

  private async downloadViaHttp(
    url: string,
    streamId: string,
    expectedFileName: string,
    redirectDepth = 0
  ): Promise<{ filePath: string; fileName: string; size: number }> {
    if (redirectDepth > 3) {
      throw new Error('Too many redirects while downloading file.');
    }

    const client = url.startsWith('https') ? https : http;

    return await new Promise((resolve, reject) => {
      const request = client.get(url, response => {
        // Handle redirects
        if (
          response.statusCode &&
          response.statusCode >= 300 &&
          response.statusCode < 400 &&
          response.headers.location
        ) {
          const redirectUrl = new URL(response.headers.location, url).toString();
          response.resume(); // discard body
          this.downloadViaHttp(redirectUrl, streamId, expectedFileName, redirectDepth + 1)
            .then(resolve)
            .catch(reject);
          return;
        }

        if (!response.statusCode || response.statusCode >= 400) {
          reject(new Error(`HTTP ${response.statusCode ?? 'ERR'} while downloading file.`));
          return;
        }

        const resolvedFileName = this.deriveFileNameFromHeadersAndUrl(
          response.headers as Record<string, string>,
          url,
          expectedFileName
        );
        const sessionPath = this.downloadManager.prepareSessionFilePath(streamId, resolvedFileName);

        fs.promises
          .mkdir(path.dirname(sessionPath), { recursive: true })
          .then(() => {
            const writeStream = fs.createWriteStream(sessionPath);
            let bytesWritten = 0;

            response.on('data', chunk => {
              bytesWritten += chunk.length;
            });

            response.pipe(writeStream);

            writeStream.on('finish', () => {
              resolve({
                filePath: sessionPath,
                fileName: path.basename(sessionPath),
                size: bytesWritten,
              });
            });

            writeStream.on('error', error => {
              reject(error);
            });

            response.on('error', error => {
              reject(error);
            });
          })
          .catch(reject);
      });

      request.on('error', reject);
    });
  }

  private deriveFileNameFromResponse(response: APIResponse, fallback: string): string {
    const headers = response.headers();
    const disposition = headers['content-disposition'];
    if (disposition) {
      const match =
        disposition.match(/filename\*=UTF-8''([^;]+)/i) ?? disposition.match(/filename=\"?([^\";]+)\"?/i);
      if (match && match[1]) {
        try {
          return decodeURIComponent(match[1]);
        } catch {
          return match[1];
        }
      }
    }

    const urlPath = new URL(response.url()).pathname.split('/').filter(Boolean).pop();
    if (urlPath && urlPath.trim().length > 0) {
      return urlPath;
    }

    return fallback;
  }

  private deriveFileNameFromHeadersAndUrl(
    headers: Record<string, string>,
    url: string,
    fallback: string
  ): string {
    const disposition = headers['content-disposition'];
    if (disposition) {
      const match =
        disposition.match(/filename\*=UTF-8''([^;]+)/i) ?? disposition.match(/filename=\"?([^\";]+)\"?/i);
      if (match && match[1]) {
        try {
          return decodeURIComponent(match[1]);
        } catch {
          return match[1];
        }
      }
    }

    const urlPath = new URL(url).pathname.split('/').filter(Boolean).pop();
    if (urlPath && urlPath.trim().length > 0) {
      return urlPath;
    }

    return fallback;
  }

  private async probeContentLength(url: string): Promise<number | null> {
    try {
      const client = url.startsWith('https') ? https : http;
      return await new Promise(resolve => {
        const req = client.request(
          url,
          { method: 'HEAD', timeout: 8000 },
          res => {
            const header = res.headers['content-length'];
            const parsed = header ? Number(header) : NaN;
            resolve(Number.isFinite(parsed) && parsed > 0 ? parsed : null);
          }
        );
        req.on('error', () => resolve(null));
        req.on('timeout', () => {
          req.destroy();
          resolve(null);
        });
        req.end();
      });
    } catch {
      // Ignore HEAD failures; progress will fall back to size-only reporting
    }
    return null;
  }
}
