import { exec } from 'child_process';
import { promisify } from 'util';
import { injectable } from 'tsyringe';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { getOpenWindows } from 'active-win';
import { RecordingState, DisplayInfo, CoordinateValidation, DesktopWindow } from './types';
import { ERROR_MESSAGES } from './constants';

const execAsync = promisify(exec);

/**
 * Desktop Service - Manages desktop automation state and utilities
 */
@injectable()
export class DesktopService {
  private recordings: Map<string, RecordingState> = new Map();
  private cliclickAvailable: boolean | null = null;
  private hammerspoonAvailable: boolean | null = null;
  private hammerspoonCliPath: string | null = null;

  /**
   * Check if cliclick is installed and available
   */
  async hasCliclick(): Promise<boolean> {
    if (this.cliclickAvailable !== null) {
      return this.cliclickAvailable;
    }

    try {
      await execAsync('which cliclick');
      this.cliclickAvailable = true;
      console.log('✅ [DesktopService] cliclick is available');
      return true;
    } catch (error) {
      this.cliclickAvailable = false;
      console.log('ℹ️  [DesktopService] cliclick not found - will use AppleScript fallback');
      return false;
    }
  }

  /**
   * Check if Hammerspoon's CLI is installed and available
   */
  async hasHammerspoon(): Promise<boolean> {
    if (this.hammerspoonAvailable !== null) {
      return this.hammerspoonAvailable;
    }

    // Try default command first
    if (await this.tryHammerspoonCommand('hs')) {
      this.hammerspoonCliPath = 'hs';
      this.hammerspoonAvailable = true;
      console.log('✅ [DesktopService] Hammerspoon CLI is available via PATH');
      return true;
    }

    // Check for common install locations
    const cliPath = this.resolveHammerspoonCliPath();
    if (cliPath && (await this.tryHammerspoonCommand(cliPath))) {
      this.hammerspoonCliPath = cliPath;
      this.hammerspoonAvailable = true;
      console.log(`✅ [DesktopService] Hammerspoon CLI detected at ${cliPath}`);
      return true;
    }

    this.hammerspoonAvailable = false;
    this.hammerspoonCliPath = null;
    console.log('ℹ️  [DesktopService] Hammerspoon CLI not found - falling back to other automation methods');
    return false;
  }

  getHammerspoonCommand(): string | null {
    return this.hammerspoonCliPath;
  }

