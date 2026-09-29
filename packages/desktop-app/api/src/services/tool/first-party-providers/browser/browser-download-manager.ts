import { resolveSessionPath } from '../../../chat/session-path-resolver';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';

import type { FileStorageManager } from '../../../core/file-storage-manager';

export interface DownloadState {
  streamId: string;
  status: 'pending' | 'running' | 'completed' | 'error';
  totalBytesDownloaded: number;
  totalBytesExpected: number;
  fileName: string;
  filePath: string;
  url: string;
  /** Chrome downloads API ID (when available) */
  downloadId?: number;
  /** Smoothed bytes/sec estimate based on filesize deltas */
  averageBytesPerSecond?: number;
  error?: string;
  startTime: number;
  /** The expected filename (without .crdownload) */
  expectedFileName: string;
  /** Browser type for tracking (chrome uses .crdownload, safari uses .download) */
  browserType?: 'chrome' | 'safari' | 'edge' | 'firefox';
  /** Browser window ID where the download was initiated */
  windowId?: string;
  /** Browser tab ID where the download was initiated */
  tabId?: string;
  /** Agent/session identifiers for resolving session storage */
  agentId: string;
  sessionId: string;
  /** Session download directory and stored file path */
  sessionDownloadsDir: string;
  sessionFilePath?: string;
  storedInSession?: boolean;
  /** Speed sampling */
  lastSampleBytes?: number;
  lastSampleTimestamp?: number;
  expectedSizeSource?: 'head' | 'safari' | 'inline' | 'unknown';
}

interface RegisterDownloadOptions {
  url: string;
  fileName?: string;
  agentId: string;
  sessionId: string;
  browserType?: 'chrome' | 'safari' | 'edge' | 'firefox';
  windowId?: string;
  tabId?: string;
}

interface ResolveDownloadStateOptions {
  streamId?: string;
  windowId?: string;
  tabId?: string | number;
  agentId?: string;
  sessionId?: string;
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
  private downloadsDir: string | null = null;

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {}

  public getDownloadsDir(): string {
    if (!this.downloadsDir) {
      this.downloadsDir = this.resolveDownloadsDir();
    }
    return this.downloadsDir;
  }

  private resolveDownloadsDir(): string {
    try {
      const { app } = require('electron');
      if (app?.getPath) {
        const downloadsPath = app.getPath('downloads');
        if (typeof downloadsPath === 'string' && downloadsPath.trim().length > 0) {
          return downloadsPath;
        }
      }
    } catch {
      // ignore, fallback below
    }
    return path.join(os.homedir(), 'Downloads');
  }

  /**
   * Register a download that was triggered in a native browser.
   * This creates a tracking entry that can be checked later.
   */
  public registerDownload(options: RegisterDownloadOptions): {
    streamId: string;
    expectedFileName: string;
  } {
    const { url, fileName, agentId, sessionId, browserType = 'chrome', windowId, tabId } = options;
    const downloadsDir = this.getDownloadsDir();

    const expectedFileName = fileName || this.deriveNameFromUrl(url) || 'download';
    const streamId = this.buildStreamId(expectedFileName, url, sessionId);
    const sessionDownloadsDir = this.getSessionDownloadsDirectory(agentId, sessionId);

    const state: DownloadState = {
      streamId,
      status: 'pending',
      totalBytesDownloaded: 0,
      totalBytesExpected: 0,
      fileName: expectedFileName,
      filePath: path.join(downloadsDir, expectedFileName),
      url,
      startTime: Date.now(),
      expectedFileName,
      browserType,
      windowId,
      tabId: this.normalizeId(tabId),
      agentId,
      sessionId,
      sessionDownloadsDir,
    };

    this.activeDownloads.set(streamId, state);

    return { streamId, expectedFileName };
  }

  /**
   * Attach a Chrome downloads API ID to an existing download.
   */
  public attachDownloadId(streamId: string, downloadId: number): void {
    const state = this.activeDownloads.get(streamId);
    if (!state) {
      return;
    }
    state.downloadId = downloadId;
    if (state.status === 'pending') {
      state.status = 'running';
    }
  }

