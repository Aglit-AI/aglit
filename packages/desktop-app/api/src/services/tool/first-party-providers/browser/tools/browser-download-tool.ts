import { inject, singleton } from 'tsyringe';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as http from 'http';
import * as https from 'https';
import type { APIResponse, Download as PlaywrightDownload, Page } from 'playwright';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ChromeExtensionService } from '../../../../core/browser/chrome-extension-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';
import { BrowserDownloadManager } from '../browser-download-manager';

const DATA_URL_REGEX = /^data:([^;,]+)?(;base64)?,(.*)$/i;
const MIME_EXTENSION_MAP: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'application/json': 'json',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/pdf': 'pdf',
};

function buildFileNameFromMime(mimeType?: string | null): string {
  const normalized = (mimeType || '').toLowerCase();
  const ext = MIME_EXTENSION_MAP[normalized] || 'bin';
  return `download.${ext}`;
}

function parseDataUrl(url: string): { mimeType: string | null; buffer: Buffer } | null {
  const match = DATA_URL_REGEX.exec(url);
  if (!match) {
    return null;
  }
  const mimeType = match[1] || null;
  const isBase64 = Boolean(match[2]);
  const dataPart = match[3] || '';
  try {
    const buffer = isBase64
      ? Buffer.from(dataPart, 'base64')
      : Buffer.from(decodeURIComponent(dataPart), 'utf8');
    return { mimeType, buffer };
  } catch {
    return null;
  }
}

