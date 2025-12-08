import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { singleton } from 'tsyringe';

export interface DownloadState {
  streamId: string;
  status: 'pending' | 'running' | 'completed' | 'error';
  totalBytesDownloaded: number;
  totalBytesExpected: number;
  fileName: string;
  filePath: string;
  url: string;
  error?: string;
  startTime: number;
  /** The expected filename (without .crdownload) */
  expectedFileName: string;
  /** Browser type for tracking (chrome uses .crdownload, safari uses .download) */
  browserType?: 'chrome' | 'safari' | 'edge' | 'firefox';
  /** Browser window ID where the download was initiated */
  windowId?: string;
}

interface RegisterDownloadOptions {
  url: string;
  fileName?: string;
  agentId: string;
  sessionId: string;
  browserType?: 'chrome' | 'safari' | 'edge' | 'firefox';
  windowId?: string;
}

/**
 * Formats a file size in bytes to a human-readable string
 */
export function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

@singleton()
export class BrowserDownloadManager {
  private activeDownloads = new Map<string, DownloadState>();
  private downloadsDir: string;

  constructor() {
    this.downloadsDir = path.join(os.homedir(), 'Downloads');
  }

  /**
   * Register a download that was triggered in a native browser.
   * This creates a tracking entry that can be checked later.
   */
  public registerDownload(options: RegisterDownloadOptions): {
    streamId: string;
    expectedFileName: string;
  } {
    const { url, fileName, agentId, sessionId, browserType = 'chrome', windowId } = options;

    const expectedFileName = fileName || this.deriveNameFromUrl(url) || 'download';
    const streamId = this.buildStreamId(expectedFileName, url, sessionId);

    const state: DownloadState = {
      streamId,
      status: 'pending',
      totalBytesDownloaded: 0,
      totalBytesExpected: 0,
      fileName: expectedFileName,
      filePath: path.join(this.downloadsDir, expectedFileName),
      url,
      startTime: Date.now(),
      expectedFileName,
      browserType,
      windowId,
    };

    this.activeDownloads.set(streamId, state);

    return { streamId, expectedFileName };
  }

  /**
   * Check the progress of a download by examining the filesystem.
   * Looks for .crdownload (Chrome) or .download (Safari) files.
   */
  public checkDownloadProgress(streamId: string): DownloadState | null {
    const state = this.activeDownloads.get(streamId);
    if (!state) {
      return null;
    }

    // Check various possible file states
    const baseName = state.expectedFileName;
    const possiblePaths = this.getPossibleDownloadPaths(baseName, state.browserType);

    // First check if the final file exists (download completed)
    for (const finalPath of possiblePaths.final) {
      if (fs.existsSync(finalPath)) {
        const stats = fs.statSync(finalPath);
        state.status = 'completed';
        state.totalBytesDownloaded = stats.size;
        state.totalBytesExpected = stats.size;
        state.filePath = finalPath;
        state.fileName = path.basename(finalPath);
        return state;
      }
    }

    // Check for in-progress files
    for (const inProgressPath of possiblePaths.inProgress) {
      if (fs.existsSync(inProgressPath)) {
        const stats = fs.statSync(inProgressPath);
        state.status = 'running';
        state.totalBytesDownloaded = stats.size;
        state.filePath = inProgressPath;

        // For Safari .download bundles, try to read expected size from Info.plist
        if (inProgressPath.endsWith('.download')) {
          const expectedSize = this.getSafariDownloadExpectedSize(inProgressPath);
          if (expectedSize > 0) {
            state.totalBytesExpected = expectedSize;
          }
        }

        return state;
      }
    }

    // If no files found but download was recently registered, it might still be starting
    const timeSinceStart = Date.now() - state.startTime;
    if (timeSinceStart < 10000) {
      // Within 10 seconds
      state.status = 'pending';
      return state;
    }

    // Download might have failed or file was saved with a different name
    // Try to find recently created files matching the pattern
    const recentFile = this.findRecentDownload(baseName, state.startTime);
    if (recentFile) {
      const stats = fs.statSync(recentFile);
      state.status = 'completed';
      state.totalBytesDownloaded = stats.size;
      state.totalBytesExpected = stats.size;
      state.filePath = recentFile;
      state.fileName = path.basename(recentFile);
      return state;
    }

    // If still nothing found after some time, mark as error
    if (timeSinceStart > 30000) {
      state.status = 'error';
      state.error = 'Download file not found. It may have been saved with a different name or cancelled.';
    }

    return state;
  }

  /**
   * Get download state without updating (for simple lookups)
   */
  public getDownloadState(streamId: string): DownloadState | undefined {
    return this.activeDownloads.get(streamId);
  }

  /**
   * Get all tracked downloads
   */
  public getAllDownloads(): DownloadState[] {
    return Array.from(this.activeDownloads.values());
  }

