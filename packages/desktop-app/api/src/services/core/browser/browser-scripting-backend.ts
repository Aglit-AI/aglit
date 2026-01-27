/**
 * IBrowserScriptingBackend - Platform-specific browser scripting commands.
 *
 * Abstracts the mechanism for controlling a user's native browser (Chrome, Edge, Safari, etc.)
 * without Playwright. On macOS this uses AppleScript; on Windows this uses Chrome DevTools Protocol.
 *
 * This interface is consumed by DesktopAutomationBrowserProvider, which handles session management,
 * live streaming, and window identity resolution on top of the raw scripting commands.
 */

export type SupportedBrowserType = 'chrome' | 'safari' | 'firefox' | 'edge';

/** Tab information returned by listing/tab operations */
export interface BrowserTabInfo {
  index: number;
  url: string;
  title: string;
}

export interface IBrowserScriptingBackend {
  /** Which platform this backend supports */
  readonly platform: NodeJS.Platform;

  /** Check if this backend is available on the current system */
  isAvailable(): Promise<boolean>;

  /** Create a new browser window and navigate to the URL. Returns the native window ID. */
  createWindow(browserType: SupportedBrowserType, url: string): Promise<string>;

  /** Navigate an existing window/tab to a URL */
  navigateTo(
    browserType: SupportedBrowserType,
    url: string,
    windowId?: number | string
  ): Promise<void>;

  /** Get the current URL of the active tab */
  getUrl(browserType: SupportedBrowserType, windowId?: number | string): Promise<string>;

  /** Get the current page title */
  getTitle(browserType: SupportedBrowserType, windowId?: number | string): Promise<string>;

  /** Execute JavaScript in the active tab and return the raw result */
  executeJavaScript(
    browserType: SupportedBrowserType,
    code: string,
    windowId?: number | string
  ): Promise<string>;

  /** Activate (bring to foreground) the browser */
  activate(browserType: SupportedBrowserType): Promise<void>;

  /** Check if the page is still loading */
  isLoading(browserType: SupportedBrowserType, windowId?: number | string): Promise<boolean>;

  /** Close a specific browser window */
  closeWindow(browserType: SupportedBrowserType, windowId: number | string): Promise<void>;

  // ── Optional Tab Management ──────────────────────────────────────────

  /** List tabs in a window (returns raw AppleScript/CDP output for the provider to parse) */
  listTabsRaw?(browserType: SupportedBrowserType, windowId?: number | string): Promise<string>;

  /** Create a new tab, returning raw output */
  createTabRaw?(
    browserType: SupportedBrowserType,
    url?: string,
    windowId?: number | string
  ): Promise<string>;

  /** Close the active tab, returning raw output */
  closeTabRaw?(browserType: SupportedBrowserType, windowId?: number | string): Promise<string>;

  /** Switch to a tab by index, returning raw output */
  switchTabRaw?(
    browserType: SupportedBrowserType,
    tabIndex: number,
    windowId?: number | string
  ): Promise<string>;

  // ── Browser Info ─────────────────────────────────────────────────────

  /** Get the application name for a browser type on this platform */
  getBrowserAppName(browserType: SupportedBrowserType): string;

  /** Get the platform-specific app identifier (bundle ID on macOS, exe path on Windows) */
  getBrowserAppId(browserType: SupportedBrowserType): string;
}
