/**
 * AppleScript command generators for browser automation (macOS only)
 */

export type OSABrowserType = 'chrome' | 'safari' | 'firefox' | 'edge';

/**
 * AppleScript command generators for each browser
 */
export interface BrowserAppleScriptCommands {
  createWindow: (url: string) => string;
  navigateTo: (url: string, windowId?: number) => string;
  getUrl: (windowId?: number) => string;
  getTitle: (windowId?: number) => string;
  executeJs: (code: string, windowId?: number) => string;
  activate: () => string;
  isLoading: (windowId?: number) => string;
  closeWindow: (windowId: number) => string;
  enableJsAccess?: () => string;
  getTabs?: (windowId?: number) => string;
  newTab?: (url?: string, windowId?: number) => string;
  closeTab?: (windowId?: number) => string;
  switchTab?: (tabIndex: number, windowId?: number) => string;
}

export const BROWSER_COMMANDS: Record<OSABrowserType, BrowserAppleScriptCommands> = {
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

export const BROWSER_APP_NAMES: Record<OSABrowserType, string> = {
  chrome: 'Google Chrome',
  safari: 'Safari',
  firefox: 'Firefox',
  edge: 'Microsoft Edge',
};

export const BROWSER_BUNDLE_IDS: Record<OSABrowserType, string> = {
  chrome: 'com.google.Chrome',
  safari: 'com.apple.Safari',
  firefox: 'org.mozilla.firefox',
  edge: 'com.microsoft.edgemac',
};

export function getBrowserBundleId(browserType: OSABrowserType): string {
  return BROWSER_BUNDLE_IDS[browserType];
}

export function getBrowserAppName(browserType: OSABrowserType): string {
  return BROWSER_APP_NAMES[browserType];
}
