import { injectable } from 'tsyringe';
import { exec } from 'child_process';
import type { NativeImage } from 'electron';
import { promisify } from 'util';

import { enumerateWindows } from './window-enumerator';

const execAsync = promisify(exec);

export interface WindowInfo {
  id: string;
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
  windowNumericId?: string;
  displayId?: number;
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

  constructor() {
    try {
      // Check if we're in Electron context
      const electron = require('electron');
      this.desktopCapturer = electron.desktopCapturer;
      this.isElectronContext = true;
      console.log('✅ [DesktopCapturerService] Initialized in Electron context');

      // Trigger accessibility permission request on first launch
      this.requestAccessibilityPermissions();
    } catch (error) {
      console.log(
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
        console.log('✅ [DesktopCapturerService] Accessibility permissions granted');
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
              console.log(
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

        return {
          id: source.id,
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
      console.log(`🎥 [DesktopCapturerService] Creating capture session for window: ${sessionKey}`);

      try {
        // Get window info
        const windows = await this.listWindows();
        const windowInfo = windows.find(w => w.id === windowId);

        if (!windowInfo) {
          throw new Error(`Window not found: ${windowId}`);
        }

        const numericMatch = windowId.match(/window:(\d+):/);
        const macWindowNumber = numericMatch ? numericMatch[1] : undefined;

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

        console.log(
          `✅ [DesktopCapturerService] Capture session started for ${windowInfo.appName}`
        );
      } catch (error) {
        console.error('❌ [DesktopCapturerService] Failed to start capture:', error);
        throw error;
      }
    }

    // Add listener to session
    session.listeners.add(listener);
    console.log(
      `👂 [DesktopCapturerService] Added listener to window ${sessionKey} (${session.listeners.size} total)`
    );

    // Return unsubscribe function
    const unsubscribe = async () => {
      const existingSession = this.captureSessions.get(sessionKey);
      if (!existingSession) {
        return;
      }

      existingSession.listeners.delete(listener);
      console.log(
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
    displayId: number,
    listener: FrameListener,
    options: CaptureOptions = {}
  ): Promise<() => Promise<void>> {
    if (!this.isElectronContext || !this.desktopCapturer) {
      throw new Error('Desktop capture is only available in Electron context');
    }

    const normalizedDisplay =
      Number.isFinite(displayId) && displayId > 0 ? Math.trunc(displayId) : 1;
    const sessionKey = `display:${normalizedDisplay}`;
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
        displayId: normalizedDisplay,
        appName: `Display ${normalizedDisplay}`,
        windowName: `Display ${normalizedDisplay}`,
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

      console.log(
        `✅ [DesktopCapturerService] Capture session started for display ${normalizedDisplay}`
      );
    }

    session.listeners.add(listener);
    console.log(
      `👂 [DesktopCapturerService] Added listener to display ${normalizedDisplay} (${session.listeners.size} total)`
    );

    const unsubscribe = async () => {
      const existingSession = this.captureSessions.get(sessionKey);
      if (!existingSession) {
        return;
      }

      existingSession.listeners.delete(listener);
      console.log(
        `🔇 [DesktopCapturerService] Removed listener from display ${normalizedDisplay} (${existingSession.listeners.size} remaining)`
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
          if (session.targetType === 'display' && session.displayId !== undefined) {
            source = sources.find(
              (candidate: Electron.DesktopCapturerSource) =>
                candidate.display_id === String(session.displayId)
            );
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
              console.log(
                `🧹 [DesktopCapturerService] Cleaned up failed session: ${session.sessionKey}`
              );
            }, 1000);
            return;
          }

          const thumbnail: NativeImage | null = source.thumbnail;
          if (!thumbnail || thumbnail.isEmpty()) {
            session.consecutiveFailures++;
            // If we've had too many consecutive failures, terminate the session
            if (session.consecutiveFailures >= 10) {
              console.warn(
                `⚠️ [DesktopCapturerService] Too many consecutive capture failures for ${session.sessionKey}, terminating session`
              );
              session.isCapturing = false;
              if (session.captureInterval) {
                clearInterval(session.captureInterval);
                session.captureInterval = undefined;
              }
              // Notify listeners of the error
              const errorFrame: CaptureFrame = {
                data: '',
                metadata: {
                  timestamp: Date.now(),
                  windowId: session.windowId ?? session.sessionKey,
                  appName: session.appName,
                  windowName: session.windowName,
                  error: 'Capture failed repeatedly - window may be minimized or hidden',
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
              setTimeout(() => {
                this.captureSessions.delete(session.sessionKey);
                console.log(
                  `🧹 [DesktopCapturerService] Cleaned up failed session: ${session.sessionKey}`
                );
              }, 1000);
            }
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
                ? { displayId: session.displayId }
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
    console.log(`▶️  [DesktopCapturerService] Started capture loop for ${captureLabel} (~1fps)`);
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
    console.log(`⏹️  [DesktopCapturerService] Stopping capture for ${stopLabel}`);

    // Stop capture loop
    session.isCapturing = false;
    if (session.captureInterval) {
      clearInterval(session.captureInterval);
      session.captureInterval = undefined;
    }

    // Remove session
    this.captureSessions.delete(windowId);
    console.log(`✅ [DesktopCapturerService] Capture stopped for ${stopLabel}`);
  }

  /**
   * Focus a window (bring to front) - kept for backward compatibility but rarely used
   */
  async focusWindow(appName: string): Promise<void> {
    try {
      // Use AppleScript to activate the application
      const script = `tell application "${appName}" to activate`;
      await execAsync(`osascript -e '${script}'`);
      console.log(`✅ [DesktopCapturerService] Focused application: ${appName}`);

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
      console.log(`✅ [DesktopCapturerService] Opened application in background: ${bundleId}`);

      // Restore previous focus with retry logic (apps may steal focus during launch)
      if (previousApp && previousApp !== 'Aglit AI') {
        await this.ensureAppStaysBackgrounded(previousApp);
      }

      // Wait for the app to launch and be ready for capture
      // Some apps like Messages need more time to create their first window
      console.log(`⏳ [DesktopCapturerService] Waiting for ${bundleId} to fully launch...`);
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
              console.log(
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
        console.log(`🎛️ [DesktopCapturerService] Restored focus to: ${previousProcess}`);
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
      console.log(
        `🔄 [DesktopCapturerService] Updated capture quality for window ${windowId}: quality=${session.quality}`
      );
    }
  }

  /**
   * Stop all capture sessions
   */
  async stopAllCaptures(): Promise<void> {
    console.log(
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
    windowInfo: {
      id?: string;
      title?: string;
      appName?: string;
      bundleId?: string;
    },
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

    console.log(`📸 [DesktopCapturerService] Capturing screenshot to ${outputPath}`, windowInfo);

    try {
      // Get window sources
      const sources = await this.desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width, height },
        fetchWindowIcons: false,
      });

      console.log(`📸 [DesktopCapturerService] Found ${sources.length} window sources`);

      // Try to find the window using multiple strategies:
      // 1. First try exact ID match if provided
      let source: Electron.DesktopCapturerSource | undefined;

      if (windowInfo.id) {
        source = sources.find((s: Electron.DesktopCapturerSource) => s.id === windowInfo.id);
        if (source) {
          console.log(`📸 [DesktopCapturerService] Matched window by ID: ${windowInfo.id}`);
        }
      }

      // 2. If no ID match, try matching by title
      if (!source && windowInfo.title) {
        const title = windowInfo.title; // Capture in const for type narrowing
        source = sources.find(
          (s: Electron.DesktopCapturerSource) =>
            s.name === title || s.name.includes(title) || title.includes(s.name)
        );
        if (source) {
          console.log(
            `📸 [DesktopCapturerService] Matched window by title: "${title}" -> "${source.name}"`
          );
        }
      }

      // 3. If still no match and we have app name, try matching by app name in title
      if (!source && windowInfo.appName) {
        const appName = windowInfo.appName; // Capture in const for type narrowing
        source = sources.find((s: Electron.DesktopCapturerSource) =>
          s.name.toLowerCase().includes(appName.toLowerCase())
        );
        if (source) {
          console.log(
            `📸 [DesktopCapturerService] Matched window by app name: "${appName}" -> "${source.name}"`
          );
        }
      }

      if (!source) {
        // List available windows for debugging
        const availableWindows = sources
          .map((s: Electron.DesktopCapturerSource) => `"${s.name}" (${s.id})`)
          .join(', ');
        console.error(
          `❌ [DesktopCapturerService] Window not found. Available windows: ${availableWindows}`
        );
        throw new Error(
          `Window not found. Searched for: ${JSON.stringify(windowInfo)}. Available: ${sources.length} windows`
        );
      }

      const thumbnail = source.thumbnail;
      if (!thumbnail || thumbnail.isEmpty()) {
        throw new Error(`Failed to capture window "${source.name}" - thumbnail is empty`);
      }

      // Convert to buffer
      const buffer = format === 'jpeg' ? thumbnail.toJPEG(quality) : thumbnail.toPNG();

      if (!buffer || buffer.length === 0) {
        throw new Error(`Failed to encode screenshot for window "${source.name}"`);
      }

      // Write to file
      const fs = await import('fs/promises');
      await fs.writeFile(outputPath, buffer);

      console.log(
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
    displayId: number,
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

    console.log(
      `📸 [DesktopCapturerService] Capturing screenshot of display ${displayId} to ${outputPath}`
    );

    try {
      // Get screen sources
      const sources = await this.desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width, height },
        fetchWindowIcons: false,
      });

      // Find the display by ID
      const source = sources.find(
        (s: Electron.DesktopCapturerSource) => s.display_id === String(displayId)
      );

      if (!source) {
        throw new Error(`Display ${displayId} not found`);
      }

      const thumbnail = source.thumbnail;
      if (!thumbnail || thumbnail.isEmpty()) {
        throw new Error(`Failed to capture display ${displayId} - thumbnail is empty`);
      }

      // Convert to buffer
      const buffer = format === 'jpeg' ? thumbnail.toJPEG(quality) : thumbnail.toPNG();

      if (!buffer || buffer.length === 0) {
        throw new Error(`Failed to encode screenshot for display ${displayId}`);
      }

      // Write to file
      const fs = await import('fs/promises');
      await fs.writeFile(outputPath, buffer);

      console.log(
        `✅ [DesktopCapturerService] Screenshot saved: ${outputPath} (${buffer.length} bytes)`
      );
    } catch (error) {
      console.error(`❌ [DesktopCapturerService] Screenshot capture failed:`, error);
      throw error;
    }
  }
}
