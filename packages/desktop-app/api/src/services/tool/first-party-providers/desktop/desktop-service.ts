import { container, inject, injectable } from 'tsyringe';
import * as fs from 'fs';
import * as path from 'path';
import {
  RecordingState,
  DesktopSessionRecord,
  DisplayInfo,
  CoordinateValidation,
  DesktopWindow,
  ClickType,
  MenuSelectionRequest,
  MenuStructureRequest,
  MenuItemNode,
  DesktopApplicationLaunchOptions,
  DesktopApplicationLaunchResult,
  RunningApplicationInfo,
  AccessibilityTreeRequest,
  AccessibilityTreeResponse,
} from './types';
import { FileStorageManager } from '../../../core/file-storage-manager';
import { ERROR_MESSAGES } from './constants';
import { IDesktopAutomation } from './platforms/IDesktopAutomation';
import { MacOSDesktopAutomation } from './platforms/macos/MacOSDesktopAutomation';
import { WindowsDesktopAutomation } from './platforms/windows/WindowsDesktopAutomation';
import { LinuxDesktopAutomation } from './platforms/linux/LinuxDesktopAutomation';
import { DesktopCapturerService } from '../../../core/desktop-capturer-service';
import { LiveStreamStateService } from '../../../live-stream/live-stream-state-service';
import { sanitizeStreamId } from '../../../../utils/stream-snapshot-utils';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

/**
 * Desktop Service - Manages desktop automation state and utilities
 * Uses platform-specific automation implementations via the IDesktopAutomation interface
 */
@injectable()
export class DesktopService {
  private recordings: Map<string, RecordingState> = new Map();
  private automation: IDesktopAutomation;
  private sessionHistory: Map<string, Map<string, DesktopSessionRecord>> = new Map(); // agentId -> Map<sessionId, record>
  private storageManager: FileStorageManager;
  private automationPrewarmPromise: Promise<void> | null = null;
  public desktopCapturerService: DesktopCapturerService | null = null;
  private liveStreamStateService: LiveStreamStateService | null = null;

  constructor(
    @inject('StorageManager') storageManager: FileStorageManager = new FileStorageManager(),
    desktopCapturerService?: DesktopCapturerService,
    @inject(LiveStreamStateService) liveStreamStateService?: LiveStreamStateService
  ) {
    this.storageManager = storageManager;
    this.desktopCapturerService = desktopCapturerService || null;
    this.liveStreamStateService = liveStreamStateService ?? null;
    if (!this.liveStreamStateService) {
      this.liveStreamStateService = this.resolveLiveStreamStateService();
    }
    // Factory pattern: create platform-specific automation implementation
    this.automation = this.createPlatformAutomation();
    verboseLog(
      `🖥️  [DesktopService] Initialized with ${this.automation.getAutomationMethod()} automation`
    );
    this.startAutomationPrewarm();
  }

  private resolveLiveStreamStateService(): LiveStreamStateService | null {
    try {
      const service = container.resolve(LiveStreamStateService);
      this.liveStreamStateService = service;
      return service;
    } catch (error) {
      console.warn('⚠️ [DesktopService] Failed to resolve LiveStreamStateService:', error);
      try {
        const fallback = new LiveStreamStateService(this.storageManager);
        container.registerInstance(LiveStreamStateService, fallback);
        if (!container.isRegistered('LiveStreamStateService')) {
          container.registerInstance('LiveStreamStateService', fallback);
        }
        this.liveStreamStateService = fallback;
        return fallback;
      } catch (fallbackError) {
        console.warn(
          '⚠️ [DesktopService] Unable to create fallback LiveStreamStateService instance:',
          fallbackError
        );
        return null;
      }
    }
  }

  /**
   * Factory method to create platform-specific automation implementation
   */
  private createPlatformAutomation(): IDesktopAutomation {
    switch (process.platform) {
      case 'darwin':
        return new MacOSDesktopAutomation();
      case 'win32':
        return new WindowsDesktopAutomation();
      case 'linux':
        return new LinuxDesktopAutomation();
      default:
        throw new Error(
          `Unsupported platform: ${process.platform}. Desktop automation is only available on macOS, Windows, and Linux.`
        );
    }
  }

  private getMacAutomation(): MacOSDesktopAutomation | null {
    return this.automation instanceof MacOSDesktopAutomation ? this.automation : null;
  }

  private startAutomationPrewarm(): void {
    if (typeof this.automation.prewarm === 'function') {
      this.automationPrewarmPromise = this.automation.prewarm().catch(error => {
        console.warn('⚠️  [DesktopService] Desktop automation prewarm failed:', error);
        throw error;
      });
    }
  }

  /**
   * Check if desktop automation is available on this platform
   */
  async isAvailable(): Promise<boolean> {
    return await this.automation.isAvailable();
  }

  /**
   * Get the automation method being used
   */
  getAutomationMethod(): string {
    return this.automation.getAutomationMethod();
  }

  /**
   * Get all connected displays information
   */
  async getDisplays(): Promise<DisplayInfo[]> {
    return await this.automation.getDisplays();
  }

  /**
   * Retrieve currently open desktop windows, optionally filtered by app identifier
   */
  async getWindows(appIdentifier?: string): Promise<DesktopWindow[]> {
    return await this.automation.getWindows(appIdentifier);
  }

