/**
 * DesktopAutomationTerminalProvider - Terminal automation via DesktopService
 *
 * This provider implements ITerminalProvider using the DesktopService abstraction
 * for non-disruptive background input to external terminals like Terminal.app and iTerm2.
 *
 * Benefits:
 * - Controls user's existing terminal windows
 * - Non-disruptive: typing works without bringing window to foreground
 * - Visual capture via desktop capturer
 * - Can extract text content from terminal
 * - Works with logged-in sessions
 * - Uses DesktopService abstraction for platform-specific automation
 *
 * Limitations:
 * - Background input currently macOS only (uses CGEventPostToPid under the hood)
 * - Less precise than PTY for output capture
 * - Requires accessibility permissions
 */

import { exec, spawn } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import { container, singleton } from 'tsyringe';
import { APP_SCHEME } from '../../../config/app-scheme';
import {
  ITerminalProvider,
  IExternalTerminalProvider,
  TerminalProviderCapabilities,
  TerminalSessionInfo,
  TerminalCreateOptions,
  TerminalTypeResult,
  TerminalTypeOptions,
  TerminalReadResult,
  TerminalReadOptions,
  TerminalScreenshotResult,
  TerminalScreenshotOptions,
  ExternalTerminalWindow,
  ExternalTerminalApp,
  getTerminalBundleId,
  getTerminalAppName,
  detectTerminalApp,
} from './terminal-provider-interface';
import type { WindowIdentity } from '@aglit-ai/types';
import { enumerateWindows, EnumeratedWindow, getWindowIdentity } from '../window';
import { WindowRecordingService } from '../window/window-recording-service';
import { DesktopService } from '../desktop-service';
import type { LiveStreamControllerService } from '../../live-stream/live-stream-controller-service';
import type { StreamStateRepository } from '../../live-stream/stream-state-repository';
import { deriveTerminalStreamId } from '../../provider/support/tool-event-service';
import { PathManager } from '../../../utils/path-manager';

const execAsync = promisify(exec);
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

interface DesktopAutomationTerminalSession {
  sessionId: string;
  /** Logical terminal instance ID (e.g., "external-iterm2-1") - unified window identifier */
  windowId: string;
  agentId?: string;
  parentSessionId?: string;
  terminalApp: ExternalTerminalApp;
  /** macOS bundle identifier (e.g., "com.apple.Terminal") */
  appId: string;
  appName: string;
  /** CGWindowID for desktop capture - native window number */
  cgWindowId: string;
  windowNumber?: number; // AppleScript window index
  title?: string;
  createdAt: Date;
  lastActivity: number;
  pid?: number; // Process ID for background input via CGEventPostToPid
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
 * AppleScript commands for different terminal apps
 */
const TERMINAL_COMMANDS = {
  terminal: {
    getContents: (windowIndex?: number) => {
      const target = windowIndex ? `window ${windowIndex}` : 'front window';
      return `tell application "Terminal" to return contents of selected tab of ${target}`;
    },
    getTitle: (windowIndex?: number) => {
      const target = windowIndex ? `window ${windowIndex}` : 'front window';
      return `tell application "Terminal" to return name of ${target}`;
    },
    activate: () => `tell application "Terminal" to activate`,
    createWindow: () => `
      tell application "Terminal"
        activate
        do script ""
        return id of front window
      end tell
    `,
    closeWindow: (windowIndex: number) =>
      `tell application "Terminal" to close window ${windowIndex}`,
  },
  iterm2: {
    getContents: (windowIndex?: number) => {
      const target = windowIndex ? `window id ${windowIndex}` : 'current window';
      return `tell application "iTerm" to tell current session of current tab of ${target} to return contents`;
    },
    getTitle: (windowIndex?: number) => {
      const target = windowIndex ? `window id ${windowIndex}` : 'current window';
      return `tell application "iTerm" to return name of ${target}`;
    },
    activate: () => `tell application "iTerm" to activate`,
    createWindow: () => `
      tell application "iTerm"
        activate
        create window with default profile
        return id of current window
      end tell
    `,
    closeWindow: (windowId: number) => `tell application "iTerm" to close window id ${windowId}`,
  },
};

@singleton()
export class DesktopAutomationTerminalProvider implements IExternalTerminalProvider {
  private sessions: Map<string, DesktopAutomationTerminalSession> = new Map();
  private desktopCapturer: WindowRecordingService;
  private desktopService: DesktopService;

