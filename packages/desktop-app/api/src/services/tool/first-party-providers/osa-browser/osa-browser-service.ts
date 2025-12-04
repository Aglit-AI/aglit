import { exec } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import { container, singleton } from 'tsyringe';
import { PathManager } from '../../../../utils/path-manager';
import { DesktopCapturerService } from '../../../core/desktop-capturer-service';
import { DesktopService } from '../../../core/desktop-service';
import { OsaWindowRegistry } from '../../../core/osa-window-registry';
import { BROWSER_COMMANDS, getBrowserAppName } from '../../../core/osa-browser-commands';
import {
  OSABrowserSession,
  OSABrowserTab,
  OSABrowserType,
  OSAConsoleLogEntry,
  OSAJavaScriptResult,
  OSANavigationResult,
  OSAScreenshotResult,
  OSAUserActionEntry,
} from './types';
import { ClickActionType } from '../desktop/types';

const execAsync = promisify(exec);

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
  private windowRegistry: OsaWindowRegistry;
  private desktopCapturer?: DesktopCapturerService;
  private desktopService: DesktopService;

  static readonly DEFAULT_TIMEOUT_MS = 30000;
  static readonly IDLE_TIMEOUT_MS = 300000; // 5 minutes

  constructor() {
    console.log('🍎 [OSABrowserService] Initialized');
    this.windowRegistry = container.resolve(OsaWindowRegistry);
    this.desktopService = container.resolve(DesktopService);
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
    const appName = getBrowserAppName(browserType);
    try {
      const result = await this.runAppleScript(
        `tell application "System Events" to (name of processes) contains "${appName}"`
      );
      return result.toLowerCase() === 'true';
    } catch {
      return false;
    }
  }

  /**
   * Launch browser if not running
   */
  async ensureBrowserRunning(browserType: OSABrowserType): Promise<void> {
    const isRunning = await this.isBrowserRunning(browserType);
    if (!isRunning) {
      const appName = getBrowserAppName(browserType);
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
    this.windowRegistry.registerSession(sessionId, browserType);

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
      this.windowRegistry.updateTitleHint(sessionId, title);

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

    throw new Error(`Timed out waiting for ${browserType} to finish loading`);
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

    const mapped: ClickActionType =
      clickType === 'right' ? 'right' : clickType === 'double' ? 'double' : 'left';
    await this.desktopService.click(x, y, mapped);
  }

  private getDesktopCapturer(): DesktopCapturerService {
    if (!this.desktopCapturer) {
      this.desktopCapturer = container.resolve(DesktopCapturerService);
    }
    return this.desktopCapturer;
  }

  private parseWindowNumericId(id?: string): number | null {
    if (!id) {
      return null;
    }
    const parts = id.split(':');
    if (parts.length < 2) {
      return null;
    }
    const numeric = Number.parseInt(parts[1], 10);
    return Number.isFinite(numeric) ? numeric : null;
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

    await this.desktopService.type(text, delayMs);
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

    if (deltaY !== 0) {
      const direction = deltaY > 0 ? 'down' : 'up';
      await this.desktopService.scroll(Math.abs(deltaY), direction);
    }
    if (deltaX !== 0) {
      const direction = deltaX > 0 ? 'right' : 'left';
      await this.desktopService.scroll(Math.abs(deltaX), direction);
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
      const captureTarget = await this.windowRegistry.getDesktopCaptureTarget(sessionId, {
        titleHint: session.currentTitle,
      });

      if (!captureTarget) {
        return {
          success: false,
          error: 'Browser window not found. Bring the window to the foreground and try again.',
        };
      }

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

      const desktopCapturer = this.getDesktopCapturer();
      const windowNumericId = this.parseWindowNumericId(captureTarget.id);
      await desktopCapturer.captureWindowScreenshot(
        {
          id: captureTarget.id,
          numericId: windowNumericId ?? undefined,
          bundleId: captureTarget.bundleId,
          appName: captureTarget.appName,
          title: captureTarget.title,
          bounds: captureTarget.bounds,
        },
        screenshotPath,
        {
          format: 'png',
          allowFocus: false,
        }
      );

      session.lastActivity = Date.now();

      return {
        success: true,
        path: screenshotPath,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.windowRegistry.invalidate(sessionId);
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
      if (commands.getTabs) {
        await this.runAppleScript(commands.getTabs());
      }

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
    const newTabCommand = commands.newTab;
    if (!newTabCommand) {
      throw new Error(`${browserType} does not support opening new tabs via AppleScript.`);
    }
    await this.runAppleScript(newTabCommand(url));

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
    const closeTabCommand = commands.closeTab;
    if (!closeTabCommand) {
      throw new Error(`${browserType} does not support closing tabs via AppleScript.`);
    }
    await this.runAppleScript(closeTabCommand());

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
    const switchTabCommand = commands.switchTab;
    if (!switchTabCommand) {
      throw new Error(`${browserType} does not support switching tabs via AppleScript.`);
    }
    await this.runAppleScript(switchTabCommand(tabIndex));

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

    this.windowRegistry.clearSession(sessionId);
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