  /**
   * Update download metadata from external progress sources.
   */
  public updateDownloadMetadata(
    streamId: string,
    updates: Partial<
      Pick<
        DownloadState,
        | 'status'
        | 'totalBytesDownloaded'
        | 'totalBytesExpected'
        | 'fileName'
        | 'expectedFileName'
        | 'filePath'
        | 'error'
      >
    >
  ): void {
    const state = this.activeDownloads.get(streamId);
    if (!state) {
      return;
    }
    const normalizedUpdates = Object.fromEntries(
      Object.entries(updates).filter(([, value]) => value !== undefined)
    ) as typeof updates;
    Object.assign(state, normalizedUpdates);
    if (typeof normalizedUpdates.totalBytesDownloaded === 'number') {
      this.updateSpeedEstimate(state, normalizedUpdates.totalBytesDownloaded);
    }
  }

  /**
   * Prepare a target path inside the session downloads directory.
   * Returns an absolute path and stores it on the download state.
   */
  public prepareSessionFilePath(streamId: string, preferredFileName?: string): string {
    const state = this.getStateOrThrow(streamId);
    const preferred =
      preferredFileName && preferredFileName.trim().length > 0
        ? preferredFileName.trim()
        : state.expectedFileName;
    const baseName = preferred ? path.basename(preferred) : 'download';
    const targetPath =
      state.sessionFilePath && this.isPathWithin(state.sessionFilePath, state.sessionDownloadsDir)
        ? state.sessionFilePath
        : this.buildUniqueSessionPath(state.sessionDownloadsDir, baseName);
    state.sessionFilePath = targetPath;
    return targetPath;
  }

  /**
   * Mark a download as completed using a file already saved in the session folder.
   */
  public finalizeSessionDownload(
    streamId: string,
    storedPath: string,
    totalBytes: number,
    fileName?: string
  ): DownloadState {
    const state = this.getStateOrThrow(streamId);
    state.status = 'completed';
    state.storedInSession = true;
    state.sessionFilePath = storedPath;
    state.filePath = storedPath;
    state.fileName = fileName ?? path.basename(storedPath);
    state.totalBytesDownloaded = totalBytes;
    state.totalBytesExpected = totalBytes;
    this.updateSpeedEstimate(state, totalBytes);
    return state;
  }

  /**
   * Update expected total size if we can determine it (e.g., via HEAD request or Safari plist)
   */
  public updateExpectedSize(
    streamId: string,
    totalBytes: number,
    source: DownloadState['expectedSizeSource'] = 'unknown'
  ): void {
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
      return;
    }
    const state = this.activeDownloads.get(streamId);
    if (!state) {
      return;
    }
    state.totalBytesExpected = totalBytes;
    state.expectedSizeSource = source ?? 'unknown';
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

    if (state.storedInSession && state.sessionFilePath && fs.existsSync(state.sessionFilePath)) {
      const stats = fs.statSync(state.sessionFilePath);
      state.status = 'completed';
      state.totalBytesDownloaded = stats.size;
      state.totalBytesExpected = stats.size;
      state.filePath = state.sessionFilePath;
      state.fileName = path.basename(state.sessionFilePath);
      this.updateSpeedEstimate(state, stats.size);
      return state;
    }

    // Check various possible file states
    const baseName = state.expectedFileName;
    const possiblePaths = this.getPossibleDownloadPaths(baseName, state.browserType);

    // First check if the final file exists (download completed)
    for (const finalPath of possiblePaths.final) {
      if (fs.existsSync(finalPath)) {
        const stats = fs.statSync(finalPath);
        const sessionPath = this.ensureSessionCopy(state, finalPath);
        state.status = 'completed';
        state.totalBytesDownloaded = stats.size;
        state.totalBytesExpected = stats.size;
        state.filePath = sessionPath;
        state.fileName = path.basename(sessionPath);
        this.updateSpeedEstimate(state, stats.size);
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
            this.updateExpectedSize(state.streamId, expectedSize, 'safari');
          }
        }

