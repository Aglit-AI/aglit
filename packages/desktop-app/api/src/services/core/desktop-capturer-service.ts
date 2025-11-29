import { exec } from 'child_process';
import { type NativeImage, type Screen } from 'electron';
import { promises as fs } from 'fs';
import { container, singleton } from 'tsyringe';
import { promisify } from 'util';

import { enumerateWindows } from './window-enumerator';
import { CliCaptureWorker } from './cli-capture-worker';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;

const execAsync = promisify(exec);
const EMPTY_FRAME_WARNING_THRESHOLD = 5;
const EMPTY_FRAME_ABORT_THRESHOLD = 15;
const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024; // 5 MB per MCP limits
const DEFAULT_JPEG_QUALITY = 60; // keep screenshots lean without complex scaling
const DEFAULT_STREAM_CAPTURE_QUALITY = 85; // Higher quality for WebP (better compression than JPEG)
const CLI_CAPTURE_TIMEOUT_MS = 8000;
const MIN_WINDOW_CAPTURE_EDGE = 48;
const DEFAULT_WINDOW_CAPTURE_WIDTH = 1440;
const DEFAULT_WINDOW_CAPTURE_HEIGHT = 900;
const MAX_WINDOW_CAPTURE_DIMENSION = 4096;
const AUTO_FOCUS_FAILURE_THRESHOLD = 2;
const AUTO_FOCUS_INTERVAL_MS = 2000;

export interface WindowInfo {
  id: string;
  numericId?: number;
  title?: string;
  name: string;
  appName: string;
  bundleId: string;
  ownerName: string;
  isOnScreen: boolean;
  frontmost?: boolean;
  bounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

type WindowCaptureRequest = {
  id?: string;
  numericId?: number | string;
  title?: string;
  name?: string;
  appName?: string;
  bundleId?: string;
  bounds?: { x?: number; y?: number; width: number; height: number };
  isOnScreen?: boolean;
};

export interface CaptureOptions {
  format?: 'webp' | 'jpeg' | 'png';
  quality?: number; // 0-100 for WebP/JPEG (default: 85 for WebP high quality with better compression)
  width?: number; // Max width for scaling (default: 800)
  height?: number; // Max height for scaling (default: 450)
  allowFocus?: boolean; // When true, capture may temporarily focus/activate the app window
}

export interface CaptureFrame {
  data: string; // base64-encoded image
  metadata: {
    timestamp: number;
    windowId: string;
    appName: string;
    windowName: string;
    [key: string]: any;
  };
  format: 'webp' | 'jpeg' | 'png';
}

type FrameListener = (frame: CaptureFrame) => void;

interface CaptureSession {
  sessionKey: string;
  targetType: 'window' | 'display';
  windowId?: string;
  windowNumericId?: number | string;
  windowBounds?: { width: number; height: number } | null;
  windowIsOnScreen?: boolean;
  displayId?: number | string;
  displaySourceId?: string;
  appName: string;
  windowName: string;
  bundleId?: string;
  listeners: Set<FrameListener>;
  format: 'webp' | 'jpeg' | 'png';
  quality: number;
  frameCount: number;
  captureInterval?: NodeJS.Timeout;
  isCapturing: boolean;
  thumbnailSize: { width: number; height: number };
  consecutiveFailures: number; // Track consecutive capture failures
  suspendedUntil?: number;
  lastFocusAttempt?: number;
  allowAutoFocus?: boolean;
  captureIntervalMs: number; // Capture interval in ms (default 2000 = 0.5 FPS)
}

type CaptureHealthStatus = 'healthy' | 'degraded';

interface CaptureHealthRecord {
  status: CaptureHealthStatus;
  reason?: string;
  updatedAt: number;
}

@singleton()
export class DesktopCapturerService {
  private captureSessions: Map<string, CaptureSession> = new Map();
  private desktopCapturer: any = null;
  private isElectronContext = false;
  private systemPreferences: any = null;
  private shell: any = null;
  private screen: Screen | null = null;
  private screenPermissionWarningLogged = false;
  private screenPermissionRequestPending = false;
  private lastPermissionStatus: string | null = null; // Track permission changes
  private latestFrames = new Map<
    string,
    { buffer: Buffer; format: 'webp' | 'jpeg' | 'png'; timestamp: number }
  >();
  private captureHealth = new Map<string, CaptureHealthRecord>();
  private captureStats = new Map<string, { totalFrames: number }>();
  private healthLoggerInterval: NodeJS.Timeout | null = null;

  private getSourcesQueue: Promise<any> = Promise.resolve();
  private cliCaptureQueue: Promise<void> = Promise.resolve();
  private cliCaptureWorker: CliCaptureWorker | null = null;

  // Cache getSources() results to reduce repeated calls
  private getSourcesCache: {
    result: Electron.DesktopCapturerSource[] | null;
    timestamp: number;
    cacheKey: string | null;
  } = { result: null, timestamp: 0, cacheKey: null };
  private readonly GET_SOURCES_CACHE_TTL_MS = 5000; // 5 seconds cache

  // Exponential backoff for getSources() failures
  private getSourcesFailureCount = 0;
  private getSourcesBackoffUntil = 0;

  constructor() {
    try {
      // Check if we're in Electron context
      const electron = require('electron');
      this.desktopCapturer = electron.desktopCapturer;
      this.systemPreferences = electron.systemPreferences ?? null;
      this.shell = electron.shell ?? null;
      this.screen = electron.screen ?? null;
      this.isElectronContext = true;
      verboseLog('✅ [DesktopCapturerService] Initialized in Electron context');

      // Trigger accessibility permission request on first launch
      this.requestAccessibilityPermissions();

      this.healthLoggerInterval = setInterval(() => {
        this.logHealthSnapshot();
      }, 30_000);
      this.healthLoggerInterval.unref?.();
    } catch (error) {
      verboseLog('ℹ️  [DesktopCapturerService] Electron APIs unavailable; CLI capture only');
    }
  }

  private queueGetSources(
    options: Electron.SourcesOptions
  ): Promise<Electron.DesktopCapturerSource[]> {
    const executeGetSources = async () => {
      if (!this.desktopCapturer) {
        throw new Error('desktopCapturer not available');
      }

      // Create cache key from options
      const cacheKey = JSON.stringify({
        types: options.types,
        thumbnailSize: options.thumbnailSize,
      });

      // Check if we have a valid cached result
      const now = Date.now();
      if (
        this.getSourcesCache.cacheKey === cacheKey &&
        this.getSourcesCache.result !== null &&
        now - this.getSourcesCache.timestamp < this.GET_SOURCES_CACHE_TTL_MS
      ) {
        verboseLog(
          `📦 [DesktopCapturerService] Using cached getSources() result (age: ${now - this.getSourcesCache.timestamp}ms)`
        );
        return this.getSourcesCache.result;
      }

      // Check exponential backoff
      if (now < this.getSourcesBackoffUntil) {
        const waitMs = this.getSourcesBackoffUntil - now;
        verboseLog(
          `⏸️  [DesktopCapturerService] getSources() in backoff, waiting ${waitMs}ms (failures: ${this.getSourcesFailureCount})`
        );
        throw new Error(
          `getSources() in exponential backoff due to ${this.getSourcesFailureCount} consecutive failures. Retry after ${waitMs}ms.`
        );
      }

      try {
        const sources = await this.desktopCapturer.getSources(options);

        // Success - reset failure count and update cache
        this.getSourcesFailureCount = 0;
        this.getSourcesBackoffUntil = 0;
        this.getSourcesCache = {
          result: sources,
          timestamp: now,
          cacheKey,
        };

        verboseLog(
          `✅ [DesktopCapturerService] getSources() succeeded, cached ${sources.length} sources`
        );
        return sources;
      } catch (error) {
        // Failure - increment count and set backoff
        this.getSourcesFailureCount++;
        // Exponential backoff: 1s, 2s, 4s, 8s, 16s, max 30s
        const backoffMs = Math.min(1000 * Math.pow(2, this.getSourcesFailureCount - 1), 30000);
        this.getSourcesBackoffUntil = now + backoffMs;

        console.warn(
          `⚠️ [DesktopCapturerService] getSources() failed (attempt ${this.getSourcesFailureCount}), backing off for ${backoffMs}ms:`,
          error
        );
        throw error;
      }
    };

    this.getSourcesQueue = this.getSourcesQueue.then(executeGetSources, executeGetSources);
    return this.getSourcesQueue;
  }

  private enqueueCliCapture<T>(label: string, task: () => Promise<T>): Promise<T> {
    const runTask = async () => {
      verboseLog(`📸 [DesktopCapturerService] CLI queue start → ${label}`);
      try {
        return await task();
      } finally {
        verboseLog(`✅ [DesktopCapturerService] CLI queue end → ${label}`);
      }
    };

    const queued = this.cliCaptureQueue.then(runTask, runTask);
    this.cliCaptureQueue = queued.then(
      () => undefined,
      () => undefined
    );
    return queued;
  }

  /**
   * Request accessibility permissions by attempting to use System Events
   * This will trigger macOS permission dialog if not already granted
   * Non-blocking - continues immediately regardless of permission state
   */
  private requestAccessibilityPermissions(): void {
    // Fire and forget - don't block on permission check
    const script = `tell application "System Events" to get name of first process`;
    const child = require('child_process').exec(`osascript -e '${script}'`);

    // Listen for result but don't block
    child.on('exit', (code: number) => {
      if (code === 0) {
        verboseLog('✅ [DesktopCapturerService] Accessibility permissions granted');
      } else {
        console.warn(
          '⚠️  [DesktopCapturerService] Accessibility permissions not granted - window detection will use pattern matching fallback'
        );
        console.warn(
          '💡 [DesktopCapturerService] To improve accuracy, grant permissions in System Settings > Privacy & Security > Accessibility'
        );
      }
    });

    child.on('error', () => {});
  }

