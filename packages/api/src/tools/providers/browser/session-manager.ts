import { chromium, Browser, BrowserContext, Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { exec } from 'child_process';
import { promisify } from 'util';
import { BrowserSession, NetworkLogEntry, ConsoleLogEntry } from './types';
import { BrowserProfileService, BrowserProfile } from '../../../services/browser-profile-service';

const execAsync = promisify(exec);

export class BrowserSessionManager {
  public sessions: Map<string, BrowserSession> = new Map();
  private defaultSessionId = 'default';
  private browserProfileService?: BrowserProfileService;

  // Network logging constants - preserve logs like Chrome DevTools "Preserve log" option
  private static readonly MAX_NETWORK_LOGS = 50000; // Chrome DevTools typically shows ~1000-2000
  private static readonly MAX_CONSOLE_LOGS = 50000;

  // Remote debugging configuration
  private static readonly REMOTE_DEBUG_PORT = 9222;
  private static readonly REMOTE_DEBUG_URL = `http://localhost:${BrowserSessionManager.REMOTE_DEBUG_PORT}`;

  constructor(browserProfileService?: BrowserProfileService) {
    this.browserProfileService = browserProfileService;
    console.log('🔧 [BrowserSessionManager] Initialized with persistent logging and remote debugging support');
  }

  /**
   * Add network log entry with circular buffer management (like Chrome DevTools "Preserve log")
   * Keeps the most recent requests while discarding oldest ones when limit is reached
   */
  addNetworkLog(session: BrowserSession, logEntry: NetworkLogEntry): void {
    session.networkLogs.push(logEntry);

    // Implement circular buffer - remove oldest entries if we exceed the limit
    if (session.networkLogs.length > BrowserSessionManager.MAX_NETWORK_LOGS) {
      const overflow = session.networkLogs.length - BrowserSessionManager.MAX_NETWORK_LOGS;
      session.networkLogs.splice(0, overflow);

      // Log when we start discarding old logs (for debugging)
      if (overflow === 1) {
        console.log(`📝 [BrowserSessionManager] Network log buffer reached limit (${BrowserSessionManager.MAX_NETWORK_LOGS}), starting to discard oldest entries`);
      }
    }
  }

  /**
   * Add console log entry with circular buffer management
   */
  addConsoleLog(session: BrowserSession, logEntry: ConsoleLogEntry): void {
    session.consoleLogs.push(logEntry);

    // Implement circular buffer for console logs too
    if (session.consoleLogs.length > BrowserSessionManager.MAX_CONSOLE_LOGS) {
      const overflow = session.consoleLogs.length - BrowserSessionManager.MAX_CONSOLE_LOGS;
      session.consoleLogs.splice(0, overflow);
    }
  }

  private getChromeProfilePath(): string {
    try {
      // Read Chrome's Local State to find the active profile
      const chromeDir = path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
      const localStatePath = path.join(chromeDir, 'Local State');

      if (fs.existsSync(localStatePath)) {
        const localStateContent = fs.readFileSync(localStatePath, 'utf8');
        const localState = JSON.parse(localStateContent);

        // Get the last used profile from Chrome's Local State
        const lastUsedProfile = localState?.profile?.last_used;
        if (lastUsedProfile) {
          const activeProfilePath = path.join(chromeDir, lastUsedProfile);

          // Validate that the active profile has session data
          const cookiesPath = path.join(activeProfilePath, 'Cookies');
          if (fs.existsSync(activeProfilePath) && fs.existsSync(cookiesPath)) {
            console.log(`🎯 [BrowserSessionManager] Using active Chrome profile: ${lastUsedProfile}`);
            return activeProfilePath;
          } else {
            console.warn(`⚠️ [BrowserSessionManager] Active profile ${lastUsedProfile} exists but lacks session data`);
          }
        }
      }

      // Fallback: search for profiles with actual data
      const profileCandidates = ['Default', 'Profile 1', 'Profile 2', 'Profile 3', 'Profile 4', 'Profile 5', 'Profile 6', 'Profile 7', 'Profile 8', 'Profile 9'];

      for (const profileName of profileCandidates) {
        const profilePath = path.join(chromeDir, profileName);
        const cookiesPath = path.join(profilePath, 'Cookies');

        if (fs.existsSync(profilePath) && fs.existsSync(cookiesPath)) {
          const stats = fs.statSync(cookiesPath);
          // If cookies file has substantial size, likely contains session data
          if (stats.size > 1024) { // More than 1KB suggests real data
            console.log(`🔍 [BrowserSessionManager] Found profile with session data: ${profileName} (${Math.round(stats.size/1024)}KB cookies)`);
            return profilePath;
          }
        }
      }

      // Final fallback to Default if nothing else works
      console.warn(`⚠️ [BrowserSessionManager] No profiles found with session data, falling back to Default`);
      return path.join(chromeDir, 'Default');

    } catch (error) {
      console.error(`❌ [BrowserSessionManager] Error detecting Chrome profile, using Default: ${error}`);
      return path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
    }
  }

  private getAutomationProfilePath(): string {
    // Dedicated automation profile path
    return path.join(os.homedir(), 'Library', 'Application Support', 'PlaywrightAutomation');
  }

  private getChromePath(): string {
    // Standard Chrome installation path on macOS
    const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

    if (!fs.existsSync(chromePath)) {
      throw new Error(`Chrome not found at ${chromePath}. Please install Google Chrome to use browser automation.`);
    }

    return chromePath;
  }

  private async createAutomationProfile(): Promise<string> {
    const automationPath = this.getAutomationProfilePath();
    if (!fs.existsSync(automationPath)) {
      fs.mkdirSync(automationPath, { recursive: true });
      console.log(`🔧 [BrowserSessionManager] Created automation profile: ${automationPath}`);
    }
    return automationPath;
  }

  generateUniqueSessionId(): string {
    return `session-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  private async isChromeRunning(): Promise<boolean> {
    try {
      const { stdout } = await execAsync('pgrep -f "Google Chrome"');
      return stdout.trim().length > 0;
    } catch (error) {
      return false; // pgrep returns non-zero exit code when no processes found
    }
  }

  // Port management for concurrent browser instances
  private static nextAvailablePort = BrowserSessionManager.REMOTE_DEBUG_PORT;
  private sessionPorts: Map<string, number> = new Map();

  private getNextDebuggingPort(): number {
    const port = BrowserSessionManager.nextAvailablePort;
    BrowserSessionManager.nextAvailablePort++;
    return port;
  }

  private getSessionProfilePath(sessionId: string, profileMode: 'existing' | 'dedicated' | 'isolated'): string {
    const sessionDir = path.join(os.tmpdir(), 'browser-sessions', sessionId);

    switch (profileMode) {
      case 'existing':
        // Full copy of user Chrome profile to session-specific directory
        return path.join(sessionDir, 'chrome-profile-full');
      case 'dedicated':
        // Create dedicated automation profile for this session
        return path.join(sessionDir, 'automation-profile');
      case 'isolated':
        // Temporary profile specific to this session
        return path.join(sessionDir, 'isolated-profile');
      default:
        return path.join(sessionDir, 'default-profile');
    }
  }

  private async prepareSessionProfile(sessionId: string, profileMode: 'existing' | 'dedicated' | 'isolated'): Promise<string> {
    const sessionProfilePath = this.getSessionProfilePath(sessionId, profileMode);

    // Ensure session profile directory exists
    await fs.promises.mkdir(sessionProfilePath, { recursive: true });

    if (profileMode === 'existing') {
      // Copy complete user Chrome profile for full functionality
      await this.copyFullProfileFiles(sessionId, sessionProfilePath);
    }

    return sessionProfilePath;
  }

  private async copyEssentialProfileFiles(sessionId: string, sessionProfilePath: string): Promise<void> {
    const userProfilePath = this.getChromeProfilePath();
    if (fs.existsSync(userProfilePath)) {
      console.log(`📂 [BrowserSessionManager] Copying essential Chrome profile files for session: ${sessionId}`);
      try {
        // Copy essential profile files for basic login/cookie functionality
        const essentialFiles = ['Cookies', 'Local State', 'Preferences', 'Login Data'];
        for (const file of essentialFiles) {
          const srcPath = path.join(userProfilePath, file);
          const destPath = path.join(sessionProfilePath, file);
          if (fs.existsSync(srcPath)) {
            await fs.promises.copyFile(srcPath, destPath);
          }
        }
        console.log(`✅ [BrowserSessionManager] Essential profile files copied successfully`);
      } catch (error) {
        console.warn(`⚠️ [BrowserSessionManager] Failed to copy essential profile files, using empty profile: ${error}`);
      }
    } else {
      console.warn(`⚠️ [BrowserSessionManager] User Chrome profile not found, using empty profile`);
    }
  }

  private async copyFullProfileFiles(sessionId: string, sessionProfilePath: string): Promise<void> {
    const userProfilePath = this.getChromeProfilePath();
    if (!fs.existsSync(userProfilePath)) {
      console.warn(`⚠️ [BrowserSessionManager] User Chrome profile not found, using empty profile`);
      return;
    }

    console.log(`🤖 [BrowserSessionManager] Creating automation-compatible profile for session: ${sessionId}`);

    try {
      // Create automation profile structure compatible with Playwright expectations
      // Create Default subdirectory that Playwright often expects
      const defaultSubDir = path.join(sessionProfilePath, 'Default');
      await fs.promises.mkdir(defaultSubDir, { recursive: true });

      // Essential authentication and session files for Google Auth and general browsing
      const profileItems = [
        // Critical Authentication & Session Data
        'Cookies', 'Login Data', 'Web Data', 'Login Data For Account',

        // Chrome Sync & Account Data (crucial for login persistence)
        'Sync Data', 'Sync Extension Settings', 'Sync File System',
        'Local State', 'Secure Preferences', 'Preferences',

        // Session & State Management
        'Current Session', 'Current Tabs', 'Last Session', 'Sessions',
        'Session Storage', 'Local Storage', 'IndexedDB',

        // Network & Security (essential for login sessions)
        'TransportSecurity', 'Certificate Revocation Lists',
        'Network Action Predictor', 'Network Persistent State',
        'Origin Bound Certs', 'Certificate Transparency',

        // History & Navigation State
        'History', 'History Provider Cache', 'History-journal',
        'Top Sites', 'Shortcuts', 'Visited Links', 'Favicons', 'Thumbnails',

        // Extensions & Plugin Data
        'Extensions', 'Extension Cookies', 'Extension State', 'Extension Rules',
        'Pepper Data', 'Plugin Data',

        // Bookmarks & UI State
        'Bookmarks', 'BookmarkEventTrace',

        // Additional Security & Session Data
        'Safe Browsing Cookies', 'Trust Tokens', 'Reporting and NEL',
        'shared_proto_db', 'optimization_guide_model_and_features_store',

        // Platform-specific session data
        'Platform Notifications', 'BudgetDatabase', 'Feature Engagement Tracker',
        'Media Cache'
      ];

      let copiedFiles = 0;
      let skippedFiles = 0;

      for (const item of profileItems) {
        const srcPath = path.join(userProfilePath, item);
        const destPath = path.join(sessionProfilePath, item);
        const defaultDestPath = path.join(defaultSubDir, item); // Also copy to Default subdirectory

        try {
          if (fs.existsSync(srcPath)) {
            // Check if Chrome has file locks on this item
            const isFileLocked = await this.isFileLocked(srcPath);
            if (isFileLocked) {
              console.log(`🔒 [BrowserSessionManager] File ${item} is locked by Chrome, waiting...`);
              // Wait a bit and retry
              await new Promise(resolve => setTimeout(resolve, 500));
            }

            const stat = await fs.promises.stat(srcPath);

            if (stat.isDirectory()) {
              // Copy directory to both locations for Playwright compatibility
              await this.copyDirectoryRecursively(srcPath, destPath);
              await this.copyDirectoryRecursively(srcPath, defaultDestPath);

              const verified = await this.verifyDirectoryCopy(srcPath, destPath);
              if (verified) {
                copiedFiles++;
                console.log(`✅ [BrowserSessionManager] Copied authentication directory: ${item}`);
              } else {
                console.warn(`⚠️ [BrowserSessionManager] Directory copy verification failed: ${item}`);
                skippedFiles++;
              }
            } else if (stat.isFile()) {
              // Copy file to both locations for Playwright compatibility
              await fs.promises.copyFile(srcPath, destPath);
              await fs.promises.copyFile(srcPath, defaultDestPath);

              const verified = await this.verifyFileCopy(srcPath, destPath);
              if (verified) {
                copiedFiles++;
                console.log(`✅ [BrowserSessionManager] Copied authentication file: ${item} (${(stat.size / 1024).toFixed(1)}KB)`);
              } else {
                console.warn(`⚠️ [BrowserSessionManager] File copy verification failed: ${item}`);
                // Retry once to both locations
                await fs.promises.copyFile(srcPath, destPath);
                await fs.promises.copyFile(srcPath, defaultDestPath);
                const retryVerified = await this.verifyFileCopy(srcPath, destPath);
                if (retryVerified) {
                  copiedFiles++;
                } else {
                  skippedFiles++;
                }
              }
            }
          } else {
            skippedFiles++;
          }
        } catch (error) {
          console.warn(`⚠️ [BrowserSessionManager] Failed to copy ${item}: ${error}`);
          skippedFiles++;
        }
      }

      console.log(`🤖 [BrowserSessionManager] Automation profile created: ${copiedFiles} authentication items copied, ${skippedFiles} items skipped`);
      console.log(`📍 [BrowserSessionManager] Profile locations:`);
      console.log(`   Main: ${sessionProfilePath}`);
      console.log(`   Default: ${defaultSubDir}`);
    } catch (error) {
      console.error(`❌ [BrowserSessionManager] Failed to copy full profile, falling back to essential files: ${error}`);
      // Fallback to essential files if full copy fails
      await this.copyEssentialProfileFiles(sessionId, sessionProfilePath);
    }
  }

  private async copyDirectoryRecursively(src: string, dest: string): Promise<void> {
    await fs.promises.mkdir(dest, { recursive: true });

    const entries = await fs.promises.readdir(src, { withFileTypes: true });

    for (const entry of entries) {
      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);

      if (entry.isDirectory()) {
        await this.copyDirectoryRecursively(srcPath, destPath);
      } else if (entry.isFile()) {
        await fs.promises.copyFile(srcPath, destPath);
      }
    }
  }

  private async isFileLocked(filePath: string): Promise<boolean> {
    try {
      // Try to open the file for writing to check if it's locked
      const fileHandle = await fs.promises.open(filePath, 'r+');
      await fileHandle.close();
      return false;
    } catch (error: any) {
      // If we get EBUSY, EACCES, or EPERM, the file is likely locked
      if (error.code === 'EBUSY' || error.code === 'EACCES' || error.code === 'EPERM') {
        return true;
      }
      return false;
    }
  }

  private async verifyFileCopy(srcPath: string, destPath: string): Promise<boolean> {
    try {
      const srcStats = await fs.promises.stat(srcPath);
      const destStats = await fs.promises.stat(destPath);

      // Verify file sizes match
      if (srcStats.size !== destStats.size) {
        return false;
      }

      // For small files, verify content matches
      if (srcStats.size < 10 * 1024 * 1024) { // 10MB threshold
        const srcContent = await fs.promises.readFile(srcPath);
        const destContent = await fs.promises.readFile(destPath);
        return srcContent.equals(destContent);
      }

      return true;
    } catch (error) {
      return false;
    }
  }

  private async verifyDirectoryCopy(srcPath: string, destPath: string): Promise<boolean> {
    try {
      const srcEntries = await fs.promises.readdir(srcPath);
      const destEntries = await fs.promises.readdir(destPath);

      // Basic verification - check if major files exist
      const criticalFiles = srcEntries.filter(entry =>
        !entry.startsWith('.') &&
        (entry.endsWith('.db') || entry.endsWith('.json') || entry.endsWith('.log'))
      );

      for (const file of criticalFiles) {
        if (!destEntries.includes(file)) {
          return false;
        }
      }

      return true;
    } catch (error) {
      return false;
    }
  }

  private async validateProfileSession(session: BrowserSession, sessionProfilePath: string): Promise<void> {
    console.log(`🔍 [BrowserSessionManager] Validating profile session for: ${session.sessionId}`);

    // Get the source profile path to compare what we copied from
    const sourceProfilePath = this.getChromeProfilePath();
    const sourceProfileName = path.basename(sourceProfilePath);
    console.log(`📂 [BrowserSessionManager] Source profile: ${sourceProfileName} (${sourceProfilePath})`);

    // Check critical profile files exist and have content
    const criticalFiles = ['Cookies', 'Login Data', 'Local State', 'Preferences'];
    const profileDiagnostics = {
      criticalFiles: 0,
      totalFiles: 0,
      sessionData: false,
      cookieData: false,
      sourceProfile: sourceProfileName,
      loginSessions: 0
    };

    for (const file of criticalFiles) {
      const filePath = path.join(sessionProfilePath, file);
      const sourceFilePath = path.join(sourceProfilePath, file);

      try {
        if (fs.existsSync(filePath)) {
          const stats = await fs.promises.stat(filePath);
          if (stats.size > 0) {
            profileDiagnostics.criticalFiles++;

            // For Login Data, check if it has substantial size (indicates saved logins)
            if (file === 'Login Data' && stats.size > 10000) {
              profileDiagnostics.loginSessions++;
              console.log(`🔐 [BrowserSessionManager] Login Data with saved sessions: ${file} (${Math.round(stats.size/1024)}KB)`);
            } else {
              console.log(`✅ [BrowserSessionManager] Critical file present: ${file} (${Math.round(stats.size/1024)}KB)`);
            }

            // Compare source vs copied file sizes to verify copy integrity
            if (fs.existsSync(sourceFilePath)) {
              const sourceStats = await fs.promises.stat(sourceFilePath);
              const sizeRatio = stats.size / sourceStats.size;
              if (sizeRatio < 0.9 || sizeRatio > 1.1) {
                console.warn(`⚠️ [BrowserSessionManager] Size mismatch for ${file}: source ${sourceStats.size} vs copied ${stats.size}`);
              } else {
                console.log(`✅ [BrowserSessionManager] Verified copy integrity: ${file} (${Math.round(sizeRatio*100)}% match)`);
              }
            }
          } else {
            console.warn(`⚠️ [BrowserSessionManager] Critical file is empty: ${file}`);
          }
        } else {
          console.warn(`⚠️ [BrowserSessionManager] Critical file missing: ${file}`);
        }
        profileDiagnostics.totalFiles++;
      } catch (error) {
        console.warn(`⚠️ [BrowserSessionManager] Error checking ${file}: ${error}`);
      }
    }

    // Check for session-specific data
    const sessionFiles = ['Current Session', 'Current Tabs', 'Sessions'];
    for (const file of sessionFiles) {
      const filePath = path.join(sessionProfilePath, file);
      if (fs.existsSync(filePath)) {
        const stats = await fs.promises.stat(filePath);
        if (stats.size > 0) {
          profileDiagnostics.sessionData = true;
          console.log(`✅ [BrowserSessionManager] Session data found: ${file} (${Math.round(stats.size/1024)}KB)`);
          break;
        }
      }
    }

    // Enhanced cookie data validation
    const cookiesPath = path.join(sessionProfilePath, 'Cookies');
    if (fs.existsSync(cookiesPath)) {
      const stats = await fs.promises.stat(cookiesPath);
      if (stats.size > 4096) { // More than just empty DB structure
        profileDiagnostics.cookieData = true;
        console.log(`✅ [BrowserSessionManager] Cookie data found: ${stats.size} bytes`);
      }
    }

    // Log comprehensive validation results
    console.log(`📊 [BrowserSessionManager] Profile validation results:`, {
      sessionId: session.sessionId,
      sourceProfile: profileDiagnostics.sourceProfile,
      criticalFiles: `${profileDiagnostics.criticalFiles}/${profileDiagnostics.totalFiles}`,
      hasSessionData: profileDiagnostics.sessionData,
      hasCookieData: profileDiagnostics.cookieData,
      hasLoginSessions: profileDiagnostics.loginSessions > 0,
      profilePath: sessionProfilePath
    });

    if (profileDiagnostics.criticalFiles < 2) {
      console.warn(`⚠️ [BrowserSessionManager] Profile validation warning: Only ${profileDiagnostics.criticalFiles} critical files found`);
    } else if (profileDiagnostics.cookieData && profileDiagnostics.loginSessions > 0) {
      console.log(`🎉 [BrowserSessionManager] Successfully validated profile with login sessions from ${profileDiagnostics.sourceProfile}`);
    } else {
      console.warn(`⚠️ [BrowserSessionManager] Profile has basic data but may lack login sessions`);
    }
  }

  async getOrCreateSession(sessionId: string = this.defaultSessionId, profileMode: 'existing' | 'dedicated' | 'isolated' = 'existing', headless: boolean = false, browserProfileId?: string): Promise<BrowserSession> {
    const existingSession = this.sessions.get(sessionId);
    if (existingSession) {
      return existingSession;
    }

    console.log(`🚀 [BrowserSessionManager] Creating new concurrent browser session: ${sessionId} with profile: ${profileMode}${browserProfileId ? ` using managed profile: ${browserProfileId}` : ''}`);

    // Always create a new independent browser instance for this session
    return await this.createConcurrentBrowserSession(sessionId, profileMode, headless, browserProfileId);
  }

  /**
   * Create a new concurrent browser session - each session gets its own independent browser process
   */
  private async createConcurrentBrowserSession(sessionId: string, profileMode: 'existing' | 'dedicated' | 'isolated', headless: boolean = false, browserProfileId?: string): Promise<BrowserSession> {
    // Validate Chrome installation
    try {
      const chromePath = this.getChromePath();
      console.log(`🔗 [BrowserSessionManager] Using Chrome at: ${chromePath}`);
    } catch (error) {
      console.error(`❌ [BrowserSessionManager] Chrome validation failed: ${error}`);
      throw error;
    }

    // Load browser profile settings if provided
    let browserProfile: BrowserProfile | null = null;
    if (browserProfileId && this.browserProfileService) {
      try {
        browserProfile = await this.browserProfileService.getProfile(browserProfileId);
        if (browserProfile) {
          console.log(`🎯 [BrowserSessionManager] Using managed browser profile: ${browserProfile.name} (${browserProfileId})`);
          await this.browserProfileService.markProfileAsUsed(browserProfileId);
        } else {
          console.warn(`⚠️ [BrowserSessionManager] Browser profile not found: ${browserProfileId}, using default settings`);
        }
      } catch (error) {
        console.warn(`⚠️ [BrowserSessionManager] Failed to load browser profile ${browserProfileId}: ${error}`);
      }
    }

    // Allocate unique debugging port for this session
    const debuggingPort = this.getNextDebuggingPort();
    this.sessionPorts.set(sessionId, debuggingPort);
    console.log(`🔢 [BrowserSessionManager] Allocated debugging port ${debuggingPort} for session: ${sessionId}`);

    // Prepare session-specific profile directory
    const sessionProfilePath = await this.prepareSessionProfile(sessionId, profileMode);
    console.log(`📂 [BrowserSessionManager] Session profile: ${sessionProfilePath}`);

    let browser: Browser | undefined;
    let context: BrowserContext;
    let page: Page;

    try {
      const chromePath = this.getChromePath();
      const commonArgs = [
        // Essential debugging for Playwright
        `--remote-debugging-port=${debuggingPort}`,
        // Hide automation indicators while preserving functionality
        '--disable-blink-features=AutomationControlled',
        // Session-preserving arguments - keep minimal set
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        // REMOVED session-breaking flags:
        // --no-first-run (can interfere with session initialization)
        // --no-default-browser-check (safe to remove)
        // --disable-features=TranslateUI,BlinkGenPropertyTrees (may break login flows)
        // --disable-ipc-flooding-protection (may affect communication)
        // --disable-default-apps (can break Google services integration)
        // --disable-extensions-file-access-check (may interfere with auth extensions)
      ];

      // Add security arguments from browser profile
      if (browserProfile && this.browserProfileService) {
        const securityArgs = this.browserProfileService.getSecurityArguments(browserProfile.id);
        commonArgs.push(...securityArgs);
        console.log(`🔒 [BrowserSessionManager] Applied security restrictions:`, securityArgs);
      }

      if (profileMode === 'existing' || profileMode === 'dedicated') {
        // Use persistent context with profile access
        console.log(`🔗 [BrowserSessionManager] Creating persistent context for session: ${sessionId} (mode: ${profileMode})`);

        // Create automation-compatible profile instead of using original Chrome profile directly
        // This avoids Chrome security restrictions on automation of main profile
        const contextPath = sessionProfilePath;
        console.log(`🎯 [BrowserSessionManager] Using automation profile path for context: ${contextPath}`);

        context = await chromium.launchPersistentContext(contextPath, {
          executablePath: chromePath,
          headless: headless,
          args: commonArgs,
          viewport: { width: 1280, height: 720 }
        });
        page = context.pages()[0] || await context.newPage();
      } else {
        // Isolated mode - regular browser launch with temporary context
        console.log(`🔗 [BrowserSessionManager] Creating isolated browser for session: ${sessionId}`);
        browser = await chromium.launch({
          executablePath: chromePath,
          headless: headless,
          args: commonArgs
        });
        context = await browser.newContext({
          viewport: { width: 1280, height: 720 }
        });
        page = await context.newPage();
      }

      // Create session object
      const session: BrowserSession = {
        browser,
        context,
        page,
        sessionId,
        profileMode,
        networkLogs: [],
        consoleLogs: [],
        videoRecording: {
          isRecording: false,
          recordingPath: undefined,
          startTime: undefined
        }
      };

      // Store session first so it's available in event listeners
      this.sessions.set(sessionId, session);

      // Set up network and console logging
      await this.setupNetworkLogging(session);
      await this.setupConsoleLogging(session);

      // Validate session and profile data
      if (profileMode === 'existing') {
        await this.validateProfileSession(session, sessionProfilePath);
      }

      console.log(`✅ [BrowserSessionManager] Concurrent browser session ready: ${sessionId} (mode: ${profileMode}, port: ${debuggingPort})`);
      return session;

    } catch (error) {
      console.error(`❌ [BrowserSessionManager] Failed to create concurrent browser session: ${error}`);
      // Clean up allocated port on failure
      this.sessionPorts.delete(sessionId);
      throw error;
    }
  }

  private async setupNetworkLogging(session: BrowserSession): Promise<void> {
    const { page, sessionId } = session;

    page.on('request', async (request) => {
      const currentSession = this.sessions.get(sessionId);
      if (!currentSession) return;

      // Generate unique ID for proper request/response matching
      const requestId = `req_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

      let requestBody = undefined;
      try {
        // Capture request body for ALL methods that may have bodies
        const method = request.method() || 'GET';
        // Include more HTTP methods to capture everything like Chrome DevTools
        if (['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD', 'CONNECT', 'TRACE'].includes(method)) {
          const postData = request.postData();
          if (postData) {
            requestBody = postData;
          }
        }
      } catch (error) {
        // Some requests may not have accessible post data
      }

      const logEntry: NetworkLogEntry = {
        id: requestId,
        timestamp: Date.now(),
        url: request.url(),
        method: request.method() || 'GET',
        requestHeaders: request.headers(),
        resourceType: request.resourceType(),
        requestBody
      };

      // Store request ID on the request for response matching
      (request as any).__logId = requestId;

      // Add to network logs with circular buffer management (preserve logs like Chrome DevTools)
      this.addNetworkLog(currentSession, logEntry);
    });

    page.on('response', async (response) => {
      const currentSession = this.sessions.get(sessionId);
      if (!currentSession) return;

      // Get the request ID from the request object for proper matching
      const request = response.request();
      const requestId = (request as any).__logId;

      let responseBody = undefined;
      try {
        // More comprehensive response body capture like Chrome DevTools
        const contentType = response.headers()['content-type'] || '';
        const contentLength = parseInt(response.headers()['content-length'] || '0');
        const contentEncoding = response.headers()['content-encoding'] || '';

        // Skip binary content types that are unlikely to contain searchable text
        const isBinary = contentType.includes('image/') ||
          contentType.includes('video/') ||
          contentType.includes('audio/') ||
          contentType.includes('application/pdf') ||
          contentType.includes('application/zip') ||
          contentType.includes('application/octet-stream');

        // Also skip very large responses to avoid memory issues
        const isTooBig = contentLength > 100 * 1024 * 1024; // 100MB limit

        if (!isBinary && !isTooBig) {
          try {
            // Try to get body as buffer first for better encoding handling
            try {
              const body = (await response.body()).toString('utf-8');

              if (body && body.length > 0) {
                responseBody = body;
              }
            } catch (bodyError) {
              // Fallback to text() method
              try {
                const body = await response.text();
                if (body && body.length > 0) {
                  responseBody = body;
                }
              } catch (textError) {
                responseBody = `[Unable to read response - ${contentType}, encoding: ${contentEncoding}, ${contentLength} bytes]`;
              }
            }
          } catch (innerError) {
            responseBody = `[Error reading response body: ${innerError}]`;
          }
        } else {
          // For binary content, still provide searchable metadata
          responseBody = `[Binary content - ${contentType}, encoding: ${contentEncoding}, ${response.headers()['content-length'] || 'unknown size'}]`;
        }

        // Find the corresponding request log entry using the unique request ID
        let matchedRequest = false;
        if (requestId) {
          const requestIndex = currentSession.networkLogs.findIndex(log => log.id === requestId);
          if (requestIndex !== -1) {
            // Successfully found the matching request - update it with response data
            currentSession.networkLogs[requestIndex].status = response.status();
            currentSession.networkLogs[requestIndex].responseHeaders = response.headers();
            currentSession.networkLogs[requestIndex].responseBody = responseBody;
            currentSession.networkLogs[requestIndex].size = response.headers()['content-length']
              ? parseInt(response.headers()['content-length']) : (responseBody ? responseBody.length : undefined);
            matchedRequest = true;
          } else {
            console.warn(`⚠️ [BrowserSessionManager] No matching request found for response ID: ${requestId} ${response.request().method()} ${response.url()}`);
          }
        }

        // Only create fallback entry if we couldn't match to existing request
        if (!matchedRequest) {
          const logEntry: NetworkLogEntry = {
            id: `resp_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
            timestamp: Date.now(),
            url: response.url(),
            method: response.request().method() || 'GET',
            status: response.status(),
            responseHeaders: response.headers(),
            resourceType: response.request().resourceType(),
            responseBody,
            requestBody: response.request().postData() || undefined, // Include request data for fallback entries
            requestHeaders: response.request().headers(), // Preserve request headers for searchability
            size: response.headers()['content-length']
              ? parseInt(response.headers()['content-length']) : (responseBody ? responseBody.length : undefined),
          };
          this.addNetworkLog(currentSession, logEntry);
        }
      } catch (error) {
        console.error(`❌ [BrowserSessionManager] Error processing response: ${error}`);
      }
    });
  }

  private async setupConsoleLogging(session: BrowserSession): Promise<void> {
    const { page, sessionId } = session;

    page.on('console', (msg) => {
      const currentSession = this.sessions.get(sessionId);
      if (!currentSession) return;

      const logEntry: ConsoleLogEntry = {
        timestamp: Date.now(),
        type: msg.type(),
        text: msg.text(),
        location: msg.location()?.url || undefined,
        args: msg.args().map(arg => arg.toString())
      };

      // Debug logging to see what console messages are being captured
      console.log(`📋 [ConsoleCapture] [${msg.type().toUpperCase()}] ${msg.text()}`);

      this.addConsoleLog(currentSession, logEntry);
    });

    page.on('pageerror', (error) => {
      const currentSession = this.sessions.get(sessionId);
      if (!currentSession) return;

      const logEntry: ConsoleLogEntry = {
        timestamp: Date.now(),
        type: 'error',
        text: error.message,
        location: error.stack?.split('\n')[1] || undefined,
        args: [error.stack || '']
      };
      this.addConsoleLog(currentSession, logEntry);
    });
  }

  getSession(sessionId: string = this.defaultSessionId): BrowserSession | undefined {
    return this.sessions.get(sessionId);
  }

  async closeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      try {
        // Close browser/context
        if (session.browser) {
          await session.browser.close();
        } else {
          await session.context.close();
        }

        // Clean up session resources
        this.sessions.delete(sessionId);
        this.sessionPorts.delete(sessionId);

        // Clean up session profile directory
        const sessionDir = path.join(os.tmpdir(), 'browser-sessions', sessionId);
        if (fs.existsSync(sessionDir)) {
          try {
            await fs.promises.rm(sessionDir, { recursive: true, force: true });
            console.log(`🗑️ [BrowserSessionManager] Cleaned up session profile: ${sessionDir}`);
          } catch (error) {
            console.warn(`⚠️ [BrowserSessionManager] Failed to clean up session profile: ${error}`);
          }
        }

        console.log(`🔄 [BrowserSessionManager] Closed concurrent session: ${sessionId}`);
      } catch (error) {
        console.warn(`⚠️ [BrowserSessionManager] Error closing session ${sessionId}: ${error}`);
      }
    }
  }

  async closeAllSessions(): Promise<void> {
    const sessionIds = Array.from(this.sessions.keys());
    await Promise.all(sessionIds.map(id => this.closeSession(id)));

    // Reset port counter for clean slate
    BrowserSessionManager.nextAvailablePort = BrowserSessionManager.REMOTE_DEBUG_PORT;
    console.log(`🔄 [BrowserSessionManager] All concurrent sessions closed, port counter reset`);
  }
}