        this.updateSpeedEstimate(state, stats.size);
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
      const sessionPath = this.ensureSessionCopy(state, recentFile);
      state.status = 'completed';
      state.totalBytesDownloaded = stats.size;
      state.totalBytesExpected = stats.size;
      state.filePath = sessionPath;
      state.fileName = path.basename(sessionPath);
      this.updateSpeedEstimate(state, stats.size);
      return state;
    }

    // If still nothing found after some time, mark as error
    if (timeSinceStart > 30000) {
      state.status = 'error';
      state.error =
        'Download file not found. It may have been saved with a different name or cancelled.';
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
   * Resolve a tracked download from explicit stream ID or runtime context.
   * Prefers active downloads (pending/running) and most recent start time.
   */
  public resolveDownloadState(options: ResolveDownloadStateOptions): DownloadState | null {
    const requestedStreamId = this.normalizeId(options.streamId);
    if (requestedStreamId) {
      const byStreamId = this.activeDownloads.get(requestedStreamId);
      if (byStreamId) {
        return byStreamId;
      }
    }

    const requestedWindowId = this.normalizeId(options.windowId);
    const requestedTabId = this.normalizeId(options.tabId);
    const requestedAgentId = this.normalizeId(options.agentId);
    const requestedSessionId = this.normalizeId(options.sessionId);

    const byContext = Array.from(this.activeDownloads.values()).filter(state => {
      if (requestedAgentId && state.agentId !== requestedAgentId) return false;
      if (requestedSessionId && state.sessionId !== requestedSessionId) return false;
      if (requestedWindowId && state.windowId !== requestedWindowId) return false;
      if (requestedTabId && state.tabId !== requestedTabId) return false;
      return true;
    });
    const byContextBest = this.pickBestCandidate(byContext);
    if (byContextBest) {
      return byContextBest;
    }

    if (requestedStreamId) {
      const byWindowLikeStream = this.pickBestCandidate(
        Array.from(this.activeDownloads.values()).filter(
          state =>
            (!requestedAgentId || state.agentId === requestedAgentId) &&
            (!requestedSessionId || state.sessionId === requestedSessionId) &&
            state.windowId === requestedStreamId
        )
      );
      if (byWindowLikeStream) {
        return byWindowLikeStream;
      }

      const byTabLikeStream = this.pickBestCandidate(
        Array.from(this.activeDownloads.values()).filter(
          state =>
            (!requestedAgentId || state.agentId === requestedAgentId) &&
            (!requestedSessionId || state.sessionId === requestedSessionId) &&
            state.tabId === requestedStreamId
        )
      );
      if (byTabLikeStream) {
        return byTabLikeStream;
      }
    }

    if (requestedAgentId && requestedSessionId) {
      const byAgentSession = this.pickBestCandidate(
        Array.from(this.activeDownloads.values()).filter(
          state => state.agentId === requestedAgentId && state.sessionId === requestedSessionId
        )
      );
      if (byAgentSession) {
        return byAgentSession;
      }
    }

    return null;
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
    const downloadsDir = this.getDownloadsDir();

    // Add the exact filename
    final.push(path.join(downloadsDir, baseName));

    // Add numbered variants (browser adds -1, -2, etc for duplicates)
    const { name, ext } = path.parse(baseName);
    for (let i = 1; i <= 10; i++) {
      final.push(path.join(downloadsDir, `${name} (${i})${ext}`));
      final.push(path.join(downloadsDir, `${name}-${i}${ext}`));
    }

    // Chrome uses .crdownload for in-progress
    if (!browserType || browserType === 'chrome' || browserType === 'edge') {
      inProgress.push(path.join(downloadsDir, `${baseName}.crdownload`));
      for (let i = 1; i <= 10; i++) {
        inProgress.push(path.join(downloadsDir, `${name} (${i})${ext}.crdownload`));
        inProgress.push(path.join(downloadsDir, `${name}-${i}${ext}.crdownload`));
      }
    }

    // Safari uses .download bundle for in-progress
    if (!browserType || browserType === 'safari') {
      inProgress.push(path.join(downloadsDir, `${baseName}.download`));
      for (let i = 1; i <= 10; i++) {
        inProgress.push(path.join(downloadsDir, `${name} (${i})${ext}.download`));
        inProgress.push(path.join(downloadsDir, `${name}-${i}${ext}.download`));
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
      const downloadsDir = this.getDownloadsDir();
      const files = fs.readdirSync(downloadsDir);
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
        const fullPath = path.join(downloadsDir, candidate);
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

  private getSessionDownloadsDirectory(agentId: string, sessionId: string): string {
    try {
      const sessionPath = resolveSessionPath(this.storageManager, {
        agentId,
        sessionId,
        ensureDirectory: true,
      });
      const downloadsDir = path.join(sessionPath, 'downloads');
      fs.mkdirSync(downloadsDir, { recursive: true });
      return downloadsDir;
    } catch {
      const fallback = path.join(os.tmpdir(), 'aglit-downloads', agentId, sessionId);
      fs.mkdirSync(fallback, { recursive: true });
      return fallback;
    }
  }

  private ensureSessionCopy(state: DownloadState, sourcePath: string): string {
    const normalizedSource = path.resolve(sourcePath);
    const downloadsDir = state.sessionDownloadsDir;
    const baseName = path.basename(normalizedSource);

    if (this.isPathWithin(normalizedSource, downloadsDir)) {
      state.sessionFilePath = normalizedSource;
      state.storedInSession = true;
      return normalizedSource;
    }

    const targetPath =
      state.sessionFilePath && this.isPathWithin(state.sessionFilePath, downloadsDir)
        ? state.sessionFilePath
        : this.buildUniqueSessionPath(downloadsDir, baseName);

    try {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.copyFileSync(normalizedSource, targetPath);
      state.sessionFilePath = targetPath;
      state.storedInSession = true;
      return targetPath;
    } catch (error) {
      console.warn('⚠️ [BrowserDownloadManager] Failed to copy download to session folder:', error);
      return normalizedSource;
    }
  }

  private isPathWithin(target: string, parent: string): boolean {
    const normalizedTarget = path.resolve(target);
    const normalizedParent = path.resolve(parent);
    return (
      normalizedTarget === normalizedParent ||
      normalizedTarget.startsWith(`${normalizedParent}${path.sep}`)
    );
  }

  private buildUniqueSessionPath(dir: string, fileName: string): string {
    const { name, ext } = path.parse(fileName);
    let candidate = path.join(dir, fileName);
    let counter = 1;
    while (fs.existsSync(candidate)) {
      candidate = path.join(dir, `${name} (${counter})${ext}`);
      counter += 1;
    }
    return candidate;
  }

  private normalizeId(value: unknown): string | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(Math.trunc(value));
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
    return undefined;
  }

  private getStateOrThrow(streamId: string): DownloadState {
    const state = this.activeDownloads.get(streamId);
    if (!state) {
      throw new Error(`Download not found for stream ID: ${streamId}`);
    }
    return state;
  }

  private updateSpeedEstimate(state: DownloadState, currentBytes: number): void {
    const now = Date.now();
    if (state.lastSampleBytes !== undefined && state.lastSampleTimestamp) {
      const deltaBytes = currentBytes - state.lastSampleBytes;
      const deltaMs = now - state.lastSampleTimestamp;
      if (deltaBytes >= 0 && deltaMs > 0) {
        const instantaneous = (deltaBytes * 1000) / deltaMs;
        const smoothing = 0.4;
        state.averageBytesPerSecond =
          typeof state.averageBytesPerSecond === 'number' &&
          Number.isFinite(state.averageBytesPerSecond)
            ? state.averageBytesPerSecond * (1 - smoothing) + instantaneous * smoothing
            : instantaneous;
      }
    }
    state.lastSampleBytes = currentBytes;
    state.lastSampleTimestamp = now;
  }

  private pickBestCandidate(states: DownloadState[]): DownloadState | null {
    if (states.length === 0) {
      return null;
    }
    const ranked = [...states].sort((a, b) => {
      const rankA = this.statusRank(a.status);
      const rankB = this.statusRank(b.status);
      if (rankA !== rankB) {
        return rankA - rankB;
      }
      return b.startTime - a.startTime;
    });
    return ranked[0] ?? null;
  }

  private statusRank(status: DownloadState['status']): number {
    if (status === 'running' || status === 'pending') return 0;
    if (status === 'completed') return 1;
    return 2;
  }
}
