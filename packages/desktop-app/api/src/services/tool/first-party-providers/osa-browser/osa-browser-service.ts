import { exec } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import { singleton } from 'tsyringe';
import { PathManager } from '../../../../utils/path-manager';
import {
  OSABrowserSession,
  OSABrowserTab,
  OSABrowserType,
  OSABrowserWindow,
  OSAConsoleLogEntry,
  OSAJavaScriptResult,
  OSANavigationResult,
  OSAScreenshotResult,
  OSAUserActionEntry,
  BrowserAppleScriptCommands,
} from './types';

const execAsync = promisify(exec);

/**
 * Bundle IDs for supported browsers
 */
const BROWSER_BUNDLE_IDS: Record<OSABrowserType, string> = {
  chrome: 'com.google.Chrome',
  safari: 'com.apple.Safari',
  firefox: 'org.mozilla.firefox',
  edge: 'com.microsoft.edgemac',
};

/**
 * AppleScript command generators for each browser
 */
const BROWSER_COMMANDS: Record<OSABrowserType, BrowserAppleScriptCommands> = {
  chrome: {
    navigateTo: (url: string) =>
      `tell application "Google Chrome" to set URL of active tab of front window to "${url}"`,
    getUrl: () => `tell application "Google Chrome" to get URL of active tab of front window`,
    getTitle: () => `tell application "Google Chrome" to get title of active tab of front window`,
    executeJs: (code: string) =>
      `tell application "Google Chrome" to execute front window's active tab javascript "${code.replace(/"/g, '\\"')}"`,
    getTabs: () =>
      `tell application "Google Chrome"
        set tabList to {}
        repeat with w in windows
          set winId to id of w
          set tabIndex to 1
          repeat with t in tabs of w
            set end of tabList to {windowId:winId, tabIndex:tabIndex, tabUrl:URL of t, tabTitle:title of t}
            set tabIndex to tabIndex + 1
          end repeat
        end repeat
        return tabList
      end tell`,
    newTab: (url?: string) =>
      url
        ? `tell application "Google Chrome" to tell front window to make new tab with properties {URL:"${url}"}`
        : `tell application "Google Chrome" to tell front window to make new tab`,
    closeTab: () => `tell application "Google Chrome" to close active tab of front window`,
    switchTab: (index: number) =>
      `tell application "Google Chrome" to set active tab index of front window to ${index}`,
    activate: () => `tell application "Google Chrome" to activate`,
    isLoading: () =>
      `tell application "Google Chrome" to get loading of active tab of front window`,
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
    navigateTo: (url: string) =>
      `tell application "Safari" to set URL of current tab of front window to "${url}"`,
    getUrl: () => `tell application "Safari" to get URL of current tab of front window`,
    getTitle: () => `tell application "Safari" to get name of current tab of front window`,
    executeJs: (code: string) =>
      `tell application "Safari" to do JavaScript "${code.replace(/"/g, '\\"')}" in current tab of front window`,
    getTabs: () =>
      `tell application "Safari"
        set tabList to {}
        repeat with w in windows
          set winId to id of w
          set tabIndex to 1
          repeat with t in tabs of w
            set end of tabList to {windowId:winId, tabIndex:tabIndex, tabUrl:URL of t, tabTitle:name of t}
            set tabIndex to tabIndex + 1
          end repeat
        end repeat
        return tabList
      end tell`,
    newTab: (url?: string) =>
      url
        ? `tell application "Safari" to tell front window to set current tab to (make new tab with properties {URL:"${url}"})`
        : `tell application "Safari" to tell front window to set current tab to (make new tab)`,
    closeTab: () => `tell application "Safari" to close current tab of front window`,
    switchTab: (index: number) =>
      `tell application "Safari" to set current tab of front window to tab ${index} of front window`,
    activate: () => `tell application "Safari" to activate`,
    isLoading: () =>
      // Safari doesn't have a direct loading property, check via JS
      `tell application "Safari" to do JavaScript "document.readyState !== 'complete'" in current tab of front window`,
  },
  firefox: {
    navigateTo: (url: string) => `tell application "Firefox" to open location "${url}"`,
    getUrl: () =>
      // Firefox has limited AppleScript support
      `tell application "System Events" to tell process "Firefox" to get value of attribute "AXTitle" of front window`,
    getTitle: () =>
      `tell application "System Events" to tell process "Firefox" to get value of attribute "AXTitle" of front window`,
    executeJs: (_code: string) =>
      // Firefox doesn't support JS execution via AppleScript
      `return "Firefox does not support JavaScript execution via AppleScript"`,
    getTabs: () =>
      // Firefox has very limited AppleScript support
      `tell application "System Events" to tell process "Firefox" to get name of every window`,
    newTab: (url?: string) =>
      url
        ? `tell application "Firefox" to open location "${url}"`
        : `tell application "Firefox" to activate`,
    closeTab: () =>
      `tell application "System Events" to tell process "Firefox" to keystroke "w" using command down`,
    switchTab: (index: number) =>
      `tell application "System Events" to tell process "Firefox" to keystroke "${index}" using command down`,
    activate: () => `tell application "Firefox" to activate`,
    isLoading: () => `return false`,
  },
  edge: {
    navigateTo: (url: string) =>
      `tell application "Microsoft Edge" to set URL of active tab of front window to "${url}"`,
    getUrl: () => `tell application "Microsoft Edge" to get URL of active tab of front window`,
    getTitle: () => `tell application "Microsoft Edge" to get title of active tab of front window`,
    executeJs: (code: string) =>
      `tell application "Microsoft Edge" to execute front window's active tab javascript "${code.replace(/"/g, '\\"')}"`,
    getTabs: () =>
      `tell application "Microsoft Edge"
        set tabList to {}
        repeat with w in windows
          set winId to id of w
          set tabIndex to 1
          repeat with t in tabs of w
            set end of tabList to {windowId:winId, tabIndex:tabIndex, tabUrl:URL of t, tabTitle:title of t}
            set tabIndex to tabIndex + 1
          end repeat
        end repeat
        return tabList
      end tell`,
    newTab: (url?: string) =>
      url
        ? `tell application "Microsoft Edge" to tell front window to make new tab with properties {URL:"${url}"}`
        : `tell application "Microsoft Edge" to tell front window to make new tab`,
    closeTab: () => `tell application "Microsoft Edge" to close active tab of front window`,
    switchTab: (index: number) =>
      `tell application "Microsoft Edge" to set active tab index of front window to ${index}`,
    activate: () => `tell application "Microsoft Edge" to activate`,
    isLoading: () =>
      `tell application "Microsoft Edge" to get loading of active tab of front window`,
  },
};

