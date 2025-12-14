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
  jsAccessVerified: boolean; // Track if Chrome JS access has been verified/enabled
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
   * 1. Finding the window's index in AppleScript (1-based)
   * 2. Getting the AXUIElement at that index (0-based) via Accessibility API
   * 3. Calling _AXUIElementGetWindow to get the CGWindowID
   */
  private async getCGWindowIdFromAppleScriptId(
    appleScriptWindowId: number,
    bundleId: string
  ): Promise<string | null> {
    // Get the app name from bundle ID (e.g., "com.google.Chrome" -> "Google Chrome")
    const appName = this.getAppNameFromBundleId(bundleId);

    // Step 1: Get the window index from AppleScript
    const indexScript = `tell application "${appName}"
      set windowCount to count of windows
      repeat with i from 1 to windowCount
        set wid to id of window i as integer
        if wid is ${appleScriptWindowId} then
          return i
        end if
      end repeat
      return 0
    end tell`;

    const indexStr = await this.runAppleScript(indexScript);
    const windowIndex = parseInt(indexStr, 10);
    if (isNaN(windowIndex) || windowIndex < 1) {
      console.warn(
        `[DesktopAutomationBrowserProvider] Could not find AppleScript window index for ID ${appleScriptWindowId}`
      );
      return null;
    }

    // Step 2 & 3: Use Swift + Accessibility API to get CGWindowID at that index
    const axIndex = windowIndex - 1; // Convert to 0-based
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

guard let windows = windowsValue as? [AXUIElement], ${axIndex} < windows.count else {
    print("ERROR:Window index out of range")
    exit(1)
}

let window = windows[${axIndex}]
var cgWindowId: CGWindowID = 0
let result = _AXUIElementGetWindow(window, &cgWindowId)
if result == .success {
    print(cgWindowId)
} else {
    print("ERROR:AXUIElementGetWindow failed")
    exit(1)
}
`;

    try {
      const result = await this.runSwiftScript(swiftScript, 10000);
      if (result.startsWith('ERROR:')) {
        console.warn(`[DesktopAutomationBrowserProvider] Swift error: ${result}`);
        return null;
      }
      const cgWindowId = parseInt(result, 10);
      if (!isNaN(cgWindowId) && cgWindowId > 0) {
        return String(cgWindowId);
      }
    } catch (error) {
      console.warn(`[DesktopAutomationBrowserProvider] Swift script failed:`, error);
    }

    return null;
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
    const captureTarget = await this.resolveCaptureTarget(session, true);
    if (!captureTarget) {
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

    streamStateRepository.removeStreams(session.agentId, session.sessionId, (_id, entry) => {
      if (!entry || typeof entry !== 'object') {
        return false;
      }
      const entryAppId = typeof entry.appId === 'string' ? entry.appId : '';
      const entryWindowId = typeof entry.windowId === 'string' ? entry.windowId.trim() : '';
      if (!entryWindowId || entryWindowId === captureTarget.windowId) {
        return false;
      }
      return Object.values(BROWSER_BUNDLE_IDS).includes(entryAppId);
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

    // Wait a moment for the window to appear in the system window list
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
      jsAccessVerified: false,
      createdAt: new Date(),
      lastActivity: Date.now(),
      consoleLogs: [],
      userActions: [],
      networkLogs: [],
    };

    this.sessions.set(sessionId, session);
    console.log(
      `🍎 [DesktopAutomationBrowserProvider] Created session ${sessionId} with window ${windowId} for ${browserType}`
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

  private async resolveCaptureTarget(
    session: DesktopAutomationBrowserSession,
    forceRefresh = false
  ): Promise<DesktopCaptureTarget | null> {
    const target = await this.windowSelection.resolveCaptureTarget({
      appId: this.getBrowserBundleId(session.browserType),
      appName: this.getBrowserAppName(session.browserType),
      candidateWindowIds: [
        session.windowId,
        session.osaWindowId ? String(session.osaWindowId) : undefined,
      ],
      forceRefresh,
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
    let executableCode = code;
    let addedImplicitReturn = false;

    try {
      // Find the session by windowId to get the OSA window ID
      // The OSA window ID is the AppleScript window index, which is different from
      // the CGWindowNumber used in our unified window ID format
      let session: DesktopAutomationBrowserSession | undefined;
      for (const s of this.sessions.values()) {
        if (s.windowId === windowId) {
          session = s;
          break;
        }
      }

      if (!session || typeof session.osaWindowId !== 'number') {
        return {
          success: false,
          error: `No browser session found for windowId "${windowId}" or OSA window ID not available`,
        };
      }

      const osaWindowId = session.osaWindowId;

      const normalized = ensureFinalExpressionReturns(code);
      executableCode = normalized.code;
      addedImplicitReturn = normalized.addedImplicitReturn;
      if (addedImplicitReturn) {
        console.log(
          'ℹ️ [DesktopAutomationBrowserProvider] Auto-added return statement to capture script result.'
        );
      }

      console.log(
        `🍎 [DesktopAutomationBrowserProvider] Executing JavaScript on windowId "${windowId}" (osaWindowId: ${osaWindowId})`
      );

      // Use browser-specific commands
      const commands = BROWSER_COMMANDS[session.browserType];

      // Wrap user code to JSON.stringify the result so AppleScript can capture it
      // AppleScript returns "missing value" for undefined/object returns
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

      // Try to parse the JSON result
      let parsedResult: unknown = rawResult;
      if (rawResult && rawResult !== 'missing value') {
        try {
          const parsed = JSON.parse(rawResult);
          if (parsed && typeof parsed === 'object' && '__type' in parsed) {
            // Handle special types
            if (parsed.__type === 'undefined') {
              parsedResult = undefined;
            } else if (parsed.__type === 'null') {
              parsedResult = null;
            } else if (parsed.__type === 'error') {
              return {
                success: false,
                error: parsed.message || 'JavaScript execution error',
              };
            } else if (parsed.__type === 'function') {
              parsedResult = parsed.value;
            }
          } else {
            parsedResult = parsed;
          }
        } catch {
          // If JSON parsing fails, use the raw result
          parsedResult = rawResult;
        }
      }

      return {
        success: true,
        returnValue: parsedResult,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      // Check if it's a "JS not enabled" error for Chrome
      // We need the session for retry - find it again since we're in catch block
      let retrySession: DesktopAutomationBrowserSession | undefined;
      for (const s of this.sessions.values()) {
        if (s.windowId === windowId) {
          retrySession = s;
          break;
        }
      }

      if (errorMessage.includes('JavaScript through AppleScript is turned off')) {
        // Fall back to DevTools console approach
        const browserType = retrySession?.browserType || 'chrome';
        console.log(
          `🍎 [DesktopAutomationBrowserProvider] ${browserType} JS access disabled, falling back to DevTools console...`
        );
        try {
          return await this.executeJavaScriptViaDevTools(executableCode, browserType);
        } catch (devToolsError) {
          console.error(
            '❌ [DesktopAutomationBrowserProvider] DevTools fallback failed:',
            devToolsError
          );
        }

        return {
          success: false,
          error:
            'JavaScript execution failed. Enable "Allow JavaScript from Apple Events" in Chrome (View > Developer) or ensure DevTools can be opened.',
        };
      }

      return {
        success: false,
        error: errorMessage,
      };
    }
  }

  /**
   * Check if Chrome JavaScript access is enabled for a session
   */
  private async ensureChromeJavaScriptAccessForSession(
    session: DesktopAutomationBrowserSession
  ): Promise<void> {
    if (session.jsAccessVerified) return;

    try {
      // Test if JS access works by running a simple script
      const commands = BROWSER_COMMANDS.chrome;
      await this.runAppleScript(commands.executeJs('1+1', session.osaWindowId));
      session.jsAccessVerified = true;
      console.log('🍎 [DesktopAutomationBrowserProvider] Chrome JS access verified');
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      if (errorMessage.includes('JavaScript through AppleScript is turned off')) {
        // JS access is disabled - DevTools fallback will be used when executeJavaScript is called
        console.log(
          '🍎 [DesktopAutomationBrowserProvider] Chrome JS access disabled, will use DevTools fallback'
        );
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

  /**
   * Browser-specific DevTools configuration
   */
  private readonly DEVTOOLS_CONFIG: Record<
    SupportedBrowserType,
    {
      appName: string;
      processName: string;
      devToolsWindowPrefix: string;
      openShortcut: string; // AppleScript keystroke command
      hasCommandPalette: boolean;
      clearConsoleShortcut: string;
    }
  > = {
    chrome: {
      appName: 'Google Chrome',
      processName: 'Google Chrome',
      devToolsWindowPrefix: 'DevTools',
      openShortcut: 'keystroke "j" using {command down, option down}',
      hasCommandPalette: true,
      clearConsoleShortcut: 'keystroke "k" using {command down}',
    },
    safari: {
      appName: 'Safari',
      processName: 'Safari',
      devToolsWindowPrefix: 'Web Inspector',
      openShortcut: 'keystroke "c" using {command down, option down}', // Opens Elements, then we switch to Console
      hasCommandPalette: false,
      clearConsoleShortcut: 'keystroke "k" using {command down}',
    },
    firefox: {
      appName: 'Firefox',
      processName: 'firefox',
      devToolsWindowPrefix: 'Developer Tools',
      openShortcut: 'keystroke "k" using {command down, option down}', // Opens Web Console
      hasCommandPalette: false,
      clearConsoleShortcut: '', // Firefox doesn't have Cmd+K for clear
    },
    edge: {
      appName: 'Microsoft Edge',
      processName: 'Microsoft Edge',
      devToolsWindowPrefix: 'DevTools',
      openShortcut: 'keystroke "j" using {command down, option down}',
      hasCommandPalette: true,
      clearConsoleShortcut: 'keystroke "k" using {command down}',
    },
  };

  /**
   * Check if DevTools is currently open by looking for a DevTools window.
   * This only works reliably when DevTools is undocked to a separate window.
   */
  private async isDevToolsOpen(browserType: SupportedBrowserType): Promise<boolean> {
    const config = this.DEVTOOLS_CONFIG[browserType];
    try {
      const result = await this.runAppleScript(`
        tell application "${config.appName}"
          set windowTitles to title of every window
          repeat with t in windowTitles
            if t starts with "${config.devToolsWindowPrefix}" then
              return "true"
            end if
          end repeat
          return "false"
        end tell
      `);
      return result.trim().toLowerCase() === 'true';
    } catch {
      return false;
    }
  }

  /**
   * Ensure DevTools console is open in an undocked window.
   * Uses Command Palette (Chromium-based) or menu (Safari/Firefox) to undock.
   */
  private async ensureDevToolsConsoleOpen(browserType: SupportedBrowserType): Promise<void> {
    const config = this.DEVTOOLS_CONFIG[browserType];

    // Check if DevTools is already open (undocked)
    const alreadyOpen = await this.isDevToolsOpen(browserType);

    if (alreadyOpen) {
      console.log(
        `🍎 [DesktopAutomationBrowserProvider] ${browserType} DevTools already open, focusing...`
      );
      // Focus browser and DevTools window
      await this.runAppleScript(`
        tell application "${config.appName}" to activate
        delay 0.1
        tell application "System Events"
          tell process "${config.processName}"
            -- Focus the DevTools window
            repeat with w in windows
              if title of w starts with "${config.devToolsWindowPrefix}" then
                perform action "AXRaise" of w
                exit repeat
              end if
            end repeat
            key code 53
            delay 0.05
          end tell
        end tell
      `);
      return;
    }

    console.log(
      `🍎 [DesktopAutomationBrowserProvider] Opening ${browserType} DevTools console (undocked)...`
    );

    // Open DevTools via keyboard shortcut
    await this.runAppleScript(`
      tell application "${config.appName}" to activate
      delay 0.1
      tell application "System Events"
        tell process "${config.processName}"
          ${config.openShortcut}
        end tell
      end tell
    `);

    // Wait for DevTools to open
    await new Promise(resolve => setTimeout(resolve, 800));

    // Browser-specific undocking
    if (config.hasCommandPalette) {
      // Chromium-based browsers: Use Command Palette
      await this.runAppleScript(`
        tell application "System Events"
          tell process "${config.processName}"
            -- Open Command Palette with Cmd+Shift+P
            keystroke "p" using {command down, shift down}
            delay 0.3

            -- Type undock command
            keystroke "undock into separate window"
            delay 0.2

            -- Execute
            keystroke return
          end tell
        end tell
      `);
    } else if (browserType === 'safari') {
      // Safari: Use menu to detach Web Inspector
      // First switch to Console tab, then detach
      await this.runAppleScript(`
        tell application "System Events"
          tell process "Safari"
            -- Switch to Console tab in Web Inspector
            keystroke "c" using {command down, option down}
            delay 0.2
          end tell
        end tell
      `);
      // Safari Web Inspector can be detached via Develop menu or by dragging
      // For now, we'll work with it docked since Safari's inspector is more limited
    } else if (browserType === 'firefox') {
      // Firefox: DevTools opens in a separate window by default or can be detached
      // The Web Console (Cmd+Option+K) opens docked, but we can use the menu
      await this.runAppleScript(`
        tell application "System Events"
          tell process "firefox"
            -- Firefox DevTools has a menu button - try keyboard shortcut to detach
            -- F1 opens settings where you can change dock position
            delay 0.2
          end tell
        end tell
      `);
    }

    // Wait for undock to complete
    await new Promise(resolve => setTimeout(resolve, 600));

    // Press Escape to dismiss any autocomplete
    await this.runAppleScript(`
      tell application "System Events"
        tell process "${config.processName}"
          key code 53
          delay 0.05
        end tell
      end tell
    `);
  }

  /**
   * Execute JavaScript via DevTools console.
   * Uses clipboard to transfer code and results.
   */
  private async executeJavaScriptViaDevTools(
    code: string,
    browserType: SupportedBrowserType = 'chrome'
  ): Promise<BrowserProviderJavaScriptResult> {
    const config = this.DEVTOOLS_CONFIG[browserType];

    try {
      // Ensure DevTools console is open (undocked for reliable detection)
      await this.ensureDevToolsConsoleOpen(browserType);

      // Generate a unique marker to identify our result
      const marker = `__AGLIT_RESULT_${Date.now()}__`;

      // Wrap the code to capture result and copy to clipboard
      const wrappedCode = `(function(){try{const __r=(function(){${code}})();copy(JSON.stringify({m:'${marker}',s:true,v:__r===undefined?{__t:'undefined'}:__r===null?{__t:'null'}:typeof __r==='function'?{__t:'function',v:__r.toString()}:__r}))}catch(e){copy(JSON.stringify({m:'${marker}',s:false,e:e.message}))}})()`;

      // Save original clipboard and set waiting marker
      const { stdout: originalClipboard } = await execAsync('pbpaste 2>/dev/null || echo ""');
      await execAsync('echo "__AGLIT_WAITING__" | pbcopy');

      // Focus DevTools, clear console (if supported), and prepare for execution
      const clearConsoleCmd = config.clearConsoleShortcut
        ? `${config.clearConsoleShortcut}\n            delay 0.1`
        : '';

      await this.runAppleScript(`
        tell application "System Events"
          tell process "${config.processName}"
            -- Focus DevTools window
            repeat with w in windows
              if title of w starts with "${config.devToolsWindowPrefix}" then
                perform action "AXRaise" of w
                exit repeat
              end if
            end repeat
            delay 0.1
            ${clearConsoleCmd}
          end tell
        end tell
      `);

      // Copy wrapped code to clipboard
      await execAsync(`echo ${JSON.stringify(wrappedCode)} | pbcopy`);

      // Paste and execute
      await this.runAppleScript(`
        tell application "System Events"
          tell process "${config.processName}"
            keystroke "v" using {command down}
            delay 0.2
            keystroke return
          end tell
        end tell
      `);

      // Poll for clipboard to change (up to 3 seconds)
      let resultClipboard = '';
      const startTime = Date.now();
      const timeout = 3000;

      while (Date.now() - startTime < timeout) {
        await new Promise(resolve => setTimeout(resolve, 150));
        const { stdout } = await execAsync('pbpaste');
        resultClipboard = stdout;

        // Check if clipboard has our result
        if (resultClipboard.includes(marker)) {
          break;
        }

        // If clipboard still has waiting marker, keep polling
        if (
          resultClipboard.includes('__AGLIT_WAITING__') ||
          resultClipboard.includes('__AGLIT_RESULT_')
        ) {
          continue;
        }
      }

      // Restore original clipboard
      if (originalClipboard.trim()) {
        await execAsync(`echo ${JSON.stringify(originalClipboard)} | pbcopy`);
      } else {
        await execAsync('echo "" | pbcopy');
      }

      // Parse the result
      try {
        const parsed = JSON.parse(resultClipboard.trim());
        if (parsed.m !== marker) {
          console.error(
            `❌ [DesktopAutomationBrowserProvider] Marker mismatch in ${browserType} DevTools result`
          );
          return {
            success: false,
            error: `Failed to get result from ${browserType} DevTools console`,
          };
        }

        if (!parsed.s) {
          return {
            success: false,
            error: parsed.e || 'JavaScript execution error',
          };
        }

        // Handle special types
        let returnValue = parsed.v;
        if (returnValue && typeof returnValue === 'object') {
          if (returnValue.__t === 'undefined') returnValue = undefined;
          else if (returnValue.__t === 'null') returnValue = null;
          else if (returnValue.__t === 'function') returnValue = returnValue.v;
        }

        return {
          success: true,
          returnValue,
        };
      } catch (parseError) {
        console.error(
          `❌ [DesktopAutomationBrowserProvider] Failed to parse ${browserType} DevTools result:`,
          resultClipboard.slice(0, 200)
        );
        return {
          success: false,
          error: `Failed to parse DevTools result: ${resultClipboard.slice(0, 100)}`,
        };
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(
        `❌ [DesktopAutomationBrowserProvider] ${browserType} DevTools execution failed:`,
        error
      );
      return {
        success: false,
        error: `DevTools execution failed: ${errorMessage}`,
      };
    }
  }
}
