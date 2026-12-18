import { exec, execFile } from 'child_process';
import { type Screen } from 'electron';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { container, singleton } from 'tsyringe';
import { promisify } from 'util';

import { PathManager } from '../../../utils/path-manager';
import { ScreenCaptureKitWorker } from '../screen-capture-kit-worker';
import { enumerateWindows } from './window-management-service';
const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
const SCREEN_CAPTURE_KIT_WORKER_GLOBAL_KEY = Symbol.for(
  'aglit.screenCaptureKitWorker.processSingleton'
);
type ScreenCaptureKitWorkerGlobal = typeof globalThis & {
  [SCREEN_CAPTURE_KIT_WORKER_GLOBAL_KEY]?: ScreenCaptureKitWorker;
};
const EMPTY_FRAME_WARNING_THRESHOLD = 5;
const EMPTY_FRAME_ABORT_THRESHOLD = 15;
const DEFAULT_STREAM_CAPTURE_QUALITY = 85; // Higher quality for WebP (better compression than JPEG)
const MIN_WINDOW_CAPTURE_EDGE = 48;
const DEFAULT_WINDOW_CAPTURE_WIDTH = 1440;
const DEFAULT_WINDOW_CAPTURE_HEIGHT = 900;
const MAX_WINDOW_CAPTURE_DIMENSION = 4096;
const AGLIT_APP_ID = 'ai.aglit.desktop';
const DEV_APP_ID = (process.env.AGLIT_DEV_BUNDLE_ID || '').toLowerCase();
const ELECTRON_DEV_APP_ID = 'com.github.electron';
const SYSTEM_UI_APPS = new Set([
  'control center',
  'controlcenter',
  'notification center',
  'notificationcenter',
  'system preferences',
  'systempreferences',
  'system settings',
  'systemsettings',
  'spotlight',
  'siri',
  'dock',
  'window server',
  'windowserver',
  'loginwindow',
  'screencaptureui',
  'universalcontrol',
]);

export interface FrontmostWindowSource {
  appId?: string | null;
  ownerName?: string | null;
  title?: string | null;
  id?: number | null;
  numericId?: number | null;
  zOrderIndex?: number | null;
}

export interface FrontmostWindowSummary {
  label: string;
  title?: string | null;
}

export interface WindowInfo {
  id: string;
  numericId?: number;
  title?: string;
  name: string;
  appName: string;
  appId: string;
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
  appId?: string;
  bounds?: { x?: number; y?: number; width: number; height: number };
  isOnScreen?: boolean;
};

export interface CaptureOptions {
  format?: 'webp' | 'jpeg' | 'png';
  quality?: number; // 0-100 for WebP/JPEG (default: 85 for WebP high quality with better compression)
  width?: number; // Max width for scaling (default: 800)
  height?: number; // Max height for scaling (default: 450)
  allowFocus?: boolean; // When true, capture may temporarily focus/activate the app window
  /** Session ID that owns this capture (for cleanup when session ends) */
  sessionId?: string;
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

export const shouldExcludeFromFrontmost = (win: FrontmostWindowSource): boolean => {
  const appIdLower = (win.appId ?? '').toLowerCase();
  const ownerLower = (win.ownerName ?? '').toLowerCase();
  const titleLower = (win.title ?? '').toLowerCase();

  if (SYSTEM_UI_APPS.has(ownerLower) || SYSTEM_UI_APPS.has(ownerLower.replace(/\s+/g, ''))) {
    return true;
  }

  if (appIdLower === AGLIT_APP_ID) return true;
  if (DEV_APP_ID && appIdLower === DEV_APP_ID) return true;
  if (appIdLower === ELECTRON_DEV_APP_ID) return true;
  if (ownerLower === 'electron') return true;

  // Windows packaged builds report appId as an executable path. Exclude Aglit windows so
  // "frontmost" resolution prefers the user's actual foreground application.
  if (process.platform === 'win32') {
    const normalizedAppId = appIdLower.replace(/\//g, '\\');
    if (normalizedAppId.includes('\\aglit ai.exe')) {
      return true;
    }
    if (ownerLower === 'aglit ai' || ownerLower === 'aglit') {
      return true;
    }
    if (titleLower.includes('aglit session')) {
      return true;
    }
  }

  return false;
};

const formatWindowLabel = (win: FrontmostWindowSource): string | null => {
  const title =
    typeof win.title === 'string' && win.title.trim().length > 0 ? win.title.trim() : null;
  const windowId = typeof win.id === 'number' ? win.id : (win.numericId ?? null);

  if (title && windowId) {
    return `"${title}" (Window Id ${windowId})`;
  }
  if (title) {
    return `"${title}"`;
  }
  if (windowId) {
    return `Window Id ${windowId}`;
  }
  return null;
};

export const formatFrontmostWindowSummary = (
  windows: FrontmostWindowSource[],
  options?: { maxApps?: number }
): FrontmostWindowSummary | null => {
  if (!Array.isArray(windows) || windows.length === 0) {
    return null;
  }

  const candidates = windows.filter(
    win => (win.appId || win.ownerName) && !shouldExcludeFromFrontmost(win)
  );
  if (candidates.length === 0) {
    return null;
  }

  const ordered = [...candidates].sort((a, b) => {
    const aOrder = a.zOrderIndex ?? 999;
    const bOrder = b.zOrderIndex ?? 999;
    return aOrder - bOrder;
  });

  const maxApps = options?.maxApps ?? 10;
  const appEntries: Array<{ key: string; name: string; windows: FrontmostWindowSource[] }> = [];
  const appIndex = new Map<string, number>();

  for (const win of ordered) {
    const appName = win.ownerName || win.appId;
    if (!appName) {
      continue;
    }
    const key = appName.toLowerCase();
    let index = appIndex.get(key);
    if (index === undefined) {
      if (appEntries.length >= maxApps) {
        continue;
      }
      appEntries.push({ key, name: appName, windows: [] });
      index = appEntries.length - 1;
      appIndex.set(key, index);
    }
    if (index < maxApps) {
      appEntries[index].windows.push(win);
    }
  }

  if (appEntries.length === 0) {
    return null;
  }

  const labels: string[] = [];
  appEntries.forEach((entry, appIdx) => {
    labels.push(`${appIdx + 1}. ${entry.name}`);
    const windowLabels = entry.windows
      .map(formatWindowLabel)
      .filter((label): label is string => Boolean(label));
    windowLabels.forEach(label => {
      labels.push(`   - ${label}`);
    });
  });

  const primary = ordered[0];
  const primaryTitle =
    typeof primary?.title === 'string' && primary.title.trim().length > 0
      ? primary.title.trim()
      : null;

  return {
    label: labels.join('\n'),
    title: primaryTitle,
  };
};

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
  appId?: string;
  /** Session ID that owns this capture (for cleanup when session ends) */
  sessionId?: string;
  listeners: Set<FrameListener>;
  format: 'webp' | 'jpeg' | 'png';
  quality: number;
  frameCount: number;
  captureInterval?: NodeJS.Timeout;
  isCapturing: boolean;
  thumbnailSize: { width: number; height: number };
  consecutiveFailures: number; // Track consecutive capture failures
  suspendedUntil?: number;
  captureIntervalMs: number; // Capture interval in ms (default 500 = 2 FPS)
}

type CaptureHealthStatus = 'healthy' | 'degraded';

interface CaptureHealthRecord {
  status: CaptureHealthStatus;
  reason?: string;
  updatedAt: number;
}

@singleton()
export class WindowRecordingService {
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
  private screenCaptureKitWorker: ScreenCaptureKitWorker | null = null;

  private getSourcesQueue: Promise<any> = Promise.resolve();
  // Cache getSources() results to reduce repeated calls
  private getSourcesCache: {
    result: Electron.DesktopCapturerSource[] | null;
    timestamp: number;
    cacheKey: string | null;
  } = { result: null, timestamp: 0, cacheKey: null };
  private readonly GET_SOURCES_CACHE_TTL_MS = 5000; // 5 seconds cache
  private readonly GET_SOURCES_TIMEOUT_MS = 15000;

  // Exponential backoff for getSources() failures
  private getSourcesFailureCount = 0;
  private getSourcesBackoffUntil = 0;

