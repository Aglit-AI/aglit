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

  get shortDescription(): string {
    return 'Download file via browser';
  }

  get categories(): string[] {
    return ['Browser', 'Download', 'Network'];
  }

  get providerId(): string {
    return 'browser';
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
    const agentId = this.resolveAgentId(args, context);
    const windowId = this.getBrowserId(args, context);

    const preferredSessionId =
      (typeof args.sessionId === 'string' && args.sessionId.trim().length > 0
        ? args.sessionId.trim()
        : undefined) ?? context?.sessionId;
    const resolvedSessionId = this.browserService.resolveSessionIdForAgent(
      agentId,
      preferredSessionId,
      windowId
    );

    const sessionId = resolvedSessionId ?? this.browserService.generateSessionId();
    const session = resolvedSessionId
      ? this.browserService.getSessionForAgent(agentId, resolvedSessionId, windowId)
      : this.browserService.getSessionForAgent(agentId, undefined, windowId);

    const downloadReason = extractReasonFromArgs(args);

    // Determine browser type from session info
    const sessionInfo = this.browserService.getSessionInfo(sessionId);
    const browserType =
      (sessionInfo?.browserType as 'chrome' | 'safari' | 'edge' | 'firefox') || 'chrome';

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

    const page = session?.page;

    try {
      const savedFile = page
        ? await this.processPlaywrightDownload(page, args.url, streamId, expectedFileName)
        : await this.downloadViaBrowserFetch(windowId, streamId, args.url, expectedFileName);

      if (!savedFile) {
        throw new Error(
          'Browser did not produce a downloadable file. No eligible browser context available for this windowId.'
        );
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
              text: `✅ Download started. Saved as ${savedFile.fileName}\n\nStream ID: ${streamId}\n\nThe file will be saved to this session's downloads folder. Use p1_browser_action with operation "check_download_progress" and this stream ID to check progress.`,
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

  /**
   * For OSA (native) sessions, run a synchronous XHR inside the browser so headers/cookies match the real page,
   * then write the file into the session downloads folder.
   *
   * Note: We use synchronous XMLHttpRequest instead of async fetch because AppleScript's
   * `do JavaScript` command is synchronous and cannot await Promises. Using async fetch
   * would return a Promise object that gets stringified to `{}`, causing "Unknown error".
   */
  private async downloadViaBrowserFetch(
    windowId: string,
    streamId: string,
    url: string,
    expectedFileName: string
  ): Promise<{ filePath: string; fileName: string; size: number } | null> {
    // Use synchronous XMLHttpRequest for OSA compatibility
    // We use overrideMimeType to read binary data as a string where each char code is the byte value
    const script = `
      (function() {
        try {
          var xhr = new XMLHttpRequest();
          xhr.open('GET', ${JSON.stringify(url)}, false);
          xhr.overrideMimeType('text/plain; charset=x-user-defined');
          xhr.withCredentials = true;
          xhr.send();

          if (xhr.status >= 200 && xhr.status < 300) {
            var rawData = xhr.responseText;
            var bytes = new Uint8Array(rawData.length);
            for (var i = 0; i < rawData.length; i++) {
              bytes[i] = rawData.charCodeAt(i) & 0xff;
            }

            var chunkSize = 0x8000;
            var binary = '';
            for (var offset = 0; offset < bytes.length; offset += chunkSize) {
              var chunk = bytes.subarray(offset, offset + chunkSize);
              binary += String.fromCharCode.apply(null, chunk);
            }
            var base64 = btoa(binary);

            var headers = {};
            var headerString = xhr.getAllResponseHeaders();
            if (headerString) {
              var headerPairs = headerString.trim().split('\\r\\n');
              for (var j = 0; j < headerPairs.length; j++) {
                var idx = headerPairs[j].indexOf(':');
                if (idx > 0) {
                  headers[headerPairs[j].slice(0, idx).toLowerCase().trim()] = headerPairs[j].slice(idx + 1).trim();
                }
              }
            }

            return {
              ok: true,
              base64: base64,
              headers: headers,
              status: xhr.status,
              statusText: xhr.statusText,
              finalUrl: xhr.responseURL || ${JSON.stringify(url)},
              size: bytes.length
            };
          } else {
            return {
              ok: false,
              status: xhr.status,
              statusText: xhr.statusText
            };
          }
        } catch (error) {
          return {
            ok: false,
            error: error && error.message ? error.message : String(error)
          };
        }
      })();
    `;

    const jsResult = await this.browserService.executeJavaScript(windowId, script);
    if (!jsResult.success) {
      throw new Error(jsResult.error || 'Browser JavaScript execution failed.');
    }
    if (!jsResult.returnValue) {
      throw new Error('Browser JavaScript did not return a download payload.');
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
      const details =
        payload?.error ||
        (typeof payload?.status === 'number'
          ? `HTTP ${payload.status}${payload.statusText ? ` (${payload.statusText})` : ''}`
          : 'Unknown error');
      throw new Error(`Browser fetch failed: ${details}`);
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
  }
  private async processPlaywrightDownload(
    page: Page,
    url: string,
    streamId: string,
    expectedFileName: string
  ): Promise<{ filePath: string; fileName: string; size: number } | null> {
    const downloadPromise = page.waitForEvent('download', { timeout: 45000 }).catch(() => null);
    let navigationError: Error | null = null;
    await page.goto(url, { timeout: 60000, waitUntil: 'domcontentloaded' }).catch(error => {
      navigationError = error instanceof Error ? error : new Error(String(error));
    });

    const download = await downloadPromise;
    if (download) {
      return await this.savePlaywrightDownload(streamId, download, expectedFileName);
    }

    return await this.fetchViaBrowserContext(
      page,
      url,
      streamId,
      expectedFileName,
      navigationError
    );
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
        disposition.match(/filename\*=UTF-8''([^;]+)/i) ??
        disposition.match(/filename=\"?([^\";]+)\"?/i);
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
        disposition.match(/filename\*=UTF-8''([^;]+)/i) ??
        disposition.match(/filename=\"?([^\";]+)\"?/i);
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
        const req = client.request(url, { method: 'HEAD', timeout: 8000 }, res => {
          const header = res.headers['content-length'];
          const parsed = header ? Number(header) : NaN;
          resolve(Number.isFinite(parsed) && parsed > 0 ? parsed : null);
        });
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
