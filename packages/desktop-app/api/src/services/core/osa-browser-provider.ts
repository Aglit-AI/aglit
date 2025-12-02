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
import { singleton } from 'tsyringe';
import { PathManager } from '../../utils/path-manager';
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
  createdAt: Date;
  lastActivity: number;
  currentUrl?: string;
  currentTitle?: string;
  consoleLogs: BrowserProviderConsoleLogEntry[];
  userActions: Array<{ timestamp: number; action: string; value?: string; url?: string }>;
}

/**
 * AppleScript command generators for each browser
 */
interface BrowserAppleScriptCommands {
  navigateTo: (url: string) => string;
  getUrl: () => string;
  getTitle: () => string;
  executeJs: (code: string) => string;
  activate: () => string;
  isLoading: () => string;
  enableJsAccess?: () => string;
}

const BROWSER_COMMANDS: Record<OSABrowserType, BrowserAppleScriptCommands> = {
  chrome: {
    navigateTo: (url: string) =>
      `tell application "Google Chrome" to set URL of active tab of front window to "${url}"`,
    getUrl: () => `tell application "Google Chrome" to get URL of active tab of front window`,
    getTitle: () => `tell application "Google Chrome" to get title of active tab of front window`,
    executeJs: (code: string) =>
      `tell application "Google Chrome" to execute front window's active tab javascript "${code.replace(/"/g, '\\"')}"`,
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
    activate: () => `tell application "Safari" to activate`,
    isLoading: () =>
      `tell application "Safari" to do JavaScript "document.readyState !== 'complete'" in current tab of front window`,
  },
  firefox: {
    navigateTo: (url: string) => `tell application "Firefox" to open location "${url}"`,
    getUrl: () =>
      `tell application "System Events" to tell process "Firefox" to get value of attribute "AXTitle" of front window`,
    getTitle: () =>
      `tell application "System Events" to tell process "Firefox" to get value of attribute "AXTitle" of front window`,
    executeJs: (_code: string) =>
      `return "Firefox does not support JavaScript execution via AppleScript"`,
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
    activate: () => `tell application "Microsoft Edge" to activate`,
    isLoading: () =>
      `tell application "Microsoft Edge" to get loading of active tab of front window`,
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
      networkLogging: false, // Not available via AppleScript
      consoleLogging: true, // Via injected script
      tracing: false,
      liveStreaming: false, // Could be added via screencast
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
   * Get or create a session
   */
  private async getOrCreateSession(
    sessionId: string,
    browserType: OSABrowserType = 'chrome'
  ): Promise<OSASession> {
    let session = this.sessions.get(sessionId);
    if (session) {
      session.lastActivity = Date.now();
      return session;
    }

    // Ensure browser is running
    await this.ensureBrowserRunning(browserType);

    // Create new session
    session = {
      sessionId,
      browserId: `osa-${Date.now()}`,
      agentId: 'unknown',
      browserType,
      createdAt: new Date(),
      lastActivity: Date.now(),
      consoleLogs: [],
      userActions: [],
    };

    this.sessions.set(sessionId, session);
    console.log(`🍎 [OSABrowserProvider] Created session ${sessionId} for ${browserType}`);
    return session;
  }

  async navigate(
    sessionId: string,
    url: string,
    options?: BrowserProviderNavigateOptions
  ): Promise<BrowserProviderNavigationResult> {
    try {
      const browserType = (options?.browserType as OSABrowserType) || 'chrome';
      const session = await this.getOrCreateSession(sessionId, browserType);
      const commands = BROWSER_COMMANDS[browserType];

      // Activate browser first
      await this.runAppleScript(commands.activate());
      await new Promise(resolve => setTimeout(resolve, 300));

      // Navigate to URL
      await this.runAppleScript(commands.navigateTo(url));

      // Wait for page to load
      await this.waitForPageLoad(browserType, options?.timeoutMs || 30000);

      // Get page info
      const currentUrl = await this.runAppleScript(commands.getUrl());
      const title = await this.runAppleScript(commands.getTitle());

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

      return {
        success: true,
        url: currentUrl,
        title,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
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

      const appName = BROWSER_APP_NAMES[session.browserType];

      // Get window ID
      const windowId = await this.runAppleScript(
        `tell application "${appName}" to get id of front window`
      );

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
      const result = await this.runAppleScript(commands.executeJs(code));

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
      const url = await this.runAppleScript(commands.getUrl());
      const title = await this.runAppleScript(commands.getTitle());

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

  async getNetworkLogs(_sessionId: string): Promise<BrowserProviderNetworkLogEntry[]> {
    // Network logging not available via AppleScript
    return [];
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