  constructor() {
    try {
      // Check if we're in Electron context
      const electron = require('electron');
      const desktopCapturer =
        electron && typeof electron === 'object' ? electron.desktopCapturer : null;
      if (!desktopCapturer || typeof desktopCapturer.getSources !== 'function') {
        throw new Error('desktopCapturer unavailable');
      }
      this.desktopCapturer = desktopCapturer;
      this.systemPreferences = electron.systemPreferences ?? null;
      this.shell = electron.shell ?? null;
      this.screen = electron.screen ?? null;
      this.isElectronContext = true;
      verboseLog('✅ [WindowRecordingService] Initialized in Electron context');

      this.healthLoggerInterval = setInterval(() => {
        this.logHealthSnapshot();
      }, 30_000);
      this.healthLoggerInterval.unref?.();
    } catch (error) {
      verboseLog('ℹ️  [WindowRecordingService] Electron APIs unavailable; CLI capture only');
    }
  }

  public warmScreenshotWorker(): void {
    // Keep capture lazy. On constrained managed VMs, eager ScreenCaptureKit warmup can block
    // startup health and make the entire remote access surface unavailable.
  }

  async restartScreenCaptureHelper(): Promise<void> {
    if (process.platform !== 'darwin' || !this.screenCaptureKitWorker) {
      return;
    }
    await this.screenCaptureKitWorker.restart();
  }

  async verifyScreenCaptureHelperReady(
    timeoutMs = 30000,
    useSwiftOnMac = false
  ): Promise<number | null> {
    if (process.platform === 'win32') {
      this.assertScreenRecordingPermission('display readiness probe');
      // Run in the serving interactive runtime. Windows has no ScreenCaptureKit helper;
      // a successful no-op here is not capture proof. The existing native fallback has
      // its own bounded child watchdog and removes its temporary frame in finally.
      let timer: NodeJS.Timeout | undefined;
      try {
        const buffer = await Promise.race([
          this.captureDisplayScreenshotViaWindowsFallbackToBuffer(
            this.getPrimaryDisplayIndex(), 'png', 100, 320, 200
          ),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Windows display readiness probe timed out')), Math.max(1, timeoutMs));
            timer.unref?.();
          }),
        ]);
        if (!Buffer.isBuffer(buffer) || buffer.length <= 8 ||
            !buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
          throw new Error('Windows display readiness probe returned no PNG frame');
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
      return null;
    }
    if (process.platform !== 'darwin') {
      return null;
    }
    if (this.isElectronContext && !useSwiftOnMac) {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          this.captureDisplayScreenshotViaDesktopCapturerToBuffer(1, 'png', 100, 320, 200),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('macOS display readiness probe timed out')), Math.max(1, timeoutMs));
            timer.unref?.();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      return null;
    }
    const worker = this.getScreenCaptureKitWorker();
    const sessionKey = `readiness:${process.pid}`;
    const deadline = Date.now() + Math.max(1, timeoutMs);
    const probe = async (remainingMs: number): Promise<void> => {
      const result = await worker.capture({
        target: 'display',
        displayId: 1,
        width: 320,
        height: 200,
        // A cold ScreenCaptureKit discovery on a managed VM can exceed 30 seconds.
        // Keep one bounded attempt alive for the caller's actual readiness budget
        // instead of repeatedly killing the helper just before it can return.
        timeoutMs: Math.max(4000, remainingMs - 1000),
        sessionKey,
        keepAlive: true,
      });
      if (!Buffer.isBuffer(result.buffer) || result.buffer.length === 0) {
        throw new Error('Screen capture helper readiness probe returned an empty frame');
      }
    };