  /**
   * List all available windows that can be captured
   * @param filterBundleId - Optional bundle ID to filter windows (e.g., "com.apple.mail")
   * @param filterAppName - Optional app name to filter windows
   */
  async listWindows(filterBundleId?: string, filterAppName?: string): Promise<WindowInfo[]> {
    if (!this.isElectronContext || !this.desktopCapturer) {
      throw new Error('Desktop capture is only available in Electron context');
    }

    try {
      const getSourcesWithTimeout = async (
        options: Electron.SourcesOptions,
        timeoutMs = 8000
      ): Promise<Electron.DesktopCapturerSource[]> =>
        await new Promise((resolve, reject) => {
          let timeoutHandle: NodeJS.Timeout | null = setTimeout(() => {
            timeoutHandle = null;
            reject(
              new Error(
                `desktopCapturer.getSources timed out after ${timeoutMs}ms. macOS Screen Recording permission may still be disabled for Aglit AI.`
              )
            );
          }, timeoutMs);

          this.queueGetSources(options)
            .then((result: Electron.DesktopCapturerSource[]) => {
              if (timeoutHandle) {
                clearTimeout(timeoutHandle);
                timeoutHandle = null;
              }
              resolve(result);
            })
            .catch((error: unknown) => {
              if (timeoutHandle) {
                clearTimeout(timeoutHandle);
                timeoutHandle = null;
              }
              reject(error);
            });
        });

      // Use desktopCapturer as primary source, enumerateWindows as optional metadata enrichment
      const sources = await getSourcesWithTimeout({
        types: ['window'],
        thumbnailSize: { width: 0, height: 0 },
        fetchWindowIcons: false,
      });

      // Try to get detailed window info from System Events (may timeout/fail)
      // Increased timeout from 3s to 10s to accommodate AppleScript enumeration delays
      let enumeratedWindows: any[] = [];
      try {
        enumeratedWindows = await Promise.race([
          enumerateWindows({
            bundleId: filterBundleId,
            appName: filterAppName,
          }),
          new Promise<any[]>((_, reject) =>
            setTimeout(() => reject(new Error('Window enumeration timed out after 8s')), 8000)
          ),
        ]);
      } catch (enumError) {
        console.warn(
          '⚠️ [DesktopCapturerService] Window enumeration failed, using desktopCapturer only:',
          enumError
        );
      }

      // Create lookup map for enumerated window metadata
      const metadataById = new Map<string, any>();
      for (const window of enumeratedWindows) {
        metadataById.set(window.id, window);
      }

      const normalizedFilter = filterBundleId ? filterBundleId.toLowerCase() : null;
      const normalizedFilterToken = normalizedFilter
        ? normalizedFilter.split(/[.:]/).filter(Boolean).pop() || normalizedFilter
        : null;
      const normalizedAppFilter = filterAppName ? filterAppName.toLowerCase() : null;

      // Filter sources based on Electron's native window list
      const filtered = sources.filter((source: Electron.DesktopCapturerSource) => {
        const metadata = metadataById.get(source.id);
        const sourceName = source.name || '';
        const sourceNameLower = sourceName.toLowerCase();

        // Extract app name from source.name (format: "Window Title - App Name")
        const appNameMatch = sourceName.match(/\s-\s([^-]+)$/);
        const appName = appNameMatch ? appNameMatch[1] : sourceName;
        const appNameLower = appName.toLowerCase();

        // Skip Aglit AI windows
        if (sourceNameLower.includes('aglit ai') || appNameLower.includes('electron')) {
          return false;
        }

        // Apply filters
        if (normalizedFilter) {
          const bundleLower = metadata?.bundleId?.toLowerCase() || '';

          // CRITICAL: Only match bundleId if we have actual metadata
          // Empty bundleId should NOT match anything (was matching everything due to ''.includes('') bug)
          const bundleMatch =
            bundleLower && bundleLower.length > 0
              ? bundleLower.includes(normalizedFilter) || normalizedFilter.includes(bundleLower)
              : false;

          const tokenMatch = normalizedFilterToken
            ? appNameLower.includes(normalizedFilterToken) ||
              sourceNameLower.includes(normalizedFilterToken)
            : false;
          const appMatch =
            appNameLower.includes(normalizedFilter) || sourceNameLower.includes(normalizedFilter);

          // When filtering by bundleId, require bundleId match OR fallback to token/app name pattern matching
          if (!bundleMatch && !appMatch && !tokenMatch) {
            return false;
          }

          // If filtering by a bundle ID pattern (contains dots) but we don't have metadata,
          // allow fallback to app name matching as last resort (e.g., "org.blenderfoundation.blender" → "Blender")
          if (normalizedFilter.includes('.') && (!metadata || !metadata.bundleId)) {
            // Extract last segment of bundle ID as app name (e.g., "blender" from "org.blenderfoundation.blender")
            const bundleAppName = normalizedFilter.split('.').pop() || '';
            const hasAppNameMatch =
              bundleAppName &&
              (appNameLower.includes(bundleAppName) || sourceNameLower.includes(bundleAppName));

            if (!hasAppNameMatch) {
              console.warn(
                `⚠️ [DesktopCapturerService] Filtering by bundle ID "${normalizedFilter}" but window "${sourceName}" has no metadata and app name doesn't match - skipping`
              );
              return false;
            } else {
              verboseLog(
                `✅ [DesktopCapturerService] Fallback match for "${normalizedFilter}": window "${sourceName}" matched by app name (no metadata available)`
              );
            }
          }
        }

        if (normalizedAppFilter) {
          const bundleLower = metadata?.bundleId?.toLowerCase() || '';
          const titleMatch = sourceNameLower.includes(normalizedAppFilter);
          const appMatch = appNameLower.includes(normalizedAppFilter);
          const bundleMatch = bundleLower.includes(normalizedAppFilter);

          if (!titleMatch && !appMatch && !bundleMatch) {
            return false;
          }
        }

        return true;
      });

      if ((filterBundleId || filterAppName) && filtered.length === 0) {
        console.warn(
          `⚠️ [DesktopCapturerService] No windows matched filter (${
            filterBundleId || filterAppName
          }). Found ${sources.length} total windows, ${enumeratedWindows.length} with metadata`
        );
      }

      return filtered.map((source: Electron.DesktopCapturerSource) => {
        const metadata = metadataById.get(source.id);
        const sourceName = source.name || '';

        // Extract app name from source.name (format: "Window Title - App Name")
        const appNameMatch = sourceName.match(/\s-\s([^-]+)$/);
        const appName = appNameMatch ? appNameMatch[1] : metadata?.appName || sourceName;
        const windowTitle = appNameMatch
          ? sourceName.substring(0, sourceName.lastIndexOf(' - '))
          : sourceName;
        const numericId = parseWindowIdentifier(source.id);

        return {
          id: source.id,
          numericId: numericId ?? undefined,
          title: metadata?.title || windowTitle || appName,
          name: windowTitle || appName,
          appName: appName,
          bundleId: metadata?.bundleId || '',
          ownerName: metadata?.ownerName || appName,
          isOnScreen: metadata?.isOnScreen ?? true,
          frontmost: metadata?.isFrontmost ?? undefined,
          bounds: metadata?.bounds,
        };
      });
    } catch (error) {
      console.error('❌ [DesktopCapturerService] Failed to list windows:', error);
      throw error;
    }
  }

  /**
   * Start capturing frames from a window
   * Returns an unsubscribe function to stop listening
   */
  async startWindowCapture(
    windowId: string,
    listener: FrameListener,
    options: CaptureOptions = {}
  ): Promise<() => Promise<void>> {
    if (!this.isElectronContext || !this.desktopCapturer) {
      throw new Error('Desktop capture is only available in Electron context');
    }

    const format = options.format ?? 'webp';
    const quality = format === 'png' ? 100 : (options.quality ?? DEFAULT_STREAM_CAPTURE_QUALITY);

    let thumbnailWidth = options.width ?? 0;
    let thumbnailHeight = options.height ?? 0;

    const sessionKey = windowId;

    // Check if we already have a session for this window
    let session = this.captureSessions.get(sessionKey);

    let addedListenerDuringSetup = false;
    if (!session) {
      console.log(
        `🎥 [DesktopCapturerService] Creating NEW capture session for window: ${sessionKey}`
      );

      const placeholderSession: CaptureSession = {
        sessionKey,
        targetType: 'window',
        windowId,
        windowNumericId: undefined,
        windowBounds: null,
        windowIsOnScreen: undefined,
        appName: 'Loading...',
        windowName: 'Loading...',
        listeners: new Set([listener]),
        format,
        quality,
        frameCount: 0,
        isCapturing: false,
        thumbnailSize: {
          width: thumbnailWidth && thumbnailWidth > 0 ? Math.round(thumbnailWidth) : 0,
          height: thumbnailHeight && thumbnailHeight > 0 ? Math.round(thumbnailHeight) : 0,
        },
        consecutiveFailures: 0,
        captureIntervalMs: 2000, // Default 0.5 FPS
      };
      addedListenerDuringSetup = true;
      this.captureSessions.set(sessionKey, placeholderSession);
      session = placeholderSession;
      this.logCaptureEvent(session, 'session_start');

      try {
        const windows = await this.listWindows();
        const windowInfo = windows.find(w => w.id === windowId);

        if (!windowInfo) {
          this.captureSessions.delete(sessionKey);
          throw new Error(`Window not found: ${windowId}`);
        }

        if ((!thumbnailWidth || thumbnailWidth <= 0) && windowInfo.bounds?.width) {
          thumbnailWidth = windowInfo.bounds.width;
        }
        if ((!thumbnailHeight || thumbnailHeight <= 0) && windowInfo.bounds?.height) {
          thumbnailHeight = windowInfo.bounds.height;
        }

        const fallbackSize = this.lookupDisplayBounds(session.windowId ?? windowId) ?? {
          width: 1280,
          height: 720,
        };

        const thumbnailSize = {
          width:
            thumbnailWidth && thumbnailWidth > 0 ? Math.round(thumbnailWidth) : fallbackSize.width,
          height:
            thumbnailHeight && thumbnailHeight > 0
              ? Math.round(thumbnailHeight)
              : fallbackSize.height,
        };

        console.log(`📐 [DesktopCapturerService] Window ${windowId} capture size`, thumbnailSize, {
          requestedWidth: options.width,
          requestedHeight: options.height,
        });

        const numericMatch = windowId.match(/window:(\d+):/);
        const parsedNumericId = numericMatch ? Number.parseInt(numericMatch[1], 10) : undefined;
        const macWindowNumber = Number.isFinite(parsedNumericId) ? parsedNumericId : undefined;

        session.windowNumericId = macWindowNumber;
        session.windowBounds = windowInfo.bounds ?? null;
        session.windowIsOnScreen = windowInfo.isOnScreen;
        session.appName = windowInfo.appName;
        session.windowName = windowInfo.name;
        session.thumbnailSize = thumbnailSize;
        session.bundleId = windowInfo.bundleId;
        session.allowAutoFocus = options.allowFocus === true;

        if (session.bundleId && session.allowAutoFocus) {
          await this.focusWindowForCapture(session.bundleId, windowId, session.appName);
          session.lastFocusAttempt = Date.now();
        }

        console.log(`📐 [DesktopCapturerService] Window ${windowId} capture size`, thumbnailSize);
        await this.startCaptureLoop(session);

        verboseLog(`✅ [DesktopCapturerService] Capture session started for ${session.appName}`);
      } catch (error) {
        console.error('❌ [DesktopCapturerService] Failed to start capture:', error);
        this.captureSessions.delete(sessionKey);
        throw error;
      }
    } else {
      console.log(
        `♻️ [DesktopCapturerService] Reusing existing capture session for window: ${sessionKey} (${session.listeners.size} listeners)`
      );
    }

    if (!addedListenerDuringSetup) {
      session.listeners.add(listener);
    }
    verboseLog(
      `👂 [DesktopCapturerService] Added listener to window ${sessionKey} (${session.listeners.size} total)`
    );

    // Return unsubscribe function
    const unsubscribe = async () => {
      const existingSession = this.captureSessions.get(sessionKey);
      if (!existingSession) {
        return;
      }

      existingSession.listeners.delete(listener);
      verboseLog(
        `🔇 [DesktopCapturerService] Removed listener from window ${sessionKey} (${existingSession.listeners.size} remaining)`
      );

      // If no more listeners, stop the capture session
      if (existingSession.listeners.size === 0) {
        await this.stopWindowCapture(sessionKey);
      }
    };

    return unsubscribe;
  }