/**
 * OSA Browser Service - Manages browser automation via AppleScript
 *
 * This is a lightweight alternative to Playwright that uses native macOS
 * AppleScript to control browsers like Chrome and Safari.
 */
@singleton()
export class OSABrowserService {
  private sessions: Map<string, OSABrowserSession> = new Map();
  private sessionAliases: Map<string, string> = new Map();

  static readonly DEFAULT_TIMEOUT_MS = 30000;
  static readonly IDLE_TIMEOUT_MS = 300000; // 5 minutes

  constructor() {
    console.log('🍎 [OSABrowserService] Initialized');
  }

  /**
   * Generate a unique session ID
   */
  generateSessionId(): string {
    return `osa-${Date.now()}-${randomUUID().slice(0, 8)}`;
  }

  /**
   * Generate a unique browser ID
   */
  generateBrowserId(): string {
    return `osa-browser-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Execute an AppleScript command
   */
  private async runAppleScript(script: string, timeoutMs: number = 10000): Promise<string> {
    try {
      const { stdout, stderr } = await execAsync(
        `osascript -e '${script.replace(/'/g, "'\"'\"'")}'`,
        {
          timeout: timeoutMs,
        }
      );
      if (stderr && stderr.trim().length > 0) {
        console.warn(`⚠️ [OSABrowserService] AppleScript stderr: ${stderr}`);
      }
      return stdout.trim();
    } catch (error: any) {
      const errorMessage = error.stderr || error.message || String(error);
      console.error(`❌ [OSABrowserService] AppleScript error: ${errorMessage}`);
      throw new Error(`AppleScript execution failed: ${errorMessage}`);
    }
  }

  /**
   * Check if a browser is running
   */
  async isBrowserRunning(browserType: OSABrowserType): Promise<boolean> {
    const bundleId = BROWSER_BUNDLE_IDS[browserType];
    try {
      const result = await this.runAppleScript(
        `tell application "System Events" to (name of processes) contains "${this.getBrowserAppName(browserType)}"`
      );
      return result.toLowerCase() === 'true';
    } catch {
      return false;
    }
  }

  /**
   * Get browser app name from type
   */
  private getBrowserAppName(browserType: OSABrowserType): string {
    const names: Record<OSABrowserType, string> = {
      chrome: 'Google Chrome',
      safari: 'Safari',
      firefox: 'Firefox',
      edge: 'Microsoft Edge',
    };
    return names[browserType];
  }

  /**
   * Launch browser if not running
   */
  async ensureBrowserRunning(browserType: OSABrowserType): Promise<void> {
    const isRunning = await this.isBrowserRunning(browserType);
    if (!isRunning) {
      const appName = this.getBrowserAppName(browserType);
      await this.runAppleScript(`tell application "${appName}" to activate`);
      // Wait for browser to start
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }

  /**
   * Get or create a browser session
   */
  async getOrCreateSession(
    sessionId: string,
    browserId: string,
    agentId: string,
    browserType: OSABrowserType = 'chrome'
  ): Promise<OSABrowserSession> {
    const internalKey = `${agentId}::${sessionId}::${browserId}`;

    // Check for existing session
    const existingId = this.sessionAliases.get(internalKey);
    if (existingId) {
      const existing = this.sessions.get(existingId);
      if (existing) {
        existing.lastActivity = Date.now();
        return existing;
      }
    }

    // Ensure browser is running
    await this.ensureBrowserRunning(browserType);

    // Create new session
    const session: OSABrowserSession = {
      sessionId,
      browserId,
      agentId,
      browserType,
      createdAt: new Date(),
      lastActivity: Date.now(),
      consoleLogs: [],
      userActions: [],
    };

    this.sessions.set(sessionId, session);
    this.sessionAliases.set(internalKey, sessionId);

    console.log(`🍎 [OSABrowserService] Created session ${sessionId} for ${browserType}`);
    return session;
  }

  /**
   * Get session by ID
   */
  getSession(sessionId: string): OSABrowserSession | undefined {
    return this.sessions.get(sessionId);
  }

  /**
   * Get session for an agent
   */
  getSessionForAgent(
    agentId: string,
    sessionId?: string,
    browserId?: string
  ): OSABrowserSession | undefined {
    if (sessionId) {
      const session = this.sessions.get(sessionId);
      if (session && session.agentId === agentId) {
        return session;
      }
    }

    // Find any session for this agent
    for (const session of this.sessions.values()) {
      if (session.agentId === agentId) {
        if (!browserId || session.browserId === browserId) {
          return session;
        }
      }
    }

    return undefined;
  }

  /**
   * Navigate to a URL
   */
  async navigateToUrl(
    sessionId: string,
    url: string,
    browserType: OSABrowserType = 'chrome'
  ): Promise<OSANavigationResult> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return {
        success: false,
        url,
        title: '',
        error: `Session ${sessionId} not found`,
        sessionId,
      };
    }

    try {
      const commands = BROWSER_COMMANDS[browserType];

      // Activate browser first
      await this.runAppleScript(commands.activate());
      await new Promise(resolve => setTimeout(resolve, 300));

      // Navigate to URL
      await this.runAppleScript(commands.navigateTo(url));

      // Wait for page to load
      await this.waitForPageLoad(browserType);

      // Get page info
      const currentUrl = await this.runAppleScript(commands.getUrl());
      const title = await this.runAppleScript(commands.getTitle());

      // Update session
      session.currentUrl = currentUrl;
      session.currentTitle = title;
      session.lastActivity = Date.now();

      // Log user action
      session.userActions.push({
        timestamp: Date.now(),
        action: 'navigate',
        value: url,
        url: currentUrl,
      });

      return {
        success: true,
        url: currentUrl,
        title,
        sessionId,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        success: false,
        url,
        title: '',
        error: errorMessage,
        sessionId,
      };
    }
  }

  /**
   * Wait for page to finish loading
   */
  private async waitForPageLoad(
    browserType: OSABrowserType,
    timeoutMs: number = 30000
  ): Promise<void> {
    const commands = BROWSER_COMMANDS[browserType];
    const startTime = Date.now();

    while (Date.now() - startTime < timeoutMs) {
      try {
        const loading = await this.runAppleScript(commands.isLoading());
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
   * Execute JavaScript in the browser
   */
  async executeJavaScript(
    sessionId: string,
    code: string,
    browserType: OSABrowserType = 'chrome'
  ): Promise<OSAJavaScriptResult> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return {
        success: false,
        error: `Session ${sessionId} not found`,
      };
    }

    try {
      const commands = BROWSER_COMMANDS[browserType];
      const result = await this.runAppleScript(commands.executeJs(code));

      session.lastActivity = Date.now();
      session.userActions.push({
        timestamp: Date.now(),
        action: 'execute_javascript',
        value: code.substring(0, 100),
      });

      return {
        success: true,
        result,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      // Check if it's a "JS not enabled" error for Chrome
      if (
        browserType === 'chrome' &&
        errorMessage.includes('JavaScript through AppleScript is turned off')
      ) {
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
   * Enable JavaScript from Apple Events in Chrome via menu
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
      console.error('❌ [OSABrowserService] Failed to enable Chrome JS access:', error);
      return false;
    }
  }

  /**
   * Get current page URL
   */
  async getCurrentUrl(
    sessionId: string,
    browserType: OSABrowserType = 'chrome'
  ): Promise<string | null> {
    try {
      const commands = BROWSER_COMMANDS[browserType];
      return await this.runAppleScript(commands.getUrl());
    } catch {
      return null;
    }
  }

  /**
   * Get current page title
   */
  async getCurrentTitle(
    sessionId: string,
    browserType: OSABrowserType = 'chrome'
  ): Promise<string | null> {
    try {
      const commands = BROWSER_COMMANDS[browserType];
      return await this.runAppleScript(commands.getTitle());
    } catch {
      return null;
    }
  }

  /**
   * Click at coordinates (uses CoreGraphics via the desktop automation)
   */
  async clickAtCoordinates(
    sessionId: string,
    x: number,
    y: number,
    clickType: 'left' | 'right' | 'double' = 'left'
  ): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.lastActivity = Date.now();
      session.userActions.push({
        timestamp: Date.now(),
        action: `click_${clickType}`,
        value: `${x},${y}`,
      });
    }

    // Use Swift/CoreGraphics for clicking
    const clickScript = this.buildClickScript(x, y, clickType);
    await this.runSwiftScript(clickScript);
  }

  /**
   * Build Swift script for mouse click
   */
  private buildClickScript(x: number, y: number, clickType: string): string {
    const buttonType = clickType === 'right' ? '.right' : '.left';
    const clickCount = clickType === 'double' ? 2 : 1;

    return `
import Cocoa

let point = CGPoint(x: ${x}, y: ${y})

// Move cursor
CGWarpMouseCursorPosition(point)
usleep(50000) // 50ms delay

// Create and post mouse events
for _ in 1...${clickCount} {
  if let mouseDown = CGEvent(mouseEventSource: nil, mouseType: ${buttonType === '.right' ? '.rightMouseDown' : '.leftMouseDown'}, mouseCursorPosition: point, mouseButton: ${buttonType}) {
    mouseDown.post(tap: .cghidEventTap)
  }
  usleep(50000)
  if let mouseUp = CGEvent(mouseEventSource: nil, mouseType: ${buttonType === '.right' ? '.rightMouseUp' : '.leftMouseUp'}, mouseCursorPosition: point, mouseButton: ${buttonType}) {
    mouseUp.post(tap: .cghidEventTap)
  }
  ${clickType === 'double' ? 'usleep(100000)' : ''}
}
`;
  }

  /**
   * Run Swift script via swift command
   */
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

  /**
   * Type text (uses CoreGraphics keyboard events)
   */
  async typeText(sessionId: string, text: string, delayMs: number = 0): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.lastActivity = Date.now();
      session.userActions.push({
        timestamp: Date.now(),
        action: 'type',
        value: text.substring(0, 50),
      });
    }

    // Use AppleScript for typing
    const escapedText = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    await this.runAppleScript(`tell application "System Events" to keystroke "${escapedText}"`);
  }

  /**
   * Press special key (Enter, Tab, Escape, etc.)
   */
  async pressKey(sessionId: string, key: string): Promise<void> {
    const keyCodeMap: Record<string, number> = {
      enter: 36,
      return: 36,
      tab: 48,
      escape: 53,
      space: 49,
      delete: 51,
      backspace: 51,
      up: 126,
      down: 125,
      left: 123,
      right: 124,
    };

    const keyCode = keyCodeMap[key.toLowerCase()];
    if (keyCode !== undefined) {
      await this.runAppleScript(`tell application "System Events" to key code ${keyCode}`);
    } else {
      // Try as regular keystroke
      await this.runAppleScript(`tell application "System Events" to keystroke "${key}"`);
    }
  }

  /**
   * Scroll the page
   */
  async scroll(sessionId: string, deltaX: number, deltaY: number): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.lastActivity = Date.now();
      session.userActions.push({
        timestamp: Date.now(),
        action: 'scroll',
        value: `${deltaX},${deltaY}`,
      });
    }

    // Use AppleScript scroll
    if (deltaY !== 0) {
      const scrollAmount = Math.abs(deltaY);
      const direction = deltaY > 0 ? 'down' : 'up';
      // Use arrow keys to scroll
      const keyCode = direction === 'down' ? 125 : 126;
      const scrollSteps = Math.ceil(scrollAmount / 100);
      for (let i = 0; i < scrollSteps; i++) {
        await this.runAppleScript(`tell application "System Events" to key code ${keyCode}`);
      }
    }
    if (deltaX !== 0) {
      const scrollAmount = Math.abs(deltaX);
      const direction = deltaX > 0 ? 'right' : 'left';
      const keyCode = direction === 'right' ? 124 : 123;
      const scrollSteps = Math.ceil(scrollAmount / 100);
      for (let i = 0; i < scrollSteps; i++) {
        await this.runAppleScript(`tell application "System Events" to key code ${keyCode}`);
      }
    }
  }

  /**
   * Capture screenshot of browser window
   */
  async captureScreenshot(
    sessionId: string,
    browserType: OSABrowserType = 'chrome'
  ): Promise<OSAScreenshotResult> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return {
        success: false,
        error: `Session ${sessionId} not found`,
      };
    }

    try {
      const appName = this.getBrowserAppName(browserType);
      const timestamp = Date.now();
      const screenshotDir = path.join(
        PathManager.getUserDataPath(),
        'sessions',
        session.agentId,
        sessionId,
        'osa-browser',
        'screenshots'
      );

      fs.mkdirSync(screenshotDir, { recursive: true });
      const screenshotPath = path.join(screenshotDir, `screenshot-${timestamp}.png`);

      // Get window ID and capture
      const windowId = await this.runAppleScript(
        `tell application "${appName}" to get id of front window`
      );

      // Use screencapture command
      await execAsync(`screencapture -l ${windowId} -o "${screenshotPath}"`);

      session.lastActivity = Date.now();

      return {
        success: true,
        path: screenshotPath,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        success: false,
        error: errorMessage,
      };
    }
  }

  /**
   * Get list of tabs
   */
  async getTabs(
    sessionId: string,
    browserType: OSABrowserType = 'chrome'
  ): Promise<OSABrowserTab[]> {
    try {
      const commands = BROWSER_COMMANDS[browserType];
      const result = await this.runAppleScript(commands.getTabs());

      // Parse the AppleScript result (it returns a list of records)
      // This is a simplified parser - real implementation would need proper parsing
      const tabs: OSABrowserTab[] = [];

      // For now, get just the active tab info
      const url = await this.getCurrentUrl(sessionId, browserType);
      const title = await this.getCurrentTitle(sessionId, browserType);

      if (url) {
        tabs.push({
          id: 1,
          index: 1,
          url: url || '',
          title: title || '',
          loading: false,
          windowId: 1,
        });
      }

      return tabs;
    } catch (error) {
      console.error('❌ [OSABrowserService] Failed to get tabs:', error);
      return [];
    }
  }

  /**
   * Open new tab
   */
  async openNewTab(
    sessionId: string,
    url?: string,
    browserType: OSABrowserType = 'chrome'
  ): Promise<void> {
    const commands = BROWSER_COMMANDS[browserType];
    await this.runAppleScript(commands.newTab(url));

    const session = this.sessions.get(sessionId);
    if (session) {
      session.lastActivity = Date.now();
      session.userActions.push({
        timestamp: Date.now(),
        action: 'new_tab',
        value: url,
      });
    }
  }

  /**
   * Close current tab
   */
  async closeTab(sessionId: string, browserType: OSABrowserType = 'chrome'): Promise<void> {
    const commands = BROWSER_COMMANDS[browserType];
    await this.runAppleScript(commands.closeTab());

    const session = this.sessions.get(sessionId);
    if (session) {
      session.lastActivity = Date.now();
      session.userActions.push({
        timestamp: Date.now(),
        action: 'close_tab',
      });
    }
  }

  /**
   * Switch to tab by index
   */
  async switchToTab(
    sessionId: string,
    tabIndex: number,
    browserType: OSABrowserType = 'chrome'
  ): Promise<void> {
    const commands = BROWSER_COMMANDS[browserType];
    await this.runAppleScript(commands.switchTab(tabIndex));

    const session = this.sessions.get(sessionId);
    if (session) {
      session.tabIndex = tabIndex;
      session.lastActivity = Date.now();
      session.userActions.push({
        timestamp: Date.now(),
        action: 'switch_tab',
        value: String(tabIndex),
      });
    }
  }

  /**
   * Focus browser window
   */
  async focusBrowser(browserType: OSABrowserType = 'chrome'): Promise<void> {
    const commands = BROWSER_COMMANDS[browserType];
    await this.runAppleScript(commands.activate());
  }

  /**
   * Close session
   */
  async closeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }

    // Remove from maps
    this.sessions.delete(sessionId);

    // Remove aliases
    for (const [key, value] of this.sessionAliases.entries()) {
      if (value === sessionId) {
        this.sessionAliases.delete(key);
      }
    }

    console.log(`🍎 [OSABrowserService] Closed session ${sessionId}`);
  }

  /**
   * Close all sessions
   */
  async closeAllSessions(): Promise<void> {
    const sessionIds = Array.from(this.sessions.keys());
    for (const sessionId of sessionIds) {
      await this.closeSession(sessionId);
    }
  }

  /**
   * List all active sessions
   */
  listSessions(): OSABrowserSession[] {
    return Array.from(this.sessions.values());
  }

  /**
   * Get console logs for a session
   */
  getConsoleLogs(sessionId: string): OSAConsoleLogEntry[] {
    const session = this.sessions.get(sessionId);
    return session?.consoleLogs || [];
  }

  /**
   * Get user actions for a session
   */
  getUserActions(sessionId: string): OSAUserActionEntry[] {
    const session = this.sessions.get(sessionId);
    return session?.userActions || [];
  }

  /**
   * Inject console logging script (captures console.log, etc.)
   */
  async injectConsoleLogging(
    sessionId: string,
    browserType: OSABrowserType = 'chrome'
  ): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return false;
    }

    const loggingScript = `
      (function() {
        if (window.__osaConsoleLogInjected) return;
        window.__osaConsoleLogInjected = true;
        window.__osaConsoleLogs = [];

        const originalLog = console.log;
        const originalWarn = console.warn;
        const originalError = console.error;
        const originalInfo = console.info;

        function capture(type, args) {
          window.__osaConsoleLogs.push({
            timestamp: Date.now(),
            type: type,
            text: Array.from(args).map(a => String(a)).join(' ')
          });
        }

        console.log = function() { capture('log', arguments); originalLog.apply(console, arguments); };
        console.warn = function() { capture('warn', arguments); originalWarn.apply(console, arguments); };
        console.error = function() { capture('error', arguments); originalError.apply(console, arguments); };
        console.info = function() { capture('info', arguments); originalInfo.apply(console, arguments); };
      })();
    `;

    try {
      await this.executeJavaScript(sessionId, loggingScript, browserType);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Retrieve captured console logs from the page
   */
  async retrieveConsoleLogs(
    sessionId: string,
    browserType: OSABrowserType = 'chrome'
  ): Promise<OSAConsoleLogEntry[]> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return [];
    }

    try {
      const result = await this.executeJavaScript(
        sessionId,
        'JSON.stringify(window.__osaConsoleLogs || [])',
        browserType
      );

      if (result.success && result.result) {
        const logs = JSON.parse(result.result);
        // Merge with session logs
        session.consoleLogs.push(...logs);
        // Clear page logs
        await this.executeJavaScript(sessionId, 'window.__osaConsoleLogs = []', browserType);
        return logs;
      }
    } catch {
      // Ignore errors
    }

    return [];
  }
}
