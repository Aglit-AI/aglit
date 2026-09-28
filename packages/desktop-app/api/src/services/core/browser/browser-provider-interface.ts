/**
 * IBrowserProvider - Interface for browser automation providers
 *
 * This interface allows swapping between different browser automation implementations:
 * - PlaywrightBrowserProvider: Full-featured Playwright-based automation (sandbox mode)
 * - DesktopAutomationBrowserProvider: DesktopService-based automation (no-sandbox mode)
 *
 * The BrowserService selects the appropriate provider based on profile settings.
 */

/**
 * Result of a navigation operation
 */
export interface BrowserProviderNavigationResult {
  sessionId: string;
  success: boolean;
  url: string;
  title: string;
  error?: string;
  sessionPath?: string;
  windowId?: string; // Window identity (e.g., window:1234:0) for desktop provider
  netLogPath?: string; // Path to Chrome network log file (OSA with net-log only)
}

/**
 * Result of a click operation
 */
export interface BrowserProviderClickResult {
  success: boolean;
  error?: string;
  clickedAt?: { x: number; y: number };
  tabId?: number;
}

/**
 * Result of a type operation
 */
export interface BrowserProviderTypeResult {
  success: boolean;
  error?: string;
  typedText?: string;
  tabId?: number;
}

/**
 * Result of a scroll operation
 */
export interface BrowserProviderScrollResult {
  success: boolean;
  error?: string;
  scrolledBy?: { deltaX: number; deltaY: number };
  tabId?: number;
}

/**
 * Result of a screenshot operation
 */
export interface BrowserProviderScreenshotResult {
  success: boolean;
  screenshotPath?: string;
  error?: string;
  width?: number;
  height?: number;
  format?: string;
}

/**
 * Result of JavaScript execution
 */
export interface BrowserProviderJavaScriptResult {
  success: boolean;
  returnValue?: any;
  error?: string;
  consoleLogs?: Array<{ type: string; text: string }>;
}

export interface BrowserProviderJavaScriptOptions {
  tabId?: number;
  frameUrlIncludes?: string;
  timeoutMs?: number;
  controlIndicatorMutation?: boolean;
}

/**
 * Page information
 */
export interface BrowserProviderPageInfo {
  url: string;
  title: string;
  viewport?: { width: number; height: number };
}

/**
 * Console log entry
 */
export interface BrowserProviderConsoleLogEntry {
  timestamp: number;
  type: string;
  text: string;
  location?: string;
  args?: string[];
}

/**
 * Network log entry (only available in some providers)
 */
export interface BrowserProviderNetworkLogEntry {
  id: string;
  timestamp: number;
  url: string;
  method: string;
  status?: number;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  resourceType?: string;
  size?: number;
  error?: string;
}

/**
 * Browser session info
 */
export interface BrowserProviderSessionInfo {
  sessionId: string;
  agentId: string;
  windowId: string;
  isActive: boolean;
  url?: string;
  title?: string;
  browserType?: string;
  createdAt?: Date;
}

/**
 * Options for creating/navigating to a browser session
 */
export interface BrowserProviderNavigateOptions {
  displayNumber?: number;
  timeoutMs?: number;
  waitUntil?: 'load' | 'domcontentloaded' | 'networkidle';
  browserType?: string; // For OSA: 'chrome' | 'safari' | 'firefox' | 'edge'
  agentId?: string; // Agent ID for live streaming
  enableLiveStream?: boolean; // Whether provider should start its own live stream
  openInNewTab?: boolean; // Prefer a new tab/window rather than reusing current front window
  openInBackground?: boolean; // Avoid hijacking the currently active browser tab/window
}

/**
 * Options for clicking
 */
export interface BrowserProviderClickOptions {
  clickType?: 'left' | 'right' | 'double';
  modifiers?: Array<'Alt' | 'Control' | 'Meta' | 'Shift'>;
}

/**
 * Options for typing
 */
export interface BrowserProviderTypeOptions {
  delay?: number;
  clearBeforeType?: boolean;
  pressEnter?: boolean;
}

/**
 * Options for scrolling
 */
export interface BrowserProviderScrollOptions {
  behavior?: 'smooth' | 'instant';
}

/**
 * Options for screenshots
 */
export interface BrowserProviderScreenshotOptions {
  format?: 'png' | 'jpeg' | 'jpg' | 'webp';
  quality?: number;
  fullPage?: boolean;
  allowFocus?: boolean;
  tabId?: number;
}

/**
 * Provider capabilities - what features this provider supports
 */