  async startDisplayCapture(
    displayId: number | string,
    listener: FrameListener,
    options: CaptureOptions = {}
  ): Promise<() => Promise<void>> {
    if (!this.isElectronContext || !this.desktopCapturer) {
      throw new Error('Desktop capture is only available in Electron context');
    }

    const normalizedDisplayId =
      typeof displayId === 'string'
        ? displayId.trim()
        : typeof displayId === 'number' && Number.isFinite(displayId) && displayId > 0
          ? Math.trunc(displayId)
          : 1;
    const displayKey =
      typeof normalizedDisplayId === 'number'
        ? String(normalizedDisplayId)
        : normalizedDisplayId.length > 0
          ? normalizedDisplayId
          : '1';
    const sessionKey = `display:${displayKey}`;
    const format = options.format ?? 'webp';
    const quality = format === 'png' ? 100 : (options.quality ?? DEFAULT_STREAM_CAPTURE_QUALITY);
    const thumbnailSize = this.resolveDisplayThumbnailSize(normalizedDisplayId, options);
    console.log(`📐 [DesktopCapturerService] Display ${displayKey} capture size`, thumbnailSize, {
      requested: options,
    });

    let session = this.captureSessions.get(sessionKey);

    let addedListenerDuringSetup = false;
    if (!session) {
      console.log(
        `🎥 [DesktopCapturerService] Creating NEW capture session for display: ${displayKey}`
      );

      const placeholderSession: CaptureSession = {
        sessionKey,
        targetType: 'display',
        windowId: sessionKey,
        displayId: typeof normalizedDisplayId === 'number' ? normalizedDisplayId : displayKey,
        appName: `Display ${displayKey}`,
        windowName: `Display ${displayKey}`,
        listeners: new Set([listener]),
        format,
        quality,
        frameCount: 0,
        captureInterval: undefined,
        isCapturing: false,
        thumbnailSize,
        consecutiveFailures: 0,
        captureIntervalMs: 2000, // Default 0.5 FPS
      };
      addedListenerDuringSetup = true;
      this.captureSessions.set(sessionKey, placeholderSession);
      session = placeholderSession;
      this.logCaptureEvent(session, 'session_start');

      try {
        await this.startCaptureLoop(session);
        verboseLog(`✅ [DesktopCapturerService] Capture session started for display ${displayKey}`);
      } catch (error) {
        console.error('❌ [DesktopCapturerService] Failed to start display capture:', error);
        this.captureSessions.delete(sessionKey);
        throw error;
      }
    } else {
      console.log(
        `♻️ [DesktopCapturerService] Reusing existing capture session for display: ${displayKey} (${session.listeners.size} listeners)`
      );
    }

    if (!addedListenerDuringSetup) {
      session.listeners.add(listener);
    }
    verboseLog(
      `👂 [DesktopCapturerService] Added listener to display ${displayKey} (${session.listeners.size} total)`
    );

    const unsubscribe = async () => {
      const existingSession = this.captureSessions.get(sessionKey);
      if (!existingSession) {
        return;
      }

      existingSession.listeners.delete(listener);
      verboseLog(
        `🔇 [DesktopCapturerService] Removed listener from display ${displayKey} (${existingSession.listeners.size} remaining)`
      );

      if (existingSession.listeners.size === 0) {
        await this.stopWindowCapture(sessionKey);
      }
    };

    return unsubscribe;
  }

  private resolveDisplayThumbnailSize(
    displayId: number | string,
    options?: CaptureOptions
  ): { width: number; height: number } {
    const optionWidth = options?.width ?? 0;
    const optionHeight = options?.height ?? 0;
    if (optionWidth > 0 && optionHeight > 0) {
      return {
        width: Math.round(optionWidth),
        height: Math.round(optionHeight),
      };
    }

    const bounds = this.lookupDisplayBounds(displayId);
    if (bounds) {
      return bounds;
    }

    // Fallback to a reasonable default rather than 0x0, which yields empty thumbnails
    return { width: 1280, height: 720 };
  }

  private lookupDisplayBounds(
    displayId: number | string
  ): { width: number; height: number } | null {
    if (!this.screen) {
      return null;
    }

    try {
      const displays = this.screen.getAllDisplays();
      if (!displays.length) {
        return null;
      }

      const targetId =
        typeof displayId === 'number'
          ? String(Math.trunc(displayId))
          : typeof displayId === 'string'
            ? displayId.trim()
            : '';

      const selected = displays.find(display => String(display.id) === targetId) ?? displays[0];
      if (!selected?.size) {
        return null;
      }

      const width = Math.max(1, Math.round(selected.size.width));
      const height = Math.max(1, Math.round(selected.size.height));
      return { width, height };
    } catch (error) {
      console.warn('⚠️ [DesktopCapturerService] Failed to resolve display bounds:', error);
      return null;
    }
  }

  private resolveWindowCaptureDimensions(
    windowInfo: WindowCaptureRequest,
    requested?: { width?: number; height?: number }
  ): { width: number; height: number; scaleFactor: number } {
    const bounds = windowInfo.bounds ?? null;
    const hasRequestedWidth =
      typeof requested?.width === 'number' &&
      Number.isFinite(requested.width) &&
      requested.width > 0;
    const hasRequestedHeight =
      typeof requested?.height === 'number' &&
      Number.isFinite(requested.height) &&
      requested.height > 0;

    let width = hasRequestedWidth ? Math.round(requested!.width!) : (bounds?.width ?? 0);
    let height = hasRequestedHeight ? Math.round(requested!.height!) : (bounds?.height ?? 0);

    const aspect =
      bounds && bounds.width > 0 && bounds.height > 0
        ? bounds.width / bounds.height
        : width > 0 && height > 0
          ? width / height
          : null;

    if (width <= 0 && height > 0 && aspect && aspect > 0) {
      width = Math.max(MIN_WINDOW_CAPTURE_EDGE, Math.round(height * aspect));
    } else if (height <= 0 && width > 0 && aspect && aspect > 0) {
      height = Math.max(MIN_WINDOW_CAPTURE_EDGE, Math.round(width / aspect));
    }

    if (width <= 0) {
      width =
        bounds?.width && bounds.width > 0 ? Math.round(bounds.width) : DEFAULT_WINDOW_CAPTURE_WIDTH;
    }
    if (height <= 0) {
      height =
        bounds?.height && bounds.height > 0
          ? Math.round(bounds.height)
          : DEFAULT_WINDOW_CAPTURE_HEIGHT;
    }

    width = Math.max(MIN_WINDOW_CAPTURE_EDGE, width);
    height = Math.max(MIN_WINDOW_CAPTURE_EDGE, height);

    const shouldScaleForRetina = !(hasRequestedWidth && hasRequestedHeight);
    const scaleFactor = shouldScaleForRetina ? this.getScaleFactorForWindow(windowInfo) : 1;
    const scaled = this.scaleDimensionsWithAspect(width, height, scaleFactor);

    return {
      width: scaled.width,
      height: scaled.height,
      scaleFactor,
    };
  }

  private scaleDimensionsWithAspect(
    width: number,
    height: number,
    scaleFactor: number
  ): { width: number; height: number } {
    if (!(scaleFactor > 1)) {
      return {
        width: Math.max(MIN_WINDOW_CAPTURE_EDGE, Math.round(width)),
        height: Math.max(MIN_WINDOW_CAPTURE_EDGE, Math.round(height)),
      };
    }

    const aspect = width > 0 && height > 0 ? width / Math.max(1, height) : 1;
    let scaledWidth = Math.round(width * scaleFactor);
    let scaledHeight = Math.round(height * scaleFactor);

    if (scaledWidth > MAX_WINDOW_CAPTURE_DIMENSION) {
      scaledWidth = MAX_WINDOW_CAPTURE_DIMENSION;
      scaledHeight = Math.round(scaledWidth / aspect);
    }
    if (scaledHeight > MAX_WINDOW_CAPTURE_DIMENSION) {
      scaledHeight = MAX_WINDOW_CAPTURE_DIMENSION;
      scaledWidth = Math.round(scaledHeight * aspect);
    }

    scaledWidth = Math.max(width, Math.max(MIN_WINDOW_CAPTURE_EDGE, scaledWidth));
    scaledHeight = Math.max(height, Math.max(MIN_WINDOW_CAPTURE_EDGE, scaledHeight));

    return {
      width: scaledWidth,
      height: scaledHeight,
    };
  }

  private getScaleFactorForWindow(windowInfo: WindowCaptureRequest): number {
    const display = this.getDisplayForWindow(windowInfo);
    if (!display) {
      return 1;
    }
    const factor =
      typeof display.scaleFactor === 'number' && Number.isFinite(display.scaleFactor)
        ? display.scaleFactor
        : 1;
    return Math.max(1, Math.min(4, factor));
  }

  private getDisplayForWindow(windowInfo: WindowCaptureRequest): Electron.Display | null {
    if (!this.screen) {
      return null;
    }
    const bounds = windowInfo.bounds;
    if (bounds && Number.isFinite(bounds.width) && Number.isFinite(bounds.height)) {
      const rect: Electron.Rectangle = {
        x: Math.round(bounds.x ?? 0),
        y: Math.round(bounds.y ?? 0),
        width: Math.max(1, Math.round(bounds.width)),
        height: Math.max(1, Math.round(bounds.height)),
      };
      try {
        const matching = this.screen.getDisplayMatching(rect);
        if (matching) {
          return matching;
        }
      } catch (error) {
        console.warn(
          '⚠️ [DesktopCapturerService] Failed to resolve display via getDisplayMatching:',
          error
        );
      }
    }

    try {
      return this.screen.getPrimaryDisplay() ?? null;
    } catch (error) {
      console.warn('⚠️ [DesktopCapturerService] Unable to resolve primary display:', error);
      return null;
    }
  }

