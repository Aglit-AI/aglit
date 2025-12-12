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
    const MAX_INLINE_BYTES = 25 * 1024 * 1024; // 25 MB safeguard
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

    const inlineAllowed = process.env.AGLIT_ENABLE_INLINE_OSA_DOWNLOAD !== '0';
    const shouldTryInline = inlineAllowed && (!probedSize || probedSize <= MAX_INLINE_BYTES);

    // For OSA (native browser) sessions, trigger via AppleScript
    if (this.browserService.isOSASession(sessionId, agentId, windowId)) {
      let inlineDownloadResult: { filePath: string; fileName: string; size: number } | null = null;
      try {
        await this.browserService.triggerDesktopDownload(sessionId, args.url, { newTab: true });

        // Default to filesystem polling; inline fetch is opt-in only (too fragile for larger files)
        if (shouldTryInline) {
          inlineDownloadResult = await this.tryInlineBrowserDownload(
            windowId,
            streamId,
            args.url,
            expectedFileName
          );
        }

        if (inlineDownloadResult) {
          this.downloadManager.finalizeSessionDownload(
            streamId,
            inlineDownloadResult.filePath,
            inlineDownloadResult.size,
            inlineDownloadResult.fileName
          );
        }

        const completionText = inlineDownloadResult
          ? `✅ Download saved to session folder: ${inlineDownloadResult.fileName}\n\nPath: ${inlineDownloadResult.filePath}\n\nStream ID: ${streamId}\n\nThe file is immediately available.`
          : `✅ Download started in browser. Expected file: ${expectedFileName}\n\nStream ID: ${streamId}\n\nThe file will be saved to this session's downloads folder. Use p1_browser_check_download_progress with this stream ID to check progress.`;

        return {
          result: {
            content: [
              {
                type: 'text',
                text: completionText,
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
              filePath: inlineDownloadResult?.filePath,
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
      const savedFile = await this.processPlaywrightDownload(
        page,
        args.url,
        streamId,
        expectedFileName
      );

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
              text: `✅ Download started in browser. Expected file: ${savedFile.fileName}\n\nStream ID: ${streamId}\n\nThe file will be saved to this session's downloads folder. Use p1_browser_check_download_progress with this stream ID to check progress.`,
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

  private async tryInlineBrowserDownload(
    windowId: string,
    streamId: string,
    url: string,
    expectedFileName: string
  ): Promise<{ filePath: string; fileName: string; size: number } | null> {
    try {
      const MAX_INLINE_BYTES = 25 * 1024 * 1024; // 25 MB safeguard
      const script = `
        (async () => {
          try {
            const response = await fetch(${JSON.stringify(url)}, { credentials: 'include' });
            const buffer = await response.arrayBuffer();
            if (buffer.byteLength > ${MAX_INLINE_BYTES}) {
              return {
                ok: false,
                error: 'INLINE_DOWNLOAD_TOO_LARGE',
                size: buffer.byteLength,
                status: response.status,
                statusText: response.statusText
              };
            }
            const headers = {};
            for (const [key, value] of response.headers.entries()) {
              headers[key.toLowerCase()] = value;
            }
            const bytes = new Uint8Array(buffer);
            const chunkSize = 0x8000;
            let binary = '';
            for (let offset = 0; offset < bytes.length; offset += chunkSize) {
              const chunk = bytes.subarray(offset, offset + chunkSize);
              binary += String.fromCharCode.apply(null, chunk);
            }
            const base64 = btoa(binary);
            return {
              ok: response.ok,
              base64,
              headers,
              status: response.status,
              statusText: response.statusText,
              finalUrl: response.url,
              size: buffer.byteLength
            };
          } catch (error) {
            return {
              ok: false,
              error: error?.message || 'INLINE_DOWNLOAD_FAILED'
            };
          }
        })();
      `;

      const jsResult = await this.browserService.executeJavaScript(windowId, script);
      if (!jsResult.success || !jsResult.returnValue) {
        return null;
      }

      const payload = jsResult.returnValue as {
        ok?: boolean;
        base64?: string;
        headers?: Record<string, string>;
        error?: string;
        status?: number;
        statusText?: string;
        finalUrl?: string;
        size?: number;
      };

      if (!payload.ok || !payload.base64) {
        if (payload?.error) {
          console.warn(
            '⚠️ [BrowserDownloadTool] Inline OSA download payload error:',
            payload.error,
            payload.status,
            payload.statusText
          );
        }
        return null;
      }

      const resolvedFileName =
        this.deriveFileNameFromHeadersAndUrl(
          payload.headers ?? {},
          payload.finalUrl ?? url,
          expectedFileName
        ) || expectedFileName;

      const sessionPath = this.downloadManager.prepareSessionFilePath(streamId, resolvedFileName);
      const buffer = Buffer.from(payload.base64, 'base64');
      await fs.promises.mkdir(path.dirname(sessionPath), { recursive: true });
      await fs.promises.writeFile(sessionPath, buffer);

      return {
        filePath: sessionPath,
        fileName: path.basename(sessionPath),
        size: buffer.length,
      };
    } catch (error) {
      console.warn('⚠️ [BrowserDownloadTool] Inline OSA download failed:', error);
      return null;
    }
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
