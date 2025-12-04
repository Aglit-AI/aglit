import { FileFrame, LiveStream, VisualFrame } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { Download } from 'playwright';
import { Readable } from 'stream';
import { inject, singleton } from 'tsyringe';
import { FileStorageManager } from '../../../core/file-storage-manager';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import { formatFileSize, inferMimeTypeFromPath } from '../file/file-tool-service';

export interface DownloadState {
  streamId: string;
  status: 'running' | 'completed' | 'error';
  totalBytesDownloaded: number;
  totalBytesExpected: number;
  fileName: string;
  filePath: string;
  url: string;
  error?: string;
  startTime: number;
}

interface StartDownloadOptions {
  url: string;
  fileName?: string;
  agentId: string;
  sessionId: string;
  browserId?: string;
  reason?: string;
  page: any; // Playwright Page
}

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
export class BrowserDownloadManager {
  private activeDownloads = new Map<string, DownloadState>();
  private storageManager = new FileStorageManager();

  constructor(
    @inject(LiveStreamControllerService)
    private readonly liveStreamControllerService: LiveStreamControllerService
  ) {}

  public getDownloadState(streamId: string): DownloadState | undefined {
    return this.activeDownloads.get(streamId);
  }

  /**
   * Attempt to recover a download state from disk when in-memory tracking was lost
   * (e.g., after a process restart). This scans the session downloads directory,
   * recomputes stream IDs, and rehydrates a completed state if it matches.
   */
  public recoverDownloadState(
    streamId: string,
    agentId: string | undefined,
    sessionId: string | undefined
  ): DownloadState | undefined {
    if (!agentId || !sessionId) {
      return undefined;
    }

    try {
      const downloadsDir = this.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, 'downloads'],
        { ensureDirectory: false }
      );
      if (!fs.existsSync(downloadsDir) || !fs.statSync(downloadsDir).isDirectory()) {
        return undefined;
      }