    const runWithTimeout = (remainingMs: number): Promise<void> => {
      let timer: NodeJS.Timeout | null = null;
      return Promise.race([
        probe(remainingMs),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `Screen capture helper display readiness probe timed out after ${remainingMs}ms`
                )
              ),
            Math.max(1, remainingMs)
          );
          timer.unref?.();
        }),
      ]).finally(() => {
        if (timer) {
          clearTimeout(timer);
        }
      });
    };

    try {
      await runWithTimeout(Math.max(1, deadline - Date.now()));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/declined TCCs|Screen Recording permission/i.test(message)) {
        throw new Error(
          `${message}. Screen capture permission is not recoverable by restarting the helper.`
        );
      }
      const remainingBeforeRestart = deadline - Date.now();
      if (remainingBeforeRestart <= 5000) {
        throw error;
      }
      await worker.restart();
      const remainingAfterRestart = deadline - Date.now();
      if (remainingAfterRestart <= 1000) {
        throw error;
      }
      await runWithTimeout(remainingAfterRestart);
    } finally {
      await worker.release(sessionKey).catch(() => undefined);
    }
    return worker.servicePid;
  }

  private getScreenCaptureKitWorker(): ScreenCaptureKitWorker {
    if (!this.screenCaptureKitWorker) {
      // The API dev server hot-reloads modules without replacing the Node process. A DI
      // `@singleton` is only singleton within one module/container generation, so keeping the
      // native helper on the process global prevents every HMR generation from leaking its own
      // ScreenCaptureKit process.
      const processGlobal = globalThis as ScreenCaptureKitWorkerGlobal;
      this.screenCaptureKitWorker =
        processGlobal[SCREEN_CAPTURE_KIT_WORKER_GLOBAL_KEY] ?? new ScreenCaptureKitWorker();
      processGlobal[SCREEN_CAPTURE_KIT_WORKER_GLOBAL_KEY] = this.screenCaptureKitWorker;
    }
    return this.screenCaptureKitWorker;
  }

  private queueGetSources(
    options: Electron.SourcesOptions,
    config: { disableCache?: boolean } = {}
  ): Promise<Electron.DesktopCapturerSource[]> {
    const disableCache = config.disableCache ?? false;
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
        !disableCache &&
        this.getSourcesCache.cacheKey === cacheKey &&
        this.getSourcesCache.result !== null &&
        now - this.getSourcesCache.timestamp < this.GET_SOURCES_CACHE_TTL_MS
      ) {
        verboseLog(
          `📦 [WindowRecordingService] Using cached getSources() result (age: ${now - this.getSourcesCache.timestamp}ms)`
        );
        return this.getSourcesCache.result;
      }

      // Check exponential backoff
      if (now < this.getSourcesBackoffUntil) {
        const waitMs = this.getSourcesBackoffUntil - now;
        verboseLog(
          `⏸️  [WindowRecordingService] getSources() in backoff, waiting ${waitMs}ms (failures: ${this.getSourcesFailureCount})`
        );
        throw new Error(
          `getSources() in exponential backoff due to ${this.getSourcesFailureCount} consecutive failures. Retry after ${waitMs}ms.`
        );
      }

      try {
        let timeout: NodeJS.Timeout | null = null;
        const sources = await Promise.race([
          this.desktopCapturer.getSources(options) as Promise<Electron.DesktopCapturerSource[]>,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => {
              reject(
                new Error(
                  `desktopCapturer.getSources timed out after ${this.GET_SOURCES_TIMEOUT_MS}ms`
                )
              );
            }, this.GET_SOURCES_TIMEOUT_MS);
            timeout.unref?.();
          }),
        ]).finally(() => {
          if (timeout) {
            clearTimeout(timeout);
          }
        });

        // Success - reset failure count and update cache
        this.getSourcesFailureCount = 0;
        this.getSourcesBackoffUntil = 0;
        if (!disableCache) {
          this.getSourcesCache = {
            result: sources,
            timestamp: now,
            cacheKey,
          };
        }

        verboseLog(
          `✅ [WindowRecordingService] getSources() succeeded, cached ${sources.length} sources`
        );
        return sources;
      } catch (error) {
        // Failure - increment count and set backoff
        this.getSourcesFailureCount++;
        // Exponential backoff: 1s, 2s, 4s, 8s, 16s, max 30s
        const backoffMs = Math.min(1000 * Math.pow(2, this.getSourcesFailureCount - 1), 30000);
        this.getSourcesBackoffUntil = now + backoffMs;

        console.warn(
          `⚠️ [WindowRecordingService] getSources() failed (attempt ${this.getSourcesFailureCount}), backing off for ${backoffMs}ms:`,
          error
        );
        throw error;
      }
    };

    const queuedGetSources = this.getSourcesQueue.then(executeGetSources, executeGetSources);
    this.getSourcesQueue = queuedGetSources.catch(() => undefined);
    return queuedGetSources;
  }

  private async captureFramePreferred(session: CaptureSession): Promise<void> {
    const captureStart = Date.now();
    try {
      const width = Math.round(session.thumbnailSize?.width ?? DEFAULT_WINDOW_CAPTURE_WIDTH);
      const height = Math.round(session.thumbnailSize?.height ?? DEFAULT_WINDOW_CAPTURE_HEIGHT);
      const buffer =
        session.targetType === 'display'
          ? await this.captureDisplayScreenshotBuffer(session.displayId ?? '1', {
              format: session.format,
              quality: session.quality,
              width,
              height,
              allowRetry: false,
              sessionId: session.sessionId,
            })
          : await this.captureWindowScreenshotBuffer(
              {
                id: session.windowId,
                numericId: session.windowNumericId,
                title: session.windowName,
                name: session.windowName,
                appName: session.appName,
                appId: session.appId,
                bounds: session.windowBounds ?? undefined,
                isOnScreen: session.windowIsOnScreen,
              },
              {
                format: session.format,
                quality: session.quality,
                width,
                height,
                allowFocus: false,
                allowRetry: false,
                sessionId: session.sessionId,
              }
            );

      session.consecutiveFailures = 0;
      session.suspendedUntil = undefined;
      this.updateCaptureHealth(session.sessionKey, 'healthy');
      this.logCaptureEvent(session, 'frame_capture_success', {
        durationMs: Date.now() - captureStart,
      });
      this.emitFrameFromBuffer(session, buffer);
      return;
    } catch (captureError) {
      session.consecutiveFailures++;
      this.logCaptureEvent(session, 'frame_capture_failed', {
        durationMs: Date.now() - captureStart,
        consecutiveFailures: session.consecutiveFailures,
        error: captureError instanceof Error ? captureError.message : String(captureError),
      });

      const error = this.createEmptyThumbnailError(
        session.targetType === 'display'
          ? `display ${session.displayId ?? session.sessionKey}`
          : `window "${session.windowName}"`
      );

      if (session.consecutiveFailures >= EMPTY_FRAME_ABORT_THRESHOLD) {
        console.warn(
          `⚠️ [WindowRecordingService] ${session.sessionKey} has ${session.consecutiveFailures} consecutive capture failures - ${error.message}`
        );
        this.updateCaptureHealth(session.sessionKey, 'degraded', error.message);
        session.suspendedUntil = Date.now() + 2000;
      } else {
        this.updateCaptureHealth(session.sessionKey, 'degraded', error.message);
      }
    }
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
            appId: filterBundleId,
            appName: filterAppName,
          }),
          new Promise<any[]>((_, reject) =>
            setTimeout(() => reject(new Error('Window enumeration timed out after 8s')), 8000)
          ),
        ]);
      } catch (enumError) {
        console.warn(
          '⚠️ [WindowRecordingService] Window enumeration failed, using desktopCapturer only:',
          enumError
        );
      }

      // Create lookup map for enumerated window metadata
      const metadataById = new Map<string, any>();
      for (const window of enumeratedWindows) {
        metadataById.set(window.id, window);
        const numericId = parseWindowIdentifier(String(window.id));
        if (numericId !== null) {
          metadataById.set(String(numericId), window);
        }
      }

      const normalizedFilter = filterBundleId ? filterBundleId.toLowerCase() : null;
      const normalizedFilterToken = normalizedFilter
        ? normalizedFilter.split(/[.:]/).filter(Boolean).pop() || normalizedFilter
        : null;
      const normalizedAppFilter = filterAppName ? filterAppName.toLowerCase() : null;

      // Filter sources based on Electron's native window list
      const filtered = sources.filter((source: Electron.DesktopCapturerSource) => {
        const metadata =
          metadataById.get(source.id) ??
          metadataById.get(String(parseWindowIdentifier(String(source.id)) ?? ''));
        const sourceName = source.name || '';
        const sourceNameLower = sourceName.toLowerCase();

        // Extract app name from source.name (format: "Window Title - App Name")
        // Only trust this on macOS or when it matches enumerated metadata.
        const appNameMatch = sourceName.match(/\s-\s([^-]+)$/);
        const parsedAppName = appNameMatch ? appNameMatch[1] : null;
        const metadataAppName = metadata?.appName;
        const appName =
          metadataAppName &&
          parsedAppName &&
          parsedAppName.toLowerCase() === metadataAppName.toLowerCase()
            ? parsedAppName
            : metadataAppName ||
              (process.platform === 'darwin' && parsedAppName ? parsedAppName : sourceName);
        const appNameLower = appName.toLowerCase();

        // Skip Aglit AI windows
        if (sourceNameLower.includes('aglit ai') || appNameLower.includes('electron')) {
          return false;
        }

        // Apply filters
        if (normalizedFilter) {
          const bundleLower = metadata?.appId?.toLowerCase() || '';

          // CRITICAL: Only match appId if we have actual metadata
          // Empty appId should NOT match anything (was matching everything due to ''.includes('') bug)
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

          // When filtering by appId, require appId match OR fallback to token/app name pattern matching
          if (!bundleMatch && !appMatch && !tokenMatch) {
            return false;
          }

          // If filtering by a bundle ID pattern (contains dots) but we don't have metadata,
          // allow fallback to app name matching as last resort (e.g., "org.blenderfoundation.blender" → "Blender")
          if (normalizedFilter.includes('.') && (!metadata || !metadata.appId)) {
            // Extract last segment of bundle ID as app name (e.g., "blender" from "org.blenderfoundation.blender")
            const bundleAppName = normalizedFilter.split('.').pop() || '';
            const hasAppNameMatch =
              bundleAppName &&
              (appNameLower.includes(bundleAppName) || sourceNameLower.includes(bundleAppName));

            if (!hasAppNameMatch) {
              console.warn(
                `⚠️ [WindowRecordingService] Filtering by bundle ID "${normalizedFilter}" but window "${sourceName}" has no metadata and app name doesn't match - skipping`
              );
              return false;
            } else {
              verboseLog(
                `✅ [WindowRecordingService] Fallback match for "${normalizedFilter}": window "${sourceName}" matched by app name (no metadata available)`
              );
            }
          }
        }

        if (normalizedAppFilter) {
          const bundleLower = metadata?.appId?.toLowerCase() || '';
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
          `⚠️ [WindowRecordingService] No windows matched filter (${
            filterBundleId || filterAppName
          }). Found ${sources.length} total windows, ${enumeratedWindows.length} with metadata`
        );
      }

      return filtered.map((source: Electron.DesktopCapturerSource) => {
        const metadata =
          metadataById.get(source.id) ??
          metadataById.get(String(parseWindowIdentifier(String(source.id)) ?? ''));
        const sourceName = source.name || '';

        // Extract app name from source.name (format: "Window Title - App Name")
        // Only trust this on macOS or when it matches enumerated metadata.
        const appNameMatch = sourceName.match(/\s-\s([^-]+)$/);
        const parsedAppName = appNameMatch ? appNameMatch[1] : null;
        const metadataAppName = metadata?.appName;
        const useParsedAppName =
          process.platform === 'darwin' ||
          (metadataAppName &&
            parsedAppName &&
            parsedAppName.toLowerCase() === metadataAppName.toLowerCase());
        const appName = useParsedAppName
          ? parsedAppName || metadataAppName || sourceName
          : metadataAppName || sourceName;
        const windowTitle =
          useParsedAppName && appNameMatch
            ? sourceName.substring(0, sourceName.lastIndexOf(' - '))
            : sourceName;
        const numericId = parseWindowIdentifier(source.id);

        return {
          id: source.id,
          numericId: numericId ?? undefined,
          title: metadata?.title || windowTitle || appName,
          name: windowTitle || appName,
          appName: appName,
          appId: metadata?.appId || '',
          ownerName: metadata?.ownerName || appName,
          isOnScreen: metadata?.isOnScreen ?? true,
          frontmost: metadata?.isFrontmost ?? undefined,
          bounds: metadata?.bounds,
        };
      });
    } catch (error) {
      console.error('❌ [WindowRecordingService] Failed to list windows:', error);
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
        `🎥 [WindowRecordingService] Creating NEW capture session for window: ${sessionKey}`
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
        sessionId: options.sessionId,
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
        captureIntervalMs: 500, // Default 2 FPS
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

        console.log(`📐 [WindowRecordingService] Window ${windowId} capture size`, thumbnailSize, {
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
        session.appId = windowInfo.appId;

        console.log(`📐 [WindowRecordingService] Window ${windowId} capture size`, thumbnailSize);
        await this.startCaptureLoop(session);

        verboseLog(`✅ [WindowRecordingService] Capture session started for ${session.appName}`);
      } catch (error) {
        console.error('❌ [WindowRecordingService] Failed to start capture:', error);
        this.captureSessions.delete(sessionKey);
        throw error;
      }
    } else {
      console.log(
        `♻️ [WindowRecordingService] Reusing existing capture session for window: ${sessionKey} (${session.listeners.size} listeners)`
      );
    }

    if (!addedListenerDuringSetup) {
      session.listeners.add(listener);
    }
    verboseLog(
      `👂 [WindowRecordingService] Added listener to window ${sessionKey} (${session.listeners.size} total)`
    );

    // Return unsubscribe function
    const unsubscribe = async () => {
      const existingSession = this.captureSessions.get(sessionKey);
      if (!existingSession) {
        return;
      }

      existingSession.listeners.delete(listener);
      verboseLog(
        `🔇 [WindowRecordingService] Removed listener from window ${sessionKey} (${existingSession.listeners.size} remaining)`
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
    console.log(`📐 [WindowRecordingService] Display ${displayKey} capture size`, thumbnailSize, {
      requested: options,
    });

    let session = this.captureSessions.get(sessionKey);

    let addedListenerDuringSetup = false;
    if (!session) {
      console.log(
        `🎥 [WindowRecordingService] Creating NEW capture session for display: ${displayKey}`
      );

      const placeholderSession: CaptureSession = {
        sessionKey,
        targetType: 'display',
        windowId: sessionKey,
        displayId: typeof normalizedDisplayId === 'number' ? normalizedDisplayId : displayKey,
        appName: `Display ${displayKey}`,
        windowName: `Display ${displayKey}`,
        sessionId: options.sessionId,
        listeners: new Set([listener]),
        format,
        quality,
        frameCount: 0,
        captureInterval: undefined,
        isCapturing: false,
        thumbnailSize,
        consecutiveFailures: 0,
        captureIntervalMs: 500, // Default 2 FPS
      };
      addedListenerDuringSetup = true;
      this.captureSessions.set(sessionKey, placeholderSession);
      session = placeholderSession;
      this.logCaptureEvent(session, 'session_start');

      try {
        await this.startCaptureLoop(session);
        verboseLog(`✅ [WindowRecordingService] Capture session started for display ${displayKey}`);
      } catch (error) {
        console.error('❌ [WindowRecordingService] Failed to start display capture:', error);
        this.captureSessions.delete(sessionKey);
        throw error;
      }
    } else {
      console.log(
        `♻️ [WindowRecordingService] Reusing existing capture session for display: ${displayKey} (${session.listeners.size} listeners)`
      );
    }

    if (!addedListenerDuringSetup) {
      session.listeners.add(listener);
    }
    verboseLog(
      `👂 [WindowRecordingService] Added listener to display ${displayKey} (${session.listeners.size} total)`
    );

    const unsubscribe = async () => {
      const existingSession = this.captureSessions.get(sessionKey);
      if (!existingSession) {
        return;
      }

      existingSession.listeners.delete(listener);
      verboseLog(
        `🔇 [WindowRecordingService] Removed listener from display ${displayKey} (${existingSession.listeners.size} remaining)`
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
      console.warn('⚠️ [WindowRecordingService] Failed to resolve display bounds:', error);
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
          '⚠️ [WindowRecordingService] Failed to resolve display via getDisplayMatching:',
          error
        );
      }
    }

    try {
      return this.screen.getPrimaryDisplay() ?? null;
    } catch (error) {
      console.warn('⚠️ [WindowRecordingService] Unable to resolve primary display:', error);
      return null;
    }
  }


  /**
   * Start the frame capture loop for a session
   * Uses desktopCapturer.getSources() thumbnails for frame capture
   */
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
    const permissionStatus = this.getScreenRecordingStatus();
    if (permissionStatus !== 'granted') {
      console.warn(
        `⚠️ [WindowRecordingService] Starting capture loop with non-granted screen permission status="${permissionStatus}" for ${session.sessionKey}. Capture will proceed and rely on helper-level validation.`
      );
      if (permissionStatus === 'denied' || permissionStatus === 'restricted') {
        void this.requestScreenRecordingPermission({ forceOpenSettings: true });
      } else if (permissionStatus === 'not-determined') {
        void this.requestScreenRecordingPermission();
      }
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
          `⏸️  [WindowRecordingService] Pausing capture for ${session.sessionKey} for ${delay}ms (recovering from repeated failures)`
        );
        session.captureInterval = setTimeout(captureFrame, delay);
        return;
      }

      const frameStartTime = Date.now();
      console.log(
        `🎬 [WindowRecordingService] Starting capture for ${session.sessionKey} (frame ${session.frameCount})`
      );
      this.logCaptureEvent(session, 'frame_start', {
        frame: session.frameCount,
      });

      try {
        // Increment frame count
        session.frameCount++;

        try {
          await this.captureFramePreferred(session);
        } catch (captureError) {
          console.error('❌ [WindowRecordingService] Frame capture error:', captureError);
        }
      } catch (error) {
        console.error('❌ [WindowRecordingService] Frame capture error:', error);
      } finally {
        // Schedule next capture atomically - only after this one completes
        // This prevents overlapping captures that exhaust desktopCapturer resources
        if (session.isCapturing) {
          const captureIntervalMs = session.captureIntervalMs ?? 500; // Use session interval or default 2 FPS
          const frameElapsedMs = Date.now() - frameStartTime;
          const delayMs = Math.max(0, captureIntervalMs - frameElapsedMs);

          console.log(
            `⏱️  [WindowRecordingService] Frame capture for ${session.sessionKey} took ${frameElapsedMs}ms total, next in ${delayMs}ms (interval=${captureIntervalMs}ms)`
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
      `▶️  [WindowRecordingService] Started atomic capture loop for ${captureLabel} (~2fps)`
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
      console.log(`⚠️ [WindowRecordingService] No capture session found for ${windowId}`);
      return;
    }
    const sessionKey = session.sessionKey;

    const stopLabel =
      session.targetType === 'display'
        ? `display:${session.displayId ?? 'unknown'}`
        : (session.windowId ?? windowId);
    console.log(`⏹️  [WindowRecordingService] Stopping capture for ${stopLabel}`);

    // Stop capture loop (now uses setTimeout instead of setInterval)
    session.isCapturing = false;
    if (session.captureInterval) {
      clearTimeout(session.captureInterval);
      session.captureInterval = undefined;
    }

    // Remove session
    this.captureSessions.delete(windowId);
    console.log(`✅ [WindowRecordingService] Capture stopped for ${stopLabel}`);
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
      verboseLog(`✅ [WindowRecordingService] Focused application: ${appName}`);

      // Wait a bit for the window to come to front
      await new Promise(resolve => setTimeout(resolve, 500));
    } catch (error) {
      console.error(`❌ [WindowRecordingService] Failed to focus window:`, error);
      throw error;
    }
  }

  /**
   * Open an application in the background (without stealing focus)
   * App will be visible but not focused, allowing screen recording to work
   * @param appId - The bundle ID of the app to open (e.g., "com.apple.mail")
   */
  async openApplication(appId: string): Promise<void> {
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
      await execAsync(`open -g -b "${appId}"`);
      verboseLog(`✅ [WindowRecordingService] Opened application in background: ${appId}`);

      // Restore previous focus with retry logic (apps may steal focus during launch)
      if (previousApp && previousApp !== 'Aglit AI') {
        await this.ensureAppStaysBackgrounded(previousApp);
      }

      // Wait for the app to launch and be ready for capture
      // Some apps like Messages need more time to create their first window
      verboseLog(`⏳ [WindowRecordingService] Waiting for ${appId} to fully launch...`);
      await new Promise(resolve => setTimeout(resolve, 2500));
    } catch (error) {
      console.error(`❌ [WindowRecordingService] Failed to open application:`, error);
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
                `🎛️ [WindowRecordingService] Restored focus to ${previousProcess} after ${delay}ms retry`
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
        verboseLog(`🎛️ [WindowRecordingService] Restored focus to: ${previousProcess}`);
      }
      return true;
    } catch (error) {
      if (!suppressLogs) {
        console.warn(
          `⚠️ [WindowRecordingService] Failed to restore focus to ${previousProcess}:`,
          error
        );
      }
      return false;
    }
  }

  /**
   * Get window by bundle ID (returns the first matching window)
   * @param appId - The bundle ID to search for (e.g., "com.apple.mail")
   */
  async getWindowByBundleId(appId: string): Promise<WindowInfo | null> {
    const windows = await this.listWindows(appId);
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
        `⚠️ [WindowRecordingService] No capture session found for ${windowId} to update settings`
      );
      return false;
    }

    let updated = false;

    // Update quality if provided
    if (options.quality !== undefined) {
      session.quality = Math.max(1, Math.min(100, options.quality));
      updated = true;
      verboseLog(
        `🔄 [WindowRecordingService] Updated capture quality for window ${windowId}: quality=${session.quality}`
      );
    }

    // Update capture interval if provided
    if (options.intervalMs !== undefined && options.intervalMs > 0) {
      const oldInterval = session.captureIntervalMs;
      session.captureIntervalMs = options.intervalMs;
      updated = true;
      console.log(
        `🔧 [WindowRecordingService] Updated capture interval for ${windowId}: ${oldInterval}ms -> ${options.intervalMs}ms`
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
      `🛑 [WindowRecordingService] Stopping all capture sessions (${sessionCount} active)`
    );

    if (sessionCount === 0) {
      console.log(`✅ [WindowRecordingService] No active capture sessions to stop`);
      return;
    }

    const windowIds = Array.from(this.captureSessions.keys());
    for (const windowId of windowIds) {
      await this.stopWindowCapture(windowId);
    }

    console.log(`✅ [WindowRecordingService] Stopped ${windowIds.length} capture session(s)`);
  }

  async shutdown(): Promise<void> {
    try {
      await this.stopAllCaptures();
    } catch (error) {
      console.warn('⚠️ [WindowRecordingService] Failed to stop captures during shutdown:', error);
    }

    if (this.healthLoggerInterval) {
      clearInterval(this.healthLoggerInterval);
      this.healthLoggerInterval = null;
    }

    const screenCaptureKitWorker = this.screenCaptureKitWorker;
    this.screenCaptureKitWorker = null;
    if (screenCaptureKitWorker) {
      try {
        await screenCaptureKitWorker.dispose();
      } catch (error) {
        console.warn(
          '⚠️ [WindowRecordingService] Failed to stop screen capture helper during shutdown:',
          error
        );
      }
    }
  }

  /**
   * Stop all capture sessions for a specific sessionId.
   * Matches captures where sessionId matches the given sessionId.
   */
  async stopCapturesForSession(sessionId: string): Promise<void> {
    const matchingKeys: string[] = [];
    for (const [key, session] of this.captureSessions.entries()) {
      if (session.sessionId === sessionId) {
        matchingKeys.push(key);
      }
    }

    if (matchingKeys.length > 0) {
      console.log(
        `🛑 [WindowRecordingService] Stopping ${matchingKeys.length} capture(s) for session ${sessionId}`
      );

      for (const key of matchingKeys) {
        await this.stopWindowCapture(key);
      }
    }

    if (matchingKeys.length === 0) {
      console.log(`✅ [WindowRecordingService] No active captures for session ${sessionId}`);
    } else {
      console.log(`✅ [WindowRecordingService] Stopped captures for session ${sessionId}`);
    }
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
      allowRetry?: boolean;
      /** WebRTC video must remain under the stable Screen Control owner, including Dev. */
      nativeOwnerOnly?: boolean;
      /** Session ID that owns this capture (for cleanup when session ends) */
      sessionId?: string;
    }
  ): Promise<void> {
    const buffer = await this.captureWindowScreenshotBuffer(windowInfo, options);
    const fileHandle = await fs.open(outputPath, 'w');
    try {
      await fileHandle.writeFile(buffer);
      await fileHandle.sync();
    } finally {
      await fileHandle.close();
    }
  }

  async captureWindowScreenshotBuffer(
    windowInfo: WindowCaptureRequest,
    options?: {
      /** Exact-window evidence must never fall back to a display crop. */
      allowBoundsFallback?: boolean;
      format?: 'webp' | 'jpeg' | 'png';
      quality?: number;
      width?: number;
      height?: number;
      allowFocus?: boolean;
      allowRetry?: boolean;
      /** WebRTC video must remain under the stable Screen Control owner, including Dev. */
      nativeOwnerOnly?: boolean;
      /** Session ID that owns this capture (for cleanup when session ends) */
      sessionId?: string;
    }
  ): Promise<Buffer> {
    const format = options?.format ?? 'webp';
    const quality = format === 'png' ? 100 : (options?.quality ?? 85);
    const captureSize = this.resolveWindowCaptureDimensions(windowInfo, {
      width: options?.width,
      height: options?.height,
    });
    const width = captureSize.width;
    const height = captureSize.height;

    verboseLog(`📸 [WindowRecordingService] Capturing window screenshot`, {
      windowId: windowInfo.id ?? windowInfo.numericId,
      bounds: windowInfo.bounds,
      captureSize: { width, height },
      scaleFactor: captureSize.scaleFactor,
    });

    if (process.platform === 'linux') {
      return await this.captureWindowScreenshotViaLinuxBoundsFallbackToBuffer(
        windowInfo,
        format,
        quality,
        width,
        height
      );
    }

    if (process.platform === 'darwin' && (options?.nativeOwnerOnly || !this.isElectronContext ||
        (!PathManager.isDevMode() && process.env.AGLIT_LOCAL_GUEST !== '1'))) {
      return await this.captureWindowScreenshotViaScreenCaptureKitToBuffer(
        windowInfo,
        format,
        quality,
        width,
        height
      );
    }

    if (process.platform !== 'darwin') this.assertScreenRecordingPermission('window screenshot');

    try {
      return await this.captureWindowScreenshotViaDesktopCapturerToBuffer(
        windowInfo,
        format,
        quality,
        width,
        height
      );
    } catch (error) {
      if (process.platform === 'win32' && options?.allowBoundsFallback !== false) {
        console.warn(
          '[WindowRecordingService] Electron window capture failed; using Windows bounds fallback:',
          error
        );
        return await this.captureWindowScreenshotViaWindowsBoundsFallbackToBuffer(
          windowInfo,
          format,
          quality,
          width,
          height
        );
      }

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
      allowRetry?: boolean;
      /** WebRTC video must remain under the stable Screen Control owner, including Dev. */
      nativeOwnerOnly?: boolean;
      /** Session ID that owns this capture (for cleanup when session ends) */
      sessionId?: string;
    }
  ): Promise<void> {
    const buffer = await this.captureDisplayScreenshotBuffer(displayId, options);
    const fileHandle = await fs.open(outputPath, 'w');
    try {
      await fileHandle.writeFile(buffer);
      await fileHandle.sync();
    } finally {
      await fileHandle.close();
    }
  }

  // Transport adapters share the canonical native worker and its signed owner.
  async startWebRtcSystemAudio(input: {sessionKey: string; displayId: number}): Promise<void> {
    if (process.platform !== 'darwin') throw Error('Native speaker audio requires macOS');
    await this.getScreenCaptureKitWorker().startSystemAudio(input);
  }

  async readWebRtcSystemAudio(input: {sessionKey: string; maxFrames: number; timeoutMs: number}) {
    return this.getScreenCaptureKitWorker().readSystemAudio(input);
  }

  async stopWebRtcSystemAudio(sessionKey: string): Promise<void> {
    await this.getScreenCaptureKitWorker().stopSystemAudio(sessionKey);
  }

  async captureDisplayScreenshotBuffer(
    displayId: number | string,
    options?: {
      format?: 'webp' | 'jpeg' | 'png';
      quality?: number;
      width?: number;
      height?: number;
      allowRetry?: boolean;
      /** WebRTC video must remain under the stable Screen Control owner, including Dev. */
      nativeOwnerOnly?: boolean;
      /** Session ID that owns this capture (for cleanup when session ends) */
      sessionId?: string;
    }
  ): Promise<Buffer> {
    const format = options?.format ?? 'webp';
    const quality = format === 'png' ? 100 : (options?.quality ?? 85);
    const width = options?.width && options.width > 0 ? Math.round(options.width) : undefined;
    const height = options?.height && options.height > 0 ? Math.round(options.height) : undefined;

    const logDisplayLabel =
      typeof displayId === 'string'
        ? displayId.trim().length > 0
          ? displayId.trim()
          : '1'
        : typeof displayId === 'number' && Number.isFinite(displayId)
          ? String(Math.trunc(displayId))
          : '1';

    verboseLog(`📸 [WindowRecordingService] Capturing screenshot of display ${logDisplayLabel}`);

    if (process.platform === 'darwin' && (options?.nativeOwnerOnly || !this.isElectronContext ||
        (!PathManager.isDevMode() && process.env.AGLIT_LOCAL_GUEST !== '1'))) {
      return await this.captureDisplayScreenshotViaScreenCaptureKitToBuffer(
        displayId,
        format,
        quality,
        width,
        height
      );
    }

    if (process.platform !== 'darwin') this.assertScreenRecordingPermission('display screenshot');

    try {
      return await this.captureDisplayScreenshotViaDesktopCapturerToBuffer(
        displayId,
        format,
        quality,
        width,
        height
      );
    } catch (error) {
      if (process.platform === 'linux') {
        console.warn(
          '[WindowRecordingService] Electron display capture failed; using Linux screenshot fallback:',
          error
        );
        return await this.captureDisplayScreenshotViaLinuxFallbackToBuffer(
          format,
          quality,
          width,
          height
        );
      }
      if (process.platform === 'win32') {
        console.warn(
          '[WindowRecordingService] Electron display capture failed; using CopyFromScreen fallback:',
          error
        );
        return await this.captureDisplayScreenshotViaWindowsFallbackToBuffer(
          displayId,
          format,
          quality,
          width,
          height
        );
      }

      throw error;
    }
  }

  private async encodeScreenCaptureKitPngBuffer(
    pngBuffer: Buffer,
    format: 'webp' | 'jpeg' | 'png',
    quality: number
  ): Promise<Buffer> {
    if (format === 'png') {
      return pngBuffer;
    }

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const sharp = require('sharp');
    const normalizedQuality = Math.max(1, Math.min(quality, 100));
    if (format === 'jpeg') {
      return sharp(pngBuffer).jpeg({ quality: normalizedQuality }).toBuffer();
    }
    return sharp(pngBuffer).webp({ quality: normalizedQuality }).toBuffer();
  }

  private async captureDisplayScreenshotViaScreenCaptureKitToBuffer(
    displayId: number | string,
    format: 'webp' | 'jpeg' | 'png',
    quality: number,
    width?: number,
    height?: number
  ): Promise<Buffer> {
    const parsedDisplayId =
      typeof displayId === 'number'
        ? Math.trunc(displayId)
        : Number.parseInt(String(displayId).trim(), 10);
    const helperDisplayId =
      Number.isFinite(parsedDisplayId) && parsedDisplayId > 0 ? parsedDisplayId : 1;
    const result = await this.getScreenCaptureKitWorker().capture({
      target: 'display',
      displayId: helperDisplayId,
      width,
      height,
      timeoutMs: 15000,
      sessionKey: `display:${helperDisplayId}:${Date.now()}`,
      keepAlive: false,
    });
    return this.encodeScreenCaptureKitPngBuffer(result.buffer, format, quality);
  }

  private async captureWindowScreenshotViaScreenCaptureKitToBuffer(
    windowInfo: WindowCaptureRequest,
    format: 'webp' | 'jpeg' | 'png',
    quality: number,
    width: number,
    height: number
  ): Promise<Buffer> {
    const windowNumber = this.resolveNumericWindowIdFromAny(windowInfo.id, windowInfo.numericId);
    if (!windowNumber) {
      throw new Error(`ScreenCaptureKit window capture requires a numeric window id`);
    }
    const result = await this.getScreenCaptureKitWorker().capture({
      target: 'window',
      windowNumber,
      width,
      height,
      timeoutMs: 15000,
      sessionKey: `window:${windowNumber}:${Date.now()}`,
      keepAlive: false,
    });
    return this.encodeScreenCaptureKitPngBuffer(result.buffer, format, quality);
  }

  async listMacCaptureWindows() {
    const { windows } = await this.getScreenCaptureKitWorker().listWindows({ includeOffScreen: true });
    return windows;
  }

  private async captureWindowScreenshotViaDesktopCapturerToBuffer(
    windowInfo: WindowCaptureRequest,
    format: 'webp' | 'jpeg' | 'png',
    quality: number,
    width: number,
    height: number
  ): Promise<Buffer> {
    if (!this.desktopCapturer) {
      throw new Error('desktopCapturer not available');
    }

    const sources = await this.queueGetSources(
      {
        types: ['window'],
        thumbnailSize: { width, height },
        fetchWindowIcons: false,
      },
      { disableCache: true }
    );

    const targetNumericId = this.resolveNumericWindowIdFromAny(windowInfo.id, windowInfo.numericId);
    const targetTitle = (windowInfo.title ?? windowInfo.name ?? '').toLowerCase();
    const targetAppName = (windowInfo.appName ?? '').toLowerCase();
    const targetAppId = (windowInfo.appId ?? '').toLowerCase();
    const appIdSuffix = targetAppId.split('.').filter(Boolean).pop() ?? '';

    const match = (() => {
      if (process.platform === 'darwin') {
        if (!targetNumericId) throw new Error('macOS window capture requires a numeric window id');
        return sources.find(source => parseWindowIdentifier(source.id) === targetNumericId);
      }

      if (process.platform !== 'win32') {
        return sources.find(source => {
          const sourceId = source.id ?? '';
          const sourceName = (source.name ?? '').toLowerCase();
          const sourceNumericId = parseWindowIdentifier(sourceId);
          if (targetNumericId && sourceNumericId && sourceNumericId === targetNumericId) {
            return true;
          }
          if (targetTitle && sourceName.includes(targetTitle)) {
            return true;
          }
          if (targetAppName && sourceName.includes(targetAppName)) {
            return true;
          }
          if (appIdSuffix && sourceName.includes(appIdSuffix)) {
            return true;
          }
          return false;
        });
      }

      // Windows: window IDs can be HWND (enumeration) while desktopCapturer source IDs differ.
      // Prefer numeric ID match when possible; otherwise only accept an unambiguous name match.
      const infos = sources.map(source => {
        const id = String(source.id ?? '');
        const nameLower = String(source.name ?? '').toLowerCase();
        return { source, id, nameLower, numericId: parseWindowIdentifier(id) };
      });

      if (targetNumericId) {
        const byId = infos.find(info => info.numericId === targetNumericId);
        if (byId) return byId.source;
      }

      const candidates = (pred: (nameLower: string) => boolean) =>
        infos.filter(info => pred(info.nameLower));

      const byTitle = targetTitle ? candidates(name => name.includes(targetTitle)) : [];
      if (byTitle.length === 1) return byTitle[0].source;
      if (byTitle.length > 1 && targetAppName) {
        const refined = byTitle.filter(info => info.nameLower.includes(targetAppName));
        if (refined.length === 1) return refined[0].source;
      }

      const byAppName = targetAppName ? candidates(name => name.includes(targetAppName)) : [];
      if (byAppName.length === 1) return byAppName[0].source;

      const bySuffix = appIdSuffix ? candidates(name => name.includes(appIdSuffix)) : [];
      if (bySuffix.length === 1) return bySuffix[0].source;

      return undefined;
    })();

    if (!match) {
      throw new Error(`Window not found in desktopCapturer sources (${windowInfo.title ?? ''})`);
    }

    const thumbnail = match.thumbnail;
    if (!thumbnail || thumbnail.isEmpty()) {
      throw new Error('desktopCapturer thumbnail is empty');
    }

    let buffer: Buffer;
    if (format === 'jpeg') {
      buffer = thumbnail.toJPEG(Math.max(1, Math.min(quality, 100)));
    } else {
      buffer = thumbnail.toPNG();
    }

    if (format === 'webp') {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const sharp = require('sharp');
      buffer = await sharp(buffer).webp({ quality }).toBuffer();
    }
    return buffer;
  }

  private async captureWindowScreenshotViaWindowsBoundsFallbackToBuffer(
    windowInfo: WindowCaptureRequest,
    format: 'webp' | 'jpeg' | 'png',
    quality: number,
    width: number,
    height: number
  ): Promise<Buffer> {
    if (process.platform !== 'win32') {
      throw new Error('Windows bounds fallback is only available on Windows');
    }

    const bounds = windowInfo.bounds;
    if (
      !bounds ||
      !Number.isFinite(bounds.x) ||
      !Number.isFinite(bounds.y) ||
      !Number.isFinite(bounds.width) ||
      !Number.isFinite(bounds.height) ||
      bounds.width <= 0 ||
      bounds.height <= 0
    ) {
      throw new Error('Window bounds unavailable for Windows fallback capture');
    }

    const captureX = Math.round(bounds.x ?? 0);
    const captureY = Math.round(bounds.y ?? 0);
    const captureWidth = Math.max(1, Math.round(bounds.width));
    const captureHeight = Math.max(1, Math.round(bounds.height));
    const targetWidth = Math.max(1, Math.round(width || captureWidth));
    const targetHeight = Math.max(1, Math.round(height || captureHeight));

    const tempPngPath = path.join(
      os.tmpdir(),
      `aglits-desktop-capture-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.png`
    );
    const escapedTempPath = tempPngPath.replace(/'/g, "''");
    const captureScript = [
      '$ErrorActionPreference = "Stop"',
      'Add-Type -AssemblyName System.Drawing',
      `$bitmap = New-Object System.Drawing.Bitmap ${captureWidth}, ${captureHeight}`,
      '$graphics = [System.Drawing.Graphics]::FromImage($bitmap)',
      'try {',
      `  $graphics.CopyFromScreen(${captureX}, ${captureY}, 0, 0, $bitmap.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)`,
      `  $bitmap.Save('${escapedTempPath}', [System.Drawing.Imaging.ImageFormat]::Png)`,
      '} finally {',
      '  $graphics.Dispose()',
      '  $bitmap.Dispose()',
      '}',
    ].join('; ');

    await execFileAsync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', captureScript],
      {
        timeout: 10000,
        maxBuffer: 4 * 1024 * 1024,
      }
    );

    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const sharpLib = require('sharp');
      let image = sharpLib(tempPngPath);
      if (targetWidth !== captureWidth || targetHeight !== captureHeight) {
        image = image.resize(targetWidth, targetHeight, {
          fit: 'fill',
          kernel: sharpLib.kernel.lanczos3,
        });
      }

      if (format === 'jpeg') {
        return image.jpeg({ quality: Math.max(1, Math.min(quality, 100)) }).toBuffer();
      } else if (format === 'webp') {
        return image.webp({ quality: Math.max(1, Math.min(quality, 100)) }).toBuffer();
      } else {
        return image.png({ compressionLevel: 9 }).toBuffer();
      }
    } finally {
      await fs.unlink(tempPngPath).catch(() => undefined);
    }
  }

  private lookupDisplayCaptureBounds(
    displayId: number | string
  ): { x: number; y: number; width: number; height: number } | null {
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
      const targetIndex =
        typeof displayId === 'number' && Number.isFinite(displayId)
          ? Math.max(0, Math.trunc(displayId) - 1)
          : Number.isFinite(Number.parseInt(targetId, 10))
            ? Math.max(0, Number.parseInt(targetId, 10) - 1)
            : -1;

      const selected =
        displays.find(display => String(display.id) === targetId) ??
        (targetIndex >= 0 ? displays[targetIndex] : undefined) ??
        this.screen.getPrimaryDisplay() ??
        displays[0];

      if (!selected?.bounds) {
        return null;
      }

      return {
        x: Math.round(selected.bounds.x ?? 0),
        y: Math.round(selected.bounds.y ?? 0),
        width: Math.max(1, Math.round(selected.bounds.width)),
        height: Math.max(1, Math.round(selected.bounds.height)),
      };
    } catch (error) {
      console.warn('⚠️ [WindowRecordingService] Failed to resolve display capture bounds:', error);
      return null;
    }
  }

  private async captureDisplayScreenshotViaWindowsFallbackToBuffer(
    displayId: number | string,
    format: 'webp' | 'jpeg' | 'png',
    quality: number,
    width?: number,
    height?: number
  ): Promise<Buffer> {
    if (process.platform !== 'win32') {
      throw new Error('Windows display fallback is only available on Windows');
    }

    const bounds = this.lookupDisplayCaptureBounds(displayId);
    if (!bounds) {
      throw new Error('Display bounds unavailable for Windows fallback capture');
    }

    const targetWidth = Math.max(1, Math.round(width || bounds.width));
    const targetHeight = Math.max(1, Math.round(height || bounds.height));
    const tempPngPath = path.join(
      os.tmpdir(),
      `aglits-display-capture-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.png`
    );
    const escapedTempPath = tempPngPath.replace(/'/g, "''");
    const captureScript = [
      '$ErrorActionPreference = "Stop"',
      'Add-Type -AssemblyName System.Drawing',
      `$bitmap = New-Object System.Drawing.Bitmap ${bounds.width}, ${bounds.height}`,
      '$graphics = [System.Drawing.Graphics]::FromImage($bitmap)',
      'try {',
      `  $graphics.CopyFromScreen(${bounds.x}, ${bounds.y}, 0, 0, $bitmap.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)`,
      `  $bitmap.Save('${escapedTempPath}', [System.Drawing.Imaging.ImageFormat]::Png)`,
      '} finally {',
      '  $graphics.Dispose()',
      '  $bitmap.Dispose()',
      '}',
    ].join('; ');

    await execFileAsync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', captureScript],
      {
        timeout: 10000,
        maxBuffer: 4 * 1024 * 1024,
      }
    );

    try {
      return await this.convertImageBufferToTargetFormat(
        await fs.readFile(tempPngPath),
        format,
        quality,
        {
          width: targetWidth,
          height: targetHeight,
        }
      );
    } finally {
      await fs.unlink(tempPngPath).catch(() => undefined);
    }
  }

  private async isBinaryAvailable(command: string): Promise<boolean> {
    try {
      await execFileAsync('bash', ['-lc', `command -v ${command} >/dev/null 2>&1`], {
        timeout: 1500,
      });
      return true;
    } catch {
      return false;
    }
  }

  private async captureLinuxRootScreenshotToPngBuffer(): Promise<Buffer> {
    const tempPngPath = path.join(
      os.tmpdir(),
      `aglit-linux-display-capture-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.png`
    );

    try {
      if (await this.isBinaryAvailable('gnome-screenshot')) {
        await execFileAsync('gnome-screenshot', ['-f', tempPngPath], { timeout: 10000 });
      } else if (await this.isBinaryAvailable('scrot')) {
        await execFileAsync('scrot', ['-z', tempPngPath], { timeout: 10000 });
      } else if (await this.isBinaryAvailable('import')) {
        await execFileAsync('import', ['-window', 'root', tempPngPath], { timeout: 10000 });
      } else {
        throw new Error(
          'No Linux screenshot backend available. Install one of: gnome-screenshot, scrot, imagemagick.'
        );
      }

      return await fs.readFile(tempPngPath);
    } finally {
      await fs.unlink(tempPngPath).catch(() => undefined);
    }
  }

  private async convertImageBufferToTargetFormat(
    inputBuffer: Buffer,
    format: 'webp' | 'jpeg' | 'png',
    quality: number,
    options?: {
      width?: number;
      height?: number;
      extract?: { left: number; top: number; width: number; height: number };
    }
  ): Promise<Buffer> {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const sharpLib = require('sharp');
    let image = sharpLib(inputBuffer);

    if (options?.extract) {
      image = image.extract(options.extract);
    }

    if (
      typeof options?.width === 'number' &&
      options.width > 0 &&
      typeof options?.height === 'number' &&
      options.height > 0
    ) {
      image = image.resize(options.width, options.height, {
        fit: 'fill',
        kernel: sharpLib.kernel.lanczos3,
      });
    }

    if (format === 'jpeg') {
      return await image.jpeg({ quality: Math.max(1, Math.min(quality, 100)) }).toBuffer();
    }

    if (format === 'webp') {
      return await image.webp({ quality: Math.max(1, Math.min(quality, 100)) }).toBuffer();
    }

    return await image.png({ compressionLevel: 9 }).toBuffer();
  }

  private async captureDisplayScreenshotViaLinuxFallbackToBuffer(
    format: 'webp' | 'jpeg' | 'png',
    quality: number,
    width?: number,
    height?: number
  ): Promise<Buffer> {
    const pngBuffer = await this.captureLinuxRootScreenshotToPngBuffer();
    return await this.convertImageBufferToTargetFormat(pngBuffer, format, quality, {
      width,
      height,
    });
  }

  private async captureWindowScreenshotViaLinuxBoundsFallbackToBuffer(
    windowInfo: WindowCaptureRequest,
    format: 'webp' | 'jpeg' | 'png',
    quality: number,
    width: number,
    height: number
  ): Promise<Buffer> {
    if (process.platform !== 'linux') {
      throw new Error('Linux bounds fallback is only available on Linux');
    }

    let bounds = windowInfo.bounds;
    if (
      !bounds ||
      !Number.isFinite(bounds.x) ||
      !Number.isFinite(bounds.y) ||
      !Number.isFinite(bounds.width) ||
      !Number.isFinite(bounds.height) ||
      bounds.width <= 0 ||
      bounds.height <= 0
    ) {
      const windows = await enumerateWindows({ includeOffScreen: true });
      const desiredId = String(windowInfo.id ?? windowInfo.numericId ?? '')
        .trim()
        .toLowerCase();
      const desiredTitle = String(windowInfo.title ?? windowInfo.name ?? '')
        .trim()
        .toLowerCase();
      const desiredApp = String(windowInfo.appName ?? windowInfo.appId ?? '')
        .trim()
        .toLowerCase();
      const match = windows.find(window => {
        const windowId = String(window.id ?? '')
          .trim()
          .toLowerCase();
        const windowTitle = String(window.title ?? '')
          .trim()
          .toLowerCase();
        const windowApp = String(window.appName ?? window.appId ?? '')
          .trim()
          .toLowerCase();
        if (desiredId && windowId === desiredId) {
          return true;
        }
        if (desiredTitle && windowTitle.includes(desiredTitle)) {
          return true;
        }
        if (desiredApp && windowApp.includes(desiredApp)) {
          return true;
        }
        return false;
      });
      bounds = match?.bounds;
    }

    if (
      !bounds ||
      !Number.isFinite(bounds.x) ||
      !Number.isFinite(bounds.y) ||
      !Number.isFinite(bounds.width) ||
      !Number.isFinite(bounds.height) ||
      bounds.width <= 0 ||
      bounds.height <= 0
    ) {
      throw new Error('Window bounds unavailable for Linux fallback capture');
    }

    const pngBuffer = await this.captureLinuxRootScreenshotToPngBuffer();
    return await this.convertImageBufferToTargetFormat(pngBuffer, format, quality, {
      width,
      height,
      extract: {
        left: Math.max(0, Math.round(bounds.x ?? 0)),
        top: Math.max(0, Math.round(bounds.y ?? 0)),
        width: Math.max(1, Math.round(bounds.width)),
        height: Math.max(1, Math.round(bounds.height)),
      },
    });
  }

  private resolveMacDisplayByIndex(
    sources: Electron.DesktopCapturerSource[],
    displayId: string
  ): Electron.DesktopCapturerSource | undefined {
    const parsed = Number.parseInt(displayId, 10);
    const index = Number.isFinite(parsed) && parsed > 0 ? parsed - 1 : 0;
    const primaryId = String(this.screen?.getPrimaryDisplay().id ?? '');
    const primary = sources.find(source => source.display_id === primaryId);
    const ordered = primary ? [primary, ...sources.filter(source => source !== primary)] : sources;
    return ordered[index];
  }

  private async captureDisplayScreenshotViaDesktopCapturerToBuffer(
    displayId: number | string,
    format: 'webp' | 'jpeg' | 'png',
    quality: number,
    width?: number,
    height?: number
  ): Promise<Buffer> {
    if (!this.desktopCapturer) {
      throw new Error('desktopCapturer not available');
    }

    const sources = await this.queueGetSources(
      {
        types: ['screen'],
        thumbnailSize: {
          width: width && width > 0 ? width : 1280,
          height: height && height > 0 ? height : 720,
        },
        fetchWindowIcons: false,
      },
      { disableCache: true }
    );

    const normalizedDisplayId =
      typeof displayId === 'number' ? String(Math.trunc(displayId)) : String(displayId).trim();
    const match =
      sources.find(source => {
        const sourceDisplayId =
          (source as { display_id?: string }).display_id ?? (source as any).displayId;
        if (sourceDisplayId && String(sourceDisplayId) === normalizedDisplayId) {
          return true;
        }
        return source.id === normalizedDisplayId || source.name === normalizedDisplayId;
      }) ?? (process.platform === 'darwin'
        ? this.resolveMacDisplayByIndex(sources, normalizedDisplayId)
        : sources[0]);

    if (!match) {
      throw new Error(`Display ${normalizedDisplayId} not found in desktop capture sources`);
    }

    const thumbnail = match.thumbnail;
    if (!thumbnail || thumbnail.isEmpty()) {
      throw new Error('desktopCapturer display thumbnail is empty');
    }

    let buffer: Buffer;
    if (format === 'jpeg') {
      buffer = thumbnail.toJPEG(Math.max(1, Math.min(quality, 100)));
    } else {
      buffer = thumbnail.toPNG();
    }

    if (format === 'webp') {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const sharp = require('sharp');
      buffer = await sharp(buffer).webp({ quality }).toBuffer();
    }

    return buffer;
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
        console.warn('⚠️ [WindowRecordingService] Listener error:', listenerError);
      }
    });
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


  /** A single native-resolution still. Never borrow a WebRTC video session. */
  async capturePrimaryDesktop(sessionId: string): Promise<Buffer> {
    const display = this.screen?.getPrimaryDisplay();
    if (!display) throw new Error('Primary display unavailable for desktop screenshot');
    // ScreenCaptureKit takes a one-based index. Electron matches the OS display ID.
    // Both backends need explicit pixel dimensions to avoid preview-size defaults.
    const mac = process.platform === 'darwin';
    return this.captureDisplayScreenshotBuffer(mac ? 1 : String(display.id), {
      format: 'png', sessionId, nativeOwnerOnly: mac,
      width: Math.round(display.size.width * display.scaleFactor),
      height: Math.round(display.size.height * display.scaleFactor),
    });
  }

  getPrimaryDisplayIndex(): number {
    if (!this.screen) {
      return 1;
    }

    try {
      const displays = this.screen.getAllDisplays();
      const primaryDisplay = this.screen.getPrimaryDisplay() ?? displays[0];
      if (!primaryDisplay) {
        return 1;
      }
      const primaryIndex = displays.findIndex(display => display.id === primaryDisplay.id);
      return primaryIndex >= 0 ? primaryIndex + 1 : 1;
    } catch (error) {
      console.warn('⚠️ [WindowRecordingService] Unable to resolve primary display index:', error);
      return 1;
    }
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
          `🔐 [WindowRecordingService] Screen recording permission changed: ${this.lastPermissionStatus} → ${currentStatus}`
        );
      }
      this.lastPermissionStatus = currentStatus;

      return currentStatus;
    } catch {
      return 'unknown';
    }
  }

  private assertScreenRecordingPermission(context: string): void {
    const status = this.getScreenRecordingStatus();
    // Log the permission status for debugging
    console.log(
      `🔐 [WindowRecordingService] Screen recording permission status: ${status} (context: ${context})`
    );
    if (status === 'unknown' || status === 'granted') {
      return;
    }
    // Electron can cache permission status and may not reflect recent grants.
    // Let the capture attempt proceed; capture errors below surface a concrete
    // permission hint when the OS still denies access.
    console.warn(
      `⚠️ [WindowRecordingService] Electron reports screen recording permission as "${status}" for ${context}. ` +
        'Attempting capture anyway. If this fails, restart the app after granting permission.'
    );
  }


  /**
   * Build a descriptive error for empty thumbnails and hint at permission issues when detected
   */
  private createEmptyThumbnailError(targetDescription: string): Error {
    const status = this.getScreenRecordingStatus();
    console.warn(
      `⚠️ [WindowRecordingService] Empty thumbnail returned for ${targetDescription} (screen recording status: ${status})`
    );
    if (status !== 'unknown' && status !== 'granted') {
      if (!this.screenPermissionWarningLogged) {
        console.warn(
          `⚠️ [WindowRecordingService] Screen recording permission is "${status}". Desktop captures will fail until it is granted in System Settings.`
        );
        this.screenPermissionWarningLogged = true;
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
  private async requestScreenRecordingPermission(options?: {
    forceOpenSettings?: boolean;
  }): Promise<void> {
    if (process.platform !== 'darwin') {
      return;
    }

    // Prevent multiple simultaneous requests
    if (this.screenPermissionRequestPending) {
      return;
    }

    const forceOpenSettings = options?.forceOpenSettings === true;
    const status = this.getScreenRecordingStatus();
    if (status === 'granted' && !forceOpenSettings) {
      return;
    }

    this.screenPermissionRequestPending = true;

    try {
      // Try to request permission via systemPreferences API
      if (
        !forceOpenSettings &&
        this.systemPreferences &&
        typeof this.systemPreferences.askForMediaAccess === 'function'
      ) {
        console.log('🔐 [WindowRecordingService] Requesting screen recording permission...');
        try {
          const granted = await this.systemPreferences.askForMediaAccess('screen');
          if (granted) {
            console.log('✅ [WindowRecordingService] Screen recording permission granted');
            this.screenPermissionWarningLogged = false; // Reset warning flag
            return;
          }
        } catch (error) {
          // askForMediaAccess('screen') may not be supported on all macOS versions
          console.log(
            'ℹ️ [WindowRecordingService] askForMediaAccess not supported, opening System Settings'
          );
        }
      }

      // Fall back to opening System Settings
      if (this.shell && typeof this.shell.openExternal === 'function') {
        console.log('🔐 [WindowRecordingService] Opening System Settings > Screen Recording...');
        const settingsUrl =
          'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';
        await this.shell.openExternal(settingsUrl);
        console.log(
          'ℹ️ [WindowRecordingService] Please enable screen recording for this app in System Settings and restart'
        );
      }
    } catch (error) {
      console.warn(
        '⚠️ [WindowRecordingService] Failed to request screen recording permission:',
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

  const trimmed = identifier.trim();
  if (!trimmed) {
    return null;
  }

  const normalizedMatch = trimmed.match(/window[:_](\d+)/i);
  if (normalizedMatch && normalizedMatch[1]) {
    const parsed = Number.parseInt(normalizedMatch[1], 10);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  const direct = Number.parseInt(trimmed, 10);
  return Number.isFinite(direct) ? direct : null;
}
