import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import * as fs from 'fs';
import * as path from 'path';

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

interface BrowserDownloadArgs {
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
    return 'Download a URL using the active browser context (cookies/session preserved) into the session folder.';
  }

  get shortDescription(): string {
    return 'Download via browser session';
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
          description: 'HTTP or HTTPS URL to download using the current browser session.',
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
      throw new Error('Browser download requires a session context.');
    }

    const normalizeDownloadUrl = (value: string): string => {
      const trimmed = value.trim();
      if (!trimmed) {
        return trimmed;
      }
      try {
        const parsed = new URL(trimmed);
        const strippedPath = parsed.pathname.replace(/\/+$/, '');
        parsed.pathname = strippedPath || '/';
        return parsed.toString();
      } catch {
        return trimmed.replace(/\/+$/, '');
      }
    };

    const downloadUrl = normalizeDownloadUrl(args.url);
    const target = this.buildTargetPath({
      agentId,
      sessionId,
      requestedName: args.file_name,
      url: downloadUrl,
    });

    const page = session?.page;
    if (!page) {
      throw new Error('Browser page is not available. Open a page before downloading.');
    }

    // Use Playwright fetch to preserve cookies/session
    const response = await page.request.get(downloadUrl, { timeout: 60_000 });
    if (!response.ok()) {
      throw new Error(
        `Failed to download ${downloadUrl} (status ${response.status()} ${response.statusText()})`
      );
    }

    const buffer = Buffer.from(await response.body());
    await fs.promises.writeFile(target.absolutePath, buffer);

    const stats = await fs.promises.stat(target.absolutePath);
    const sizeLabel = formatFileSize(stats.size);
    const contentType = response.headers()['content-type'];
    const mimeType =
      (contentType && contentType.split(';')[0]) || inferMimeTypeFromPath(target.absolutePath);
    const isImage = (mimeType || '').startsWith('image/');
    const streamId = this.buildStreamId(target.fileName, target.absolutePath);
    const downloadReason = extractReasonFromArgs(args);
    const reasonSuffix = downloadReason ? `: ${downloadReason}` : '';
    // Browser annotations happen after this tool completes; bump the timestamp so the file stream
    // sorts ahead of the browser stream update in the UI.
    const streamTimestamp = Date.now() + 1000;

    const assetEvent = isImage
      ? {
          title: target.fileName,
          status: 'ended' as const,
          message: `Downloaded image (${sizeLabel})${reasonSuffix}`,
          media: {
            kind: 'image' as const,
            path: target.sessionAssetUri,
            mimeType,
            label: target.fileName,
            metadata: {
              filePath: target.absolutePath,
              sharedPath: target.sharedPath,
              fileSize: stats.size,
              statusMessage: `Downloaded image (${sizeLabel})${reasonSuffix}`,
              sessionAssetUri: target.sessionAssetUri,
              fileName: target.fileName,
              mimeType,
              preferPreviewEmbed: true,
              previewUri: target.sessionAssetUri,
            },
          },
        }
      : createTextAssetEventMetadata({
          filePath: target.absolutePath,
          message: `Downloaded file (${sizeLabel})${reasonSuffix}`,
          content: `Downloaded ${target.fileName} (${sizeLabel})${reasonSuffix}`,
          format: 'plain',
          metadata: {
            operation: 'browser_download',
            fileSize: stats.size,
            sessionAssetUri: target.sessionAssetUri,
            sharedPath: target.sharedPath,
          },
          title: target.fileName,
        });

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `✅ Downloaded to ${target.sharedPath} (${sizeLabel})${reasonSuffix}`,
        },
      ],
      isError: false,
      _meta: {
        sessionId,
        browserId,
        agentId,
        filePath: target.sharedPath,
        hostFilePath: target.absolutePath,
        action: 'browser_download',
        fileSize: stats.size,
        mimeType,
        url: downloadUrl,
        sessionAssetUri: target.sessionAssetUri,
        streamLabel: target.fileName,
        reason: downloadReason,
        fileName: target.fileName,
        assetEvent,
      },
    };

    // Publish file stream event so UI shows the download (image previews included)
    await this.liveStreamControllerService.publishEvent(agentId, sessionId, {
      streamId,
      appId: 'file',
      appName: 'File',
      windowId: target.absolutePath,
      windowName: target.fileName,
      media: assetEvent.media,
      status: 'ended',
      timestamp: streamTimestamp,
      createdAt: streamTimestamp,
      updatedAt: streamTimestamp,
      metadata: {
        filePath: target.absolutePath,
        sharedPath: target.sharedPath,
        url: downloadUrl,
        fileSize: stats.size,
        reason: downloadReason,
      },
      type: 'file', // deprecated
    });

    await this.liveStreamControllerService.persistStreamSnapshot({
      agentId,
      sessionId,
      streamId,
      streamType: 'file',
      snapshot: {
        title: target.fileName,
        status: 'ended',
        updatedAt: streamTimestamp,
        media: assetEvent.media,
      },
    });

    return { result, sessionId, skipAutomaticCapture: true };
  }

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
