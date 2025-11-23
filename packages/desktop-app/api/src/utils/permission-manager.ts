import * as fs from 'fs';
import * as path from 'path';
import { PathManager } from './path-manager';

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
}
