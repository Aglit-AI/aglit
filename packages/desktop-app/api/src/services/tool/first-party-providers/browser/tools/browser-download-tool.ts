import { CallToolResult } from '@aglit-ai/types';
import type { LiveStreamEvent } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import * as fs from 'fs';
import * as path from 'path';
import { Writable, Readable } from 'stream';
import { Download, APIResponse } from 'playwright/test'; // Assuming Playwright types are from playwright/test or similar
import { BrowserService } from '../../../../core/browser-service';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import {
  createTextAssetEventMetadata,
  formatFileSize,
  inferMimeTypeFromPath,
} from '../../file/file-tool-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';

interface BrowserStreamDownloadArgs {
  url: string;
  file_name?: string;
  sessionId?: string;
  browserId?: string;
  reason?: string;
  x_aglit_ai_tool_reason?: string;
}

type NormalizedDownloadTarget = {
  fileName: string;
  absolutePath: string;
  sessionAssetUri: string;
  sharedPath: string;
};

const storageManager = new FileStorageManager();

const MIME_EXTENSION_MAP: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/x-markdown': '.md',
  'application/json': '.json',
};

@singleton()
export class BrowserDownloadTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService,
    @inject(LiveStreamControllerService)
    private readonly liveStreamControllerService: LiveStreamControllerService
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
    return 'Navigates to a given URL in the active browser context. If this navigation triggers an automatic file download (e.g., via script), the download will be streamed with progress reporting. Otherwise, the tool will attempt to fetch and stream the main content of the URL.';
  }

  get shortDescription(): string {
    return 'Download via browser session (with streaming)';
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
        browserId: {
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
    const { agentId, browserId, session } = this.resolveSession(args, context, { required: true });
    const sessionId = session?.sessionId ?? context?.sessionId;
    if (!sessionId) {
      throw new Error('Browser stream download requires a session context.');
    }

    const page = session?.page;
    if (!page) {
      throw new Error('Browser page is not available. Open a page before attempting to download.');
    }

    const downloadReason = extractReasonFromArgs(args);
    const reasonSuffix = downloadReason ? `: ${downloadReason}` : '';

    let target: NormalizedDownloadTarget;
    let finalUrl: string;

    // Helper to stream content to a file and report progress
    const streamContentToFile = async (
      readableStream: Readable,
      fileUrl: string,
      initialFileName: string,
      fileMimeType?: string, // Add mimeType parameter
      fileSize?: number // Add fileSize parameter
    ): Promise<NormalizedDownloadTarget> => {
      const target = this.buildTargetPath({
        agentId,
        sessionId,
        requestedName: initialFileName,
        url: fileUrl,
      });

      // Ensure directory exists
      await fs.promises.mkdir(path.dirname(target.absolutePath), { recursive: true });
      const writableStream = fs.createWriteStream(target.absolutePath);

      let totalBytesDownloaded = 0;
      const totalBytesExpected = fileSize || 0; // Use provided fileSize or default to 0

      const streamId = this.buildStreamId(target.fileName, target.absolutePath);

      const inferAndPublish = async (
        status: 'running' | 'ended',
        message?: string,
        currentBytesDownloaded: number = 0, // New parameter
        currentFileUrl: string = fileUrl,
        currentFileName: string = target.fileName,
        currentMimeType: string = fileMimeType || inferMimeTypeFromPath(target.absolutePath),
        currentTotalBytesExpected: number = totalBytesExpected
      ) => {
        // We no longer stat the file here for running updates to avoid ENOENT errors.
        // For 'ended' status, we should ensure final size is correctly reflected if needed.
        const sizeLabel = formatFileSize(currentBytesDownloaded);
        const isImage = (currentMimeType || '').startsWith('image/');
        const streamTimestamp = Date.now();

        const metadata = {
          filePath: target.absolutePath,
          sharedPath: target.sharedPath,
          url: currentFileUrl,
          fileSize: currentBytesDownloaded, // Use passed value
          totalBytesExpected: currentTotalBytesExpected > 0 ? currentTotalBytesExpected : undefined,
          reason: downloadReason,
        };

        let assetEvent;
        if (isImage) {
          assetEvent = {
            title: currentFileName,
            status: status,
            message: message || `Downloaded image (${sizeLabel})${reasonSuffix}`,
            media: {
              kind: 'image' as const,
              path: target.sessionAssetUri,
              mimeType: currentMimeType,
              metadata: {
                filePath: target.absolutePath,
                sharedPath: target.sharedPath,
                fileSize: currentBytesDownloaded, // Use passed value
                statusMessage: message || `Downloaded image (${sizeLabel})${reasonSuffix}`,
                sessionAssetUri: target.sessionAssetUri,
                fileName: currentFileName,
                mimeType: currentMimeType,
                preferPreviewEmbed: true,
                previewUri: target.sessionAssetUri,
                progress:
                  currentTotalBytesExpected > 0
                    ? currentBytesDownloaded / currentTotalBytesExpected
                    : undefined,
              },
            },
          };
        } else {
          assetEvent = createTextAssetEventMetadata({
            filePath: target.absolutePath,
            message: message || `Downloaded file (${sizeLabel})${reasonSuffix}`,
            content: message || `Downloaded ${currentFileName} (${sizeLabel})${reasonSuffix}`,
            format: 'plain',
            metadata: {
              operation: 'browser_stream_download',
              fileSize: currentBytesDownloaded, // Use passed value
              totalBytesExpected:
                currentTotalBytesExpected > 0 ? currentTotalBytesExpected : undefined,
              sessionAssetUri: target.sessionAssetUri,
              sharedPath: target.sharedPath,
              progress:
                currentTotalBytesExpected > 0
                  ? currentBytesDownloaded / currentTotalBytesExpected
                  : undefined,
            },
            title: currentFileName,
            status: status,
          });
        }

        const snapshot: LiveStreamEvent = {
          streamId,
          appId: 'file',
          appName: 'File',
          windowId: target.absolutePath,
          windowName: target.fileName,
          media: assetEvent.media,
          status: status,
          timestamp: streamTimestamp,
          createdAt: streamTimestamp,
          updatedAt: streamTimestamp,
          metadata: metadata,
        };

        await this.liveStreamControllerService.publishEvent(agentId, sessionId, snapshot);
        if (status === 'ended') {
          await this.liveStreamControllerService.persistStreamSnapshot({
            agentId,
            sessionId,
            streamId,
            streamType: 'file',
            snapshot,
          });
        }
        return assetEvent;
      };

      // Initial running event
      await inferAndPublish('running', `Starting download of ${target.fileName}...`, 0);

      // Progress updates
      readableStream.on('data', async (chunk: Buffer) => {
        totalBytesDownloaded += chunk.length;
        // Throttle progress updates to avoid overwhelming the UI
        if (Date.now() % 500 < 50) {
          // roughly every 500ms
          await inferAndPublish(
            'running',
            `Downloading ${target.fileName}...`,
            totalBytesDownloaded
          );
        }
      });

      return new Promise<NormalizedDownloadTarget>((res, rej) => {
        readableStream.on('end', async () => {
          await inferAndPublish(
            'ended',
            `Downloaded ${target.fileName} (${formatFileSize(totalBytesDownloaded)})${reasonSuffix}`,
            totalBytesDownloaded
          );
          res(target);
        });

        readableStream.on('error', (err: Error) => {
          writableStream.destroy();
          rej(new Error(`Stream download failed for ${target.fileName}: ${err.message}`));
        });

        writableStream.on('error', (err: Error) => {
          readableStream.destroy();
          rej(new Error(`File write failed for ${target.fileName}: ${err.message}`));
        });

        readableStream.pipe(writableStream);
      });
    }; // End of streamContentToFile helper

    // --- Main execution flow ---
    const downloadTimeoutPromise = new Promise<NormalizedDownloadTarget | null>(
      (resolveDownloadDetection, rejectDownloadDetection) => {
        let downloadOccurredInHandler = false;
        const downloadCleanup = () => {
          page.removeListener('download', onDownloadEvent);
          clearTimeout(downloadTimer);
        };

        const onDownloadEvent = async (download: Download) => {
          downloadOccurredInHandler = true;
          downloadCleanup();

          try {
            const fileUrl = download.url();
            const initialFileName = args.file_name || download.suggestedFilename();
            const readableStream = await download.createReadStream();
            if (!readableStream) {
              throw new Error('Failed to create readable stream for download.');
            }

            const fileMimeType = inferMimeTypeFromPath(initialFileName); // Use suggested filename for mime type
            // Playwright's Download object might not give total size directly without response headers.
            // We can't rely on download.suggestedFilename().endsWith('.crdownload') for totalBytesExpected.
            // So we'll pass 0 for now and it will be updated by currentStats.size during streaming.
            const downloadedTarget = await streamContentToFile(
              readableStream,
              fileUrl,
              initialFileName,
              fileMimeType,
              0 // Initial fileSize, will be updated dynamically
            );
            resolveDownloadDetection(downloadedTarget); // Resolve the detection promise with the target
          } catch (error) {
            rejectDownloadDetection(error);
          }
        };

        page.on('download', onDownloadEvent);

        // Navigate to the URL; this might trigger the download event
        page.goto(args.url, { timeout: 60_000, waitUntil: 'domcontentloaded' }).catch(err => {
          // If navigation failed and no download started, this catch block will trigger.
          // If a download *did* start, onDownloadEvent would have set downloadOccurredInHandler to true,
          // and we let the download stream handle its own errors.
          if (!downloadOccurredInHandler) {
            // It's crucial not to reject the main downloadPromise here, but the detection promise.
            // This allows the fallback to kick in if no download was detected.
            console.log(
              `[BrowserStreamDownloadTool] Navigation to ${args.url} failed, but waiting for download timeout: ${err.message}`
            );
          }
        });

        // Set a timeout for detecting a download
        const downloadTimer = setTimeout(() => {
          if (!downloadOccurredInHandler) {
            downloadCleanup(); // Clean up listener and timer
            resolveDownloadDetection(null); // Resolve with null to indicate no download occurred automatically
          }
        }, 15000); // 15-second timeout to detect download
      }
    );

    try {
      const downloadedTarget = await downloadTimeoutPromise;

      if (downloadedTarget) {
        // An automatic download occurred and was streamed
        target = downloadedTarget;
        finalUrl = args.url; // Use original URL for logging if download occurred from it
      } else {
        // No automatic download detected, fall back to page.request.get()
        console.log(
          `[BrowserStreamDownloadTool] No automatic download detected, falling back to page.request.get for ${args.url}`
        );
        const response = await page.request.get(args.url, { timeout: 60_000 });

        if (!response.ok()) {
          throw new Error(
            `Failed to download ${args.url} (status ${response.status()} ${response.statusText()})`
          );
        }

        const fileUrl = response.url();
        const responseHeaders = response.headers();
        const contentType = responseHeaders['content-type'];
        const contentDisposition = responseHeaders['content-disposition'];
        const contentLength = responseHeaders['content-length'];

        let initialFileName = args.file_name;
        if (!initialFileName && contentDisposition) {
          const fileNameMatch = /filename\*?=['"]?(?:UTF-8''|'')?([^"'\r\n;]+)['"]?/i.exec(
            contentDisposition
          );
          if (fileNameMatch && fileNameMatch[1]) {
            initialFileName = decodeURIComponent(fileNameMatch[1]);
          }
        }
        initialFileName = initialFileName || this.deriveNameFromUrl(fileUrl) || 'download.bin';

        const readableStream = Readable.from(await response.body());
        if (!readableStream) {
          throw new Error('Failed to get readable stream from response body.');
        }

        const fileMimeType = contentType
          ? contentType.split(';')[0]
          : inferMimeTypeFromPath(initialFileName);
        const fileSize = contentLength ? parseInt(contentLength, 10) : 0;

        target = await streamContentToFile(
          readableStream,
          fileUrl,
          initialFileName,
          fileMimeType,
          fileSize
        );
        finalUrl = fileUrl;
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        result: {
          content: [{ type: 'text', text: `❌ ${errorMessage}` }],
          isError: true,
          _meta: {
            sessionId,
            browserId,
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

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `✅ Stream downloaded to ${target.sharedPath}${reasonSuffix}`,
        },
      ],
      isError: false,
      _meta: {
        sessionId,
        browserId,
        agentId,
        filePath: target.sharedPath,
        hostFilePath: target.absolutePath,
        action: 'browser_stream_download',
        mimeType: inferMimeTypeFromPath(target.absolutePath),
        url: finalUrl,
        sessionAssetUri: target.sessionAssetUri,
        streamLabel: target.fileName,
        reason: downloadReason,
        fileName: target.fileName,
      },
    };

    return { result, sessionId, skipAutomaticCapture: true };
  }

  // --- Helper methods, largely copied from BrowserDownloadTool ---
  private buildTargetPath(params: {
    agentId: string;
    sessionId: string;
    requestedName?: string;
    url: string;
  }): NormalizedDownloadTarget {
    const { agentId, sessionId, requestedName, url } = params;

    const downloadsDir = storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'downloads'],
      { ensureDirectory: true }
    );

    const fileName =
      this.sanitizeFileName(requestedName) ||
      this.sanitizeFileName(this.deriveNameFromUrl(url)) ||
      'download.bin';

    const uniqueName = this.ensureUniqueFileName(downloadsDir, fileName);
    const absolutePath = path.join(downloadsDir, uniqueName);
    const sessionAssetUri = this.buildSessionAssetUri(agentId, sessionId, [
      'downloads',
      uniqueName,
    ]);
    const sharedPath = path.join(
      '~/.aglit-ai',
      'agents',
      agentId,
      'sessions',
      sessionId,
      'downloads',
      uniqueName
    );

    return {
      fileName: uniqueName,
      absolutePath,
      sessionAssetUri,
      sharedPath,
    };
  }

  private sanitizeFileName(candidate?: string | null): string | null {
    if (!candidate || typeof candidate !== 'string') {
      return null;
    }
    const trimmed = candidate.trim();
    if (!trimmed) {
      return null;
    }
    const basename = path.basename(trimmed);
    const sanitized = basename.replace(/[^a-zA-Z0-9._-]/g, '_');
    return sanitized || null;
  }

  private deriveNameFromUrl(rawUrl: string): string | null {
    try {
      const parsed = new URL(rawUrl);
      const pathname = parsed.pathname || '';
      const lastSegment = pathname.split('/').filter(Boolean).pop();
      const extGuess =
        MIME_EXTENSION_MAP[(parsed.searchParams.get('format') || '').toLowerCase()] || '';
      const baseName = this.sanitizeFileName(lastSegment || undefined);
      if (baseName) {
        return baseName;
      }
      return `download${extGuess || '.bin'}`;
    } catch {
      return null;
    }
  }

  private ensureUniqueFileName(directory: string, fileName: string): string {
    const { name, ext } = path.parse(fileName);
    let candidate = fileName;
    let counter = 1;
    while (fs.existsSync(path.join(directory, candidate))) {
      candidate = `${name}-${counter}${ext}`;
      counter += 1;
    }
    return candidate;
  }

  private buildSessionAssetUri(agentId: string, sessionId: string, segments: string[]): string {
    const encodedAgent = encodeURIComponent(agentId);
    const encodedSession = encodeURIComponent(sessionId);
    const encodedRest = segments.map(segment => encodeURIComponent(segment)).join('/');
    return `/session-assets/${encodedAgent}/${encodedSession}/${encodedRest}`;
  }

  private buildStreamId(fileName: string, absolutePath: string): string {
    const safeName = fileName.replace(/[^a-zA-Z0-9_-]+/g, '_');
    const hash = Math.abs(
      Array.from(absolutePath).reduce((acc, char) => ((acc << 5) - acc + char.charCodeAt(0)) | 0, 0)
    ).toString(36);
    return `file-${safeName}-${hash}`;
  }
}
