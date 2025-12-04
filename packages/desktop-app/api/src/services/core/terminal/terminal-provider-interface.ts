/**
 * ITerminalProvider - Interface for terminal automation providers
 *
 * This interface allows swapping between different terminal implementations:
 * - PtyTerminalProvider: Full-featured node-pty based terminals (internal/headless)
 * - DesktopAutomationTerminalProvider: DesktopService-based automation for external terminals
 *   (Terminal.app, iTerm2) using background input for non-disruptive operation
 *
 * The TerminalService can select the appropriate provider based on context.
 */

/**
 * Terminal provider types
 */
export type TerminalProviderType = 'pty' | 'osa';

/**
 * Supported external terminal applications (for JXA provider)
 */
export type ExternalTerminalApp = 'terminal' | 'iterm2' | 'warp' | 'alacritty' | 'kitty';

/**
 * Result of executing a command
 */
export interface TerminalExecuteResult {
  success: boolean;
  output?: string;
  exitCode?: number;
  error?: string;
  duration?: number;
}

/**
 * Result of typing into a terminal
 */
export interface TerminalTypeResult {
  success: boolean;
  error?: string;
  typedText?: string;
}

/**
 * Result of reading terminal content
 */
export interface TerminalReadResult {
  success: boolean;
  content?: string;
  error?: string;
  lineCount?: number;
}

/**
 * Terminal window/session information
 */
export interface TerminalSessionInfo {
  sessionId: string;
  terminalId: string;
  isActive: boolean;
  workingDirectory?: string;
  shell?: string;
  title?: string;
  createdAt?: Date;
  lastActivity?: Date;
  /** For JXA sessions: the external terminal app being controlled */
  terminalApp?: ExternalTerminalApp;
  /** For JXA sessions: the window ID for desktop capture */
  windowId?: string;
  /** Provider type */
  providerType: TerminalProviderType;
}

/**
 * Options for creating a terminal session
 */
export interface TerminalCreateOptions {
  workingDirectory?: string;
  shell?: string;
  environmentVariables?: Record<string, string>;
  /** For OSA provider: which terminal app to use */
  terminalApp?: ExternalTerminalApp;
  /** Agent context */
  agentId?: string;
  sessionId?: string;
  /** Profile for security settings */
  profileId?: string;
}

/**
 * Options for typing
 */
export interface TerminalTypeOptions {
  delay?: number;
  pressEnter?: boolean;
}

/**
 * Options for reading content
 */
export interface TerminalReadOptions {
  /** Maximum number of lines to return (from end) */
  maxLines?: number;
  /** Include raw ANSI codes */
  includeAnsi?: boolean;
}

/**
 * Options for screenshots
 */
export interface TerminalScreenshotOptions {
  format?: 'png' | 'jpeg' | 'webp';
  quality?: number;
}

/**
 * Result of a screenshot operation
 */
export interface TerminalScreenshotResult {
  success: boolean;
  screenshotPath?: string;
  error?: string;
  format?: string;
}

/**
 * Provider capabilities - what features this provider supports
 */
export interface TerminalProviderCapabilities {
  /** Whether the provider supports reading terminal content as text */
  textExtraction: boolean;
  /** Whether the provider supports visual capture/streaming */
  visualCapture: boolean;
  /** Whether the provider supports live streaming */
  liveStreaming: boolean;
  /** Whether the provider can run commands programmatically */
  programmaticExecution: boolean;
  /** Whether the provider can send keystrokes */
  keystrokeInjection: boolean;
  /** Whether sessions are headless (no visible window) */
  headless: boolean;
  /** Provider type identifier */
  providerType: TerminalProviderType;
}

/**
 * External terminal window information (for listing open terminals)
 */
export interface ExternalTerminalWindow {
  windowId: string;
  windowNumber?: number;
  title: string;
  terminalApp: ExternalTerminalApp;
  bundleId: string;
  appName: string;
  isOnScreen: boolean;
  isFrontmost?: boolean;
  bounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

/**
 * ITerminalProvider - Interface for terminal automation providers
 *
 * Implementations:
 * - PtyTerminalProvider: Uses node-pty for headless terminal sessions
 * - DesktopAutomationTerminalProvider: Uses DesktopService for external terminal control (macOS)
 */
export interface ITerminalProvider {
  /**
   * Get the capabilities of this provider
   */
  getCapabilities(): TerminalProviderCapabilities;

