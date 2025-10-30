import { injectable } from 'tsyringe';
import { exec } from 'child_process';
import { promisify } from 'util';
import activeWin, { getOpenWindows } from 'active-win';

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
  quality?: number; // 0-100 for JPEG
  everyNthFrame?: number; // Capture every N frames (default 2)
  width?: number; // Max width for scaling
  height?: number; // Max height for scaling
  highFps?: boolean; // Enable higher FPS for full screen viewing (default: false)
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
  everyNthFrame: number;
  frameCount: number;
  captureInterval?: NodeJS.Timeout;
  isCapturing: boolean;
  thumbnailSize: { width: number; height: number };
  highFps: boolean;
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
  private windowAppCache: Map<string, string> | null = null;
  private windowAppCacheTime = 0;
  private windowAppCachePromise: Promise<void> | null = null;
  private readonly CACHE_TTL_MS = 2000; // 2 second cache for window-to-app mapping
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
        console.warn('⚠️  [DesktopCapturerService] Accessibility permissions not granted - window detection will use pattern matching fallback');
        console.warn('💡 [DesktopCapturerService] To improve accuracy, grant permissions in System Settings > Privacy & Security > Accessibility');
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
      // Use active-win to get all open windows with bundle IDs
      const activeWindows = await getOpenWindows();

      // Map to our WindowInfo format
      const allWindows: WindowInfo[] = activeWindows.map((win: any) => ({
        id: `window:${win.id}:0`, // Format to match desktopCapturer format
        name: win.title,
        appName: win.owner.name,
        bundleId: win.owner.bundleId,
        ownerName: win.owner.name,
        isOnScreen: true,
        bounds: win.bounds,
      }));

      // Filter windows
      const windows = allWindows.filter((window: WindowInfo) => {
        // Filter out Aglit AI's own windows
        if (window.name.includes('Aglit AI') || window.bundleId === 'com.github.Electron') {
          return false;
        }

        // Apply bundle ID filter if provided (exact match or contains)
        if (filterBundleId) {
          const filterLower = filterBundleId.toLowerCase();
          const bundleIdMatch = window.bundleId.toLowerCase() === filterLower ||
                                window.bundleId.toLowerCase().includes(filterLower);
          if (!bundleIdMatch) {
            return false;
          }
        }

        // Apply app name filter if provided
        if (filterAppName) {
          const filterLower = filterAppName.toLowerCase();
          const appNameMatch = window.appName.toLowerCase().includes(filterLower);
          const windowNameMatch = window.name.toLowerCase().includes(filterLower);
          if (!appNameMatch && !windowNameMatch) {
            return false;
          }
        }

        return true;
      });

      const filterDesc = filterBundleId ? `bundle ID: ${filterBundleId}` : (filterAppName ? `app: ${filterAppName}` : '');
      console.log(
        `🔍 [DesktopCapturerService] Found ${windows.length} windows${filterDesc ? ` for ${filterDesc}` : ''}`
      );

      if ((filterBundleId || filterAppName) && windows.length > 0) {
        console.log(`   ✅ Matched windows:`);
        windows.forEach(w => {
          console.log(`      • "${w.name}" (${w.appName} - ${w.bundleId})`);
        });
      } else if ((filterBundleId || filterAppName) && windows.length === 0) {
        console.log(`   ❌ No windows found for "${filterBundleId || filterAppName}". Available windows (${allWindows.length} total):`);
        allWindows.slice(0, 10).forEach((w: WindowInfo) => {
          console.log(`      • "${w.name}" → ${w.appName} (${w.bundleId})`);
        });
      }

      return windows;
    } catch (error) {
      console.error('❌ [DesktopCapturerService] Failed to list windows:', error);
      throw error;
    }
  }

  /**
   * Build a cache of window names to app names using AppleScript
   * This is expensive so we cache it for a short time
   * Uses a Promise lock to prevent thundering herd of concurrent builds
   * Automatically detects if permissions are available and disables on first failure
   */
  private async buildWindowAppCache(): Promise<void> {
    const now = Date.now();

    // Return cached data if still valid (including empty cache from permission failure)
    if (this.windowAppCache && (now - this.windowAppCacheTime) < this.CACHE_TTL_MS) {
      return;
    }

    // If we previously detected no permissions, keep using empty cache
    if (this.windowAppCache && this.windowAppCache.size === 0 && !this.hasAccessibilityPermissions) {
      return;
    }

    // If a build is already in progress, wait for it instead of starting another
    if (this.windowAppCachePromise) {
      console.log('⏳ [DesktopCapturerService] Cache build already in progress, waiting...');
      return this.windowAppCachePromise;
    }

    // Create and store the build promise to prevent concurrent builds
    this.windowAppCachePromise = (async () => {
      try {
        console.log('🔄 [DesktopCapturerService] Building window-to-app cache via AppleScript...');

        const script = `
          tell application "System Events"
            set windowList to {}
            repeat with proc in (every process whose visible is true)
              try
                set procName to name of proc
                repeat with win in (every window of proc)
                  set end of windowList to {windowName:name of win, appName:procName}
                end repeat
              end try
            end repeat
            return windowList
          end tell
        `;

        // Use Promise.race to detect if AppleScript hangs (permission issue)
        // If it completes quickly, permissions are OK. If it times out, permissions are missing.
        const scriptPromise = execAsync(`osascript -e '${script.replace(/'/g, "'\\''")}'`);
        const timeoutPromise = new Promise<{ stdout: string }>((_, reject) => {
          setTimeout(() => {
            reject(new Error('AppleScript taking too long - likely missing accessibility permissions'));
            this.hasAccessibilityPermissions = false;
          }, 1000);
        });

        const { stdout } = await Promise.race([scriptPromise, timeoutPromise]);

        // If we got here, permissions are working
        this.hasAccessibilityPermissions = true;

        // Parse the AppleScript output and build a map
        // The output format is: {{windowName:"Title", appName:"App"}, ...}
        const newCache = new Map<string, string>();
        const matches = stdout.match(/windowName:"([^"]+)", appName:"([^"]+)"/g);

        if (matches) {
          for (const match of matches) {
            const [, winName, appName] = match.match(/windowName:"([^"]+)", appName:"([^"]+)"/) || [];
            if (winName && appName) {
              newCache.set(winName, appName);
            }
          }
        }

        this.windowAppCache = newCache;
        this.windowAppCacheTime = Date.now();
        console.log(`✅ [DesktopCapturerService] Built cache with ${newCache.size} window mappings`);
      } catch (error: any) {
        this.hasAccessibilityPermissions = false;
        console.warn('⚠️ [DesktopCapturerService] AppleScript failed - using pattern matching fallback');
        if (error.message?.includes('too long')) {
          console.warn('💡 [DesktopCapturerService] Grant Aglit AI accessibility permissions in System Settings > Privacy & Security > Accessibility for better window detection');
        }
        // Set empty cache to avoid repeated failures
        this.windowAppCache = new Map();
        this.windowAppCacheTime = Date.now();
      } finally {
        // Clear the promise so future calls can build again
        this.windowAppCachePromise = null;
      }
    })();

    return this.windowAppCachePromise;
  }

  /**
   * Get the actual app that owns a window using cached AppleScript data
   * More reliable than parsing window titles
   */
  private async getWindowOwnerApp(windowId: string, windowName: string): Promise<string> {
    try {
      // Build/refresh cache if needed
      await this.buildWindowAppCache();

      // Look up in cache
      const cachedApp = this.windowAppCache?.get(windowName);
      if (cachedApp) {
        return cachedApp;
      }

      // Fallback to title parsing if not in cache
      return this.extractAppName(windowName);
    } catch (error) {
      // Fallback to title parsing
      return this.extractAppName(windowName);
    }
  }

  /**
   * Extract app name from window title (fallback method)
   * Window titles are typically formatted as "Document Name — App Name"
   */
  private extractAppName(windowName: string): string {
    // Known app patterns - match specific window titles to app names
    // This is needed because AppleScript requires accessibility permissions
    const appPatterns: Record<string, RegExp[]> = {
      'Mail': [
        /^Inbox/i,
        /^All Inboxes/i,
        /^Sent/i,
        /^Drafts/i,
        /^Compose/i,
        /^Junk/i,
        /^Trash/i,
        /^VIPs/i,
        /^Mail$/i,
        /\bmail\b/i,  // Match "mail" as a word
        /^New Message/i,
        /^Mailbox/i,
      ],
      'Messages': [
        /^Messages$/i,
        /^[+\d\s\-()]+$/,  // Phone numbers like "+1 (555) 123-4567"
        /^iMessage/i,
        /\bmessage\b/i,  // Match "message" as a word
      ],
      'Reminders': [/^Reminders$/i, /Reminder/i],
      'Calendar': [/^Calendar$/i, /^\w+ \d+, \d{4}/],  // "January 1, 2025" format
      'Notes': [/^Notes$/i, /Note$/i],
      'Contacts': [/^Contacts$/i, /^All Contacts/i, /^Card for/i],
    };

    // Check known patterns first
    for (const [appName, patterns] of Object.entries(appPatterns)) {
      if (patterns.some(pattern => pattern.test(windowName))) {
        return appName;
      }
    }

    // Try to extract app name from patterns like "Document — AppName" (em dash)
    const parts = windowName.split('—').map(p => p.trim());
    if (parts.length > 1) {
      return parts[parts.length - 1];
    }

    // Try to extract from " - AppName" pattern (hyphen dash)
    const dashParts = windowName.split(' - ');
    if (dashParts.length > 1) {
      return dashParts[dashParts.length - 1];
    }

    // Try to extract from "(AppName)" pattern
    const parenMatch = windowName.match(/\(([^)]+)\)$/);
    if (parenMatch) {
      return parenMatch[1];
    }

    // Fallback: return the full window name
    return windowName;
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
    const quality = format === 'jpeg' ? (options.quality ?? 70) : 100;
    const highFps = options.highFps ?? false;
    const everyNthFrame = Math.max(1, options.everyNthFrame ?? 2);

    // Determine thumbnail size based on options
    const thumbnailSize = {
      width: options.width ?? 1280,
      height: options.height ?? 720,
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
          everyNthFrame,
          frameCount: 0,
          isCapturing: false,
          thumbnailSize,
          highFps,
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

    const normalizedDisplay = Number.isFinite(displayId) && displayId > 0 ? Math.trunc(displayId) : 1;
    const sessionKey = `display:${normalizedDisplay}`;
    const format = options.format ?? 'jpeg';
    const quality = format === 'jpeg' ? (options.quality ?? 70) : 100;
    const highFps = options.highFps ?? false;
    const everyNthFrame = Math.max(1, options.everyNthFrame ?? 1);
    const thumbnailSize = {
      width: options.width ?? 1920,
      height: options.height ?? 1080,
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
        everyNthFrame,
        frameCount: 0,
        captureInterval: undefined,
        isCapturing: false,
        thumbnailSize,
        highFps,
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

        // Skip frames based on everyNthFrame setting
        if (session.frameCount % session.everyNthFrame !== 0) {
          return;
        }

        // Check if we should still capture this frame (allows in-flight frames to complete)
        if (!shouldCapture) {
          return;
        }

        // Periodically validate window still exists (every 10 frames)
        if (session.targetType === 'window' && session.frameCount % 10 === 0 && session.windowId) {
          const isValid = await this.isWindowValid(session.windowId);
          if (!isValid) {
            console.warn(
              `⚠️ [DesktopCapturerService] Window ${session.windowId} no longer exists, stopping capture`
            );
            session.isCapturing = false;
            return;
          }
        }

        try {
          const format = session.format === 'jpeg' ? 'jpg' : 'png';
          const tempFile = `/tmp/aglit-capture-${session.sessionKey}-${Date.now()}.${format}`;

          if (session.targetType === 'display') {
            const displayId = session.displayId ?? 1;
            await execAsync(`screencapture -D ${displayId} -x -t ${format} "${tempFile}"`);
          } else {
            const windowNumber =
              session.windowNumericId ??
              (() => {
                if (!session.windowId) {
                  return undefined;
                }
                const match = session.windowId.match(/window:(\d+):/);
                return match ? match[1] : undefined;
              })();

            if (!windowNumber) {
              console.warn(
                `⚠️ [DesktopCapturerService] Invalid window ID format: ${session.windowId}`
              );
              session.isCapturing = false;
              return;
            }

            await execAsync(`screencapture -l ${windowNumber} -x -t ${format} "${tempFile}"`);
          }

          // Read the captured file
          const fs = await import('fs/promises');
          const imageBuffer = await fs.readFile(tempFile);
          const frameData = imageBuffer.toString('base64');

          // Clean up temp file
          await fs.unlink(tempFile).catch(() => {});

          if (!frameData || frameData.length === 0) {
            console.warn('⚠️ [DesktopCapturerService] Empty capture data');
            return;
          }

          // Create frame object
          const frame: CaptureFrame = {
            data: frameData,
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

          // Notify all listeners
          // Frame captured successfully
          session.listeners.forEach(listener => {
            try {
              listener(frame);
            } catch (error) {
              console.warn('⚠️ [DesktopCapturerService] Listener error:', error);
            }
          });
        } catch (captureError: any) {
          // If screencapture fails, it might be a permission issue or the window is no longer available
          const errorMessage = captureError.message || '';
          const isWindowGone = errorMessage.includes('No window found') ||
                               errorMessage.includes('could not create image from window');

          if (isWindowGone) {
            if (session.targetType === 'window') {
              console.warn(
                `⚠️ [DesktopCapturerService] Window ${session.windowId} no longer exists, stopping capture`
              );
            } else {
              console.warn(
                `⚠️ [DesktopCapturerService] Display ${session.displayId} capture failed, stopping session`
              );
            }
            session.isCapturing = false;
          } else {
            console.error('❌ [DesktopCapturerService] screencapture error:', errorMessage);
          }
          return;
        }
      } catch (error) {
        console.error('❌ [DesktopCapturerService] Frame capture error:', error);
      }
    };

    // Set up interval for frame capture
    // Standard mode: ~1 FPS (capture every 500ms, skip every other frame with everyNthFrame=2 = 1000ms between frames)
    // High FPS mode: ~5 FPS (capture every 200ms, no frame skipping with everyNthFrame=1 = 200ms between frames)
    const captureIntervalMs = session.highFps ? 200 : 500;
    session.captureInterval = setInterval(captureFrame, captureIntervalMs);
    const captureLabel =
      session.targetType === 'display'
        ? `display ${session.displayId}`
        : `window ${session.windowId ?? session.sessionKey}`;
    console.log(
      `▶️  [DesktopCapturerService] Started capture loop for ${captureLabel} (${session.highFps ? 'HIGH FPS ~5fps' : 'STANDARD ~1fps'})`
    );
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
        : session.windowId ?? windowId;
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
        console.warn(`⚠️ [DesktopCapturerService] Failed to restore focus to ${previousProcess}:`, error);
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
   * Useful for switching between standard and high FPS mode dynamically
   */
  async updateCaptureSettings(
    windowId: string,
    options: { highFps?: boolean; everyNthFrame?: number }
  ): Promise<void> {
    const session = this.captureSessions.get(windowId);
    if (!session) {
      throw new Error(`No active capture session for window: ${windowId}`);
    }

    const needsRestart =
      (options.highFps !== undefined && options.highFps !== session.highFps) ||
      (options.everyNthFrame !== undefined && options.everyNthFrame !== session.everyNthFrame);

    if (!needsRestart) {
      return; // No changes needed
    }

    // Update session settings
    if (options.highFps !== undefined) {
      session.highFps = options.highFps;
    }
    if (options.everyNthFrame !== undefined) {
      session.everyNthFrame = Math.max(1, options.everyNthFrame);
    }

    // Restart capture loop with new settings
    if (session.captureInterval) {
      clearInterval(session.captureInterval);
      session.captureInterval = undefined;
    }

    session.isCapturing = false;
    await this.startCaptureLoop(session);

    console.log(
      `🔄 [DesktopCapturerService] Updated capture settings for window ${windowId}: highFps=${session.highFps}, everyNthFrame=${session.everyNthFrame}`
    );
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
}
