import { injectable } from 'tsyringe';
import { exec } from 'child_process';
import type { NativeImage } from 'electron';
import { promisify } from 'util';
import { promises as fs } from 'fs';

import { enumerateWindows } from './window-enumerator';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;

const execAsync = promisify(exec);
const EMPTY_FRAME_WARNING_THRESHOLD = 5;
const EMPTY_FRAME_ABORT_THRESHOLD = 15;
const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024; // 5 MB per MCP limits
const DEFAULT_JPEG_QUALITY = 60; // keep screenshots lean without complex scaling

export interface WindowInfo {
  id: string;
  numericId?: number;
  title?: string;
  name: string;
  appName: string;
  bundleId: string;
  ownerName: string;
  isOnScreen: boolean;
  bounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

type WindowCaptureRequest = {
  id?: string;
  numericId?: number;
  title?: string;
  name?: string;
  appName?: string;
  bundleId?: string;
};

export interface CaptureOptions {
  format?: 'jpeg' | 'png';
  quality?: number; // 0-100 for JPEG (default: 40 for low-overhead capture)
  width?: number; // Max width for scaling (default: 800)
  height?: number; // Max height for scaling (default: 450)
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
  format: 'jpeg' | 'png';
}

type FrameListener = (frame: CaptureFrame) => void;

interface CaptureSession {
  sessionKey: string;
  targetType: 'window' | 'display';
  windowId?: string;
  windowNumericId?: number | string;
  displayId?: number | string;
  displaySourceId?: string;
  appName: string;
  windowName: string;
  listeners: Set<FrameListener>;
  format: 'jpeg' | 'png';
  quality: number;
  frameCount: number;
  captureInterval?: NodeJS.Timeout;
  isCapturing: boolean;
  thumbnailSize: { width: number; height: number };
  consecutiveFailures: number; // Track consecutive capture failures
}

/**
 * DesktopCapturerService - Manages desktop window capture streams using Electron's desktopCapturer API
 * Similar to BrowserService's screencast functionality, but for native application windows
 */
@injectable()
export class DesktopCapturerService {
  private captureSessions: Map<string, CaptureSession> = new Map();
  private desktopCapturer: any = null;
  private isElectronContext = false;
  private hasAccessibilityPermissions = false;
  private systemPreferences: any = null;
  private screenPermissionWarningLogged = false;