  private isDesktopCapturerDownscaled(
    expected: { width: number; height: number },
    actual: { width: number; height: number },
    scaleFactor: number
  ): boolean {
    if (!(scaleFactor > 1)) {
      return false;
    }

    const expectedWidth = Math.max(1, Math.round(expected.width));
    const expectedHeight = Math.max(1, Math.round(expected.height));
    const actualWidth = Math.max(0, Math.round(actual.width));
    const actualHeight = Math.max(0, Math.round(actual.height));

    if (!actualWidth || !actualHeight) {
      return false;
    }

    const widthRatio = actualWidth / expectedWidth;
    const heightRatio = actualHeight / expectedHeight;
    const threshold = 0.8; // treat anything below 80% of the requested dimension as downscaled

    return widthRatio < threshold || heightRatio < threshold;
  }

  /**
   * Start the frame capture loop for a session
   * Uses desktopCapturer.getSources() thumbnails for frame capture
   */
  private resolveDisplaySource(
    sources: Electron.DesktopCapturerSource[],
    target: number | string | undefined,
    session?: CaptureSession
  ): {
    source: Electron.DesktopCapturerSource | undefined;
    strategy: 'exact' | 'index' | 'first' | 'none';
  } {
    if (!sources.length) {
      return { source: undefined, strategy: 'none' };
    }

    const targetString =
      typeof target === 'number'
        ? String(Math.trunc(target))
        : typeof target === 'string'
          ? target.trim()
          : undefined;

    if (targetString && targetString.length > 0) {
      const exact = sources.find(
        (candidate: Electron.DesktopCapturerSource) => candidate.display_id === targetString
      );
      if (exact) {
        if (session) {
          session.displaySourceId = exact.display_id;
        }
        return { source: exact, strategy: 'exact' };
      }
    }

    const numericCandidate =
      typeof target === 'number'
        ? target
        : targetString && /^[0-9]+$/.test(targetString)
          ? Number.parseInt(targetString, 10)
          : Number.NaN;

    if (
      Number.isFinite(numericCandidate) &&
      numericCandidate > 0 &&
      numericCandidate <= sources.length
    ) {
      const byIndex = sources[numericCandidate - 1];
      if (byIndex) {
        if (session) {
          session.displaySourceId = byIndex.display_id;
        }
        return { source: byIndex, strategy: 'index' };
      }
    }

    const fallback = sources[0];
    if (session) {
      session.displaySourceId = fallback.display_id;
    }
    return { source: fallback, strategy: 'first' };
  }

  /**
   * Start the frame capture loop for a session
   * Uses desktopCapturer.getSources() thumbnails for frame capture
   */
  private async startCaptureLoop(session: CaptureSession): Promise<void> {
    if (session.isCapturing) {
      return;
    }

    // Check screen recording permission before starting capture loop
    // This prevents repeated permission prompts from getSources() calls
    const permissionStatus = await this.getScreenRecordingStatus();
    if (permissionStatus !== 'granted') {
      console.warn(
        `⚠️ [DesktopCapturerService] Cannot start capture loop for ${session.sessionKey}: Screen recording permission not granted (status: ${permissionStatus})`
      );
      throw new Error(
        `Screen recording permission required. Current status: ${permissionStatus}. Please grant permission in System Settings > Privacy & Security > Screen Recording.`
      );
    }

    session.isCapturing = true;

    // Atomic capture: each frame waits for previous to complete before scheduling next
    const captureFrame = async () => {
      // Check if we should still capture (allows graceful shutdown)
      if (!session.isCapturing) {
        return;
      }

      if (session.listeners.size === 0) {
        this.logCaptureEvent(session, 'idle_stop', {
          reason: 'No active listeners',
        });
        await this.stopWindowCapture(session.sessionKey);
        return;
      }

      const now = Date.now();
      if (session.suspendedUntil && now < session.suspendedUntil) {
        const delay = session.suspendedUntil - now;
        verboseLog(
          `⏸️  [DesktopCapturerService] Pausing capture for ${session.sessionKey} for ${delay}ms (recovering from repeated failures)`
        );
        session.captureInterval = setTimeout(captureFrame, delay);
        return;
      }

      const frameStartTime = Date.now();
      console.log(
        `🎬 [DesktopCapturerService] Starting capture for ${session.sessionKey} (frame ${session.frameCount})`
      );
      this.logCaptureEvent(session, 'frame_start', {
        frame: session.frameCount,
      });

      if (
        session.targetType === 'window' &&
        session.bundleId &&
        session.allowAutoFocus &&
        session.consecutiveFailures >= AUTO_FOCUS_FAILURE_THRESHOLD
      ) {
        const nowFocus = Date.now();
        if (
          !session.lastFocusAttempt ||
          nowFocus - session.lastFocusAttempt > AUTO_FOCUS_INTERVAL_MS
        ) {
          session.lastFocusAttempt = nowFocus;
          const focused = await this.focusWindowForCapture(
            session.bundleId,
            session.windowId ?? session.sessionKey,
            session.appName
          );
          this.logCaptureEvent(session, 'auto_focus_attempt', {
            focused,
          });
        }
      }

      try {
        // Increment frame count
        session.frameCount++;

        // Window/display validation happens naturally in getSources() call below
        // Removed redundant isWindowValid() check that was causing excessive window enumeration

        try {
          const captureTypes: ('window' | 'screen')[] =
            session.targetType === 'display' ? ['screen'] : ['window'];
          const getSourcesStart = Date.now();
          const sources = await this.queueGetSources({
            types: captureTypes,
            thumbnailSize: session.thumbnailSize,
            fetchWindowIcons: false,
          });
          const getSourcesDuration = Date.now() - getSourcesStart;
          console.log(
            `⏱️  [DesktopCapturerService] getSources took ${getSourcesDuration}ms for ${session.sessionKey}`
          );

          // Log getSources results for diagnostics
          verboseLog(
            `🔍 [DesktopCapturerService] getSources returned ${sources.length} sources for ${session.sessionKey}`,
            {
              targetType: session.targetType,
              lookingFor: session.windowId || session.displayId,
              sourceIds: sources.map((s: any) => s.id).slice(0, 10),
            }
          );

          let source: Electron.DesktopCapturerSource | undefined;
          if (session.targetType === 'display') {
            const result = this.resolveDisplaySource(sources, session.displayId, session);
            source = result.source;
            if (result.strategy !== 'exact' && source) {
              verboseLog(
                `ℹ️  [DesktopCapturerService] Using ${result.strategy} match for display capture (${session.sessionKey}) → display_id=${source.display_id}`
              );
            }
          } else if (session.targetType === 'window' && session.windowId) {
            source = sources.find(
              (candidate: Electron.DesktopCapturerSource) => candidate.id === session.windowId
            );
          }

          if (!source) {
            session.consecutiveFailures++;
            const shouldLogDetailedFailure =
              session.consecutiveFailures === 1 ||
              session.consecutiveFailures % EMPTY_FRAME_WARNING_THRESHOLD === 0;

            if (shouldLogDetailedFailure) {
              console.warn(
                `⚠️ [DesktopCapturerService] No source found for capture target ${session.sessionKey} (${session.consecutiveFailures} consecutive failures)`,
                {
                  targetId: session.windowId || session.displayId,
                  totalSources: sources.length,
                  availableIds: sources.map((s: any) => s.id).slice(0, 10),
                  captureTypes,
                  thumbnailSize: session.thumbnailSize,
                  screenRecordingStatus: this.getScreenRecordingStatus(),
                }
              );
            }
            if (session.consecutiveFailures >= EMPTY_FRAME_ABORT_THRESHOLD) {
              session.suspendedUntil = Date.now() + 2000;
              this.updateCaptureHealth(
                session.sessionKey,
                'degraded',
                'No matching capture source available'
              );
            }
            // Don't stop capture - just skip this frame and continue
            return;
          }

          const thumbnail: NativeImage | null = source.thumbnail;
          if (!thumbnail || thumbnail.isEmpty()) {
            session.consecutiveFailures++;
            const stats = this.captureStats.get(session.sessionKey) ?? {
              totalFrames: 0,
            };
            this.captureStats.set(session.sessionKey, stats);

            // Enhanced diagnostic logging for empty thumbnails
            const shouldLogDetailedFailure =
              session.consecutiveFailures === 1 ||
              session.consecutiveFailures % EMPTY_FRAME_WARNING_THRESHOLD === 0;

            if (shouldLogDetailedFailure) {
              const screenRecordingStatus = await this.getScreenRecordingStatus();
              const thumbnailSize = thumbnail ? thumbnail.getSize() : null;
              const dataBufferSize = thumbnail?.toPNG?.()?.length || 0;

              console.error(
                `❌ [DesktopCapturerService] Empty thumbnail detected for ${session.sessionKey}`,
                {
                  targetType: session.targetType,
                  sourceId: source.id,
                  sourceName: source.name,
                  thumbnailExists: !!thumbnail,
                  thumbnailIsEmpty: thumbnail?.isEmpty(),
                  thumbnailSize: thumbnailSize
                    ? `${thumbnailSize.width}x${thumbnailSize.height}`
                    : null,
                  dataBufferSize,
                  consecutiveFailures: session.consecutiveFailures,
                  screenRecordingStatus,
                  windowId: session.windowId,
                  displayId: session.displayId,
                }
              );
              this.logCaptureEvent(session, 'empty_thumbnail', {
                screenRecordingStatus,
                consecutiveFailures: session.consecutiveFailures,
              });

              const reason = this.createEmptyThumbnailError(
                session.targetType === 'display'
                  ? `display ${session.displayId ?? session.sessionKey}`
                  : `window "${session.windowName}"`
              ).message;
              console.warn(
                `⚠️ [DesktopCapturerService] ${session.sessionKey} has ${session.consecutiveFailures} consecutive empty frames – ${reason}`
              );

              if (screenRecordingStatus && screenRecordingStatus !== 'granted') {
                const permissionWarning =
                  `Screen Recording permission is "${screenRecordingStatus}". ` +
                  'Grant access in System Settings → Privacy & Security → Screen Recording (enable "Aglit AI") and restart the app.';
                console.warn(
                  `⚠️ [DesktopCapturerService] Skipping CLI fallback because ${permissionWarning}`
                );
                this.logCaptureEvent(session, 'cli_fallback_skipped_permission', {
                  screenRecordingStatus,
                });
                this.updateCaptureHealth(session.sessionKey, 'degraded', permissionWarning);
                session.suspendedUntil = Date.now() + 5000;
                return;
              }
            }

            const cliStart = Date.now();
            const cliFrameBuffer = await this.captureCliFrameBuffer(session);
            const cliDuration = Date.now() - cliStart;
            console.log(
              `⏱️  [DesktopCapturerService] CLI fallback took ${cliDuration}ms for ${session.sessionKey}, success: ${!!cliFrameBuffer}`
            );
            if (cliFrameBuffer) {
              session.consecutiveFailures = 0;
              session.suspendedUntil = undefined;
              this.updateCaptureHealth(session.sessionKey, 'healthy');
              this.logCaptureEvent(session, 'cli_fallback_success', {
                durationMs: cliDuration,
              });
              this.emitFrameFromBuffer(session, cliFrameBuffer);
              return;
            }

            this.logCaptureEvent(session, 'cli_fallback_failed', {
              durationMs: cliDuration,
              consecutiveFailures: session.consecutiveFailures,
            });

            if (session.consecutiveFailures >= EMPTY_FRAME_ABORT_THRESHOLD) {
              const error = this.createEmptyThumbnailError(
                session.targetType === 'display'
                  ? `display ${session.displayId ?? session.sessionKey}`
                  : `window "${session.windowName}"`
              );
              console.warn(
                `⚠️ [DesktopCapturerService] ${session.sessionKey} has ${session.consecutiveFailures} consecutive empty frames – ${error.message}`
              );
              session.suspendedUntil = Date.now() + 2000;
              this.updateCaptureHealth(session.sessionKey, 'degraded', error.message);
              // Don't stop capture - just continue trying
            }

            // Continue sampling—macOS can report empty thumbnails when windows are initializing.
            return;
          }

          // Reset failure counter on successful capture
          session.consecutiveFailures = 0;
          session.suspendedUntil = undefined;
          this.updateCaptureHealth(session.sessionKey, 'healthy');

          // For video recordings, avoid Sharp to prevent memory leaks
          // Just use native Electron encoding which is faster and doesn't accumulate memory
          let buffer: Buffer;
          if (session.format === 'jpeg') {
            buffer = thumbnail.toJPEG(session.quality);
          } else {
            // Default to PNG for webp requests - PNG is already compressed by Electron
            buffer = thumbnail.toPNG();
          }

          if (!buffer || buffer.length === 0) {
            return;
          }

          this.emitFrameFromBuffer(session, buffer);
        } catch (captureError) {
          console.error('❌ [DesktopCapturerService] Frame capture error:', captureError);
          return;
        }
      } catch (error) {
        console.error('❌ [DesktopCapturerService] Frame capture error:', error);
      } finally {
        // Schedule next capture atomically - only after this one completes
        // This prevents overlapping captures that exhaust desktopCapturer resources
        if (session.isCapturing) {
          const captureIntervalMs = session.captureIntervalMs ?? 2000; // Use session interval or default 0.5 FPS
          const frameElapsedMs = Date.now() - frameStartTime;
          const delayMs = Math.max(0, captureIntervalMs - frameElapsedMs);

          console.log(
            `⏱️  [DesktopCapturerService] Frame capture for ${session.sessionKey} took ${frameElapsedMs}ms total, next in ${delayMs}ms (interval=${captureIntervalMs}ms)`
          );
          session.captureInterval = setTimeout(captureFrame, delayMs) as any;
        }
      }
    };

    const captureLabel =
      session.targetType === 'display'
        ? `display ${session.displayId}`
        : `window ${session.windowId ?? session.sessionKey}`;
    verboseLog(
      `▶️  [DesktopCapturerService] Started atomic capture loop for ${captureLabel} (~1fps)`
    );

    // Start first capture immediately
    captureFrame();
  }

