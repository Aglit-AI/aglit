import * as fs from 'fs';
import * as path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';
import { PathManager } from './path-manager';

const execAsync = promisify(exec);

export interface PermissionState {
  lastPromptedVersion?: string;
  lastPromptedTimestamp?: number;
  userDismissed?: boolean;
  permissionGranted?: boolean;
}

/**
 * PermissionManager - Manages permission prompt state to avoid annoying repeated prompts
 *
 * Strategy:
 * - Only prompt once per app version
 * - Store permission state in user data directory
 * - Respect user's decision to dismiss
 * - Provide graceful fallback for different macOS/Electron versions
 */
export class PermissionManager {
  private static readonly PERMISSION_STATE_FILE = 'screen-recording-permission.json';
  private static stateFilePath: string | null = null;

  /**
   * Get the path to the permission state file
   */
  private static getStateFilePath(): string {
    if (!this.stateFilePath) {
      const userDataPath = PathManager.getUserDataPath();
      this.stateFilePath = path.join(userDataPath, this.PERMISSION_STATE_FILE);
    }
    return this.stateFilePath;
  }

  /**
   * Load the current permission state from disk
   */
  private static loadState(): PermissionState {
    try {
      const filePath = this.getStateFilePath();
      if (fs.existsSync(filePath)) {
        const data = fs.readFileSync(filePath, 'utf8');
        return JSON.parse(data);
      }
    } catch (error) {
      console.warn('⚠️ [PermissionManager] Failed to load permission state:', error);
    }
    return {};
  }

  /**
   * Save the permission state to disk
   */
  private static saveState(state: PermissionState): void {
    try {
      const filePath = this.getStateFilePath();
      fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf8');
    } catch (error) {
      console.warn('⚠️ [PermissionManager] Failed to save permission state:', error);
    }
  }

  /**
   * Check if we should prompt for screen recording permission
   * @param appVersion - Current app version (e.g., "0.4.286")
   * @param currentStatus - Current permission status from systemPreferences
   * @returns true if we should prompt, false otherwise
   */
  static shouldPromptForScreenRecording(
    appVersion: string,
    currentStatus: 'not-determined' | 'granted' | 'denied' | 'restricted'
  ): boolean {
    // If already granted, never prompt
    if (currentStatus === 'granted') {
      console.log('✅ [PermissionManager] Screen recording already granted, no prompt needed');
      return false;
    }

    const state = this.loadState();

    // Check if user dismissed for this version
    if (state.lastPromptedVersion === appVersion && state.userDismissed) {
      console.log(
        `ℹ️ [PermissionManager] User dismissed prompt for version ${appVersion}, skipping`
      );
      return false;
    }

    // Check if we've already prompted for this version
    if (state.lastPromptedVersion === appVersion) {
      // Check if it's been less than 24 hours since last prompt
      const now = Date.now();
      const lastPrompt = state.lastPromptedTimestamp || 0;
      const hoursSincePrompt = (now - lastPrompt) / (1000 * 60 * 60);

      if (hoursSincePrompt < 24) {
        console.log(
          `ℹ️ [PermissionManager] Already prompted for version ${appVersion} within 24 hours, skipping`
        );
        return false;
      }
    }

    // Should prompt: either new version or been 24+ hours
    console.log(`🔔 [PermissionManager] Should prompt for screen recording permission`);
    return true;
  }

  /**
   * Record that we prompted the user for permission
   * @param appVersion - Current app version
   * @param granted - Whether permission was granted
   * @param userDismissed - Whether user explicitly dismissed the prompt
   */
  static recordPrompt(appVersion: string, granted: boolean, userDismissed = false): void {
    const state: PermissionState = {
      lastPromptedVersion: appVersion,
      lastPromptedTimestamp: Date.now(),
      userDismissed,
      permissionGranted: granted,
    };

    this.saveState(state);
    console.log(
      `📝 [PermissionManager] Recorded prompt for version ${appVersion}: granted=${granted}, dismissed=${userDismissed}`
    );
  }