  /**
   * Find a window by its ID, optionally scoped to a bundle ID
   */
  async getWindowById(windowId: number, bundleId?: string): Promise<DesktopWindow | null> {
    const windows = await this.getWindows(bundleId);
    const match = windows.find(window => window.id === windowId);
    return match ?? null;
  }

  /**
   * Focus a specific window
   */
  async focusWindow(
    appIdentifier: string,
    windowId: number,
    processName: string
  ): Promise<boolean> {
    this.checkPlatformSupported();
    return await this.automation.focusWindow(windowId, appIdentifier, processName);
  }

  /**
   * Set window position and/or size
   */
  async setWindowBounds(
    windowId: number,
    bundleId: string,
    bounds: { x: number; y: number; width: number; height: number },
    ensureVisible: boolean = true
  ): Promise<boolean> {
    this.checkPlatformSupported();

    // If ensureVisible is true, adjust bounds to ensure window is on screen
    const adjustedBounds = { ...bounds };
    if (ensureVisible) {
      const displays = await this.getDisplays();
      const primaryDisplay = displays.find(d => d.primary) || displays[0];
      if (primaryDisplay) {
        const { bounds: screenBounds } = primaryDisplay;

        // Ensure window is not off-screen to the left or top
        adjustedBounds.x = Math.max(screenBounds.x, adjustedBounds.x);
        adjustedBounds.y = Math.max(screenBounds.y, adjustedBounds.y);

        // Ensure window is not off-screen to the right or bottom
        // Leave at least 100px visible
        const maxX = screenBounds.x + screenBounds.width - 100;
        const maxY = screenBounds.y + screenBounds.height - 100;
        adjustedBounds.x = Math.min(maxX, adjustedBounds.x);
        adjustedBounds.y = Math.min(maxY, adjustedBounds.y);

        // Ensure width and height fit on screen
        adjustedBounds.width = Math.min(adjustedBounds.width, screenBounds.width);
        adjustedBounds.height = Math.min(adjustedBounds.height, screenBounds.height);
      }
    }

    return await this.automation.setWindowBounds(windowId, bundleId, adjustedBounds);
  }

  /**
   * Validate coordinates are within screen bounds
   */
  async validateCoordinates(x: number, y: number): Promise<CoordinateValidation> {
    const displays = await this.getDisplays();

    // Check if coordinates fall within any display
    for (const display of displays) {
      const { bounds } = display;
      if (
        x >= bounds.x &&
        x < bounds.x + bounds.width &&
        y >= bounds.y &&
        y < bounds.y + bounds.height
      ) {
        return { valid: true };
      }
    }

    // If not within any display, provide suggestion
    const totalBounds = displays.reduce(
      (acc, display) => ({
        minX: Math.min(acc.minX, display.bounds.x),
        minY: Math.min(acc.minY, display.bounds.y),
        maxX: Math.max(acc.maxX, display.bounds.x + display.bounds.width),
        maxY: Math.max(acc.maxY, display.bounds.y + display.bounds.height),
      }),
      { minX: 0, minY: 0, maxX: 0, maxY: 0 }
    );

    return {
      valid: false,
      reason: ERROR_MESSAGES.INVALID_COORDINATES,
      suggestedBounds: totalBounds,
    };
  }

  /**
   * Register a new screen recording
   */
  registerRecording(sessionId: string, state: RecordingState): void {
    this.recordings.set(sessionId, state);
    verboseLog(
      `🎥 [DesktopService] Registered recording for session ${sessionId} (PID: ${state.pid})`
    );
  }

  /**
   * Get active recording for a session
   */
  getRecording(sessionId: string): RecordingState | undefined {
    return this.recordings.get(sessionId);
  }

  /**
   * Remove recording from tracking
   */
  removeRecording(sessionId: string): void {
    this.recordings.delete(sessionId);
    verboseLog(`🗑️  [DesktopService] Removed recording for session ${sessionId}`);
  }

  /**
   * Get all active recordings
   */
  getAllRecordings(): RecordingState[] {
    return Array.from(this.recordings.values());
  }

