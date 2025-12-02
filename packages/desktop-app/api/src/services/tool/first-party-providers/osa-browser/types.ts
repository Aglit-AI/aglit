import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../tool-provider-types';

/**
 * Supported browsers for OSA automation
 */
export type OSABrowserType = 'chrome' | 'safari' | 'firefox' | 'edge';

/**
 * Browser window information from AppleScript
 */
export interface OSABrowserWindow {
  id: number;
  index: number;
  name: string;
  bounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

/**
 * Browser tab information from AppleScript
 */
export interface OSABrowserTab {
  id: number;
  index: number;
  url: string;
  title: string;
  loading: boolean;
  windowId: number;
}

/**
 * OSA Browser session state
 */
export interface OSABrowserSession {
  sessionId: string;
  browserId: string;
  agentId: string;
  browserType: OSABrowserType;
  createdAt: Date;
  lastActivity: number;
  windowId?: number;
  tabIndex?: number;
  currentUrl?: string;
  currentTitle?: string;
  consoleLogs: OSAConsoleLogEntry[];
  userActions: OSAUserActionEntry[];
  jsExecutionEnabled?: boolean;
}

/**
 * Console log entry (captured via JS injection)
 */
export interface OSAConsoleLogEntry {
  timestamp: number;
  type: 'log' | 'warn' | 'error' | 'info' | 'debug';
  text: string;
  args?: string[];
}

/**
 * User action entry for tracking
 */
export interface OSAUserActionEntry {
  timestamp: number;
  action: string;
  target?: string;
  value?: string;
  url?: string;
}

/**
 * Navigation result
 */
export interface OSANavigationResult {
  success: boolean;
  url: string;
  title: string;
  error?: string;
  sessionId: string;
}

/**
 * JavaScript execution result
 */
export interface OSAJavaScriptResult {
  success: boolean;
  result?: any;
  error?: string;
}

/**
 * Screenshot result
 */
export interface OSAScreenshotResult {
  success: boolean;
  path?: string;
  error?: string;
}

/**
 * OSA Browser tool interface
 */
export interface OSABrowserTool {
  id: string;
  name: string;
  displayName?: string;
  description: string;
  shortDescription?: string;
  categories: string[];
  providerId: string;
  autoExecute: boolean;
  inputSchema: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
  validateArgs?: (args: any) => void;
  execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult>;
}

/**
 * Browser-specific AppleScript commands
 */
export interface BrowserAppleScriptCommands {
  /** Open URL in active tab */
  navigateTo: (url: string) => string;
  /** Get current URL */
  getUrl: () => string;
  /** Get page title */
  getTitle: () => string;
  /** Execute JavaScript */
  executeJs: (code: string) => string;
  /** Get tab list */
  getTabs: () => string;
  /** Create new tab */
  newTab: (url?: string) => string;
  /** Close current tab */
  closeTab: () => string;
  /** Switch to tab by index */
  switchTab: (index: number) => string;
  /** Activate/focus browser */
  activate: () => string;
  /** Check if loading */
  isLoading: () => string;
  /** Enable JS from Apple Events (Chrome only) */
  enableJsAccess?: () => string;
}

/**
 * Security options for OSA browser sessions
 */
export interface OSABrowserSecurityOptions {
  allowedOrigins?: string[];
  browserType?: OSABrowserType;
  timeoutMs?: number;
}
