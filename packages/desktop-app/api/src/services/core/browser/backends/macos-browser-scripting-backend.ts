/**
 * BrowserScriptingBackend (macOS Implementation)
 *
 * Implements IBrowserScriptingBackend using Chrome Extension (preferred) or
 * AppleScript fallback to control Chrome, Safari, Firefox, and Edge.
 *
 * Execution order:
 * 1. Chrome extension (if available and browserType is Chrome) - Cross-platform
 * 2. AppleScript (fallback for macOS only)
 *
 * On Windows: Extension only, no fallback
 * On macOS: Extension → AppleScript fallback
 *
 * Extracted from DesktopAutomationBrowserProvider to allow platform-specific
 * browser scripting backends.
 */

import { exec } from 'child_process';
import { promisify } from 'util';
import { container } from 'tsyringe';
import type { IBrowserScriptingBackend, SupportedBrowserType } from '../browser-scripting-backend';
import { ChromeExtensionService } from '../chrome-extension-service';

const execAsync = promisify(exec);

// ─── AppleScript command generators per browser ─────────────────────────────

interface BrowserAppleScriptCommands {
  createWindow: (url: string) => string;
  navigateTo: (url: string, windowId?: number) => string;
  getUrl: (windowId?: number) => string;
  getTitle: (windowId?: number) => string;
  executeJs: (code: string, windowId?: number, tabId?: number) => string;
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
    executeJs: (code: string, windowId?: number, tabId?: number) => {
      const base64 = Buffer.from(code).toString('base64');
      const evalCode = `eval(atob('${base64}'))`;
      if (tabId !== undefined) {
        if (!Number.isSafeInteger(tabId) || tabId <= 0 || !Number.isSafeInteger(windowId) || windowId! <= 0) {
          throw new Error('Explicit browser tab execution requires positive integer window and tab IDs.');
        }
        return `tell application "Google Chrome"
          set theWindow to first window whose id is ${windowId}
          set theTab to first tab of theWindow whose id is ${tabId}
          tell theTab to execute javascript "${evalCode}"
        end tell`;
      }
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
    executeJs: (code: string, windowId?: number, tabId?: number) => {
      const base64 = Buffer.from(code).toString('base64');
      const evalCode = `eval(atob('${base64}'))`;
      if (tabId !== undefined) {
        if (!Number.isSafeInteger(tabId) || tabId <= 0 || !Number.isSafeInteger(windowId) || windowId! <= 0) {
          throw new Error('Explicit browser tab execution requires positive integer window and tab IDs.');
        }
        return `tell application "Microsoft Edge"
          set theWindow to first window whose id is ${windowId}
          set theTab to first tab of theWindow whose id is ${tabId}
          tell theTab to execute javascript "${evalCode}"
        end tell`;
      }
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

// Re-export for use by the provider
export { BROWSER_COMMANDS, BROWSER_APP_NAMES, BROWSER_BUNDLE_IDS };
export type { BrowserAppleScriptCommands };
// Also export the old name for backwards compatibility
export { BrowserScriptingBackend as MacOSBrowserScriptingBackend };

// ─── macOS AppleScript Backend Implementation ───────────────────────────────

export class BrowserScriptingBackend implements IBrowserScriptingBackend {
  readonly platform: NodeJS.Platform = 'darwin';
  private chromeExtensionService: ChromeExtensionService | null = null;

  constructor() {
    // Lazy-load ChromeExtensionService to avoid circular dependencies
    try {
      this.chromeExtensionService = container.resolve(ChromeExtensionService);
    } catch (error) {
      console.warn('⚠️ [BrowserScriptingBackend] ChromeExtensionService not available:', error);
    }
  }

  async isAvailable(): Promise<boolean> {
    return process.platform === 'darwin';
  }

  getBrowserAppName(browserType: SupportedBrowserType): string {
    return BROWSER_APP_NAMES[browserType];
  }

  getBrowserAppId(browserType: SupportedBrowserType): string {
    return BROWSER_BUNDLE_IDS[browserType];
  }

  async createWindow(browserType: SupportedBrowserType, url: string): Promise<string> {
    const commands = BROWSER_COMMANDS[browserType];
    const result = await this.runAppleScript(commands.createWindow(url));
    return result;
  }

  async navigateTo(
    browserType: SupportedBrowserType,
    url: string,
    windowId?: number | string
  ): Promise<void> {
    const commands = BROWSER_COMMANDS[browserType];
    const numId = typeof windowId === 'string' ? parseInt(windowId, 10) : windowId;
    await this.runAppleScript(commands.navigateTo(url, numId));
  }

  async getUrl(browserType: SupportedBrowserType, windowId?: number | string): Promise<string> {
    const commands = BROWSER_COMMANDS[browserType];
    const numId = typeof windowId === 'string' ? parseInt(windowId, 10) : windowId;
    return await this.runAppleScript(commands.getUrl(numId));
  }

  async getTitle(browserType: SupportedBrowserType, windowId?: number | string): Promise<string> {
    const commands = BROWSER_COMMANDS[browserType];
    const numId = typeof windowId === 'string' ? parseInt(windowId, 10) : windowId;
    return await this.runAppleScript(commands.getTitle(numId));
  }

  async executeJavaScript(
    browserType: SupportedBrowserType,
    code: string,
    windowId?: number | string
  ): Promise<string> {
    // Try Chrome extension first if this is Chrome (cross-platform)
    if (browserType === 'chrome' && this.chromeExtensionService) {
      try {
        const parsedTabId =
          typeof windowId === 'number' && Number.isFinite(windowId)
            ? Math.trunc(windowId)
            : typeof windowId === 'string' && /^\d+$/.test(windowId.trim())
              ? Math.trunc(Number(windowId.trim()))
              : undefined;
        const extensionResult = await this.chromeExtensionService.executeJavaScript(
          code,
          typeof parsedTabId === 'number' ? { tabId: parsedTabId } : undefined
        );
        if (extensionResult.success) {
          console.log('✅ [BrowserScriptingBackend] JavaScript executed via Chrome extension');
          // Return result as JSON string to match AppleScript behavior
          return typeof extensionResult.result === 'string'
            ? extensionResult.result
            : JSON.stringify(extensionResult.result);
        } else {
          console.log(
            `⚠️ [BrowserScriptingBackend] Chrome extension execution failed: ${extensionResult.error}`
          );
        }
      } catch (error) {
        console.log(
          `⚠️ [BrowserScriptingBackend] Chrome extension error: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }

    // Chrome automation must remain attached to the extension/CDP-owned tab. Falling back to
    // AppleScript can silently target the frontmost tab from another employee session.
    if (browserType === 'chrome') {
      throw new Error(
        'Chrome extension/CDP execution failed; refusing AppleScript browser fallback'
      );
    }

    // Non-Chrome browsers retain their explicit macOS scripting backend.
    if (process.platform === 'darwin') {
      console.log(`🍎 [BrowserScriptingBackend] Using AppleScript fallback for ${browserType}`);
      const commands = BROWSER_COMMANDS[browserType];
      const numId = typeof windowId === 'string' ? parseInt(windowId, 10) : windowId;
      return await this.runAppleScript(commands.executeJs(code, numId));
    }

    // No fallback on non-macOS platforms
    throw new Error(
      `Chrome extension not available and no fallback exists for ${process.platform}`
    );
  }

  async activate(browserType: SupportedBrowserType): Promise<void> {
    const commands = BROWSER_COMMANDS[browserType];
    await this.runAppleScript(commands.activate());
  }

  async isLoading(browserType: SupportedBrowserType, windowId?: number | string): Promise<boolean> {
    const commands = BROWSER_COMMANDS[browserType];
    const numId = typeof windowId === 'string' ? parseInt(windowId, 10) : windowId;
    const result = await this.runAppleScript(commands.isLoading(numId));
    return result.toLowerCase() === 'true';
  }

  async closeWindow(browserType: SupportedBrowserType, windowId: number | string): Promise<void> {
    const commands = BROWSER_COMMANDS[browserType];
    const numId = typeof windowId === 'string' ? parseInt(windowId, 10) : windowId;
    await this.runAppleScript(commands.closeWindow(numId));
  }

  async listTabsRaw(
    browserType: SupportedBrowserType,
    windowId?: number | string
  ): Promise<string> {
    const commands = BROWSER_COMMANDS[browserType];
    if (!commands.getTabs) return '';
    const numId = typeof windowId === 'string' ? parseInt(windowId, 10) : windowId;
    return await this.runAppleScript(commands.getTabs(numId));
  }

  async createTabRaw(
    browserType: SupportedBrowserType,
    url?: string,
    windowId?: number | string
  ): Promise<string> {
    const commands = BROWSER_COMMANDS[browserType];
    if (!commands.newTab) return '';
    const numId = typeof windowId === 'string' ? parseInt(windowId, 10) : windowId;
    return await this.runAppleScript(commands.newTab(url, numId));
  }

  async closeTabRaw(
    browserType: SupportedBrowserType,
    windowId?: number | string
  ): Promise<string> {
    const commands = BROWSER_COMMANDS[browserType];
    if (!commands.closeTab) return '';
    const numId = typeof windowId === 'string' ? parseInt(windowId, 10) : windowId;
    return await this.runAppleScript(commands.closeTab(numId));
  }

  async switchTabRaw(
    browserType: SupportedBrowserType,
    tabIndex: number,
    windowId?: number | string
  ): Promise<string> {
    const commands = BROWSER_COMMANDS[browserType];
    if (!commands.switchTab) return '';
    const numId = typeof windowId === 'string' ? parseInt(windowId, 10) : windowId;
    return await this.runAppleScript(commands.switchTab(tabIndex, numId));
  }

  // ── AppleScript execution ─────────────────────────────────────────────────

  async runAppleScript(
    script: string,
    timeoutMs: number = 10000,
    options?: { retryOnPermissionError?: boolean }
  ): Promise<string> {
    if (process.platform !== 'darwin') {
      throw new Error('AppleScript browser scripting is only available on macOS');
    }

    const retryOnPermissionError = options?.retryOnPermissionError ?? true;

    const executeScript = async (): Promise<string> => {
      const { stdout, stderr } = await execAsync(
        `osascript -e '${script.replace(/'/g, "'\"'\"'")}'`,
        { timeout: timeoutMs }
      );
      if (stderr && stderr.trim().length > 0) {
        console.warn(`\u26a0\ufe0f [MacOSBrowserScripting] AppleScript stderr: ${stderr}`);
      }
      return stdout.trim();
    };

    try {
      return await executeScript();
    } catch (error: any) {
      const stderr = error.stderr?.trim() || '';
      const stdout = error.stdout?.trim() || '';
      const code = error.code;
      const baseMessage = error.message || String(error);

      // Check if this is an accessibility permission error
      const { PermissionManager } = await import('../../../../utils/permission-manager');
      const fullErrorText = `${baseMessage} ${stderr} ${stdout}`;

      if (PermissionManager.isAccessibilityError(fullErrorText)) {
        console.warn(
          '\u26a0\ufe0f [MacOSBrowserScripting] Accessibility permission denied, requesting permissions...'
        );

        await PermissionManager.openAccessibilitySettings();

        if (retryOnPermissionError) {
          console.log('\u23f3 [MacOSBrowserScripting] Waiting for accessibility permissions...');
          await new Promise(resolve => setTimeout(resolve, 3000));

          const status = await PermissionManager.checkAccessibilityStatus();
          if (status === 'granted') {
            console.log(
              '\u2705 [MacOSBrowserScripting] Accessibility granted, retrying operation...'
            );
            try {
              return await executeScript();
            } catch (retryError: any) {
              throw new Error(
                'Operation failed after permission grant. Please try again or check System Settings > Privacy & Security > Accessibility.'
              );
            }
          }
        }

        throw new Error(
          'Accessibility permission required. Please grant Aglit AI access in System Settings > Privacy & Security > Accessibility, then try again.'
        );
      }

      const details: string[] = [];
      if (stderr) details.push(`stderr: ${stderr}`);
      if (stdout) details.push(`stdout: ${stdout}`);
      if (code !== undefined) details.push(`exit code: ${code}`);

      const errorMessage =
        details.length > 0 ? `${baseMessage} (${details.join(', ')})` : baseMessage;

      console.error(`\u274c [MacOSBrowserScripting] AppleScript error: ${errorMessage}`);
      throw new Error(`AppleScript execution failed: ${errorMessage}`);
    }
  }
}
