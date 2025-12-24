/**
 * DesktopAutomationBrowserProvider - Browser automation via DesktopService
 *
 * This provider implements IBrowserProvider using the DesktopService abstraction
 * to control browsers like Chrome and Safari. It's used for "no-sandbox"
 * profiles where the user wants to use their existing browser with logged-in sessions.
 *
 * Benefits:
 * - Uses user's existing browser profile (no isolation)
 * - Lightweight, no Playwright dependency
 * - Works with already logged-in sessions
 * - Uses DesktopService abstraction for platform-specific automation
 *
 * Limitations:
 * - Background input currently macOS only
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
import { PathManager } from '../../../utils/path-manager';
import { DesktopService } from '../desktop-automation-service';
import type { LiveStreamControllerService } from '../../live-stream/live-stream-controller-service';
import type { StreamStateRepository } from '../../live-stream/stream-state-repository';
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
import { WindowRecordingService } from '../window/window-recording-service';
import { DesktopCaptureTarget, WindowManagementService, getWindowIdentity } from '../window';
import { WindowSelectionService } from '../window/window-selection-service';
import { ensureFinalExpressionReturns } from './javascript-expression-utils';

const execAsync = promisify(exec);
const TAB_HEADER_DELIMITER = '__AGLIT_TAB_HEADER__';
const TAB_ROW_DELIMITER = '__AGLIT_TAB_ROW__';
const TAB_VALUE_DELIMITER = '__AGLIT_TAB_VALUE__';

// =============================================================================
// Browser Types and AppleScript Commands (merged from osa-browser-commands.ts)
// =============================================================================

/**
 * Supported browser types for desktop automation
 */
export type SupportedBrowserType = 'chrome' | 'safari' | 'firefox' | 'edge';
/** @deprecated Use SupportedBrowserType instead */
export type OSABrowserType = SupportedBrowserType;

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
  getTabs?: (windowId?: number) => string;
  newTab?: (url?: string, windowId?: number) => string;
  closeTab?: (windowId?: number) => string;
  switchTab?: (tabIndex: number, windowId?: number) => string;
}