  private resolveHammerspoonCliPath(): string | null {
    const home = os.homedir();
    const candidates = [
      path.join(home, '.local', 'bin', 'hs'),
      path.join(home, '.aglit-ai', 'bin', 'hs'),
      '/usr/local/bin/hs',
      '/opt/homebrew/bin/hs',
      '/Applications/Hammerspoon.app/Contents/Resources/extensions/hs/cli/hs',
      path.join(home, 'Applications', 'Hammerspoon.app', 'Contents/Resources/extensions/hs/cli/hs'),
    ];

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      } catch (error) {
        // ignore access errors and continue
      }
    }

    return null;
  }

  private async tryHammerspoonCommand(commandPath: string): Promise<boolean> {
    const quotedPath = this.quoteForShell(commandPath);

    try {
      await execAsync(`${quotedPath} -c "return \"ok\""`, { timeout: 10000 });
      return true;
    } catch (error) {
      return false;
    }
  }

  private quoteForShell(value: string): string {
    if (!value || /^[0-9A-Za-z_./-]+$/.test(value)) {
      return value || '';
    }

    return `'${value.replace(/'/g, "'\"'\"'")}'`;
  }

  /**
   * Get all connected displays information
   */
  async getDisplays(): Promise<DisplayInfo[]> {
    try {
      const { stdout } = await execAsync('system_profiler SPDisplaysDataType -json');
      const data = JSON.parse(stdout);

      const displays: DisplayInfo[] = [];
      let displayId = 1;
      let offsetX = 0;

      // Parse display information from system profiler
      const displaysData = data.SPDisplaysDataType?.[0]?.spdisplays_ndrvs || [];

      for (const display of displaysData) {
        const resolution = display._spdisplays_resolution || 'Unknown';
        const [widthStr, heightStr] = resolution.split(' x ').map((s: string) => s.trim());
        const width = parseInt(widthStr) || 1920;
        const height = parseInt(heightStr) || 1080;

        displays.push({
          id: displayId,
          resolution,
          primary: displayId === 1,
          bounds: {
            x: offsetX,
            y: 0,
            width,
            height,
          },
        });

        offsetX += width;
        displayId++;
      }

      // If no displays found, return a default primary display
      if (displays.length === 0) {
        displays.push({
          id: 1,
          resolution: '1920x1080',
          primary: true,
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        });
      }

      return displays;
    } catch (error) {
      console.error('❌ [DesktopService] Failed to get display information:', error);
      // Return default display on error
      return [
        {
          id: 1,
          resolution: '1920x1080',
          primary: true,
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        },
      ];
    }
  }

  /**
   * Retrieve currently open desktop windows, optionally filtered by bundle ID
   */
  async getWindows(bundleId?: string): Promise<DesktopWindow[]> {
    try {
      const windows = await getOpenWindows();
      const normalizedBundle = bundleId ? bundleId.toLowerCase() : null;

      return windows
        .map((win, index): DesktopWindow => {
          const ownerBundleId = (win.owner as any)?.bundleId ?? '';
          return {
            id: win.id,
            title: win.title,
            bundleId: ownerBundleId || bundleId || '',
            ownerName: win.owner.name,
            ownerPath: (win.owner as any)?.path,
            ownerProcessId: win.owner.processId,
            bounds: win.bounds,
            isFrontmost: index === 0,
            memoryUsage: win.memoryUsage,
            platform: (win as any)?.platform,
          };
        })
        .filter(window => {
          if (!normalizedBundle) {
            return true;
          }
          const windowBundle = (window.bundleId || '').toLowerCase();
          return (
            windowBundle === normalizedBundle ||
            windowBundle.includes(normalizedBundle) ||
            normalizedBundle.includes(windowBundle)
          );
        });
    } catch (error) {
      console.error('❌ [DesktopService] Failed to list windows:', error);
      return [];
    }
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
   * Focus a specific window using System Events
   */
  async focusWindow(bundleId: string, windowId: number, processName: string): Promise<boolean> {
    this.checkMacOS();

    if (!processName) {
      console.warn(
        `⚠️ [DesktopService] Cannot focus window ${windowId} for ${bundleId} - missing process name`
      );
      return false;
    }

    const safeProcessName = this.escapeAppleScriptString(processName || '');

    const script = `
      set targetWindowId to ${windowId}
      tell application id "${bundleId}" to activate
      delay 0.15
      tell application "System Events"
        if not (exists application process "${safeProcessName}") then
          return false
        end if
        tell application process "${safeProcessName}"
          repeat with w in windows
            try
              if id of w is targetWindowId then
                perform action "AXRaise" of w
                set frontmost to true
                return true
              end if
            end try
          end repeat
        end tell
      end tell
      return false
    `.trim();

    try {
      const escapedScript = script.replace(/'/g, `'\\''`);
      const { stdout } = await execAsync(`osascript -e '${escapedScript}'`, { timeout: 7000 });
      const result = stdout.trim().toLowerCase();
      const focused = result === 'true';
      if (focused) {
        console.log(`✅ [DesktopService] Focused window ${windowId} for ${processName || bundleId}`);
      } else {
        console.warn(`⚠️ [DesktopService] Could not focus window ${windowId} for ${processName || bundleId}`);
      }
      return focused;
    } catch (error) {
      console.warn(
        `⚠️ [DesktopService] Failed to focus window ${windowId} for ${processName || bundleId}:`,
        (error as Error)?.message || error
      );
      return false;
    }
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
    console.log(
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
    console.log(`🗑️  [DesktopService] Removed recording for session ${sessionId}`);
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
      console.log(`⏹️  [DesktopService] Sent stop signal to recording process ${pid}`);

      // Wait a bit for the process to finish
      await new Promise(resolve => setTimeout(resolve, 1000));
    } catch (error) {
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

    console.log(`🧹 [DesktopService] Cleaned up ${recordings.length} recordings`);
  }

  private escapeAppleScriptString(value: string): string {
    return value
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t');
  }

  /**
   * Check if macOS
   */
  checkMacOS(): void {
    if (process.platform !== 'darwin') {
      throw new Error(ERROR_MESSAGES.NOT_MACOS);
    }
  }

}