  /**
   * Stop capturing a window
   */
  async stopWindowCapture(windowId: string): Promise<void> {
    const session = this.captureSessions.get(windowId);
    if (!session) {
      console.log(`⚠️ [DesktopCapturerService] No capture session found for ${windowId}`);
      return;
    }
    const sessionKey = session.sessionKey;

    const stopLabel =
      session.targetType === 'display'
        ? `display:${session.displayId ?? 'unknown'}`
        : (session.windowId ?? windowId);
    console.log(`⏹️  [DesktopCapturerService] Stopping capture for ${stopLabel}`);

    // Stop capture loop (now uses setTimeout instead of setInterval)
    session.isCapturing = false;
    if (session.captureInterval) {
      clearTimeout(session.captureInterval);
      session.captureInterval = undefined;
    }

    // Remove session
    this.captureSessions.delete(windowId);
    console.log(`✅ [DesktopCapturerService] Capture stopped for ${stopLabel}`);
    this.logCaptureEvent(session, 'session_stop');
    this.latestFrames.delete(sessionKey);
    this.captureStats.delete(sessionKey);
    this.captureHealth.delete(sessionKey);
  }

  /**
   * Focus a window (bring to front) - kept for backward compatibility but rarely used
   */
  async focusWindow(appName: string): Promise<void> {
    try {
      // Use AppleScript to activate the application
      const script = `tell application "${appName}" to activate`;
      await execAsync(`osascript -e '${script}'`);
      verboseLog(`✅ [DesktopCapturerService] Focused application: ${appName}`);

      // Wait a bit for the window to come to front
      await new Promise(resolve => setTimeout(resolve, 500));
    } catch (error) {
      console.error(`❌ [DesktopCapturerService] Failed to focus window:`, error);
      throw error;
    }
  }

  /**
   * Open an application in the background (without stealing focus)
   * App will be visible but not focused, allowing screen recording to work
   * @param bundleId - The bundle ID of the app to open (e.g., "com.apple.mail")
   */
  async openApplication(bundleId: string): Promise<void> {
    try {
      // Get current frontmost application to restore focus after opening
      let previousApp: string | null = null;
      try {
        const { stdout } = await execAsync(
          `osascript -e 'tell application "System Events" to get name of first process whose frontmost is true'`
        );
        previousApp = stdout.trim();
      } catch (e) {
        // Ignore errors getting frontmost app
      }

      // Use 'open' with -g (background) flag only
      // -g: Launch in background (visible but not focused)
      // -b: Specify application by bundle ID
      // Note: We removed -j (hidden) flag so screen recording can capture the window
      await execAsync(`open -g -b "${bundleId}"`);
      verboseLog(`✅ [DesktopCapturerService] Opened application in background: ${bundleId}`);

      // Restore previous focus with retry logic (apps may steal focus during launch)
      if (previousApp && previousApp !== 'Aglit AI') {
        await this.ensureAppStaysBackgrounded(previousApp);
      }

      // Wait for the app to launch and be ready for capture
      // Some apps like Messages need more time to create their first window
      verboseLog(`⏳ [DesktopCapturerService] Waiting for ${bundleId} to fully launch...`);
      await new Promise(resolve => setTimeout(resolve, 2500));
    } catch (error) {
      console.error(`❌ [DesktopCapturerService] Failed to open application:`, error);
      throw error;
    }
  }

  /**
   * Ensure the newly launched app stays in the background by restoring focus to previous app
   * Uses retry logic to handle apps that steal focus during launch
   */
  private async ensureAppStaysBackgrounded(previousProcess: string): Promise<void> {
    if (process.platform !== 'darwin' || !previousProcess) {
      return;
    }

    let restored = await this.restorePreviousFocus(previousProcess);

    // Retry at intervals to handle apps that steal focus during launch
    const retryDelays = [400, 1200, 2500];
    for (const delay of retryDelays) {
      setTimeout(() => {
        if (restored) {
          return;
        }

        this.restorePreviousFocus(previousProcess, true)
          .then(result => {
            if (result) {
              restored = true;
              verboseLog(
                `🎛️ [DesktopCapturerService] Restored focus to ${previousProcess} after ${delay}ms retry`
              );
            }
          })
          .catch(() => {
            // Ignore retry errors
          });
      }, delay);
    }
  }

  /**
   * Restore focus to the previously active application using AppleScript
   */
  private async restorePreviousFocus(
    previousProcess: string,
    suppressLogs = false
  ): Promise<boolean> {
    if (process.platform !== 'darwin' || !previousProcess) {
      return false;
    }

    // Use JSON.stringify to safely quote the process name for AppleScript
    const quotedProcessName = JSON.stringify(previousProcess);
    const script = `tell application "System Events" to if exists process ${quotedProcessName} then set frontmost of process ${quotedProcessName} to true`;

    try {
      await execAsync(`osascript -e '${script.replace(/'/g, "'\\''")}'`);
      if (!suppressLogs) {
        verboseLog(`🎛️ [DesktopCapturerService] Restored focus to: ${previousProcess}`);
      }
      return true;
    } catch (error) {
      if (!suppressLogs) {
        console.warn(
          `⚠️ [DesktopCapturerService] Failed to restore focus to ${previousProcess}:`,
          error
        );
      }
      return false;
    }
  }

  /**
   * Get window by bundle ID (returns the first matching window)
   * @param bundleId - The bundle ID to search for (e.g., "com.apple.mail")
   */
  async getWindowByBundleId(bundleId: string): Promise<WindowInfo | null> {
    const windows = await this.listWindows(bundleId);
    return windows.length > 0 ? windows[0] : null;
  }

  /**
   * Get window by app name (returns the first matching window)
   * @deprecated Use getWindowByBundleId instead for more reliable matching
   */
  async getWindowByAppName(appName: string): Promise<WindowInfo | null> {
    const windows = await this.listWindows(undefined, appName);
    return windows.length > 0 ? windows[0] : null;
  }

  /**
   * Update capture settings for an active session.
   * Returns true if settings were updated, false if no matching session found.
   */
  updateCaptureSettings(
    windowId: string,
    options: { quality?: number; intervalMs?: number }
  ): boolean {
    const session = this.captureSessions.get(windowId);
    if (!session) {
      console.log(
        `⚠️ [DesktopCapturerService] No capture session found for ${windowId} to update settings`
      );
      return false;
    }

    let updated = false;

    // Update quality if provided
    if (options.quality !== undefined) {
      session.quality = Math.max(1, Math.min(100, options.quality));
      updated = true;
      verboseLog(
        `🔄 [DesktopCapturerService] Updated capture quality for window ${windowId}: quality=${session.quality}`
      );
    }

    // Update capture interval if provided
    if (options.intervalMs !== undefined && options.intervalMs > 0) {
      const oldInterval = session.captureIntervalMs;
      session.captureIntervalMs = options.intervalMs;
      updated = true;
      console.log(
        `🔧 [DesktopCapturerService] Updated capture interval for ${windowId}: ${oldInterval}ms -> ${options.intervalMs}ms`
      );
    }

    return updated;
  }