const BROWSER_COMMANDS: Record<SupportedBrowserType, BrowserAppleScriptCommands> = {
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
    executeJs: (code: string, windowId?: number) => {
      // Use base64 encoding to avoid all escaping issues with AppleScript
      // Base64 only contains A-Z, a-z, 0-9, +, /, = - no special characters to escape
      const base64 = Buffer.from(code).toString('base64');
      const evalCode = `eval(atob('${base64}'))`;
      return windowId
        ? `tell application "Google Chrome"
            set theWindow to first window whose id is ${windowId}
            tell active tab of theWindow to execute javascript "${evalCode}"
          end tell`
        : `tell application "Google Chrome" to execute front window's active tab javascript "${evalCode}"`;
    },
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
    getTabs: (windowId?: number) =>
      windowId
        ? `tell application "Google Chrome"
            set theWindow to first window whose id is ${windowId}
            set tabList to {}
            set tabIndex to 1
            repeat with t in tabs of theWindow
              set end of tabList to {windowId:${windowId}, tabIndex:tabIndex, tabUrl:URL of t, tabTitle:title of t}
              set tabIndex to tabIndex + 1
            end repeat
            return tabList
          end tell`
        : `tell application "Google Chrome"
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
    newTab: (url?: string, windowId?: number) =>
      windowId
        ? url
          ? `tell application "Google Chrome"
              set theWindow to first window whose id is ${windowId}
              tell theWindow to make new tab with properties {URL:"${url}"}
            end tell`
          : `tell application "Google Chrome"
              set theWindow to first window whose id is ${windowId}
              tell theWindow to make new tab
            end tell`
        : url
          ? `tell application "Google Chrome" to tell front window to make new tab with properties {URL:"${url}"}`
          : `tell application "Google Chrome" to tell front window to make new tab`,
    closeTab: (windowId?: number) =>
      windowId
        ? `tell application "Google Chrome"
            set theWindow to first window whose id is ${windowId}
            tell theWindow to close active tab
          end tell`
        : `tell application "Google Chrome" to close active tab of front window`,
    switchTab: (tabIndex: number, windowId?: number) =>
      windowId
        ? `tell application "Google Chrome"
            set theWindow to first window whose id is ${windowId}
            set active tab index of theWindow to ${tabIndex}
          end tell`
        : `tell application "Google Chrome" to set active tab index of front window to ${tabIndex}`,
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
    executeJs: (code: string, windowId?: number) => {
      // Use base64 encoding to avoid all escaping issues with AppleScript
      const base64 = Buffer.from(code).toString('base64');
      const evalCode = `eval(atob('${base64}'))`;
      return windowId
        ? `tell application "Safari"
            set theWindow to first window whose id is ${windowId}
            do JavaScript "${evalCode}" in current tab of theWindow
          end tell`
        : `tell application "Safari" to do JavaScript "${evalCode}" in current tab of front window`;
    },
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
    getTabs: (windowId?: number) =>
      windowId
        ? `tell application "Safari"
            set theWindow to first window whose id is ${windowId}
            set tabList to {}
            set tabIndex to 1
            repeat with t in tabs of theWindow
              set end of tabList to {windowId:${windowId}, tabIndex:tabIndex, tabUrl:URL of t, tabTitle:name of t}
              set tabIndex to tabIndex + 1
            end repeat
            return tabList
          end tell`
        : `tell application "Safari"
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
    newTab: (url?: string, windowId?: number) =>
      windowId
        ? url
          ? `tell application "Safari"
              set theWindow to first window whose id is ${windowId}
              tell theWindow to set current tab to (make new tab with properties {URL:"${url}"})
            end tell`
          : `tell application "Safari"
              set theWindow to first window whose id is ${windowId}
              tell theWindow to set current tab to (make new tab)
            end tell`
        : url
          ? `tell application "Safari" to tell front window to set current tab to (make new tab with properties {URL:"${url}"})`
          : `tell application "Safari" to tell front window to set current tab to (make new tab)`,
    closeTab: (windowId?: number) =>
      windowId
        ? `tell application "Safari"
            set theWindow to first window whose id is ${windowId}
            tell theWindow to close current tab
          end tell`
        : `tell application "Safari" to close current tab of front window`,
    switchTab: (tabIndex: number, windowId?: number) =>
      windowId
        ? `tell application "Safari"
            set theWindow to first window whose id is ${windowId}
            set current tab of theWindow to tab ${tabIndex} of theWindow
          end tell`
        : `tell application "Safari" to set current tab of front window to tab ${tabIndex} of front window`,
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
    getTabs: () =>
      `tell application "System Events" to tell process "Firefox" to get name of every window`,
    newTab: (url?: string) =>
      url
        ? `tell application "Firefox" to open location "${url}"`
        : `tell application "Firefox" to activate`,
    closeTab: () =>
      `tell application "System Events" to tell process "Firefox" to keystroke "w" using command down`,
    switchTab: (tabIndex: number) =>
      `tell application "System Events" to tell process "Firefox" to keystroke "${tabIndex}" using command down`,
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
    executeJs: (code: string, windowId?: number) => {
      // Use base64 encoding to avoid all escaping issues with AppleScript
      const base64 = Buffer.from(code).toString('base64');
      const evalCode = `eval(atob('${base64}'))`;
      return windowId
        ? `tell application "Microsoft Edge"
            set theWindow to first window whose id is ${windowId}
            tell active tab of theWindow to execute javascript "${evalCode}"
          end tell`
        : `tell application "Microsoft Edge" to execute front window's active tab javascript "${evalCode}"`;
    },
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
    getTabs: (windowId?: number) =>
      windowId
        ? `tell application "Microsoft Edge"
            set theWindow to first window whose id is ${windowId}
            set tabList to {}
            set tabIndex to 1
            repeat with t in tabs of theWindow
              set end of tabList to {windowId:${windowId}, tabIndex:tabIndex, tabUrl:URL of t, tabTitle:title of t}
              set tabIndex to tabIndex + 1
            end repeat
            return tabList
          end tell`
        : `tell application "Microsoft Edge"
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
    newTab: (url?: string, windowId?: number) =>
      windowId
        ? url
          ? `tell application "Microsoft Edge"
              set theWindow to first window whose id is ${windowId}
              tell theWindow to make new tab with properties {URL:"${url}"}
            end tell`
          : `tell application "Microsoft Edge"
              set theWindow to first window whose id is ${windowId}
              tell theWindow to make new tab
            end tell`
        : url
          ? `tell application "Microsoft Edge" to tell front window to make new tab with properties {URL:"${url}"}`
          : `tell application "Microsoft Edge" to tell front window to make new tab`,
    closeTab: (windowId?: number) =>
      windowId
        ? `tell application "Microsoft Edge"
            set theWindow to first window whose id is ${windowId}
            tell theWindow to close active tab
          end tell`
        : `tell application "Microsoft Edge" to close active tab of front window`,
    switchTab: (tabIndex: number, windowId?: number) =>
      windowId
        ? `tell application "Microsoft Edge"
            set theWindow to first window whose id is ${windowId}
            set active tab index of theWindow to ${tabIndex}
          end tell`
        : `tell application "Microsoft Edge" to set active tab index of front window to ${tabIndex}`,
  },
};

const BROWSER_APP_NAMES: Record<SupportedBrowserType, string> = {
  chrome: 'Google Chrome',
  safari: 'Safari',
  firefox: 'Firefox',
  edge: 'Microsoft Edge',
};

const BROWSER_BUNDLE_IDS: Record<SupportedBrowserType, string> = {
  chrome: 'com.google.Chrome',
  safari: 'com.apple.Safari',
  firefox: 'org.mozilla.firefox',
  edge: 'com.microsoft.edgemac',
};

/**
 * Get bundle ID for a browser type
 */
export function getBrowserBundleId(browserType: SupportedBrowserType): string {
  return BROWSER_BUNDLE_IDS[browserType];
}

/**
 * Get app name for a browser type
 */
export function getBrowserAppName(browserType: SupportedBrowserType): string {
  return BROWSER_APP_NAMES[browserType];
}

// Re-export for backwards compatibility
export { BROWSER_COMMANDS, BROWSER_APP_NAMES, BROWSER_BUNDLE_IDS };
export type { BrowserAppleScriptCommands };

// =============================================================================
// End of merged browser commands
// =============================================================================

interface DesktopTabEntry {
  index: number;
  url: string;
  title: string;
}

interface DesktopAutomationBrowserSession {
  sessionId: string;
  /** Unified window identifier (CGWindowNumber-based, e.g., "window:1234:0") */
  windowId: string;
  agentId: string;
  browserType: OSABrowserType;
  /** Internal: AppleScript window ID for controlling the window - macOS specific */
  osaWindowId?: number;
  netLogPath?: string; // Path to Chrome network log file (if net-log capture is enabled)
  createdAt: Date;
  lastActivity: number;
  currentUrl?: string;
  currentTitle?: string;
  consoleLogs: BrowserProviderConsoleLogEntry[];
  userActions: Array<{ timestamp: number; action: string; value?: string; url?: string }>;
  networkLogs: BrowserProviderNetworkLogEntry[]; // Parsed network logs from Chrome net-log
  navigationTimeoutMs?: number;
}

@singleton()
export class DesktopAutomationBrowserProvider implements IBrowserProvider {
  private sessions: Map<string, DesktopAutomationBrowserSession> = new Map();
  private windowManager: WindowManagementService;
  private windowSelection: WindowSelectionService;
  private desktopCapturer: WindowRecordingService;

  constructor() {
    this.windowManager = container.resolve(WindowManagementService);
    this.windowSelection = container.resolve(WindowSelectionService);
    this.desktopCapturer = container.resolve(WindowRecordingService);
    if (process.platform === 'darwin') {
      console.log('🍎 [DesktopAutomationBrowserProvider] Initialized for macOS');
    } else {
      console.warn('⚠️ [DesktopAutomationBrowserProvider] OSA browser only available on macOS');
    }
  }

  private getSessionOrThrow(sessionId: string): DesktopAutomationBrowserSession {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Desktop browser session not found: ${sessionId}`);
    }
    return session;
  }

  private assertTabSupport(session: DesktopAutomationBrowserSession): void {
    if (session.browserType !== 'chrome') {
      throw new Error(
        'Browser tab management is currently only supported for Chrome desktop sessions.'
      );
    }
    if (typeof session.osaWindowId !== 'number') {
      throw new Error(
        'Browser window handle is not available for this session yet. Re-run navigate to continue.'
      );
    }
  }

  private parseTabEnumerationPayload(raw: string): {
    activeIndex: number;
    tabs: DesktopTabEntry[];
  } {
    if (!raw) {
      return { activeIndex: 0, tabs: [] };
    }

    if (raw.startsWith(`ERROR${TAB_VALUE_DELIMITER}`)) {
      const errorMessage = raw.slice(`ERROR${TAB_VALUE_DELIMITER}`.length).trim();
      throw new Error(errorMessage || 'Unexpected AppleScript error while enumerating tabs.');
    }

    const headerSplitIndex = raw.indexOf(TAB_HEADER_DELIMITER);
    if (headerSplitIndex < 0) {
      return { activeIndex: 0, tabs: [] };
    }

    const activePart = raw.slice(0, headerSplitIndex).trim();
    const rowsPayload = raw.slice(headerSplitIndex + TAB_HEADER_DELIMITER.length);
    const parsedActive = Number.parseInt(activePart, 10);
    const activeIndex = Number.isFinite(parsedActive) ? Math.max(0, parsedActive - 1) : 0;

    if (!rowsPayload) {
      return { activeIndex, tabs: [] };
    }

    const rows = rowsPayload.split(TAB_ROW_DELIMITER).filter(Boolean);
    const tabs: DesktopTabEntry[] = [];
    for (const row of rows) {
      const [indexPart = '', url = '', title = ''] = row.split(TAB_VALUE_DELIMITER);
      const parsedIndex = Number.parseInt(indexPart, 10);
      if (!Number.isFinite(parsedIndex)) {
        continue;
      }
      tabs.push({
        index: Math.max(0, parsedIndex - 1),
        url: url ?? '',
        title: title ?? '',
      });
    }

    return { activeIndex, tabs };
  }

  private parseTabOperationPayload(raw: string): {
    index: number;
    url: string;
    title: string;
    remaining?: number;
  } {
    if (!raw) {
      throw new Error('Browser did not respond to tab command.');
    }
    if (raw.startsWith(`ERROR${TAB_VALUE_DELIMITER}`)) {
      const errorMessage = raw.slice(`ERROR${TAB_VALUE_DELIMITER}`.length).trim();
      throw new Error(errorMessage || 'Browser reported an unknown error.');
    }
    const parts = raw.split(TAB_VALUE_DELIMITER);
    const [indexPart = '0', url = '', title = '', remainingPart] = parts;
    const parsedIndex = Number.parseInt(indexPart, 10);
    const normalizedIndex = Number.isFinite(parsedIndex) ? Math.max(0, parsedIndex - 1) : 0;
    const remaining = remainingPart !== undefined ? Number.parseInt(remainingPart, 10) : undefined;
    return {
      index: normalizedIndex,
      url: url ?? '',
      title: title ?? '',
      remaining: Number.isFinite(remaining ?? NaN) ? (remaining as number) : undefined,
    };
  }

  private async enumerateTabs(
    session: DesktopAutomationBrowserSession
  ): Promise<{ activeIndex: number; tabs: DesktopTabEntry[] }> {
    this.assertTabSupport(session);
    const windowId = session.osaWindowId as number;
    const script = `
set headerDelimiter to "${TAB_HEADER_DELIMITER}"
set rowDelimiter to "${TAB_ROW_DELIMITER}"
set valueDelimiter to "${TAB_VALUE_DELIMITER}"
set joinedTabs to ""
set activeIndex to 0
try
  tell application "Google Chrome"
    set targetWindow to first window whose id is ${windowId}
    set activeIndex to active tab index of targetWindow
    set tabIndex to 1
    repeat with t in tabs of targetWindow
      set tabUrl to ""
      try
        set tabUrl to URL of t
      end try
      set tabTitle to ""
      try
        set tabTitle to title of t
      end try
      set entry to (tabIndex as string) & valueDelimiter & tabUrl & valueDelimiter & tabTitle
      if joinedTabs = "" then
        set joinedTabs to entry
      else
        set joinedTabs to joinedTabs & rowDelimiter & entry
      end if
      set tabIndex to tabIndex + 1
    end repeat
  end tell
on error errMsg
  return "ERROR" & valueDelimiter & errMsg
end try
return (activeIndex as string) & headerDelimiter & joinedTabs
`;
    const raw = await this.runAppleScript(script);
    return this.parseTabEnumerationPayload(raw);
  }

  async listTabs(
    sessionId: string
  ): Promise<Array<{ index: number; url: string; title: string; isActive: boolean }>> {
    const session = this.getSessionOrThrow(sessionId);
    const { activeIndex, tabs } = await this.enumerateTabs(session);
    return tabs.map(entry => ({
      index: entry.index,
      url: entry.url,
      title: entry.title,
      isActive: entry.index === activeIndex,
    }));
  }

  async createNewTab(
    sessionId: string,
    url?: string
  ): Promise<{ success: boolean; pageIndex: number; url: string; title: string }> {
    const session = this.getSessionOrThrow(sessionId);
    this.assertTabSupport(session);
    const windowId = session.osaWindowId as number;
    const escapedUrl = url ? url.replace(/\\/g, '\\\\').replace(/"/g, '\\"') : '';
    const openTabCommand = url
      ? `tell theWindow to make new tab with properties {URL:"${escapedUrl}"}`
      : `tell theWindow to make new tab`;

    const script = `
set valueDelimiter to "${TAB_VALUE_DELIMITER}"
try
  tell application "Google Chrome"
    set theWindow to first window whose id is ${windowId}
    ${openTabCommand}
    delay 0.2
    set activeIndex to active tab index of theWindow
    set activeTab to active tab of theWindow
    set tabUrl to ""
    try
      set tabUrl to URL of activeTab
    end try
    set tabTitle to ""
    try
      set tabTitle to title of activeTab
    end try
  end tell
on error errMsg
  return "ERROR" & valueDelimiter & errMsg
end try
return (activeIndex as string) & valueDelimiter & tabUrl & valueDelimiter & tabTitle
`;

    const raw = await this.runAppleScript(script);
    const parsed = this.parseTabOperationPayload(raw);
    session.lastActivity = Date.now();
    session.currentUrl = parsed.url;
    session.currentTitle = parsed.title;
    return {
      success: true,
      pageIndex: parsed.index,
      url: parsed.url,
      title: parsed.title,
    };
  }

  async triggerDownload(
    sessionId: string,
    url: string,
    options?: { newTab?: boolean }
  ): Promise<{ success: boolean }> {
    const session = this.getSessionOrThrow(sessionId);
    if (options?.newTab) {
      await this.createNewTab(sessionId, url);
      return { success: true };
    }

    const navigateOptions: BrowserProviderNavigateOptions = {
      browserType: session.browserType,
      agentId: session.agentId,
    };
    const navResult = await this.navigate(sessionId, url, navigateOptions);
    if (!navResult.success) {
      throw new Error(navResult.error || 'Failed to trigger download');
    }
    return { success: true };
  }

  async switchToTab(
    sessionId: string,
    tabIndex: number
  ): Promise<{ success: boolean; url: string; title: string }> {
    const session = this.getSessionOrThrow(sessionId);
    this.assertTabSupport(session);
    const windowId = session.osaWindowId as number;
    const appleIndex = Math.max(0, tabIndex) + 1;
    const script = `
set valueDelimiter to "${TAB_VALUE_DELIMITER}"
set activeIndex to 0
set tabUrl to ""
set tabTitle to ""
try
  tell application "Google Chrome"
    set theWindow to first window whose id is ${windowId}
    set tabCount to count of tabs of theWindow
    if ${appleIndex} > tabCount or ${appleIndex} < 1 then error "Tab index out of range"
    set active tab index of theWindow to ${appleIndex}
    set activeIndex to active tab index of theWindow
    try
      set tabUrl to URL of active tab of theWindow
    end try
    try
      set tabTitle to title of active tab of theWindow
    end try
  end tell
on error errMsg
  return "ERROR" & valueDelimiter & errMsg
end try
return (activeIndex as string) & valueDelimiter & tabUrl & valueDelimiter & tabTitle
`;
    const raw = await this.runAppleScript(script);
    const parsed = this.parseTabOperationPayload(raw);
    session.lastActivity = Date.now();
    session.currentUrl = parsed.url;
    session.currentTitle = parsed.title;
    return {
      success: true,
      url: parsed.url,
      title: parsed.title,
    };
  }

  async closeTab(
    sessionId: string,
    tabIndex: number
  ): Promise<{ success: boolean; remainingTabs: number; url?: string; title?: string }> {
    const session = this.getSessionOrThrow(sessionId);
    this.assertTabSupport(session);
    const windowId = session.osaWindowId as number;
    const appleIndex = Math.max(0, tabIndex) + 1;
    const script = `
set valueDelimiter to "${TAB_VALUE_DELIMITER}"
set remainingTabs to 0
set activeIndex to 0
set tabUrl to ""
set tabTitle to ""
try
  tell application "Google Chrome"
    set theWindow to first window whose id is ${windowId}
    set tabCount to count of tabs of theWindow
    if ${appleIndex} > tabCount or ${appleIndex} < 1 then error "Tab index out of range"
    set active tab index of theWindow to ${appleIndex}
    close active tab of theWindow
    set remainingTabs to count of tabs of theWindow
    if remainingTabs > 0 then
      try
        set tabUrl to URL of active tab of theWindow
      end try
      try
        set tabTitle to title of active tab of theWindow
      end try
      set activeIndex to active tab index of theWindow
    end if
  end tell
on error errMsg
  return "ERROR" & valueDelimiter & errMsg
end try
return (activeIndex as string) & valueDelimiter & tabUrl & valueDelimiter & tabTitle & valueDelimiter & (remainingTabs as string)
`;
    const raw = await this.runAppleScript(script);
    const parsed = this.parseTabOperationPayload(raw);
    session.lastActivity = Date.now();
    session.currentUrl = parsed.url ?? session.currentUrl;
    session.currentTitle = parsed.title ?? session.currentTitle;
    return {
      success: true,
      remainingTabs: parsed.remaining ?? 0,
      url: parsed.url,
      title: parsed.title,
    };
  }

  getCapabilities(): BrowserProviderCapabilities {
    return {
      networkLogging: true, // Available via Chrome --log-net-log flag
      consoleLogging: true, // Via injected script
      tracing: false,
      liveStreaming: true, // Enabled via ToolExecutionStreamingInterceptor
      multipleTabs: true,
      cookiesManagement: false, // Not easily available
      headless: false,
      providerType: 'osa',
    };
  }

  /**
   * Execute an AppleScript command.
   * Automatically detects accessibility permission errors and requests permissions.
   */
  private async runAppleScript(
    script: string,
    timeoutMs: number = 10000,
    options?: { retryOnPermissionError?: boolean }
  ): Promise<string> {
    if (process.platform !== 'darwin') {
      throw new Error('OSA browser is only available on macOS');
    }

    const retryOnPermissionError = options?.retryOnPermissionError ?? true;

    const executeScript = async (): Promise<string> => {
      const { stdout, stderr } = await execAsync(
        `osascript -e '${script.replace(/'/g, "'\"'\"'")}'`,
        { timeout: timeoutMs }
      );
      if (stderr && stderr.trim().length > 0) {
        console.warn(`⚠️ [DesktopAutomationBrowserProvider] AppleScript stderr: ${stderr}`);
      }
      return stdout.trim();
    };

    try {
      return await executeScript();
    } catch (error: any) {
      // execAsync errors include stdout/stderr as properties
      const stderr = error.stderr?.trim() || '';
      const stdout = error.stdout?.trim() || '';
      const code = error.code;
      const baseMessage = error.message || String(error);

      // Check if this is an accessibility permission error
      const { PermissionManager } = await import('../../../utils/permission-manager');
      const fullErrorText = `${baseMessage} ${stderr} ${stdout}`;

      if (PermissionManager.isAccessibilityError(fullErrorText)) {
        console.warn(
          '⚠️ [DesktopAutomationBrowserProvider] Accessibility permission denied, requesting permissions...'
        );

        // Open accessibility settings
        await PermissionManager.openAccessibilitySettings();

        if (retryOnPermissionError) {
          // Wait briefly for user to potentially grant permission, then retry once
          console.log(
            '⏳ [DesktopAutomationBrowserProvider] Waiting for accessibility permissions...'
          );
          await new Promise(resolve => setTimeout(resolve, 3000));

          // Check if permission was granted
          const status = await PermissionManager.checkAccessibilityStatus();
          if (status === 'granted') {
            console.log(
              '✅ [DesktopAutomationBrowserProvider] Accessibility granted, retrying operation...'
            );
            try {
              return await executeScript();
            } catch (retryError: any) {
              // Don't throw accessibility error on retry - give a clearer message
              throw new Error(
                'Operation failed after permission grant. Please try again or check System Settings > Privacy & Security > Accessibility.'
              );
            }
          }
        }

        // Permission not granted - provide helpful error message
        throw new Error(
          'Accessibility permission required. Please grant Aglit AI access in System Settings > Privacy & Security > Accessibility, then try again.'
        );
      }

      // Build detailed error message for non-permission errors
      const details: string[] = [];
      if (stderr) details.push(`stderr: ${stderr}`);
      if (stdout) details.push(`stdout: ${stdout}`);
      if (code !== undefined) details.push(`exit code: ${code}`);

      const errorMessage =
        details.length > 0 ? `${baseMessage} (${details.join(', ')})` : baseMessage;

      console.error(`❌ [DesktopAutomationBrowserProvider] AppleScript error: ${errorMessage}`);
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
   * Ensure window is not minimized before capture.
   * ScreenCaptureKit cannot capture minimized windows (returns black/empty frames).
   */
  private async ensureWindowNotMinimized(
    browserType: OSABrowserType,
    windowId?: number
  ): Promise<void> {
    if (!windowId) return;

    try {
      const appName = BROWSER_APP_NAMES[browserType];
      // Check if window is miniaturized and unminimize if so
      const script = `tell application "${appName}"
        try
          set theWindow to first window whose id is ${windowId}
          if miniaturized of theWindow then
            set miniaturized of theWindow to false
            delay 0.3
          end if
        end try
      end tell`;
      await this.runAppleScript(script, 5000);
    } catch (error) {
      // Ignore errors - window might not exist or app doesn't support miniaturized property
      console.warn(
        `⚠️ [DesktopAutomationBrowserProvider] Could not check/unminimize window:`,
        error instanceof Error ? error.message : error
      );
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

  private async deriveWindowIdentity(
    appleScriptWindowId?: number | string,
    bundleId?: string,
    _browserType?: OSABrowserType
  ): Promise<string | null> {
    // AppleScript window IDs are NOT the same as CGWindowNumbers.
    // We use the Accessibility API to translate: find the window index in AppleScript,
    // then use _AXUIElementGetWindow to get the CGWindowID at that index.
    if (appleScriptWindowId !== undefined && bundleId) {
      const osaId =
        typeof appleScriptWindowId === 'string'
          ? parseInt(appleScriptWindowId, 10)
          : appleScriptWindowId;

      if (!isNaN(osaId)) {
        try {
          const cgWindowId = await this.getCGWindowIdFromAppleScriptId(osaId, bundleId);
          if (cgWindowId) {
            console.log(
              `🍎 [DesktopAutomationBrowserProvider] Translated AppleScript window ${osaId} to CGWindowNumber ${cgWindowId}`
            );
            return cgWindowId;
          }
        } catch (error) {
          console.warn(
            `[DesktopAutomationBrowserProvider] Failed to translate AppleScript ID to CGWindowID:`,
            error
          );
        }
      }
    }

    // Fallback: Try resolveWindow (may return frontmost window if no match)
    const windowInfo = await this.windowManager.resolveWindow(appleScriptWindowId, bundleId);
    if (windowInfo?.id && typeof windowInfo.id === 'string') {
      const trimmed = windowInfo.id.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
    return null;
  }

  /**
   * Translate AppleScript window ID to CGWindowID using the Accessibility API.
   *
   * AppleScript and CGWindowList use completely different ID spaces:
   * - AppleScript IDs are app-specific (e.g., 644871363)
   * - CGWindowNumbers are system-wide (e.g., 120974)
   *
   * The translation works by:
   * 1. Getting the target window's bounds from AppleScript (bounds are reliable identifiers)
   * 2. Iterating through all AX windows and finding the one with matching bounds
   * 3. Calling _AXUIElementGetWindow to get the CGWindowID
   *
   * NOTE: We match by bounds instead of by index because AppleScript window order
   * and AX API (kAXWindowsAttribute) window order are NOT guaranteed to be the same!
   */
  private async getCGWindowIdFromAppleScriptId(
    appleScriptWindowId: number,
    bundleId: string
  ): Promise<string | null> {
    // Get the app name from bundle ID (e.g., "com.google.Chrome" -> "Google Chrome")
    const appName = this.getAppNameFromBundleId(bundleId);

    // Step 1: Get the window bounds from AppleScript (more reliable than index)
    const boundsScript = `tell application "${appName}"
      set windowCount to count of windows
      repeat with i from 1 to windowCount
        set wid to id of window i as integer
        if wid is ${appleScriptWindowId} then
          set b to bounds of window i
          return (item 1 of b as string) & "," & (item 2 of b as string) & "," & (item 3 of b as string) & "," & (item 4 of b as string)
        end if
      end repeat
      return ""
    end tell`;

    const boundsStr = await this.runAppleScript(boundsScript);
    if (!boundsStr || boundsStr.trim() === '') {
      console.warn(
        `[DesktopAutomationBrowserProvider] Could not find AppleScript window bounds for ID ${appleScriptWindowId}`
      );
      return null;
    }

    const [x1, y1, x2, y2] = boundsStr.split(',').map(s => parseInt(s.trim(), 10));
    if ([x1, y1, x2, y2].some(v => isNaN(v))) {
      console.warn(
        `[DesktopAutomationBrowserProvider] Invalid bounds from AppleScript: ${boundsStr}`
      );
      return null;
    }

    // AppleScript bounds are [left, top, right, bottom], convert to [x, y, width, height]
    const targetX = x1;
    const targetY = y1;
    const targetWidth = x2 - x1;
    const targetHeight = y2 - y1;

    // Step 2: Use Swift + Accessibility API to find the window by bounds and get its CGWindowID
    const swiftScript = `
import Cocoa
import ApplicationServices

@_silgen_name("_AXUIElementGetWindow")
func _AXUIElementGetWindow(_ element: AXUIElement, _ windowID: UnsafeMutablePointer<CGWindowID>) -> AXError

let apps = NSRunningApplication.runningApplications(withBundleIdentifier: "${bundleId}")
guard let app = apps.first else {
    print("ERROR:App not found")
    exit(1)
}

let appRef = AXUIElementCreateApplication(app.processIdentifier)
var windowsValue: CFTypeRef?
AXUIElementCopyAttributeValue(appRef, kAXWindowsAttribute as CFString, &windowsValue)

guard let windows = windowsValue as? [AXUIElement] else {
    print("ERROR:Could not get windows")
    exit(1)
}

// Target bounds to match (with tolerance for minor differences)
let targetX = ${targetX}
let targetY = ${targetY}
let targetWidth = ${targetWidth}
let targetHeight = ${targetHeight}
let tolerance = 5  // Allow 5 pixel tolerance for rounding differences

for window in windows {
    var positionValue: CFTypeRef?
    var sizeValue: CFTypeRef?

    AXUIElementCopyAttributeValue(window, kAXPositionAttribute as CFString, &positionValue)
    AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &sizeValue)

    guard let positionVal = positionValue,
          let sizeVal = sizeValue else {
        continue
    }

    var point = CGPoint.zero
    var size = CGSize.zero
    AXValueGetValue(positionVal as! AXValue, .cgPoint, &point)
    AXValueGetValue(sizeVal as! AXValue, .cgSize, &size)

    // Check if bounds match within tolerance
    let xMatch = abs(Int(point.x) - targetX) <= tolerance
    let yMatch = abs(Int(point.y) - targetY) <= tolerance
    let wMatch = abs(Int(size.width) - targetWidth) <= tolerance
    let hMatch = abs(Int(size.height) - targetHeight) <= tolerance

    if xMatch && yMatch && wMatch && hMatch {
        var cgWindowId: CGWindowID = 0
        let result = _AXUIElementGetWindow(window, &cgWindowId)
        if result == .success && cgWindowId > 0 {
            print(cgWindowId)
            exit(0)
        }
    }
}

print("ERROR:No matching window found")
exit(1)
`;

    try {
      const result = await this.runSwiftScript(swiftScript, 10000);
      if (result.startsWith('ERROR:')) {
        console.warn(`[DesktopAutomationBrowserProvider] Swift error: ${result}`);
        // Fall through to screen-capture-helper fallback below
      } else {
        const cgWindowId = parseInt(result, 10);
        if (!isNaN(cgWindowId) && cgWindowId > 0) {
          return String(cgWindowId);
        }
      }
    } catch (error) {
      console.warn(`[DesktopAutomationBrowserProvider] Swift script failed:`, error);
      // Fall through to screen-capture-helper fallback below
    }

    // Fallback: Use screen-capture-helper to find the window by matching bounds
    // This is more reliable than the inline Swift script since the helper is already compiled
    return this.findCGWindowIdViaScreenCaptureKit(bundleId, targetX, targetY, targetWidth, targetHeight);
  }

  /**
   * Fallback method to find CGWindowID using screen-capture-helper's listWindows.
   * This is used when the inline Swift script fails (compilation timeout, permission issues, etc.)
   */
  private async findCGWindowIdViaScreenCaptureKit(
    bundleId: string,
    targetX: number,
    targetY: number,
    targetWidth: number,
    targetHeight: number,
    tolerance: number = 5
  ): Promise<string | null> {
    try {
      const windowRecordingService = this.desktopCapturer;
      if (!windowRecordingService) {
        console.warn('[DesktopAutomationBrowserProvider] WindowRecordingService not available for SCK fallback');
        return null;
      }

      const sckResult = await windowRecordingService.listWindowsViaScreenCaptureKit({ includeOffScreen: true });
      if (!sckResult?.windows?.length) {
        console.warn('[DesktopAutomationBrowserProvider] No windows returned from SCK listWindows');
        return null;
      }

      // Find windows matching the bundle ID and bounds
      for (const win of sckResult.windows) {
        if (win.appBundleId !== bundleId) {
          continue;
        }
        if (!win.bounds) {
          continue;
        }

        // Check if bounds match within tolerance
        const xMatch = Math.abs(win.bounds.x - targetX) <= tolerance;
        const yMatch = Math.abs(win.bounds.y - targetY) <= tolerance;
        const wMatch = Math.abs(win.bounds.width - targetWidth) <= tolerance;
        const hMatch = Math.abs(win.bounds.height - targetHeight) <= tolerance;

        if (xMatch && yMatch && wMatch && hMatch) {
          console.log(
            `🍎 [DesktopAutomationBrowserProvider] Found CGWindowID via SCK fallback: ${win.windowNumber}`
          );
          return String(win.windowNumber);
        }
      }

      console.warn(
        `[DesktopAutomationBrowserProvider] No matching window found via SCK fallback. ` +
        `Looking for bounds (${targetX}, ${targetY}, ${targetWidth}x${targetHeight}) in ${bundleId}`
      );
      return null;
    } catch (error) {
      console.warn('[DesktopAutomationBrowserProvider] SCK fallback failed:', error);
      return null;
    }
  }

  private getAppNameFromBundleId(bundleId: string): string {
    const bundleToName: Record<string, string> = {
      'com.google.Chrome': 'Google Chrome',
      'com.apple.Safari': 'Safari',
      'org.mozilla.firefox': 'Firefox',
      'com.microsoft.edgemac': 'Microsoft Edge',
    };
    return bundleToName[bundleId] || bundleId;
  }

  private async registerWindowStreamIdentity(
    session: DesktopAutomationBrowserSession
  ): Promise<void> {
    if (!session.agentId || session.agentId === 'unknown') {
      return;
    }
    // Use strict mode for streaming - never fall back to a different window
    // This prevents capturing the wrong window when multiple browser windows exist
    const captureTarget = await this.resolveCaptureTarget(session, true, true);
    if (!captureTarget) {
      console.warn(
        `[DesktopAutomationBrowserProvider] Could not resolve capture target for session ${session.sessionId}. ` +
          `Expected windowId=${session.windowId}, osaWindowId=${session.osaWindowId}`
      );
      return;
    }

    const streamStateRepository = this.getStreamStateRepository();
    if (!streamStateRepository) {
      return;
    }

    const streamId = captureTarget.windowId;

    streamStateRepository.updateStream(session.agentId, session.sessionId, streamId, {
      appId: captureTarget.appId,
      appName: captureTarget.appName,
      windowId: captureTarget.windowId,
      windowName: captureTarget.windowName ?? captureTarget.appName,
      status: 'running',
    });
  }

  /**
   * Get or create a session (without window - use navigate to create with window)
   */
  private getSession(sessionId: string): DesktopAutomationBrowserSession | undefined {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.lastActivity = Date.now();
    }
    return session;
  }

  /**
   * Generate unique window bounds to ensure reliable window identification.
   * Uses a base size with random offsets so each window has distinct bounds.
   */
  private generateUniqueBounds(): { x: number; y: number; width: number; height: number } {
    // Base position and size
    const baseX = 100;
    const baseY = 100;
    const baseWidth = 1200;
    const baseHeight = 800;

    // Add random offsets (0-99 pixels) to make bounds unique
    const randomX = Math.floor(Math.random() * 100);
    const randomY = Math.floor(Math.random() * 100);
    const randomWidth = Math.floor(Math.random() * 100);
    const randomHeight = Math.floor(Math.random() * 100);

    return {
      x: baseX + randomX,
      y: baseY + randomY,
      width: baseWidth + randomWidth,
      height: baseHeight + randomHeight,
    };
  }

  /**
   * Set window bounds using AppleScript.
   * This ensures each window has unique bounds for reliable CGWindowNumber identification.
   */
  private async setWindowBounds(
    windowId: number,
    bounds: { x: number; y: number; width: number; height: number },
    browserType: OSABrowserType
  ): Promise<void> {
    const appName = this.getAppNameFromBundleId(this.getBrowserBundleId(browserType));
    const { x, y, width, height } = bounds;

    // AppleScript bounds are {left, top, right, bottom}
    const script = `tell application "${appName}"
      set theWindow to first window whose id is ${windowId}
      set bounds of theWindow to {${x}, ${y}, ${x + width}, ${y + height}}
    end tell`;

    try {
      await this.runAppleScript(script);
      console.log(
        `🍎 [DesktopAutomationBrowserProvider] Set unique bounds for window ${windowId}: ${JSON.stringify(bounds)}`
      );
    } catch (error) {
      console.warn(
        `[DesktopAutomationBrowserProvider] Failed to set window bounds:`,
        error
      );
      // Non-fatal - continue with window creation
    }
  }

  /**
   * Create a new session with a dedicated browser window
   */
  private async createSessionWithWindow(
    sessionId: string,
    url: string,
    browserType: OSABrowserType = 'chrome'
  ): Promise<{ session: DesktopAutomationBrowserSession; windowId: number }> {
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

    console.log(
      `🍎 [DesktopAutomationBrowserProvider] Created new ${browserType} window with ID ${windowId}`
    );

    // Set unique bounds BEFORE resolving CGWindowNumber
    // This ensures reliable window identification when multiple windows exist
    const uniqueBounds = this.generateUniqueBounds();
    await this.setWindowBounds(windowId, uniqueBounds, browserType);

    // Wait a moment for the window to appear in the system window list with updated bounds
    await new Promise(resolve => setTimeout(resolve, 500));

    // Create new session - resolve the CGWindowNumber from the AppleScript window ID
    const bundleId = this.getBrowserBundleId(browserType);
    const browserIdentity = await this.deriveWindowIdentity(windowId, bundleId, browserType);
    if (!browserIdentity) {
      throw new Error(`Failed to resolve window identity for ${browserType} window ${windowId}`);
    }

    const session: DesktopAutomationBrowserSession = {
      sessionId,
      windowId: browserIdentity,
      agentId: 'unknown',
      browserType,
      osaWindowId: windowId, // AppleScript ID for control
      createdAt: new Date(),
      lastActivity: Date.now(),
      consoleLogs: [],
      userActions: [],
      networkLogs: [],
    };

    this.sessions.set(sessionId, session);
    console.log(
      `🍎 [DesktopAutomationBrowserProvider] Created session ${sessionId} with window ${windowId} (CGWindowNumber: ${browserIdentity}) for ${browserType}`
    );

    try {
      const desktopService = container.resolve(DesktopService);
      await desktopService.moveWindowToVirtualDisplay({
        windowId,
        appId: bundleId,
      });
    } catch (error) {
      console.warn('[DesktopAutomationBrowserProvider] Failed to move new window to virtual display:', error);
    }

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
      let osaWindowId: number | undefined;

      if (session && session.osaWindowId) {
        // Existing session - navigate in the existing window
        osaWindowId = session.osaWindowId;
        console.log(
          `🍎 [DesktopAutomationBrowserProvider] Navigating in existing window ${osaWindowId}`
        );

        // Activate browser and navigate
        await this.runAppleScript(commands.activate());
        await new Promise(resolve => setTimeout(resolve, 300));
        await this.runAppleScript(commands.navigateTo(url, osaWindowId));
      } else {
        // New session - create a new window
        const result = await this.createSessionWithWindow(sessionId, url, browserType);
        session = result.session;
        osaWindowId = result.windowId;

        // Set agentId from options if provided
        if (options?.agentId) {
          session.agentId = options.agentId;
        }
      }

      // Wait for page to load
      await this.waitForPageLoad(browserType, options?.timeoutMs || 30000, osaWindowId);

      // Get page info using window ID
      const currentUrl = await this.runAppleScript(commands.getUrl(osaWindowId));
      const title = await this.runAppleScript(commands.getTitle(osaWindowId));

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

      await this.registerWindowStreamIdentity(session);

      // Live streaming is now handled by ToolExecutionStreamingInterceptor
      // which automatically starts window recording based on tool result metadata

      return {
        sessionId,
        success: true,
        url: currentUrl,
        title,
        windowId: session.windowId,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`❌ [DesktopAutomationBrowserProvider] Navigate failed: ${errorMessage}`);
      return {
        sessionId,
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
    url: string,
    options?: BrowserProviderNavigateOptions
  ): Promise<BrowserProviderNavigationResult> {
    const browserType: OSABrowserType = 'chrome';

    console.log(
      `📡 [DesktopAutomationBrowserProvider] Starting navigation with network logging for: ${url}`
    );

    // Setup net-log path
    const userDataPath = PathManager.getUserDataPath();
    const netLogDir = path.join(userDataPath, 'agents', 'osa-sessions', sessionId, 'browser');
    let netLogPath: string;
    try {
      fs.mkdirSync(netLogDir, { recursive: true });
      netLogPath = path.join(netLogDir, 'network.json');
      console.log(
        `📡 [DesktopAutomationBrowserProvider] Network log will be saved to: ${netLogPath}`
      );
    } catch (err) {
      const errorMessage = `Failed to create net-log directory: ${err}`;
      console.error(`❌ [DesktopAutomationBrowserProvider] ${errorMessage}`);
      return {
        sessionId,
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
        console.log(
          `📡 [DesktopAutomationBrowserProvider] Quitting Chrome to enable network logging...`
        );
        await this.runAppleScript(`tell application "Google Chrome" to quit`);
        // Wait for Chrome to fully quit
        await new Promise(resolve => setTimeout(resolve, 1500));
      }

      // Step 2: Launch Chrome with net-log args
      console.log(`📡 [DesktopAutomationBrowserProvider] Launching Chrome with net-log capture...`);
      await execAsync(
        `open -a "Google Chrome" "${url}" --args --log-net-log="${netLogPath}" --net-log-capture-mode=Everything`
      );

      // Step 3: Get the window ID with retry (Chrome may take time to fully launch)
      let windowId: number | undefined;
      const maxAttempts = 10;
      const retryDelay = 1000; // 1 second between attempts

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          // First wait for Chrome to be running
          const isRunningNow = await this.isBrowserRunning('chrome');
          if (!isRunningNow) {
            console.log(
              `📡 [DesktopAutomationBrowserProvider] Waiting for Chrome to start (attempt ${attempt}/${maxAttempts})...`
            );
            await new Promise(resolve => setTimeout(resolve, retryDelay));
            continue;
          }

          // Try to get the window ID
          const windowIdStr = await this.runAppleScript(
            `tell application "Google Chrome" to return id of front window`
          );
          const parsedId = parseInt(windowIdStr, 10);
          if (!isNaN(parsedId) && parsedId > 0) {
            windowId = parsedId;
            console.log(
              `📡 [DesktopAutomationBrowserProvider] Got Chrome window ID ${windowId} on attempt ${attempt}`
            );
            break;
          }
        } catch (err) {
          console.log(
            `📡 [DesktopAutomationBrowserProvider] Attempt ${attempt}/${maxAttempts} failed to get window ID: ${err instanceof Error ? err.message : err}`
          );
        }

        if (attempt < maxAttempts) {
          await new Promise(resolve => setTimeout(resolve, retryDelay));
        }
      }

      if (windowId === undefined) {
        const errorMessage = `Failed to get Chrome window ID after ${maxAttempts} attempts. Chrome may not have started properly.`;
        console.error(`❌ [DesktopAutomationBrowserProvider] ${errorMessage}`);
        return {
          sessionId,
          success: false,
          url,
          title: '',
          error: errorMessage,
        };
      }

      console.log(
        `📡 [DesktopAutomationBrowserProvider] Chrome launched with net-log, window ID: ${windowId}`
      );

      // Step 4: Wait for page to load
      await this.waitForPageLoad(browserType, 30000, windowId);

      // Step 5: Get page info
      const commands = BROWSER_COMMANDS[browserType];
      const currentUrl = await this.runAppleScript(commands.getUrl(windowId));
      const title = await this.runAppleScript(commands.getTitle(windowId));

      const bundleId = this.getBrowserBundleId(browserType);
      const browserIdentity = await this.deriveWindowIdentity(windowId, bundleId, browserType);
      if (!browserIdentity) {
        throw new Error(`Failed to resolve window identity for ${browserType} window ${windowId}`);
      }

      // Step 6: Create session
      const session: DesktopAutomationBrowserSession = {
        sessionId,
        windowId: browserIdentity,
        agentId: options?.agentId ?? 'unknown',
        browserType,
        osaWindowId: windowId,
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
        `📡 [DesktopAutomationBrowserProvider] Created net-log session ${sessionId} with window ${windowId}`
      );

      await this.registerWindowStreamIdentity(session);

      const result: BrowserProviderNavigationResult = {
        sessionId,
        success: true,
        url: currentUrl,
        title,
        windowId: browserIdentity,
        netLogPath,
      };
      // Live streaming is now handled by ToolExecutionStreamingInterceptor
      return result;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(
        `❌ [DesktopAutomationBrowserProvider] Navigate with network logs failed: ${errorMessage}`
      );
      return {
        sessionId,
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

      const captureTarget = await this.resolveCaptureTarget(session, true);
      if (!captureTarget) {
        return {
          success: false,
          error: 'Browser window not found. Bring it to the foreground and try again.',
        };
      }

      const format: 'png' | 'jpeg' | 'jpg' | 'webp' = options?.format || 'png';
      const normalizedFormat: 'png' | 'jpeg' | 'webp' =
        format === 'jpg' ? 'jpeg' : format === 'jpeg' ? 'jpeg' : format;
      const actualPath = savePath.endsWith(`.${format}`) ? savePath : `${savePath}.${format}`;

      // Ensure directory exists
      const dir = path.dirname(actualPath);
      fs.mkdirSync(dir, { recursive: true });

      const targetWindowId = captureTarget.windowId ?? session.windowId ?? undefined;
      const numericId = this.parseWindowNumericId(targetWindowId);

      // Ensure window is not minimized before capture (ScreenCaptureKit can't capture minimized windows)
      await this.ensureWindowNotMinimized(session.browserType, session.osaWindowId);

      await this.desktopCapturer.captureWindowScreenshot(
        {
          id: targetWindowId,
          numericId: numericId ?? undefined,
          appId: captureTarget.appId,
          appName: captureTarget.appName,
          title: captureTarget.windowName,
          bounds: captureTarget.bounds,
        },
        actualPath,
        {
          format: normalizedFormat,
          allowFocus: options?.allowFocus ?? false,
        }
      );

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

  /**
   * Resolve the capture target for a browser session.
   *
   * @param session - The browser session
   * @param forceRefresh - Force refresh of window enumeration
   * @param strict - If true, only match candidate window IDs, never fall back to any window.
   *                 Use strict=true for streaming to prevent capturing the wrong window.
   */
  private async resolveCaptureTarget(
    session: DesktopAutomationBrowserSession,
    forceRefresh = false,
    strict = false
  ): Promise<DesktopCaptureTarget | null> {
    const target = await this.windowSelection.resolveCaptureTarget({
      appId: this.getBrowserBundleId(session.browserType),
      appName: this.getBrowserAppName(session.browserType),
      candidateWindowIds: [
        session.windowId,
        session.osaWindowId ? String(session.osaWindowId) : undefined,
      ],
      forceRefresh,
      strict,
    });
    if (target) {
      session.windowId = target.windowId;
    }
    return target;
  }

  private parseWindowNumericId(id?: string): number | null {
    if (!id) {
      return null;
    }
    const trimmed = id.trim();
    if (!trimmed) {
      return null;
    }

    const normalizedMatch = trimmed.match(/window[:_](\d+)/i);
    if (normalizedMatch && normalizedMatch[1]) {
      const numeric = Number.parseInt(normalizedMatch[1], 10);
      if (Number.isFinite(numeric)) {
        return numeric;
      }
    }

    const direct = Number.parseInt(trimmed, 10);
    return Number.isFinite(direct) ? direct : null;
  }

  async executeJavaScript(
    windowId: string,
    code: string
  ): Promise<BrowserProviderJavaScriptResult> {
    const targetNumericId = this.parseWindowNumericId(windowId);

    // Find the session to get browser type and OSA window ID (support multiple windowId formats)
    let session: DesktopAutomationBrowserSession | undefined;
    for (const s of this.sessions.values()) {
      if (s.windowId === windowId) {
        session = s;
        break;
      }
      if (targetNumericId !== null) {
        const candidateNumeric = this.parseWindowNumericId(s.windowId);
        if (candidateNumeric !== null && candidateNumeric === targetNumericId) {
          session = s;
          break;
        }
      }
    }

    const browserType = session?.browserType || (await this.detectRunningBrowser());
    let osaWindowId = session?.osaWindowId;

    // Normalize the code to ensure it returns a value
    const normalized = ensureFinalExpressionReturns(code);
    const executableCode = normalized.code;
    if (normalized.addedImplicitReturn) {
      console.log(
        'ℹ️ [DesktopAutomationBrowserProvider] Auto-added return statement to capture script result.'
      );
    }

    console.log(
      `🍎 [DesktopAutomationBrowserProvider] Executing JavaScript on windowId "${windowId}" (browser: ${browserType})`
    );

    try {
      const commands = BROWSER_COMMANDS[browserType];

      // If we don't have a known AppleScript id for this window yet, try to resolve it from
      // a CGWindowNumber/unified window identifier (windowId) by enumerating browser windows.
      if (!osaWindowId && targetNumericId !== null) {
        const resolved = await this.resolveOsaWindowIdFromCgWindowNumber(targetNumericId, browserType);
        if (resolved) {
          osaWindowId = resolved;
        }
      }

      // Wrap user code to capture result as JSON
      const wrappedCode = `(function() {
        try {
          const __userResult = (function() { ${executableCode} })();
          if (__userResult === undefined) return JSON.stringify({ __type: 'undefined' });
          if (__userResult === null) return JSON.stringify({ __type: 'null' });
          if (typeof __userResult === 'function') return JSON.stringify({ __type: 'function', value: __userResult.toString() });
          return JSON.stringify(__userResult);
        } catch (e) {
          return JSON.stringify({ __type: 'error', message: e.message, stack: e.stack });
        }
      })()`;

      const rawResult = await this.runAppleScript(commands.executeJs(wrappedCode, osaWindowId));

      // Parse the JSON result
      let parsedResult: unknown = rawResult;
      if (rawResult && rawResult !== 'missing value') {
        try {
          const parsed = JSON.parse(rawResult);
          if (parsed && typeof parsed === 'object' && '__type' in parsed) {
            if (parsed.__type === 'undefined') {
              parsedResult = undefined;
            } else if (parsed.__type === 'null') {
              parsedResult = null;
            } else if (parsed.__type === 'error') {
              return { success: false, error: parsed.message || 'JavaScript execution error' };
            } else if (parsed.__type === 'function') {
              parsedResult = parsed.value;
            }
          } else {
            parsedResult = parsed;
          }
        } catch {
          parsedResult = rawResult;
        }
      }

      return { success: true, returnValue: parsedResult };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      // Check if JavaScript from Apple Events is disabled
      if (errorMessage.includes('JavaScript through AppleScript is turned off')) {
        await this.promptEnableJavaScriptAccess(browserType);
        return {
          success: false,
          error: `JavaScript execution requires a one-time setup. Please click "Allow JavaScript from Apple Events" in the Chrome menu that just opened, then try again.`,
        };
      }

      return { success: false, error: `JavaScript execution failed: ${errorMessage}` };
    }
  }

  private parseAppleScriptWindowIdList(raw: string): number[] {
    const ids = raw
      .split(',')
      .map(entry => entry.trim())
      .filter(Boolean)
      .map(entry => Number.parseInt(entry, 10))
      .filter(n => Number.isFinite(n) && n > 0);
    return Array.from(new Set(ids));
  }

  private async listAppleScriptWindowIds(browserType: OSABrowserType): Promise<number[]> {
    const bundleId = this.getBrowserBundleId(browserType);
    const appName = this.getAppNameFromBundleId(bundleId);
    const raw = await this.runAppleScript(`tell application "${appName}" to get id of every window`);
    if (!raw || raw === 'missing value') {
      return [];
    }
    return this.parseAppleScriptWindowIdList(raw);
  }

  private async resolveOsaWindowIdFromCgWindowNumber(
    cgWindowNumber: number,
    browserType: OSABrowserType
  ): Promise<number | undefined> {
    const bundleId = this.getBrowserBundleId(browserType);
    const appleScriptWindowIds = await this.listAppleScriptWindowIds(browserType);
    if (appleScriptWindowIds.length === 0) {
      return undefined;
    }

    for (const appleScriptWindowId of appleScriptWindowIds) {
      const resolvedCg = await this.getCGWindowIdFromAppleScriptId(appleScriptWindowId, bundleId);
      if (!resolvedCg) {
        continue;
      }
      const resolvedNumeric = Number.parseInt(resolvedCg, 10);
      if (Number.isFinite(resolvedNumeric) && resolvedNumeric === cgWindowNumber) {
        return appleScriptWindowId;
      }
    }

    return undefined;
  }

  /**
   * Opens Chrome's View > Developer menu and shows a notification prompting the user
   * to enable "Allow JavaScript from Apple Events".
   */
  private async promptEnableJavaScriptAccess(browserType: SupportedBrowserType): Promise<void> {
    if (browserType !== 'chrome' && browserType !== 'edge') {
      return; // Only Chrome and Edge have this setting
    }

    const appName = browserType === 'chrome' ? 'Google Chrome' : 'Microsoft Edge';

    try {
      // Open the View > Developer menu to show the option
      await this.runAppleScript(`
        tell application "${appName}" to activate
        delay 0.3
        tell application "System Events"
          tell process "${appName}"
            -- Click View menu
            click menu bar item "View" of menu bar 1
            delay 0.2
            -- Click Developer submenu
            click menu item "Developer" of menu "View" of menu bar item "View" of menu bar 1
            delay 0.1
          end tell
        end tell
      `);

      // Show macOS notification
      await this.runAppleScript(`
        display notification "Click 'Allow JavaScript from Apple Events' to enable browser automation" with title "Aglit AI - Action Required" sound name "Glass"
      `);
    } catch (err) {
      console.warn('🍎 [DesktopAutomationBrowserProvider] Could not open Developer menu:', err);
    }
  }

  /**
   * Detect which browser is currently running on the system.
   */
  private async detectRunningBrowser(): Promise<SupportedBrowserType> {
    try {
      const processes = await this.runAppleScript(`
        tell application "System Events"
          get name of every process
        end tell
      `);

      const processNames = processes.toLowerCase();

      if (processNames.includes('google chrome')) {
        return 'chrome';
      } else if (processNames.includes('microsoft edge')) {
        return 'edge';
      } else if (processNames.includes('firefox')) {
        return 'firefox';
      } else if (processNames.includes('safari')) {
        return 'safari';
      }

      return 'chrome';
    } catch (error) {
      console.error('🚨 [DesktopAutomationBrowserProvider] Error detecting browser:', error);
      return 'chrome';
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
      const url = await this.runAppleScript(commands.getUrl(session.osaWindowId));
      const title = await this.runAppleScript(commands.getTitle(session.osaWindowId));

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
        console.warn(`⚠️ [DesktopAutomationBrowserProvider] Failed to parse net-log:`, err);
      }
    }

    return [];
  }

  /**
   * Parse Chrome net-log JSON file into BrowserProviderNetworkLogEntry format
   */
  private async parseChromeNetLog(netLogPath: string): Promise<BrowserProviderNetworkLogEntry[]> {
    if (!fs.existsSync(netLogPath)) {
      console.log(`📡 [DesktopAutomationBrowserProvider] Net-log file not found: ${netLogPath}`);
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
        `📡 [DesktopAutomationBrowserProvider] Parsed ${networkLogs.length} network requests from net-log`
      );
      return networkLogs;
    } catch (err) {
      console.error(`❌ [DesktopAutomationBrowserProvider] Error parsing net-log:`, err);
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
      agentId: session.agentId || 'unknown',
      windowId: session.windowId,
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

    // Live stream cleanup is handled by ToolExecutionStreamingInterceptor

    // If we have net-log enabled, we need to gracefully quit Chrome to flush the log
    // But only if this is the only session using net-log
    const hasNetLog = session.netLogPath && session.browserType === 'chrome';
    const otherNetLogSessions = Array.from(this.sessions.values()).filter(
      s => s.sessionId !== sessionId && s.netLogPath && s.browserType === 'chrome'
    );

    if (hasNetLog && otherNetLogSessions.length === 0) {
      // This is the only net-log session - we need to quit Chrome to flush the log
      console.log(
        `📡 [DesktopAutomationBrowserProvider] Quitting Chrome to flush net-log for session ${sessionId}...`
      );
      try {
        await this.runAppleScript(`tell application "Google Chrome" to quit`);
        // Wait for Chrome to close and flush the log
        await new Promise(resolve => setTimeout(resolve, 1000));
        console.log(
          `📡 [DesktopAutomationBrowserProvider] Chrome quit - net-log should be saved to: ${session.netLogPath}`
        );
      } catch (error) {
        console.warn(
          `⚠️ [DesktopAutomationBrowserProvider] Failed to quit Chrome for net-log flush:`,
          error
        );
      }
    } else if (session.osaWindowId && session.browserType === 'chrome') {
      // Close just the Chrome window if we have an AppleScript window ID
      try {
        const commands = BROWSER_COMMANDS[session.browserType];
        const closeScript = commands.closeWindow(session.osaWindowId);
        await this.runAppleScript(closeScript);
        console.log(
          `🍎 [DesktopAutomationBrowserProvider] Closed Chrome window ${session.osaWindowId}`
        );
      } catch (error) {
        // Window may have been manually closed by user, just log and continue
        console.warn(
          `⚠️ [DesktopAutomationBrowserProvider] Failed to close Chrome window ${session.osaWindowId}:`,
          error
        );
      }
    }

    this.sessions.delete(sessionId);
    console.log(`🍎 [DesktopAutomationBrowserProvider] Closed session ${sessionId}`);
  }

  async closeAllSessions(): Promise<void> {
    const sessionIds = Array.from(this.sessions.keys());
    for (const sessionId of sessionIds) {
      await this.closeSession(sessionId);
    }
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

  // Live streaming is now handled globally by ToolExecutionStreamingInterceptor
  // which starts window recording based on tool result metadata (browserId, appId, etc.)

  /**
   * List all browser sessions for a given agent
   */
  async listSessionsForAgent(agentId: string): Promise<
    Array<{
      windowId: string;
      sessionId: string;
      currentUrl: string;
      title: string;
      runtime: 'osa';
      createdAt?: Date;
    }>
  > {
    const browsers: Array<{
      windowId: string;
      sessionId: string;
      currentUrl: string;
      title: string;
      runtime: 'osa';
      createdAt?: Date;
    }> = [];

    for (const [_sessionId, session] of this.sessions.entries()) {
      if (session.agentId === agentId) {
        browsers.push({
          windowId: session.windowId,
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

      const captureTarget = await this.resolveCaptureTarget(session, true);
      if (!captureTarget) {
        return { error: 'Window not found for capture' };
      }

      // Create capture directory
      const captureDir = path.join(sessionPath, 'captures');
      await fs.promises.mkdir(captureDir, { recursive: true });

      const timestamp = Date.now();
      const capturePath = path.join(captureDir, `capture-${timestamp}.png`);

      // Ensure window is not minimized before capture (ScreenCaptureKit can't capture minimized windows)
      await this.ensureWindowNotMinimized(session.browserType, session.osaWindowId);

      await this.desktopCapturer.captureWindowScreenshot(
        {
          id: captureTarget.windowId ?? session.windowId ?? undefined,
          numericId:
            this.parseWindowNumericId(captureTarget.windowId ?? session.windowId ?? undefined) ??
            undefined,
          appId: captureTarget.appId,
          appName: captureTarget.appName,
          title: captureTarget.windowName,
          bounds: captureTarget.bounds,
        },
        capturePath,
        {
          format: 'png',
          allowFocus: false,
        }
      );

      console.log(`📸 [DesktopAutomationBrowserProvider] Captured page data: ${capturePath}`);
      return { capturePath };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error('❌ [DesktopAutomationBrowserProvider] Failed to capture page data:', error);
      return { error: errorMessage };
    }
  }
}