export interface BrowserProviderCapabilities {
  /** Whether the provider supports network logging */
  networkLogging: boolean;
  /** Whether the provider supports console logging */
  consoleLogging: boolean;
  /** Whether the provider supports tracing */
  tracing: boolean;
  /** Whether the provider supports live streaming */
  liveStreaming: boolean;
  /** Whether the provider supports multiple tabs */
  multipleTabs: boolean;
  /** Whether the provider supports cookies management */
  cookiesManagement: boolean;
  /** Whether the provider can run headless */
  headless: boolean;
  /** Provider type identifier */
  providerType: 'playwright' | 'osa';
}

/**
 * IBrowserProvider - Interface for browser automation providers
 *
 * Implementations:
 * - PlaywrightBrowserProvider: Uses Playwright for full-featured automation
 * - DesktopAutomationBrowserProvider: Uses DesktopService for lightweight automation
 */
export interface IBrowserProvider {
  /**
   * Get the capabilities of this provider
   */
  getCapabilities(): BrowserProviderCapabilities;

  /**
   * Navigate to a URL
   */
  navigate(
    sessionId: string,
    url: string,
    options?: BrowserProviderNavigateOptions
  ): Promise<BrowserProviderNavigationResult>;

  /**
   * Click at coordinates
   */
  click(
    sessionId: string,
    x: number,
    y: number,
    options?: BrowserProviderClickOptions
  ): Promise<BrowserProviderClickResult>;

  /**
   * Type text
   */
  type(
    sessionId: string,
    text: string,
    options?: BrowserProviderTypeOptions
  ): Promise<BrowserProviderTypeResult>;

  /**
   * Scroll the page
   */
  scroll(
    sessionId: string,
    deltaX: number,
    deltaY: number,
    options?: BrowserProviderScrollOptions
  ): Promise<BrowserProviderScrollResult>;

  /**
   * Take a screenshot
   */
  screenshot(
    sessionId: string,
    savePath: string,
    options?: BrowserProviderScreenshotOptions
  ): Promise<BrowserProviderScreenshotResult>;

  /**
   * Execute JavaScript on the page
   * @param windowId - Window ID to target the browser window
   * @param code - JavaScript code to execute
   */
  executeJavaScript(
    windowId: string,
    code: string,
    options?: {
      tabId?: number;
      frameUrlIncludes?: string;
    }
  ): Promise<BrowserProviderJavaScriptResult>;

  /**
   * Get current page info
   */
  getPageInfo(sessionId: string): Promise<BrowserProviderPageInfo>;

  /**
   * Get console logs (if supported)
   */
  getConsoleLogs(sessionId: string): Promise<BrowserProviderConsoleLogEntry[]>;

  /**
   * Get network logs (if supported)
   */
  getNetworkLogs(sessionId: string): Promise<BrowserProviderNetworkLogEntry[]>;

  /**
   * Check if a session exists and is active
   */
  hasSession(sessionId: string): boolean;

  /**
   * Get session info
   */
  getSessionInfo(sessionId: string): BrowserProviderSessionInfo | null;

  /**
   * Close a browser session
   */
  closeSession(sessionId: string): Promise<void>;

  /**
   * Close all sessions
   */
  closeAllSessions(): Promise<void>;

  /**
   * Capture page data (HTML, screenshots, traces, etc.)
   * Each provider implements this differently:
   * - Playwright: Captures traces, HTML snapshots, screenshots
   * - OSA: Uses desktop capturer for visual snapshots
   */
  capturePageData?(
    sessionId: string,
    sessionPath: string,
    url: string
  ): Promise<{ capturePath?: string; error?: string }>;
}

/**
 * Provider selection criteria
 */
export interface ProviderSelectionCriteria {
  /** Browser profile ID */
  profileId?: string;
  /** Whether sandbox mode is enabled (has allowedOrigins) */
  isSandboxed: boolean;
  /** Platform */
  platform: NodeJS.Platform;
  /** Whether user explicitly requested OSA provider */
  preferOSA?: boolean;
}

/**
 * Determine which provider to use based on criteria
 *
 * Selection logic:
 * - If user explicitly prefers OSA and platform is macOS -> OSA
 * - If profile is "no-sandbox" (no allowedOrigins) and platform is macOS -> OSA
 * - Otherwise -> Playwright
 */
export function selectBrowserProvider(criteria: ProviderSelectionCriteria): 'playwright' | 'osa' {
  // Only OSA is available on macOS
  if (criteria.platform !== 'darwin') {
    return 'playwright';
  }

  // User explicitly requested OSA
  if (criteria.preferOSA) {
    return 'osa';
  }

  // No-sandbox profiles use OSA on macOS for native browser experience
  if (!criteria.isSandboxed) {
    return 'osa';
  }

  // Default to Playwright for sandboxed profiles
  return 'playwright';
}