  /**
   * Remove a download from tracking
   */
  public removeDownload(streamId: string): void {
    this.activeDownloads.delete(streamId);
  }

  /**
   * Clean up old downloads (older than 1 hour)
   */
  public cleanupOldDownloads(): void {
    const oneHourAgo = Date.now() - 60 * 60 * 1000;
    for (const [streamId, state] of this.activeDownloads.entries()) {
      if (state.startTime < oneHourAgo) {
        this.activeDownloads.delete(streamId);
      }
    }
  }

  private getPossibleDownloadPaths(
    baseName: string,
    browserType?: string
  ): { final: string[]; inProgress: string[] } {
    const final: string[] = [];
    const inProgress: string[] = [];

    // Add the exact filename
    final.push(path.join(this.downloadsDir, baseName));

    // Add numbered variants (browser adds -1, -2, etc for duplicates)
    const { name, ext } = path.parse(baseName);
    for (let i = 1; i <= 10; i++) {
      final.push(path.join(this.downloadsDir, `${name} (${i})${ext}`));
      final.push(path.join(this.downloadsDir, `${name}-${i}${ext}`));
    }

    // Chrome uses .crdownload for in-progress
    if (!browserType || browserType === 'chrome' || browserType === 'edge') {
      inProgress.push(path.join(this.downloadsDir, `${baseName}.crdownload`));
      for (let i = 1; i <= 10; i++) {
        inProgress.push(path.join(this.downloadsDir, `${name} (${i})${ext}.crdownload`));
        inProgress.push(path.join(this.downloadsDir, `${name}-${i}${ext}.crdownload`));
      }
    }

    // Safari uses .download bundle for in-progress
    if (!browserType || browserType === 'safari') {
      inProgress.push(path.join(this.downloadsDir, `${baseName}.download`));
      for (let i = 1; i <= 10; i++) {
        inProgress.push(path.join(this.downloadsDir, `${name} (${i})${ext}.download`));
        inProgress.push(path.join(this.downloadsDir, `${name}-${i}${ext}.download`));
      }
    }

    return { final, inProgress };
  }

  private getSafariDownloadExpectedSize(downloadBundlePath: string): number {
    try {
      const plistPath = path.join(downloadBundlePath, 'Info.plist');
      if (fs.existsSync(plistPath)) {
        // Safari's download plist contains DownloadEntryProgressTotalToLoad
        const content = fs.readFileSync(plistPath, 'utf8');
        const match = content.match(
          /<key>DownloadEntryProgressTotalToLoad<\/key>\s*<integer>(\d+)<\/integer>/
        );
        if (match) {
          return parseInt(match[1], 10);
        }
      }
    } catch {
      // Ignore errors reading plist
    }
    return 0;
  }

  private findRecentDownload(baseName: string, afterTime: number): string | null {
    try {
      const files = fs.readdirSync(this.downloadsDir);
      const { name, ext } = path.parse(baseName);

      // Look for files that match the base name pattern
      const candidates = files.filter(file => {
        // Match exact name or numbered variants
        if (file === baseName) return true;
        if (file.startsWith(name) && file.endsWith(ext)) return true;
        return false;
      });

      // Find the most recently modified file that was created after our download started
      let bestMatch: { path: string; mtime: number } | null = null;
      for (const candidate of candidates) {
        const fullPath = path.join(this.downloadsDir, candidate);
        try {
          const stats = fs.statSync(fullPath);
          const mtime = stats.mtimeMs;
          if (mtime >= afterTime && (!bestMatch || mtime > bestMatch.mtime)) {
            bestMatch = { path: fullPath, mtime };
          }
        } catch {
          // Skip files we can't stat
        }
      }

      return bestMatch?.path || null;
    } catch {
      return null;
    }
  }

  private deriveNameFromUrl(rawUrl: string): string | null {
    try {
      const parsed = new URL(rawUrl);
      const pathname = parsed.pathname || '';
      const lastSegment = pathname.split('/').filter(Boolean).pop();
      if (lastSegment) {
        // Decode URL encoding and sanitize
        const decoded = decodeURIComponent(lastSegment);
        const sanitized = decoded.replace(/[<>:"/\\|?*]/g, '_');
        return sanitized || null;
      }
      return null;
    } catch {
      return null;
    }
  }

  private buildStreamId(fileName: string, url: string, sessionId: string): string {
    const safeName = fileName.replace(/[^a-zA-Z0-9_-]+/g, '_').substring(0, 30);
    const hash = Math.abs(
      Array.from(url + sessionId).reduce(
        (acc, char) => ((acc << 5) - acc + char.charCodeAt(0)) | 0,
        0
      )
    ).toString(36);
    return `download-${safeName}-${hash}`;
  }
}