  constructor() {
    try {
      // Check if we're in Electron context
      const electron = require('electron');
      this.desktopCapturer = electron.desktopCapturer;
      this.systemPreferences = electron.systemPreferences ?? null;
      this.isElectronContext = true;
      verboseLog('✅ [DesktopCapturerService] Initialized in Electron context');

      // Trigger accessibility permission request on first launch
      this.requestAccessibilityPermissions();
    } catch (error) {
      verboseLog(
        'ℹ️  [DesktopCapturerService] Not in Electron context, desktop capture unavailable'
      );
    }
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
        this.hasAccessibilityPermissions = true;
      } else {
        console.warn(
          '⚠️  [DesktopCapturerService] Accessibility permissions not granted - window detection will use pattern matching fallback'
        );
        console.warn(
          '💡 [DesktopCapturerService] To improve accuracy, grant permissions in System Settings > Privacy & Security > Accessibility'
        );
        this.hasAccessibilityPermissions = false;
      }
    });

    child.on('error', () => {
      this.hasAccessibilityPermissions = false;
    });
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

          this.desktopCapturer!.getSources(options)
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
          bounds: metadata?.bounds,
        };
      });
    } catch (error) {
      console.error('❌ [DesktopCapturerService] Failed to list windows:', error);
      throw error;
    }
  }

  /**
   * Check if a window still exists
   */
  private async isWindowValid(windowId: string): Promise<boolean> {
    try {
      const windows = await this.listWindows();
      return windows.some(w => w.id === windowId);
    } catch (error) {
      console.warn('⚠️ [DesktopCapturerService] Failed to validate window existence:', error);
      return false;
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

    const format = options.format ?? 'jpeg';
    const quality = format === 'jpeg' ? (options.quality ?? 40) : 100; // Simplified: 40% quality for low-overhead capture

    // Determine thumbnail size based on options
    // Default to 800x450 for low-overhead capture
    const thumbnailSize = {
      width: options.width ?? 800,
      height: options.height ?? 450,
    };

    const sessionKey = windowId;

    // Check if we already have a session for this window
    let session = this.captureSessions.get(sessionKey);

    if (!session) {
      // Create new capture session
      verboseLog(`🎥 [DesktopCapturerService] Creating capture session for window: ${sessionKey}`);

      try {
        // Get window info
        const windows = await this.listWindows();
        const windowInfo = windows.find(w => w.id === windowId);

        if (!windowInfo) {
          throw new Error(`Window not found: ${windowId}`);
        }

        const numericMatch = windowId.match(/window:(\d+):/);
        const parsedNumericId = numericMatch ? Number.parseInt(numericMatch[1], 10) : undefined;
        const macWindowNumber = Number.isFinite(parsedNumericId) ? parsedNumericId : undefined;

        session = {
          sessionKey,
          targetType: 'window',
          windowId,
          windowNumericId: macWindowNumber,
          appName: windowInfo.appName,
          windowName: windowInfo.name,
          listeners: new Set(),
          format,
          quality,
          frameCount: 0,
          isCapturing: false,
          thumbnailSize,
          consecutiveFailures: 0,
        };

        this.captureSessions.set(sessionKey, session);

        // Start the capture loop
        await this.startCaptureLoop(session);

        verboseLog(
          `✅ [DesktopCapturerService] Capture session started for ${windowInfo.appName}`
        );
      } catch (error) {
        console.error('❌ [DesktopCapturerService] Failed to start capture:', error);
        throw error;
      }
    }

    // Add listener to session
    session.listeners.add(listener);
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
    const format = options.format ?? 'jpeg';
    const quality = format === 'jpeg' ? (options.quality ?? 40) : 100; // Simplified: 40% quality for low-overhead capture
    // Default to 800x450 for low-overhead capture
    const thumbnailSize = {
      width: options.width ?? 800,
      height: options.height ?? 450,
    };

    let session = this.captureSessions.get(sessionKey);

    if (!session) {
      session = {
        sessionKey,
        targetType: 'display',
        windowId: sessionKey,
        displayId: typeof normalizedDisplayId === 'number' ? normalizedDisplayId : displayKey,
        appName: `Display ${displayKey}`,
        windowName: `Display ${displayKey}`,
        listeners: new Set(),
        format,
        quality,
        frameCount: 0,
        captureInterval: undefined,
        isCapturing: false,
        thumbnailSize,
        consecutiveFailures: 0,
      };

      this.captureSessions.set(sessionKey, session);

      await this.startCaptureLoop(session);

      verboseLog(`✅ [DesktopCapturerService] Capture session started for display ${displayKey}`);
    }

    session.listeners.add(listener);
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

  /**
   * Start the frame capture loop for a session
   * Uses desktopCapturer.getSources() thumbnails for frame capture
   */
  private resolveDisplaySource(
    sources: Electron.DesktopCapturerSource[],
    target: number | string | undefined,
    session?: CaptureSession
  ): { source: Electron.DesktopCapturerSource | undefined; strategy: 'exact' | 'index' | 'first' | 'none' } {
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

    session.isCapturing = true;

    const captureFrame = async () => {
      // Capture the current isCapturing state at the start of this frame
      const shouldCapture = session.isCapturing;

      try {
        // Increment frame count
        session.frameCount++;

        // Check if we should still capture this frame (allows in-flight frames to complete)
        if (!shouldCapture) {
          return;
        }

        // Window/display validation happens naturally in getSources() call below
        // Removed redundant isWindowValid() check that was causing excessive window enumeration

        try {
          const captureTypes = session.targetType === 'display' ? ['screen'] : ['window'];
          const sources = await this.desktopCapturer!.getSources({
            types: captureTypes,
            thumbnailSize: session.thumbnailSize,
            fetchWindowIcons: false,
          });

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
            console.warn(
              `⚠️ [DesktopCapturerService] No source found for capture target ${session.sessionKey}`
            );
            // Stop the capture session and notify listeners of the error
            session.isCapturing = false;
            if (session.captureInterval) {
              clearInterval(session.captureInterval);
              session.captureInterval = undefined;
            }
            // Notify all listeners that capture failed
            const errorFrame: CaptureFrame = {
              data: '',
              metadata: {
                timestamp: Date.now(),
                windowId: session.windowId ?? session.sessionKey,
                appName: session.appName,
                windowName: session.windowName,
                error:
                  'Window source not found - window may have been closed or is no longer available',
                captureEnded: true,
              },
              format: session.format,
            };
            session.listeners.forEach(listener => {
              try {
                listener(errorFrame);
              } catch (listenerError) {
                console.warn('⚠️ [DesktopCapturerService] Listener error:', listenerError);
              }
            });
            // Remove the session after a short delay to allow error propagation
            setTimeout(() => {
              this.captureSessions.delete(session.sessionKey);
              verboseLog(
                `🧹 [DesktopCapturerService] Cleaned up failed session: ${session.sessionKey}`
              );
            }, 1000);
            return;
          }

          const thumbnail: NativeImage | null = source.thumbnail;
          if (!thumbnail || thumbnail.isEmpty()) {
            session.consecutiveFailures++;

            if (session.consecutiveFailures === EMPTY_FRAME_WARNING_THRESHOLD) {
              const reason = this.createEmptyThumbnailError(
                session.targetType === 'display'
                  ? `display ${session.displayId ?? session.sessionKey}`
                  : `window "${session.windowName}"`
              ).message;
              console.warn(
                `⚠️ [DesktopCapturerService] ${session.sessionKey} has ${session.consecutiveFailures} consecutive empty frames – ${reason}`
              );
            }

            if (session.consecutiveFailures >= EMPTY_FRAME_ABORT_THRESHOLD) {
              const error = this.createEmptyThumbnailError(
                session.targetType === 'display'
                  ? `display ${session.displayId ?? session.sessionKey}`
                  : `window "${session.windowName}"`
              );
              const errorFrame: CaptureFrame = {
                data: '',
                metadata: {
                  timestamp: Date.now(),
                  windowId: session.windowId ?? session.sessionKey,
                  appName: session.appName,
                  windowName: session.windowName,
                  error: error.message,
                  captureEnded: true,
                },
                format: session.format,
              };

              session.listeners.forEach(listener => {
                try {
                  listener(errorFrame);
                } catch (listenerError) {
                  console.warn('⚠️ [DesktopCapturerService] Listener error:', listenerError);
                }
              });

              session.isCapturing = false;
              await this.stopWindowCapture(session.sessionKey);
              return;
            }

            // Continue sampling—macOS can report empty thumbnails when windows are initializing.
            return;
          }

          // Reset failure counter on successful capture
          session.consecutiveFailures = 0;

          const buffer =
            session.format === 'jpeg' ? thumbnail.toJPEG(session.quality) : thumbnail.toPNG();
          if (!buffer || buffer.length === 0) {
            return;
          }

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
                    ...(session.displaySourceId
                      ? { displaySourceId: session.displaySourceId }
                      : {}),
                  }
                : {}),
            },
            format: session.format,
          };

          session.listeners.forEach(listener => {
            try {
              listener(frame);
            } catch (listenerError) {
              console.warn('⚠️ [DesktopCapturerService] Listener error:', listenerError);
            }
          });
        } catch (captureError) {
          console.error('❌ [DesktopCapturerService] Frame capture error:', captureError);
          return;
        }
      } catch (error) {
        console.error('❌ [DesktopCapturerService] Frame capture error:', error);
      }
    };

    // Set up interval for frame capture - simplified to 1 second
    const captureIntervalMs = 1000; // Consistent 1 FPS for all captures
    session.captureInterval = setInterval(captureFrame, captureIntervalMs);
    const captureLabel =
      session.targetType === 'display'
        ? `display ${session.displayId}`
        : `window ${session.windowId ?? session.sessionKey}`;
    verboseLog(`▶️  [DesktopCapturerService] Started capture loop for ${captureLabel} (~1fps)`);
  }


  /**
   * Stop capturing a window
   */
  async stopWindowCapture(windowId: string): Promise<void> {
    const session = this.captureSessions.get(windowId);
    if (!session) {
      return;
    }

    const stopLabel =
      session.targetType === 'display'
        ? `display:${session.displayId ?? 'unknown'}`
        : (session.windowId ?? windowId);
    verboseLog(`⏹️  [DesktopCapturerService] Stopping capture for ${stopLabel}`);

    // Stop capture loop
    session.isCapturing = false;
    if (session.captureInterval) {
      clearInterval(session.captureInterval);
      session.captureInterval = undefined;
    }

    // Remove session
    this.captureSessions.delete(windowId);
    verboseLog(`✅ [DesktopCapturerService] Capture stopped for ${stopLabel}`);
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
   * Update capture quality settings for an active session
   * Simplified: All sessions now use consistent 1 FPS capture
   */
  async updateCaptureSettings(windowId: string, options: { quality?: number }): Promise<void> {
    const session = this.captureSessions.get(windowId);
    if (!session) {
      throw new Error(`No active capture session for window: ${windowId}`);
    }

    // Update quality if provided
    if (options.quality !== undefined) {
      session.quality = Math.max(1, Math.min(100, options.quality));
      verboseLog(
        `🔄 [DesktopCapturerService] Updated capture quality for window ${windowId}: quality=${session.quality}`
      );
    }
  }

  /**
   * Stop all capture sessions
   */
  async stopAllCaptures(): Promise<void> {
    verboseLog(
      `🛑 [DesktopCapturerService] Stopping all capture sessions (${this.captureSessions.size} active)`
    );
    const windowIds = Array.from(this.captureSessions.keys());
    for (const windowId of windowIds) {
      await this.stopWindowCapture(windowId);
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
      format?: 'jpeg' | 'png';
      quality?: number;
      width?: number;
      height?: number;
    }
  ): Promise<void> {
    if (!this.desktopCapturer) {
      throw new Error('Desktop capturer not initialized');
    }

    const format = options?.format ?? 'png';
    const quality = format === 'jpeg' ? (options?.quality ?? 85) : 100;
    const width = options?.width ?? 1280;
    const height = options?.height ?? 720;

    verboseLog(`📸 [DesktopCapturerService] Capturing screenshot to ${outputPath}`, windowInfo);

    try {
      const matchWindowSource = (
        sources: Electron.DesktopCapturerSource[]
      ): Electron.DesktopCapturerSource | undefined => {
        // 1. ID match
        if (windowInfo.id) {
          const byId = sources.find((s: Electron.DesktopCapturerSource) => s.id === windowInfo.id);
          if (byId) {
            verboseLog(`📸 [DesktopCapturerService] Matched window by ID: ${windowInfo.id}`);
            return byId;
          }
        }

        // 2. Title match
        if (windowInfo.title) {
          const title = windowInfo.title;
          const byTitle = sources.find(
            (s: Electron.DesktopCapturerSource) =>
              s.name === title || s.name.includes(title) || title.includes(s.name)
          );
          if (byTitle) {
            verboseLog(
              `📸 [DesktopCapturerService] Matched window by title: "${title}" -> "${byTitle.name}"`
            );
            return byTitle;
          }
        }

        // 3. App name match
        if (windowInfo.appName) {
          const appName = windowInfo.appName.toLowerCase();
          const byApp = sources.find((s: Electron.DesktopCapturerSource) =>
            s.name.toLowerCase().includes(appName)
          );
          if (byApp) {
            verboseLog(
              `📸 [DesktopCapturerService] Matched window by app name: "${windowInfo.appName}" -> "${byApp.name}"`
            );
            return byApp;
          }
        }

        return undefined;
      };

      let lastError: Error | null = null;
      let buffer: Buffer | null = null;
      let matchedSource: Electron.DesktopCapturerSource | undefined;

      if (windowInfo.bundleId) {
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

      for (let attempt = 0; attempt < 3; attempt++) {
        const attemptSize =
          attempt === 2
            ? { width: 0, height: 0 }
            : { width, height };

        const sources = await this.desktopCapturer.getSources({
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

        buffer = this.encodeScreenshotWithSizeLimit(thumbnail, format, quality);
        if (!buffer || buffer.length === 0) {
          lastError = new Error(`Failed to encode screenshot for window "${matchedSource.name}"`);
          await new Promise(resolve => setTimeout(resolve, 200));
          continue;
        }

        lastError = null;
        break;
      }

      if (!buffer || !matchedSource) {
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
      format?: 'jpeg' | 'png';
      quality?: number;
      width?: number;
      height?: number;
    }
  ): Promise<void> {
    if (!this.desktopCapturer) {
      throw new Error('Desktop capturer not initialized');
    }

    const format = options?.format ?? 'png';
    const quality = format === 'jpeg' ? (options?.quality ?? 85) : 100;
    const width = options?.width ?? 1920;
    const height = options?.height ?? 1080;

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

    try {
      // Get screen sources
      const sources = await this.desktopCapturer.getSources({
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
        throw this.createEmptyThumbnailError(`display ${logDisplayLabel}`);
      }

      // Convert to buffer (with size guard)
      const buffer = this.encodeScreenshotWithSizeLimit(thumbnail, format, quality);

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

  private encodeScreenshotWithSizeLimit(
    thumbnail: NativeImage,
    format: 'jpeg' | 'png',
    requestedQuality: number
  ): Buffer {
    if (format === 'jpeg') {
      return this.encodeJpegWithFixedCompression(thumbnail, requestedQuality);
    }

    return this.encodePngWithFallback(thumbnail);
  }

  private encodeJpegWithFixedCompression(thumbnail: NativeImage, requestedQuality: number): Buffer {
    const preferredQuality = Math.min(requestedQuality ?? DEFAULT_JPEG_QUALITY, DEFAULT_JPEG_QUALITY);
    const initial = thumbnail.toJPEG(preferredQuality);
    if (initial.length <= MAX_SCREENSHOT_BYTES) {
      return initial;
    }

    const fallbackQuality = Math.max(30, DEFAULT_JPEG_QUALITY - 10);
    const fallback = thumbnail.toJPEG(fallbackQuality);
    if (fallback.length <= MAX_SCREENSHOT_BYTES) {
      verboseLog(
        `ℹ️  [DesktopCapturerService] JPEG screenshot exceeded ${MAX_SCREENSHOT_BYTES} bytes. Re-encoded at quality ${fallbackQuality} (${fallback.length} bytes).`
      );
      return fallback;
    }

    const scaled = this.resizeNativeImage(thumbnail, 0.75).toJPEG(fallbackQuality);
    if (scaled.length < fallback.length) {
      verboseLog(
        `ℹ️  [DesktopCapturerService] JPEG screenshot still oversized after recompression. Scaled to 75% (${scaled.length} bytes).`
      );
      return scaled;
    }

    return fallback;
  }

  private encodePngWithFallback(thumbnail: NativeImage): Buffer {
    const pngBuffer = thumbnail.toPNG();
    if (pngBuffer.length <= MAX_SCREENSHOT_BYTES) {
      return pngBuffer;
    }

    const jpegBuffer = thumbnail.toJPEG(DEFAULT_JPEG_QUALITY);
    if (jpegBuffer.length <= MAX_SCREENSHOT_BYTES) {
      verboseLog(
        `ℹ️  [DesktopCapturerService] PNG screenshot exceeded ${MAX_SCREENSHOT_BYTES} bytes. Falling back to JPEG@${DEFAULT_JPEG_QUALITY} (${jpegBuffer.length} bytes).`
      );
      return jpegBuffer;
    }

    const scaled = this.resizeNativeImage(thumbnail, 0.75).toJPEG(DEFAULT_JPEG_QUALITY);
    if (scaled.length < jpegBuffer.length) {
      verboseLog(
        `ℹ️  [DesktopCapturerService] PNG/JPEG screenshot still oversized. Scaled to 75% (${scaled.length} bytes).`
      );
      return scaled;
    }

    return jpegBuffer;
  }

  private resizeNativeImage(image: NativeImage, scale: number): NativeImage {
    const size = image.getSize();
    const width = Math.max(1, Math.round(size.width * scale));
    const height = Math.max(1, Math.round(size.height * scale));
    return image.resize({ width, height });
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
    if (!this.systemPreferences || typeof this.systemPreferences.getMediaAccessStatus !== 'function') {
      return 'unknown';
    }

    try {
      return this.systemPreferences.getMediaAccessStatus('screen') as
        | 'granted'
        | 'denied'
        | 'restricted'
        | 'not-determined';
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
      }

      const hint =
        'Open System Settings → Privacy & Security → Screen Recording, enable "Aglit AI", then restart the desktop app.';
      return new Error(
        `macOS returned an empty thumbnail for ${targetDescription} because Screen Recording permission is "${status}". ${hint}`
      );
    }

    return new Error(`Failed to capture ${targetDescription} - thumbnail is empty`);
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