  constructor() {
    this.desktopCapturer = container.resolve(WindowRecordingService);
    this.desktopService = container.resolve(DesktopService);
    if (process.platform === 'darwin') {
      console.log(
        '🍎 [DesktopAutomationTerminalProvider] Initialized for macOS with background input support'
      );
    } else {
      console.warn('⚠️ [DesktopAutomationTerminalProvider] JXA terminal only available on macOS');
    }
  }

  getCapabilities(): TerminalProviderCapabilities {
    return {
      textExtraction: true,
      visualCapture: true,
      liveStreaming: true,
      programmaticExecution: false, // Commands are typed, not executed programmatically
      keystrokeInjection: true,
      headless: false,
      providerType: 'osa',
    };
  }

  /**
   * Execute an AppleScript command
   */
  private async runAppleScript(script: string, timeoutMs: number = 10000): Promise<string> {
    if (process.platform !== 'darwin') {
      throw new Error('OSA terminal is only available on macOS');
    }

    try {
      const { stdout, stderr } = await execAsync(
        `osascript -e '${script.replace(/'/g, "'\"'\"'")}'`,
        { timeout: timeoutMs }
      );
      if (stderr && stderr.trim().length > 0) {
        console.warn(`⚠️ [DesktopAutomationTerminalProvider] AppleScript stderr: ${stderr}`);
      }
      return stdout.trim();
    } catch (error: any) {
      const stderr = error.stderr?.trim() || '';
      const stdout = error.stdout?.trim() || '';
      const code = error.code;
      const baseMessage = error.message || String(error);

      const details: string[] = [];
      if (stderr) details.push(`stderr: ${stderr}`);
      if (stdout) details.push(`stdout: ${stdout}`);
      if (code !== undefined) details.push(`exit code: ${code}`);

      const errorMessage =
        details.length > 0 ? `${baseMessage} (${details.join(', ')})` : baseMessage;

      console.error(`❌ [DesktopAutomationTerminalProvider] AppleScript error: ${errorMessage}`);
      throw new Error(`AppleScript execution failed: ${errorMessage}`);
    }
  }

  private supportsDesktopLaunch(app: ExternalTerminalApp): boolean {
    return app === 'terminal' || app === 'iterm2';
  }

  private async waitForNewTerminalWindow(
    appId: string,
    previousIds: Set<string>,
    timeoutMs: number = 5000
  ): Promise<EnumeratedWindow | null> {
    const deadline = Date.now() + Math.max(timeoutMs, 500);
    while (Date.now() < deadline) {
      const windows = await enumerateWindows({ appId });
      const match = windows.find(window => !previousIds.has(window.id));
      if (match) {
        return match;
      }
      await delay(100);
    }
    return null;
  }