@singleton()
export class BrowserDownloadTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService,
    @inject(BrowserDownloadManager) private downloadManager: BrowserDownloadManager,
    @inject(ChromeExtensionService) private extensionService: ChromeExtensionService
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
    if (
      !/^https?:\/\//i.test(normalized) &&
      !/^data:/i.test(normalized) &&
      !/^blob:/i.test(normalized)
    ) {
      throw new Error('url must start with http://, https://, data:, or blob:');
    }
    if (args.file_name && typeof args.file_name !== 'string') {
      throw new Error('file_name must be a string when provided.');
    }
    if (args.tabId !== undefined && this.getTabId(args) === undefined) {
      throw new Error('tabId must be a number');
    }
  }

  protected async executeWithBrowser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    this.validateArgs(args);
    const agentId = this.resolveAgentId(args, context);
    const windowId = this.getBrowserTabOrWindowId(args, context);
    const tabId = this.getTabId(args);
    const url = String(args.url ?? '').trim();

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
    const waitForCompletion = args.wait_for_completion === true;

    // Determine browser type from session info
    const sessionInfo = this.browserService.getSessionInfo(sessionId);
    const browserType =
      (sessionInfo?.browserType as 'chrome' | 'safari' | 'edge' | 'firefox') || 'chrome';

    const isDataUrl = /^data:/i.test(url);
    const isBlobUrl = /^blob:/i.test(url);

    if (isBlobUrl) {
      const resolvedTabId = tabId ?? (typeof windowId === 'string' ? Number(windowId) : undefined);
      const blobFetch = await this.browserService.executeJavaScript(
        windowId,
        `(() => {
        const blobUrl = ${JSON.stringify(url)};
        return fetch(blobUrl)
          .then(res => res.blob())
          .then(blob => new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error('Failed to read blob data'));
            reader.readAsDataURL(blob);
          }));
      })()`,
        { tabId: resolvedTabId }
      );
      if (!blobFetch.success || typeof blobFetch.returnValue !== 'string') {
        return {
          result: {
            content: [
              {
                type: 'text',
                text: `❌ Download failed: unable to resolve blob URL into data. ${blobFetch.error || ''}`.trim(),
              },
            ],
            isError: true,
            _meta: {
              sessionId,
              windowId,
              agentId,
              action: 'browser_download',
              reason: downloadReason,
              url,
              browserType,
              tabId: resolvedTabId,
            },
          },
          sessionId,
          skipAutomaticCapture: true,
        };
      }
      args.url = blobFetch.returnValue;
      return await this.executeWithBrowser(args, context);
    }

    if (isDataUrl) {
      const parsed = parseDataUrl(url);
      if (!parsed) {
        return {
          result: {
            content: [
              {
                type: 'text',
                text: '❌ Download failed: invalid data URL.',
              },
            ],
            isError: true,
            _meta: {
              sessionId,
              windowId,
              agentId,
              action: 'browser_download',
              reason: downloadReason,
              url,
              browserType,
              tabId,
            },
          },
          sessionId,
          skipAutomaticCapture: true,
        };
      }

      const fallbackFileName = buildFileNameFromMime(parsed.mimeType);
      const requestedFileName =
        typeof args.file_name === 'string' && args.file_name.trim().length > 0
          ? args.file_name.trim()
          : fallbackFileName;

      const { streamId, expectedFileName } = this.downloadManager.registerDownload({
        url,
        fileName: requestedFileName,
        agentId,
        sessionId,
        browserType,
        windowId,
      });

      const targetPath = this.downloadManager.prepareSessionFilePath(streamId, requestedFileName);
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, parsed.buffer);
      const finalized = this.downloadManager.finalizeSessionDownload(
        streamId,
        targetPath,
        parsed.buffer.length,
        expectedFileName
      );

      return {
        result: {
          content: [
            {
              type: 'text',
              text: `✅ Download saved to session folder: ${finalized.filePath}`,
            },
          ],
          isError: false,
          _meta: {
            sessionId,
            windowId,
            agentId,
            action: 'browser_download',
            streamId,
            expectedFileName: finalized.fileName,
            reason: downloadReason,
            url,
            browserType,
            tabId,
            filePath: finalized.filePath,
          },
        },
        sessionId,
        skipAutomaticCapture: true,
      };
    }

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
      let savedFile: { filePath: string; fileName: string; size: number } | null = null;

      // Try Chrome extension first for Chrome browsers
      if (browserType === 'chrome' && !page) {
        const extensionAvailable = await this.extensionService.isExtensionAvailable();
        if (extensionAvailable) {
          console.log(`[BrowserDownload] Using Chrome extension for download: ${args.url}`);
          if (waitForCompletion) {
            const extensionResult = await this.downloadViaExtension(
              streamId,
              args.url,
              expectedFileName
            );
            if (extensionResult) {
              savedFile = extensionResult;
            }
          } else {
            const extensionResult = await this.extensionService.requestDownload(
              args.url,
              expectedFileName,
              streamId
            );
            if (!extensionResult.success || !extensionResult.downloadId) {
              throw new Error(extensionResult.error || 'Extension download request failed');
            }
            this.downloadManager.attachDownloadId(streamId, extensionResult.downloadId);
            return {
              result: {
                content: [
                  {
                    type: 'text',
                    text: `✅ Download started. Stream ID: ${streamId}\n\nUse p1_browser with action "check_download_progress" and this stream ID to check progress.`,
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
                  tabId,
                },
              },
              sessionId,
              skipAutomaticCapture: true,
            };
          }
        }
      }

      if (!savedFile && page) {
        savedFile = await this.processPlaywrightDownload(
          page,
          args.url,
          streamId,
          expectedFileName
        );
      } else if (!savedFile) {
        // Try browser fetch first (preserves cookies/auth), fall back for CORS-blocked resources
        if (!waitForCompletion) {
          await this.triggerNativeDownload(windowId, args.url, expectedFileName, tabId);
          this.downloadManager.updateDownloadMetadata(streamId, { status: 'running' });
          return {
            result: {
              content: [
                {
                  type: 'text',
                  text: `✅ Download started. Stream ID: ${streamId}\n\nUse p1_browser with action "check_download_progress" and this stream ID to check progress.`,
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
                tabId,
              },
            },
            sessionId,
            skipAutomaticCapture: true,
          };
        }

        try {
          savedFile = await this.downloadViaBrowserFetch(
            windowId,
            streamId,
            args.url,
            expectedFileName,
            tabId
          );
        } catch (browserError) {
          const errorMsg =
            browserError instanceof Error ? browserError.message : String(browserError);
          console.log(
            `[BrowserDownload] Browser fetch failed (${errorMsg}), trying Node.js: ${args.url}`
          );
          try {
            savedFile = await this.downloadViaNodeFetch(streamId, args.url, expectedFileName);
          } catch (nodeError) {
            // Node.js failed (likely needs auth cookies), try native download as last resort
            const nodeErrorMsg = nodeError instanceof Error ? nodeError.message : String(nodeError);
            console.log(
              `[BrowserDownload] Node.js fetch failed (${nodeErrorMsg}), trying native download link`
            );
            savedFile = await this.downloadViaNativeLink(
              windowId,
              streamId,
              args.url,
              expectedFileName,
              tabId
            );
          }
        }
      }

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
              text: `✅ Download started. Saved as ${savedFile.fileName}\n\nStream ID: ${streamId}\n\nThe file will be saved to this session's downloads folder. Use p1_browser with action "check_download_progress" and this stream ID to check progress.`,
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
            tabId,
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
    expectedFileName: string,
    tabId?: number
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

    const jsResult = await this.browserService.executeJavaScript(windowId, script, { tabId });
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

  /**
   * Download via Chrome extension using chrome.downloads API
   * This eliminates CORS issues and provides real-time progress tracking
   */
  private async downloadViaExtension(
    streamId: string,
    url: string,
    expectedFileName: string
  ): Promise<{ filePath: string; fileName: string; size: number } | null> {
    try {
      // Request download from extension
      const result = await this.extensionService.requestDownload(url, expectedFileName, streamId);

      if (!result.success || !result.downloadId) {
        throw new Error(result.error || 'Extension download request failed');
      }

      const downloadId = result.downloadId;
      console.log(`[BrowserDownload] Extension download started: ${downloadId}`);

      // Poll for completion (Chrome manages the download)
      const maxWaitMs = 120000; // 2 minutes max
      const pollIntervalMs = 500;
      const startTime = Date.now();

      let downloadComplete = false;
      let finalFileName = expectedFileName;
      let downloadError: string | null = null;

      while (Date.now() - startTime < maxWaitMs && !downloadComplete) {
        await new Promise(r => setTimeout(r, pollIntervalMs));

        const progress = await this.extensionService.getDownloadProgress(downloadId);

        if (!progress.success) {
          throw new Error(progress.error || 'Failed to get download progress');
        }

        if (progress.state === 'complete') {
          downloadComplete = true;
          finalFileName = progress.fileName || expectedFileName;
          break;
        } else if (progress.state === 'interrupted') {
          downloadError = progress.error || 'Download interrupted';
          break;
        }

        // Progress is tracked by Chrome's downloads API
        // We could emit live stream updates here if needed
      }

      if (downloadError) {
        throw new Error(downloadError);
      }

      if (!downloadComplete) {
        throw new Error('Download did not complete within timeout period');
      }

      // Find the downloaded file in Chrome's download directory
      const downloadsDir = this.downloadManager.getDownloadsDir();
      const downloadedPath = path.isAbsolute(finalFileName)
        ? finalFileName
        : path.join(downloadsDir, finalFileName);

      if (!fs.existsSync(downloadedPath)) {
        throw new Error(`Downloaded file not found at ${downloadedPath}`);
      }

      const stats = await fs.promises.stat(downloadedPath);

      // Move file to our session folder
      const sessionPath = this.downloadManager.prepareSessionFilePath(streamId, finalFileName);
      await fs.promises.mkdir(path.dirname(sessionPath), { recursive: true });
      await fs.promises.rename(downloadedPath, sessionPath);

      console.log(`[BrowserDownload] Extension download complete: ${sessionPath}`);

      return {
        filePath: sessionPath,
        fileName: path.basename(sessionPath),
        size: stats.size,
      };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      console.log(`[BrowserDownload] Extension download failed: ${errorMsg}`);
      return null; // Let caller fall back to other methods
    }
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

  /**
   * Final fallback: trigger a native browser download using <a download> click.
   * This preserves cookies/auth but downloads to the user's Downloads folder.
   * We then attempt to find and move the file to our session folder.
   */
  private async downloadViaNativeLink(
    windowId: string,
    streamId: string,
    url: string,
    expectedFileName: string,
    tabId?: number
  ): Promise<{ filePath: string; fileName: string; size: number }> {
    const downloadsDir = this.downloadManager.getDownloadsDir();

    // Get list of files before download
    const filesBefore = new Set(await fs.promises.readdir(downloadsDir).catch(() => []));

    // Inject JavaScript to create and click a download link
    const script = `
      (function() {
        try {
          var a = document.createElement('a');
          a.href = ${JSON.stringify(url)};
          a.download = ${JSON.stringify(expectedFileName)};
          a.style.display = 'none';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          return { ok: true, message: 'Download triggered' };
        } catch (error) {
          return { ok: false, error: error.message || String(error) };
        }
      })();
    `;

    const jsResult = await this.browserService.executeJavaScript(windowId, script, { tabId });
    if (!jsResult.success) {
      throw new Error(`Failed to trigger native download: ${jsResult.error || 'Unknown error'}`);
    }

    // Wait for the file to appear in Downloads (poll for up to 30 seconds)
    const maxWaitMs = 30000;
    const pollIntervalMs = 500;
    const startTime = Date.now();
    let newFile: string | null = null;

    while (Date.now() - startTime < maxWaitMs) {
      await new Promise(r => setTimeout(r, pollIntervalMs));

      const filesAfter = await fs.promises.readdir(downloadsDir).catch(() => []);
      const newFiles = filesAfter.filter(
        f => !filesBefore.has(f) && !f.endsWith('.crdownload') && !f.endsWith('.download')
      );

      // Look for a file matching our expected name or the URL's filename
      const urlFileName = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
      for (const f of newFiles) {
        if (
          f === expectedFileName ||
          f.startsWith(expectedFileName.split('.')[0]) ||
          f === urlFileName ||
          f.startsWith(urlFileName.split('.')[0])
        ) {
          newFile = f;
          break;
        }
      }

      // If no exact match, take any new file (best effort)
      if (!newFile && newFiles.length > 0) {
        newFile = newFiles[0];
      }

      if (newFile) break;
    }

    if (!newFile) {
      throw new Error('Native download triggered but file not found in Downloads folder after 30s');
    }

    const downloadedPath = path.join(downloadsDir, newFile);
    const stats = await fs.promises.stat(downloadedPath);

    // Move file to our session folder
    const sessionPath = this.downloadManager.prepareSessionFilePath(streamId, newFile);
    await fs.promises.mkdir(path.dirname(sessionPath), { recursive: true });
    await fs.promises.rename(downloadedPath, sessionPath);

    return {
      filePath: sessionPath,
      fileName: path.basename(sessionPath),
      size: stats.size,
    };
  }

  /**
   * Trigger a native browser download without waiting for completion.
   */
  private async triggerNativeDownload(
    windowId: string,
    url: string,
    expectedFileName: string,
    tabId?: number
  ): Promise<void> {
    const script = `
      (function() {
        try {
          var a = document.createElement('a');
          a.href = ${JSON.stringify(url)};
          a.download = ${JSON.stringify(expectedFileName)};
          a.style.display = 'none';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          return { ok: true, message: 'Download triggered' };
        } catch (error) {
          return { ok: false, error: error.message || String(error) };
        }
      })();
    `;

    const jsResult = await this.browserService.executeJavaScript(windowId, script, { tabId });
    if (!jsResult.success) {
      throw new Error(`Failed to trigger native download: ${jsResult.error || 'Unknown error'}`);
    }
  }

  /**
   * Fallback download using Node.js https/http directly.
   * Used when browser fetch fails due to CORS restrictions (e.g., CDN resources).
   * Note: This won't have browser cookies/auth, but works for public CDN resources.
   */
  private async downloadViaNodeFetch(
    streamId: string,
    url: string,
    expectedFileName: string
  ): Promise<{ filePath: string; fileName: string; size: number }> {
    const parsedUrl = new URL(url);
    const client = parsedUrl.protocol === 'https:' ? https : http;

    return new Promise((resolve, reject) => {
      const req = client.request(
        url,
        {
          method: 'GET',
          timeout: 60000,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
            Accept: 'image/*,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
            Referer: `${parsedUrl.protocol}//${parsedUrl.host}/`,
          },
        },
        res => {
          // Handle redirects
          if (
            res.statusCode &&
            res.statusCode >= 300 &&
            res.statusCode < 400 &&
            res.headers.location
          ) {
            this.downloadViaNodeFetch(streamId, res.headers.location, expectedFileName)
              .then(resolve)
              .catch(reject);
            return;
          }

          if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`HTTP ${res.statusCode} while downloading file`));
            return;
          }

          const chunks: Buffer[] = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('end', async () => {
            try {
              const buffer = Buffer.concat(chunks);
              const headers: Record<string, string> = {};
              for (const [key, value] of Object.entries(res.headers)) {
                if (typeof value === 'string') {
                  headers[key.toLowerCase()] = value;
                }
              }

              const resolvedFileName = this.deriveFileNameFromHeadersAndUrl(
                headers,
                res.headers.location || url,
                expectedFileName
              );

              const sessionPath = this.downloadManager.prepareSessionFilePath(
                streamId,
                resolvedFileName
              );
              await fs.promises.mkdir(path.dirname(sessionPath), { recursive: true });
              await fs.promises.writeFile(sessionPath, buffer);

              resolve({
                filePath: sessionPath,
                fileName: path.basename(sessionPath),
                size: buffer.length,
              });
            } catch (err) {
              reject(err);
            }
          });
          res.on('error', reject);
        }
      );

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Download request timed out'));
      });
      req.end();
    });
  }
}
