import { injectable } from 'tsyringe';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export interface WindowInfo {
  id: string;
  name: string;
  appName: string;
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
  windowId: string;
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

  constructor() {
    try {
      // Check if we're in Electron context
      const electron = require('electron');
      this.desktopCapturer = electron.desktopCapturer;
      this.isElectronContext = true;
      console.log('✅ [DesktopCapturerService] Initialized in Electron context');
    } catch (error) {
      console.log(
        'ℹ️  [DesktopCapturerService] Not in Electron context, desktop capture unavailable'
      );
    }
  }

  /**
   * List all available windows that can be captured
   */
  async listWindows(filterAppName?: string): Promise<WindowInfo[]> {
    if (!this.isElectronContext || !this.desktopCapturer) {
      throw new Error('Desktop capture is only available in Electron context');
    }

    try {
      const sources = await this.desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width: 150, height: 150 },
      });

      // First map to extract app names, then filter
      const windows: WindowInfo[] = sources
        .map((source: any) => ({
          id: source.id,
          name: source.name,
          appName: this.extractAppName(source.name),
          ownerName: source.display_id || '',
          isOnScreen: true,
        }))
        .filter((window: WindowInfo) => {
          // Filter out Aglit AI's own windows
          if (window.name.includes('Aglit AI')) {
            return false;
          }
          // Apply app name filter if provided - match against extracted app name OR window name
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

      console.log(
        `🔍 [DesktopCapturerService] Found ${windows.length} windows${filterAppName ? ` for app: ${filterAppName}` : ''}`
      );
      if (filterAppName && windows.length > 0) {
        console.log(`   First window: "${windows[0].name}" (app: ${windows[0].appName})`);
      }
      return windows;
    } catch (error) {
      console.error('❌ [DesktopCapturerService] Failed to list windows:', error);
      throw error;
    }
  }

  /**
   * Extract app name from window title
   * Window titles are typically formatted as "Document Name — App Name"
   */
  private extractAppName(windowName: string): string {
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

    // Common app-specific patterns
    // Mail: "Inbox", "Compose", etc. - check if it matches known Mail patterns
    const mailPatterns = ['Inbox', 'Sent', 'Drafts', 'Compose', 'Junk', 'Trash', 'VIPs'];
    if (mailPatterns.some(pattern => windowName.includes(pattern))) {
      return 'Mail';
    }

    // Calendar: "Calendar", date patterns
    if (windowName.match(/^\w+ \d+, \d{4}/) || windowName === 'Calendar') {
      return 'Calendar';
    }

    // Reminders: "Reminders", list names
    if (windowName === 'Reminders' || windowName.includes('Reminder')) {
      return 'Reminders';
    }

    // Notes: "Notes", note titles
    if (windowName === 'Notes' || windowName.includes('Note')) {
      return 'Notes';
    }

    // Fallback: return the full window name
    return windowName;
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
    const everyNthFrame = Math.max(1, options.everyNthFrame ?? 2);

    // Determine thumbnail size based on options
    const thumbnailSize = {
      width: options.width ?? 1280,
      height: options.height ?? 720,
    };

    // Check if we already have a session for this window
    let session = this.captureSessions.get(windowId);

    if (!session) {
      // Create new capture session
      console.log(`🎥 [DesktopCapturerService] Creating capture session for window: ${windowId}`);

      try {
        // Get window info
        const windows = await this.listWindows();
        const windowInfo = windows.find(w => w.id === windowId);

        if (!windowInfo) {
          throw new Error(`Window not found: ${windowId}`);
        }

        session = {
          windowId,
          appName: windowInfo.appName,
          windowName: windowInfo.name,
          listeners: new Set(),
          format,
          quality,
          everyNthFrame,
          frameCount: 0,
          isCapturing: false,
          thumbnailSize,
        };

        this.captureSessions.set(windowId, session);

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
      `👂 [DesktopCapturerService] Added listener to window ${windowId} (${session.listeners.size} total)`
    );

    // Return unsubscribe function
    const unsubscribe = async () => {
      const existingSession = this.captureSessions.get(windowId);
      if (!existingSession) {
        return;
      }

      existingSession.listeners.delete(listener);
      console.log(
        `🔇 [DesktopCapturerService] Removed listener from window ${windowId} (${existingSession.listeners.size} remaining)`
      );

      // If no more listeners, stop the capture session
      if (existingSession.listeners.size === 0) {
        await this.stopWindowCapture(windowId);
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
      if (!session.isCapturing) {
        return;
      }

      try {
        // Increment frame count
        session.frameCount++;

        // Skip frames based on everyNthFrame setting
        if (session.frameCount % session.everyNthFrame !== 0) {
          return;
        }

        // Use macOS screencapture to get the window content
        // Extract window ID number from format "window:8601:0"
        const windowIdMatch = session.windowId.match(/window:(\d+):/);
        if (!windowIdMatch) {
          console.warn(`⚠️ [DesktopCapturerService] Invalid window ID format: ${session.windowId}`);
          session.isCapturing = false;
          return;
        }

        const windowNumber = windowIdMatch[1];

        try {
          // Use screencapture with window ID to capture the specific window
          // -l captures a specific window by its ID
          // -x prevents sound
          // -t specifies format (png or jpg)
          const format = session.format === 'jpeg' ? 'jpg' : 'png';
          const tempFile = `/tmp/aglit-capture-${session.windowId}-${Date.now()}.${format}`;

          await execAsync(`screencapture -l ${windowNumber} -x -t ${format} "${tempFile}"`);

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
              windowId: session.windowId,
              appName: session.appName,
              windowName: session.windowName,
            },
            format: session.format,
          };

          // Notify all listeners
          console.log(
            `📸 [DesktopCapturerService] Captured frame ${session.frameCount} for ${session.appName} (${session.listeners.size} listeners, ${Math.round(frameData.length / 1024)}KB)`
          );
          session.listeners.forEach(listener => {
            try {
              listener(frame);
            } catch (error) {
              console.warn('⚠️ [DesktopCapturerService] Listener error:', error);
            }
          });
        } catch (captureError: any) {
          // If screencapture fails, it might be a permission issue or the window is no longer available
          if (captureError.message?.includes('No window found')) {
            console.warn(
              `⚠️ [DesktopCapturerService] Window ${session.windowId} not found, stopping capture`
            );
            session.isCapturing = false;
          } else {
            console.error('❌ [DesktopCapturerService] screencapture error:', captureError.message);
          }
          return;
        }
      } catch (error) {
        console.error('❌ [DesktopCapturerService] Frame capture error:', error);
      }
    };

    // Set up interval for frame capture
    // With everyNthFrame=2, this gives us ~15 FPS (capture every 66ms, skip every other = 132ms between frames)
    session.captureInterval = setInterval(captureFrame, 66);
    console.log(`▶️  [DesktopCapturerService] Started capture loop for window ${session.windowId}`);
  }

  /**
   * Stop capturing a window
   */
  async stopWindowCapture(windowId: string): Promise<void> {
    const session = this.captureSessions.get(windowId);
    if (!session) {
      return;
    }

    console.log(`⏹️  [DesktopCapturerService] Stopping capture for window: ${windowId}`);

    // Stop capture loop
    session.isCapturing = false;
    if (session.captureInterval) {
      clearInterval(session.captureInterval);
      session.captureInterval = undefined;
    }

    // Remove session
    this.captureSessions.delete(windowId);
    console.log(`✅ [DesktopCapturerService] Capture stopped for window: ${windowId}`);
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
   * Uses macOS 'open' command with -g (background) and -j (hidden) flags
   */
  async openApplication(appName: string): Promise<void> {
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

      // Use 'open' with -g (background) and -j (hidden) flags
      // -g: Launch without bringing to foreground
      // -j: Hide the application (don't activate it)
      // -a: Specify application by name
      await execAsync(`open -g -j -a "${appName}"`);
      console.log(`✅ [DesktopCapturerService] Opened application in background: ${appName}`);

      // Restore previous focus immediately
      if (previousApp && previousApp !== 'Aglit AI') {
        try {
          await execAsync(`osascript -e 'tell application "${previousApp}" to activate'`);
        } catch (e) {
          // Ignore errors restoring focus
        }
      }

      // Wait for the app to launch and be ready for capture
      await new Promise(resolve => setTimeout(resolve, 1000));
    } catch (error) {
      console.error(`❌ [DesktopCapturerService] Failed to open application:`, error);
      throw error;
    }
  }

  /**
   * Get window by app name (returns the first matching window)
   */
  async getWindowByAppName(appName: string): Promise<WindowInfo | null> {
    const windows = await this.listWindows(appName);
    return windows.length > 0 ? windows[0] : null;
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