  private extractWindowNumber(window: EnumeratedWindow): number {
    if (typeof window.windowNumber === 'number' && Number.isFinite(window.windowNumber)) {
      return window.windowNumber;
    }
    const parts = window.id.split(':');
    if (parts.length >= 2) {
      const parsed = parseInt(parts[1], 10);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
    return Date.now();
  }

  /**
   * List all open terminal windows on the system
   */
  async listOpenTerminals(): Promise<ExternalTerminalWindow[]> {
    const terminalBundleIds = [
      'com.apple.Terminal',
      'com.googlecode.iterm2',
      'dev.warp.Warp-Stable',
      'org.alacritty',
      'net.kovidgoyal.kitty',
    ];

    const terminals: ExternalTerminalWindow[] = [];

    for (const appId of terminalBundleIds) {
      try {
        const windows = await enumerateWindows({ appId });
        for (const window of windows) {
          const terminalApp = detectTerminalApp(window.appId);
          if (terminalApp) {
            terminals.push({
              windowId: window.id,
              windowNumber: window.windowNumber,
              title: window.title,
              terminalApp,
              appId: window.appId,
              appName: window.appName,
              isOnScreen: window.isOnScreen,
              isFrontmost: window.isFrontmost,
              bounds: window.bounds,
            });
          }
        }
      } catch (error) {
        // Terminal app not running, skip
      }
    }

    return terminals;
  }

  /**
   * Attach to an existing terminal window
   */
  async attachToWindow(
    windowId: string,
    options?: { agentId?: string; sessionId?: string }
  ): Promise<TerminalSessionInfo> {
    // Find the window in the list of open terminals
    const openTerminals = await this.listOpenTerminals();
    const terminal = openTerminals.find(t => t.windowId === windowId);

    if (!terminal) {
      throw new Error(`Terminal window ${windowId} not found`);
    }

    // Get PID for background input
    const pid = await this.desktopService.getPidByBundleId(terminal.appId);

    const sessionId = `osa-terminal-${randomUUID().slice(0, 8)}`;
    const instanceId = `external-${terminal.terminalApp}-${terminal.windowNumber || windowId}`;

    const session: DesktopAutomationTerminalSession = {
      sessionId,
      windowId: instanceId,
      agentId: options?.agentId,
      parentSessionId: options?.sessionId,
      terminalApp: terminal.terminalApp,
      appId: terminal.appId,
      appName: terminal.appName,
      cgWindowId: terminal.windowId,
      windowNumber: terminal.windowNumber,
      title: terminal.title,
      createdAt: new Date(),
      lastActivity: Date.now(),
      pid: pid ?? undefined,
    };

    this.sessions.set(sessionId, session);
    console.log(
      `🍎 [DesktopAutomationTerminalProvider] Attached to ${terminal.terminalApp} window: ${terminal.title || windowId} (PID: ${pid || 'unknown'})`
    );

    // Start live stream if agentId is available
    if (options?.agentId && options?.sessionId) {
      try {
        await this.startLiveStream(session);
      } catch (error) {
        console.warn('⚠️ [DesktopAutomationTerminalProvider] Failed to start live stream:', error);
      }
    }

    return this.sessionToInfo(session);
  }

  /**
   * Create a new terminal session (opens a new terminal window)
   */
  async createSession(options?: TerminalCreateOptions): Promise<TerminalSessionInfo> {
    const terminalApp = options?.terminalApp || 'terminal';
    const commands = this.getCommands(terminalApp);

    if (!commands) {
      throw new Error(`Unsupported terminal app: ${terminalApp}`);
    }

    const appId = getTerminalBundleId(terminalApp);
    let matchedWindow: EnumeratedWindow | null = null;
    let windowNumber: number | null = null;

    const useDesktopLaunch = this.supportsDesktopLaunch(terminalApp);

    if (useDesktopLaunch) {
      const existing = await enumerateWindows({ appId });
      const previousIds = new Set(existing.map(window => window.id));
      await this.desktopService.openTerminalWindow({
        workingDirectory: options?.workingDirectory,
        terminalApp: terminalApp === 'iterm2' ? 'iterm2' : 'terminal',
      });
      matchedWindow = await this.waitForNewTerminalWindow(appId, previousIds);
      if (!matchedWindow) {
        throw new Error('Could not find newly created terminal window');
      }
      windowNumber = this.extractWindowNumber(matchedWindow);
    } else {
      const windowIdStr = await this.runAppleScript(commands.createWindow());
      const parsedWindowNumber = parseInt(windowIdStr, 10);
      if (isNaN(parsedWindowNumber)) {
        throw new Error(
          `Failed to create terminal window: received invalid window ID "${windowIdStr}"`
        );
      }
      windowNumber = parsedWindowNumber;

      await delay(500);
      const windows = await enumerateWindows({ appId });
      matchedWindow =
        windows.find((w: EnumeratedWindow) => w.windowNumber === parsedWindowNumber) ?? null;
      if (!matchedWindow && windows.length > 0) {
        matchedWindow = windows.find((w: EnumeratedWindow) => w.isFrontmost) ?? windows[0] ?? null;
      }
      if (!matchedWindow) {
        throw new Error('Could not find newly created terminal window');
      }
    }

    // Get PID for background input
    const pid = await this.desktopService.getPidByBundleId(appId);

    const sessionId = `osa-terminal-${randomUUID().slice(0, 8)}`;
    const instanceId = `external-${terminalApp}-${windowNumber}`;

    const session: DesktopAutomationTerminalSession = {
      sessionId,
      windowId: instanceId,
      agentId: options?.agentId,
      parentSessionId: options?.sessionId,
      terminalApp,
      appId,
      appName: getTerminalAppName(terminalApp),
      cgWindowId: matchedWindow.id,
      windowNumber: windowNumber ?? undefined,
      title: matchedWindow.title,
      createdAt: new Date(),
      lastActivity: Date.now(),
      pid: pid ?? undefined,
    };

    this.sessions.set(sessionId, session);
    console.log(
      `🍎 [DesktopAutomationTerminalProvider] Created ${terminalApp} window with ID ${windowNumber} (PID: ${pid || 'unknown'})`
    );

    // Change to working directory if specified (DesktopService handles this when launching the window)
    if (!useDesktopLaunch && options?.workingDirectory) {
      await this.type(sessionId, `cd "${options.workingDirectory}"\r`, { pressEnter: false });
    }

    // Start live stream if agentId is available
    if (options?.agentId && options?.sessionId) {
      try {
        await this.startLiveStream(session);
      } catch (error) {
        console.warn('⚠️ [DesktopAutomationTerminalProvider] Failed to start live stream:', error);
      }
    }

    return this.sessionToInfo(session);
  }

  /**
   * Type text into the terminal using background input (no window activation required)
   */
  async type(
    sessionId: string,
    text: string,
    options?: TerminalTypeOptions
  ): Promise<TerminalTypeResult> {
    try {
      const session = this.sessions.get(sessionId);
      if (!session) {
        return { success: false, error: `Session ${sessionId} not found` };
      }

      session.lastActivity = Date.now();

      // Get PID if not already cached
      if (!session.pid) {
        session.pid = (await this.desktopService.getPidByBundleId(session.appId)) ?? undefined;
      }

      if (!session.pid) {
        // Fallback to legacy AppleScript method if PID not available
        console.warn(
          '⚠️ [DesktopAutomationTerminalProvider] PID not available, falling back to foreground typing'
        );
        return this.typeLegacy(session, text, options);
      }

      // Process text - handle \r for Enter
      let processedText = text;
      if (processedText.includes('\\r')) {
        processedText = processedText.replace(/\\r/g, '\r');
      }

      // Use background typing via CGEventPostToPid (non-disruptive)
      const result = await this.desktopService.typeToProcess(session.pid, processedText, {
        charDelayMs: options?.delay,
        pressEnter: options?.pressEnter && !text.endsWith('\r') && !text.endsWith('\\r'),
      });

      if (!result.success) {
        return { success: false, error: result.error || 'Background typing failed' };
      }

      return { success: true, typedText: text };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Legacy typing method using AppleScript (requires window activation)
   * Used as fallback when PID is not available
   */
  private async typeLegacy(
    session: DesktopAutomationTerminalSession,
    text: string,
    options?: TerminalTypeOptions
  ): Promise<TerminalTypeResult> {
    try {
      // Activate the terminal first (legacy requirement)
      const commands = this.getCommands(session.terminalApp);
      if (commands) {
        await this.runAppleScript(commands.activate());
        await new Promise(resolve => setTimeout(resolve, 100));
      }

      // Process text for AppleScript
      let processedText = text;
      if (processedText.includes('\\r') || processedText.includes('\r')) {
        processedText = processedText.replace(/\\r/g, '\r');
      }

      // Type using System Events
      if (options?.delay && options.delay > 0) {
        for (const char of text) {
          if (char === '\r') {
            await this.runAppleScript(`tell application "System Events" to key code 36`);
          } else {
            const escapedChar = char.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
            await this.runAppleScript(
              `tell application "System Events" to keystroke "${escapedChar}"`
            );
          }
          await new Promise(resolve => setTimeout(resolve, options.delay));
        }
      } else {
        const parts = processedText.split('\r');
        for (let i = 0; i < parts.length; i++) {
          if (parts[i].length > 0) {
            const escapedPart = parts[i].replace(/\\/g, '\\\\').replace(/"/g, '\\"');
            await this.runAppleScript(
              `tell application "System Events" to keystroke "${escapedPart}"`
            );
          }
          if (i < parts.length - 1) {
            await this.runAppleScript(`tell application "System Events" to key code 36`);
          }
        }
      }

      if (options?.pressEnter && !text.endsWith('\r') && !text.endsWith('\\r')) {
        await this.runAppleScript(`tell application "System Events" to key code 36`);
      }

      return { success: true, typedText: text };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Read terminal content
   */
  async readContent(sessionId: string, options?: TerminalReadOptions): Promise<TerminalReadResult> {
    try {
      const session = this.sessions.get(sessionId);
      if (!session) {
        return { success: false, error: `Session ${sessionId} not found` };
      }

      session.lastActivity = Date.now();

      const commands = this.getCommands(session.terminalApp);
      if (!commands) {
        return { success: false, error: `Unsupported terminal app: ${session.terminalApp}` };
      }

      const content = await this.runAppleScript(commands.getContents(session.windowNumber));

      // Optionally limit lines
      let processedContent = content;
      let lineCount = content.split('\n').length;

      if (options?.maxLines && options.maxLines > 0) {
        const lines = content.split('\n');
        if (lines.length > options.maxLines) {
          processedContent = lines.slice(-options.maxLines).join('\n');
          lineCount = options.maxLines;
        }
      }

      return {
        success: true,
        content: processedContent,
        lineCount,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Take a screenshot of the terminal
   */
  async screenshot(
    sessionId: string,
    savePath: string,
    options?: TerminalScreenshotOptions
  ): Promise<TerminalScreenshotResult> {
    try {
      const session = this.sessions.get(sessionId);
      if (!session) {
        return { success: false, error: `Session ${sessionId} not found` };
      }

      session.lastActivity = Date.now();

      const format = options?.format || 'png';
      const actualPath = savePath.endsWith(`.${format}`) ? savePath : `${savePath}.${format}`;

      // Ensure directory exists
      const dir = path.dirname(actualPath);
      fs.mkdirSync(dir, { recursive: true });

      // Parse numeric ID from window ID
      const numericId = this.parseWindowNumericId(session.cgWindowId);

      await this.desktopCapturer.captureWindowScreenshot(
        {
          id: session.cgWindowId,
          numericId: numericId ?? undefined,
          appId: session.appId,
          appName: session.appName,
          title: session.title,
        },
        actualPath,
        {
          format: format as 'png' | 'jpeg' | 'webp',
          quality: options?.quality,
          allowFocus: false,
        }
      );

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

  hasSession(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  getSessionInfo(sessionId: string): TerminalSessionInfo | null {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return null;
    }
    return this.sessionToInfo(session);
  }

  listSessions(): TerminalSessionInfo[] {
    return Array.from(this.sessions.values()).map(s => this.sessionToInfo(s));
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

    // Optionally close the terminal window
    // For now, we just detach without closing
    // const commands = this.getCommands(session.terminalApp);
    // if (commands && session.windowNumber) {
    //   await this.runAppleScript(commands.closeWindow(session.windowNumber));
    // }

    this.sessions.delete(sessionId);
    console.log(`🍎 [DesktopAutomationTerminalProvider] Closed session ${sessionId}`);
  }

  async closeAllSessions(): Promise<void> {
    const sessionIds = Array.from(this.sessions.keys());
    for (const sessionId of sessionIds) {
      await this.closeSession(sessionId);
    }
  }

  // Helper methods

  private getCommands(terminalApp: ExternalTerminalApp) {
    switch (terminalApp) {
      case 'terminal':
        return TERMINAL_COMMANDS.terminal;
      case 'iterm2':
        return TERMINAL_COMMANDS.iterm2;
      default:
        // For other terminals, we can only use generic System Events
        return null;
    }
  }

  private sessionToInfo(session: DesktopAutomationTerminalSession): TerminalSessionInfo {
    return {
      sessionId: session.sessionId,
      windowId: session.windowId,
      isActive: true,
      title: session.title,
      createdAt: session.createdAt,
      lastActivity: new Date(session.lastActivity),
      terminalApp: session.terminalApp,
      providerType: 'osa',
    };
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

  // Live Streaming Support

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

  async startLiveStream(session: DesktopAutomationTerminalSession): Promise<void> {
    if (session.liveStream) return;
    if (!session.agentId || !session.parentSessionId) return;

    const liveStreamController = this.getLiveStreamControllerService();
    if (!liveStreamController) return;

    const streamId = deriveTerminalStreamId(session.parentSessionId, session.cgWindowId);
    const windowName = session.title || `${session.appName} Terminal`;
    const now = Date.now();

    let resolvedIdentity: WindowIdentity | null = null;
    try {
      resolvedIdentity = await getWindowIdentity(session.cgWindowId);
    } catch {
      resolvedIdentity = null;
    }

    const identityAppId = resolvedIdentity?.appId ?? session.appId;
    const identityAppName = resolvedIdentity?.appName ?? session.appName;
    const identityWindowName = resolvedIdentity?.windowName ?? windowName;
    const identityIcon = resolvedIdentity?.appIcon ?? null;

    try {
      const streamEvent = {
        streamId,
        sessionId: session.parentSessionId,
        agentId: session.agentId,
        appId: identityAppId,
        appName: identityAppName,
        appIcon: identityIcon,
        windowId: session.cgWindowId,
        windowName: identityWindowName,
        timestamp: now,
        status: 'running' as const,
      };

      await liveStreamController.publishEvent(
        session.agentId,
        session.parentSessionId,
        streamEvent
      );
      await liveStreamController.persistStreamSnapshot({
        agentId: session.agentId,
        sessionId: session.parentSessionId,
        streamId,
        streamType: 'terminal',
        snapshot: { ...streamEvent, updatedAt: now, frames: [] },
      });

      const intervalId = setInterval(() => {
        void this.captureAndPublishFrame(session, streamId).catch(() => {});
      }, 2000);

      session.liveStream = { streamId, intervalId };
      void this.captureAndPublishFrame(session, streamId).catch(() => {});

      console.log(
        `🎥 [DesktopAutomationTerminalProvider] Live stream started for session ${session.sessionId}`
      );
    } catch (error) {
      console.warn(`⚠️ [DesktopAutomationTerminalProvider] Failed to start live stream:`, error);
    }
  }

  private async stopLiveStream(session: DesktopAutomationTerminalSession): Promise<void> {
    if (!session.liveStream) return;
    if (!session.agentId || !session.parentSessionId) return;

    const { streamId, intervalId } = session.liveStream;
    session.liveStream = undefined;
    clearInterval(intervalId);

    const liveStreamController = this.getLiveStreamControllerService();
    if (liveStreamController) {
      await liveStreamController.publishEvent(session.agentId, session.parentSessionId, {
        streamId,
        sessionId: session.parentSessionId,
        agentId: session.agentId,
        appId: session.appId,
        appName: session.appName,
        windowId: session.cgWindowId,
        windowName: session.title || `${session.appName} Terminal`,
        timestamp: Date.now(),
        status: 'ended',
      });
    }

    console.log(
      `🎥 [DesktopAutomationTerminalProvider] Live stream stopped for session ${session.sessionId}`
    );
  }

  private async captureAndPublishFrame(
    session: DesktopAutomationTerminalSession,
    streamId: string
  ): Promise<void> {
    if (!session.agentId || !session.parentSessionId) return;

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
        session.parentSessionId,
        'terminals',
        `terminal-${session.cgWindowId}`,
        'live-stream',
        'terminal',
        streamId
      );
      fs.mkdirSync(framesDir, { recursive: true });

      const filename = `frame-${timestamp}-${Math.random().toString(36).slice(2, 8)}.jpg`;
      const framePath = path.join(framesDir, filename);

      // Capture the terminal window
      const numericId = this.parseWindowNumericId(session.cgWindowId);
      try {
        await this.desktopCapturer.captureWindowScreenshot(
          {
            id: session.cgWindowId,
            numericId: numericId ?? undefined,
            appId: session.appId,
            appName: session.appName,
            title: session.title,
          },
          framePath,
          {
            format: 'jpeg',
            quality: 85,
            allowFocus: false,
          }
        );
      } catch {
        // Window not visible, skip frame
        return;
      }

      if (!fs.existsSync(framePath) || fs.statSync(framePath).size === 0) {
        if (fs.existsSync(framePath)) fs.unlinkSync(framePath);
        return;
      }

      // Update title
      try {
        const commands = this.getCommands(session.terminalApp);
        if (commands) {
          session.title = await this.runAppleScript(commands.getTitle(session.windowNumber));
        }
      } catch {}

      const assetPath = `${APP_SCHEME}://session/agents/${session.agentId}/sessions/${session.parentSessionId}/terminals/terminal-${session.cgWindowId}/live-stream/terminal/${encodeURIComponent(streamId)}/${filename}`;
      const windowName = session.title || `${session.appName} Terminal`;
      const frameEntry: VisualFrame = { type: 'visual', path: assetPath, timestamp };

      streamStateRepository.updateStream(session.agentId, session.parentSessionId, streamId, {
        updatedAt: timestamp,
        windowName,
        frames: [frameEntry],
      });

      await liveStreamController.publishEvent(session.agentId, session.parentSessionId, {
        streamId,
        sessionId: session.parentSessionId,
        agentId: session.agentId,
        appId: session.appId,
        appName: session.appName,
        windowId: session.cgWindowId,
        windowName,
        timestamp,
        status: 'running',
        frames: [frameEntry],
      });
    } catch {}
  }
}