  /**
   * Reset permission state (useful for debugging or user-initiated reset)
   */
  static resetState(): void {
    try {
      const filePath = this.getStateFilePath();
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        console.log('🗑️ [PermissionManager] Reset permission state');
      }
    } catch (error) {
      console.warn('⚠️ [PermissionManager] Failed to reset permission state:', error);
    }
  }

  /**
   * Get the current permission state
   */
  static getState(): PermissionState {
    return this.loadState();
  }

  /**
   * Check if askForMediaAccess is available for screen recording
   * Different Electron versions and macOS versions have different support
   */
  static isAskForMediaAccessSupported(systemPreferences: any): boolean {
    return typeof systemPreferences?.askForMediaAccess === 'function';
  }

  /**
   * Check current screen recording permission status
   * @param systemPreferences - Electron systemPreferences object
   * @returns Current permission status or 'not-determined' if unavailable
   */
  static getScreenRecordingStatus(
    systemPreferences: any
  ): 'not-determined' | 'granted' | 'denied' | 'restricted' {
    try {
      if (typeof systemPreferences?.getMediaAccessStatus === 'function') {
        return systemPreferences.getMediaAccessStatus('screen');
      }
    } catch (error) {
      console.warn('⚠️ [PermissionManager] Failed to get screen recording status:', error);
    }
    return 'not-determined';
  }

  /**
   * Request screen recording permission with proper error handling
   * @param systemPreferences - Electron systemPreferences object
   * @returns Promise resolving to whether permission was granted
   */
  static async requestScreenRecordingPermission(systemPreferences: any): Promise<{
    granted: boolean;
    attempted: boolean;
    error?: string;
  }> {
    if (!this.isAskForMediaAccessSupported(systemPreferences)) {
      return {
        granted: false,
        attempted: false,
        error: 'askForMediaAccess not supported in this Electron version',
      };
    }

    try {
      console.log(`🖥️ [PermissionManager] Requesting screen recording permission...`);
      const granted = await systemPreferences.askForMediaAccess('screen');
      console.log(`🔍 [PermissionManager] Permission request result: ${granted}`);

      // Add a delay after permission is granted to allow macOS to fully process the change
      // This prevents repeated permission prompts from getSources() calls
      if (granted) {
        console.log(
          `⏳ [PermissionManager] Waiting 1 second for macOS to process permission grant...`
        );
        await new Promise(resolve => setTimeout(resolve, 1000));
      }

      return { granted, attempted: true };
    } catch (error: any) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      // Handle known errors
      if (errorMessage.toLowerCase().includes('invalid media type')) {
        return {
          granted: false,
          attempted: false,
          error: 'Screen recording not supported on this macOS version',
        };
      }

      console.warn('⚠️ [PermissionManager] Failed to request permission:', error);
      return {
        granted: false,
        attempted: true,
        error: errorMessage,
      };
    }
  }

  /**
   * Open System Settings to Screen Recording preferences
   * @param shell - Electron shell object
   */
  static async openScreenRecordingSettings(shell: any): Promise<boolean> {
    try {
      const settingsUrl =
        'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';
      await shell.openExternal(settingsUrl);
      console.log('✅ [PermissionManager] Opened Screen Recording settings');
      return true;
    } catch (error) {
      console.warn('⚠️ [PermissionManager] Failed to open settings:', error);
      return false;
    }
  }

  // =========================================================================
  // Accessibility Permission Methods
  // =========================================================================

  /**
   * Check if accessibility permissions are granted by testing System Events access.
   * @returns 'granted', 'denied', or 'unknown'
   */
  static async checkAccessibilityStatus(): Promise<'granted' | 'denied' | 'unknown'> {
    if (process.platform !== 'darwin') {
      return 'unknown';
    }

    try {
      // Method 1: Try to access System Events - this is the most reliable test
      const testScript = `tell application "System Events" to return "ok"`;
      const { stdout } = await execAsync(`osascript -e '${testScript}'`, { timeout: 5000 });

      if (stdout.trim() === 'ok') {
        console.log('✅ [PermissionManager] Accessibility check passed');
        return 'granted';
      }

      return 'denied';
    } catch (error: any) {
      const errorMessage = error?.stderr || error?.message || String(error);

      // Check for specific assistive access error
      if (
        errorMessage.includes('assistive access') ||
        errorMessage.includes('-25211') ||
        errorMessage.includes('not allowed')
      ) {
        console.log('❌ [PermissionManager] Accessibility denied - assistive access error');
        return 'denied';
      }

      console.warn('⚠️ [PermissionManager] Failed to check accessibility status:', errorMessage);
      return 'unknown';
    }
  }

  /**
   * Check if an error message indicates an accessibility permission issue.
   * @param errorMessage - The error message or stderr output
   * @returns true if this is an accessibility permission error
   */
  static isAccessibilityError(errorMessage: string): boolean {
    if (!errorMessage) return false;
    const lowerMessage = errorMessage.toLowerCase();
    return (
      lowerMessage.includes('assistive access') ||
      lowerMessage.includes('-25211') ||
      lowerMessage.includes('not allowed to send keystrokes') ||
      (lowerMessage.includes('system events') && lowerMessage.includes('not allowed'))
    );
  }

  /**
   * Open System Settings to Accessibility preferences.
   * Uses AppleScript as primary method, falls back to shell.openExternal if provided.
   * @param shell - Optional Electron shell object for fallback
   */
  static async openAccessibilitySettings(shell?: any): Promise<boolean> {
    if (process.platform !== 'darwin') {
      console.warn('⚠️ [PermissionManager] Accessibility settings only available on macOS');
      return false;
    }

    try {
      // Primary method: Use AppleScript to open System Settings directly
      const script = `
        tell application "System Settings"
          activate
          delay 0.5
        end tell
        do shell script "open 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'"
      `;
      await execAsync(`osascript -e '${script.replace(/'/g, "'\"'\"'")}'`, { timeout: 10000 });
      console.log('✅ [PermissionManager] Opened Accessibility settings via AppleScript');
      return true;
    } catch (primaryError) {
      console.warn(
        '⚠️ [PermissionManager] AppleScript method failed, trying fallback:',
        primaryError
      );

      // Fallback 1: Direct URL
      try {
        const settingsUrl =
          'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';
        if (shell?.openExternal) {
          await shell.openExternal(settingsUrl);
          console.log('✅ [PermissionManager] Opened Accessibility settings via shell');
          return true;
        } else {
          // Try using open command directly
          await execAsync(`open "${settingsUrl}"`, { timeout: 5000 });
          console.log('✅ [PermissionManager] Opened Accessibility settings via open command');
          return true;
        }
      } catch (fallbackError) {
        console.warn('⚠️ [PermissionManager] Fallback also failed:', fallbackError);
      }

      // Final fallback: Just open System Settings
      try {
        await execAsync('open -a "System Settings"', { timeout: 5000 });
        console.log(
          '✅ [PermissionManager] Opened System Settings (user needs to navigate to Accessibility)'
        );
        return true;
      } catch (finalError) {
        console.error('❌ [PermissionManager] Failed to open any settings:', finalError);
        return false;
      }
    }
  }

  /**
   * Request accessibility permissions by opening System Settings and polling for grant.
   * @param options - Configuration options
   * @returns true if permissions were granted, false otherwise
   */
  static async requestAccessibilityPermissions(options?: {
    timeoutMs?: number;
    pollIntervalMs?: number;
    shell?: any;
  }): Promise<boolean> {
    if (process.platform !== 'darwin') {
      return false;
    }

    const timeoutMs = options?.timeoutMs ?? 60000; // Default 60 seconds
    const pollIntervalMs = options?.pollIntervalMs ?? 2000; // Poll every 2 seconds
    const startTime = Date.now();

    // Check if already granted
    const initialStatus = await this.checkAccessibilityStatus();
    if (initialStatus === 'granted') {
      return true;
    }

    // Open settings
    console.log('📝 [PermissionManager] Requesting Accessibility permissions...');
    await this.openAccessibilitySettings(options?.shell);

    // Poll until granted or timeout
    while (Date.now() - startTime < timeoutMs) {
      await new Promise(resolve => setTimeout(resolve, pollIntervalMs));

      const status = await this.checkAccessibilityStatus();
      if (status === 'granted') {
        console.log('✅ [PermissionManager] Accessibility permissions granted!');
        return true;
      }

      console.log(
        `⏳ [PermissionManager] Waiting for accessibility permissions... ` +
          `(${Math.round((Date.now() - startTime) / 1000)}s / ${timeoutMs / 1000}s)`
      );
    }

    console.warn('⚠️ [PermissionManager] Timed out waiting for accessibility permissions');
    return false;
  }
}