  /**
   * Stop a recording by killing its process
   */
  async stopRecording(pid: number): Promise<void> {
    try {
      // Send SIGINT to gracefully stop the recording
      process.kill(pid, 'SIGINT');
      verboseLog(`⏹️  [DesktopService] Sent stop signal to recording process ${pid}`);

      // Wait a bit for the process to finish
      await new Promise(resolve => setTimeout(resolve, 1000));
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err && err.code === 'ESRCH') {
        console.warn(
          `⚠️ [DesktopService] Recording process ${pid} already exited before stop signal.`
        );
        return;
      }
      console.error(`❌ [DesktopService] Failed to stop recording process ${pid}:`, error);
      throw error;
    }
  }

  /**
   * Cleanup all recordings (called on shutdown)
   */
  async cleanupAllRecordings(): Promise<void> {
    const recordings = this.getAllRecordings();

    for (const recording of recordings) {
      try {
        await this.stopRecording(recording.pid);
        this.removeRecording(recording.sessionId);
      } catch (error) {
        console.error(
          `⚠️ [DesktopService] Failed to cleanup recording for session ${recording.sessionId}:`,
          error
        );
      }
    }

    verboseLog(`🧹 [DesktopService] Cleaned up ${recordings.length} recordings`);
  }

  /**
   * Check if current platform is supported for desktop automation
   */
  checkPlatformSupported(): void {
    const supported = ['darwin', 'win32', 'linux'];
    if (!supported.includes(process.platform)) {
      throw new Error(`Desktop automation is not supported on platform: ${process.platform}`);
    }
  }

  /**
   * @deprecated Use checkPlatformSupported() instead
   * Kept for backwards compatibility
   */
  checkMacOS(): void {
    if (process.platform !== 'darwin') {
      throw new Error(ERROR_MESSAGES.NOT_MACOS);
    }
  }

  /**
   * Click at screen coordinates
   * Delegates to platform-specific automation implementation
   */
  async click(x: number, y: number, clickType: ClickType): Promise<void> {
    return await this.automation.click(x, y, clickType);
  }

  /**
   * Type text with optional delay between characters
   * Delegates to platform-specific automation implementation
   */
  async type(text: string, delay: number = 0): Promise<void> {
    return await this.automation.type(text, delay);
  }

  /**
   * Move cursor to coordinates
   * Delegates to platform-specific automation implementation
   */
  async moveCursor(x: number, y: number): Promise<void> {
    return await this.automation.moveCursor(x, y);
  }

  /**
   * Scroll in a direction
   * Delegates to platform-specific automation implementation
   */
  async scroll(amount: number, direction: 'up' | 'down' | 'left' | 'right'): Promise<void> {
    return await this.automation.scroll(amount, direction);
  }

  /**
   * Drag from one point to another
   * Delegates to platform-specific automation implementation
   */
  async drag(fromX: number, fromY: number, toX: number, toY: number): Promise<void> {
    return await this.automation.drag(fromX, fromY, toX, toY);
  }

  /**
   * Get cursor position
   * Delegates to platform-specific automation implementation
   */
  async getCursorPosition(): Promise<{ x: number; y: number }> {
    return await this.automation.getCursorPosition();
  }

  async openApplicationWithAutomation(
    options: DesktopApplicationLaunchOptions
  ): Promise<DesktopApplicationLaunchResult | null> {
    const macAutomation = this.getMacAutomation();
    if (macAutomation && typeof macAutomation.openApplication === 'function') {
      return await macAutomation.openApplication(options);
    }
    return null;
  }

  async closeApplication(bundleId: string): Promise<void> {
    const macAutomation = this.getMacAutomation();
    if (macAutomation && typeof macAutomation.closeApplication === 'function') {
      return await macAutomation.closeApplication(bundleId);
    }
    throw new Error('closeApplication is only supported on macOS');
  }

  async listRunningApplications(): Promise<RunningApplicationInfo[] | null> {
    const macAutomation = this.getMacAutomation();
    if (macAutomation && typeof macAutomation.listRunningApplications === 'function') {
      return await macAutomation.listRunningApplications();
    }
    return null;
  }

  async getAccessibilityTree(
    request: AccessibilityTreeRequest
  ): Promise<AccessibilityTreeResponse | null> {
    const macAutomation = this.getMacAutomation();
    if (macAutomation && typeof macAutomation.getAccessibilityTree === 'function') {
      return await macAutomation.getAccessibilityTree(request);
    }
    return null;
  }

  /**
   * Select a menu item on the target application or system menu bar
   */
  async selectMenuItem(request: MenuSelectionRequest): Promise<boolean> {
    return await this.automation.selectMenuItem(request);
  }

  /**
   * Inspect menu structure metadata for grounding and planning
   */
  async getMenuStructure(request: MenuStructureRequest): Promise<MenuItemNode[]> {
    return await this.automation.getMenuStructure(request);
  }

  /**
   * Session history management methods
   */

  private getAgentHistoryMap(agentId: string): Map<string, DesktopSessionRecord> {
    let history = this.sessionHistory.get(agentId);
    if (!history) {
      history = new Map();
      this.sessionHistory.set(agentId, history);
      // Load persisted history from disk
      this.loadSessionHistoryFromDisk(agentId, history);
    }
    return history;
  }

  private getSessionHistoryFilePath(agentId: string): string {
    const storageManager = this.storageManager as FileStorageManager;
    const userDataRoot = storageManager.userDataPath;
    const historyDir = path.join(userDataRoot, '.desktop-session-history');
    if (!fs.existsSync(historyDir)) {
      fs.mkdirSync(historyDir, { recursive: true });
    }
    return path.join(historyDir, `${agentId}.json`);
  }

  private loadSessionHistoryFromDisk(
    agentId: string,
    history: Map<string, DesktopSessionRecord>
  ): void {
    try {
      const historyPath = this.getSessionHistoryFilePath(agentId);
      if (fs.existsSync(historyPath)) {
        const data = fs.readFileSync(historyPath, 'utf-8');
        const records: DesktopSessionRecord[] = JSON.parse(data);
        for (const record of records) {
          history.set(record.sessionId, record);
        }
        verboseLog(
          `📂 [DesktopService] Loaded ${records.length} session records for agent ${agentId}`
        );
      }
    } catch (error) {
      console.warn(`⚠️ [DesktopService] Failed to load session history for ${agentId}:`, error);
    }
  }

  private saveSessionHistoryToDisk(agentId: string): void {
    try {
      const history = this.sessionHistory.get(agentId);
      if (!history || history.size === 0) {
        return;
      }

      const records = Array.from(history.values());
      const historyPath = this.getSessionHistoryFilePath(agentId);
      fs.writeFileSync(historyPath, JSON.stringify(records, null, 2), 'utf-8');
      verboseLog(
        `💾 [DesktopService] Saved ${records.length} session records for agent ${agentId}`
      );
    } catch (error) {
      console.warn(`⚠️ [DesktopService] Failed to save session history for ${agentId}:`, error);
    }
  }

  /**
   * Register session start in history
   */
  registerSessionStart(
    sessionId: string,
    agentId: string,
    appName?: string,
    bundleId?: string,
    display?: number
  ): void {
    const history = this.getAgentHistoryMap(agentId);
    const record: DesktopSessionRecord = {
      sessionId,
      agentId,
      startTime: new Date().toISOString(),
      status: 'active',
      appName,
      bundleId,
      display,
    };
    history.set(sessionId, record);
    this.saveSessionHistoryToDisk(agentId);
    verboseLog(`📝 [DesktopService] Registered session start: ${sessionId}`);
  }

  /**
   * Finalize session with recording paths
   */
  finalizeSession(
    sessionId: string,
    agentId: string,
    recordingPath?: string,
    thumbnailPath?: string,
    status: 'ended' | 'failed' = 'ended'
  ): void {
    const history = this.getAgentHistoryMap(agentId);
    let record = history.get(sessionId);

    if (!record) {
      // Create record if it doesn't exist
      record = {
        sessionId,
        agentId,
        startTime: new Date().toISOString(),
        status,
      };
      history.set(sessionId, record);
    }

    const endTime = new Date();
    record.endTime = endTime.toISOString();
    record.status = status;
    record.recordingPath = recordingPath;
    record.thumbnailPath = thumbnailPath;

    if (record.startTime) {
      const startTime = new Date(record.startTime);
      record.duration = Math.round((endTime.getTime() - startTime.getTime()) / 1000);
    }

    this.saveSessionHistoryToDisk(agentId);
    verboseLog(`✅ [DesktopService] Finalized session: ${sessionId}`);
  }

  /**
   * Get all sessions for an agent
   */
  getAgentSessions(agentId: string): DesktopSessionRecord[] {
    const history = this.getAgentHistoryMap(agentId);
    return Array.from(history.values()).sort(
      (a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime()
    );
  }

  /**
   * Get a specific session
   */
  getSession(sessionId: string, agentId: string): DesktopSessionRecord | undefined {
    const history = this.getAgentHistoryMap(agentId);
    return history.get(sessionId);
  }

  /**
   * Get all sessions across all agents
   */
  getAllSessions(): DesktopSessionRecord[] {
    const allSessions: DesktopSessionRecord[] = [];
    for (const history of this.sessionHistory.values()) {
      allSessions.push(...Array.from(history.values()));
    }
    return allSessions.sort(
      (a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime()
    );
  }

  /**
   * Get session folder path for desktop recordings
   */
  getSessionFolderPath(sessionId: string, agentId: string): string {
    if (!agentId) {
      throw new Error('Agent ID is required for desktop session management');
    }
    return this.storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'desktop'],
      { ensureDirectory: true }
    );
  }

  /**
   * Generate session asset URI for a file
   */
  generateSessionAssetUri(sessionId: string, agentId: string, filename: string): string {
    const encodedAgent = encodeURIComponent(agentId);
    const encodedSession = encodeURIComponent(sessionId);
    const encodedFilename = encodeURIComponent(filename);
    return `/session-assets/${encodedAgent}/${encodedSession}/desktop/${encodedFilename}`;
  }

  /**
   * Generate thumbnail from video using ffmpeg
   */
  async generateThumbnail(videoPath: string, outputPath: string): Promise<boolean> {
    try {
      const { execFile } = require('child_process');
      const { promisify } = require('util');
      const execFileAsync = promisify(execFile);

      // Extract first frame at 1 second into the video
      await execFileAsync('ffmpeg', [
        '-i',
        videoPath,
        '-ss',
        '00:00:01',
        '-vframes',
        '1',
        '-vf',
        'scale=320:-1',
        '-y',
        outputPath,
      ]);

      return fs.existsSync(outputPath);
    } catch (error) {
      console.warn(`⚠️ [DesktopService] Failed to generate thumbnail:`, error);
      return false;
    }
  }

  private sanitizeFilenameSegment(value: string | undefined, fallback: string): string {
    const normalized = (value ?? fallback).replace(/[^a-zA-Z0-9-_]+/g, '_');
    const condensed = normalized.replace(/_+/g, '_').replace(/^_+|_+$/g, '');
    return condensed.length > 0 ? condensed.toLowerCase() : fallback;
  }

  private async synthesizeVideoFromImage(
    imagePath: string,
    outputPath: string,
    options?: {
      durationSeconds?: number;
      maxWidth?: number;
      fps?: number;
      preset?: string;
      crf?: number;
      maxBitrateKbps?: number;
    }
  ): Promise<boolean> {
    try {
      const { execFile } = require('child_process');
      const { promisify } = require('util');
      const execFileAsync = promisify(execFile);

      const durationSeconds = Math.min(Math.max(options?.durationSeconds ?? 2, 1), 10);
      const maxWidth = Math.max(Math.floor(options?.maxWidth ?? 1280), 320);
      const fps = Math.min(Math.max(options?.fps ?? 12, 6), 30);
      const preset = options?.preset ?? 'medium';
      const crf = Math.max(12, Math.min(options?.crf ?? 20, 40));
      const maxBitrateKbps = options?.maxBitrateKbps && options.maxBitrateKbps > 0
        ? Math.min(Math.floor(options.maxBitrateKbps), 50000)
        : null;

      await execFileAsync('ffmpeg', [
        '-y',
        '-loop',
        '1',
        '-i',
        imagePath,
        '-vf',
        `scale='min(${maxWidth},iw)':-2,setsar=1,pad=ceil(iw/2)*2:ceil(ih/2)*2`,
        '-c:v',
        'libx264',
        '-preset',
        preset,
        '-crf',
        String(crf),
        '-profile:v',
        'high',
        '-tune',
        'stillimage',
        ...(maxBitrateKbps
          ? ['-maxrate', `${maxBitrateKbps}k`, '-bufsize', `${Math.max(maxBitrateKbps * 2, 1000)}k`]
          : []),
        '-r',
        String(fps),
        '-t',
        String(durationSeconds),
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        outputPath,
      ]);

      return fs.existsSync(outputPath);
    } catch (error) {
      console.warn('⚠️ [DesktopService] Failed to synthesize desktop recording via ffmpeg:', error);
      return false;
    }
  }

  private async copyThumbnailFromImage(imagePath: string, outputPath: string): Promise<boolean> {
    try {
      await fs.promises.copyFile(imagePath, outputPath);
      return true;
    } catch (error) {
      console.warn('⚠️ [DesktopService] Failed to copy desktop thumbnail image:', error);
      return false;
    }
  }

  private async locateDesktopRecordingAssets(
    sessionId: string,
    agentId: string
  ): Promise<{ recordingHostPath?: string; thumbnailHostPath?: string }> {
    try {
      const sessionPath = this.getSessionFolderPath(sessionId, agentId);
      const entries = await fs.promises.readdir(sessionPath);

      let latestVideo: { path: string; mtime: number } | null = null;
      let latestThumbnail: { path: string; mtime: number } | null = null;

      for (const entry of entries) {
        const absolutePath = path.join(sessionPath, entry);
        let stats: fs.Stats;
        try {
          stats = await fs.promises.stat(absolutePath);
        } catch {
          continue;
        }
        if (!stats.isFile()) {
          continue;
        }
        const extension = path.extname(entry).toLowerCase();
        if (['.mp4', '.mov', '.webm', '.m4v', '.mpg', '.mpeg'].includes(extension)) {
          if (!latestVideo || stats.mtimeMs > latestVideo.mtime) {
            latestVideo = { path: absolutePath, mtime: stats.mtimeMs };
          }
          continue;
        }
        if (['.png', '.jpg', '.jpeg', '.webp'].includes(extension)) {
          if (!latestThumbnail || stats.mtimeMs > latestThumbnail.mtime) {
            latestThumbnail = { path: absolutePath, mtime: stats.mtimeMs };
          }
        }
      }

      return {
        recordingHostPath: latestVideo?.path,
        thumbnailHostPath: latestThumbnail?.path,
      };
    } catch (error) {
      console.warn(
        `⚠️ [DesktopService] Failed to locate desktop recording assets for ${sessionId}:`,
        error
      );
      return {};
    }
  }

  async ensureDesktopRecordingAssetsFromImage(
    sessionId: string,
    agentId: string,
    streamId: string,
    imagePath?: string | null,
    options?: {
      videoFilename?: string;
      thumbnailFilename?: string;
      maxWidth?: number;
      durationSeconds?: number;
      fps?: number;
      preset?: string;
      crf?: number;
      maxBitrateKbps?: number;
    }
  ): Promise<{ recordingPath?: string; thumbnailPath?: string; durationMs?: number } | null> {
    const existing = await this.locateDesktopRecordingAssets(sessionId, agentId);
    let recordingPath: string | undefined;
    let thumbnailPath: string | undefined;
    let recordingDurationMs: number | undefined;
    const sessionPath = this.getSessionFolderPath(sessionId, agentId);

    if (existing.recordingHostPath && fs.existsSync(existing.recordingHostPath)) {
      recordingPath = this.generateSessionAssetUri(
        sessionId,
        agentId,
        path.basename(existing.recordingHostPath)
      );
    }
    if (existing.thumbnailHostPath && fs.existsSync(existing.thumbnailHostPath)) {
      thumbnailPath = this.generateSessionAssetUri(
        sessionId,
        agentId,
        path.basename(existing.thumbnailHostPath)
      );
    }

    const hasExistingAssets = Boolean(recordingPath && thumbnailPath);

    // CRITICAL: Use sanitizeStreamId from stream-snapshot-utils to match frame persistence
    // Frame persistence uses sanitizeStreamId(), not sanitizeFilenameSegment()
    const sanitizedStreamId = sanitizeStreamId(streamId);
    const frameAssetsDir = this.storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'live-streams', sanitizedStreamId, 'frames'],
      { ensureDirectory: false }
    );

    console.log(`🎬 [DesktopService] Video synthesis starting for stream: ${streamId}`);
    console.log(`🎬 [DesktopService]   Original streamId: "${streamId}"`);
    console.log(`🎬 [DesktopService]   Sanitized streamId: "${sanitizedStreamId}"`);
    console.log(`🎬 [DesktopService]   Frame directory: ${frameAssetsDir}`);

    const frameFiles = await this.collectFrameFiles(frameAssetsDir);

    console.log(`🎬 [DesktopService]   Found ${frameFiles.length} frame files`);
    if (frameFiles.length > 0) {
      console.log(`🎬 [DesktopService]   First frame: ${frameFiles[0]}, Last frame: ${frameFiles[frameFiles.length - 1]}`);
    }

    if (frameFiles.length > 1 && frameAssetsDir) {
      const frameExtension = this.resolveFrameExtension(frameFiles);
      const startIndex = this.extractFrameIndex(frameFiles[0]);
      const fps = this.inferFrameRate(frameFiles.length, options?.durationSeconds, options?.fps);
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const baseName = this.sanitizeFilenameSegment(streamId, 'app');
      const videoFilename =
        typeof options?.videoFilename === 'string' && options.videoFilename.trim().length > 0
          ? options.videoFilename.trim()
          : `${baseName}-${timestamp}.mp4`;
      const thumbnailFilename =
        typeof options?.thumbnailFilename === 'string' && options.thumbnailFilename.trim().length > 0
          ? options.thumbnailFilename.trim()
          : `${baseName}-${timestamp}.png`;
      const videoHostPath = path.join(sessionPath, videoFilename);
      const thumbnailHostPath = path.join(sessionPath, thumbnailFilename);

      console.log(
        `🎬 [DesktopService]   Synthesizing video from frames:\n` +
          `🎬 [DesktopService]     Frames dir: ${frameAssetsDir}\n` +
          `🎬 [DesktopService]     Pattern: frame-%06d.${frameExtension}\n` +
          `🎬 [DesktopService]     Start index: ${startIndex}\n` +
          `🎬 [DesktopService]     Output: ${videoHostPath}\n` +
          `🎬 [DesktopService]     FPS: ${fps} Max width: ${options?.maxWidth ?? 'default'}`
      );

      const synthStart = Date.now();
      const synthesizedVideo = await this.synthesizeVideoFromFrames(
        frameAssetsDir,
        frameExtension,
        startIndex,
        videoHostPath,
        {
          fps,
          maxWidth: options?.maxWidth,
          preset: options?.preset,
          crf: options?.crf,
          maxBitrateKbps: options?.maxBitrateKbps,
        }
      );
      console.log(
        `🎬 [DesktopService]   Video synthesis ${synthesizedVideo ? 'completed' : 'failed'} in ${Date.now() - synthStart}ms`
      );

      if (synthesizedVideo) {
        recordingPath = this.generateSessionAssetUri(sessionId, agentId, videoFilename);
        recordingDurationMs = Math.round((frameFiles.length / Math.max(fps, 1)) * 1000);
        const firstFramePath = path.join(frameAssetsDir, frameFiles[0]);
        const synthesizedThumbnail = await this.copyThumbnailFromImage(firstFramePath, thumbnailHostPath);
        if (synthesizedThumbnail) {
          thumbnailPath = this.generateSessionAssetUri(sessionId, agentId, thumbnailFilename);
        }
        await this.cleanupFrameDirectory(frameAssetsDir, frameFiles);
        if (recordingPath) {
          this.promoteRecordingAsset(agentId, sessionId, streamId, {
            recordingPath,
            thumbnailPath,
            durationMs: recordingDurationMs,
          });
        }
      } else {
        await fs.promises.rm(videoHostPath, { force: true }).catch(() => {});
      }

      if (recordingPath || thumbnailPath) {
        this.finalizeSession(sessionId, agentId, recordingPath, thumbnailPath);
        return {
          recordingPath: recordingPath ?? undefined,
          thumbnailPath: thumbnailPath ?? undefined,
          durationMs: recordingDurationMs,
        };
      }
    }

    const hasSource = imagePath && fs.existsSync(imagePath);
    if (!hasSource) {
      if (hasExistingAssets) {
        this.finalizeSession(sessionId, agentId, recordingPath, thumbnailPath);
        return { recordingPath, thumbnailPath };
      }
      return null;
    }

    const sourceExt = path.extname(imagePath!).toLowerCase();
    const isImageSource = ['.png', '.jpg', '.jpeg', '.webp'].includes(sourceExt);
    const isVideoSource = ['.mp4', '.mov', '.webm', '.m4v', '.mpg', '.mpeg'].includes(sourceExt);

    if (!isImageSource && !isVideoSource) {
      return hasExistingAssets ? { recordingPath, thumbnailPath } : null;
    }

    if (isVideoSource) {
      const originalExtension = path.extname(imagePath!) || '.mp4';
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const baseName = this.sanitizeFilenameSegment(streamId, 'app');
      const videoFilename = `${baseName}-${timestamp}${originalExtension}`;
      const hostVideoPath = path.join(sessionPath, videoFilename);

      await fs.promises.mkdir(path.dirname(hostVideoPath), { recursive: true });
      await fs.promises.copyFile(imagePath!, hostVideoPath);

      recordingPath = this.generateSessionAssetUri(sessionId, agentId, videoFilename);
      if (!thumbnailPath && existing.thumbnailHostPath && fs.existsSync(existing.thumbnailHostPath)) {
        thumbnailPath = this.generateSessionAssetUri(
          sessionId,
          agentId,
          path.basename(existing.thumbnailHostPath)
        );
      }

      if (recordingPath) {
        this.promoteRecordingAsset(agentId, sessionId, streamId, {
          recordingPath,
          thumbnailPath,
        });
      }

      this.finalizeSession(sessionId, agentId, recordingPath, thumbnailPath);

      return {
        recordingPath,
        thumbnailPath,
      };
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const baseName = this.sanitizeFilenameSegment(streamId, 'app');
    const videoFilename =
      typeof options?.videoFilename === 'string' && options.videoFilename.trim().length > 0
        ? options.videoFilename.trim()
        : `${baseName}-${timestamp}.mp4`;
    const thumbnailFilename =
      typeof options?.thumbnailFilename === 'string' && options.thumbnailFilename.trim().length > 0
        ? options.thumbnailFilename.trim()
        : `${baseName}-${timestamp}.png`;
    const videoHostPath = path.join(sessionPath, videoFilename);
    const thumbnailHostPath = path.join(sessionPath, thumbnailFilename);

    let synthesizedVideo = false;
    let synthesizedThumbnail = false;

    synthesizedVideo = await this.synthesizeVideoFromImage(imagePath!, videoHostPath, {
      durationSeconds: options?.durationSeconds,
      maxWidth: options?.maxWidth,
      fps: options?.fps,
      preset: options?.preset,
      crf: options?.crf,
      maxBitrateKbps: options?.maxBitrateKbps,
    });
    if (!synthesizedVideo) {
      await fs.promises.rm(videoHostPath, { force: true }).catch(() => {});
    }

    synthesizedThumbnail = await this.copyThumbnailFromImage(imagePath!, thumbnailHostPath);
    if (!synthesizedThumbnail) {
      await fs.promises.rm(thumbnailHostPath, { force: true }).catch(() => {});
    }

    if (synthesizedVideo) {
      recordingPath = this.generateSessionAssetUri(sessionId, agentId, videoFilename);
    }
    if (synthesizedThumbnail) {
      thumbnailPath = this.generateSessionAssetUri(sessionId, agentId, thumbnailFilename);
    }

    if (!recordingPath && thumbnailPath) {
      recordingPath = thumbnailPath;
    }

    if (!recordingPath && !thumbnailPath) {
      return null;
    }

    if (synthesizedVideo && recordingPath) {
      this.promoteRecordingAsset(agentId, sessionId, streamId, {
        recordingPath,
        thumbnailPath,
        durationMs: recordingDurationMs,
      });
    }

    this.finalizeSession(sessionId, agentId, recordingPath, thumbnailPath);

    return {
      recordingPath: recordingPath ?? undefined,
      thumbnailPath: thumbnailPath ?? undefined,
      durationMs: recordingDurationMs,
    };
  }

  private promoteRecordingAsset(
    agentId: string,
    sessionId: string,
    streamId: string,
    asset: { recordingPath: string; thumbnailPath?: string | null; durationMs?: number }
  ): void {
    try {
      const liveStreamStateService =
        this.liveStreamStateService ?? this.resolveLiveStreamStateService();
      if (!liveStreamStateService) {
        return;
      }
      const { recordingPath, thumbnailPath, durationMs } = asset;
      if (!recordingPath || recordingPath.trim().length === 0) {
        return;
      }
      liveStreamStateService.promoteRecordingAsset(agentId, sessionId, streamId, {
        recordingPath,
        thumbnailPath: thumbnailPath ?? undefined,
        durationMs,
      });
    } catch (error) {
      console.warn('⚠️ [DesktopService] Failed to promote synthesized recording asset:', error);
    }
  }

  private async collectFrameFiles(framesDir?: string): Promise<string[]> {
    if (!framesDir) {
      console.log('🎬 [DesktopService] collectFrameFiles: No frames directory provided');
      return [];
    }
    try {
      // Check if directory exists
      if (!fs.existsSync(framesDir)) {
        console.log(`🎬 [DesktopService] collectFrameFiles: Directory does not exist: ${framesDir}`);
        return [];
      }

      const entries = await fs.promises.readdir(framesDir, { withFileTypes: true });
      const frameFiles = entries
        .filter(entry => entry.isFile() && entry.name.startsWith('frame-'))
        .map(entry => entry.name)
        .sort();

      console.log(`🎬 [DesktopService] collectFrameFiles: Found ${frameFiles.length} files in ${framesDir}`);
      if (entries.length !== frameFiles.length) {
        console.log(`🎬 [DesktopService] collectFrameFiles: Total files in directory: ${entries.length}`);
      }

      return frameFiles;
    } catch (error) {
      console.error(`🎬 [DesktopService] collectFrameFiles: Error reading directory ${framesDir}:`, error);
      return [];
    }
  }

  private resolveFrameExtension(frameFiles: string[]): string {
    for (const name of frameFiles) {
      const ext = path.extname(name).toLowerCase().replace('.', '');
      if (ext) {
        return ext;
      }
    }
    return 'png';
  }

  private extractFrameIndex(fileName: string): number {
    const match = fileName.match(/frame-(\d+)\.[^.]+$/);
    if (match && match[1]) {
      const parsed = Number.parseInt(match[1], 10);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    return 0;
  }

  private inferFrameRate(frameCount: number, durationSeconds?: number, requestedFps?: number): number {
    const fallback = requestedFps && Number.isFinite(requestedFps) ? requestedFps : 6;
    if (frameCount <= 1) {
      return Math.max(1, Math.min(Math.round(fallback), 30));
    }
    if (durationSeconds && durationSeconds > 0) {
      const inferred = frameCount / durationSeconds;
      return Math.max(1, Math.min(Math.round(inferred), 30));
    }
    return Math.max(1, Math.min(Math.round(fallback), 30));
  }

  private async synthesizeVideoFromFrames(
    framesDir: string,
    extension: string,
    startIndex: number,
    outputPath: string,
    options: {
      fps: number;
      maxWidth?: number;
      preset?: string;
      crf?: number;
      maxBitrateKbps?: number;
    }
  ): Promise<boolean> {
    try {
      const { execFile } = require('child_process');
      const { promisify } = require('util');
      const execFileAsync = promisify(execFile);

      const fps = Math.max(1, Math.min(Math.round(options.fps), 30));
      const maxWidth = Math.max(Math.floor(options.maxWidth ?? 1280), 320);
      const preset = options.preset ?? 'medium';
      const crf = Math.max(12, Math.min(options.crf ?? 20, 40));
      const maxBitrateKbps = options.maxBitrateKbps && options.maxBitrateKbps > 0
        ? Math.min(Math.floor(options.maxBitrateKbps), 50000)
        : null;
      const patternPath = path.join(framesDir, `frame-%06d.${extension}`).replace(/\\/g, '/');

      console.log(`🎬 [DesktopService] Synthesizing video from frames:`);
      console.log(`🎬 [DesktopService]   Frames dir: ${framesDir}`);
      console.log(`🎬 [DesktopService]   Pattern: frame-%06d.${extension}`);
      console.log(`🎬 [DesktopService]   Start index: ${startIndex}`);
      console.log(`🎬 [DesktopService]   Output: ${outputPath}`);
      console.log(`🎬 [DesktopService]   FPS: ${fps}, Max width: ${maxWidth}`);

      const ffmpegArgs = [
        '-y',
        '-framerate',
        String(fps),
        '-start_number',
        String(startIndex),
        '-i',
        patternPath,
        '-vf',
        `scale='min(${maxWidth},iw)':-2,setsar=1,pad=ceil(iw/2)*2:ceil(ih/2)*2`,
        '-c:v',
        'libx264',
        '-preset',
        preset,
        '-crf',
        String(crf),
        '-profile:v',
        'high',
        '-tune',
        'animation',
        ...(maxBitrateKbps
          ? ['-maxrate', `${maxBitrateKbps}k`, '-bufsize', `${Math.max(maxBitrateKbps * 2, 1000)}k`]
          : []),
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-r',
        String(fps),
        outputPath,
      ];

      console.log(
        `🎬 [DesktopService]   ffmpeg command: ffmpeg ${ffmpegArgs
          .map(arg => (arg.includes(' ') ? `'${arg}'` : arg))
          .join(' ')}`
      );

      const ffmpegStart = Date.now();
      const { stdout, stderr } = await execFileAsync('ffmpeg', ffmpegArgs, {
        maxBuffer: 10 * 1024 * 1024,
      });
      if (stdout && stdout.trim().length > 0) {
        console.log(`🎬 [DesktopService]   ffmpeg stdout: ${stdout.trim().slice(0, 1000)}`);
      }
      if (stderr && stderr.trim().length > 0) {
        console.log(`🎬 [DesktopService]   ffmpeg stderr: ${stderr.trim().slice(0, 2000)}`);
      }
      console.log(
        `🎬 [DesktopService]   ffmpeg completed in ${Date.now() - ffmpegStart}ms for ${outputPath}`
      );

      const videoExists = fs.existsSync(outputPath);
      if (videoExists) {
        const stats = fs.statSync(outputPath);
        console.log(`✅ [DesktopService] Video synthesized successfully: ${outputPath}`);
        console.log(`✅ [DesktopService]   File size: ${(stats.size / 1024 / 1024).toFixed(2)} MB`);
      } else {
        console.error(`❌ [DesktopService] Video file not created: ${outputPath}`);
      }

      return videoExists;
    } catch (error) {
      console.error('❌ [DesktopService] Failed to synthesize desktop recording from frames via ffmpeg:', error);
      if (error && typeof error === 'object' && 'stderr' in error) {
        console.error('❌ [DesktopService] FFmpeg stderr:', error.stderr);
      }
      return false;
    }
  }

  private async cleanupFrameDirectory(_framesDir: string, _frameFiles: string[]): Promise<void> {
    // Preserve frame files so we can re-synthesize longer recordings or debug frame deltas later.
    return;
  }
}