  /**
   * Stop all capture sessions
   */
  async stopAllCaptures(): Promise<void> {
    const sessionCount = this.captureSessions.size;
    console.log(
      `🛑 [DesktopCapturerService] Stopping all capture sessions (${sessionCount} active)`
    );

    if (sessionCount === 0) {
      console.log(`✅ [DesktopCapturerService] No active capture sessions to stop`);
      return;
    }

    const windowIds = Array.from(this.captureSessions.keys());
    for (const windowId of windowIds) {
      await this.stopWindowCapture(windowId);
    }

    console.log(`✅ [DesktopCapturerService] Stopped ${windowIds.length} capture session(s)`);
  }

  /**
   * Stop all capture sessions for a specific sessionId.
   * Matches captures where the key starts with the sessionId.
   */
  async stopCapturesForSession(sessionId: string): Promise<void> {
    const sessionPrefix = `${sessionId}:`;
    const matchingKeys = Array.from(this.captureSessions.keys()).filter(
      key => key === sessionId || key.startsWith(sessionPrefix)
    );

    if (matchingKeys.length === 0) {
      console.log(`✅ [DesktopCapturerService] No active captures for session ${sessionId}`);
      return;
    }

    console.log(
      `🛑 [DesktopCapturerService] Stopping ${matchingKeys.length} capture(s) for session ${sessionId}`
    );

    for (const key of matchingKeys) {
      await this.stopWindowCapture(key);
    }

    console.log(`✅ [DesktopCapturerService] Stopped captures for session ${sessionId}`);
  }

  /**
   * Get all active capture sessions
   */
  getActiveSessions(): string[] {
    return Array.from(this.captureSessions.keys());
  }

  /**
   * Check if a window is being captured
   */
  isCapturing(windowId: string): boolean {
    return this.captureSessions.has(windowId) && this.captureSessions.get(windowId)!.isCapturing;
  }

  /**
   * Capture a single screenshot of a window and save to file
   * This is a one-shot operation, not a continuous capture
   *
   * Matches windows by title and/or app name since window IDs can differ
   * between AppleScript and Electron's desktopCapturer
   */
  async captureWindowScreenshot(
    windowInfo: WindowCaptureRequest,
    outputPath: string,
    options?: {
      format?: 'webp' | 'jpeg' | 'png';
      quality?: number;
      width?: number;
      height?: number;
      allowFocus?: boolean;
    }
  ): Promise<void> {
    const format = options?.format ?? 'webp';
    const quality = format === 'png' ? 100 : (options?.quality ?? 85);
    const captureSize = this.resolveWindowCaptureDimensions(windowInfo, {
      width: options?.width,
      height: options?.height,
    });
    const width = captureSize.width;
    const height = captureSize.height;

    verboseLog(`📸 [DesktopCapturerService] Capturing screenshot to ${outputPath}`, {
      windowId: windowInfo.id ?? windowInfo.numericId,
      bounds: windowInfo.bounds,
      captureSize: { width, height },
      scaleFactor: captureSize.scaleFactor,
    });

    // 🔁 NEW BEHAVIOUR:
    // If we're not in an Electron context, use CLI fallback directly instead of throwing.
    if (!this.desktopCapturer || !this.isElectronContext) {
      const cliBuffer = await this.captureWindowBufferViaCli(windowInfo, format, quality);
      if (cliBuffer) {
        await fs.writeFile(outputPath, cliBuffer);
        verboseLog(
          `✅ [DesktopCapturerService] CLI-only window screenshot saved: ${outputPath} (${cliBuffer.length} bytes)`
        );
        return;
      }
      throw new Error(
        'Desktop capturer not initialized and CLI window capture failed or is unavailable'
      );
    }

    try {
      const matchWindowSource = (
        sources: Electron.DesktopCapturerSource[]
      ): Electron.DesktopCapturerSource | undefined => {
        // ONLY match by exact ID - no fuzzy matching
        // This ensures we always capture the correct window when multiple windows exist
        if (!windowInfo.id) {
          throw new Error(
            `Window ID required for screenshot. Received: ${JSON.stringify({
              title: windowInfo.title,
              appName: windowInfo.appName,
              bundleId: windowInfo.bundleId,
            })}`
          );
        }

        const matched = sources.find((s: Electron.DesktopCapturerSource) => s.id === windowInfo.id);
        if (matched) {
          verboseLog(
            `📸 [DesktopCapturerService] Matched window by ID: ${windowInfo.id} -> "${matched.name}"`
          );
          return matched;
        }

        // No match found
        verboseLog(
          `❌ [DesktopCapturerService] Window ID not found: ${windowInfo.id}. Available sources:`,
          sources.map(s => ({ id: s.id, name: s.name }))
        );
        return undefined;
      };

      let lastError: Error | null = null;
      let buffer: Buffer | null = null;
      let matchedSource: Electron.DesktopCapturerSource | undefined;

      if (windowInfo.bundleId && options?.allowFocus) {
        try {
          const activateScript = `tell application id "${windowInfo.bundleId}" to activate`;
          await execAsync(`osascript -e '${activateScript.replace(/'/g, "'\\''")}'`);
          await new Promise(resolve => setTimeout(resolve, 150));
        } catch (activationError) {
          console.warn(
            `⚠️ [DesktopCapturerService] Failed to activate ${windowInfo.bundleId} before screenshot:`,
            activationError
          );
        }
      }

      for (let attempt = 0; attempt < 2; attempt++) {
        const attemptSize = attempt === 0 ? { width, height } : { width: 0, height: 0 };

        const sources = await this.queueGetSources({
          types: ['window'],
          thumbnailSize: attemptSize,
          fetchWindowIcons: false,
        });

        verboseLog(
          `📸 [DesktopCapturerService] Attempt ${attempt + 1}: found ${sources.length} window sources`
        );

        matchedSource = matchWindowSource(sources);

        if (!matchedSource) {
          lastError = new Error(
            `Window not found. Searched for: ${JSON.stringify(windowInfo)}. Available: ${sources.length} windows`
          );
          await new Promise(resolve => setTimeout(resolve, 150));
          continue;
        }

        const thumbnail = matchedSource.thumbnail;
        if (!thumbnail || thumbnail.isEmpty()) {
          lastError = this.createEmptyThumbnailError(`window "${matchedSource.name}"`);
          await new Promise(resolve => setTimeout(resolve, 200));
          continue;
        }

        const actualSize = thumbnail.getSize();
        const downscaled = this.isDesktopCapturerDownscaled(
          { width, height },
          actualSize,
          captureSize.scaleFactor
        );

        if (downscaled) {
          console.warn(
            `⚠️ [DesktopCapturerService] Detected downscaled window thumbnail (${actualSize.width}x${actualSize.height} vs expected ${width}x${height})`,
            {
              attempt: attempt + 1,
              scaleFactor: captureSize.scaleFactor,
              windowId: windowInfo.id ?? windowInfo.numericId,
              bundleId: windowInfo.bundleId,
            }
          );

          if (attempt === 0) {
            lastError = new Error('DesktopCapturer downscaled window thumbnail');
            await new Promise(resolve => setTimeout(resolve, 150));
            continue;
          }

          const cliBuffer = await this.captureWindowBufferViaCli(windowInfo, format, quality);
          if (cliBuffer) {
            await fs.writeFile(outputPath, cliBuffer);
            verboseLog(
              `✅ [DesktopCapturerService] CLI fallback screenshot saved (desktopCapturer downscaled) ${outputPath} (${cliBuffer.length} bytes)`
            );
            return;
          }

          console.warn(
            '⚠️ [DesktopCapturerService] CLI fallback unavailable after detecting downscaled thumbnail; using desktopCapturer frame.'
          );
        }

        buffer = await this.encodeScreenshotWithSizeLimit(thumbnail, format, quality);
        if (!buffer || buffer.length === 0) {
          lastError = new Error(`Failed to encode screenshot for window "${matchedSource.name}"`);
          await new Promise(resolve => setTimeout(resolve, 200));
          continue;
        }

        lastError = null;
        break;
      }

      if (!buffer || !matchedSource) {
        const cliBuffer = await this.captureWindowBufferViaCli(windowInfo, format, quality);
        if (cliBuffer) {
          await fs.writeFile(outputPath, cliBuffer);
          verboseLog(
            `✅ [DesktopCapturerService] CLI fallback screenshot saved: ${outputPath} (${cliBuffer.length} bytes)`
          );
          return;
        }

        if (lastError) {
          throw lastError;
        }
        throw new Error(`Failed to capture window screenshot for ${JSON.stringify(windowInfo)}`);
      }

      await fs.writeFile(outputPath, buffer);

      verboseLog(
        `✅ [DesktopCapturerService] Screenshot saved: ${outputPath} (${buffer.length} bytes)`
      );
    } catch (error) {
      console.error(`❌ [DesktopCapturerService] Screenshot capture failed:`, error);
      throw error;
    }
  }

  /**
   * Capture a single screenshot of a display and save to file
   * This is a one-shot operation, not a continuous capture
   */
  async captureDisplayScreenshot(
    displayId: number | string,
    outputPath: string,
    options?: {
      format?: 'webp' | 'jpeg' | 'png';
      quality?: number;
      width?: number;
      height?: number;
    }
  ): Promise<void> {
    const format = options?.format ?? 'webp';
    const quality = format === 'png' ? 100 : (options?.quality ?? 85);
    const width = options?.width && options.width > 0 ? Math.round(options.width) : 0;
    const height = options?.height && options.height > 0 ? Math.round(options.height) : 0;

    const logDisplayLabel =
      typeof displayId === 'string'
        ? displayId.trim().length > 0
          ? displayId.trim()
          : '1'
        : typeof displayId === 'number' && Number.isFinite(displayId)
          ? String(Math.trunc(displayId))
          : '1';

    verboseLog(
      `📸 [DesktopCapturerService] Capturing screenshot of display ${logDisplayLabel} to ${outputPath}`
    );

    // 🔁 NEW BEHAVIOUR:
    // If we're not in an Electron context, use CLI fallback directly instead of throwing.
    if (!this.desktopCapturer || !this.isElectronContext) {
      const cliBuffer = await this.captureDisplayBufferViaCli(displayId, format, quality);
      if (cliBuffer) {
        await fs.writeFile(outputPath, cliBuffer);
        verboseLog(
          `✅ [DesktopCapturerService] CLI-only display screenshot saved: ${outputPath} (${cliBuffer.length} bytes)`
        );
        return;
      }
      throw new Error(
        `Desktop capturer not initialized and CLI display capture failed or is unavailable for display ${logDisplayLabel}`
      );
    }

    try {
      // Get screen sources
      const sources = await this.queueGetSources({
        types: ['screen'],
        thumbnailSize: { width, height },
        fetchWindowIcons: false,
      });

      // Find the display by ID (falling back to positional index when needed)
      const { source, strategy } = this.resolveDisplaySource(sources, displayId);

      if (!source) {
        throw new Error(`Display ${logDisplayLabel} not found`);
      }

      if (strategy !== 'exact') {
        verboseLog(
          `ℹ️  [DesktopCapturerService] Using ${strategy} match for display screenshot (${logDisplayLabel}) → display_id=${source.display_id}`
        );
      }

      const thumbnail = source.thumbnail;
      if (!thumbnail || thumbnail.isEmpty()) {
        const cliBuffer = await this.captureDisplayBufferViaCli(displayId, format, quality);
        if (cliBuffer) {
          await fs.writeFile(outputPath, cliBuffer);
          verboseLog(
            `✅ [DesktopCapturerService] CLI fallback screenshot saved: ${outputPath} (${cliBuffer.length} bytes)`
          );
          return;
        }
        throw this.createEmptyThumbnailError(`display ${logDisplayLabel}`);
      }

      // Convert to buffer (with size guard)
      const buffer = await this.encodeScreenshotWithSizeLimit(thumbnail, format, quality);

      if (!buffer || buffer.length === 0) {
        throw new Error(`Failed to encode screenshot for display ${logDisplayLabel}`);
      }

      // Write to file
      await fs.writeFile(outputPath, buffer);

      verboseLog(
        `✅ [DesktopCapturerService] Screenshot saved: ${outputPath} (${buffer.length} bytes)`
      );
    } catch (error) {
      console.error(`❌ [DesktopCapturerService] Screenshot capture failed:`, error);
      throw error;
    }
  }

