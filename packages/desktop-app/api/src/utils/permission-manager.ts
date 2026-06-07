import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { exec, execFileSync } from 'child_process';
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

  private static isManagedTccFallbackEnabled(): boolean {
    return (
      process.platform === 'darwin' &&
      (process.env.AGLIT_MANAGED_DEVICE === '1' ||
        process.env.AGLIT_MANAGED_DEVICE_ID !== undefined ||
        process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID !== undefined)
    );
  }

  private static inferAppBundlePathFromExecPath(): string | null {
    const execPath = typeof process.execPath === 'string' ? process.execPath.trim() : '';
    if (!execPath) {
      return null;
    }
    const marker = path.sep + 'Contents' + path.sep + 'MacOS' + path.sep;
    const markerIndex = execPath.indexOf(marker);
    if (markerIndex === -1) {
      return null;
    }
    return execPath.slice(0, markerIndex);
  }

  private static checkScreenRecordingStatusViaTccDatabase():
    | 'granted'
    | 'denied'
    | 'unknown'
    | null {
    if (!this.isManagedTccFallbackEnabled()) {
      return null;
    }

    const tccDbPath = path.join(
      os.homedir(),
      'Library',
      'Application Support',
      'com.apple.TCC',
      'TCC.db'
    );
    if (!fs.existsSync(tccDbPath)) {
      return null;
    }

    const candidateClients = Array.from(
      new Set(
        ['ai.aglit.desktop', process.execPath, this.inferAppBundlePathFromExecPath()]
          .map(value => (typeof value === 'string' ? value.trim() : ''))
          .filter(value => value.length > 0)
      )
    );
    if (candidateClients.length === 0) {
      return null;
    }

    const quotedClients = candidateClients
      .map(value => "'" + value.replace(/'/g, "''") + "'")
      .join(', ');
    const query = [
      'select auth_value from access',
      "where service = 'kTCCServiceScreenCapture'",
      'and client in (' + quotedClients + ');',
    ].join(' ');

    try {
      const stdout = execFileSync('sqlite3', [tccDbPath, query], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 5000,
      });
      const values = stdout
        .split(/\s+/)
        .map(value => value.trim())
        .filter(Boolean)
        .map(value => Number.parseInt(value, 10))
        .filter(value => Number.isFinite(value));
      if (values.some(value => value === 2)) {
        console.log(
          '✅ [PermissionManager] Screen recording check passed via managed TCC database'
        );
        return 'granted';
      }
      if (values.length > 0) {
        return 'denied';
      }
    } catch (error) {
      console.warn('⚠️ [PermissionManager] Failed to query TCC screen recording state:', error);
      return 'unknown';
    }

    return null;
  }

  private static async checkAccessibilityStatusViaElectron(): Promise<
    'granted' | 'denied' | 'unknown' | null
  > {
    if (process.platform !== 'darwin') {
      return null;
    }

    try {
      const electronModule = (await import('electron')) as {
        systemPreferences?: {
          isTrustedAccessibilityClient?: (prompt: boolean) => boolean;
        };
      };
      const accessibilityClient = electronModule.systemPreferences?.isTrustedAccessibilityClient;
      if (typeof accessibilityClient === 'function') {
        return accessibilityClient(false) ? 'granted' : 'denied';
      }
    } catch {
      // Fall back to the subprocess probe outside Electron contexts.
    }

    return null;
  }

  private static async checkAccessibilityStatusViaTccDatabase(): Promise<
    'granted' | 'denied' | 'unknown' | null
  > {
    if (process.platform !== 'darwin') {
      return null;
    }

    const tccDbPath = path.join(
      os.homedir(),
      'Library',
      'Application Support',
      'com.apple.TCC',
      'TCC.db'
    );
    if (!fs.existsSync(tccDbPath)) {
      return null;
    }

    const candidateClients = Array.from(
      new Set(
        ['ai.aglit.desktop', process.execPath]
          .map(value => (typeof value === 'string' ? value.trim() : ''))
          .filter(value => value.length > 0)
      )
    );
    if (candidateClients.length === 0) {
      return null;
    }

    const quotedClients = candidateClients
      .map(value => `'${value.replace(/'/g, "''")}'`)
      .join(', ');
    const query = [
      'select auth_value from access',
      "where service = 'kTCCServiceAccessibility'",
      `and client in (${quotedClients});`,
    ].join(' ');

    try {
      const { stdout } = await execAsync(`sqlite3 "${tccDbPath}" "${query}"`, {
        timeout: 5000,
      });
      const values = stdout
        .split(/\s+/)
        .map(value => value.trim())
        .filter(Boolean)
        .map(value => Number.parseInt(value, 10))
        .filter(value => Number.isFinite(value));
      if (values.some(value => value === 2)) {
        console.log('✅ [PermissionManager] Accessibility check passed via TCC database');
        return 'granted';
      }
      if (values.length > 0) {
        return 'denied';
      }
    } catch (error) {
      console.warn('⚠️ [PermissionManager] Failed to query TCC accessibility state:', error);
      return 'unknown';
    }

    return null;
  }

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
        const electronStatus = systemPreferences.getMediaAccessStatus('screen');
        if (electronStatus === 'granted') {
          return electronStatus;
        }
        const tccStatus = this.checkScreenRecordingStatusViaTccDatabase();
        if (tccStatus === 'granted') {
          return 'granted';
        }
        return electronStatus;
      }
    } catch (error) {
      console.warn('⚠️ [PermissionManager] Failed to get screen recording status:', error);
    }
    const tccStatus = this.checkScreenRecordingStatusViaTccDatabase();
    if (tccStatus === 'granted') {
      return 'granted';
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
  // Photos Library Permission Methods
  // =========================================================================

  private static getPhotosLibraryCandidates(): string[] {
    const home = os.homedir();
    return [
      path.join(home, 'Pictures', 'Photos Library.photoslibrary'),
      path.join(home, 'Pictures', 'Photos Library.photoslibrary', 'originals'),
      path.join(home, 'Pictures', 'Photos Library.photoslibrary', 'scopes'),
      path.join(
        home,
        'Pictures',
        'Photos Library.photoslibrary',
        'resources',
        'derivatives',
        'masters'
      ),
    ];
  }

  private static normalizePhotosPath(candidate: string): string {
    return path.resolve(candidate).replace(/\\/g, '/').toLowerCase();
  }

  private static isPhotosLibraryDataPath(candidate: string): boolean {
    const normalized = this.normalizePhotosPath(candidate);
    return (
      normalized.includes('/photos library.photoslibrary/originals') ||
      normalized.includes('/photos library.photoslibrary/scopes') ||
      normalized.includes('/photos library.photoslibrary/resources/derivatives/masters')
    );
  }

  static async getPhotosLibraryStatus(): Promise<
    'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown'
  > {
    if (process.platform !== 'darwin') {
      return 'unknown';
    }

    let encounteredCandidate = false;
    let encounteredDataCandidate = false;
    let readableDataCandidate = false;
    let deniedCandidate = false;
    let deniedDataCandidate = false;
    for (const candidate of this.getPhotosLibraryCandidates()) {
      const isDataCandidate = this.isPhotosLibraryDataPath(candidate);
      try {
        await fs.promises.access(candidate, fs.constants.F_OK);
        encounteredCandidate = true;
        if (isDataCandidate) {
          encounteredDataCandidate = true;
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code === 'ENOENT') {
          continue;
        }
        if (code === 'EPERM' || code === 'EACCES') {
          deniedCandidate = true;
          if (isDataCandidate) {
            deniedDataCandidate = true;
          }
          continue;
        }
        encounteredCandidate = true;
        if (isDataCandidate) {
          encounteredDataCandidate = true;
        }
        continue;
      }

      try {
        // fs.access can report R_OK even when Photos/TCC prevents actual directory reads.
        // Use readdir to validate effective read access.
        await fs.promises.readdir(candidate);
        if (isDataCandidate) {
          readableDataCandidate = true;
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code === 'EPERM' || code === 'EACCES') {
          deniedCandidate = true;
          if (isDataCandidate) {
            deniedDataCandidate = true;
          }
          continue;
        }
        if (code === 'ENOENT') {
          continue;
        }
      }
    }

    if (readableDataCandidate) {
      return 'granted';
    }
    if (deniedDataCandidate) {
      return 'denied';
    }
    if (encounteredDataCandidate) {
      return 'not-determined';
    }
    if (deniedCandidate) {
      return 'denied';
    }
    return encounteredCandidate ? 'not-determined' : 'unknown';
  }

  static async openPhotosSettings(shell?: any): Promise<boolean> {
    if (process.platform !== 'darwin') {
      return false;
    }

    const settingsUrl = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Photos';
    try {
      if (shell?.openExternal) {
        await shell.openExternal(settingsUrl);
      } else {
        await execAsync(`open "${settingsUrl}"`, { timeout: 5000 });
      }
      console.log('✅ [PermissionManager] Opened Photos privacy settings');
      return true;
    } catch (error) {
      console.warn('⚠️ [PermissionManager] Failed to open Photos privacy settings:', error);
      return false;
    }
  }

  static async requestPhotosLibraryPermission(options?: {
    shell?: any;
    triggerAccess?: boolean;
  }): Promise<{
    granted: boolean;
    openedSettings: boolean;
    status: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
    error?: string;
  }> {
    if (process.platform !== 'darwin') {
      return { granted: false, openedSettings: false, status: 'unknown' };
    }

    const initialStatus = await this.getPhotosLibraryStatus();
    if (initialStatus === 'granted') {
      return { granted: true, openedSettings: false, status: initialStatus };
    }

    let accessError: string | undefined;
    if (options?.triggerAccess !== false) {
      for (const candidate of this.getPhotosLibraryCandidates()) {
        try {
          await fs.promises.readdir(candidate);
          break;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException | undefined)?.code;
          if (code && code !== 'ENOENT') {
            accessError = error instanceof Error ? error.message : String(error);
          }
        }
      }
    }

    let nextStatus = await this.getPhotosLibraryStatus();
    let openedSettings = false;

    if (nextStatus !== 'granted') {
      openedSettings = await this.openPhotosSettings(options?.shell);
      if (openedSettings) {
        await new Promise(resolve => setTimeout(resolve, 500));
        nextStatus = await this.getPhotosLibraryStatus();
      }
    }

    return {
      granted: nextStatus === 'granted',
      openedSettings,
      status: nextStatus,
      ...(accessError ? { error: accessError } : {}),
    };
  }

  // =========================================================================
  // Accessibility Permission Methods
  // =========================================================================

  /**
   * Check if accessibility permissions are granted via AXIsProcessTrusted.
   * @returns 'granted', 'denied', or 'unknown'
   */
  static async checkAccessibilityStatus(): Promise<'granted' | 'denied' | 'unknown'> {
    if (process.platform !== 'darwin') {
      return 'unknown';
    }

    try {
      const electronStatus = await this.checkAccessibilityStatusViaElectron();
      if (electronStatus === 'granted') {
        console.log('✅ [PermissionManager] Accessibility check passed via Electron');
        return 'granted';
      }
      const tccStatus = await this.checkAccessibilityStatusViaTccDatabase();
      if (tccStatus === 'granted' || tccStatus === 'denied') {
        return tccStatus;
      }

      // Use AX trust check instead of System Events so status checks do not
      // trigger Apple Events automation prompts.
      const testScript = `ObjC.import("ApplicationServices"); $.AXIsProcessTrusted() ? "granted" : "denied"`;
      const { stdout } = await execAsync(
        `osascript -l JavaScript -e '${testScript.replace(/'/g, "'\"'\"'")}'`,
        { timeout: 5000 }
      );

      if (stdout.trim() === 'granted') {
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

  // =========================================================================
  // Chrome JavaScript Access Permission Methods
  // =========================================================================

  private static readonly CHROME_JS_STATE_FILE = 'chrome-js-permission.json';
  private static chromeJsStateFilePath: string | null = null;

  /**
   * Get the path to the Chrome JS permission state file
   */
  private static getChromeJsStateFilePath(): string {
    if (!this.chromeJsStateFilePath) {
      const userDataPath = PathManager.getUserDataPath();
      this.chromeJsStateFilePath = path.join(userDataPath, this.CHROME_JS_STATE_FILE);
    }
    return this.chromeJsStateFilePath;
  }

  /**
   * Load Chrome JS permission state from disk
   */
  private static loadChromeJsState(): PermissionState {
    try {
      const filePath = this.getChromeJsStateFilePath();
      if (fs.existsSync(filePath)) {
        const data = fs.readFileSync(filePath, 'utf8');
        return JSON.parse(data);
      }
    } catch (error) {
      console.warn('⚠️ [PermissionManager] Failed to load Chrome JS state:', error);
    }
    return {};
  }

  /**
   * Save Chrome JS permission state to disk
   */
  private static saveChromeJsState(state: PermissionState): void {
    try {
      const filePath = this.getChromeJsStateFilePath();
      fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf8');
    } catch (error) {
      console.warn('⚠️ [PermissionManager] Failed to save Chrome JS state:', error);
    }
  }

  /**
   * Check if Chrome is installed on the system.
   */
  static async isChromeInstalled(): Promise<boolean> {
    if (process.platform !== 'darwin') {
      return false;
    }

    try {
      // Check if Chrome app exists
      const { stdout } = await execAsync(
        `test -d "/Applications/Google Chrome.app" && echo "yes" || echo "no"`,
        { timeout: 5000 }
      );

      const isInstalled = stdout.trim() === 'yes';
      console.log(`🔍 [PermissionManager] Chrome installed: ${isInstalled}`);
      return isInstalled;
    } catch (error) {
      console.warn('⚠️ [PermissionManager] Failed to check if Chrome is installed:', error);
      return false;
    }
  }

  /**
   * Check if Chrome's "Allow JavaScript from Apple Events" is enabled.
   * This launches Chrome if needed and tries to execute a simple JavaScript command.
   * @returns 'granted' if JS access works, 'denied' if disabled, 'unknown' on error
   */
  static async checkChromeJavaScriptAccess(): Promise<'granted' | 'denied' | 'unknown'> {
    if (process.platform !== 'darwin') {
      return 'unknown';
    }

    try {
      // Check if Chrome is running
      const { stdout: processes } = await execAsync(
        `osascript -e 'tell application "System Events" to get name of every process'`,
        { timeout: 5000 }
      );

      const chromeWasRunning = processes.toLowerCase().includes('google chrome');

      // Launch Chrome with about:blank if not running
      if (!chromeWasRunning) {
        console.log('ℹ️ [PermissionManager] Launching Chrome to check JS access...');
        await execAsync(`open -a "Google Chrome" "about:blank"`, { timeout: 10000 });
        // Wait for Chrome to fully launch
        await new Promise(resolve => setTimeout(resolve, 2000));
      }

      // Try to execute JavaScript in Chrome
      const testScript = `
        tell application "Google Chrome"
          tell front window's active tab
            execute javascript "1+1"
          end tell
        end tell
      `;

      try {
        const { stdout } = await execAsync(
          `osascript -e '${testScript.replace(/'/g, "'\"'\"'")}'`,
          {
            timeout: 10000,
          }
        );

        if (stdout.trim() === '2') {
          console.log('✅ [PermissionManager] Chrome JavaScript access is enabled');
          return 'granted';
        }

        return 'granted'; // Got some response, so it's working
      } catch (jsError: any) {
        const errorMessage = jsError?.stderr || jsError?.message || String(jsError);

        if (errorMessage.includes('JavaScript through AppleScript is turned off')) {
          console.log('❌ [PermissionManager] Chrome JavaScript from Apple Events is disabled');
          return 'denied';
        }

        // Chrome might not have any windows open - try creating one
        if (
          errorMessage.includes("Can't get window") ||
          errorMessage.includes('get front window')
        ) {
          console.log('ℹ️ [PermissionManager] Chrome has no windows, creating one...');
          await execAsync(`osascript -e 'tell application "Google Chrome" to make new window'`, {
            timeout: 5000,
          });
          await new Promise(resolve => setTimeout(resolve, 1000));

          // Retry the JS test
          try {
            const { stdout: retryStdout } = await execAsync(
              `osascript -e '${testScript.replace(/'/g, "'\"'\"'")}'`,
              { timeout: 10000 }
            );
            if (retryStdout.trim() === '2') {
              return 'granted';
            }
            return 'granted';
          } catch (retryError: any) {
            const retryMsg = retryError?.stderr || retryError?.message || String(retryError);
            if (retryMsg.includes('JavaScript through AppleScript is turned off')) {
              return 'denied';
            }
          }
        }

        console.warn('⚠️ [PermissionManager] Failed to check Chrome JS access:', errorMessage);
        return 'unknown';
      }
    } catch (error: any) {
      console.warn('⚠️ [PermissionManager] Error in Chrome JS access check:', error);
      return 'unknown';
    }
  }

  /**
   * Check if we should prompt for Chrome JavaScript access
   * @param appVersion - Current app version
   * @returns true if we should prompt
   */
  static shouldPromptForChromeJsAccess(appVersion: string): boolean {
    const state = this.loadChromeJsState();

    // If user dismissed for this version, don't prompt again
    if (state.lastPromptedVersion === appVersion && state.userDismissed) {
      console.log(
        `ℹ️ [PermissionManager] User dismissed Chrome JS prompt for version ${appVersion}`
      );
      return false;
    }

    // If we already prompted within 24 hours for this version, skip
    if (state.lastPromptedVersion === appVersion && state.lastPromptedTimestamp) {
      const hoursSincePrompt = (Date.now() - state.lastPromptedTimestamp) / (1000 * 60 * 60);
      if (hoursSincePrompt < 24) {
        console.log(
          `ℹ️ [PermissionManager] Already prompted for Chrome JS in last 24 hours, skipping`
        );
        return false;
      }
    }

    return true;
  }

  /**
   * Record that we prompted for Chrome JavaScript access
   */
  static recordChromeJsPrompt(appVersion: string, granted: boolean, userDismissed = false): void {
    const state: PermissionState = {
      lastPromptedVersion: appVersion,
      lastPromptedTimestamp: Date.now(),
      userDismissed,
      permissionGranted: granted,
    };
    this.saveChromeJsState(state);
    console.log(
      `📝 [PermissionManager] Recorded Chrome JS prompt: granted=${granted}, dismissed=${userDismissed}`
    );
  }

  /**
   * Open Chrome's View > Developer menu and show a notification to enable JavaScript from Apple Events.
   * @returns true if the menu was successfully opened
   */
  static async promptEnableChromeJavaScriptAccess(): Promise<boolean> {
    if (process.platform !== 'darwin') {
      return false;
    }

    try {
      // First activate Chrome
      await execAsync(`osascript -e 'tell application "Google Chrome" to activate'`, {
        timeout: 5000,
      });
      await new Promise(resolve => setTimeout(resolve, 300));

      // Open the View > Developer menu
      const menuScript = `
        tell application "System Events"
          tell process "Google Chrome"
            click menu bar item "View" of menu bar 1
            delay 0.2
            click menu item "Developer" of menu "View" of menu bar item "View" of menu bar 1
            delay 0.1
          end tell
        end tell
      `;

      await execAsync(`osascript -e '${menuScript.replace(/'/g, "'\"'\"'")}'`, { timeout: 10000 });

      // Show notification
      const notificationScript = `
        display notification "Click 'Allow JavaScript from Apple Events' in the menu to enable browser automation" with title "Aglit AI - Setup Required" sound name "Glass"
      `;

      await execAsync(`osascript -e '${notificationScript}'`, { timeout: 5000 });

      console.log('✅ [PermissionManager] Opened Chrome Developer menu with notification');
      return true;
    } catch (error) {
      console.warn('⚠️ [PermissionManager] Failed to open Chrome Developer menu:', error);
      return false;
    }
  }

  /**
   * Perform a complete Chrome JavaScript access check and prompt flow on startup.
   * This should be called during app initialization on macOS.
   * @param appVersion - Current app version for tracking prompts
   * @returns The final status after any prompting
   */
  static async checkAndPromptChromeJsAccessOnStartup(
    appVersion: string
  ): Promise<'granted' | 'prompted' | 'skipped' | 'not_applicable'> {
    if (process.platform !== 'darwin') {
      return 'not_applicable';
    }

    // Check if Chrome is installed
    const chromeInstalled = await this.isChromeInstalled();
    if (!chromeInstalled) {
      console.log('ℹ️ [PermissionManager] Chrome is not installed, skipping JS check');
      return 'not_applicable';
    }

    // Check current status
    const status = await this.checkChromeJavaScriptAccess();

    if (status === 'granted') {
      console.log('✅ [PermissionManager] Chrome JavaScript access already enabled');
      return 'granted';
    }

    if (status === 'unknown') {
      console.log(
        `ℹ️ [PermissionManager] Chrome JS check inconclusive (status: ${status}), skipping prompt`
      );
      return 'skipped';
    }

    // Status is 'denied' - check if we should prompt
    if (!this.shouldPromptForChromeJsAccess(appVersion)) {
      return 'skipped';
    }

    // Prompt the user
    console.log(
      '🔔 [PermissionManager] Chrome JavaScript from Apple Events is disabled, prompting user...'
    );
    const prompted = await this.promptEnableChromeJavaScriptAccess();

    if (prompted) {
      this.recordChromeJsPrompt(appVersion, false, false);
      return 'prompted';
    }

    return 'skipped';
  }
}
