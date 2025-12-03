/**
 * OSABrowserProvider - AppleScript-based browser automation (macOS only)
 *
 * This provider implements IBrowserProvider using native macOS AppleScript
 * to control browsers like Chrome and Safari. It's used for "no-sandbox"
 * profiles on macOS where the user wants to use their existing browser
 * with their logged-in sessions.
 *
 * Benefits:
 * - Uses user's existing browser profile (no isolation)
 * - Lightweight, no Playwright dependency
 * - Works with already logged-in sessions
 *
 * Limitations:
 * - macOS only
 * - No network logging (would need proxy)
 * - Chrome requires "Allow JavaScript from Apple Events" enabled
 * - Less reliable than Playwright for complex interactions
 */

import { exec } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import { container, singleton } from 'tsyringe';
import { PathManager } from '../../utils/path-manager';
import type { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import type { StreamStateRepository } from '../live-stream/stream-state-repository';
import {
  IBrowserProvider,
  BrowserProviderCapabilities,
  BrowserProviderNavigationResult,
  BrowserProviderClickResult,
  BrowserProviderTypeResult,
  BrowserProviderScrollResult,
  BrowserProviderScreenshotResult,
  BrowserProviderJavaScriptResult,
  BrowserProviderPageInfo,
  BrowserProviderConsoleLogEntry,
  BrowserProviderNetworkLogEntry,
  BrowserProviderSessionInfo,
  BrowserProviderNavigateOptions,
  BrowserProviderClickOptions,
  BrowserProviderTypeOptions,
  BrowserProviderScrollOptions,
  BrowserProviderScreenshotOptions,
} from './browser-provider-interface';

const execAsync = promisify(exec);

type OSABrowserType = 'chrome' | 'safari' | 'firefox' | 'edge';

interface OSASession {
  sessionId: string;
  browserId: string;
  agentId: string;
  browserType: OSABrowserType;
  windowId?: number; // AppleScript window ID for controlling the window via AppleScript
  electronWindowId?: string; // Electron desktopCapturer window ID (format: "window:12345:0") for capture
  jsAccessVerified: boolean; // Track if Chrome JS access has been verified/enabled
  netLogPath?: string; // Path to Chrome network log file (if net-log capture is enabled)
  createdAt: Date;
  lastActivity: number;
  currentUrl?: string;
  currentTitle?: string;
  consoleLogs: BrowserProviderConsoleLogEntry[];
  userActions: Array<{ timestamp: number; action: string; value?: string; url?: string }>;
  networkLogs: BrowserProviderNetworkLogEntry[]; // Parsed network logs from Chrome net-log
  // Live stream state
  liveStream?: {
    streamId: string;
    intervalId: NodeJS.Timeout;
  };
}

interface VisualFrame {
  type: 'visual';
  path: string;
  timestamp: number;
}

/**
 * AppleScript command generators for each browser
 */
interface BrowserAppleScriptCommands {
  createWindow: (url: string) => string;
  navigateTo: (url: string, windowId?: number) => string;
  getUrl: (windowId?: number) => string;
  getTitle: (windowId?: number) => string;
  executeJs: (code: string, windowId?: number) => string;
  activate: () => string;
  isLoading: (windowId?: number) => string;
  closeWindow: (windowId: number) => string;
  enableJsAccess?: () => string;
}

const BROWSER_COMMANDS: Record<OSABrowserType, BrowserAppleScriptCommands> = {
  chrome: {
    createWindow: (url: string) =>
      `tell application "Google Chrome"
        activate
        set newWindow to make new window
        set URL of active tab of newWindow to "${url}"
        return id of newWindow
      end tell`,
    navigateTo: (url: string, windowId?: number) =>
      windowId
        ? `tell application "Google Chrome"
            set theWindow to first window whose id is ${windowId}
            set URL of active tab of theWindow to "${url}"
          end tell`
        : `tell application "Google Chrome" to set URL of active tab of front window to "${url}"`,
    getUrl: (windowId?: number) =>
      windowId
        ? `tell application "Google Chrome"
            set theWindow to first window whose id is ${windowId}
            return URL of active tab of theWindow
          end tell`
        : `tell application "Google Chrome" to get URL of active tab of front window`,
    getTitle: (windowId?: number) =>
      windowId
        ? `tell application "Google Chrome"
            set theWindow to first window whose id is ${windowId}
            return title of active tab of theWindow
          end tell`
        : `tell application "Google Chrome" to get title of active tab of front window`,
    executeJs: (code: string, windowId?: number) =>
      windowId
        ? `tell application "Google Chrome"
            set theWindow to first window whose id is ${windowId}
            tell active tab of theWindow to execute javascript "${code.replace(/"/g, '\\"')}"
          end tell`
        : `tell application "Google Chrome" to execute front window's active tab javascript "${code.replace(/"/g, '\\"')}"`,
    activate: () => `tell application "Google Chrome" to activate`,
    isLoading: (windowId?: number) =>
      windowId
        ? `tell application "Google Chrome"
            set theWindow to first window whose id is ${windowId}
            return loading of active tab of theWindow
          end tell`
        : `tell application "Google Chrome" to get loading of active tab of front window`,
    closeWindow: (windowId: number) =>
      `tell application "Google Chrome"
        set theWindow to first window whose id is ${windowId}
        close theWindow
      end tell`,
    enableJsAccess: () =>
      `tell application "System Events"
        tell process "Google Chrome"
          click menu item "Developer" of menu "View" of menu bar 1
          delay 0.3
          click menu item "Allow JavaScript from Apple Events" of menu "Developer" of menu item "Developer" of menu "View" of menu bar 1
        end tell
      end tell`,
  },
  safari: {
    createWindow: (url: string) =>
      `tell application "Safari"
        activate
        make new document with properties {URL:"${url}"}
        return id of front window
      end tell`,
    navigateTo: (url: string, windowId?: number) =>
      windowId
        ? `tell application "Safari"
            set theWindow to first window whose id is ${windowId}
            set URL of current tab of theWindow to "${url}"
          end tell`
        : `tell application "Safari" to set URL of current tab of front window to "${url}"`,
    getUrl: (windowId?: number) =>
      windowId
        ? `tell application "Safari"
            set theWindow to first window whose id is ${windowId}
            return URL of current tab of theWindow
          end tell`
        : `tell application "Safari" to get URL of current tab of front window`,
    getTitle: (windowId?: number) =>
      windowId
        ? `tell application "Safari"
            set theWindow to first window whose id is ${windowId}
            return name of current tab of theWindow
          end tell`
        : `tell application "Safari" to get name of current tab of front window`,
    executeJs: (code: string, windowId?: number) =>
      windowId
        ? `tell application "Safari"
            set theWindow to first window whose id is ${windowId}
            do JavaScript "${code.replace(/"/g, '\\"')}" in current tab of theWindow
          end tell`
        : `tell application "Safari" to do JavaScript "${code.replace(/"/g, '\\"')}" in current tab of front window`,
    activate: () => `tell application "Safari" to activate`,
    isLoading: (windowId?: number) =>
      windowId
        ? `tell application "Safari"
            set theWindow to first window whose id is ${windowId}
            do JavaScript "document.readyState !== 'complete'" in current tab of theWindow
          end tell`
        : `tell application "Safari" to do JavaScript "document.readyState !== 'complete'" in current tab of front window`,
    closeWindow: (windowId: number) =>
      `tell application "Safari"
        set theWindow to first window whose id is ${windowId}
        close theWindow
      end tell`,
  },
  firefox: {
    createWindow: (url: string) =>
      `tell application "Firefox"
        activate
        open location "${url}"
        delay 1
        return 0
      end tell`,
    navigateTo: (url: string, _windowId?: number) =>
      `tell application "Firefox" to open location "${url}"`,
    getUrl: (_windowId?: number) =>
      `tell application "System Events" to tell process "Firefox" to get value of attribute "AXTitle" of front window`,
    getTitle: (_windowId?: number) =>
      `tell application "System Events" to tell process "Firefox" to get value of attribute "AXTitle" of front window`,
    executeJs: (_code: string, _windowId?: number) =>
      `return "Firefox does not support JavaScript execution via AppleScript"`,
    activate: () => `tell application "Firefox" to activate`,
    isLoading: (_windowId?: number) => `return false`,
    closeWindow: (_windowId: number) => `tell application "Firefox" to close front window`,
  },
  edge: {
    createWindow: (url: string) =>
      `tell application "Microsoft Edge"
        activate
        set newWindow to make new window
        set URL of active tab of newWindow to "${url}"
        return id of newWindow
      end tell`,
    navigateTo: (url: string, windowId?: number) =>
      windowId
        ? `tell application "Microsoft Edge"
            set theWindow to first window whose id is ${windowId}
            set URL of active tab of theWindow to "${url}"
          end tell`
        : `tell application "Microsoft Edge" to set URL of active tab of front window to "${url}"`,
    getUrl: (windowId?: number) =>
      windowId
        ? `tell application "Microsoft Edge"
            set theWindow to first window whose id is ${windowId}
            return URL of active tab of theWindow
          end tell`
        : `tell application "Microsoft Edge" to get URL of active tab of front window`,
    getTitle: (windowId?: number) =>
      windowId
        ? `tell application "Microsoft Edge"
            set theWindow to first window whose id is ${windowId}
            return title of active tab of theWindow
          end tell`
        : `tell application "Microsoft Edge" to get title of active tab of front window`,
    executeJs: (code: string, windowId?: number) =>
      windowId
        ? `tell application "Microsoft Edge"
            set theWindow to first window whose id is ${windowId}
            tell active tab of theWindow to execute javascript "${code.replace(/"/g, '\\"')}"
          end tell`
        : `tell application "Microsoft Edge" to execute front window's active tab javascript "${code.replace(/"/g, '\\"')}"`,
    activate: () => `tell application "Microsoft Edge" to activate`,
    isLoading: (windowId?: number) =>
      windowId
        ? `tell application "Microsoft Edge"
            set theWindow to first window whose id is ${windowId}
            return loading of active tab of theWindow
          end tell`
        : `tell application "Microsoft Edge" to get loading of active tab of front window`,
    closeWindow: (windowId: number) =>
      `tell application "Microsoft Edge"
        set theWindow to first window whose id is ${windowId}
        close theWindow
      end tell`,
  },
};

const BROWSER_APP_NAMES: Record<OSABrowserType, string> = {
  chrome: 'Google Chrome',
  safari: 'Safari',
  firefox: 'Firefox',
  edge: 'Microsoft Edge',
};

@singleton()
export class OSABrowserProvider implements IBrowserProvider {
  private sessions: Map<string, OSASession> = new Map();
  private sessionAliases: Map<string, string> = new Map();

  constructor() {
    if (process.platform === 'darwin') {
      console.log('🍎 [OSABrowserProvider] Initialized for macOS');
    } else {
      console.warn('⚠️ [OSABrowserProvider] OSA browser only available on macOS');
    }
  }

  getCapabilities(): BrowserProviderCapabilities {
    return {
      networkLogging: true, // Available via Chrome --log-net-log flag
      consoleLogging: true, // Via injected script
      tracing: false,
      liveStreaming: true, // Enabled via periodic screenshot capture
      multipleTabs: true,
      cookiesManagement: false, // Not easily available
      headless: false,
      providerType: 'osa',
    };
  }

  /**
   * Execute an AppleScript command
   */
  private async runAppleScript(script: string, timeoutMs: number = 10000): Promise<string> {
    if (process.platform !== 'darwin') {
      throw new Error('OSA browser is only available on macOS');
    }

    try {
      const { stdout, stderr } = await execAsync(
        `osascript -e '${script.replace(/'/g, "'\"'\"'")}'`,
        { timeout: timeoutMs }
      );
      if (stderr && stderr.trim().length > 0) {
        console.warn(`⚠️ [OSABrowserProvider] AppleScript stderr: ${stderr}`);
      }
      return stdout.trim();
    } catch (error: any) {
      const errorMessage = error.stderr || error.message || String(error);
      console.error(`❌ [OSABrowserProvider] AppleScript error: ${errorMessage}`);
      throw new Error(`AppleScript execution failed: ${errorMessage}`);
    }
  }

  /**
   * Check if a browser is running
   */
  private async isBrowserRunning(browserType: OSABrowserType): Promise<boolean> {
    try {
      const appName = BROWSER_APP_NAMES[browserType];
      const result = await this.runAppleScript(
        `tell application "System Events" to (name of processes) contains "${appName}"`
      );
      return result.toLowerCase() === 'true';
    } catch {
      return false;
    }
  }

  /**
   * Ensure browser is running
   */
  private async ensureBrowserRunning(browserType: OSABrowserType): Promise<void> {
    const isRunning = await this.isBrowserRunning(browserType);
    if (!isRunning) {
      const appName = BROWSER_APP_NAMES[browserType];
      await this.runAppleScript(`tell application "${appName}" to activate`);
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }

  /**
   * Wait for page load
   */
  private async waitForPageLoad(
    browserType: OSABrowserType,
    timeoutMs: number = 30000,
    windowId?: number
  ): Promise<void> {
    const commands = BROWSER_COMMANDS[browserType];
    const startTime = Date.now();

    while (Date.now() - startTime < timeoutMs) {
      try {
        const loading = await this.runAppleScript(commands.isLoading(windowId));
        if (loading.toLowerCase() === 'false') {
          return;
        }
      } catch {
        // Ignore errors during loading check
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }

  /**
   * Get or create a session (without window - use navigate to create with window)
   */
  private getSession(sessionId: string): OSASession | undefined {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.lastActivity = Date.now();
    }
    return session;
  }

  /**
   * Get Electron window ID for a browser window by bundle ID and title
   * This resolves the mismatch between AppleScript window IDs and Electron window IDs
   */
  private async getElectronWindowId(bundleId: string, titleHint?: string): Promise<string | null> {
    try {
      const { enumerateWindows } = await import('./window-enumerator');
      const windows = await enumerateWindows();

      // Filter by bundle ID
      const matchingWindows = windows.filter(w => w.bundleId === bundleId);

      if (matchingWindows.length === 0) {
        return null;
      }

      // If we have a title hint, try to match by title
      if (titleHint) {
        const titleMatch = matchingWindows.find(
          w => w.title && w.title.toLowerCase().includes(titleHint.toLowerCase())
        );
        if (titleMatch) {
          return titleMatch.id;
        }
      }

      // Otherwise, return the most recent window (highest ID number)
      // Window IDs are typically sequential, so the newest window has the highest ID
      const newest = matchingWindows.sort((a, b) => {
        const aNum = parseInt(a.id.split(':')[1]) || 0;
        const bNum = parseInt(b.id.split(':')[1]) || 0;
        return bNum - aNum;
      })[0];

      return newest.id;
    } catch (error) {
      console.warn('⚠️ [OSABrowserProvider] Failed to get Electron window ID:', error);
      return null;
    }
  }

  /**
   * Create a new session with a dedicated browser window
   */
  private async createSessionWithWindow(
    sessionId: string,
    url: string,
    browserType: OSABrowserType = 'chrome'
  ): Promise<{ session: OSASession; windowId: number }> {
    // Ensure browser is running
    await this.ensureBrowserRunning(browserType);

    const commands = BROWSER_COMMANDS[browserType];

    // Create a new window and get its AppleScript ID
    const windowIdStr = await this.runAppleScript(commands.createWindow(url));
    const windowId = parseInt(windowIdStr, 10);

    if (isNaN(windowId)) {
      throw new Error(
        `Failed to create browser window: received invalid window ID "${windowIdStr}"`
      );
    }

    console.log(`🍎 [OSABrowserProvider] Created new ${browserType} window with ID ${windowId}`);

    // Get the Electron window ID for capture purposes
    const bundleId = this.getBrowserBundleId(browserType);
    const electronWindowId = await this.getElectronWindowId(bundleId, url);

    console.log(
      `🍎 [OSABrowserProvider] Electron window ID for capture: ${electronWindowId || 'not found'}`
    );

    // Create new session
    const session: OSASession = {
      sessionId,
      browserId: `osa-${Date.now()}`,
      agentId: 'unknown',
      browserType,
      windowId, // AppleScript ID for control
      electronWindowId: electronWindowId || undefined, // Electron ID for capture
      jsAccessVerified: false,
      createdAt: new Date(),
      lastActivity: Date.now(),
      consoleLogs: [],
      userActions: [],
      networkLogs: [],
    };

    this.sessions.set(sessionId, session);
    console.log(
      `🍎 [OSABrowserProvider] Created session ${sessionId} with window ${windowId} for ${browserType}`
    );

    return { session, windowId };
  }

  async navigate(
    sessionId: string,
    url: string,
    options?: BrowserProviderNavigateOptions
  ): Promise<BrowserProviderNavigationResult> {
    try {
      const browserType = (options?.browserType as OSABrowserType) || 'chrome';
      const commands = BROWSER_COMMANDS[browserType];

      // Check if session already exists
      let session = this.getSession(sessionId);
      let windowId: number | undefined;

      if (session && session.windowId) {
        // Existing session - navigate in the existing window
        windowId = session.windowId;
        console.log(`🍎 [OSABrowserProvider] Navigating in existing window ${windowId}`);

        // Activate browser and navigate
        await this.runAppleScript(commands.activate());
        await new Promise(resolve => setTimeout(resolve, 300));
        await this.runAppleScript(commands.navigateTo(url, windowId));
      } else {
        // New session - create a new window
        const result = await this.createSessionWithWindow(sessionId, url, browserType);
        session = result.session;
        windowId = result.windowId;

        // Set agentId from options if provided
        if (options?.agentId) {
          session.agentId = options.agentId;
        }
      }

      // Wait for page to load
      await this.waitForPageLoad(browserType, options?.timeoutMs || 30000, windowId);

      // Get page info using window ID
      const currentUrl = await this.runAppleScript(commands.getUrl(windowId));
      const title = await this.runAppleScript(commands.getTitle(windowId));

      // Update session
      session.currentUrl = currentUrl;
      session.currentTitle = title;
      session.lastActivity = Date.now();
      session.userActions.push({
        timestamp: Date.now(),
        action: 'navigate',
        value: url,
        url: currentUrl,
      });

      // Start live stream if not already running and agentId is available
      if (!session.liveStream && session.agentId && session.agentId !== 'unknown') {
        void this.startLiveStream(session).catch(error => {
          console.warn('⚠️ [OSABrowserProvider] Failed to start live stream:', error);
        });
      }

      return {
        success: true,
        url: currentUrl,
        title,
        windowId,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`❌ [OSABrowserProvider] Navigate failed: ${errorMessage}`);
      return {
        success: false,
        url,
        title: '',
        error: errorMessage,
      };
    }
  }

  /**
   * Navigate with network logging enabled.
   *
   * This method will QUIT Chrome entirely and relaunch it with --log-net-log
   * to capture all network traffic. Only use this when the user has explicitly
   * approved closing their Chrome session.
   */
  async navigateWithNetworkLogs(
    sessionId: string,
    url: string
  ): Promise<BrowserProviderNavigationResult> {
    const browserType: OSABrowserType = 'chrome';

    console.log(`📡 [OSABrowserProvider] Starting navigation with network logging for: ${url}`);

    // Setup net-log path
    const userDataPath = PathManager.getUserDataPath();
    const netLogDir = path.join(userDataPath, 'agents', 'osa-sessions', sessionId, 'browser');
    let netLogPath: string;
    try {
      fs.mkdirSync(netLogDir, { recursive: true });
      netLogPath = path.join(netLogDir, 'network.json');
      console.log(`📡 [OSABrowserProvider] Network log will be saved to: ${netLogPath}`);
    } catch (err) {
      const errorMessage = `Failed to create net-log directory: ${err}`;
      console.error(`❌ [OSABrowserProvider] ${errorMessage}`);
      return {
        success: false,
        url,
        title: '',
        error: errorMessage,
      };
    }

    try {
      // Step 1: Quit Chrome if it's running (required for --log-net-log to work)
      const isRunning = await this.isBrowserRunning('chrome');
      if (isRunning) {
        console.log(`📡 [OSABrowserProvider] Quitting Chrome to enable network logging...`);
        await this.runAppleScript(`tell application "Google Chrome" to quit`);
        // Wait for Chrome to fully quit
        await new Promise(resolve => setTimeout(resolve, 1500));
      }

      // Step 2: Launch Chrome with net-log args
      console.log(`📡 [OSABrowserProvider] Launching Chrome with net-log capture...`);
      await execAsync(
        `open -a "Google Chrome" "${url}" --args --log-net-log="${netLogPath}" --net-log-capture-mode=Everything`
      );
      // Wait for Chrome to start and begin loading
      await new Promise(resolve => setTimeout(resolve, 2500));

      // Step 3: Get the window ID
      let windowId: number;
      try {
        const windowIdStr = await this.runAppleScript(
          `tell application "Google Chrome" to return id of front window`
        );
        windowId = parseInt(windowIdStr, 10);
        if (isNaN(windowId)) {
          throw new Error(`Invalid window ID: ${windowIdStr}`);
        }
      } catch (err) {
        const errorMessage = `Failed to get Chrome window ID: ${err}`;
        console.error(`❌ [OSABrowserProvider] ${errorMessage}`);
        return {
          success: false,
          url,
          title: '',
          error: errorMessage,
        };
      }

      console.log(`📡 [OSABrowserProvider] Chrome launched with net-log, window ID: ${windowId}`);

      // Step 4: Wait for page to load
      await this.waitForPageLoad(browserType, 30000, windowId);

      // Step 5: Get page info
      const commands = BROWSER_COMMANDS[browserType];
      const currentUrl = await this.runAppleScript(commands.getUrl(windowId));
      const title = await this.runAppleScript(commands.getTitle(windowId));

      // Step 6: Create session
      const session: OSASession = {
        sessionId,
        browserId: `osa-netlog-${Date.now()}`,
        agentId: 'unknown',
        browserType,
        windowId,
        jsAccessVerified: false,
        netLogPath,
        createdAt: new Date(),
        lastActivity: Date.now(),
        consoleLogs: [],
        userActions: [
          {
            timestamp: Date.now(),
            action: 'navigate_with_network_logs',
            value: url,
            url: currentUrl,
          },
        ],
        networkLogs: [],
      };

      this.sessions.set(sessionId, session);
      console.log(
        `📡 [OSABrowserProvider] Created net-log session ${sessionId} with window ${windowId}`
      );

      return {
        success: true,
        url: currentUrl,
        title,
        windowId,
        netLogPath,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`❌ [OSABrowserProvider] Navigate with network logs failed: ${errorMessage}`);
      return {
        success: false,
        url,
        title: '',
        error: errorMessage,
      };
    }
  }

  async click(
    sessionId: string,
    x: number,
    y: number,
    options?: BrowserProviderClickOptions
  ): Promise<BrowserProviderClickResult> {
    try {
      const session = this.sessions.get(sessionId);
      if (session) {
        session.lastActivity = Date.now();
        session.userActions.push({
          timestamp: Date.now(),
          action: `click_${options?.clickType || 'left'}`,
          value: `${x},${y}`,
        });
      }

      // Use Swift/CoreGraphics for clicking
      const clickType = options?.clickType || 'left';
      const script = this.buildClickScript(x, y, clickType);
      await this.runSwiftScript(script);

      return {
        success: true,
        clickedAt: { x, y },
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private buildClickScript(x: number, y: number, clickType: string): string {
    const isRight = clickType === 'right';
    const clickCount = clickType === 'double' ? 2 : 1;
    const mouseDownType = isRight ? '.rightMouseDown' : '.leftMouseDown';
    const mouseUpType = isRight ? '.rightMouseUp' : '.leftMouseUp';
    const buttonType = isRight ? '.right' : '.left';

    return `
import Cocoa

let point = CGPoint(x: ${x}, y: ${y})

// Move cursor
CGWarpMouseCursorPosition(point)
usleep(50000)

// Create and post mouse events
for _ in 1...${clickCount} {
  if let mouseDown = CGEvent(mouseEventSource: nil, mouseType: ${mouseDownType}, mouseCursorPosition: point, mouseButton: ${buttonType}) {
    mouseDown.post(tap: .cghidEventTap)
  }
  usleep(50000)
  if let mouseUp = CGEvent(mouseEventSource: nil, mouseType: ${mouseUpType}, mouseCursorPosition: point, mouseButton: ${buttonType}) {
    mouseUp.post(tap: .cghidEventTap)
  }
  ${clickType === 'double' ? 'usleep(100000)' : ''}
}
`;
  }

  private async runSwiftScript(script: string, timeoutMs: number = 5000): Promise<string> {
    const tempFile = `/tmp/osa-browser-script-${Date.now()}.swift`;
    try {
      fs.writeFileSync(tempFile, script);
      const { stdout } = await execAsync(`swift ${tempFile}`, { timeout: timeoutMs });
      return stdout.trim();
    } finally {
      try {
        fs.unlinkSync(tempFile);
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  async type(
    sessionId: string,
    text: string,
    options?: BrowserProviderTypeOptions
  ): Promise<BrowserProviderTypeResult> {
    try {
      const session = this.sessions.get(sessionId);
      if (session) {
        session.lastActivity = Date.now();
        session.userActions.push({
          timestamp: Date.now(),
          action: 'type',
          value: text.substring(0, 50),
        });
      }

      // Clear existing text if requested
      if (options?.clearBeforeType) {
        await this.runAppleScript(
          `tell application "System Events" to keystroke "a" using command down`
        );
        await new Promise(resolve => setTimeout(resolve, 50));
      }

      // Type with optional delay
      const escapedText = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      await this.runAppleScript(`tell application "System Events" to keystroke "${escapedText}"`);

      // Press enter if requested
      if (options?.pressEnter) {
        await this.runAppleScript(`tell application "System Events" to key code 36`);
      }

      return {
        success: true,
        typedText: text,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async scroll(
    sessionId: string,
    deltaX: number,
    deltaY: number,
    _options?: BrowserProviderScrollOptions
  ): Promise<BrowserProviderScrollResult> {
    try {
      const session = this.sessions.get(sessionId);
      if (session) {
        session.lastActivity = Date.now();
        session.userActions.push({
          timestamp: Date.now(),
          action: 'scroll',
          value: `${deltaX},${deltaY}`,
        });
      }

      // Use arrow keys to scroll
      if (deltaY !== 0) {
        const keyCode = deltaY > 0 ? 125 : 126; // down : up
        const scrollSteps = Math.ceil(Math.abs(deltaY) / 100);
        for (let i = 0; i < scrollSteps; i++) {
          await this.runAppleScript(`tell application "System Events" to key code ${keyCode}`);
        }
      }
      if (deltaX !== 0) {
        const keyCode = deltaX > 0 ? 124 : 123; // right : left
        const scrollSteps = Math.ceil(Math.abs(deltaX) / 100);
        for (let i = 0; i < scrollSteps; i++) {
          await this.runAppleScript(`tell application "System Events" to key code ${keyCode}`);
        }
      }

      return {
        success: true,
        scrolledBy: { deltaX, deltaY },
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async screenshot(
    sessionId: string,
    savePath: string,
    options?: BrowserProviderScreenshotOptions
  ): Promise<BrowserProviderScreenshotResult> {
    try {
      const session = this.sessions.get(sessionId);
      if (!session) {
        return {
          success: false,
          error: `Session ${sessionId} not found`,
        };
      }

      // Use session's window ID if available, otherwise get front window
      let windowId: string;
      if (session.windowId) {
        windowId = String(session.windowId);
      } else {
        const appName = BROWSER_APP_NAMES[session.browserType];
        windowId = await this.runAppleScript(
          `tell application "${appName}" to get id of front window`
        );
      }

      // Use screencapture command
      const format = options?.format || 'png';
      const actualPath = savePath.endsWith(`.${format}`) ? savePath : `${savePath}.${format}`;

      // Ensure directory exists
      const dir = path.dirname(actualPath);
      fs.mkdirSync(dir, { recursive: true });

      await execAsync(`screencapture -l ${windowId} -o "${actualPath}"`);

      session.lastActivity = Date.now();

      return {
        success: true,
        screenshotPath: actualPath,
        format,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async executeJavaScript(
    sessionId: string,
    code: string
  ): Promise<BrowserProviderJavaScriptResult> {
    try {
      const session = this.sessions.get(sessionId);
      if (!session) {
        return {
          success: false,
          error: `Session ${sessionId} not found`,
        };
      }

      const commands = BROWSER_COMMANDS[session.browserType];

      // Auto-enable Chrome JS access on first execution
      if (session.browserType === 'chrome' && !session.jsAccessVerified) {
        await this.ensureChromeJavaScriptAccessForSession(session);
      }

      const result = await this.runAppleScript(commands.executeJs(code, session.windowId));

      session.lastActivity = Date.now();
      session.userActions.push({
        timestamp: Date.now(),
        action: 'execute_javascript',
        value: code.substring(0, 100),
      });

      return {
        success: true,
        returnValue: result,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      // Check if it's a "JS not enabled" error for Chrome
      if (errorMessage.includes('JavaScript through AppleScript is turned off')) {
        // Try to auto-enable and retry once
        const session = this.sessions.get(sessionId);
        if (session && session.browserType === 'chrome' && !session.jsAccessVerified) {
          try {
            console.log('🍎 [OSABrowserProvider] Attempting to auto-enable Chrome JS access...');
            const enabled = await this.enableChromeJavaScriptAccess();
            if (enabled) {
              session.jsAccessVerified = true;
              // Retry the JS execution
              const commands = BROWSER_COMMANDS[session.browserType];
              const result = await this.runAppleScript(commands.executeJs(code, session.windowId));
              return {
                success: true,
                returnValue: result,
              };
            }
          } catch (enableError) {
            console.error(
              '❌ [OSABrowserProvider] Failed to auto-enable Chrome JS access:',
              enableError
            );
          }
        }

        return {
          success: false,
          error:
            'JavaScript from Apple Events is not enabled in Chrome. Go to View > Developer > Allow JavaScript from Apple Events to enable it.',
        };
      }

      return {
        success: false,
        error: errorMessage,
      };
    }
  }

  /**
   * Ensure Chrome JavaScript access is enabled for a session
   */
  private async ensureChromeJavaScriptAccessForSession(session: OSASession): Promise<void> {
    if (session.jsAccessVerified) return;

    try {
      // Test if JS access works by running a simple script
      const commands = BROWSER_COMMANDS.chrome;
      await this.runAppleScript(commands.executeJs('1+1', session.windowId));
      session.jsAccessVerified = true;
      console.log('🍎 [OSABrowserProvider] Chrome JS access verified');
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      if (errorMessage.includes('JavaScript through AppleScript is turned off')) {
        console.log('🍎 [OSABrowserProvider] Chrome JS access disabled, attempting to enable...');
        const enabled = await this.enableChromeJavaScriptAccess();
        if (enabled) {
          session.jsAccessVerified = true;
          console.log('✅ [OSABrowserProvider] Chrome JS access enabled successfully');
        } else {
          console.warn('⚠️ [OSABrowserProvider] Failed to enable Chrome JS access');
        }
      }
    }
  }

  async getPageInfo(sessionId: string): Promise<BrowserProviderPageInfo> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return {
        url: '',
        title: '',
      };
    }

    try {
      const commands = BROWSER_COMMANDS[session.browserType];
      const url = await this.runAppleScript(commands.getUrl(session.windowId));
      const title = await this.runAppleScript(commands.getTitle(session.windowId));

      return {
        url,
        title,
      };
    } catch {
      return {
        url: session.currentUrl || '',
        title: session.currentTitle || '',
      };
    }
  }

  async getConsoleLogs(sessionId: string): Promise<BrowserProviderConsoleLogEntry[]> {
    const session = this.sessions.get(sessionId);
    return session?.consoleLogs || [];
  }

  async getNetworkLogs(sessionId: string): Promise<BrowserProviderNetworkLogEntry[]> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return [];
    }

    // Return cached logs if available
    if (session.networkLogs.length > 0) {
      return session.networkLogs;
    }

    // Try to parse net-log file if it exists
    if (session.netLogPath) {
      try {
        const logs = await this.parseChromeNetLog(session.netLogPath);
        session.networkLogs = logs;
        return logs;
      } catch (err) {
        console.warn(`⚠️ [OSABrowserProvider] Failed to parse net-log:`, err);
      }
    }

    return [];
  }

  /**
   * Parse Chrome net-log JSON file into BrowserProviderNetworkLogEntry format
   */
  private async parseChromeNetLog(netLogPath: string): Promise<BrowserProviderNetworkLogEntry[]> {
    if (!fs.existsSync(netLogPath)) {
      console.log(`📡 [OSABrowserProvider] Net-log file not found: ${netLogPath}`);
      return [];
    }

    try {
      const content = fs.readFileSync(netLogPath, 'utf8');
      const data = JSON.parse(content);

      // Get event type mappings
      const eventTypes = data.constants?.logEventTypes || {};
      const idToEventType: Record<number, string> = {};
      for (const [name, id] of Object.entries(eventTypes)) {
        idToEventType[id as number] = name;
      }

      const events = data.events || [];
      const requestMap = new Map<
        number,
        {
          id: string;
          url?: string;
          method?: string;
          status?: number;
          requestHeaders?: Record<string, string>;
          responseHeaders?: Record<string, string>;
          startTime?: number;
          endTime?: number;
          error?: string;
        }
      >();

      // Process events to extract network request info
      for (const event of events) {
        const sourceId = event.source?.id;
        if (!sourceId) continue;

        const eventType = idToEventType[event.type] || String(event.type);
        const params = event.params || {};
        const phase = event.phase; // 1 = begin, 2 = end

        // URL_REQUEST_START_JOB - Initial request info
        if (eventType === 'URL_REQUEST_START_JOB' && phase === 1) {
          if (!requestMap.has(sourceId)) {
            requestMap.set(sourceId, { id: String(sourceId) });
          }
          const req = requestMap.get(sourceId)!;
          req.url = params.url;
          req.method = params.method || 'GET';
          req.startTime = parseInt(String(event.time), 10);
        }

        // HTTP_TRANSACTION_READ_RESPONSE_HEADERS - Response headers
        if (eventType === 'HTTP_TRANSACTION_READ_RESPONSE_HEADERS' && phase === 1) {
          const req = requestMap.get(sourceId);
          if (req && params.headers) {
            const headers = params.headers as string[];
            if (headers.length > 0) {
              // First line is status like "HTTP/1.1 200 OK"
              const statusMatch = headers[0].match(/HTTP\/[\d.]+ (\d+)/);
              if (statusMatch) {
                req.status = parseInt(statusMatch[1], 10);
              }
              // Parse remaining headers
              req.responseHeaders = {};
              for (let i = 1; i < headers.length; i++) {
                const colonIndex = headers[i].indexOf(':');
                if (colonIndex > 0) {
                  const key = headers[i].substring(0, colonIndex).trim();
                  const value = headers[i].substring(colonIndex + 1).trim();
                  req.responseHeaders[key] = value;
                }
              }
            }
          }
        }

        // HTTP_TRANSACTION_SEND_REQUEST_HEADERS - Request headers
        if (eventType === 'HTTP_TRANSACTION_SEND_REQUEST_HEADERS' && phase === 1) {
          const req = requestMap.get(sourceId);
          if (req && params.headers) {
            req.requestHeaders = {};
            const headers = params.headers as string[];
            for (const header of headers) {
              const colonIndex = header.indexOf(':');
              if (colonIndex > 0) {
                const key = header.substring(0, colonIndex).trim();
                const value = header.substring(colonIndex + 1).trim();
                req.requestHeaders[key] = value;
              }
            }
          }
        }

        // REQUEST_ALIVE end - Mark request complete
        if (eventType === 'REQUEST_ALIVE' && phase === 2) {
          const req = requestMap.get(sourceId);
          if (req) {
            req.endTime = parseInt(String(event.time), 10);
          }
        }
      }

      // Convert to BrowserProviderNetworkLogEntry format
      const networkLogs: BrowserProviderNetworkLogEntry[] = [];
      requestMap.forEach(req => {
        if (!req.url) return;

        // Skip chrome-extension and internal URLs
        if (
          req.url.startsWith('chrome-extension://') ||
          req.url.startsWith('chrome://') ||
          req.url.startsWith('devtools://')
        ) {
          return;
        }

        networkLogs.push({
          id: req.id,
          timestamp: req.startTime || 0,
          url: req.url,
          method: req.method || 'GET',
          status: req.status,
          requestHeaders: req.requestHeaders,
          responseHeaders: req.responseHeaders,
          error: req.error,
        });
      });

      console.log(
        `📡 [OSABrowserProvider] Parsed ${networkLogs.length} network requests from net-log`
      );
      return networkLogs;
    } catch (err) {
      console.error(`❌ [OSABrowserProvider] Error parsing net-log:`, err);
      return [];
    }
  }

  hasSession(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  getSessionInfo(sessionId: string): BrowserProviderSessionInfo | null {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return null;
    }

    return {
      sessionId: session.sessionId,
      browserId: session.browserId,
      isActive: true,
      url: session.currentUrl,
      title: session.currentTitle,
      browserType: session.browserType,
      createdAt: session.createdAt,
    };
  }

  async closeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }

    // Stop live stream if active
    if (session.liveStream) {
      await this.stopLiveStream(session);
    }

    // If we have net-log enabled, we need to gracefully quit Chrome to flush the log
    // But only if this is the only session using net-log
    const hasNetLog = session.netLogPath && session.browserType === 'chrome';
    const otherNetLogSessions = Array.from(this.sessions.values()).filter(
      s => s.sessionId !== sessionId && s.netLogPath && s.browserType === 'chrome'
    );

    if (hasNetLog && otherNetLogSessions.length === 0) {
      // This is the only net-log session - we need to quit Chrome to flush the log
      console.log(
        `📡 [OSABrowserProvider] Quitting Chrome to flush net-log for session ${sessionId}...`
      );
      try {
        await this.runAppleScript(`tell application "Google Chrome" to quit`);
        // Wait for Chrome to close and flush the log
        await new Promise(resolve => setTimeout(resolve, 1000));
        console.log(
          `📡 [OSABrowserProvider] Chrome quit - net-log should be saved to: ${session.netLogPath}`
        );
      } catch (error) {
        console.warn(`⚠️ [OSABrowserProvider] Failed to quit Chrome for net-log flush:`, error);
      }
    } else if (session.windowId && session.browserType === 'chrome') {
      // Close just the Chrome window if we have a windowId
      try {
        const commands = BROWSER_COMMANDS[session.browserType];
        const closeScript = commands.closeWindow(session.windowId);
        await this.runAppleScript(closeScript);
        console.log(`🍎 [OSABrowserProvider] Closed Chrome window ${session.windowId}`);
      } catch (error) {
        // Window may have been manually closed by user, just log and continue
        console.warn(
          `⚠️ [OSABrowserProvider] Failed to close Chrome window ${session.windowId}:`,
          error
        );
      }
    }

    this.sessions.delete(sessionId);

    // Remove aliases
    for (const [key, value] of this.sessionAliases.entries()) {
      if (value === sessionId) {
        this.sessionAliases.delete(key);
      }
    }

    console.log(`🍎 [OSABrowserProvider] Closed session ${sessionId}`);
  }

  async closeAllSessions(): Promise<void> {
    const sessionIds = Array.from(this.sessions.keys());
    for (const sessionId of sessionIds) {
      await this.closeSession(sessionId);
    }
  }

  // Live Streaming Support - Uses periodic screenshot capture for stream frames
  private deriveBrowserStreamId(sessionId: string, browserId: string): string {
    return `${sessionId}:browser:${browserId}`;
  }

  private getBrowserAppName(browserType: OSABrowserType): string {
    switch (browserType) {
      case 'chrome':
        return 'Google Chrome';
      case 'safari':
        return 'Safari';
      case 'firefox':
        return 'Firefox';
      case 'edge':
        return 'Microsoft Edge';
      default:
        return 'Google Chrome';
    }
  }

  private getBrowserBundleId(browserType: OSABrowserType): string {
    switch (browserType) {
      case 'chrome':
        return 'com.google.Chrome';
      case 'safari':
        return 'com.apple.Safari';
      case 'firefox':
        return 'org.mozilla.firefox';
      case 'edge':
        return 'com.microsoft.edgemac';
      default:
        return 'com.google.Chrome';
    }
  }

  private getLiveStreamControllerService(): LiveStreamControllerService | null {
    try {
      return container.isRegistered('LiveStreamControllerService')
        ? container.resolve<LiveStreamControllerService>('LiveStreamControllerService')
        : null;
    } catch {
      return null;
    }
  }

  private getStreamStateRepository(): StreamStateRepository | null {
    try {
      return container.isRegistered('StreamStateRepository')
        ? container.resolve<StreamStateRepository>('StreamStateRepository')
        : null;
    } catch {
      return null;
    }
  }

  /** Start live streaming for a session using periodic screenshot capture */
  async startLiveStream(session: OSASession): Promise<void> {
    if (session.liveStream) return;
    const liveStreamController = this.getLiveStreamControllerService();
    if (!liveStreamController) return;

    const streamId = this.deriveBrowserStreamId(session.sessionId, session.browserId);
    const windowName = session.currentTitle || session.currentUrl || 'Browser';
    const now = Date.now();

    try {
      const streamEvent = {
        streamId,
        sessionId: session.sessionId,
        agentId: session.agentId,
        appId: 'browser',
        appName: 'Browser',
        windowId: session.browserId,
        windowName,
        timestamp: now,
        status: 'running' as const,
      };
      await liveStreamController.publishEvent(session.agentId, session.sessionId, streamEvent);
      await liveStreamController.persistStreamSnapshot({
        agentId: session.agentId,
        sessionId: session.sessionId,
        streamId,
        streamType: 'browser',
        snapshot: { ...streamEvent, updatedAt: now, frames: [] },
      });

      const intervalId = setInterval(() => {
        void this.captureAndPublishFrame(session, streamId).catch(() => {});
      }, 2000);
      session.liveStream = { streamId, intervalId };
      void this.captureAndPublishFrame(session, streamId).catch(() => {});
      console.log(`🎥 [OSABrowserProvider] Live stream started for session ${session.sessionId}`);
    } catch (error) {
      console.warn(`⚠️ [OSABrowserProvider] Failed to start live stream:`, error);
    }
  }

  private async stopLiveStream(session: OSASession): Promise<void> {
    if (!session.liveStream) return;
    const { streamId, intervalId } = session.liveStream;
    session.liveStream = undefined;
    clearInterval(intervalId);

    const liveStreamController = this.getLiveStreamControllerService();
    if (liveStreamController) {
      await liveStreamController.publishEvent(session.agentId, session.sessionId, {
        streamId,
        sessionId: session.sessionId,
        agentId: session.agentId,
        appId: 'browser',
        appName: 'Browser',
        windowId: session.browserId,
        windowName: session.currentTitle || session.currentUrl || 'Browser',
        timestamp: Date.now(),
        status: 'ended',
      });
    }
    console.log(`🎥 [OSABrowserProvider] Live stream stopped for session ${session.sessionId}`);
  }

  private async captureAndPublishFrame(session: OSASession, streamId: string): Promise<void> {
    const liveStreamController = this.getLiveStreamControllerService();
    const streamStateRepository = this.getStreamStateRepository();
    if (!liveStreamController || !streamStateRepository) return;

    try {
      const timestamp = Date.now();
      const framesDir = path.join(
        PathManager.getUserDataPath(),
        'agents',
        session.agentId,
        'sessions',
        session.sessionId,
        'browsers',
        `browser-${session.browserId}`,
        'live-stream',
        'browser',
        streamId
      );
      fs.mkdirSync(framesDir, { recursive: true });

      const filename = `frame-${timestamp}-${Math.random().toString(36).slice(2, 8)}.jpg`;
      const framePath = path.join(framesDir, filename);

      // For OSA sessions, capture the browser window without bringing it to focus
      // Silently skip frames if the window cannot be captured (e.g., not visible, minimized)
      // Only bring the browser to focus when a tool is actually used, not during periodic capture

      if (!session.electronWindowId) {
        // No Electron window ID available - try to get it now
        const bundleId = this.getBrowserBundleId(session.browserType);
        const electronWindowId = await this.getElectronWindowId(bundleId, session.currentTitle);

        if (!electronWindowId) {
          // Still can't find it, silently skip
          return;
        }

        session.electronWindowId = electronWindowId;
      }

      // Use DesktopCapturerService with the stable Electron window ID
      // Set allowFocus: false to prevent stealing focus during live stream captures
      try {
        const { DesktopCapturerService } = await import('./desktop-capturer-service');
        const desktopCapturer = container.resolve(DesktopCapturerService);

        const bundleId = this.getBrowserBundleId(session.browserType);
        const windowInfo = {
          id: session.electronWindowId,
          bundleId,
          appName: this.getBrowserAppName(session.browserType),
        };

        await desktopCapturer.captureWindowScreenshot(windowInfo, framePath, {
          format: 'jpeg',
          quality: 85,
          allowFocus: false, // Don't steal focus during live stream
        });
      } catch {
        // Window capture failed (likely not visible, minimized, or on different space)
        // Silently skip this frame - don't log, don't activate the window
        return;
      }

      if (!fs.existsSync(framePath) || fs.statSync(framePath).size === 0) {
        if (fs.existsSync(framePath)) fs.unlinkSync(framePath);
        // Silently skip empty captures
        return;
      }

      // Update page info
      try {
        const commands = BROWSER_COMMANDS[session.browserType];
        session.currentUrl = await this.runAppleScript(commands.getUrl(session.windowId));
        session.currentTitle = await this.runAppleScript(commands.getTitle(session.windowId));
      } catch {}

      const assetPath = `aglit-ai://session/agents/${session.agentId}/sessions/${session.sessionId}/browsers/browser-${session.browserId}/live-stream/browser/${encodeURIComponent(streamId)}/${filename}`;
      const windowName = session.currentTitle || session.currentUrl || 'Browser';
      const frameEntry: VisualFrame = { type: 'visual', path: assetPath, timestamp };

      streamStateRepository.updateStream(session.agentId, session.sessionId, streamId, {
        updatedAt: timestamp,
        url: session.currentUrl,
        windowName,
        frames: [frameEntry],
      });
      await liveStreamController.publishEvent(session.agentId, session.sessionId, {
        streamId,
        sessionId: session.sessionId,
        agentId: session.agentId,
        appId: 'browser',
        appName: 'Browser',
        windowId: session.browserId,
        windowName,
        timestamp,
        status: 'running',
        frames: [frameEntry],
      });
    } catch {}
  }

  /**
   * List all browser sessions for a given agent
   */
  async listSessionsForAgent(agentId: string): Promise<
    Array<{
      browserId: string;
      sessionId: string;
      currentUrl: string;
      title: string;
      runtime: 'osa';
      createdAt?: Date;
    }>
  > {
    const browsers: Array<{
      browserId: string;
      sessionId: string;
      currentUrl: string;
      title: string;
      runtime: 'osa';
      createdAt?: Date;
    }> = [];

    for (const [_sessionId, session] of this.sessions.entries()) {
      if (session.agentId === agentId) {
        browsers.push({
          browserId: session.browserId,
          sessionId: session.sessionId,
          currentUrl: session.currentUrl || '',
          title: session.currentTitle || '',
          runtime: 'osa',
          createdAt: session.createdAt,
        });
      }
    }

    return browsers;
  }

  /**
   * Capture page data using desktop capturer
   * For OSA sessions, we use the desktop capturer to take a visual snapshot
   */
  async capturePageData(
    sessionId: string,
    sessionPath: string,
    url: string
  ): Promise<{ capturePath?: string; error?: string }> {
    try {
      const session = this.sessions.get(sessionId);
      if (!session) {
        return { error: `Session not found: ${sessionId}` };
      }

      // Ensure we have an Electron window ID
      if (!session.electronWindowId) {
        const bundleId = this.getBrowserBundleId(session.browserType);
        const electronWindowId = await this.getElectronWindowId(bundleId, session.currentTitle);

        if (!electronWindowId) {
          return { error: 'Window not found for capture' };
        }

        session.electronWindowId = electronWindowId;
      }

      // Create capture directory
      const captureDir = path.join(sessionPath, 'captures');
      await fs.promises.mkdir(captureDir, { recursive: true });

      const timestamp = Date.now();
      const capturePath = path.join(captureDir, `capture-${timestamp}.png`);

      // Get desktop capturer service to take a screenshot
      const { DesktopCapturerService } = await import('./desktop-capturer-service');
      const desktopCapturer = container.resolve(DesktopCapturerService);

      // Build window capture request using Electron window ID
      const bundleId = this.getBrowserBundleId(session.browserType);
      const windowInfo = {
        id: session.electronWindowId,
        bundleId,
        appName: this.getBrowserAppName(session.browserType),
      };

      // Take a screenshot of the browser window
      // Don't allow focus - capture should be non-intrusive
      await desktopCapturer.captureWindowScreenshot(windowInfo, capturePath, {
        format: 'png',
        allowFocus: false,
      });

      console.log(`📸 [OSABrowserProvider] Captured page data: ${capturePath}`);
      return { capturePath };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error('❌ [OSABrowserProvider] Failed to capture page data:', error);
      return { error: errorMessage };
    }
  }

  /**
   * Enable JavaScript from Apple Events in Chrome (useful helper)
   */
  async enableChromeJavaScriptAccess(): Promise<boolean> {
    try {
      const commands = BROWSER_COMMANDS.chrome;
      if (commands.enableJsAccess) {
        await this.runAppleScript(commands.activate());
        await new Promise(resolve => setTimeout(resolve, 500));
        await this.runAppleScript(commands.enableJsAccess());
        return true;
      }
      return false;
    } catch (error) {
      console.error('❌ [OSABrowserProvider] Failed to enable Chrome JS access:', error);
      return false;
    }
  }
}