  private async encodeScreenshotWithSizeLimit(
    thumbnail: NativeImage,
    format: 'webp' | 'jpeg' | 'png',
    requestedQuality: number
  ): Promise<Buffer> {
    // Avoid Sharp to prevent memory issues - use native Electron encoding
    // For webp requests, fall back to JPEG which has good compression
    if (format === 'webp' || format === 'jpeg') {
      return this.encodeJpegWithFixedCompression(thumbnail, requestedQuality);
    }

    return this.encodePngWithFallback(thumbnail);
  }

  private encodeJpegWithFixedCompression(thumbnail: NativeImage, requestedQuality: number): Buffer {
    const normalizedQuality =
      typeof requestedQuality === 'number' && Number.isFinite(requestedQuality)
        ? requestedQuality
        : DEFAULT_JPEG_QUALITY;
    const attempts: number[] = [];
    const register = (quality: number) => {
      const clamped = Math.max(5, Math.min(100, Math.round(quality)));
      if (!attempts.includes(clamped)) {
        attempts.push(clamped);
      }
    };

    register(normalizedQuality);
    register(DEFAULT_JPEG_QUALITY);
    register(80);
    register(70);
    register(60);
    register(50);
    register(40);
    register(30);
    register(20);
    register(15);
    register(10);
    register(5);

    let lastBuffer = thumbnail.toJPEG(Math.max(5, Math.min(100, normalizedQuality)));
    for (const quality of attempts) {
      const buffer = thumbnail.toJPEG(quality);
      lastBuffer = buffer;
      if (buffer.length <= MAX_SCREENSHOT_BYTES) {
        if (quality !== normalizedQuality) {
          verboseLog(
            `ℹ️  [DesktopCapturerService] JPEG screenshot exceeded ${MAX_SCREENSHOT_BYTES} bytes. Re-encoded at quality ${quality} (${buffer.length} bytes).`
          );
        }
        return buffer;
      }
    }

    console.warn(
      `⚠️ [DesktopCapturerService] JPEG screenshot still exceeds ${MAX_SCREENSHOT_BYTES} bytes after max compression. Returning best-effort buffer (${lastBuffer.length} bytes).`
    );
    return lastBuffer;
  }

  private encodePngWithFallback(thumbnail: NativeImage): Buffer {
    const pngBuffer = thumbnail.toPNG();
    if (pngBuffer.length <= MAX_SCREENSHOT_BYTES) {
      return pngBuffer;
    }

    const qualitySteps = [DEFAULT_JPEG_QUALITY, 80, 70, 60, 50, 40, 30, 20, 15, 10, 5];
    let lastJpeg = thumbnail.toJPEG(DEFAULT_JPEG_QUALITY);
    if (lastJpeg.length <= MAX_SCREENSHOT_BYTES) {
      verboseLog(
        `ℹ️  [DesktopCapturerService] PNG screenshot exceeded ${MAX_SCREENSHOT_BYTES} bytes. Converted to JPEG@${DEFAULT_JPEG_QUALITY} (${lastJpeg.length} bytes).`
      );
      return lastJpeg;
    }

    for (const quality of qualitySteps) {
      const jpeg = thumbnail.toJPEG(quality);
      lastJpeg = jpeg;
      if (jpeg.length <= MAX_SCREENSHOT_BYTES) {
        verboseLog(
          `ℹ️  [DesktopCapturerService] PNG screenshot exceeded ${MAX_SCREENSHOT_BYTES} bytes. Converted to JPEG@${quality} (${jpeg.length} bytes).`
        );
        return jpeg;
      }
    }

    console.warn(
      `⚠️ [DesktopCapturerService] PNG/JPEG screenshot exceeds ${MAX_SCREENSHOT_BYTES} bytes even at minimum quality. Returning best-effort buffer (${lastJpeg.length} bytes).`
    );
    return lastJpeg;
  }

  private emitFrameFromBuffer(session: CaptureSession, buffer: Buffer): void {
    const frame: CaptureFrame = {
      data: buffer.toString('base64'),
      metadata: {
        timestamp: Date.now(),
        windowId: session.windowId ?? session.sessionKey,
        appName: session.appName,
        windowName: session.windowName,
        captureWidth: session.thumbnailSize.width,
        captureHeight: session.thumbnailSize.height,
        ...(session.targetType === 'display' && session.displayId !== undefined
          ? {
              displayId: session.displayId,
              ...(session.displaySourceId ? { displaySourceId: session.displaySourceId } : {}),
            }
          : {}),
      },
      format: session.format,
    };

    this.latestFrames.set(session.sessionKey, {
      buffer,
      format: session.format,
      timestamp: Date.now(),
    });

    const stats = this.captureStats.get(session.sessionKey) ?? {
      totalFrames: 0,
    };
    stats.totalFrames += 1;
    this.captureStats.set(session.sessionKey, stats);

    this.logCaptureEvent(session, 'frame_emitted', {
      totalFrames: stats.totalFrames,
    });

    session.listeners.forEach(listener => {
      try {
        listener(frame);
      } catch (listenerError) {
        console.warn('⚠️ [DesktopCapturerService] Listener error:', listenerError);
      }
    });
  }

  private logCliSkip(
    targetType: 'window' | 'display',
    reason: string,
    details: Record<string, any> = {}
  ): void {
    console.warn(`⚠️ [DesktopCapturerService] Skipping CLI ${targetType} capture: ${reason}`, {
      ...details,
      screenRecordingStatus: this.getScreenRecordingStatus(),
    });
  }

  private isCliCaptureSupported(): boolean {
    return process.platform === 'darwin';
  }

  getLatestFrame(
    sessionKey: string
  ): { buffer: Buffer; format: 'webp' | 'jpeg' | 'png'; timestamp: number } | null {
    return this.latestFrames.get(sessionKey) ?? null;
  }

  private getCliCaptureWorker(): CliCaptureWorker {
    if (!this.cliCaptureWorker) {
      this.cliCaptureWorker = new CliCaptureWorker();
    }
    return this.cliCaptureWorker;
  }

  private async runCliCaptureCommand(
    args: string[],
    format: 'webp' | 'jpeg' | 'png',
    quality: number
  ): Promise<Buffer> {
    if (!this.isCliCaptureSupported()) {
      throw new Error('CLI capture not supported on this platform');
    }
    const label = `screencapture ${args.join(' ')}`;
    return this.enqueueCliCapture(label, () =>
      this.getCliCaptureWorker().capture({
        args,
        format,
        quality,
        timeoutMs: CLI_CAPTURE_TIMEOUT_MS,
        maxBytes: MAX_SCREENSHOT_BYTES,
      })
    );
  }