  /**
   * Create a new terminal session
   */
  createSession(options?: TerminalCreateOptions): Promise<TerminalSessionInfo>;

  /**
   * Type text into the terminal
   */
  type(
    sessionId: string,
    text: string,
    options?: TerminalTypeOptions
  ): Promise<TerminalTypeResult>;

  /**
   * Read terminal content
   * For PTY: reads from the pty backlog
   * For JXA: uses AppleScript to get terminal contents
   */
  readContent(sessionId: string, options?: TerminalReadOptions): Promise<TerminalReadResult>;

  /**
   * Take a screenshot of the terminal
   * For PTY: not supported (headless)
   * For JXA: uses desktop capturer
   */
  screenshot(
    sessionId: string,
    savePath: string,
    options?: TerminalScreenshotOptions
  ): Promise<TerminalScreenshotResult>;

  /**
   * Check if a session exists and is active
   */
  hasSession(sessionId: string): boolean;

  /**
   * Get session info
   */
  getSessionInfo(sessionId: string): TerminalSessionInfo | null;

  /**
   * List all sessions
   */
  listSessions(): TerminalSessionInfo[];

  /**
   * Close a terminal session
   */
  closeSession(sessionId: string): Promise<void>;

  /**
   * Close all sessions
   */
  closeAllSessions(): Promise<void>;
}

/**
 * Interface for providers that can list external terminal windows (JXA only)
 */
export interface IExternalTerminalProvider extends ITerminalProvider {
  /**
   * List all open terminal windows on the system
   */
  listOpenTerminals(): Promise<ExternalTerminalWindow[]>;

  /**
   * Attach to an existing terminal window
   */
  attachToWindow(
    windowId: string,
    options?: { agentId?: string; sessionId?: string }
  ): Promise<TerminalSessionInfo>;
}

/**
 * Provider selection criteria
 */
export interface TerminalProviderSelectionCriteria {
  /** Whether to use external terminal (OSA) or internal PTY */
  useExternalTerminal: boolean;
  /** Platform */
  platform: NodeJS.Platform;
  /** Preferred terminal app (for JXA) */
  preferredTerminalApp?: ExternalTerminalApp;
}

/**
 * Determine which provider to use based on criteria
 */
export function selectTerminalProvider(criteria: TerminalProviderSelectionCriteria): TerminalProviderType {
  // OSA is only available on macOS
  if (criteria.platform !== 'darwin') {
    return 'pty';
  }

  // Use OSA if external terminal is requested
  if (criteria.useExternalTerminal) {
    return 'osa';
  }

  // Default to PTY for internal terminals
  return 'pty';
}

/**
 * Get bundle ID for an external terminal app
 */
export function getTerminalBundleId(app: ExternalTerminalApp): string {
  switch (app) {
    case 'terminal':
      return 'com.apple.Terminal';
    case 'iterm2':
      return 'com.googlecode.iterm2';
    case 'warp':
      return 'dev.warp.Warp-Stable';
    case 'alacritty':
      return 'org.alacritty';
    case 'kitty':
      return 'net.kovidgoyal.kitty';
    default:
      return 'com.apple.Terminal';
  }
}

/**
 * Get app name for an external terminal app
 */
export function getTerminalAppName(app: ExternalTerminalApp): string {
  switch (app) {
    case 'terminal':
      return 'Terminal';
    case 'iterm2':
      return 'iTerm';
    case 'warp':
      return 'Warp';
    case 'alacritty':
      return 'Alacritty';
    case 'kitty':
      return 'kitty';
    default:
      return 'Terminal';
  }
}

/**
 * Detect terminal app from bundle ID
 */
export function detectTerminalApp(bundleId: string): ExternalTerminalApp | null {
  const lowerBundleId = bundleId.toLowerCase();
  if (lowerBundleId.includes('com.apple.terminal')) return 'terminal';
  if (lowerBundleId.includes('iterm')) return 'iterm2';
  if (lowerBundleId.includes('warp')) return 'warp';
  if (lowerBundleId.includes('alacritty')) return 'alacritty';
  if (lowerBundleId.includes('kitty')) return 'kitty';
  return null;
}