      const entries = fs.readdirSync(downloadsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const fileName = entry.name;
        const absolutePath = path.join(downloadsDir, fileName);
        const candidateStreamId = this.buildStreamId(fileName, absolutePath);
        if (candidateStreamId !== streamId) {
          continue;
        }

        const stats = fs.statSync(absolutePath);
        const recovered: DownloadState = {
          streamId,
          status: 'completed',
          totalBytesDownloaded: stats.size,
          totalBytesExpected: stats.size,
          fileName,
          filePath: absolutePath,
          url: '',
          startTime: stats.birthtimeMs || stats.mtimeMs || Date.now(),
          error: undefined,
        };

        this.activeDownloads.set(streamId, recovered);
        return recovered;
      }
    } catch (error) {
      console.warn(
        `[BrowserDownloadManager] Failed to recover download state for ${streamId}:`,
        error
      );
    }

    return undefined;
  }

  public getAllDownloads(): DownloadState[] {
    return Array.from(this.activeDownloads.values());
  }

  public async startDownload(
    options: StartDownloadOptions
  ): Promise<{ streamId: string; fileName: string; filePath: string; status: string }> {
    const { url, fileName, agentId, sessionId, reason, page } = options;

    // Initiate the download process (async)
    // We will return a handle immediately after setting up the initial tracking

    // 1. Determine target path (pre-calculation)
    const initialName = fileName || this.deriveNameFromUrl(url) || 'download.bin';
    const target = this.buildTargetPath({ agentId, sessionId, requestedName: initialName, url });
    const streamId = this.buildStreamId(target.fileName, target.absolutePath);

    // 2. Initialize state
    const state: DownloadState = {
      streamId,
      status: 'running',
      totalBytesDownloaded: 0,
      totalBytesExpected: 0,
      fileName: target.fileName,
      filePath: target.absolutePath,
      url,
      startTime: Date.now(),
    };
    this.activeDownloads.set(streamId, state);

    // 3. Start the actual download in background
    this.performDownload(options, target, streamId).catch(err => {
      console.error(`[BrowserDownloadManager] Background download failed for ${streamId}:`, err);
      const currentState = this.activeDownloads.get(streamId);
      if (currentState) {
        currentState.status = 'error';
        currentState.error = err.message;
        // Publish error event
        this.inferAndPublish(
          state,
          'ended',
          `❌ Download failed: ${err.message}`,
          options.agentId,
          options.sessionId,
          target.sessionAssetUri,
          target.sharedPath,
          reason
        ).catch(e => console.error('Failed to publish error event', e));
      }
    });

    return {
      streamId,
      fileName: target.fileName,
      filePath: target.absolutePath,
      status: 'Download started in background',
    };
  }

  private async performDownload(
    options: StartDownloadOptions,
    target: { fileName: string; absolutePath: string; sessionAssetUri: string; sharedPath: string },
    streamId: string
  ) {
    const { url, page, agentId, sessionId, reason } = options;
    const state = this.activeDownloads.get(streamId);
    if (!state) return;

    let readableStream: Readable | null = null;
    let totalBytesExpected = 0;
    let fileMimeType = inferMimeTypeFromPath(target.fileName);

    try {
      // Try automatic download detection first
      const downloadPromise = new Promise<Download | null>(resolve => {
        const handler = (download: Download) => resolve(download);
        page.once('download', handler);
        // Timeout for detection
        setTimeout(() => {
          page.off('download', handler);
          resolve(null);
        }, 15000);
      });

      // Trigger navigation/download
      page.goto(url, { timeout: 60000, waitUntil: 'domcontentloaded' }).catch(() => {}); // Ignore nav errors if download starts

      const download = await downloadPromise;

      if (download) {
        readableStream = await download.createReadStream();
        const suggestedName = options.fileName || download.suggestedFilename();
        // We might want to update target filename if it was different, but for now keep the pre-calculated one
        // to ensure we don't break the returned streamId contract.
        // However, if we want to be precise, we could update metadata.
        fileMimeType = inferMimeTypeFromPath(suggestedName);
      } else {
        // Fallback to direct request
        console.log(
          `[BrowserDownloadManager] No auto download, falling back to request for ${url}`
        );
        const response = await page.request.get(url, { timeout: 60000 });
        if (!response.ok()) {
          throw new Error(`Failed to download ${url} (status ${response.status()})`);
        }
        const contentLength = response.headers()['content-length'];
        totalBytesExpected = contentLength ? parseInt(contentLength, 10) : 0;
        state.totalBytesExpected = totalBytesExpected;

        const contentType = response.headers()['content-type'];
        if (contentType) fileMimeType = contentType.split(';')[0];

        readableStream = Readable.from(await response.body());
      }

      if (!readableStream) {
        throw new Error('Failed to create readable stream');
      }

      // Ensure directory exists
      await fs.promises.mkdir(path.dirname(target.absolutePath), { recursive: true });
      const writableStream = fs.createWriteStream(target.absolutePath);

      // Publish initial event
      await this.inferAndPublish(
        state,
        'running',
        `Starting download of ${target.fileName}...`,
        agentId,
        sessionId,
        target.sessionAssetUri,
        target.sharedPath,
        reason,
        fileMimeType
      );

      readableStream.on('data', (chunk: Buffer) => {
        state.totalBytesDownloaded += chunk.length;
        // Throttle progress updates
        if (Date.now() % 500 < 50) {
          this.inferAndPublish(
            state,
            'running',
            `Downloading ${target.fileName}...`,
            agentId,
            sessionId,
            target.sessionAssetUri,
            target.sharedPath,
            reason,
            fileMimeType
          ).catch(() => {});
        }
      });

      readableStream.pipe(writableStream);

      await new Promise<void>((resolve, reject) => {
        writableStream.on('finish', () => resolve());
        writableStream.on('error', reject);
        if (readableStream) readableStream.on('error', reject);
      });

      state.status = 'completed';
      await this.inferAndPublish(
        state,
        'ended',
        `Downloaded ${target.fileName} (${formatFileSize(state.totalBytesDownloaded)})`,
        agentId,
        sessionId,
        target.sessionAssetUri,
        target.sharedPath,
        reason,
        fileMimeType
      );
    } catch (error) {
      state.status = 'error';
      state.error = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  private async inferAndPublish(
    state: DownloadState,
    status: 'running' | 'ended',
    message: string,
    agentId: string,
    sessionId: string,
    sessionAssetUri: string,
    sharedPath: string,
    reason?: string,
    mimeType?: string
  ) {
    const sizeLabel = formatFileSize(state.totalBytesDownloaded);
    const isImage = (mimeType || '').startsWith('image/');
    const streamTimestamp = Date.now();

    const metadata = {
      filePath: state.filePath,
      sharedPath: sharedPath,
      url: state.url,
      fileSize: state.totalBytesDownloaded,
      totalBytesExpected: state.totalBytesExpected > 0 ? state.totalBytesExpected : undefined,
      reason: reason,
      streamId: state.streamId,
    };

    // Build appropriate frame based on content type
    const frames: Array<VisualFrame | FileFrame> = [];

    if (isImage) {
      // Use visual frame for images to enable preview
      const visualFrame: VisualFrame = {
        type: 'visual',
        path: sessionAssetUri,
        timestamp: streamTimestamp,
      };
      frames.push(visualFrame);
    } else {
      // Use file frame for other downloads
      const fileFrame: FileFrame = {
        type: 'file',
        operation: 'create',
        summary: message,
        before: null,
        after: '', // Downloaded files don't have text content to show
        diff: null,
        timestamp: streamTimestamp,
      };
      frames.push(fileFrame);
    }

    const snapshot: LiveStream = {
      streamId: state.streamId,
      sessionId,
      agentId,
      appId: 'file',
      appName: 'File',
      windowId: state.filePath,
      windowName: state.fileName,
      frames,
      status: status,
      timestamp: streamTimestamp,
      createdAt: state.startTime,
      updatedAt: streamTimestamp,
    };

    await this.liveStreamControllerService.publishEvent(agentId, sessionId, snapshot);
    if (status === 'ended') {
      await this.liveStreamControllerService.persistStreamSnapshot({
        agentId,
        sessionId,
        streamId: state.streamId,
        streamType: 'file',
        snapshot,
      });
    }
  }

  // Helpers
  private buildTargetPath(params: {
    agentId: string;
    sessionId: string;
    requestedName?: string;
    url: string;
  }) {
    const { agentId, sessionId, requestedName, url } = params;
    const downloadsDir = this.storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'downloads'],
      { ensureDirectory: true }
    );

    const fileName =
      this.sanitizeFileName(requestedName) ||
      this.sanitizeFileName(this.deriveNameFromUrl(url)) ||
      'download.bin';

    const uniqueName = this.ensureUniqueFileName(downloadsDir, fileName);
    const absolutePath = path.join(downloadsDir, uniqueName);
    const sessionAssetUri = `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}/downloads/${encodeURIComponent(uniqueName)}`;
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
    if (!candidate || typeof candidate !== 'string') return null;
    const trimmed = candidate.trim();
    if (!trimmed) return null;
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
      if (baseName) return baseName;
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

  private buildStreamId(fileName: string, absolutePath: string): string {
    const safeName = fileName.replace(/[^a-zA-Z0-9_-]+/g, '_');
    const hash = Math.abs(
      Array.from(absolutePath).reduce((acc, char) => ((acc << 5) - acc + char.charCodeAt(0)) | 0, 0)
    ).toString(36);
    return `file-${safeName}-${hash}`;
  }
}