  private resolveNumericWindowIdFromAny(
    identifier?: string,
    numericId?: number | string
  ): number | null {
    if (typeof numericId === 'number' && Number.isFinite(numericId)) {
      return Math.trunc(numericId);
    }
    if (typeof numericId === 'string' && numericId.trim().length > 0) {
      const parsed = Number.parseInt(numericId.trim(), 10);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
    if (identifier) {
      return parseWindowIdentifier(identifier);
    }
    return null;
  }

  /**
   * Focus a specific window using DesktopService
   * Lazily resolves DesktopService to avoid circular dependencies
   */
  private async focusWindowForCapture(
    bundleId: string,
    windowId: number | string,
    appName: string
  ): Promise<boolean> {
    try {
      const DesktopService = (await import('./desktop-service')).DesktopService;
      const desktopService = container.resolve(DesktopService);

      const numericId =
        typeof windowId === 'string'
          ? this.resolveNumericWindowIdFromAny(windowId, windowId)
          : windowId;

      if (!numericId) {
        verboseLog(
          `⚠️ [DesktopCapturerService] Could not resolve numeric window ID from ${windowId}`
        );
        return false;
      }

      const focused = await desktopService.focusWindow(bundleId, numericId, appName);

      if (focused) {
        verboseLog(
          `✅ [DesktopCapturerService] Successfully focused window ${windowId} for ${appName}`
        );
      } else {
        verboseLog(
          `⚠️ [DesktopCapturerService] focusWindow returned false for ${appName} window ${windowId}`
        );
      }

      return focused;
    } catch (error) {
      console.warn(
        `⚠️ [DesktopCapturerService] Failed to focus window ${windowId} for ${appName}:`,
        error
      );
      return false;
    }
  }

  private hasViableWindowBounds(bounds?: { width: number; height: number } | null): boolean {
    if (!bounds) {
      return true;
    }
    const width = Number.isFinite(bounds.width) ? bounds.width : 0;
    const height = Number.isFinite(bounds.height) ? bounds.height : 0;
    return width >= MIN_WINDOW_CAPTURE_EDGE && height >= MIN_WINDOW_CAPTURE_EDGE;
  }

  private async captureWindowBufferViaCli(
    windowInfo: WindowCaptureRequest,
    format: 'webp' | 'jpeg' | 'png',
    quality: number
  ): Promise<Buffer | null> {
    if (!this.isCliCaptureSupported()) {
      this.logCliSkip('window', 'platform_not_supported', {
        windowId: windowInfo.id ?? windowInfo.numericId,
      });
      return null;
    }

    if (windowInfo.isOnScreen === false) {
      this.logCliSkip('window', 'window_offscreen', {
        windowId: windowInfo.id ?? windowInfo.numericId,
      });
      return null;
    }

    if (!this.hasViableWindowBounds(windowInfo.bounds ?? null)) {
      this.logCliSkip('window', 'window_bounds_too_small', {
        windowId: windowInfo.id ?? windowInfo.numericId,
        bounds: windowInfo.bounds,
      });
      return null;
    }

    const windowNumericId = this.resolveNumericWindowIdFromAny(windowInfo.id, windowInfo.numericId);
    if (!windowNumericId) {
      this.logCliSkip('window', 'missing_numeric_window_id', {
        windowId: windowInfo.id,
        numericId: windowInfo.numericId,
      });
      return null;
    }

    try {
      verboseLog('📸 [DesktopCapturerService] CLI window capture', {
        windowNumericId,
        title: windowInfo.title,
        bounds: windowInfo.bounds,
        onScreen: windowInfo.isOnScreen,
      });
      const buffer = await this.runCliCaptureCommand(
        ['-x', '-l', String(windowNumericId)],
        format,
        quality
      );
      return buffer;
    } catch (error) {
      // Enhanced CLI failure logging
      const errorMessage = error instanceof Error ? error.message : String(error);
      const errorCode = (error as any)?.code;
      const stderr = (error as any)?.stderr?.toString();
      const stdout = (error as any)?.stdout?.toString();

      console.error('❌ [DesktopCapturerService] CLI window capture failed', {
        windowId: windowNumericId,
        windowTitle: windowInfo.title,
        command: `screencapture -x -l ${windowNumericId}`,
        errorMessage,
        errorCode,
        stderr: stderr?.substring(0, 200),
        stdout: stdout?.substring(0, 200),
        isRecoverable: false,
      });

      console.warn('⚠️ [DesktopCapturerService] CLI window capture failed:', error);
      return null;
    }
  }

  private resolveDisplayIndex(displayId: number | string | undefined): number | null {
    if (typeof displayId === 'number' && Number.isFinite(displayId)) {
      return Math.max(1, Math.trunc(displayId));
    }
    if (typeof displayId === 'string' && displayId.trim().length > 0) {
      const trimmed = displayId.trim();
      const direct = Number.parseInt(trimmed, 10);
      if (Number.isFinite(direct)) {
        return Math.max(1, direct);
      }
      const match = trimmed.match(/display:(\d+)/i);
      if (match && match[1]) {
        const parsed = Number.parseInt(match[1], 10);
        if (Number.isFinite(parsed)) {
          return Math.max(1, parsed);
        }
      }
    }
    return 1;
  }

  private async captureDisplayBufferViaCli(
    displayId: number | string | undefined,
    format: 'webp' | 'jpeg' | 'png',
    quality: number
  ): Promise<Buffer | null> {
    if (!this.isCliCaptureSupported()) {
      this.logCliSkip('display', 'platform_not_supported', { displayId });
      return null;
    }
    const displayIndex = this.resolveDisplayIndex(displayId);
    if (!displayIndex) {
      this.logCliSkip('display', 'invalid_display_id', { displayId });
      return null;
    }

    try {
      verboseLog('📸 [DesktopCapturerService] CLI display capture', {
        displayId,
        displayIndex,
      });
      const buffer = await this.runCliCaptureCommand(
        ['-x', '-D', String(displayIndex)],
        format,
        quality
      );
      return buffer;
    } catch (error) {
      // Enhanced CLI failure logging
      const errorMessage = error instanceof Error ? error.message : String(error);
      const errorCode = (error as any)?.code;
      const stderr = (error as any)?.stderr?.toString();
      const stdout = (error as any)?.stdout?.toString();

      console.error('❌ [DesktopCapturerService] CLI display capture failed', {
        displayId,
        displayIndex,
        command: `screencapture -x -D ${displayIndex}`,
        errorMessage,
        errorCode,
        stderr: stderr?.substring(0, 200),
        stdout: stdout?.substring(0, 200),
        isRecoverable: false,
      });

      console.warn('⚠️ [DesktopCapturerService] CLI display capture failed:', error);
      return null;
    }
  }

  private async captureCliFrameBuffer(session: CaptureSession): Promise<Buffer | null> {
    let rawBuffer: Buffer | null = null;
    if (session.targetType === 'window') {
      const windowRequest: WindowCaptureRequest = {
        id: session.windowId,
        bounds: session.windowBounds ?? undefined,
        isOnScreen: session.windowIsOnScreen,
      };
      if (typeof session.windowNumericId !== 'undefined') {
        windowRequest.numericId = session.windowNumericId;
      }
      rawBuffer = await this.captureWindowBufferViaCli(
        windowRequest,
        session.format,
        session.quality
      );
    } else if (session.targetType === 'display') {
      rawBuffer = await this.captureDisplayBufferViaCli(
        session.displayId,
        session.format,
        session.quality
      );
    }
    if (!rawBuffer) {
      return null;
    }
    return rawBuffer;
  }

  /**
   * Determine the current screen recording permission status, if available
   */
  private getScreenRecordingStatus():
    | 'unknown'
    | 'granted'
    | 'denied'
    | 'restricted'
    | 'not-determined' {
    if (
      !this.systemPreferences ||
      typeof this.systemPreferences.getMediaAccessStatus !== 'function'
    ) {
      return 'unknown';
    }

    try {
      const currentStatus = this.systemPreferences.getMediaAccessStatus('screen') as
        | 'granted'
        | 'denied'
        | 'restricted'
        | 'not-determined';

      // Detect permission changes
      if (this.lastPermissionStatus && this.lastPermissionStatus !== currentStatus) {
        console.warn(
          `🔐 [DesktopCapturerService] Screen recording permission changed: ${this.lastPermissionStatus} → ${currentStatus}`
        );
      }
      this.lastPermissionStatus = currentStatus;

      return currentStatus;
    } catch {
      return 'unknown';
    }
  }

  /**
   * Build a descriptive error for empty thumbnails and hint at permission issues when detected
   */
  private createEmptyThumbnailError(targetDescription: string): Error {
    const status = this.getScreenRecordingStatus();
    console.warn(
      `⚠️ [DesktopCapturerService] Empty thumbnail returned for ${targetDescription} (screen recording status: ${status})`
    );
    if (status !== 'unknown' && status !== 'granted') {
      if (!this.screenPermissionWarningLogged) {
        console.warn(
          `⚠️ [DesktopCapturerService] Screen recording permission is "${status}". Desktop captures will fail until it is granted in System Settings.`
        );
        this.screenPermissionWarningLogged = true;

        // Automatically request permission when capture fails due to permission issues
        void this.requestScreenRecordingPermission();
      }

      const hint =
        'Open System Settings → Privacy & Security → Screen Recording, enable "Aglit AI", then restart the desktop app.';
      return new Error(
        `macOS returned an empty thumbnail for ${targetDescription} because Screen Recording permission is "${status}". ${hint}`
      );
    }

    return new Error(`Failed to capture ${targetDescription} - thumbnail is empty`);
  }

  /**
   * Request screen recording permission from macOS.
   * Opens System Settings if permission can't be granted directly.
   */
  private async requestScreenRecordingPermission(): Promise<void> {
    if (process.platform !== 'darwin') {
      return;
    }

    // Prevent multiple simultaneous requests
    if (this.screenPermissionRequestPending) {
      return;
    }

    const status = this.getScreenRecordingStatus();
    if (status === 'granted') {
      return;
    }

    this.screenPermissionRequestPending = true;

    try {
      // Try to request permission via systemPreferences API
      if (
        this.systemPreferences &&
        typeof this.systemPreferences.askForMediaAccess === 'function'
      ) {
        console.log('🔐 [DesktopCapturerService] Requesting screen recording permission...');
        try {
          const granted = await this.systemPreferences.askForMediaAccess('screen');
          if (granted) {
            console.log('✅ [DesktopCapturerService] Screen recording permission granted');
            this.screenPermissionWarningLogged = false; // Reset warning flag
            return;
          }
        } catch (error) {
          // askForMediaAccess('screen') may not be supported on all macOS versions
          console.log(
            'ℹ️ [DesktopCapturerService] askForMediaAccess not supported, opening System Settings'
          );
        }
      }

      // Fall back to opening System Settings
      if (this.shell && typeof this.shell.openExternal === 'function') {
        console.log('🔐 [DesktopCapturerService] Opening System Settings > Screen Recording...');
        const settingsUrl =
          'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';
        await this.shell.openExternal(settingsUrl);
        console.log(
          'ℹ️ [DesktopCapturerService] Please enable screen recording for this app in System Settings and restart'
        );
      }
    } catch (error) {
      console.warn(
        '⚠️ [DesktopCapturerService] Failed to request screen recording permission:',
        error
      );
    } finally {
      // Allow another request after 30 seconds
      setTimeout(() => {
        this.screenPermissionRequestPending = false;
      }, 30000);
    }
  }

  getCaptureHealth(sessionKey: string): CaptureHealthRecord | null {
    return this.captureHealth.get(sessionKey) ?? null;
  }

  private updateCaptureHealth(
    sessionKey: string,
    status: CaptureHealthStatus,
    reason?: string
  ): void {
    const existing = this.captureHealth.get(sessionKey);
    if (existing && existing.status === status && existing.reason === reason) {
      return;
    }
    this.captureHealth.set(sessionKey, {
      status,
      reason,
      updatedAt: Date.now(),
    });
    console.log('[DesktopCapture] health_update', JSON.stringify({ sessionKey, status, reason }));
  }

  private logHealthSnapshot(): void {
    const summary = Array.from(this.captureHealth.entries()).map(([sessionKey, record]) => ({
      sessionKey,
      status: record.status,
      reason: record.reason,
      updatedAt: record.updatedAt,
    }));
    if (summary.length === 0) {
      return;
    }
    console.log('[DesktopCapture] health_snapshot', JSON.stringify(summary));
  }

  private logCaptureEvent(
    session: CaptureSession,
    event: string,
    extra: Record<string, unknown> = {}
  ): void {
    console.log(
      '[DesktopCapture]',
      JSON.stringify({
        event,
        sessionKey: session.sessionKey,
        targetType: session.targetType,
        windowId: session.windowId,
        displayId: session.displayId,
        listeners: session.listeners.size,
        ...extra,
      })
    );
  }
}

function parseWindowIdentifier(identifier?: string): number | null {
  if (!identifier) {
    return null;
  }

  const match = identifier.match(/window:(\d+):0/);
  if (match && match[1]) {
    const parsed = Number.parseInt(match[1], 10);
    return Number.isFinite(parsed) ? parsed : null;
  }

  const direct = Number.parseInt(identifier, 10);
  return Number.isFinite(direct) ? direct : null;
}
