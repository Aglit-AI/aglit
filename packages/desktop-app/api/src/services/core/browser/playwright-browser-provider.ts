import type {
  DebuggerBreakpointInfo,
  DebuggerCallFrame,
  DebuggerScriptInfo,
  DebuggerState,
  DebuggerVariable,
  LiveStreamController,
  VisualFrame,
} from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import { exec, execFile, spawn } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import type { Browser, BrowserContext, CDPSession, ElectronApplication, Page } from 'playwright';
import { container, inject, singleton } from 'tsyringe';
import { promisify } from 'util';
import { WebSocket } from 'undici';
import { APP_SCHEME } from '../../../config/app-scheme';
import { PathManager } from '../../../utils/path-manager';
import { AgentManagementService } from '../../agent/agent-management-service';
import { BrowserProfileService, type BrowserProfile } from '../../profile/browser-profile-service';
import { deriveBrowserStreamId } from '../../provider/support/tool-event-service';
import { FileStorageManager } from '../file-storage-manager';
import { SessionManager } from '../session-manager';
import { WindowManagementService } from '../window';
import { CdpBrowserAutomationService } from './cdp-browser-automation-service';
import type {
  BrowserProviderJavaScriptResult,
  BrowserProviderPageInfo,
  BrowserProviderScreenshotOptions,
  BrowserProviderScreenshotResult,
  BrowserProviderSessionInfo,
} from './browser-provider-interface';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
type BrowserProfileSessionModeDefinition = 'real' | 'ephemeral-sandbox' | 'reusable-sandbox';
const BROWSER_PROFILE_SESSION_MODE_SET = new Set<BrowserProfileSessionModeDefinition>([
  'real',
  'ephemeral-sandbox',
  'reusable-sandbox',
]);

const DEVTOOLS_URL_PREFIXES = [
  'devtools://',
  'chrome-devtools://',
  'chrome://devtools',
  'edge-devtools://',
];

const isDevtoolsLikeUrl = (value?: string | null): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return DEVTOOLS_URL_PREFIXES.some(prefix => normalized.startsWith(prefix));
};

const toFiniteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const safePageUrl = (page?: Page | null): string | undefined => {
  if (!page) {
    return undefined;
  }
  try {
    return page.url();
  } catch {
    return undefined;
  }
};

const safePageTitle = async (page?: Page | null): Promise<string | null> => {
  if (!page) {
    return null;
  }
  try {
    return await page.title();
  } catch {
    return null;
  }
};

const extractBrowserFrameMetrics = (
  metadata: Record<string, any> | undefined
): Pick<
  VisualFrame,
  | 'viewportWidth'
  | 'viewportHeight'
  | 'scrollX'
  | 'scrollY'
  | 'devicePixelRatio'
  | 'captureWidth'
  | 'captureHeight'
  | 'offsetX'
  | 'offsetY'
> => {
  if (!metadata || typeof metadata !== 'object') {
    return {};
  }

  const viewportWidth = toFiniteNumber(metadata.deviceWidth ?? metadata.viewportWidth);
  const viewportHeight = toFiniteNumber(metadata.deviceHeight ?? metadata.viewportHeight);
  const scrollX = toFiniteNumber(metadata.scrollOffsetX ?? metadata.scrollX);
  const scrollY = toFiniteNumber(metadata.scrollOffsetY ?? metadata.scrollY);
  const devicePixelRatio = toFiniteNumber(
    metadata.deviceScaleFactor ?? metadata.pageScaleFactor ?? metadata.scale
  );
  const captureWidth = toFiniteNumber(metadata.width ?? metadata.captureWidth);
  const captureHeight = toFiniteNumber(metadata.height ?? metadata.captureHeight);
  const offsetX = toFiniteNumber(metadata.offsetLeft ?? metadata.offsetX);
  const offsetY = toFiniteNumber(metadata.offsetTop ?? metadata.offsetY);

  return {
    viewportWidth,
    viewportHeight,
    scrollX,
    scrollY,
    devicePixelRatio,
    captureWidth,
    captureHeight,
    offsetX,
    offsetY,
  };
};

/**
 * Determine the best windowName for a browser stream event.
 * Prefers new page title, then falls back to existing title, then 'Untitled'.
 * Never uses URL to avoid flickering.
 */
const resolveBrowserWindowName = (
  pageTitle: string | null,
  _pageUrl: string | undefined,
  existingWindowName?: string | null
): string => {
  // Prefer page title over URL to avoid showing raw URLs as window names
  const normalizedTitle = pageTitle && pageTitle.trim().length > 0 ? pageTitle.trim() : null;
  if (normalizedTitle) {
    return normalizedTitle;
  }
  // Fall back to existing window name if we had one before
  const normalizedExisting =
    typeof existingWindowName === 'string' && existingWindowName.trim().length > 0
      ? existingWindowName.trim()
      : null;
  if (normalizedExisting) {
    return normalizedExisting;
  }
  return 'Browser';
};

const deriveStreamIdFromWindow = (
  sessionId: string,
  windowId: string | undefined,
  fallbackBrowserId: string
): string => {
  const resolvedWindowId =
    typeof windowId === 'string' && windowId.trim().length > 0 ? windowId.trim() : undefined;
  const resolvedBrowserId =
    typeof fallbackBrowserId === 'string' && fallbackBrowserId.trim().length > 0
      ? fallbackBrowserId.trim()
      : 'browser';
  return deriveBrowserStreamId(sessionId, { windowId: resolvedWindowId ?? resolvedBrowserId });
};

type BrowserRuntime = 'chrome' | 'electron' | 'electron-automation' | 'aglit-self';

export interface BrowserCookieDefinition {
  name: string;
  value: string;
  url?: string;
  domain?: string;
  path?: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
}

export interface BrowserSecurityOptions {
  allowedOrigins?: string[];
  // headless?: boolean;  // Commented out - always run in headed mode
  timeoutMs?: number;
  browserProfileId?: string;
  runtime?: BrowserRuntime;
  forcePlaywright?: boolean;
  electronMainPath?: string;
  startInFocus?: boolean;
  forkProfile?: boolean; // If true, clone profile data to isolated session directory
  displayNumber?: number; // Which display/screen to open the window on (0 = primary, 1 = secondary, etc.)
  automationAppId?: string; // Internal app identifier for electron-automation runtime recovery/bootstrap
  initialCookies?: BrowserCookieDefinition[];
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge'; // Browser type for desktop automation (OSA)
  tabId?: number; // Optional tab ID for extension sessions
  openInNewTab?: boolean; // For extension navigation: open a new tab instead of reusing active
  openInBackground?: boolean; // For extension open_tab/new-tab navigation: do not steal focus
  allowElectronRelaunchRecovery?: boolean; // For explicit window attaches, fail instead of relaunching the target app
  suppressControlIndicator?: boolean; // Suppress local browser control indicator for remote-session tool use
}

export interface ElectronLogEntry {
  timestamp: number;
  stream: 'stdout' | 'stderr';
  text: string;
}

export interface BrowserSession {
  browser?: Browser;
  context: BrowserContext;
  page: Page;
  sessionId: string;
  windowId: string;
  currentUrl?: string;
  currentTitle?: string;
  lastKnownWindowId?: string;
  internalSessionId: string;
  browserProfileId?: string;
  networkLogs: NetworkLogEntry[];
  consoleLogs: ConsoleLogEntry[];
  userActions: UserActionEntry[];
  agentId: string;
  createdAt: Date;
  runtime: BrowserRuntime;
  electronApp?: ElectronApplication;
  browserPid?: number; // PID of the browser process for liveness checking
  debuggingPort?: number;
  tracingSupported: boolean;
  tracingActive: boolean;
  latestScreenshotPath?: string | null;
  devtoolsShown?: boolean;
  startInFocus: boolean;
  previousFrontmostProcess?: string | null;
  needsWarmupFocus?: boolean;
  electronLogs?: ElectronLogEntry[];
  electronLogListeners?: {
    stdout?: (data: any) => void;
    stderr?: (data: any) => void;
  };
  networkBlockingEnabled?: boolean;
  networkBlockingAllowedOrigins?: string[] | null;
  profileForked?: boolean;
  sessionProfilePath?: string;
  profileSourcePath?: string;
  automationAppId?: string;
  lastActivity: number;
}

interface ChromeProcessInfo {
  pid: number;
  debuggingPort?: number;
}

interface BrowserProfileSessionRecord {
  sessionId: string;
  profileId: string;
  agentId: string;
  runtime: BrowserRuntime;
  startTime: string;
  endTime?: string;
  lastUrl?: string;
  lastTitle?: string;
  status: 'active' | 'ended';
  recordingPath?: string;
  thumbnailPath?: string;
  windowId?: string;
  streamId?: string;
}

/**
 * Tracks the state of a CDP debugger session for a browser
 */
type DebuggerScriptState = DebuggerScriptInfo & {
  assetHostPath?: string;
  assetSharedPath?: string;
  streamId?: string;
  initialized?: boolean;
  displayName?: string;
  source?: string;
};

export interface DebuggerSessionState {
  cdpSession: CDPSession;
  enabled: boolean;
  isPaused: boolean;
  pausedAt?: {
    scriptId: string;
    lineNumber: number;
    columnNumber: number;
    functionName?: string;
  };
  pauseReason?: 'breakpoint' | 'exception' | 'debuggerStatement' | 'step' | 'other';
  exception?: { text: string; objectId?: string };
  callStack?: DebuggerCallFrame[];
  scripts: Map<string, DebuggerScriptState>;
  breakpoints: Map<string, DebuggerBreakpointInfo>;
  pauseOnExceptions: 'none' | 'uncaught' | 'all';
  agentId: string;
  sessionId: string;
  windowId: string;
}

interface ElectronAutomationConfig {
  port: number;
  host: string;
  updatedAt?: string;
  pid?: number;
  token?: string;
  appId?: string;
}

interface ElectronAutomationTargetDescriptor {
  id?: string;
  type?: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

export interface NetworkLogEntry {
  id: string;
  timestamp: number;
  url: string;
  method: string;
  status?: number;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  requestBody?: string;
  responseBody?: string;
  resourceType?: string;
  size?: number;
  error?: string;
}

interface NetworkRequestSummaryEntry {
  index: number;
  method: string;
  url?: string;
  status?: number | string;
  timestamp?: string | number;
  durationMs?: number | null;
  file: string;
  source: 'trace' | 'session';
}

export interface ConsoleLogEntry {
  timestamp: number;
  type: string;
  text: string;
  location?: string;
  args: string[];
}

export interface UserActionEntry {
  timestamp: number;
  action: string;
  target?: string;
  value?: string;
  url?: string;
}

export interface BrowserNavigationResult {
  sessionId: string;
  url: string;
  title: string;
  success: boolean;
  error?: string;
  windowId?: string;
  tabId?: number;
  sessionPath?: string;
  netLogPath?: string; // Path to Chrome network log file (OSA browser with net-log only)
}

export interface BrowserSessionPathDetails {
  sessionPath: string;
  screenshotPath: string;
  networkRequestsPath: string;
  consoleLogsPath: string;
  pageHtmlPath?: string;
  userActionsPath: string;
  hostPaths?: {
    sessionPath: string;
    screenshotPath: string;
    networkRequestsPath: string;
    consoleLogsPath: string;
    pageHtmlPath?: string;
    userActionsPath: string;
  };
}

export interface BrowserCapturePathDetails {
  capturePath: string;
  screenshotPath: string;
  indexHtmlPath: string;
  networkRequestsPath: string;
  consoleLogsPath: string;
  traceZipPath?: string;
  hostPaths?: {
    capturePath: string;
    screenshotPath: string;
    indexHtmlPath: string;
    networkRequestsPath: string;
    consoleLogsPath: string;
    traceZipPath?: string;
  };
}

export interface BrowserConsoleLogEntryView {
  index: number;
  timestamp: string;
  level: string;
  message: string;
  location?: string | null;
  arguments?: string[];
  preview: string;
}

export interface BrowserConsoleLogSnapshot {
  sessionId: string;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
  countsByLevel: Record<string, number>;
  filters: {
    levels?: string[];
    search?: string | null;
  };
  entries: BrowserConsoleLogEntryView[];
  file: {
    hostPath: string;
    assetPath?: string;
    sharedPath?: string;
  };
}

export interface BrowserToolMetadata {
  sessionId: string;
  agentId: string;
  url: string;
  title: string;
  timestamp: string;
  pageOverview: any;
  humanReadableContent?: string;
  sessionStats: any;
  source?: string;
  pageMetadata: {
    title: string;
    url: string;
    timestamp: string;
    viewport: ReturnType<Page['viewportSize']>;
    sessionId: string;
    agentId: string;
  };
  paths: {
    session: BrowserSessionPathDetails;
    capture?: BrowserCapturePathDetails;
  };
  capturePath?: string;
  screenshotPath?: string;
  indexHtmlPath?: string;
  networkRequestsPath?: string;
  consoleLogsPath?: string;
  traceZipPath?: string;
}

@singleton()
export class PlaywrightBrowserProvider {
  private static readonly DEFAULT_WINDOW_BOUNDS = Object.freeze({
    width: 1400,
    height: 900,
  });
  private sessions: Map<string, BrowserSession> = new Map();
  private sessionAliases: Map<string, Set<string>> = new Map();
  private desktopWindowSessionMap: Map<string, string> = new Map();
  private storageManager: FileStorageManager;
  private defaultSessionId = 'default';
  private playwrightModule: typeof import('playwright') | null = null;
  private stealthChromiumLauncher: (typeof import('playwright'))['chromium'] | null = null;
  private stealthPluginApplied = false;

  // Memory management constants
  private static readonly MAX_TRACE_FILES = 50; // Max trace files to keep
  private static readonly MAX_SCREENSHOT_FILES = 20; // Max screenshots to keep
  private static readonly MAX_ACTION_FILES = 100; // Max action files to keep
  private static readonly MAX_NETWORK_FILES = 200; // Max network files to keep

  public static readonly TOOL_TIMEOUT_MS = 30000; // Hard ceiling for tool operations
  public static readonly DEFAULT_NAVIGATION_TIMEOUT_MS = 15000;
  private static readonly SCREENSHOT_TIMEOUT_MS = 2000; // Reduced from 10000ms - fail fast and use CDP fallback
  private static readonly WARMUP_FOCUS_DURATION_MS = 100; // Minimal delay to ensure page loads in view
  private static readonly POST_NAVIGATION_FOCUS_DELAY_MS = 0; // No delay - page just needs to be visible

  // Network logging constants
  private static readonly MAX_NETWORK_LOGS = 1000;
  private static readonly MAX_CONSOLE_LOGS = 1000;

  // Remote debugging configuration (avoid Electron default debugging port 9222)
  private static readonly REMOTE_DEBUG_PORT = 9422;
  private static readonly MAX_DEBUG_PORT = 65535;
  private static nextAvailablePort = PlaywrightBrowserProvider.REMOTE_DEBUG_PORT;
  private static readonly activeDebuggingPorts: Set<number> = new Set();
  private static portLock: Promise<void> = Promise.resolve();
  private static readonly IDLE_TIMEOUT_MS = 30_000; // 30 seconds - disconnect to stop "debugging" message
  private static readonly PROFILE_HISTORY_SAVE_DEBOUNCE_MS = 2_500;
  private idleCheckInterval: NodeJS.Timeout;

  private sessionPorts: Map<string, number> = new Map();
  private profileSessionHistory: Map<string, Map<string, BrowserProfileSessionRecord>> = new Map();
  private profileHistorySaveTimers: Map<string, NodeJS.Timeout> = new Map();
  private profileHistoryLastPersistedContent: Map<string, string> = new Map();
  private agentActiveSessions: Map<string, Map<string, string>> = new Map();
  private screencastSessions: Map<
    string,
    {
      cdpSession: CDPSession;
      handler: (payload: any) => void;
      listeners: Set<
        (frame: { data: string; metadata: Record<string, any>; format: string }) => void
      >;
      format: string;
      quality: number;
      everyNthFrame: number;
      maxWidth?: number;
      maxHeight?: number;
    }
  > = new Map();
  private chromeExecutablePath: string | null = null;

  // Track CDP debugger sessions (key: internalSessionId)
  private debuggerSessions: Map<string, DebuggerSessionState> = new Map();

  constructor(
    @inject('StorageManager') storageManager: FileStorageManager,
    @inject('BrowserProfileService') private browserProfileService: BrowserProfileService,
    @inject('SessionManager') private sessionManager: SessionManager,
    @inject('LiveStreamControllerService')
    private readonly liveStreamControllerService: LiveStreamController,
    @inject(WindowManagementService)
    private readonly windowManagementService: WindowManagementService
  ) {
    this.storageManager = storageManager;
    console.log('🔧 [BrowserService] Initialized with StorageManager integration');
    // Check for idle sessions every 10 seconds
    this.idleCheckInterval = setInterval(() => this.checkIdleSessions(), 10_000);
    this.idleCheckInterval.unref();
  }

  private checkIdleSessions(): void {
    const now = Date.now();
    for (const session of this.sessions.values()) {
      if (
        now - session.lastActivity > PlaywrightBrowserProvider.IDLE_TIMEOUT_MS &&
        this.shouldSuspendSessionWhenIdle(session)
      ) {
        this.suspendSession(session);
      }
    }
  }

  protected shouldSuspendSessionWhenIdle(session: BrowserSession): boolean {
    return !this.isElectronAutomationRuntime(session.runtime);
  }

  private suspendSession(session: BrowserSession): void {
    // Close idle browser sessions to stop "debugging your browser" message
    const sessionId = session.internalSessionId;
    console.log(
      `🔌 [BrowserService] Closing idle browser session ${sessionId} after ${PlaywrightBrowserProvider.IDLE_TIMEOUT_MS / 1000}s of inactivity`
    );
    // Use closeSession but don't await - fire and forget during idle check
    this.closeSession(sessionId, session.agentId).catch(error => {
      console.warn(`⚠️ [BrowserService] Failed to close idle session ${sessionId}:`, error);
    });
  }

  private normalizeBrowserId(windowId: string | undefined): string {
    if (typeof windowId !== 'string') {
      return 'default';
    }
    const normalized = windowId.trim();
    return normalized.length > 0 ? normalized : 'default';
  }

  private resolveBrowserIdAlias(
    _agentId?: string,
    _sessionId?: string,
    windowId?: string
  ): string | undefined {
    if (typeof windowId !== 'string') {
      return windowId;
    }
    const trimmed = windowId.trim();
    if (trimmed.length === 0) {
      return undefined;
    }

    const mappedSessionKey = this.desktopWindowSessionMap.get(trimmed);
    if (mappedSessionKey) {
      const mappedSession = this.sessions.get(mappedSessionKey);
      if (mappedSession) {
        return mappedSession.windowId;
      }
    }

    return trimmed;
  }

  protected isElectronAutomationRuntime(runtime: BrowserRuntime | undefined): boolean {
    return runtime === 'electron-automation' || runtime === 'aglit-self';
  }

  private isElectronAutomationWindowId(windowId: string | undefined): boolean {
    if (typeof windowId !== 'string') {
      return false;
    }
    const normalized = windowId.trim().toLowerCase();
    return normalized.startsWith('electron-automation') || normalized.startsWith('aglit-self');
  }

  private async configureDevtoolsPreferences(sessionProfilePath: string): Promise<void> {
    try {
      const defaultProfilePath = path.join(sessionProfilePath, 'Default');
      await fs.promises.mkdir(defaultProfilePath, { recursive: true });
      const preferencesPath = path.join(defaultProfilePath, 'Preferences');

      let preferences: Record<string, any> = {};
      if (fs.existsSync(preferencesPath)) {
        try {
          const raw = await fs.promises.readFile(preferencesPath, 'utf-8');
          preferences = JSON.parse(raw);
        } catch (error) {
          console.warn(`⚠️ [BrowserService] Unable to parse existing DevTools preferences:`, error);
        }
      }

      const devtools = preferences.devtools ?? {};
      const devtoolsPreferences: Record<string, any> = devtools.preferences ?? {};

      const desiredPreferences: Record<string, string> = {
        currentDockState: '"undocked"',
        lastDockState: '"undocked"',
        'panel-selectedTab': '"console"',
        selectedPanel: '"console"',
        'settings.splitViewState':
          '{"vertical":{"size":0.6,"orientation":1},"horizontal":{"size":0.4,"orientation":0}}',
        'console.showWelcome': 'false',
      };

      let changed = false;
      for (const [key, value] of Object.entries(desiredPreferences)) {
        if (devtoolsPreferences[key] !== value) {
          devtoolsPreferences[key] = value;
          changed = true;
        }
      }

      if (!changed) {
        return;
      }

      preferences.devtools = {
        ...devtools,
        preferences: {
          ...devtoolsPreferences,
        },
      };

      await fs.promises.writeFile(preferencesPath, JSON.stringify(preferences, null, 2), 'utf-8');
    } catch (error) {
      console.warn(
        '⚠️ [BrowserService] Failed to configure DevTools preferences for session profile:',
        error
      );
    }
  }

  private buildInternalSessionId(sessionId: string, agentId: string, windowId?: string): string {
    const normalizedAgent = (agentId || 'unknown-agent').trim() || 'unknown-agent';
    const normalizedSession = (sessionId || this.defaultSessionId).trim() || this.defaultSessionId;
    const normalizedBrowserId = this.normalizeBrowserId(windowId);
    return `${normalizedAgent}::${normalizedSession}::${normalizedBrowserId}`;
  }

  private registerSessionInstance(session: BrowserSession): void {
    const aliasKey = session.sessionId;
    let aliasSet = this.sessionAliases.get(aliasKey);
    if (!aliasSet) {
      aliasSet = new Set<string>();
      this.sessionAliases.set(aliasKey, aliasSet);
    }
    aliasSet.add(session.internalSessionId);
    this.sessions.set(session.internalSessionId, session);
  }

  private unregisterSessionInstance(session: BrowserSession): void {
    const aliasKey = session.sessionId;
    const aliasSet = this.sessionAliases.get(aliasKey);
    if (aliasSet) {
      aliasSet.delete(session.internalSessionId);
      if (aliasSet.size === 0) {
        this.sessionAliases.delete(aliasKey);
      }
    }
    this.sessions.delete(session.internalSessionId);
    this.unregisterDesktopWindowAlias(session);
  }

  private registerDesktopWindowAlias(session: BrowserSession, desktopWindowId: string): void {
    const trimmed = typeof desktopWindowId === 'string' ? desktopWindowId.trim() : '';
    if (!trimmed) {
      return;
    }

    this.unregisterDesktopWindowAlias(session);
    this.desktopWindowSessionMap.set(trimmed, session.internalSessionId);
    session.lastKnownWindowId = trimmed;
  }

  private unregisterDesktopWindowAlias(session: BrowserSession): void {
    const current =
      typeof session.lastKnownWindowId === 'string' ? session.lastKnownWindowId.trim() : '';
    if (!current) {
      return;
    }
    const mappedKey = this.desktopWindowSessionMap.get(current);
    if (mappedKey && mappedKey === session.internalSessionId) {
      this.desktopWindowSessionMap.delete(current);
    }
    session.lastKnownWindowId = undefined;
  }

  protected getSessionByWindowIdentifier(windowId: string): BrowserSession | undefined {
    const trimmed = typeof windowId === 'string' ? windowId.trim() : '';
    if (!trimmed) {
      return undefined;
    }

    const mappedKey = this.desktopWindowSessionMap.get(trimmed);
    if (mappedKey) {
      const session = this.sessions.get(mappedKey);
      if (session) {
        return session;
      }
    }

    const normalized = this.normalizeBrowserId(trimmed);
    for (const session of this.sessions.values()) {
      if (this.normalizeBrowserId(session.windowId) === normalized) {
        return session;
      }
    }
    return undefined;
  }

  private resolveInternalSessionId(
    sessionId: string,
    agentId?: string,
    windowId?: string
  ): string | undefined {
    if (!sessionId) {
      return undefined;
    }

    const aliasedBrowserId = this.resolveBrowserIdAlias(agentId, sessionId, windowId);
    if (agentId) {
      const composite = this.buildInternalSessionId(sessionId, agentId, aliasedBrowserId);
      if (this.sessions.has(composite)) {
        return composite;
      }
    }

    const aliasSet = this.sessionAliases.get(sessionId);
    if (!aliasSet || aliasSet.size === 0) {
      return undefined;
    }

    if (aliasSet.size === 1) {
      return aliasSet.values().next().value;
    }

    const matchingKeys: string[] = [];
    for (const key of aliasSet) {
      const session = this.sessions.get(key);
      if (session) {
        if (
          !windowId ||
          this.normalizeBrowserId(session.windowId) === this.normalizeBrowserId(windowId)
        ) {
          matchingKeys.push(key);
        }
      }
    }

    if (matchingKeys.length === 1) {
      return matchingKeys[0];
    }

    if (matchingKeys.length > 1) {
      let latestKey: string | undefined;
      let latestCreatedAt = -Infinity;
      for (const key of matchingKeys) {
        const session = this.sessions.get(key);
        if (session) {
          const createdAt = session.createdAt?.getTime?.() ?? 0;
          if (createdAt >= latestCreatedAt) {
            latestCreatedAt = createdAt;
            latestKey = key;
          }
        }
      }
      return latestKey;
    }

    let latestKey: string | undefined;
    let latestCreatedAt = -Infinity;
    for (const key of aliasSet) {
      const session = this.sessions.get(key);
      if (session) {
        const createdAt = session.createdAt?.getTime?.() ?? 0;
        if (createdAt >= latestCreatedAt) {
          latestCreatedAt = createdAt;
          latestKey = key;
        }
      }
    }

    return latestKey;
  }

  private resolveScreencastKey(sessionId: string, agentId?: string): string | undefined {
    const internal = this.resolveInternalSessionId(sessionId, agentId);
    if (internal && this.screencastSessions.has(internal)) {
      return internal;
    }
    if (this.screencastSessions.has(sessionId)) {
      return sessionId;
    }
    for (const key of this.screencastSessions.keys()) {
      if (key.includes(`::${sessionId}::`)) {
        return key;
      }
    }
    return undefined;
  }

  private readLatestScreenshotPath(sessionPath: string): string | null {
    const pointerPath = path.join(sessionPath, 'latest-screenshot.txt');
    try {
      const relative = fs.readFileSync(pointerPath, 'utf-8').trim();
      if (relative) {
        const resolved = path.resolve(sessionPath, relative);
        if (this.isPathWithin(resolved, sessionPath) && fs.existsSync(resolved)) {
          return resolved;
        }
      }
    } catch {
      // ignore pointer read errors
    }

    const screenshotsRoot = path.join(sessionPath, 'screenshots');
    try {
      if (fs.existsSync(screenshotsRoot)) {
        const domainEntries = fs.readdirSync(screenshotsRoot, { withFileTypes: true });
        let latest: { path: string; mtime: number } | null = null;

        for (const entry of domainEntries) {
          if (!entry.isDirectory()) {
            continue;
          }

          const domainPath = path.join(screenshotsRoot, entry.name);
          const files = fs.readdirSync(domainPath, { withFileTypes: true });
          for (const fileEntry of files) {
            if (!fileEntry.isFile()) {
              continue;
            }
            const candidatePath = path.join(domainPath, fileEntry.name);
            const stats = fs.statSync(candidatePath);
            const modified = stats.mtimeMs;
            if (!latest || modified > latest.mtime) {
              latest = { path: candidatePath, mtime: modified };
            }
          }
        }

        if (latest && fs.existsSync(latest.path)) {
          return latest.path;
        }
      }
    } catch {
      // ignore directory scan errors
    }

    return null;
  }

  private async resolveChromiumWindowIdentity(
    session: BrowserSession,
    options?: { fallbackWindowName?: string | null }
  ): Promise<{
    desktopWindowId?: string;
    appId: string;
    appName: string;
    windowName: string;
    appIcon?: string | null;
  }> {
    const fallbackWindowName = this.fallbackWindowName(options?.fallbackWindowName);
    const fallbackIdentity = {
      desktopWindowId: undefined,
      appId: 'com.google.Chrome',
      appName: 'Google Chrome',
      windowName: fallbackWindowName,
    };

    if (!session.browserPid) {
      return fallbackIdentity;
    }

    try {
      const windows = await this.windowManagementService.enumerateWindows();
      const matches = windows.filter(window => window.pid === session.browserPid);
      if (matches.length === 0) {
        return fallbackIdentity;
      }
      const preferred =
        matches.find(window => window.isOnScreen) ??
        matches.find(window => typeof window.windowNumber === 'number') ??
        matches[0];
      if (!preferred) {
        return fallbackIdentity;
      }

      try {
        const identity = await this.windowManagementService.getWindowIdentity(preferred.id);
        if (identity) {
          const icon =
            typeof identity.appIcon === 'string' && identity.appIcon.trim().length > 0
              ? identity.appIcon
              : identity.appId
                ? await this.windowManagementService.getAppIconBase64(identity.appId)
                : null;
          return {
            desktopWindowId: identity.windowId,
            appId: identity.appId,
            appName: identity.appName,
            windowName: identity.windowName ?? fallbackWindowName,
            appIcon: icon ?? null,
          };
        }
      } catch (error) {
        console.warn(
          '⚠️ [BrowserService] Failed to resolve Playwright window via WindowManagementService:',
          error
        );
      }

      let fallbackIcon: string | null = null;
      const appId = preferred.appId || fallbackIdentity.appId;
      if (appId) {
        try {
          fallbackIcon = await this.windowManagementService.getAppIconBase64(appId);
        } catch {
          fallbackIcon = null;
        }
      }

      return {
        desktopWindowId: preferred.id,
        appId: appId || fallbackIdentity.appId,
        appName: preferred.appName || preferred.ownerName || fallbackIdentity.appName,
        windowName: preferred.title || fallbackWindowName,
        appIcon: fallbackIcon,
      };
    } catch (error) {
      console.warn(
        '⚠️ [BrowserService] Failed to enumerate windows for Playwright session:',
        error
      );
    }
    return fallbackIdentity;
  }

  private fallbackWindowName(preferredName?: string | null): string {
    const normalizedName = preferredName?.trim();
    return normalizedName && normalizedName.length > 0 ? normalizedName : 'Browser';
  }

  // Live streaming is now handled globally by ToolExecutionStreamingInterceptor
  // which starts window recording based on tool result metadata (windowId, appId, etc.)

  private findSession(
    sessionId: string,
    agentId?: string,
    windowId?: string
  ): BrowserSession | undefined {
    const key = this.resolveInternalSessionId(sessionId, agentId, windowId);
    return key ? this.sessions.get(key) : undefined;
  }

  getSessionInfo(sessionId: string): BrowserProviderSessionInfo | null {
    const session = this.findSession(sessionId);
    if (!session) {
      return null;
    }

    return {
      sessionId: session.sessionId,
      agentId: session.agentId,
      windowId: session.windowId,
      isActive: true,
      url: safePageUrl(session.page),
      title: undefined,
      browserType: session.runtime,
      createdAt: session.createdAt,
    };
  }

  async getPageInfo(sessionId: string): Promise<BrowserProviderPageInfo> {
    const session = this.requireSession(sessionId);
    const page = session.page;
    const url = safePageUrl(page) ?? session.currentUrl ?? '';
    let title: string;
    try {
      title = (await page.title()) ?? session.currentTitle ?? '';
    } catch {
      title = session.currentTitle ?? '';
    }

    let viewport: { width: number; height: number } | undefined;
    try {
      const viewportSize = page.viewportSize?.();
      if (viewportSize?.width && viewportSize?.height) {
        viewport = { width: viewportSize.width, height: viewportSize.height };
      }
    } catch {
      // Ignore viewport errors
    }

    return {
      url,
      title,
      viewport,
    };
  }

  async screenshot(
    sessionId: string,
    savePath: string,
    options?: BrowserProviderScreenshotOptions
  ): Promise<BrowserProviderScreenshotResult> {
    const session = this.requireSession(sessionId);
    try {
      const buffer = await this.captureScreenshotBuffer(session, {
        fullPage: options?.fullPage,
      });
      if (!buffer) {
        return { success: false, error: 'Failed to capture screenshot' };
      }
      await fs.promises.mkdir(path.dirname(savePath), { recursive: true });
      await fs.promises.writeFile(savePath, buffer);
      return {
        success: true,
        screenshotPath: savePath,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        success: false,
        error: message,
      };
    }
  }

  private requireSession(sessionId: string, agentId?: string, windowId?: string): BrowserSession {
    const session = this.findSession(sessionId, agentId, windowId);
    if (!session) {
      throw new Error(
        `Session not found: ${sessionId}${agentId ? ` (agent: ${agentId})` : ''}${windowId ? ` (browser: ${windowId})` : ''}`
      );
    }
    return session;
  }

  protected getProfileHistoryMap(profileId: string): Map<string, BrowserProfileSessionRecord> {
    let history = this.profileSessionHistory.get(profileId);
    if (!history) {
      history = new Map();
      this.profileSessionHistory.set(profileId, history);
      // Load persisted history from disk
      this.loadProfileHistoryFromDisk(profileId, history);
    }
    return history;
  }

  private getProfileHistoryFilePath(profileId: string): string {
    const storageManager = this.storageManager as FileStorageManager;
    const userDataRoot = storageManager.userDataPath;
    const historyDir = path.join(userDataRoot, '.browser-profile-history');
    if (!fs.existsSync(historyDir)) {
      fs.mkdirSync(historyDir, { recursive: true });
    }
    return path.join(historyDir, `${profileId}.json`);
  }

  private loadProfileHistoryFromDisk(
    profileId: string,
    history: Map<string, BrowserProfileSessionRecord>
  ): void {
    try {
      const historyPath = this.getProfileHistoryFilePath(profileId);
      if (fs.existsSync(historyPath)) {
        const data = fs.readFileSync(historyPath, 'utf-8');
        const records: BrowserProfileSessionRecord[] = JSON.parse(data);
        for (const record of records) {
          history.set(record.sessionId, record);
        }
        this.profileHistoryLastPersistedContent.set(profileId, JSON.stringify(records, null, 2));
        console.log(
          `📂 [BrowserService] Loaded ${records.length} session records for profile ${profileId}`
        );
      }
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to load profile history for ${profileId}:`, error);
    }
  }

  protected saveProfileHistory(profileId: string, options?: { immediate?: boolean }): void {
    if (options?.immediate) {
      this.flushProfileHistoryToDisk(profileId);
      return;
    }

    if (this.profileHistorySaveTimers.has(profileId)) {
      return;
    }

    const timer = setTimeout(() => {
      this.profileHistorySaveTimers.delete(profileId);
      this.flushProfileHistoryToDisk(profileId);
    }, PlaywrightBrowserProvider.PROFILE_HISTORY_SAVE_DEBOUNCE_MS);
    timer.unref();
    this.profileHistorySaveTimers.set(profileId, timer);
  }

  private flushProfileHistoryToDisk(profileId: string): void {
    const timer = this.profileHistorySaveTimers.get(profileId);
    if (timer) {
      clearTimeout(timer);
      this.profileHistorySaveTimers.delete(profileId);
    }

    try {
      const history = this.profileSessionHistory.get(profileId);
      if (!history || history.size === 0) {
        return;
      }

      const records = Array.from(history.values());
      const historyPath = this.getProfileHistoryFilePath(profileId);
      const serialized = JSON.stringify(records, null, 2);
      const previous = this.profileHistoryLastPersistedContent.get(profileId);
      if (previous === serialized) {
        return;
      }
      fs.writeFileSync(historyPath, serialized, 'utf-8');
      this.profileHistoryLastPersistedContent.set(profileId, serialized);
      console.log(
        `💾 [BrowserService] Saved ${records.length} session records for profile ${profileId}`
      );
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to save profile history for ${profileId}:`, error);
    }
  }

  private createProfileSessionRecord(session: BrowserSession): BrowserProfileSessionRecord {
    const profileId = session.browserProfileId!;
    let currentUrl: string | undefined;
    try {
      currentUrl = session.page.url();
    } catch {
      currentUrl = undefined;
    }
    const currentTitle = session.currentTitle?.trim() || undefined;
    const normalizedBrowserId = this.normalizeBrowserId(session.windowId);
    const streamId = deriveStreamIdFromWindow(
      session.sessionId,
      normalizedBrowserId,
      normalizedBrowserId
    );

    return {
      sessionId: session.sessionId,
      profileId,
      agentId: session.agentId,
      runtime: session.runtime,
      startTime: session.createdAt.toISOString(),
      lastUrl: currentUrl,
      lastTitle: currentTitle,
      status: 'active',
      windowId: normalizedBrowserId,
      streamId,
    };
  }

  private async registerProfileSessionStart(session: BrowserSession): Promise<void> {
    if (!session.browserProfileId) {
      return;
    }

    const history = this.getProfileHistoryMap(session.browserProfileId);
    if (!history.has(session.sessionId)) {
      history.set(session.sessionId, this.createProfileSessionRecord(session));
    } else {
      const record = history.get(session.sessionId)!;
      const normalizedBrowserId = this.normalizeBrowserId(session.windowId);
      record.windowId = normalizedBrowserId;
      record.streamId = deriveStreamIdFromWindow(
        session.sessionId,
        normalizedBrowserId,
        normalizedBrowserId
      );
      record.status = 'active';
      record.endTime = undefined;
      try {
        record.lastUrl = session.page.url();
      } catch {
        // ignore
      }
      try {
        const rawTitle = await session.page.title();
        record.lastTitle = typeof rawTitle === 'string' ? rawTitle.trim() || undefined : undefined;
      } catch {
        record.lastTitle = session.currentTitle?.trim() || record.lastTitle;
      }
    }

    // Persist to disk
    this.saveProfileHistory(session.browserProfileId);

    try {
      await this.browserProfileService.recordSessionStart(
        session.browserProfileId,
        session.createdAt
      );
    } catch (error) {
      console.warn(
        `⚠️ [BrowserService] Failed to record session start for profile ${session.browserProfileId}:`,
        error
      );
    }
  }

  private async finalizeProfileSession(
    session: BrowserSession,
    recordingPath?: string,
    thumbnailPath?: string
  ): Promise<void> {
    if (!session.browserProfileId) {
      return;
    }

    const history = this.getProfileHistoryMap(session.browserProfileId);
    let record = history.get(session.sessionId);
    if (!record) {
      record = this.createProfileSessionRecord(session);
      history.set(session.sessionId, record);
    }

    record.status = 'ended';
    record.endTime = new Date().toISOString();
    record.recordingPath = recordingPath;
    record.thumbnailPath = thumbnailPath;
    const normalizedBrowserId = this.normalizeBrowserId(session.windowId);
    record.windowId = normalizedBrowserId;
    record.streamId = deriveStreamIdFromWindow(
      session.sessionId,
      normalizedBrowserId,
      normalizedBrowserId
    );
    try {
      record.lastUrl = session.page.url();
    } catch {
      // ignore
    }
    try {
      const rawTitle = await session.page.title();
      record.lastTitle = typeof rawTitle === 'string' ? rawTitle.trim() || undefined : undefined;
    } catch {
      record.lastTitle = session.currentTitle?.trim() || record.lastTitle;
    }

    // Persist to disk
    this.saveProfileHistory(session.browserProfileId, { immediate: true });

    try {
      await this.browserProfileService.recordSessionEnd(session.browserProfileId, new Date());
    } catch (error) {
      console.warn(
        `⚠️ [BrowserService] Failed to record session end for profile ${session.browserProfileId}:`,
        error
      );
    }
  }

  private findProfileSessionRecord(
    sessionId: string
  ): { profileId: string; record: BrowserProfileSessionRecord } | null {
    for (const [profileId, history] of this.profileSessionHistory.entries()) {
      const record = history.get(sessionId);
      if (record) {
        return { profileId, record };
      }
    }
    return null;
  }

  private getPlaywrightModule(): typeof import('playwright') {
    if (this.playwrightModule) {
      return this.playwrightModule;
    }

    this.playwrightModule = this.resolvePlaywrightModule();
    return this.playwrightModule;
  }

  private resolvePlaywrightModule(): typeof import('playwright') {
    const visited = new Set<string>();
    const candidates: string[] = [];
    const checkedPaths: string[] = [];

    const addCandidate = (candidate?: string | null): void => {
      if (!candidate || typeof candidate !== 'string') {
        return;
      }
      candidates.push(candidate);
    };

    addCandidate(process.env.AGLIT_PLAYWRIGHT_PATH);

    try {
      addCandidate(PathManager.getRuntimePath('node_modules', 'playwright'));
    } catch {
      // Runtime root may be unavailable in partially initialized dev contexts.
    }

    const runtimeRoot = PathManager.getCanonicalRuntimeRoot();
    addCandidate(runtimeRoot ? path.join(runtimeRoot, 'node_modules', 'playwright') : null);

    const appInstallPath = PathManager.getAppInstallationPath();
    addCandidate(appInstallPath ? path.join(appInstallPath, 'node_modules', 'playwright') : null);

    const workspaceRootFromEnv = (process.env.AGLIT_WORKSPACE_ROOT || '').trim();
    if (workspaceRootFromEnv) {
      const normalizedWorkspaceRoot = path.resolve(workspaceRootFromEnv);
      addCandidate(path.join(normalizedWorkspaceRoot, 'node_modules', 'playwright'));
      addCandidate(
        path.join(normalizedWorkspaceRoot, 'packages', 'desktop-app', 'node_modules', 'playwright')
      );
    }

    const workspaceRoot = PathManager.findWorkspaceRoot();
    if (workspaceRoot) {
      addCandidate(path.join(workspaceRoot, 'node_modules', 'playwright'));
      addCandidate(
        path.join(workspaceRoot, 'packages', 'desktop-app', 'node_modules', 'playwright')
      );
    }

    addCandidate(path.resolve(__dirname, '../../../../../../node_modules/playwright'));

    for (const bundledCandidate of PathManager.getBundledResourceCandidates([
      ['node_modules', 'playwright'],
    ])) {
      addCandidate(bundledCandidate);
    }

    try {
      addCandidate(require.resolve('playwright'));
    } catch {
      // Keep searching candidate paths below.
    }

    try {
      addCandidate(require.resolve('playwright', { paths: [process.cwd(), __dirname] }));
    } catch {
      // Keep searching candidate paths below.
    }

    for (const candidate of candidates) {
      if (!candidate) {
        continue;
      }

      const normalized = path.resolve(candidate);
      checkedPaths.push(normalized);
      if (visited.has(normalized)) {
        continue;
      }
      visited.add(normalized);

      if (!fs.existsSync(normalized)) {
        continue;
      }

      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const module = require(normalized);
        console.log(`🔍 [BrowserService] Using Playwright module at ${normalized}`);
        return module;
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'MODULE_NOT_FOUND') {
          console.warn(`⚠️ [BrowserService] Failed to load Playwright from ${normalized}:`, error);
        }
      }
    }

    throw new Error(
      `Unable to locate bundled Playwright installation for browser automation.\nPaths checked:\n${checkedPaths.join('\n')}`
    );
  }

  /**
   * Get Playwright module and ensure browsers are installed
   */
  private async getPlaywrightModuleSafe(): Promise<typeof import('playwright')> {
    return this.getPlaywrightModule();
  }

  private findChromeExecutable(): string | null {
    const platform = process.platform;
    if (platform === 'darwin') {
      const candidates = [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        path.join(os.homedir(), 'Applications', 'Google Chrome.app/Contents/MacOS/Google Chrome'),
      ];
      for (const candidate of candidates) {
        if (candidate && fs.existsSync(candidate)) {
          return candidate;
        }
      }
      return null;
    }

    if (platform === 'win32') {
      const env = process.env;
      const programFiles = env['PROGRAMFILES'] || 'C\\\Program Files';
      const programFilesX86 = env['PROGRAMFILES(X86)'] || 'C\\\Program Files (x86)';
      const localAppData = env['LOCALAPPDATA'];
      const candidates = [
        path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        localAppData
          ? path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')
          : null,
      ].filter((p): p is string => Boolean(p));

      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
      return null;
    }

    const candidates = [
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/local/bin/google-chrome',
      '/opt/google/chrome/google-chrome',
    ];

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    return null;
  }

  private async ensureChromeExecutable(): Promise<string | null> {
    if (this.chromeExecutablePath && fs.existsSync(this.chromeExecutablePath)) {
      return this.chromeExecutablePath;
    }

    const existing = this.findChromeExecutable();
    if (existing) {
      this.chromeExecutablePath = existing;
      return existing;
    }

    const platform = process.platform;
    try {
      if (platform === 'darwin') {
        const installed = await this.installChromeForMac();
        if (installed) {
          this.chromeExecutablePath = installed;
          return installed;
        }
      }
    } catch (error) {
      console.warn('⚠️  [BrowserService] Failed to install Google Chrome automatically:', error);
    }

    return null;
  }

  private async downloadFile(url: string, destination: string): Promise<void> {
    await fs.promises.mkdir(path.dirname(destination), { recursive: true });

    await new Promise<void>((resolve, reject) => {
      const file = fs.createWriteStream(destination);
      const request = https.get(url, response => {
        if (response.statusCode && response.statusCode >= 400) {
          reject(new Error(`HTTP ${response.statusCode} while downloading ${url}`));
          return;
        }

        response.pipe(file);
        file.on('finish', () => {
          file.close(() => resolve());
        });
      });

      request.on('error', error => {
        fs.unlink(destination, () => reject(error));
      });
    });
  }

  private async copyApplicationBundle(source: string, destination: string): Promise<void> {
    await fs.promises.mkdir(path.dirname(destination), { recursive: true });
    if (fs.existsSync(destination)) {
      await fs.promises.rm(destination, { recursive: true, force: true });
    }
    await execFileAsync('cp', ['-R', source, destination]);
  }

  private async installChromeForMac(): Promise<string | null> {
    const dmgCandidates = [
      // Prefer the universal (Apple silicon + Intel) build when available.
      'https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg',
      // Legacy Intel build kept as a fallback.
      'https://dl.google.com/chrome/mac/stable/GGRO/googlechrome.dmg',
    ];
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'chrome-install-'));
    const dmgPath = path.join(tmpDir, 'googlechrome.dmg');
    let mountedVolume: string | null = null;

    try {
      let downloadError: unknown;
      for (const dmgUrl of dmgCandidates) {
        try {
          console.log(`🌐 [BrowserService] Downloading Google Chrome DMG from ${dmgUrl}...`);
          await this.downloadFile(dmgUrl, dmgPath);
          downloadError = null;
          break;
        } catch (error) {
          downloadError = error;
          console.warn(`⚠️ [BrowserService] Failed to download Chrome DMG from ${dmgUrl}:`, error);
        }
      }

      if (downloadError) {
        throw downloadError;
      }

      console.log('💿 [BrowserService] Mounting Google Chrome DMG...');
      await execFileAsync('hdiutil', ['attach', dmgPath, '-nobrowse', '-quiet']);

      const volumes = await fs.promises.readdir('/Volumes');
      const chromeVolume = volumes.find(name => name.startsWith('Google Chrome'));
      if (!chromeVolume) {
        throw new Error('Unable to locate mounted Google Chrome volume');
      }
      mountedVolume = path.join('/Volumes', chromeVolume);
      const appSource = path.join(mountedVolume, 'Google Chrome.app');
      if (!fs.existsSync(appSource)) {
        throw new Error('Google Chrome.app not found on mounted volume');
      }

      const systemDestination = '/Applications/Google Chrome.app';
      try {
        console.log('📦 [BrowserService] Copying Chrome to /Applications...');
        await this.copyApplicationBundle(appSource, systemDestination);
        try {
          await execFileAsync('xattr', ['-dr', 'com.apple.quarantine', systemDestination]);
        } catch {
          // Ignore if xattr fails
        }
      } catch (error) {
        console.warn(
          '⚠️  [BrowserService] Failed to copy Chrome to /Applications. Attempting user Applications directory instead.',
          error
        );
        const userDestination = path.join(os.homedir(), 'Applications', 'Google Chrome.app');
        await this.copyApplicationBundle(appSource, userDestination);
        try {
          await execFileAsync('xattr', ['-dr', 'com.apple.quarantine', userDestination]);
        } catch {
          // Ignore
        }
      }

      console.log('✅ [BrowserService] Google Chrome installed successfully');
      return this.findChromeExecutable();
    } finally {
      if (mountedVolume) {
        try {
          await execFileAsync('hdiutil', ['detach', mountedVolume, '-quiet']);
        } catch (detachError) {
          console.warn('⚠️  [BrowserService] Failed to detach Chrome DMG:', detachError);
        }
      }

      try {
        await fs.promises.rm(tmpDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  private shouldRetryChromeLaunch(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }
    const message = error.message ?? '';
    const normalized = message.toLowerCase();
    return (
      normalized.includes('unknown system error -86') ||
      normalized.includes('bad cpu type in executable') ||
      (normalized.includes('mach-o') && normalized.includes('wrong architecture'))
    );
  }

  private async handleChromeIncompatibility(
    existingExecutablePath: string
  ): Promise<string | null> {
    const cleanupTargets = new Set<string>();

    if (existingExecutablePath) {
      const bundleFromExecutable = path.resolve(existingExecutablePath, '..', '..', '..');
      cleanupTargets.add(bundleFromExecutable);
    }

    cleanupTargets.add('/Applications/Google Chrome.app');
    cleanupTargets.add(path.join(os.homedir(), 'Applications', 'Google Chrome.app'));

    for (const target of cleanupTargets) {
      try {
        await fs.promises.rm(target, { recursive: true, force: true });
        console.log(`🗑️ [BrowserService] Removed incompatible Chrome bundle: ${target}`);
      } catch (cleanupError) {
        console.warn(`⚠️ [BrowserService] Failed to remove Chrome bundle ${target}:`, cleanupError);
      }
    }

    this.chromeExecutablePath = null;
    try {
      return await this.installChromeForMac();
    } catch (installError) {
      console.error('❌ [BrowserService] Failed to reinstall Google Chrome:', installError);
      throw installError;
    }
  }

  private async resolveAgentName(agentId: string): Promise<string> {
    try {
      const agentManagementService =
        container.resolve<AgentManagementService>('AgentManagementService');
      const agent = await agentManagementService.getAgent(agentId);
      return agent?.name || agentId;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`⚠️ [BrowserService] Unable to resolve agent name for ${agentId}: ${message}`);
      return agentId;
    }
  }

  /**
   * Generate a unique session ID
   */
  generateSessionId(): string {
    return `session-${randomUUID()}`;
  }

  generateBrowserId(): string {
    return `browser-${randomUUID()}`;
  }

  private getSessionTimestamp(session: BrowserSession): number {
    if (!session?.createdAt) {
      return 0;
    }

    const createdAt =
      session.createdAt instanceof Date ? session.createdAt : new Date(session.createdAt);

    const timestamp = createdAt.getTime();
    return Number.isFinite(timestamp) ? timestamp : 0;
  }

  private findLatestSessionId(agentId: string, windowId?: string): string | undefined {
    const normalizedBrowserId = windowId ? this.normalizeBrowserId(windowId) : undefined;
    let latestSessionId: string | undefined;
    let latestTimestamp = -Infinity;

    for (const session of this.sessions.values()) {
      if (session.agentId !== agentId) {
        continue;
      }

      if (
        normalizedBrowserId &&
        this.normalizeBrowserId(session.windowId) !== normalizedBrowserId
      ) {
        continue;
      }

      const timestamp = this.getSessionTimestamp(session);
      if (timestamp > latestTimestamp) {
        latestTimestamp = timestamp;
        latestSessionId = session.sessionId;
      }
    }

    return latestSessionId;
  }

  private updateAgentActiveSession(
    agentId: string | undefined,
    sessionId: string,
    windowId: string
  ): void {
    if (!agentId || !sessionId) {
      return;
    }
    const resolvedBrowserId =
      typeof windowId === 'string' && windowId.trim().length > 0
        ? windowId.trim()
        : this.generateBrowserId();
    const normalizedBrowserId = this.normalizeBrowserId(resolvedBrowserId);
    let browserMap = this.agentActiveSessions.get(agentId);
    if (!browserMap) {
      browserMap = new Map();
      this.agentActiveSessions.set(agentId, browserMap);
    }
    browserMap.set(normalizedBrowserId, sessionId);
  }

  private findSessionBySessionIdForAgent(
    sessionId: string,
    agentId: string
  ): BrowserSession | undefined {
    if (!sessionId || !agentId) {
      return undefined;
    }

    let latest: BrowserSession | undefined;
    let latestTimestamp = -Infinity;

    for (const session of this.sessions.values()) {
      if (session.agentId !== agentId) {
        continue;
      }
      if (session.sessionId !== sessionId) {
        continue;
      }
      const timestamp = this.getSessionTimestamp(session);
      if (timestamp >= latestTimestamp) {
        latestTimestamp = timestamp;
        latest = session;
      }
    }

    return latest;
  }

  private refreshAgentActiveSession(agentId: string): void {
    const browserMap = new Map<string, string>();
    for (const session of this.sessions.values()) {
      if (session.agentId !== agentId) {
        continue;
      }
      const normalizedBrowserId = this.normalizeBrowserId(session.windowId);
      const existing = browserMap.get(normalizedBrowserId);
      if (!existing) {
        browserMap.set(normalizedBrowserId, session.sessionId);
        continue;
      }

      const current = this.sessions.get(this.buildInternalSessionId(existing, agentId));
      const candidate = session;
      if (!current || this.getSessionTimestamp(candidate) >= this.getSessionTimestamp(current)) {
        browserMap.set(normalizedBrowserId, candidate.sessionId);
      }
    }

    if (browserMap.size === 0) {
      this.agentActiveSessions.delete(agentId);
    } else {
      this.agentActiveSessions.set(agentId, browserMap);
    }
  }

  getLatestSessionIdForAgent(agentId: string, windowId?: string): string | undefined {
    if (!agentId) {
      return undefined;
    }

    // With windowId-based profile isolation, each windowId gets its own Chrome process
    // So we can safely reuse sessions - no live stream conflicts
    const normalizedBrowserId = this.normalizeBrowserId(windowId);
    const storedMap = this.agentActiveSessions.get(agentId);
    const stored = storedMap?.get(normalizedBrowserId);
    if (stored && this.sessions.has(this.buildInternalSessionId(stored, agentId))) {
      return stored;
    }

    const latest = this.findLatestSessionId(agentId, normalizedBrowserId);
    if (latest) {
      if (!storedMap) {
        this.agentActiveSessions.set(agentId, new Map([[normalizedBrowserId, latest]]));
      } else {
        storedMap.set(normalizedBrowserId, latest);
      }
      return latest;
    }

    if (storedMap) {
      storedMap.delete(normalizedBrowserId);
      if (storedMap.size === 0) {
        this.agentActiveSessions.delete(agentId);
      }
    }

    return undefined;
  }

  resolveSessionIdForAgent(
    agentId?: string,
    requestedSessionId?: string,
    windowId?: string
  ): string | undefined {
    const aliasedBrowserId = this.resolveBrowserIdAlias(agentId, requestedSessionId, windowId);
    const normalizedBrowserId = this.normalizeBrowserId(aliasedBrowserId);

    if (requestedSessionId) {
      if (agentId) {
        // Never trust the caller-provided windowId when pinning a session to a "browser id".
        // If the windowId comes from frontmost-window context, it may refer to the user's
        // currently focused tab/window and would poison the mapping.
        const session = this.findSessionBySessionIdForAgent(requestedSessionId, agentId);
        if (session) {
          this.updateAgentActiveSession(agentId, requestedSessionId, session.windowId);
        }
      }
      return requestedSessionId;
    }

    if (!agentId) {
      return undefined;
    }

    return this.getLatestSessionIdForAgent(agentId, normalizedBrowserId);
  }

  getSessionForAgent(
    agentId: string,
    requestedSessionId?: string,
    windowId?: string
  ): BrowserSession | undefined {
    const resolvedSessionId = this.resolveSessionIdForAgent(agentId, requestedSessionId, windowId);
    if (!resolvedSessionId) {
      return undefined;
    }

    const effectiveBrowserId = this.resolveBrowserIdAlias(agentId, resolvedSessionId, windowId);
    const session = this.findSession(resolvedSessionId, agentId, effectiveBrowserId);
    if (session) {
      this.updateAgentActiveSession(agentId, session.sessionId, session.windowId);
    }
    return session;
  }

  /**
   * List all browser sessions for a given agent
   */
  async listBrowsersForAgent(agentId: string): Promise<
    Array<{
      windowId: string;
      sessionId: string;
      currentUrl: string;
      title: string;
      runtime: 'playwright' | 'osa' | 'chrome';
      createdAt?: Date;
    }>
  > {
    const browsers: Array<{
      windowId: string;
      sessionId: string;
      currentUrl: string;
      title: string;
      runtime: 'playwright' | 'osa' | 'chrome';
      createdAt?: Date;
    }> = [];

    // Get Playwright sessions
    for (const [_internalSessionId, session] of this.sessions.entries()) {
      if (session.agentId === agentId) {
        try {
          const url = session.page?.url() || '';
          const title = (await session.page?.title().catch(() => '')) || '';
          browsers.push({
            windowId: session.windowId,
            sessionId: session.sessionId,
            currentUrl: url,
            title,
            runtime: 'playwright',
            createdAt: session.createdAt,
          });
        } catch {
          // Skip sessions that fail to read
        }
      }
    }

    return browsers;
  }

  /**
   * Acquire a debugging port for a session, ensuring uniqueness across processes.
   */
  private async acquireDebuggingPort(internalSessionId: string): Promise<number> {
    return PlaywrightBrowserProvider.runWithPortLock(async () => {
      let port = PlaywrightBrowserProvider.nextAvailablePort;
      const maxAttempts =
        PlaywrightBrowserProvider.MAX_DEBUG_PORT - PlaywrightBrowserProvider.REMOTE_DEBUG_PORT + 1;

      for (let attempts = 0; attempts < maxAttempts; attempts++) {
        if (port > PlaywrightBrowserProvider.MAX_DEBUG_PORT) {
          port = PlaywrightBrowserProvider.REMOTE_DEBUG_PORT;
        }

        if (PlaywrightBrowserProvider.activeDebuggingPorts.has(port)) {
          port++;
          continue;
        }

        if (!(await this.isPortAvailable(port))) {
          port++;
          continue;
        }

        PlaywrightBrowserProvider.activeDebuggingPorts.add(port);
        PlaywrightBrowserProvider.nextAvailablePort = port + 1;
        this.sessionPorts.set(internalSessionId, port);
        return port;
      }

      throw new Error('No available debugging ports found for browser session');
    });
  }

  private static async runWithPortLock<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const waitForRelease = new Promise<void>(resolve => {
      release = resolve;
    });
    const previousLock = PlaywrightBrowserProvider.portLock;
    PlaywrightBrowserProvider.portLock = previousLock.then(() => waitForRelease);
    await previousLock;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private async isPortAvailable(port: number): Promise<boolean> {
    return new Promise(resolve => {
      const server = net.createServer();
      server.unref();
      server.once('error', () => resolve(false));
      server.once('listening', () => {
        server.close(() => resolve(true));
      });
      server.listen(port, '127.0.0.1');
    });
  }

  private releaseDebuggingPort(internalSessionId: string): void {
    const port = this.sessionPorts.get(internalSessionId);
    if (port === undefined) {
      return;
    }

    PlaywrightBrowserProvider.activeDebuggingPorts.delete(port);
    this.sessionPorts.delete(internalSessionId);

    if (port < PlaywrightBrowserProvider.nextAvailablePort) {
      PlaywrightBrowserProvider.nextAvailablePort = Math.max(
        port,
        PlaywrightBrowserProvider.REMOTE_DEBUG_PORT
      );
    }
  }

  /**
   * Get session folder path using StorageManager
   */
  private getSessionFolderPath(sessionId: string, agentId: string, windowId: string): string {
    if (!agentId) {
      throw new Error('Agent ID is required for browser session management');
    }
    const normalizedBrowserId = this.normalizeBrowserId(windowId);
    return this.storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'browsers', normalizedBrowserId],
      { ensureDirectory: true }
    );
  }

  private getRandomizedViewportSize(): { width: number; height: number } {
    const jitter = (range: number) => Math.round((Math.random() - 0.5) * range);
    const width = Math.max(
      1024,
      PlaywrightBrowserProvider.DEFAULT_WINDOW_BOUNDS.width + jitter(180)
    );
    const height = Math.max(
      720,
      PlaywrightBrowserProvider.DEFAULT_WINDOW_BOUNDS.height + jitter(160)
    );
    return { width, height };
  }

  private async getStealthChromiumLauncher(): Promise<(typeof import('playwright'))['chromium']> {
    if (this.stealthChromiumLauncher) {
      return this.stealthChromiumLauncher;
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const playwrightExtra = require('playwright-extra');
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const StealthPlugin = require('playwright-extra-plugin-stealth');
      if (!this.stealthPluginApplied) {
        playwrightExtra.chromium.use(StealthPlugin());
        this.stealthPluginApplied = true;
      }
      this.stealthChromiumLauncher =
        playwrightExtra.chromium as (typeof import('playwright'))['chromium'];
      console.log('🕵️ [BrowserService] Enabled Playwright stealth plugin');
      return this.stealthChromiumLauncher;
    } catch (error) {
      console.warn(
        '⚠️ [BrowserService] Failed to initialize playwright-extra stealth plugin. Falling back to default Playwright Chromium.',
        error
      );
      const fallback = (await this.getPlaywrightModuleSafe()).chromium;
      this.stealthChromiumLauncher = fallback;
      return fallback;
    }
  }

  private async getChromiumLauncher(): Promise<(typeof import('playwright'))['chromium']> {
    return this.getStealthChromiumLauncher();
  }

  private extractProfileCookies(
    profile?: BrowserProfile | null
  ): BrowserCookieDefinition[] | undefined {
    const cookies = profile?.settings?.sessionOptions?.initialCookies;
    return Array.isArray(cookies) && cookies.length > 0 ? cookies : undefined;
  }

  private extractProfileSessionMode(
    profile?: BrowserProfile | null
  ): BrowserProfileSessionModeDefinition | undefined {
    const mode = profile?.settings?.sessionOptions?.mode;
    if (
      typeof mode === 'string' &&
      BROWSER_PROFILE_SESSION_MODE_SET.has(mode as BrowserProfileSessionModeDefinition)
    ) {
      return mode as BrowserProfileSessionModeDefinition;
    }
    return undefined;
  }

  private buildCookiePayload(
    cookies?: BrowserCookieDefinition[]
  ): Parameters<BrowserContext['addCookies']>[0] {
    if (!Array.isArray(cookies) || cookies.length === 0) {
      return [];
    }

    type PlaywrightCookie = Parameters<BrowserContext['addCookies']>[0][number];
    const normalized: PlaywrightCookie[] = [];

    for (const cookie of cookies) {
      if (!cookie || typeof cookie.name !== 'string' || typeof cookie.value !== 'string') {
        continue;
      }
      const name = cookie.name.trim();
      if (!name) {
        continue;
      }
      const entry: Parameters<BrowserContext['addCookies']>[0][number] = {
        name,
        value: cookie.value,
      };

      if (typeof cookie.url === 'string' && cookie.url.trim().length > 0) {
        entry.url = cookie.url.trim();
      }
      if (typeof cookie.domain === 'string' && cookie.domain.trim().length > 0) {
        entry.domain = cookie.domain.trim();
      }
      if (typeof cookie.path === 'string' && cookie.path.trim().length > 0) {
        entry.path = cookie.path.trim();
      } else if (!entry.url && entry.domain) {
        entry.path = '/';
      }
      if (typeof cookie.expires === 'number' && Number.isFinite(cookie.expires)) {
        entry.expires = cookie.expires;
      }
      if (typeof cookie.httpOnly === 'boolean') {
        entry.httpOnly = cookie.httpOnly;
      }
      if (typeof cookie.secure === 'boolean') {
        entry.secure = cookie.secure;
      }
      if (cookie.sameSite === 'Strict' || cookie.sameSite === 'Lax' || cookie.sameSite === 'None') {
        entry.sameSite = cookie.sameSite;
      }

      if (!entry.url && !entry.domain) {
        continue;
      }

      normalized.push(entry as PlaywrightCookie);
    }

    return normalized as Parameters<BrowserContext['addCookies']>[0];
  }

  private async applyInitialCookies(
    context: BrowserContext,
    cookies?: BrowserCookieDefinition[]
  ): Promise<void> {
    const payload = this.buildCookiePayload(cookies);
    if (!payload.length) {
      return;
    }

    try {
      await context.addCookies(payload);
      console.log(`🍪 [BrowserService] Imported ${payload.length} initial cookies into session`);
    } catch (error) {
      console.warn('⚠️ [BrowserService] Failed to import initial cookies:', error);
    }
  }

  /**
   * Check if domain is allowed based on security options
   */
  private isDomainAllowed(url: string, allowedOrigins?: string[]): boolean {
    if (!allowedOrigins || allowedOrigins.length === 0) {
      return true;
    }

    try {
      const requestUrl = new URL(url);
      const requestOrigin = `${requestUrl.protocol}//${requestUrl.hostname}${requestUrl.port ? ':' + requestUrl.port : ''}`;
      const canonicalUrl = requestUrl.toString();

      for (const allowedPattern of allowedOrigins) {
        const normalizedPattern = allowedPattern.trim();
        if (!normalizedPattern) {
          continue;
        }

        const patternsToTest = [normalizedPattern];
        // Treat :* as "any port including implicit default port".
        if (normalizedPattern.includes(':*')) {
          patternsToTest.push(normalizedPattern.replace(':*', ''));
        }

        for (const pattern of patternsToTest) {
          if (pattern.includes('*')) {
            const regexPattern = pattern.replace(/\./g, '\\.').replace(/\*/g, '.*');
            const regex = new RegExp(`^${regexPattern}$`);

            if (regex.test(requestOrigin) || regex.test(url) || regex.test(canonicalUrl)) {
              return true;
            }
          } else if (
            requestOrigin === pattern ||
            url.startsWith(pattern) ||
            canonicalUrl.startsWith(pattern)
          ) {
            return true;
          }
        }
      }

      return false;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Invalid URL for domain validation: ${url}`);
      return false;
    }
  }

  /**
   * Create or get existing browser session
   */
  async getOrCreateSession(
    sessionId: string = this.defaultSessionId,
    options: BrowserSecurityOptions = {},
    agentId: string,
    windowId?: string
  ): Promise<BrowserSession> {
    if (!agentId) {
      throw new Error('Agent ID is required for browser session management');
    }

    const normalizedBrowserId = this.normalizeBrowserId(windowId);
    const internalSessionId = this.buildInternalSessionId(sessionId, agentId, normalizedBrowserId);
    let existingSession = this.sessions.get(internalSessionId);
    const requestedRuntimeRaw = options.runtime;
    const isElectronAutomationBrowserId = this.isElectronAutomationWindowId(normalizedBrowserId);
    const preferElectronAutomationRuntime = !requestedRuntimeRaw && isElectronAutomationBrowserId;
    const normalizedRequestedRuntime: BrowserRuntime =
      requestedRuntimeRaw === 'electron'
        ? 'electron'
        : this.isElectronAutomationRuntime(requestedRuntimeRaw) || preferElectronAutomationRuntime
          ? 'electron-automation'
          : 'chrome';
    const runtime: BrowserRuntime = normalizedRequestedRuntime;
    const isChromeRuntime = runtime === 'chrome';

    if (existingSession) {
      if (this.normalizeBrowserId(existingSession.windowId) !== normalizedBrowserId) {
        console.log(
          `ℹ️ [BrowserService] Session ${sessionId} belongs to browser ${existingSession.windowId}; rekeying active session mapping for agent ${agentId} -> ${normalizedBrowserId}`
        );
        existingSession.windowId = normalizedBrowserId;
      }

      const existingRuntime = existingSession.runtime;

      if (requestedRuntimeRaw && normalizedRequestedRuntime !== existingRuntime) {
        console.log(
          `🔁 [BrowserService] Closing session ${sessionId} for runtime switch: ${existingRuntime} → ${normalizedRequestedRuntime}`
        );
        await this.closeSession(sessionId, agentId, normalizedBrowserId).catch(closeError => {
          console.warn(
            `⚠️ [BrowserService] Failed to close session during runtime switch: ${closeError}`
          );
        });
        existingSession = undefined;
      } else {
        if (existingRuntime !== runtime) {
          existingSession.runtime = runtime;
        }

        console.log(
          `🔗 [BrowserService] Reusing existing ${existingRuntime} session: ${sessionId} (agent: ${agentId})`
        );
        this.updateAgentActiveSession(agentId, sessionId, normalizedBrowserId);
        existingSession.needsWarmupFocus = false;
        existingSession.previousFrontmostProcess = null;
        const resolvedOrigins = await this.resolveAllowedOriginsForSession(
          options,
          existingSession.browserProfileId
        );
        await this.setupNetworkBlocking(existingSession, resolvedOrigins);
        return existingSession;
      }
    }

    // Each new sessionId gets its own isolated browser instance with forked profile
    // This ensures proper isolation between different agent sessions
    // Note: If the same sessionId is requested again, it will be found above and reused

    // Check if we're reopening a previously closed session
    const sessionPath = this.getSessionFolderPath(sessionId, agentId, normalizedBrowserId);
    const hasExistingData = fs.existsSync(sessionPath);
    let lastUrl: string | undefined;

    if (hasExistingData) {
      try {
        const metadataPath = path.join(sessionPath, 'page-metadata.json');
        if (fs.existsSync(metadataPath)) {
          const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
          lastUrl = metadata.url;
          console.log(
            `🔄 [BrowserService] Reopening session ${sessionId} with last URL: ${lastUrl}`
          );
        }
      } catch (error) {
        console.warn(`⚠️ [BrowserService] Failed to load session metadata: ${error}`);
      }
    }

    console.log(
      `🚀 [BrowserService] Creating new ${runtime} session: ${sessionId} (agent: ${agentId})`
    );

    const {
      browserProfileId,
      timeoutMs = 30000,
      allowedOrigins: optionsAllowedOrigins,
      electronMainPath,
      startInFocus = false,
      forkProfile: forkProfileOption, // Which display/screen to open the window on
    } = options;

    let forkProfile = typeof forkProfileOption === 'boolean' ? forkProfileOption : undefined;

    const toolTimeout = Math.min(timeoutMs, PlaywrightBrowserProvider.TOOL_TIMEOUT_MS);

    let allowedOrigins = optionsAllowedOrigins;
    let loadedBrowserProfile: BrowserProfile | null = null;

    if (browserProfileId) {
      try {
        loadedBrowserProfile = await this.browserProfileService.getProfile(browserProfileId);
        if (loadedBrowserProfile) {
          const resolvedForkProfile = forkProfile ?? false;
          const mode = resolvedForkProfile ? 'forked' : 'shared';
          console.log(
            `🎯 [BrowserService] Using browser profile (${mode}): ${loadedBrowserProfile.name} (${browserProfileId})`
          );
          await this.browserProfileService.markProfileAsUsed(browserProfileId);
          allowedOrigins =
            loadedBrowserProfile.settings.securitySettings?.allowedOrigins || allowedOrigins;
        } else {
          console.warn(
            `⚠️ [BrowserService] Browser profile not found: ${browserProfileId}, using default settings`
          );
        }
      } catch (error) {
        console.warn(
          `⚠️ [BrowserService] Failed to load browser profile ${browserProfileId}: ${error}`
        );
      }
    }

    if (forkProfile === undefined) {
      const configuredSessionMode = this.extractProfileSessionMode(loadedBrowserProfile);
      if (configuredSessionMode === 'ephemeral-sandbox') {
        forkProfile = true;
      } else if (configuredSessionMode === 'reusable-sandbox' || configuredSessionMode === 'real') {
        forkProfile = false;
      } else {
        forkProfile = !browserProfileId;
      }
    }

    const profileInitialCookies = this.extractProfileCookies(loadedBrowserProfile);

    const automationAppId = this.isElectronAutomationRuntime(runtime)
      ? await this.resolveElectronAutomationAppId(normalizedBrowserId, options)
      : undefined;

    if (this.isElectronAutomationRuntime(runtime)) {
      return this.attachToElectronAutomationRuntime({
        agentId,
        sessionId,
        windowId: normalizedBrowserId,
        internalSessionId,
        timeoutMs,
        allowedOrigins,
        sessionPath,
        appId: automationAppId ?? 'default',
        allowRelaunchRecovery: options.allowElectronRelaunchRecovery,
      });
    }

    // Prepare session profile (fork by default, unless explicitly disabled)
    const {
      sessionPath: sessionProfilePath,
      sourceProfilePath,
      forked: profileForked,
    } = await this.prepareSessionProfile(sessionId, agentId, browserProfileId, forkProfile);

    // Check for existing Chrome process and kill it if found
    // We always launch fresh Chrome processes now (no reconnection)
    if (isChromeRuntime) {
      const existingChrome = await this.findChromeProcessForProfile(sessionProfilePath);
      if (existingChrome) {
        console.log(
          `🔄 [BrowserService] Found existing Chrome process (PID: ${existingChrome.pid}), terminating for fresh launch`
        );
        await this.killChromeProcess(existingChrome.pid, sessionProfilePath);
        await this.delay(1000);
      }
    }

    // Allocate debugging port for fresh Chrome launch
    let debuggingPort: number | undefined;
    if (isChromeRuntime) {
      debuggingPort = await this.acquireDebuggingPort(internalSessionId);
    }

    if (isChromeRuntime) {
      await this.cleanupChromeSingletonArtifacts(sessionProfilePath).catch(error => {
        console.warn(
          `⚠️ [BrowserService] Failed to clear profile singleton artifacts for ${sessionId}:`,
          error
        );
      });

      await this.ensureDevtoolsDockedPreference(sessionProfilePath).catch(error => {
        console.warn(
          `⚠️ [BrowserService] Failed to ensure DevTools docking preference for ${sessionId}:`,
          error
        );
      });
    }

    const shouldBackground = isChromeRuntime && !startInFocus;
    const canCheckFocus = shouldBackground && toolTimeout > 7000;
    const previousFrontmostProcess = canCheckFocus ? await this.getFrontmostProcessName() : null;
    if (previousFrontmostProcess && shouldBackground) {
      console.log(`🌓 [BrowserService] Preserving focus for process: ${previousFrontmostProcess}`);
    }

    try {
      let browser: Browser | undefined;
      let context: BrowserContext;
      let page: Page;
      let electronApp: ElectronApplication | undefined;

      const playwrightModule = await this.getPlaywrightModuleSafe();

      if (runtime === 'electron') {
        ({ context, page, electronApp } = await this.launchElectronSession({
          sessionProfilePath,
          timeoutMs,
          electronLauncher: playwrightModule._electron,
          electronMainPath,
        }));
      } else {
        let chromeExecutable = await this.ensureChromeExecutable();
        if (!chromeExecutable) {
          throw new Error(
            'Google Chrome is required but was not found. Please install Google Chrome.'
          );
        }

        const viewport = this.getRandomizedViewportSize();
        const chromiumLauncher = await this.getChromiumLauncher();

        const commonArgs = [
          '--disable-background-timer-throttling',
          '--disable-backgrounding-occluded-windows',
          '--disable-renderer-backgrounding',
          // '--auto-open-devtools-for-tabs',
          `--window-size=${viewport.width},${viewport.height}`,
        ];

        const buildLaunchOptions = (executable: string) => ({
          headless: false,
          executablePath: executable,
          args: [`--remote-debugging-port=${debuggingPort}`, ...commonArgs],
          useWebSocket: true,
          viewport,
          // Video recording disabled - use screenshots instead to reduce CPU usage
          // recordVideo was spawning ffmpeg which consumed 80%+ CPU continuously
          timeout: toolTimeout,
        });

        await this.configureDevtoolsPreferences(sessionProfilePath).catch(error => {
          console.warn(
            `⚠️ [BrowserService] Failed to configure DevTools preferences for ${sessionId}:`,
            error
          );
        });

        const launchWithExecutable = async (executable: string) => {
          return chromiumLauncher.launchPersistentContext(
            sessionProfilePath,
            buildLaunchOptions(executable)
          );
        };

        // Use Playwright's bundled Chromium for all cases
        try {
          context = await launchWithExecutable(chromeExecutable);
        } catch (error) {
          if (isChromeRuntime && this.shouldRetryChromeLaunch(error)) {
            console.warn(
              '⚠️ [BrowserService] Chrome launch failed due to architecture mismatch. Attempting reinstall...'
            );
            const reinstalledPath = await this.handleChromeIncompatibility(chromeExecutable);
            if (!reinstalledPath) {
              throw error;
            }
            chromeExecutable = reinstalledPath;
            context = await launchWithExecutable(chromeExecutable);
          } else {
            throw error;
          }
        }

        // Fresh launch - use the default page that Chrome creates
        // This is the first session, so just use the default window
        const existingPages = context.pages();
        page = existingPages[0] || (await context.newPage());
        // Reduced verbosity: fresh launch success

        const launchedBrowser = context.browser();
        if (launchedBrowser) {
          browser = launchedBrowser;
        }
      }

      const combinedInitialCookies = [
        ...(profileInitialCookies ?? []),
        ...(Array.isArray(options.initialCookies) ? options.initialCookies : []),
      ];
      if (combinedInitialCookies.length) {
        await this.applyInitialCookies(context, combinedInitialCookies);
      }

      const perOperationTimeout = Math.min(timeoutMs, PlaywrightBrowserProvider.TOOL_TIMEOUT_MS);
      context.setDefaultTimeout(perOperationTimeout);
      context.setDefaultNavigationTimeout(perOperationTimeout);
      page.setDefaultTimeout(perOperationTimeout);

      // Capture browser PID for liveness checking
      let browserPid: number | undefined;
      if (isChromeRuntime) {
        const processInfo = await this.findChromeProcessForProfile(sessionProfilePath);
        browserPid = processInfo?.pid ?? undefined;
      } else if (runtime === 'electron' && electronApp) {
        const proc = electronApp.process();
        browserPid = proc?.pid;
      }

      const session: BrowserSession = {
        browser,
        context,
        page,
        sessionId,
        windowId: normalizedBrowserId,
        internalSessionId,
        browserProfileId,
        networkLogs: [],
        consoleLogs: [],
        userActions: [],
        agentId,
        createdAt: new Date(),
        runtime,
        electronApp,
        browserPid,
        debuggingPort,
        tracingSupported: false,
        tracingActive: false,
        latestScreenshotPath: this.readLatestScreenshotPath(sessionPath) ?? undefined,
        devtoolsShown: false,
        startInFocus,
        previousFrontmostProcess,
        needsWarmupFocus: shouldBackground,
        electronLogs: [],
        electronLogListeners: {},
        profileForked,
        sessionProfilePath,
        profileSourcePath: sourceProfilePath,
        networkBlockingEnabled: false,
        networkBlockingAllowedOrigins: null,
        lastActivity: Date.now(),
      };

      this.registerSessionInstance(session);
      this.updateAgentActiveSession(agentId, sessionId, normalizedBrowserId);

      const agentName = await this.resolveAgentName(agentId);
      await this.sessionManager.initializeSession({
        agentId,
        sessionId,
        agentName,
        tools: ['browser'],
      });

      await this.setupConsoleLogging(session);
      await this.setupNetworkLogging(session);
      if (runtime === 'electron') {
        this.setupElectronLogging(session);
      }
      await this.setupNativeTracing(session);

      try {
        await this.ensureDeveloperConsoleVisible(session.sessionId, {
          agentId,
          force: true,
          waitMs: 500,
        });
      } catch (error) {
        console.warn(
          `⚠️ [BrowserService] Unable to auto-open developer console for session ${session.sessionId}:`,
          error
        );
      }

      // Reduced verbosity: session creation

      // Navigate to last URL if reopening a previous session
      if (lastUrl) {
        page.goto(lastUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(error => {
          console.warn(`⚠️ [BrowserService] Failed to restore last URL: ${error}`);
        });
      }

      await this.setupNetworkBlocking(session, allowedOrigins);

      await this.registerProfileSessionStart(session);

      // Reduced verbosity: session ready

      return session;
    } catch (error) {
      if (isChromeRuntime) {
        this.releaseDebuggingPort(internalSessionId);
      }

      // Handle profile-in-use errors - log for debugging
      if (this.isProfileInUseError(error)) {
        console.error(
          `❌ [BrowserService] Profile in use error for session ${sessionId}. This should not happen as we pre-check for orphaned processes. The process may have been created by another concurrent call.`
        );
      }

      console.error(`❌ [BrowserService] Failed to create ${runtime} session: ${error}`);
      throw error;
    }
  }

  /**
   * Determine which application currently has focus (macOS only)
   */
  private async getFrontmostProcessName(): Promise<string | null> {
    if (process.platform !== 'darwin') {
      return null;
    }

    try {
      const { stdout } = await execFileAsync('osascript', [
        '-e',
        'tell application "System Events" to get name of first process whose frontmost is true',
      ]);

      const processName = stdout.trim();
      return processName || null;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Unable to determine frontmost process: ${error}`);
      return null;
    }
  }

  private async launchElectronSession(params: {
    sessionProfilePath: string;
    timeoutMs: number;
    startUrl?: string;
    electronLauncher: (typeof import('playwright'))['_electron'];
    electronMainPath?: string;
  }): Promise<{ context: BrowserContext; page: Page; electronApp: ElectronApplication }> {
    const { sessionProfilePath, timeoutMs, startUrl, electronLauncher, electronMainPath } = params;

    if (!electronLauncher) {
      throw new Error(
        'Playwright Electron launcher is not available. Ensure the Playwright Electron package is installed.'
      );
    }

    const envVars: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value === 'string') {
        envVars[key] = value;
      }
    }
    let launchArgs: string[];
    let workingDirectory: string;

    const launchingBundle = !!electronMainPath;

    if (launchingBundle) {
      const resolvedMainPath = this.resolveElectronEntryPath(electronMainPath);
      if (!fs.existsSync(resolvedMainPath)) {
        throw new Error(
          `Electron main entry not found at ${resolvedMainPath}. Make sure the bundle is built.`
        );
      }

      launchArgs = [resolvedMainPath];
      workingDirectory = path.dirname(resolvedMainPath);
      console.log(`🛠️ [BrowserService] Launching Electron bundle from ${resolvedMainPath}`);
    } else {
      const runnerDirectory = path.join(sessionProfilePath, 'electron-runner');
      await fs.promises.mkdir(runnerDirectory, { recursive: true });

      const mainScriptPath = path.join(runnerDirectory, 'main.js');
      await fs.promises.writeFile(mainScriptPath, this.getElectronBootstrapScript(), 'utf-8');

      const resolvedStartUrl = startUrl && startUrl.length > 0 ? startUrl : 'about:blank';
      envVars.PLAYWRIGHT_ELECTRON_START_URL = resolvedStartUrl;

      launchArgs = [mainScriptPath];
      workingDirectory = runnerDirectory;
    }

    try {
      const electronApp = await electronLauncher.launch({
        args: launchArgs,
        cwd: workingDirectory,
        timeout: timeoutMs,
        env: envVars,
      });

      const page = await electronApp.firstWindow();
      if (!page) {
        throw new Error('Electron application did not create a window');
      }

      // Viewport size automatically matches window size

      const context = page.context();
      return { context, page, electronApp };
    } catch (error) {
      console.error('❌ [BrowserService] Failed to launch Electron session:', error);
      throw error;
    }
  }

  private async resolveElectronAutomationAppId(
    windowId: string,
    options?: BrowserSecurityOptions
  ): Promise<string> {
    if (options?.automationAppId) {
      return PathManager.normalizeElectronAutomationAppId(options.automationAppId);
    }

    const normalizedWindowId = windowId?.toLowerCase?.() ?? '';
    if (normalizedWindowId.startsWith('aglit-self')) {
      const parts = windowId.split(':');
      if (parts.length > 1) {
        return PathManager.normalizeElectronAutomationAppId(parts.slice(1).join(':'));
      }
      return 'default';
    }

    const identity = await this.windowManagementService.getWindowIdentity(windowId, {
      includeOffScreen: true,
    });
    const appId = identity?.appId?.trim();
    if (!appId) {
      throw new Error(
        `Electron automation requires a real OS windowId with a resolvable appId. Could not resolve appId for window "${windowId}".`
      );
    }
    return PathManager.normalizeElectronAutomationAppId(appId);
  }

  private readElectronAutomationConfig(appId: string): ElectronAutomationConfig | null {
    try {
      const configPath = PathManager.getElectronAutomationConfigPath(appId);
      if (!fs.existsSync(configPath)) {
        return null;
      }

      const raw = fs.readFileSync(configPath, 'utf-8');
      const data = JSON.parse(raw);
      const port = Number(data?.port);
      if (!Number.isFinite(port) || port <= 0) {
        console.warn('⚠️ [BrowserService] Invalid port in self-automation config');
        return null;
      }

      const host = typeof data?.host === 'string' && data.host.length > 0 ? data.host : '127.0.0.1';
      const pidValue = Number(data?.pid);

      const tokenRaw = typeof data?.token === 'string' ? data.token.trim() : '';

      return {
        port,
        host,
        updatedAt: typeof data?.updatedAt === 'string' ? data.updatedAt : undefined,
        pid: Number.isFinite(pidValue) ? pidValue : undefined,
        token: tokenRaw.length > 0 ? tokenRaw : undefined,
        appId,
      };
    } catch (error) {
      console.warn('⚠️ [BrowserService] Failed to read electron-automation config:', error);
      return null;
    }
  }

  protected async executeElectronAutomationFrameJavaScript(
    session: BrowserSession,
    code: string,
    frameUrlIncludes: string
  ): Promise<BrowserProviderJavaScriptResult | null> {
    if (!this.isElectronAutomationRuntime(session.runtime)) {
      return null;
    }

    const needle =
      typeof frameUrlIncludes === 'string' ? frameUrlIncludes.trim().toLowerCase() : '';
    if (!needle) {
      return null;
    }

    const config =
      (session.automationAppId
        ? this.readElectronAutomationConfig(session.automationAppId)
        : null) ??
      (typeof session.debuggingPort === 'number' && session.debuggingPort > 0
        ? {
            port: session.debuggingPort,
            host: '127.0.0.1',
          }
        : null);
    if (!config) {
      return null;
    }

    const listUrl = `http://${config.host}:${config.port}/json/list`;
    let socket: WebSocket | null = null;
    try {
      const targetListResponse = await fetch(listUrl);
      if (!targetListResponse.ok) {
        return {
          success: false,
          error: `Failed to enumerate electron automation targets: HTTP ${targetListResponse.status}`,
        };
      }

      const targetList = (await targetListResponse.json()) as ElectronAutomationTargetDescriptor[];
      const matchedTarget = targetList.find(target => {
        const targetUrl = typeof target.url === 'string' ? target.url.toLowerCase() : '';
        const targetTitle = typeof target.title === 'string' ? target.title.toLowerCase() : '';
        return targetUrl.includes(needle) || targetTitle.includes(needle);
      });
      if (!matchedTarget?.webSocketDebuggerUrl) {
        return {
          success: false,
          error:
            `No electron automation target matched "${frameUrlIncludes}". ` +
            `Available targets: ${JSON.stringify(
              targetList.map(target => ({
                type: target.type,
                title: target.title,
                url: target.url,
              }))
            )}`,
        };
      }

      socket = new WebSocket(matchedTarget.webSocketDebuggerUrl);
      let nextMessageId = 0;
      const pending = new Map<
        number,
        {
          resolve: (value: any) => void;
          reject: (error: Error) => void;
        }
      >();

      const waitForOpen = new Promise<void>((resolve, reject) => {
        socket!.onopen = () => resolve();
        socket!.onerror = event => {
          reject(
            new Error(
              event instanceof ErrorEvent
                ? event.message
                : 'Failed to open electron automation target websocket'
            )
          );
        };
      });

      socket.onmessage = event => {
        try {
          const payload = JSON.parse(String(event.data));
          if (typeof payload?.id === 'number' && pending.has(payload.id)) {
            const entry = pending.get(payload.id)!;
            pending.delete(payload.id);
            if (payload.error) {
              entry.reject(new Error(payload.error.message || 'CDP target evaluation failed'));
            } else {
              entry.resolve(payload.result);
            }
          }
        } catch (error) {
          // Ignore malformed event payloads from unrelated target notifications.
        }
      };

      const send = async (method: string, params: Record<string, unknown> = {}): Promise<any> => {
        const messageId = ++nextMessageId;
        const response = new Promise<any>((resolve, reject) => {
          pending.set(messageId, { resolve, reject });
        });
        socket!.send(JSON.stringify({ id: messageId, method, params }));
        return await response;
      };

      await waitForOpen;
      await send('Runtime.enable');

      const expression = `(() => {
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
        const fn = new AsyncFunction(${JSON.stringify(code)});
        return fn();
      })()`;
      const evaluation = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });

      return {
        success: true,
        returnValue: evaluation?.result?.value,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      try {
        socket?.close();
      } catch {
        // Best-effort cleanup only.
      }
    }
  }

  private isProcessAlive(pid: number | undefined): boolean {
    if (typeof pid !== 'number' || !Number.isFinite(pid) || pid <= 0) {
      return false;
    }
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  private areElectronAutomationConfigsEquivalent(
    left: ElectronAutomationConfig | null | undefined,
    right: ElectronAutomationConfig | null | undefined
  ): boolean {
    if (!left || !right) {
      return false;
    }
    const normalizedLeftHost =
      typeof left.host === 'string' && left.host.trim().length > 0 ? left.host.trim() : '127.0.0.1';
    const normalizedRightHost =
      typeof right.host === 'string' && right.host.trim().length > 0
        ? right.host.trim()
        : '127.0.0.1';
    const normalizedLeftToken = typeof left.token === 'string' ? left.token.trim() : '';
    const normalizedRightToken = typeof right.token === 'string' ? right.token.trim() : '';
    return (
      left.port === right.port &&
      normalizedLeftHost === normalizedRightHost &&
      normalizedLeftToken === normalizedRightToken &&
      (left.pid ?? null) === (right.pid ?? null)
    );
  }

  private parseElectronAutomationUpdatedAtMs(
    config: ElectronAutomationConfig | null | undefined
  ): number {
    if (!config?.updatedAt) {
      return 0;
    }
    const parsed = Date.parse(config.updatedAt);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  private scoreElectronAutomationConfig(
    config: ElectronAutomationConfig,
    nowMs: number
  ): { score: number; updatedAtMs: number } {
    const updatedAtMs = this.parseElectronAutomationUpdatedAtMs(config);
    let score = 0;
    if (typeof config.pid === 'number' && config.pid > 0) {
      score += 10;
      if (this.isProcessAlive(config.pid)) {
        score += 80;
      }
    }
    if (updatedAtMs > 0) {
      score += 10;
      if (nowMs - updatedAtMs <= 120_000) {
        score += 20;
      }
    }
    if (typeof config.token === 'string' && config.token.trim().length > 0) {
      score += 5;
    }
    return { score, updatedAtMs };
  }

  private selectPreferredElectronAutomationConfig(
    current: ElectronAutomationConfig,
    candidates: Array<ElectronAutomationConfig | null | undefined>
  ): ElectronAutomationConfig | null {
    const nowMs = Date.now();
    const unique: ElectronAutomationConfig[] = [];
    for (const candidate of candidates) {
      if (!candidate) {
        continue;
      }
      const equivalentExisting = unique.some(existing =>
        this.areElectronAutomationConfigsEquivalent(existing, candidate)
      );
      if (!equivalentExisting) {
        unique.push(candidate);
      }
    }
    if (unique.length === 0) {
      return null;
    }

    unique.sort((left, right) => {
      const leftScored = this.scoreElectronAutomationConfig(left, nowMs);
      const rightScored = this.scoreElectronAutomationConfig(right, nowMs);
      if (rightScored.score !== leftScored.score) {
        return rightScored.score - leftScored.score;
      }
      return rightScored.updatedAtMs - leftScored.updatedAtMs;
    });

    const best = unique[0];
    if (!best) {
      return null;
    }
    if (this.areElectronAutomationConfigsEquivalent(best, current)) {
      return null;
    }
    return best;
  }

  private parseRemoteDebuggingPortFromCommand(command: string): number | undefined {
    if (typeof command !== 'string' || command.length === 0) {
      return undefined;
    }

    const inlineMatch = command.match(/--remote-debugging-port=(\d{2,5})/i);
    if (inlineMatch?.[1]) {
      const parsed = Number(inlineMatch[1]);
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 65535) {
        return parsed;
      }
    }

    const splitMatch = command.match(/--remote-debugging-port\s+(\d{2,5})/i);
    if (splitMatch?.[1]) {
      const parsed = Number(splitMatch[1]);
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 65535) {
        return parsed;
      }
    }

    return undefined;
  }

  private extractExecutableFromCommand(command: string): string {
    if (typeof command !== 'string') {
      return '';
    }
    const trimmed = command.trim();
    if (!trimmed) {
      return '';
    }

    if (trimmed.startsWith('"')) {
      const closingQuoteIndex = trimmed.indexOf('"', 1);
      if (closingQuoteIndex > 1) {
        return trimmed.slice(1, closingQuoteIndex).trim();
      }
      return '';
    }

    const firstSpace = trimmed.indexOf(' ');
    if (firstSpace <= 0) {
      return trimmed;
    }
    return trimmed.slice(0, firstSpace).trim();
  }

  private isLikelyElectronAutomationCommand(command: string, appId: string): boolean {
    const executable = this.extractExecutableFromCommand(command).toLowerCase();
    if (!executable) {
      return false;
    }

    // Require a real Electron app executable path as argv[0], not prompt text
    // embedded in unrelated process command lines.
    if (!executable.includes('.app/contents/')) {
      return false;
    }
    if (!executable.includes('/macos/')) {
      return false;
    }

    const normalizedAppId = PathManager.normalizeElectronAutomationAppId(appId).toLowerCase();
    if (normalizedAppId && normalizedAppId !== 'default') {
      const appMarker = `${normalizedAppId}.app`;
      if (!executable.includes(normalizedAppId) && !executable.includes(appMarker)) {
        return false;
      }
    }

    return true;
  }

  private async readProcessCommand(pid: number): Promise<string | null> {
    if (!Number.isFinite(pid) || pid <= 0) {
      return null;
    }
    try {
      const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'command=']);
      const command = stdout
        .split('\n')
        .map(line => line.trim())
        .find(Boolean);
      return command || null;
    } catch {
      return null;
    }
  }

  private async isConfigPidValidForElectronAutomation(
    config: ElectronAutomationConfig
  ): Promise<boolean> {
    if (typeof config.pid !== 'number' || !Number.isFinite(config.pid) || config.pid <= 0) {
      return false;
    }
    const command = await this.readProcessCommand(config.pid);
    if (!command) {
      return false;
    }
    return this.isLikelyElectronAutomationCommand(command, config.appId ?? 'default');
  }

  private readRemoteDebuggingHostFromCommand(command: string): string | undefined {
    if (typeof command !== 'string' || command.length === 0) {
      return undefined;
    }
    const inlineMatch = command.match(/--remote-debugging-address=([^\s]+)/i);
    if (inlineMatch?.[1]) {
      return inlineMatch[1].trim();
    }
    const splitMatch = command.match(/--remote-debugging-address\s+([^\s]+)/i);
    if (splitMatch?.[1]) {
      return splitMatch[1].trim();
    }
    return undefined;
  }

  private persistElectronAutomationConfig(config: ElectronAutomationConfig): void {
    try {
      const appId = PathManager.normalizeElectronAutomationAppId(config.appId);
      const configPath = PathManager.getElectronAutomationConfigPath(appId);
      const payload = {
        port: config.port,
        host: config.host,
        updatedAt: new Date().toISOString(),
        ...(typeof config.pid === 'number' && config.pid > 0 ? { pid: config.pid } : {}),
        ...(typeof config.token === 'string' && config.token.trim().length > 0
          ? { token: config.token.trim() }
          : {}),
        appId,
      };
      fs.writeFileSync(configPath, JSON.stringify(payload, null, 2), 'utf-8');
    } catch (error) {
      console.warn(
        '⚠️ [BrowserService] Failed to persist recovered electron-automation config:',
        error
      );
    }
  }

  private clearElectronAutomationConfig(appId: string, reason: string): void {
    try {
      const normalizedAppId = PathManager.normalizeElectronAutomationAppId(appId);
      const configPath = PathManager.getElectronAutomationConfigPath(normalizedAppId);
      if (!fs.existsSync(configPath)) {
        return;
      }
      fs.unlinkSync(configPath);
      console.warn(
        `🧹 [BrowserService] Cleared stale electron-automation config for "${normalizedAppId}": ${reason}`
      );
    } catch (error) {
      console.warn('⚠️ [BrowserService] Failed to clear stale electron-automation config:', error);
    }
  }

  private async isElectronAutomationEndpointReachable(
    config: ElectronAutomationConfig
  ): Promise<boolean> {
    const host =
      typeof config.host === 'string' && config.host.trim().length > 0
        ? config.host.trim()
        : '127.0.0.1';
    const versionUrl = new URL(`http://${host}:${config.port}/json/version`);
    const token = typeof config.token === 'string' ? config.token.trim() : '';
    if (token.length > 0) {
      versionUrl.searchParams.set('token', token);
    }

    try {
      const data = await this.fetchJson(versionUrl.toString());
      if (typeof data?.webSocketDebuggerUrl === 'string' && data.webSocketDebuggerUrl.length > 0) {
        return true;
      }
    } catch {
      // Tokenized endpoint may fail for stale/rotated token.
    }

    if (token.length > 0) {
      try {
        const fallbackData = await this.fetchJson(`http://${host}:${config.port}/json/version`);
        return (
          typeof fallbackData?.webSocketDebuggerUrl === 'string' &&
          fallbackData.webSocketDebuggerUrl.length > 0
        );
      } catch {
        return false;
      }
    }

    return false;
  }

  private extractBundleNameFromExecutablePath(executablePath: string): string | null {
    if (typeof executablePath !== 'string' || executablePath.length === 0) {
      return null;
    }
    const marker = '/Contents/';
    const markerIndex = executablePath.indexOf(marker);
    if (markerIndex <= 0) {
      return null;
    }
    const bundlePath = executablePath.slice(0, markerIndex);
    const bundleName = path.basename(bundlePath).trim().toLowerCase();
    return bundleName.endsWith('.app') ? bundleName : null;
  }

  private extractBundleNameFromElectronTargetUrl(urlValue: string): string | null {
    if (typeof urlValue !== 'string' || urlValue.trim().length === 0) {
      return null;
    }
    let value = urlValue.trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // Ignore malformed URI sequences and use raw string.
    }
    const match = value.match(/\/([^/]+\.app)\//i);
    const bundleName = match?.[1]?.trim().toLowerCase();
    return bundleName && bundleName.length > 0 ? bundleName : null;
  }

  private async resolveExpectedElectronAutomationBundleName(appId: string): Promise<string | null> {
    const bundleId = this.resolveElectronAutomationBundleId(appId);
    if (!bundleId) {
      return null;
    }
    const executablePath = await this.resolveMacExecutablePathForBundleId(bundleId);
    if (!executablePath) {
      return null;
    }
    return this.extractBundleNameFromExecutablePath(executablePath);
  }

  private async readEndpointObservedElectronBundleNames(
    config: ElectronAutomationConfig
  ): Promise<Set<string>> {
    const host =
      typeof config.host === 'string' && config.host.trim().length > 0
        ? config.host.trim()
        : '127.0.0.1';
    const token = typeof config.token === 'string' ? config.token.trim() : '';

    const collectBundleNames = (payload: unknown): Set<string> => {
      const names = new Set<string>();
      if (!Array.isArray(payload)) {
        return names;
      }
      for (const entry of payload) {
        if (!entry || typeof entry !== 'object') {
          continue;
        }
        const urlValue = typeof (entry as any).url === 'string' ? (entry as any).url : '';
        const devtoolsUrlValue =
          typeof (entry as any).devtoolsFrontendUrl === 'string'
            ? (entry as any).devtoolsFrontendUrl
            : '';
        const urlBundleName = this.extractBundleNameFromElectronTargetUrl(urlValue);
        const devtoolsBundleName = this.extractBundleNameFromElectronTargetUrl(devtoolsUrlValue);
        if (urlBundleName) {
          names.add(urlBundleName);
        }
        if (devtoolsBundleName) {
          names.add(devtoolsBundleName);
        }
      }
      return names;
    };

    const listUrl = new URL(`http://${host}:${config.port}/json/list`);
    if (token.length > 0) {
      listUrl.searchParams.set('token', token);
    }

    try {
      const data = await this.fetchJson(listUrl.toString());
      return collectBundleNames(data);
    } catch {
      if (token.length > 0) {
        try {
          const fallbackData = await this.fetchJson(`http://${host}:${config.port}/json/list`);
          return collectBundleNames(fallbackData);
        } catch {
          return new Set<string>();
        }
      }
      return new Set<string>();
    }
  }

  private async isElectronAutomationConfigLikelyForRequestedApp(
    config: ElectronAutomationConfig,
    appId: string
  ): Promise<boolean> {
    if (process.platform !== 'darwin') {
      return true;
    }

    const expectedBundleName = await this.resolveExpectedElectronAutomationBundleName(appId);
    if (!expectedBundleName) {
      return true;
    }

    const observedBundleNames = await this.readEndpointObservedElectronBundleNames(config);
    if (observedBundleNames.size === 0) {
      // Endpoint exposed no app-identifiable targets; do not block attach on inconclusive data.
      return true;
    }

    return observedBundleNames.has(expectedBundleName);
  }

  private async listProcessTableLines(): Promise<string[]> {
    return new Promise((resolve, reject) => {
      const child = spawn('ps', ['-ax', '-o', 'pid=,command='], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const lines: string[] = [];
      let stdoutRemainder = '';
      let stderrSnippet = '';

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        const combined = stdoutRemainder + chunk;
        const splitLines = combined.split('\n');
        stdoutRemainder = splitLines.pop() ?? '';
        for (const rawLine of splitLines) {
          const line = rawLine.trim();
          if (line.length > 0) {
            lines.push(line);
          }
        }
      });

      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        if (stderrSnippet.length >= 4096) {
          return;
        }
        stderrSnippet += chunk;
      });

      child.on('error', error => reject(error));
      child.on('close', code => {
        const trailing = stdoutRemainder.trim();
        if (trailing.length > 0) {
          lines.push(trailing);
        }
        if (code === 0) {
          resolve(lines);
          return;
        }
        const suffix = stderrSnippet.trim();
        reject(new Error(`ps exited with code ${code}${suffix ? `: ${suffix}` : ''}`));
      });
    });
  }

  private async listPidsForExecutablePath(executablePath: string): Promise<number[]> {
    const normalizedExecutable = executablePath.trim().toLowerCase();
    if (!normalizedExecutable) {
      return [];
    }

    try {
      const lines = await this.listProcessTableLines();
      const pids = new Set<number>();
      for (const line of lines) {
        const firstSpace = line.indexOf(' ');
        if (firstSpace <= 0) {
          continue;
        }
        const pidRaw = line.slice(0, firstSpace).trim();
        const command = line.slice(firstSpace + 1).trim();
        const pid = Number(pidRaw);
        if (!Number.isFinite(pid) || pid <= 0) {
          continue;
        }

        const executable = this.extractExecutableFromCommand(command).trim().toLowerCase();
        if (!executable || executable !== normalizedExecutable) {
          continue;
        }
        pids.add(pid);
      }
      return Array.from(pids).sort((left, right) => left - right);
    } catch (error) {
      console.warn(
        '⚠️ [BrowserService] Failed to list process table for executable lookup:',
        error
      );
      return [];
    }
  }

  private async terminateProcessForElectronAutomation(pid: number): Promise<boolean> {
    if (!this.isProcessAlive(pid)) {
      return true;
    }

    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      return !this.isProcessAlive(pid);
    }

    const gracefulDeadline = Date.now() + 2500;
    while (Date.now() < gracefulDeadline) {
      if (!this.isProcessAlive(pid)) {
        return true;
      }
      await this.delay(100);
    }

    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      return !this.isProcessAlive(pid);
    }

    await this.delay(200);
    return !this.isProcessAlive(pid);
  }

  private async restartElectronAutomationTargetExecutable(
    executablePath: string
  ): Promise<boolean> {
    const targetPids = await this.listPidsForExecutablePath(executablePath);
    if (targetPids.length === 0) {
      return false;
    }

    let terminatedAny = false;
    for (const pid of targetPids) {
      if (await this.terminateProcessForElectronAutomation(pid)) {
        terminatedAny = true;
      }
    }
    return terminatedAny;
  }

  private async discoverElectronAutomationConfig(
    appId: string
  ): Promise<ElectronAutomationConfig | null> {
    const normalizedAppId = PathManager.normalizeElectronAutomationAppId(appId);
    const targetHint = normalizedAppId.toLowerCase();
    try {
      // Use streaming process discovery so large process tables never overflow child_process buffers.
      const lines = await this.listProcessTableLines();

      const candidates: Array<{
        pid: number;
        port: number;
        host: string;
        command: string;
        score: number;
      }> = [];
      for (const line of lines) {
        const firstSpace = line.indexOf(' ');
        if (firstSpace <= 0) {
          continue;
        }
        const pidRaw = line.slice(0, firstSpace).trim();
        const command = line.slice(firstSpace + 1).trim();
        const pid = Number(pidRaw);
        if (!Number.isFinite(pid) || pid <= 0) {
          continue;
        }
        if (!this.isLikelyElectronAutomationCommand(command, normalizedAppId)) {
          continue;
        }
        const port = this.parseRemoteDebuggingPortFromCommand(command);
        if (!port) {
          continue;
        }

        const host = this.readRemoteDebuggingHostFromCommand(command) || '127.0.0.1';
        const normalizedCommand = command.toLowerCase();
        let score = 0;
        if (normalizedCommand.includes(targetHint)) {
          score += 100;
        }
        if (normalizedCommand.includes('/applications/') && normalizedCommand.includes('.app/')) {
          score += 10;
        }

        candidates.push({ pid, port, host, command, score });
      }

      if (candidates.length === 0) {
        return null;
      }

      candidates.sort((a, b) => b.score - a.score || b.pid - a.pid);
      const best = candidates[0];
      if (!best) {
        return null;
      }

      const discovered: ElectronAutomationConfig = {
        port: best.port,
        host: best.host,
        pid: best.pid,
        appId: normalizedAppId,
      };
      this.persistElectronAutomationConfig(discovered);
      console.log(
        `🔄 [BrowserService] Recovered electron-automation config for "${normalizedAppId}" from running process (pid=${best.pid}, port=${best.port})`
      );
      return discovered;
    } catch (error) {
      console.warn('⚠️ [BrowserService] Failed to discover electron-automation process:', error);
      return null;
    }
  }

  private resolveElectronAutomationBundleId(appId: string): string | null {
    const normalized = PathManager.normalizeElectronAutomationAppId(appId).toLowerCase().trim();
    if (!normalized) {
      return null;
    }
    if (/^[a-z0-9]+(?:\.[a-z0-9-]+)+$/.test(normalized)) {
      return normalized;
    }
    if (/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(normalized)) {
      const dotted = normalized.replace(/-/g, '.');
      if (/^[a-z0-9]+(?:\.[a-z0-9-]+)+$/.test(dotted)) {
        return dotted;
      }
    }
    return null;
  }

  private canBootstrapKnownElectronAutomationConfig(appId: string): boolean {
    return process.platform === 'darwin' && this.resolveElectronAutomationBundleId(appId) !== null;
  }

  private getElectronAutomationAliases(appId: string, bundleId: string | null): string[] {
    const normalized = PathManager.normalizeElectronAutomationAppId(appId).toLowerCase();
    const aliases = new Set<string>([normalized]);
    if (bundleId) {
      aliases.add(bundleId);
      aliases.add(bundleId.replace(/\./g, '-'));
    }
    return Array.from(aliases).filter(Boolean);
  }

  private async reserveEphemeralDebugPort(): Promise<number | null> {
    return await new Promise(resolve => {
      const server = net.createServer();
      server.once('error', () => resolve(null));
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        const port = typeof address === 'object' && address ? address.port : 0;
        server.close(() => {
          if (Number.isFinite(port) && port > 0) {
            resolve(port);
          } else {
            resolve(null);
          }
        });
      });
    });
  }

  private async resolveMacExecutablePathForBundleId(bundleId: string): Promise<string | null> {
    if (process.platform !== 'darwin') {
      return null;
    }

    let appBundlePath: string | null = null;
    try {
      const { stdout } = await execFileAsync('osascript', [
        '-e',
        `POSIX path of (path to application id "${bundleId}")`,
      ]);
      const candidate = stdout
        .split('\n')
        .map(line => line.trim())
        .find(Boolean);
      if (candidate) {
        appBundlePath = candidate.endsWith('/') ? candidate.slice(0, -1) : candidate;
      }
    } catch {
      return null;
    }

    if (!appBundlePath || !fs.existsSync(appBundlePath)) {
      return null;
    }

    const plistPath = path.join(appBundlePath, 'Contents', 'Info.plist');
    let executableName = '';
    try {
      const { stdout } = await execFileAsync('/usr/libexec/PlistBuddy', [
        '-c',
        'Print :CFBundleExecutable',
        plistPath,
      ]);
      executableName = stdout.trim();
    } catch {
      // Fall back to directory probing below.
    }

    const macOSDir = path.join(appBundlePath, 'Contents', 'MacOS');
    if (!fs.existsSync(macOSDir)) {
      return null;
    }

    if (executableName.length > 0) {
      const candidate = path.join(macOSDir, executableName);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    try {
      const entries = fs
        .readdirSync(macOSDir)
        .filter(entry => !entry.startsWith('.'))
        .map(entry => path.join(macOSDir, entry))
        .filter(entryPath => fs.existsSync(entryPath));
      return entries[0] ?? null;
    } catch {
      return null;
    }
  }

  private async launchElectronAutomationProcess(
    executablePath: string,
    port: number,
    host: string,
    automationAppId: string
  ): Promise<number | undefined> {
    const child = spawn(
      executablePath,
      [`--remote-debugging-port=${port}`, `--remote-debugging-address=${host}`],
      {
        detached: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          AGLIT_ELECTRON_AUTOMATION: '1',
          AGLIT_ELECTRON_AUTOMATION_ID: automationAppId,
          AGLIT_SELF_AUTOMATION: '1',
          AGLIT_SELF_AUTOMATION_ID: automationAppId,
          AGLIT_USER_DATA_PATH: PathManager.getUserDataPath(),
        },
      }
    );
    child.unref();
    await this.delay(800);
    return typeof child.pid === 'number' && Number.isFinite(child.pid) && child.pid > 0
      ? child.pid
      : undefined;
  }

  private async bootstrapKnownElectronAutomationConfig(
    appId: string
  ): Promise<ElectronAutomationConfig | null> {
    if (!this.canBootstrapKnownElectronAutomationConfig(appId)) {
      return null;
    }

    const normalizedAppId = PathManager.normalizeElectronAutomationAppId(appId);
    const bundleId = this.resolveElectronAutomationBundleId(appId);
    if (!bundleId) {
      return null;
    }

    const executablePath = await this.resolveMacExecutablePathForBundleId(bundleId);
    if (!executablePath || !fs.existsSync(executablePath)) {
      return null;
    }
    const aliases = this.getElectronAutomationAliases(appId, bundleId);
    const existingConfig = this.readElectronAutomationConfig(appId);
    const runningTargetPids = await this.listPidsForExecutablePath(executablePath);
    const allowTargetRestart =
      Boolean(existingConfig && typeof existingConfig.pid === 'number') ||
      runningTargetPids.length > 0;

    const host = '127.0.0.1';
    const candidatePorts: number[] = [];
    const ephemeralPort = await this.reserveEphemeralDebugPort();
    if (ephemeralPort && Number.isFinite(ephemeralPort) && ephemeralPort > 0) {
      candidatePorts.push(ephemeralPort);
    }
    if (!candidatePorts.includes(59218)) {
      candidatePorts.push(59218);
    }

    for (const port of candidatePorts) {
      if (!(await this.isPortAvailable(port))) {
        console.log(
          `ℹ️ [BrowserService] Skipping electron-automation bootstrap port ${port} for "${bundleId}" because it is already in use`
        );
        continue;
      }

      let retriedWithTargetRestart = false;
      while (true) {
        const launchedPid = await this.launchElectronAutomationProcess(
          executablePath,
          port,
          host,
          bundleId
        );

        try {
          await this.waitForChromeReady(port, 15000, host, undefined);
          for (const alias of aliases) {
            this.persistElectronAutomationConfig({
              appId: alias,
              port,
              host,
              ...(typeof launchedPid === 'number' ? { pid: launchedPid } : {}),
            });
          }
          console.log(
            `🔄 [BrowserService] Bootstrapped electron-automation config for "${normalizedAppId}" via "${bundleId}" relaunch on ${host}:${port}`
          );
          const refreshed = aliases
            .map(alias => this.readElectronAutomationConfig(alias))
            .find((value): value is ElectronAutomationConfig => Boolean(value));
          if (refreshed) {
            return refreshed;
          }
          return {
            appId: normalizedAppId,
            port,
            host,
            ...(typeof launchedPid === 'number' ? { pid: launchedPid } : {}),
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.warn(
            `⚠️ [BrowserService] Electron automation bootstrap attempt failed for "${bundleId}" on ${host}:${port}: ${message}`
          );

          if (!allowTargetRestart || retriedWithTargetRestart) {
            break;
          }
          const restarted = await this.restartElectronAutomationTargetExecutable(executablePath);
          if (!restarted) {
            break;
          }
          retriedWithTargetRestart = true;
          console.log(
            `🔁 [BrowserService] Retrying electron-automation bootstrap for "${bundleId}" on ${host}:${port} after targeted app restart`
          );
        }
      }
    }

    return null;
  }

  private async attachToElectronAutomationRuntime(params: {
    agentId: string;
    sessionId: string;
    windowId: string;
    internalSessionId: string;
    timeoutMs: number;
    allowedOrigins?: string[] | null;
    sessionPath: string;
    appId: string;
    allowRelaunchRecovery?: boolean;
  }): Promise<BrowserSession> {
    let config = this.readElectronAutomationConfig(params.appId);
    const configPidAlive = this.isProcessAlive(config?.pid);
    let configPidValid = false;
    let hadStaleConfig = false;
    if (config && config.pid && configPidAlive) {
      configPidValid = await this.isConfigPidValidForElectronAutomation(config);
      if (!configPidValid) {
        hadStaleConfig = true;
        console.warn(
          `⚠️ [BrowserService] Ignoring stale electron-automation config for "${params.appId}" because PID ${config.pid} does not match a valid Electron app process.`
        );
      }
    } else if (config && config.pid && !configPidAlive) {
      hadStaleConfig = true;
      console.warn(
        `⚠️ [BrowserService] Ignoring stale electron-automation config for "${params.appId}" because PID ${config.pid} is no longer running.`
      );
    }
    if (!config || (config.pid && (!configPidAlive || !configPidValid))) {
      const discovered = await this.discoverElectronAutomationConfig(params.appId);
      if (discovered) {
        config = discovered;
      } else if (!config) {
        const refreshed = this.readElectronAutomationConfig(params.appId);
        if (refreshed) {
          config = refreshed;
        }
      } else {
        const refreshed = this.readElectronAutomationConfig(params.appId);
        const nextConfig = this.selectPreferredElectronAutomationConfig(config, [refreshed]);
        if (nextConfig) {
          config = nextConfig;
        } else if (hadStaleConfig) {
          const endpointReachable = await this.isElectronAutomationEndpointReachable(config);
          if (!endpointReachable) {
            this.clearElectronAutomationConfig(
              params.appId,
              `PID ${config.pid} is stale and ${config.host}:${config.port} has no reachable debugging endpoint`
            );
            config = null;
          } else {
            console.warn(
              `⚠️ [BrowserService] Continuing with electron-automation config for "${params.appId}" despite stale PID because endpoint is reachable on ${config.host}:${config.port}.`
            );
            config = { ...config, pid: undefined };
            this.persistElectronAutomationConfig(config);
          }
        }
      }
    }
    if (config) {
      const likelyMatchesRequestedApp = await this.isElectronAutomationConfigLikelyForRequestedApp(
        config,
        params.appId
      );
      if (!likelyMatchesRequestedApp) {
        this.clearElectronAutomationConfig(
          params.appId,
          `config endpoint ${config.host}:${config.port} appears to target a different app`
        );
        config = null;
      }
    }
    if (!config) {
      const discovered = await this.discoverElectronAutomationConfig(params.appId);
      if (discovered) {
        config = discovered;
      }
    }
    if (!config) {
      const bootstrapped = await this.bootstrapKnownElectronAutomationConfig(params.appId);
      if (bootstrapped) {
        config = bootstrapped;
      }
    }
    if (!config) {
      throw new Error(
        `Electron automation runtime is not configured for app "${params.appId}". Launch the desktop app with automation enabled to attach.`
      );
    }

    const playwrightModule = await this.getPlaywrightModuleSafe();
    const chromiumLauncher = playwrightModule.chromium;
    const canBootstrapKnownConfig = this.canBootstrapKnownElectronAutomationConfig(params.appId);
    const allowRelaunchRecovery = params.allowRelaunchRecovery !== false;
    let attemptedBootstrapRecovery = false;
    const maybeBootstrapKnownConfig = async (reason: string): Promise<boolean> => {
      if (!canBootstrapKnownConfig || !allowRelaunchRecovery || attemptedBootstrapRecovery) {
        return false;
      }
      attemptedBootstrapRecovery = true;
      console.warn(
        `🔁 [BrowserService] Attempting electron-automation relaunch recovery for "${params.appId}": ${reason}`
      );
      const bootstrapped = await this.bootstrapKnownElectronAutomationConfig(params.appId);
      if (!bootstrapped) {
        console.warn(
          `⚠️ [BrowserService] Electron-automation relaunch recovery did not produce a reachable endpoint for "${params.appId}".`
        );
        return false;
      }
      config = bootstrapped;
      console.log(
        `✅ [BrowserService] Electron-automation relaunch recovered "${params.appId}" on ${config.host}:${config.port}`
      );
      return true;
    };

    if (canBootstrapKnownConfig && allowRelaunchRecovery) {
      const updatedAtMs = this.parseElectronAutomationUpdatedAtMs(config);
      const ageMs = updatedAtMs > 0 ? Date.now() - updatedAtMs : Number.POSITIVE_INFINITY;
      if (ageMs > 15_000) {
        const endpointReachable = await this.isElectronAutomationEndpointReachable(config);
        if (!endpointReachable) {
          await maybeBootstrapKnownConfig(
            `config endpoint ${config.host}:${config.port} is unreachable (age=${Math.round(
              ageMs
            )}ms)`
          );
        }
      }
    }

    const attachDeadlineMs = Date.now() + Math.max(params.timeoutMs, 45000);
    let wsEndpoint: string | null = null;
    let lastAttachError: unknown = null;
    while (Date.now() < attachDeadlineMs) {
      const remainingMs = Math.max(1, attachDeadlineMs - Date.now());
      const attemptTimeoutMs = Math.max(3000, Math.min(12000, remainingMs));
      try {
        wsEndpoint = await this.waitForChromeReady(
          config.port,
          attemptTimeoutMs,
          config.host,
          config.token
        );
        break;
      } catch (error) {
        lastAttachError = error;
        if (typeof config.token === 'string' && config.token.trim().length > 0) {
          const tokenFallbackTimeoutMs = Math.max(1500, Math.min(4000, remainingMs));
          try {
            wsEndpoint = await this.waitForChromeReady(
              config.port,
              tokenFallbackTimeoutMs,
              config.host,
              undefined
            );
            config = { ...config, token: undefined };
            console.log(
              `🔓 [BrowserService] Electron automation attach succeeded without token for "${params.appId}" (${config.host}:${config.port})`
            );
            break;
          } catch (tokenFallbackError) {
            lastAttachError = tokenFallbackError;
          }
        }
        const refreshed = this.readElectronAutomationConfig(params.appId);
        const discovered = await this.discoverElectronAutomationConfig(params.appId);
        const nextConfig = this.selectPreferredElectronAutomationConfig(config, [
          refreshed,
          discovered,
        ]);
        if (nextConfig) {
          config = nextConfig;
          console.log(
            `🔁 [BrowserService] Retrying electron automation attach with refreshed config for "${params.appId}" (${config.host}:${config.port})`
          );
          continue;
        }
        const recovered = await maybeBootstrapKnownConfig(
          `endpoint ${config.host}:${config.port} stayed unavailable after ${attemptTimeoutMs}ms`
        );
        if (recovered) {
          continue;
        }
        if (Date.now() < attachDeadlineMs) {
          await this.delay(400);
        }
      }
    }
    if (!wsEndpoint) {
      throw (
        lastAttachError ??
        new Error(
          `Timed out attaching to electron automation runtime for "${params.appId}" before endpoint became ready.`
        )
      );
    }
    const browser = await chromiumLauncher.connectOverCDP(wsEndpoint);

    const existingContexts = browser.contexts();
    let context = existingContexts[0];
    if (!context) {
      context = await browser.newContext();
    }

    const preferred = await this.selectPreferredElectronAutomationPage(
      existingContexts.length > 0 ? existingContexts : [context],
      params.appId
    );
    if (preferred) {
      context = preferred.context;
    }

    let page = preferred?.page ?? context.pages()[0];
    if (!page) {
      page = await context.newPage();
    }

    context.setDefaultTimeout(params.timeoutMs);
    context.setDefaultNavigationTimeout(params.timeoutMs);
    page.setDefaultTimeout(params.timeoutMs);

    const session: BrowserSession = {
      browser,
      context,
      page,
      sessionId: params.sessionId,
      windowId: params.windowId,
      internalSessionId: params.internalSessionId,
      networkLogs: [],
      consoleLogs: [],
      userActions: [],
      agentId: params.agentId,
      createdAt: new Date(),
      runtime: 'electron-automation',
      browserPid: config.pid,
      debuggingPort: config.port,
      tracingSupported: false,
      tracingActive: false,
      latestScreenshotPath: this.readLatestScreenshotPath(params.sessionPath) ?? undefined,
      devtoolsShown: false,
      startInFocus: false,
      previousFrontmostProcess: null,
      needsWarmupFocus: false,
      electronLogs: [],
      electronLogListeners: {},
      profileForked: false,
      sessionProfilePath: undefined,
      profileSourcePath: undefined,
      networkBlockingEnabled: false,
      networkBlockingAllowedOrigins: null,
      automationAppId: params.appId,
      lastActivity: Date.now(),
    };

    this.registerSessionInstance(session);
    this.updateAgentActiveSession(params.agentId, params.sessionId, params.windowId);

    const agentName = await this.resolveAgentName(params.agentId);
    await this.sessionManager.initializeSession({
      agentId: params.agentId,
      sessionId: params.sessionId,
      agentName,
      tools: ['browser'],
    });

    await this.setupConsoleLogging(session);
    await this.setupNetworkLogging(session);
    await this.setupNativeTracing(session);

    await this.setupNetworkBlocking(session, params.allowedOrigins);

    await this.registerProfileSessionStart(session);

    console.log(
      `🤝 [BrowserService] Attached to electron automation session ${params.sessionId} for app "${params.appId}" (${config.host}:${config.port})`
    );

    return session;
  }

  private resolveElectronEntryPath(entryPath: string): string {
    if (path.isAbsolute(entryPath)) {
      return entryPath;
    }

    const candidates: string[] = [];
    const workspaceRoot = PathManager.findWorkspaceRoot?.() ?? null;

    if (workspaceRoot) {
      candidates.push(path.resolve(workspaceRoot, entryPath));
    }

    candidates.push(path.resolve(process.cwd(), entryPath));

    const appPath = PathManager.getAppInstallationPath();
    candidates.push(path.resolve(appPath, entryPath));

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    // Fallback to workspace root if available, otherwise absolute from cwd
    return workspaceRoot ? path.resolve(workspaceRoot, entryPath) : path.resolve(entryPath);
  }

  private getElectronBootstrapScript(): string {
    return `const { app, BrowserWindow } = require('electron');

const startUrl = process.env.PLAYWRIGHT_ELECTRON_START_URL || 'about:blank';

function createWindow() {
  const win = new BrowserWindow({
    width: ${PlaywrightBrowserProvider.DEFAULT_WINDOW_BOUNDS.width},
    height: ${PlaywrightBrowserProvider.DEFAULT_WINDOW_BOUNDS.height},
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false
    }
  });

  const targetUrl = startUrl && startUrl.length > 0 ? startUrl : 'about:blank';
  win.loadURL(targetUrl);
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  app.quit();
});
`;
  }

  /**
   * Wait for Chrome to expose its debugging endpoint
   */
  private async waitForChromeReady(
    port: number,
    timeoutMs: number,
    host = '127.0.0.1',
    token?: string
  ): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    const versionUrl = new URL(`http://${host}:${port}/json/version`);
    if (token) {
      versionUrl.searchParams.set('token', token);
    }

    console.log(
      `⏳ [BrowserService] Waiting for Chrome debugging endpoint on ${host}:${port} (timeout ${timeoutMs}ms)`
    );

    while (Date.now() < deadline) {
      try {
        const data = await this.fetchJson(versionUrl.toString());
        if (data?.webSocketDebuggerUrl) {
          if (token && typeof data.webSocketDebuggerUrl === 'string') {
            try {
              const wsUrl = new URL(data.webSocketDebuggerUrl);
              wsUrl.searchParams.set('token', token);
              data.webSocketDebuggerUrl = wsUrl.toString();
            } catch {
              // Ignore rewrite failures
            }
          }
          console.log(`🛰️ [BrowserService] Chrome debugging endpoint ready on ${host}:${port}`);
          return data.webSocketDebuggerUrl;
        }
      } catch (error) {
        // Ignore until timeout
      }

      await this.delay(200);
    }

    throw new Error(`Timed out waiting for Chrome to expose debugging endpoint on port ${port}`);
  }

  private async fetchJson(url: string): Promise<any> {
    return new Promise((resolve, reject) => {
      http
        .get(url, res => {
          if (res.statusCode && res.statusCode >= 400) {
            res.resume();
            reject(new Error(`Request failed with status ${res.statusCode}`));
            return;
          }

          const chunks: Buffer[] = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('end', () => {
            try {
              const body = Buffer.concat(chunks).toString('utf-8');
              resolve(JSON.parse(body));
            } catch (parseError) {
              reject(parseError);
            }
          });
        })
        .on('error', reject);
    });
  }

  private async delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  private isContextClosed(session: BrowserSession): boolean {
    try {
      // BrowserContext doesn't have isClosed(), check if pages exist and are closed
      if (!session.context) return true;
      const pages = session.context.pages();
      return pages.length === 0 || pages.every(p => p.isClosed());
    } catch {
      return true;
    }
  }

  private isClosedContextError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error ?? '');
    return /Target page, context or browser has been closed/i.test(message);
  }

  private async recoverSessionAfterClosedContext(
    session: BrowserSession,
    operationName: string
  ): Promise<BrowserSession | null> {
    console.warn(
      `🔄 [BrowserService] Recovering session ${session.sessionId} after closed-context error during ${operationName}.`
    );

    await this.closeSession(session.sessionId, session.agentId, session.windowId).catch(error => {
      console.warn(
        `⚠️ [BrowserService] closeSession failed during ${operationName} recovery for ${session.sessionId}:`,
        error
      );
    });

    const staleSession = this.findSession(session.sessionId, session.agentId, session.windowId);
    if (staleSession) {
      console.warn(
        `⚠️ [BrowserService] Stale session registration remained after close for ${session.sessionId}; forcing unregister.`
      );
      this.unregisterSessionInstance(staleSession);
      if (staleSession.agentId) {
        this.refreshAgentActiveSession(staleSession.agentId);
      }
    }

    const recoveryOptions: BrowserSecurityOptions = {
      runtime: session.runtime,
      browserProfileId: session.browserProfileId,
      startInFocus: session.startInFocus,
    };

    const automationAppId = session.automationAppId;
    if (this.isElectronAutomationRuntime(session.runtime) && automationAppId) {
      recoveryOptions.automationAppId = automationAppId;
    }

    try {
      return await this.getOrCreateSession(
        session.sessionId,
        recoveryOptions,
        session.agentId,
        session.windowId
      );
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to recover session ${session.sessionId} after ${operationName}:`,
        error
      );
      return null;
    }
  }

  private async isChromeListening(port: number): Promise<boolean> {
    try {
      await this.fetchJson(`http://127.0.0.1:${port}/json/version`);
      return true;
    } catch {
      return false;
    }
  }

  private async killProcessesOnPort(port: number): Promise<void> {
    if (process.platform === 'win32') {
      return;
    }

    try {
      const { stdout } = await execAsync(`lsof -ti tcp:${port}`);
      const currentPid = String(process.pid);
      const pids = stdout
        .split(/\s+/)
        .map(pid => pid.trim())
        .filter(pid => pid && pid !== currentPid);

      if (pids.length === 0) {
        console.log(
          `ℹ️ [BrowserService] No external processes to kill on port ${port}; skipping self-termination.`
        );
      }

      for (const pid of pids) {
        try {
          process.kill(Number(pid), 'SIGKILL');
          console.log(
            `🛑 [BrowserService] Killed lingering Chrome process PID ${pid} on port ${port}`
          );
        } catch (killError) {
          console.warn(
            `⚠️ [BrowserService] Failed to kill process ${pid} on port ${port}:`,
            killError
          );
        }
      }
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Unable to enumerate processes on port ${port}:`, error);
    }
  }

  private async ensureChromeTerminated(session: BrowserSession): Promise<void> {
    if (session.runtime !== 'chrome' || !session.debuggingPort) {
      return;
    }

    const port = session.debuggingPort;
    const timeoutMs = 4000;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const stillRunning = await this.isChromeListening(port);
      if (!stillRunning) {
        return;
      }
      await this.delay(200);
    }

    console.warn(
      `⚠️ [BrowserService] Chrome still listening on port ${port} after close attempt. Forcing termination.`
    );
    await this.killProcessesOnPort(port);
  }

  /**
   * Attempt to keep the newly launched browser window in the background (macOS only)
   */
  private async prepareWarmupFocus(session: BrowserSession): Promise<void> {
    if (!session.needsWarmupFocus) {
      return;
    }

    session.needsWarmupFocus = false;
    // Background sessions must stay backgrounded. The old warmup-focus path
    // explicitly brought Chrome to the front here, which stole focus even
    // when callers requested openInBackground/background=true.
  }

  // Focus restoration methods removed - let user manage window focus manually

  /**
   * Navigate to a URL and return basic result
   */
  async navigateToUrl(
    sessionId: string,
    windowId: string | undefined,
    url: string,
    options: BrowserSecurityOptions = {},
    agentId: string,
    retryAttempt: number = 0
  ): Promise<BrowserNavigationResult> {
    const normalizedBrowserId = this.normalizeBrowserId(windowId);
    let lastKnownAgentId: string | undefined = agentId;

    const attemptNavigation = async () => {
      const session = await this.getOrCreateSession(
        sessionId,
        options,
        agentId,
        normalizedBrowserId
      );
      session.lastActivity = Date.now();
      lastKnownAgentId = session.agentId;

      await this.prepareWarmupFocus(session);

      // Sync to truly active page before navigating
      await this.syncToTrulyActivePage(session);

      // Reduced verbosity: navigation logging

      const navigationTimeout = Math.min(
        typeof options.timeoutMs === 'number'
          ? options.timeoutMs
          : PlaywrightBrowserProvider.DEFAULT_NAVIGATION_TIMEOUT_MS,
        PlaywrightBrowserProvider.TOOL_TIMEOUT_MS
      );

      const previousUrl = (() => {
        try {
          return session.page.url();
        } catch {
          return '';
        }
      })();

      try {
        await session.page.goto(url, {
          waitUntil: 'commit',
          timeout: navigationTimeout,
        });
      } catch (navError) {
        const message = navError instanceof Error ? navError.message : String(navError);
        const timedOut = /Timeout/i.test(message);
        const currentUrlAfterError = (() => {
          try {
            return session.page.url();
          } catch {
            return '';
          }
        })();

        if (timedOut && currentUrlAfterError && currentUrlAfterError !== previousUrl) {
          console.warn(
            `⚠️ [BrowserService] Navigation to ${url} hit timeout after ${navigationTimeout}ms; continuing with current page (${currentUrlAfterError}).`
          );
        } else {
          throw navError;
        }
      }

      // Add post-navigation delay to ensure browser stays in focus for rendering/recording
      const postNavDelay = PlaywrightBrowserProvider.POST_NAVIGATION_FOCUS_DELAY_MS;
      if (postNavDelay > 0) {
        console.log(
          `🎯 [BrowserService] Waiting ${postNavDelay}ms post-navigation for rendering stability`
        );
        await this.delay(postNavDelay);
      }

      // Focus restoration removed - let user manage window focus manually

      let title = '';
      let currentUrl = url;
      try {
        title = await session.page.title();
      } catch (titleError) {
        console.warn('⚠️ [BrowserService] Title not available after navigation:', titleError);
      }
      try {
        currentUrl = session.page.url();
      } catch (urlError) {
        console.warn('⚠️ [BrowserService] Current URL not available after navigation:', urlError);
      }

      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.windowId);

      // Create session folder if it doesn't exist
      await fs.promises.mkdir(sessionPath, { recursive: true });

      // Save basic page data including screenshot (network logs captured asynchronously)
      await this.saveBasicPageMetadata(session, sessionPath, url);

      // Live streaming is now handled by ToolExecutionStreamingInterceptor
      // which automatically starts window recording based on tool result metadata

      // Reduced verbosity: navigation success

      // Resolve the actual desktop window ID from the browser PID
      const windowIdentity = await this.resolveChromiumWindowIdentity(session, {
        fallbackWindowName: title || url,
      });
      const desktopWindowId = windowIdentity.desktopWindowId;
      if (desktopWindowId && session) {
        this.registerDesktopWindowAlias(session, desktopWindowId);
      }

      return { title, currentUrl, sessionPath, session, desktopWindowId };
    };

    try {
      const { title, currentUrl, sessionPath, session, desktopWindowId } =
        await attemptNavigation();

      // Return the desktop window ID (CGWindowNumber) for stream tracking
      // Fall back to the Playwright browser ID if desktop window couldn't be resolved
      const resolvedWindowId = desktopWindowId ?? session?.windowId ?? normalizedBrowserId;

      return {
        sessionId,
        url: currentUrl,
        title,
        success: true,
        sessionPath,
        windowId: resolvedWindowId,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`❌ [BrowserService] Navigation failed: ${errorMessage}`);

      if (this.isProfileInUseError(error)) {
        const agentForPath = lastKnownAgentId ?? agentId;

        if (agentForPath) {
          try {
            const profilePath = path.join(
              this.getSessionFolderPath(sessionId, agentForPath, normalizedBrowserId),
              'profile'
            );
            await this.cleanupChromeSingletonArtifacts(profilePath);
          } catch (cleanupError) {
            console.warn(
              `⚠️ [BrowserService] Cleanup after profile lock conflict failed (${sessionId}):`,
              cleanupError
            );
          }

          await this.closeSession(sessionId, agentForPath).catch(() => {
            // Ignore close errors during recovery
          });
        }

        if (retryAttempt < 1) {
          const newSessionId = this.generateSessionId();
          console.warn(
            `🔁 [BrowserService] Session lock conflict detected for ${sessionId}. Retrying navigation with new session ${newSessionId}.`
          );
          return this.navigateToUrl(
            newSessionId,
            normalizedBrowserId,
            url,
            options,
            agentId,
            retryAttempt + 1
          );
        }
      }

      if (/Target page, context or browser has been closed/i.test(errorMessage)) {
        console.log(
          `🔄 [BrowserService] Session ${sessionId} was closed during navigation. Retrying with a fresh session.`
        );
        try {
          await this.closeSession(sessionId, lastKnownAgentId).catch(() => {
            // Ignore close errors
          });
          const { title, currentUrl, sessionPath } = await attemptNavigation();
          return {
            sessionId,
            url: currentUrl,
            title,
            success: true,
            sessionPath,
          };
        } catch (retryError) {
          const retryMessage =
            retryError instanceof Error ? retryError.message : String(retryError);
          console.error(
            `❌ [BrowserService] Navigation retry failed for session ${sessionId}: ${retryMessage}`
          );
          return {
            sessionId,
            url,
            title: '',
            success: false,
            error: retryMessage,
          };
        }
      }

      return {
        sessionId,
        url,
        title: '',
        success: false,
        error: errorMessage,
      };
    }
  }

  /**
   * Save complete page capture with all assets and data
   * Returns both the capture directory path and the trace ZIP path
   */
  async saveFullPageCapture(
    sessionId: string,
    url?: string
  ): Promise<{ capturePath: string; traceZipPath: string | null }> {
    const session = this.requireSession(sessionId);

    const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.windowId);
    const captureUrl = url || session.page.url();

    // Move previous current logs to history if they exist
    await this.moveCurrentLogsToHistory(sessionPath, captureUrl);

    // Save current page data to session root for quick analysis
    await this.saveCurrentPageData(session, sessionPath, captureUrl);

    // Also create organized historical capture
    const { capturePath, traceZipPath } = await this.createHistoricalCapture(
      sessionId,
      captureUrl,
      session.agentId
    );

    console.log(
      `✅ [BrowserService] Hybrid page capture completed: current logs in root, historical in ${path.basename(capturePath)}`
    );
    return { capturePath, traceZipPath };
  }

  /**
   * Trigger background page capture (fire-and-forget)
   * Use this helper in browser tools after state-changing operations
   */
  triggerBackgroundCapture(
    sessionId: string,
    url?: string,
    toolName?: string,
    agentId?: string,
    windowId?: string
  ): void {
    (async () => {
      try {
        const logPrefix = toolName ? `[${toolName}]` : '[BackgroundCapture]';
        const session = this.findSession(sessionId, agentId, windowId);
        // Background capture is best-effort. Many browser tools run via the Chrome
        // extension and do not create a Playwright session, so "missing session"
        // is expected and should be a no-op (not a warning).
        if (!session) {
          return;
        }

        console.log(`📄 ${logPrefix} Starting background capture for session: ${sessionId}`);
        const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.windowId);
        const captureUrl = (() => {
          if (typeof url === 'string' && url.trim().length > 0) {
            return url.trim();
          }
          try {
            const current = session.page.url();
            return current && current.length > 0 ? current : 'about:blank';
          } catch {
            return 'about:blank';
          }
        })();

        await this.saveCurrentPageData(session, sessionPath, captureUrl);
        console.log(`✅ ${logPrefix} Background capture completed`);
      } catch (error) {
        console.warn(`⚠️ ${toolName || 'BackgroundCapture'} Background capture failed:`, error);
      }
    })();
  }

  /**
   * Save final trace data when session closes (stops tracing)
   */
  async saveTraceData(sessionId: string): Promise<string | null> {
    const session = this.requireSession(sessionId);

    if (this.isContextClosed(session)) {
      session.tracingActive = false;
      session.tracingSupported = false;
      console.log(
        `ℹ️ [BrowserService] Browser context already closed for session ${sessionId}; skipping trace save.`
      );
      return null;
    }

    if (!session.tracingSupported) {
      console.log(
        `ℹ️ [BrowserService] Tracing not supported for session ${sessionId}; skipping trace save.`
      );
      return null;
    }

    if (!session.tracingActive) {
      console.log(
        `ℹ️ [BrowserService] Tracing already stopped for session ${sessionId}; skipping duplicate stop.`
      );
      return null;
    }

    try {
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.windowId);
      const traceDataPath = path.join(sessionPath, 'trace-data');

      // Ensure trace-data directory structure exists
      await fs.promises.mkdir(traceDataPath, { recursive: true });
      await fs.promises.mkdir(path.join(traceDataPath, 'actions'), { recursive: true });
      await fs.promises.mkdir(path.join(traceDataPath, 'network'), { recursive: true });
      await fs.promises.mkdir(path.join(traceDataPath, 'screenshots'), { recursive: true });
      await fs.promises.mkdir(path.join(traceDataPath, 'dom-snapshots'), { recursive: true });

      // Stop tracing and save final trace file
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('.')[0];
      const tempTracePath = path.join(traceDataPath, `trace-${timestamp}.zip`);

      await session.context.tracing.stop({ path: tempTracePath });
      session.tracingActive = false;

      // Extract trace data from zip and organize into folder structure
      await this.extractTraceZip(tempTracePath, traceDataPath);

      console.log(`🎬 [BrowserService] Final trace data saved and extracted: ${tempTracePath}`);
      return traceDataPath;
    } catch (error) {
      // Mark tracing as inactive to prevent further attempts
      session.tracingActive = false;

      if (
        error instanceof Error &&
        /Target page, context or browser has been closed/i.test(error.message)
      ) {
        session.tracingSupported = false;
        console.log(
          `ℹ️ [BrowserService] Browser context already closed for session ${sessionId}; skipping trace save.`
        );
        return null;
      }

      // Check if tracing was never started
      if (error instanceof Error && /Must start tracing/i.test(error.message)) {
        session.tracingSupported = false;
        console.log(
          `ℹ️ [BrowserService] Tracing was not active for session ${sessionId}; marked as unsupported.`
        );
        return null;
      }

      // Check for missing trace files (race condition during shutdown)
      if (error instanceof Error && /ENOENT.*playwright-artifacts/i.test(error.message)) {
        console.log(
          `ℹ️ [BrowserService] Trace files already cleaned up for session ${sessionId}; skipping.`
        );
        return null;
      }

      // Log unexpected errors but don't crash the app
      console.warn(
        `⚠️ [BrowserService] Failed to save trace data for session ${sessionId}:`,
        error
      );
      return null;
    }
  }

  /**
   * Take a trace snapshot without stopping tracing (for intermediate saves)
   */
  async takeTraceSnapshot(sessionId: string): Promise<string | null> {
    const session = this.findSession(sessionId);
    if (!session) {
      console.warn(`⚠️ [BrowserService] Session not found for trace snapshot: ${sessionId}`);
      return null;
    }

    if (this.isContextClosed(session)) {
      session.tracingActive = false;
      session.tracingSupported = false;
      console.log(
        `ℹ️ [BrowserService] Browser context already closed for session ${sessionId}; skipping trace snapshot.`
      );
      return null;
    }

    if (!session.tracingSupported) {
      console.log(
        `ℹ️ [BrowserService] Tracing not supported for session ${sessionId}; skipping snapshot.`
      );
      return null;
    }

    if (!session.tracingActive) {
      console.log(
        `ℹ️ [BrowserService] Tracing inactive for session ${sessionId}; skipping snapshot.`
      );
      return null;
    }

    try {
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.windowId);
      const traceDataPath = path.join(sessionPath, 'trace-data');

      // Ensure trace-data directory exists
      await fs.promises.mkdir(traceDataPath, { recursive: true });

      // Take a snapshot without stopping tracing
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('.')[0];
      const snapshotPath = path.join(traceDataPath, `snapshot-${timestamp}.zip`);

      // Use chunk() to get a partial trace without stopping
      try {
        await session.context.tracing.stop({ path: snapshotPath });
      } catch (stopError) {
        if (
          stopError instanceof Error &&
          /Must start tracing before stopping/i.test(stopError.message)
        ) {
          console.log(
            `ℹ️ [BrowserService] Trace snapshot skipped for session ${sessionId}; tracing never started.`
          );
          session.tracingActive = false;
          session.tracingSupported = false;
          return null;
        }
        throw stopError;
      }
      session.tracingActive = false;

      // Extract the trace data into organized folders
      await this.extractTraceZip(snapshotPath, traceDataPath);

      // Restart tracing immediately to continue recording
      await session.context.tracing.start({
        screenshots: true,
        snapshots: true,
        sources: true,
        title: `Session-${session.sessionId}-Agent-${session.agentId}-Continued`,
      });
      session.tracingActive = true;
      session.tracingSupported = true;

      return snapshotPath;
    } catch (error) {
      if (
        error instanceof Error &&
        /Target page, context or browser has been closed/i.test(error.message)
      ) {
        session.tracingActive = false;
        session.tracingSupported = false;
        console.log(
          `ℹ️ [BrowserService] Browser context already closed for session ${sessionId}; skipping trace snapshot.`
        );
        return null;
      }

      console.warn(`⚠️ [BrowserService] Failed to take trace snapshot:`, error);

      if (!session.tracingActive) {
        try {
          await session.context.tracing.start({
            screenshots: true,
            snapshots: true,
            sources: true,
            title: `Session-${session.sessionId}-Agent-${session.agentId}-Recovery`,
          });
          session.tracingActive = true;
          session.tracingSupported = true;
        } catch (restartError) {
          console.warn(
            `⚠️ [BrowserService] Failed to restart tracing after snapshot error:`,
            restartError
          );
          session.tracingActive = false;
          session.tracingSupported = false;
        }
      }

      return null;
    }
  }

  /**
   * Extract Playwright trace zip file into organized folder structure
   */
  private async extractTraceZip(zipPath: string, targetDir: string): Promise<void> {
    try {
      const AdmZip = require('adm-zip');
      const zip = new AdmZip(zipPath);

      // Create timestamp for this extraction
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('.')[0];

      // Extract all files to a temporary directory first
      const tempExtractDir = path.join(targetDir, `temp-${timestamp}`);
      zip.extractAllTo(tempExtractDir, true);

      // List what we extracted to debug
      try {
      } catch (error) {
        console.warn(`⚠️ [BrowserService] Could not list extracted files:`, error);
      }

      // Organize extracted files into proper structure
      await this.organizeTraceFiles(tempExtractDir, targetDir, timestamp);

      // Clean up temporary directory
      await fs.promises.rm(tempExtractDir, { recursive: true, force: true });
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to extract trace zip:`, error);
    }
  }

  /**
   * Organize extracted trace files into LLM-friendly folder structure
   */
  private async organizeTraceFiles(
    sourceDir: string,
    targetDir: string,
    timestamp: string
  ): Promise<void> {
    try {
      // First, let's see what files we have in the extracted directory

      // Look for trace.json or other common Playwright trace files
      const traceJsonPath = path.join(sourceDir, 'trace.json');

      if (await this.fileExists(traceJsonPath)) {
        const traceData = JSON.parse(await fs.promises.readFile(traceJsonPath, 'utf-8'));

        // Extract actions from trace data
        if (traceData.actions) {
          await this.extractActions(traceData.actions, targetDir, timestamp);
        }

        // Extract network data
        if (traceData.network) {
          await this.extractNetworkData(traceData.network, targetDir, timestamp);
        }
      } else {
      }

      // Always try to copy screenshots and resources regardless of trace.json
      await this.organizeScreenshots(sourceDir, targetDir, timestamp);
      await this.organizeDomSnapshots(sourceDir, targetDir, timestamp);
      await this.organizeResources(sourceDir, targetDir, timestamp);

      // Apply memory management limits
      await this.cleanupOldTraceFiles(targetDir);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to organize trace files:`, error);
    }
  }

  /**
   * Extract and save action data from trace
   */
  private async extractActions(
    actions: any[],
    targetDir: string,
    timestamp: string
  ): Promise<void> {
    const actionsDir = path.join(targetDir, 'actions');
    await fs.promises.mkdir(actionsDir, { recursive: true });

    for (let i = 0; i < actions.length; i++) {
      const action = actions[i];
      const actionFile = path.join(
        actionsDir,
        `${String(i + 1).padStart(3, '0')}-${timestamp}-${action.type || 'unknown'}.json`
      );
      await fs.promises.writeFile(actionFile, JSON.stringify(action, null, 2), 'utf-8');
    }
  }

  /**
   * Extract and save network data from trace
   */
  private async extractNetworkData(
    network: any[],
    targetDir: string,
    timestamp: string
  ): Promise<void> {
    const networkDir = path.join(targetDir, 'network');
    await fs.promises.mkdir(networkDir, { recursive: true });

    for (let i = 0; i < network.length; i++) {
      const request = network[i];
      const networkFile = path.join(
        networkDir,
        `${String(i + 1).padStart(3, '0')}-${timestamp}-${request.method || 'unknown'}.json`
      );
      await fs.promises.writeFile(networkFile, JSON.stringify(request, null, 2), 'utf-8');
    }
  }

  /**
   * Organize screenshot files
   */
  private async organizeScreenshots(
    sourceDir: string,
    targetDir: string,
    timestamp: string
  ): Promise<void> {
    const screenshotsDir = path.join(targetDir, 'screenshots');
    await fs.promises.mkdir(screenshotsDir, { recursive: true });

    try {
      const files = await fs.promises.readdir(sourceDir);
      const screenshots = files.filter(
        file =>
          file.endsWith('.png') ||
          file.endsWith('.jpg') ||
          file.endsWith('.jpeg') ||
          file.includes('screenshot') ||
          file.includes('snapshot')
      );

      for (let i = 0; i < screenshots.length; i++) {
        const screenshot = screenshots[i];
        const sourcePath = path.join(sourceDir, screenshot);
        const targetPath = path.join(
          screenshotsDir,
          `${String(i + 1).padStart(3, '0')}-${timestamp}-${screenshot}`
        );
        await fs.promises.copyFile(sourcePath, targetPath);
      }
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to organize screenshots:`, error);
    }
  }

  /**
   * Organize DOM snapshot files
   */
  private async organizeDomSnapshots(
    sourceDir: string,
    targetDir: string,
    timestamp: string
  ): Promise<void> {
    const snapshotsDir = path.join(targetDir, 'dom-snapshots');
    await fs.promises.mkdir(snapshotsDir, { recursive: true });

    try {
      const files = await fs.promises.readdir(sourceDir);
      const htmlFiles = files.filter(file => file.endsWith('.html'));

      for (let i = 0; i < htmlFiles.length; i++) {
        const htmlFile = htmlFiles[i];
        const sourcePath = path.join(sourceDir, htmlFile);
        const targetPath = path.join(
          snapshotsDir,
          `${String(i + 1).padStart(3, '0')}-${timestamp}-${htmlFile}`
        );
        await fs.promises.copyFile(sourcePath, targetPath);
      }
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to organize DOM snapshots:`, error);
    }
  }

  /**
   * Organize other resource files (CSS, JS, etc.)
   */
  private async organizeResources(
    sourceDir: string,
    targetDir: string,
    timestamp: string
  ): Promise<void> {
    const resourcesDir = path.join(targetDir, 'resources');
    await fs.promises.mkdir(resourcesDir, { recursive: true });

    try {
      const files = await fs.promises.readdir(sourceDir);
      const resources = files.filter(
        file =>
          file.endsWith('.css') ||
          file.endsWith('.js') ||
          file.endsWith('.json') ||
          file.endsWith('.xml') ||
          file.endsWith('.txt') ||
          (file.includes('resource') && !file.endsWith('.zip'))
      );

      for (let i = 0; i < resources.length; i++) {
        const resource = resources[i];
        const sourcePath = path.join(sourceDir, resource);

        try {
          // Check if source is a regular file before copying
          const stat = await fs.promises.stat(sourcePath);
          if (stat.isFile()) {
            const targetPath = path.join(
              resourcesDir,
              `${String(i + 1).padStart(3, '0')}-${timestamp}-${resource}`
            );
            await fs.promises.copyFile(sourcePath, targetPath);
          } else if (stat.isSocket()) {
          } else if (stat.isDirectory()) {
          } else {
          }
        } catch (error) {
          console.warn(`⚠️ [BrowserService] Failed to copy resource ${resource}:`, error);
        }
      }
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to organize resources:`, error);
    }
  }

  /**
   * Clean up old trace files to manage memory usage
   */
  private async cleanupOldTraceFiles(targetDir: string): Promise<void> {
    try {
      // Clean up old ZIP files
      const zipFiles = await this.getFilesByPattern(targetDir, /\.(zip)$/);
      if (zipFiles.length > PlaywrightBrowserProvider.MAX_TRACE_FILES) {
        const filesToDelete = zipFiles
          .sort((a, b) => a.mtime.getTime() - b.mtime.getTime())
          .slice(0, zipFiles.length - PlaywrightBrowserProvider.MAX_TRACE_FILES);

        for (const file of filesToDelete) {
          await fs.promises.unlink(file.path);
          console.log(`🗑️ [BrowserService] Cleaned up old trace file: ${path.basename(file.path)}`);
        }
      }

      // Clean up old screenshots
      const screenshotsDir = path.join(targetDir, 'screenshots');
      if (await this.fileExists(screenshotsDir)) {
        const screenshots = await this.getFilesByPattern(screenshotsDir, /\.(png|jpg|jpeg)$/);
        if (screenshots.length > PlaywrightBrowserProvider.MAX_SCREENSHOT_FILES) {
          const filesToDelete = screenshots
            .sort((a, b) => a.mtime.getTime() - b.mtime.getTime())
            .slice(0, screenshots.length - PlaywrightBrowserProvider.MAX_SCREENSHOT_FILES);

          for (const file of filesToDelete) {
            await fs.promises.unlink(file.path);
            console.log(
              `🗑️ [BrowserService] Cleaned up old screenshot: ${path.basename(file.path)}`
            );
          }
        }
      }

      // Clean up old action files
      const actionsDir = path.join(targetDir, 'actions');
      if (await this.fileExists(actionsDir)) {
        const actionFiles = await this.getFilesByPattern(actionsDir, /\.json$/);
        if (actionFiles.length > PlaywrightBrowserProvider.MAX_ACTION_FILES) {
          const filesToDelete = actionFiles
            .sort((a, b) => a.mtime.getTime() - b.mtime.getTime())
            .slice(0, actionFiles.length - PlaywrightBrowserProvider.MAX_ACTION_FILES);

          for (const file of filesToDelete) {
            await fs.promises.unlink(file.path);
            console.log(
              `🗑️ [BrowserService] Cleaned up old action file: ${path.basename(file.path)}`
            );
          }
        }
      }

      // Clean up old network files
      const networkDir = path.join(targetDir, 'network');
      if (await this.fileExists(networkDir)) {
        const networkFiles = await this.getFilesByPattern(networkDir, /\.json$/);
        if (networkFiles.length > PlaywrightBrowserProvider.MAX_NETWORK_FILES) {
          const filesToDelete = networkFiles
            .sort((a, b) => a.mtime.getTime() - b.mtime.getTime())
            .slice(0, networkFiles.length - PlaywrightBrowserProvider.MAX_NETWORK_FILES);

          for (const file of filesToDelete) {
            await fs.promises.unlink(file.path);
            console.log(
              `🗑️ [BrowserService] Cleaned up old network file: ${path.basename(file.path)}`
            );
          }
        }
      }
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to cleanup old trace files:`, error);
    }
  }

  /**
   * Get files matching a pattern with their modification times
   */
  private async getFilesByPattern(
    dir: string,
    pattern: RegExp
  ): Promise<{ path: string; mtime: Date }[]> {
    try {
      const files = await fs.promises.readdir(dir);
      const matchedFiles = [];

      for (const file of files) {
        if (pattern.test(file)) {
          const filePath = path.join(dir, file);
          const stats = await fs.promises.stat(filePath);
          matchedFiles.push({ path: filePath, mtime: stats.mtime });
        }
      }

      return matchedFiles;
    } catch (error) {
      return [];
    }
  }

  /**
   * Check if file exists
   */
  private async fileExists(filePath: string): Promise<boolean> {
    try {
      await fs.promises.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Create capture folder with timestamp and URL info
   */
  private async createCaptureFolder(
    sessionId: string,
    windowId: string,
    url: string,
    agentId: string
  ): Promise<string> {
    const sessionPath = this.getSessionFolderPath(sessionId, agentId, windowId);
    const captureNumber = this.getCaptureNumber(sessionPath);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('.')[0];
    const sanitizedUrl = this.sanitizeUrlForFilename(url);

    const captureFolderName = `${captureNumber}-${timestamp}-${sanitizedUrl}`;
    const capturePath = path.join(sessionPath, 'history', captureFolderName);

    // Ensure all necessary directories exist
    await fs.promises.mkdir(capturePath, { recursive: true });
    await fs.promises.mkdir(path.join(capturePath, 'network-requests'), { recursive: true });
    await fs.promises.mkdir(path.join(capturePath, 'styles'), { recursive: true });
    await fs.promises.mkdir(path.join(capturePath, 'scripts'), { recursive: true });
    await fs.promises.mkdir(path.join(capturePath, 'images'), { recursive: true });
    await fs.promises.mkdir(path.join(capturePath, 'resources'), { recursive: true });

    return capturePath;
  }

  /**
   * Get capture number for sequential naming
   */
  private getCaptureNumber(sessionPath: string): string {
    const historyPath = path.join(sessionPath, 'history');
    if (!fs.existsSync(historyPath)) {
      return '001';
    }

    const captures = fs
      .readdirSync(historyPath)
      .filter(name => name.match(/^\d{3}-/))
      .sort();

    if (captures.length === 0) {
      return '001';
    }

    const lastNumber = parseInt(captures[captures.length - 1].substring(0, 3));
    return String(lastNumber + 1).padStart(3, '0');
  }

  /**
   * Sanitize URL for filename with length limits and hash uniqueness
   */
  private sanitizeUrlForFilename(url: string): string {
    try {
      const urlObj = new URL(url);
      let filename = urlObj.hostname;
      if (urlObj.pathname && urlObj.pathname !== '/') {
        filename += urlObj.pathname.replace(/\//g, '-');
      }

      // Add query parameters for uniqueness but truncate if too long
      if (urlObj.search) {
        filename += urlObj.search.replace(/[^a-zA-Z0-9.-]/g, '-');
      }

      // Sanitize the filename
      filename = filename.replace(/[^a-zA-Z0-9.-]/g, '');

      // Truncate if too long and add hash for uniqueness
      const maxLength = 100; // Conservative limit for most filesystems
      if (filename.length > maxLength) {
        // Create a hash of the original URL for uniqueness
        const hash = Math.abs(this.hashCode(url)).toString(36);
        const truncated = filename.substring(0, maxLength - hash.length - 1);
        filename = `${truncated}-${hash}`;
      }

      return filename;
    } catch {
      // Fallback for invalid URLs
      let sanitized = url.replace(/[^a-zA-Z0-9.-]/g, '');
      const maxLength = 100;
      if (sanitized.length > maxLength) {
        const hash = Math.abs(this.hashCode(url)).toString(36);
        const truncated = sanitized.substring(0, maxLength - hash.length - 1);
        sanitized = `${truncated}-${hash}`;
      }
      return sanitized;
    }
  }

  private hashCode(str: string): number {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = (hash << 5) - hash + char;
      hash = hash & hash; // Convert to 32-bit integer
    }
    return hash;
  }

  /**
   * Save trace ZIP file containing network requests, console logs, DOM snapshots, etc.
   * Returns the path to the trace ZIP file for the model to extract as needed.
   */
  private async saveNetworkRequests(
    session: BrowserSession,
    capturePath: string
  ): Promise<string | null> {
    if (!session.tracingSupported || !session.tracingActive) {
      console.log(
        `ℹ️ [BrowserService] Tracing not active for session ${session.sessionId}; skipping trace capture.`
      );
      return null;
    }

    if (this.isContextClosed(session)) {
      session.tracingActive = false;
      session.tracingSupported = false;
      console.log(
        `ℹ️ [BrowserService] Browser context already closed for session ${session.sessionId}; skipping trace capture.`
      );
      return null;
    }

    try {
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const traceZipPath = path.join(capturePath, `trace-${timestamp}.zip`);

      console.log(`📄 [BrowserService] Stopping trace to save capture...`);

      // Stop trace and save to ZIP file
      try {
        await session.context.tracing.stop({ path: traceZipPath });
      } catch (stopError) {
        if (
          stopError instanceof Error &&
          /Must start tracing before stopping/i.test(stopError.message)
        ) {
          console.log(
            `ℹ️ [BrowserService] Trace capture skipped; tracing never started for session ${session.sessionId}.`
          );
          session.tracingActive = false;
          session.tracingSupported = false;
          return null;
        }
        throw stopError;
      }
      session.tracingActive = false;

      console.log(`✅ [BrowserService] Trace saved to: ${traceZipPath}`);

      // Restart tracing to continue recording
      console.log(`🎬 [BrowserService] Restarting trace after capture...`);
      await session.context.tracing.start({
        screenshots: true,
        snapshots: true,
        sources: true,
        title: `Session-${session.sessionId}-Agent-${session.agentId}-Continued`,
      });
      session.tracingActive = true;
      session.tracingSupported = true;

      try {
        const networkRequestsPath = path.join(capturePath, 'network-requests');
        await this.prepareCleanDirectory(networkRequestsPath);

        let networkSummary = await this.writeNetworkRequestsFromTraceZip(
          traceZipPath,
          networkRequestsPath
        );

        if (networkSummary.length === 0 && session.networkLogs.length > 0) {
          networkSummary = await this.writeNetworkRequestsFromSessionLogs(
            session.networkLogs,
            networkRequestsPath
          );
        }

        await this.writeNetworkSummaryFile(networkRequestsPath, networkSummary);

        console.log(
          `📝 [BrowserService] Network request artifacts saved to ${networkRequestsPath} (${networkSummary.length} entries)`
        );
      } catch (networkError) {
        console.warn(
          `⚠️ [BrowserService] Failed to persist network request artifacts for ${session.sessionId}:`,
          networkError
        );
      }

      return traceZipPath;
    } catch (error) {
      if (
        error instanceof Error &&
        /Target page, context or browser has been closed/i.test(error.message)
      ) {
        session.tracingActive = false;
        session.tracingSupported = false;
        console.log(
          `ℹ️ [BrowserService] Browser context already closed for session ${session.sessionId}; skipping trace capture.`
        );
        return null;
      }

      console.warn(`⚠️ [BrowserService] Failed to capture trace:`, error);

      // Try to restart tracing if it's not active
      if (!session.tracingActive) {
        try {
          await session.context.tracing.start({
            screenshots: true,
            snapshots: true,
            sources: true,
            title: `Session-${session.sessionId}-Agent-${session.agentId}-Recovery`,
          });
          session.tracingActive = true;
          session.tracingSupported = true;
        } catch (restartError) {
          console.warn(
            `⚠️ [BrowserService] Failed to restart tracing after capture error:`,
            restartError
          );
          session.tracingActive = false;
          session.tracingSupported = false;
        }
      }

      return null;
    }
  }

  /**
   * Save console logs
   */
  private async saveConsoleLogs(session: BrowserSession, capturePath: string): Promise<void> {
    const consoleLogs = session.consoleLogs.map(log => ({
      timestamp: new Date(log.timestamp).toISOString(),
      type: log.type,
      text: log.text,
      location: log.location,
      args: log.args,
    }));

    await fs.promises.writeFile(
      path.join(capturePath, 'console-logs.json'),
      JSON.stringify(consoleLogs, null, 2),
      'utf-8'
    );
  }

  /**
   * Generate Claude analysis guide
   */
  private async generateClaudeAnalysisGuide(sessionPath: string): Promise<void> {
    const claudeMdPath = path.join(sessionPath, 'claude.md');

    // Only generate if it doesn't exist (first capture in session)
    if (fs.existsSync(claudeMdPath)) {
      return;
    }

    const guide = `# Browser Session Analysis Guide

## Overview
This folder contains a complete capture of browser session activity including all page assets, network requests, and console logs.

## Folder Structure

### history/
Each subfolder represents a page navigation with timestamp and URL:
- \`index.html\` - Complete rendered HTML of the page
- \`network-requests/\` - Individual files for each HTTP request/response
- \`console-logs.json\` - Browser console output for this page
- \`styles/\` - Inline CSS styles from the page
- \`scripts/\` - Inline JavaScript code from the page
- \`external-asset-references.json\` - References to external assets (not downloaded)
- \`page-metadata.json\` - Page information and capture stats

### sessions.json
Timeline of all page navigations in this session with timestamps.

## Analysis Priorities

### 1. User Journey Analysis
- Check \`sessions.json\` for navigation timeline
- Compare page captures to understand user flow
- Look for patterns in page transitions

### 2. Network Activity Investigation
- Search \`network-requests/\` folders for specific API calls
- Check \`requests-summary.json\` files for quick overview
- Look for authentication flows, data submissions

### 3. Content and Functionality Analysis
- Examine \`index.html\` files for page structure
- Review \`scripts/\` for client-side functionality
- Check \`external-asset-references.json\` for dependencies

### 4. Debugging and Issues
- Review \`console-logs.json\` for errors and warnings
- Look for failed network requests in network logs
- Check for JavaScript errors or performance issues

## Search Tips

Use Claude Code's search tools to find specific information:
- \`grep -r "api/login" network-requests/\` - Find login API calls
- \`grep -r "error" */console-logs.json\` - Find console errors
- \`find . -name "*.html" -exec grep "keyword" {} +\` - Search page content

## Common Analysis Tasks

1. **Authentication Flow**: Look for login forms, auth tokens in network requests
2. **API Usage**: Search network requests for REST endpoints and GraphQL queries
3. **Error Investigation**: Check console logs and failed network requests
4. **Performance Analysis**: Review request timings and resource sizes
5. **Content Changes**: Compare HTML across different captures

Remember: This data persists until the browser session is closed. Use it to understand the complete context of the user's browsing activity.
`;

    await fs.promises.writeFile(claudeMdPath, guide, 'utf-8');
  }

  /**
   * Prepare session profile directory
   * @param forkProfile - If explicitly false, uses shared profile. Otherwise forks by default.
   */
  private async prepareSessionProfile(
    sessionId: string,
    agentId: string,
    browserProfileId?: string,
    forkProfile?: boolean
  ): Promise<{ sessionPath: string; sourceProfilePath?: string; forked: boolean }> {
    if (!agentId) {
      throw new Error('Agent ID is required for browser session management');
    }

    // If a browser profile is specified
    if (browserProfileId) {
      try {
        // Check if we should fork (default true, unless explicitly false)
        const shouldFork = forkProfile !== false;

        if (shouldFork) {
          // Fork mode: Clone profile to isolated session directory
          const sessionProfilePath = this.storageManager.getFullFilePath(
            ['agents', agentId, 'sessions', sessionId, 'browser', 'profile'],
            { ensureDirectory: true }
          );

          console.log(
            `🍴 [BrowserService] Forking profile ${browserProfileId} to isolated session: ${sessionId}`
          );
          await this.browserProfileService.cloneProfileData(browserProfileId, sessionProfilePath);

          return {
            sessionPath: sessionProfilePath,
            sourceProfilePath: path.join(
              this.browserProfileService.getProfileDataDirectory(browserProfileId),
              'browser-data'
            ),
            forked: true,
          };
        } else {
          // Shared mode: Use source profile directly (for credential configuration)
          const profileDataPath =
            this.browserProfileService.getProfileDataDirectory(browserProfileId);
          const browserProfilePath = path.join(profileDataPath, 'browser-data');

          await fs.promises.mkdir(browserProfilePath, { recursive: true });

          console.log(
            `🔄 [BrowserService] Using shared profile directory (no fork): ${browserProfilePath}`
          );
          return {
            sessionPath: browserProfilePath,
            sourceProfilePath: browserProfilePath,
            forked: false,
          };
        }
      } catch (error) {
        console.warn(
          `⚠️ [BrowserService] Failed to prepare browser profile, falling back to temporary: ${error}`
        );
      }
    }

    // Fallback to temporary session profile
    const sessionProfilePath = this.storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'browser', 'profile'],
      { ensureDirectory: true }
    );
    // Reduced verbosity: profile path logging
    return { sessionPath: sessionProfilePath, forked: false };
  }

  private async ensureDevtoolsDockedPreference(profilePath: string): Promise<void> {
    try {
      const defaultProfilePath = path.join(profilePath, 'Default');
      await fs.promises.mkdir(defaultProfilePath, { recursive: true });
      const preferencesPath = path.join(defaultProfilePath, 'Preferences');

      let preferences: Record<string, any> = {};
      let hasExistingPreferences = false;

      try {
        const raw = await fs.promises.readFile(preferencesPath, 'utf-8');
        preferences = raw.trim().length ? JSON.parse(raw) : {};
        hasExistingPreferences = true;
      } catch (readError: any) {
        if (readError?.code !== 'ENOENT') {
          throw readError;
        }
      }

      const devtoolsPrefs =
        preferences.devtools?.preferences && typeof preferences.devtools.preferences === 'object'
          ? preferences.devtools.preferences
          : {};

      const desiredDockState = '"right"';
      const desiredDockedFlag = '"true"';

      let updated = false;

      if (devtoolsPrefs.currentDockState !== desiredDockState) {
        devtoolsPrefs.currentDockState = desiredDockState;
        updated = true;
      }
      if (devtoolsPrefs.lastDockState !== desiredDockState) {
        devtoolsPrefs.lastDockState = desiredDockState;
        updated = true;
      }
      if (devtoolsPrefs.isDocked !== desiredDockedFlag) {
        devtoolsPrefs.isDocked = desiredDockedFlag;
        updated = true;
      }

      if (!preferences.devtools || typeof preferences.devtools !== 'object') {
        preferences.devtools = {};
      }
      if (preferences.devtools.preferences !== devtoolsPrefs) {
        preferences.devtools.preferences = devtoolsPrefs;
      }

      if (!updated && hasExistingPreferences) {
        return;
      }

      await fs.promises.writeFile(preferencesPath, JSON.stringify(preferences, null, 2), 'utf-8');
      console.log(
        `🛠️ [BrowserService] DevTools docking preference set to "right" for profile: ${preferencesPath}`
      );
    } catch (error) {
      console.warn('⚠️ [BrowserService] Unable to apply DevTools docking preference:', error);
      throw error;
    }
  }

  private isProfileInUseError(error: unknown): boolean {
    if (!error) {
      return false;
    }

    const message =
      error instanceof Error ? error.message : typeof error === 'string' ? error : undefined;

    if (!message) {
      return false;
    }

    return /ProcessSingleton/i.test(message) || /profile is already in use/i.test(message);
  }

  /**
   * Remove leftover Chrome singleton lock artifacts within our managed profile directory.
   * Prevents "profile already in use" errors when relaunching sessions.
   */
  private async cleanupChromeSingletonArtifacts(profilePath: string): Promise<void> {
    if (!profilePath) {
      return;
    }

    try {
      const storageRoot = (this.storageManager as FileStorageManager).userDataPath;
      if (!storageRoot || !this.isPathWithin(profilePath, storageRoot)) {
        // Avoid touching paths we do not manage
        return;
      }
    } catch (error) {
      console.warn(
        `⚠️ [BrowserService] Unable to verify storage root while cleaning profile locks (${profilePath}):`,
        error
      );
      return;
    }

    const lockArtifacts = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'];

    for (const artifact of lockArtifacts) {
      const targetPath = path.join(profilePath, artifact);
      if (!fs.existsSync(targetPath)) {
        continue;
      }

      try {
        await fs.promises.rm(targetPath, { force: true });
        console.log(`🧹 [BrowserService] Cleared Chrome singleton artifact: ${targetPath}`);
      } catch (error: any) {
        if (error?.code === 'ENOENT') {
          continue;
        }
        console.warn(
          `⚠️ [BrowserService] Failed to remove Chrome singleton artifact ${targetPath}:`,
          error
        );
      }
    }
  }

  /**
   * Check if a Chrome process is running with the specified profile directory
   */
  private async findChromeProcessForProfile(
    profilePath: string
  ): Promise<ChromeProcessInfo | null> {
    if (process.platform !== 'darwin' && process.platform !== 'linux') {
      // Only implemented for Unix-like systems
      return null;
    }

    try {
      const { exec } = await import('child_process');
      const { promisify } = await import('util');
      const execAsync = promisify(exec);

      const escapedProfile = profilePath.replace(/([\\\"`$])/g, '\\$1');
      const command = `ps -axo pid=,command= | grep -F -- "--user-data-dir=${escapedProfile}" | grep -F "Google Chrome" | grep -v grep || true`;
      const { stdout } = await execAsync(command);

      if (!stdout.trim()) {
        return null;
      }

      // Extract the first PID from the output
      const lines = stdout.trim().split('\n');
      for (const line of lines) {
        const match = line.trim().match(/^(\d+)\s+(.*)$/);
        if (match) {
          const pid = parseInt(match[1], 10);
          const commandLine = match[2] || '';
          const portMatch = commandLine.match(/--remote-debugging-port=(\d+)/);
          const debuggingPort = portMatch ? Number(portMatch[1]) : undefined;
          console.log(
            `🔍 [BrowserService] Found running Chrome process (PID: ${pid}) for profile: ${profilePath}${debuggingPort ? ` (port ${debuggingPort})` : ''}`
          );
          return { pid, debuggingPort };
        }
      }

      return null;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to check for running Chrome process:`, error);
      return null;
    }
  }

  /**
   * Kill a Chrome process and wait for it to terminate
   */
  private async killChromeProcess(pid: number, profilePath: string): Promise<boolean> {
    try {
      console.log(
        `🔪 [BrowserService] Attempting to kill Chrome process (PID: ${pid}) for profile: ${profilePath}`
      );

      // Try graceful SIGTERM first
      process.kill(pid, 'SIGTERM');

      // Wait up to 5 seconds for process to die
      for (let i = 0; i < 50; i++) {
        await this.delay(100);
        try {
          // Check if process still exists
          process.kill(pid, 0);
        } catch {
          // Process is dead
          console.log(`✅ [BrowserService] Chrome process (PID: ${pid}) terminated gracefully`);
          await this.delay(500); // Extra grace period for file system cleanup
          return true;
        }
      }

      // If still alive, force kill
      console.warn(
        `⚠️ [BrowserService] Chrome process (PID: ${pid}) did not terminate gracefully, forcing SIGKILL`
      );
      process.kill(pid, 'SIGKILL');
      await this.delay(1000); // Wait for forced kill to complete

      console.log(`✅ [BrowserService] Chrome process (PID: ${pid}) force-killed`);
      return true;
    } catch (error: any) {
      if (error.code === 'ESRCH') {
        // Process doesn't exist anymore
        console.log(`✅ [BrowserService] Chrome process (PID: ${pid}) already terminated`);
        return true;
      }
      console.error(`❌ [BrowserService] Failed to kill Chrome process (PID: ${pid}):`, error);
      return false;
    }
  }

  /**
   * Set up console logging for the session
   */
  private async setupConsoleLogging(session: BrowserSession): Promise<void> {
    session.page.on('console', msg => {
      const logEntry: ConsoleLogEntry = {
        timestamp: Date.now(),
        type: msg.type(),
        text: msg.text(),
        location: msg.location()?.url || undefined,
        args: msg.args().map(arg => arg.toString()),
      };

      session.consoleLogs.push(logEntry);

      // Maintain circular buffer
      if (session.consoleLogs.length > PlaywrightBrowserProvider.MAX_CONSOLE_LOGS) {
        session.consoleLogs.shift();
      }
    });
  }

  /**
   * Set up network request/response logging for the session.
   * Captures all HTTP traffic including headers and bodies.
   */
  private async setupNetworkLogging(session: BrowserSession): Promise<void> {
    const requestMap = new Map<string, { timestamp: number; request: any }>();

    // Listen for outgoing requests
    session.page.on('request', request => {
      const requestId = request.url() + '-' + Date.now();
      requestMap.set(requestId, { timestamp: Date.now(), request });

      // We'll complete the log entry when we get the response
    });

    // Listen for responses
    session.page.on('response', async response => {
      const request = response.request();
      const requestId = request.url() + '-' + Date.now();

      try {
        // Build network log entry
        const logEntry: NetworkLogEntry = {
          id: requestId,
          timestamp: Date.now(),
          url: request.url(),
          method: request.method(),
          status: response.status(),
          requestHeaders: request.headers(),
          responseHeaders: response.headers(),
          resourceType: request.resourceType(),
        };

        // Capture request body for POST/PUT/PATCH
        if (['POST', 'PUT', 'PATCH'].includes(request.method())) {
          try {
            const postData = request.postData();
            if (postData) {
              logEntry.requestBody = postData;
            }
          } catch (error) {
            // Some requests don't have accessible post data
          }
        }

        // Capture response body for relevant content types
        const contentType = response.headers()['content-type'] || '';
        const isTextContent =
          contentType.includes('json') ||
          contentType.includes('text') ||
          contentType.includes('html') ||
          contentType.includes('xml') ||
          contentType.includes('javascript');

        if (isTextContent) {
          try {
            const body = await response.body();
            // Limit body size to prevent memory bloat (max 1MB)
            if (body.length < 1024 * 1024) {
              logEntry.responseBody = body.toString('utf-8');
              logEntry.size = body.length;
            } else {
              logEntry.responseBody = `[Response too large: ${body.length} bytes]`;
              logEntry.size = body.length;
            }
          } catch (error) {
            logEntry.error = `Failed to capture response body: ${error}`;
          }
        }

        // Add to session logs
        session.networkLogs.push(logEntry);

        // Maintain circular buffer
        if (session.networkLogs.length > PlaywrightBrowserProvider.MAX_NETWORK_LOGS) {
          session.networkLogs.shift();
        }
      } catch (error) {
        console.warn(`⚠️ [BrowserService] Failed to log network request:`, error);
      }
    });

    session.page.on('requestfailed', request => {
      const logEntry: NetworkLogEntry = {
        id: request.url() + '-' + Date.now(),
        timestamp: Date.now(),
        url: request.url(),
        method: request.method(),
        requestHeaders: request.headers(),
        resourceType: request.resourceType(),
        error: request.failure()?.errorText || 'Request failed',
      };

      session.networkLogs.push(logEntry);

      if (session.networkLogs.length > PlaywrightBrowserProvider.MAX_NETWORK_LOGS) {
        session.networkLogs.shift();
      }
    });
  }

  private setupElectronLogging(session: BrowserSession): void {
    if (!session.electronApp) {
      return;
    }

    const childProcess = session.electronApp.process();
    if (!childProcess) {
      return;
    }

    if (!session.electronLogs) {
      session.electronLogs = [];
    }

    if (!session.electronLogListeners) {
      session.electronLogListeners = {};
    }

    const appendLog = (stream: 'stdout' | 'stderr', data: any) => {
      const text = typeof data === 'string' ? data : (data?.toString?.() ?? '');
      if (!text) {
        return;
      }

      session.electronLogs!.push({
        timestamp: Date.now(),
        stream,
        text,
      });

      const overflow = session.electronLogs!.length - PlaywrightBrowserProvider.MAX_CONSOLE_LOGS;
      if (overflow > 0) {
        session.electronLogs!.splice(0, overflow);
      }
    };

    const stdoutListener = (chunk: any) => appendLog('stdout', chunk);
    const stderrListener = (chunk: any) => appendLog('stderr', chunk);

    childProcess.stdout?.on('data', stdoutListener);
    childProcess.stderr?.on('data', stderrListener);

    session.electronLogListeners.stdout = stdoutListener;
    session.electronLogListeners.stderr = stderrListener;
  }

  private teardownElectronLogging(session: BrowserSession): void {
    if (!session.electronApp || !session.electronLogListeners) {
      return;
    }

    const childProcess = session.electronApp.process();
    if (!childProcess) {
      return;
    }

    const removeListener = (
      stream: NodeJS.ReadableStream | null | undefined,
      listener?: (data: any) => void
    ) => {
      if (!stream || !listener) {
        return;
      }
      if (typeof (stream as any).off === 'function') {
        (stream as any).off('data', listener);
      } else {
        stream.removeListener('data', listener);
      }
    };

    removeListener(childProcess.stdout, session.electronLogListeners.stdout);
    removeListener(childProcess.stderr, session.electronLogListeners.stderr);

    session.electronLogListeners = undefined;
  }

  /**
   * Remove network logging listeners to prevent memory leaks
   */
  private teardownNetworkLogging(session: BrowserSession): void {
    try {
      session.page.removeAllListeners('request');
      session.page.removeAllListeners('response');
      session.page.removeAllListeners('requestfailed');
    } catch (error) {
      // Ignore errors if page is already closed
    }
  }

  getElectronLogSnapshot(
    sessionId: string,
    agentId?: string,
    options?: { stream?: 'stdout' | 'stderr' | 'both'; limit?: number }
  ): ElectronLogEntry[] {
    const session = this.requireSession(sessionId, agentId);
    const logs = session.electronLogs ?? [];

    const stream = options?.stream ?? 'both';
    const limit = options?.limit ?? 100;

    const filtered = stream === 'both' ? logs : logs.filter(entry => entry.stream === stream);

    if (limit && limit > 0 && filtered.length > limit) {
      return filtered.slice(-limit);
    }

    return [...filtered];
  }

  /**
   * Set up native Playwright tracing for comprehensive interaction capture
   */
  private async setupNativeTracing(session: BrowserSession): Promise<void> {
    const tracing = session.context?.tracing as BrowserContext['tracing'] | undefined;

    if (!tracing || typeof tracing.start !== 'function' || typeof tracing.stop !== 'function') {
      session.tracingSupported = false;
      session.tracingActive = false;
      console.warn(
        `⚠️ [BrowserService] Native tracing is not supported for this context; skipping trace initialization.`
      );
      return;
    }

    try {
      // Start comprehensive tracing
      await tracing.start({
        screenshots: true, // Screenshot at each action
        snapshots: true, // DOM state at each step
        sources: true, // Include source code context
        title: `Session-${session.sessionId}-Agent-${session.agentId}`,
      });

      session.tracingSupported = true;
      session.tracingActive = true;
      console.log(`🎬 [BrowserService] Native tracing started for session: ${session.sessionId}`);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to start native tracing:`, error);
      session.tracingSupported = false;
      session.tracingActive = false;
    }
  }

  private async createCDPSession(session: BrowserSession) {
    const client = await session.context.newCDPSession(session.page);
    return client;
  }

  // ========== CDP Debugger Session Management ==========

  /**
   * Get or create a CDP debugger session for a browser session.
   * The debugger session is persistent and tracks scripts, breakpoints, and pause state.
   */
  async getDebuggerSession(
    internalSessionId: string,
    options?: { agentId?: string; sessionId?: string; windowId?: string }
  ): Promise<DebuggerSessionState | null> {
    // Check if we already have a debugger session
    const existing = this.debuggerSessions.get(internalSessionId);
    if (existing) {
      return existing;
    }

    // Get the browser session
    const session = this.sessions.get(internalSessionId);
    if (!session) {
      console.warn(`⚠️ [BrowserService] No browser session found for ${internalSessionId}`);
      return null;
    }

    try {
      // Create a new CDP session for debugging
      const cdpSession = await session.context.newCDPSession(session.page);

      const debuggerState: DebuggerSessionState = {
        cdpSession,
        enabled: false,
        isPaused: false,
        scripts: new Map(),
        breakpoints: new Map(),
        pauseOnExceptions: 'none',
        agentId: options?.agentId || session.agentId,
        sessionId: options?.sessionId || session.sessionId,
        windowId: options?.windowId || session.windowId,
      };

      // Set up CDP event listeners
      cdpSession.on('Debugger.scriptParsed', (params: any) => {
        this.handleDebuggerScriptParsed(internalSessionId, params);
      });

      cdpSession.on('Debugger.paused', (params: any) => {
        this.handleDebuggerPaused(internalSessionId, params);
      });

      cdpSession.on('Debugger.resumed', () => {
        this.handleDebuggerResumed(internalSessionId);
      });

      // Enable debugger and runtime domains
      await cdpSession.send('Debugger.enable');
      await cdpSession.send('Runtime.enable');
      debuggerState.enabled = true;

      this.debuggerSessions.set(internalSessionId, debuggerState);
      console.log(`🐛 [BrowserService] Debugger session created for ${internalSessionId}`);

      return debuggerState;
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to create debugger session:`,
        error instanceof Error ? error.message : error
      );
      return null;
    }
  }

  /**
   * Check if a debugger session exists for the given internal session ID
   */
  hasDebuggerSession(internalSessionId: string): boolean {
    return this.debuggerSessions.has(internalSessionId);
  }

  /**
   * Get debugger session state without creating one
   */
  getDebuggerSessionState(internalSessionId: string): DebuggerSessionState | undefined {
    return this.debuggerSessions.get(internalSessionId);
  }

  /**
   * Get current debugger state as a serializable object for annotations
   */
  getDebuggerStateSnapshot(internalSessionId: string): DebuggerState | null {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state) {
      return null;
    }

    const scriptUrl = state.pausedAt ? state.scripts.get(state.pausedAt.scriptId)?.url : undefined;

    return {
      debuggingEnabled: state.enabled,
      isPaused: state.isPaused,
      pausedAt: state.pausedAt
        ? {
            scriptId: state.pausedAt.scriptId,
            scriptUrl: scriptUrl || 'unknown',
            lineNumber: state.pausedAt.lineNumber,
            columnNumber: state.pausedAt.columnNumber,
            functionName: state.pausedAt.functionName,
          }
        : undefined,
      pauseReason: state.pauseReason,
      exception: state.exception,
      breakpoints: Array.from(state.breakpoints.values()),
      callStack: state.callStack,
      scriptCount: state.scripts.size,
    };
  }

  private buildDebuggerScriptDisplayName(scriptInfo: DebuggerScriptState): string {
    if (scriptInfo.assetSharedPath) {
      return scriptInfo.assetSharedPath;
    }
    if (scriptInfo.url && scriptInfo.url !== '(inline)' && scriptInfo.url.trim().length > 0) {
      return scriptInfo.url.trim();
    }
    return `inline-script-${scriptInfo.scriptId}`;
  }

  private sanitizeScriptFileName(scriptInfo: DebuggerScriptState): string {
    const base =
      scriptInfo.url && scriptInfo.url !== '(inline)' && scriptInfo.url.trim().length > 0
        ? scriptInfo.url.trim()
        : `inline-script-${scriptInfo.scriptId}`;
    const normalized = base
      .replace(/^https?:\/\//i, '')
      .replace(/[<>:"/\\|?*\s]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const suffix = normalized || `script-${scriptInfo.scriptId}`;
    return `${suffix}.js`;
  }

  private async ensureDebuggerScriptAsset(
    internalSessionId: string,
    scriptInfo: DebuggerScriptState
  ): Promise<{ source: string; sharedPath?: string } | null> {
    const session = this.sessions.get(internalSessionId);
    if (!session) {
      return null;
    }
    const sessionPath = this.getSessionFolderPath(
      session.sessionId,
      session.agentId,
      session.windowId
    );
    const scriptsDir = path.join(sessionPath, 'scripts');
    await fs.promises.mkdir(scriptsDir, { recursive: true });
    const filename = this.sanitizeScriptFileName(scriptInfo);
    const hostPath = path.join(scriptsDir, filename);

    let source = scriptInfo.source;
    if (!source || source.length === 0) {
      const scriptSourceResult = await this.getDebuggerScriptSource(
        internalSessionId,
        scriptInfo.scriptId
      );
      source = scriptSourceResult?.scriptSource ?? '';
      scriptInfo.source = source;
    }

    const contentToWrite = source && source.length > 0 ? source : '// Source unavailable';
    await fs.promises.writeFile(hostPath, contentToWrite, 'utf-8');
    scriptInfo.assetHostPath = hostPath;
    scriptInfo.assetSharedPath = this.toPreferredSharedPath(hostPath);
    return { source, sharedPath: scriptInfo.assetSharedPath };
  }

  private sanitizeScriptIdentifier(value: string): string {
    return value.replace(/\s+/g, ' ').trim() || 'script';
  }

  private async ensureDebuggerFileStream(
    internalSessionId: string,
    scriptInfo: DebuggerScriptState
  ): Promise<{ streamId: string; displayName: string } | null> {
    const session = this.sessions.get(internalSessionId);
    if (!session) {
      return null;
    }

    const asset = await this.ensureDebuggerScriptAsset(internalSessionId, scriptInfo);
    const displayName =
      scriptInfo.assetSharedPath ??
      scriptInfo.displayName ??
      this.buildDebuggerScriptDisplayName(scriptInfo);
    scriptInfo.displayName = displayName;
    const windowId = this.sanitizeScriptIdentifier(displayName);

    let streamId = scriptInfo.streamId;
    if (!streamId) {
      streamId = deriveStreamIdFromWindow(session.sessionId, windowId, session.windowId);
      scriptInfo.streamId = streamId;
    }

    if (!scriptInfo.initialized) {
      const timestamp = Date.now();
      const frame = {
        type: 'file' as const,
        operation: 'read' as const,
        summary: `Debugger script: ${windowId}`,
        before: null,
        after: asset?.source ?? scriptInfo.source ?? '',
        diff: null,
        timestamp,
      };

      await this.liveStreamControllerService.persistStreamSnapshot({
        agentId: session.agentId,
        sessionId: session.sessionId,
        streamId,
        streamType: 'file',
        snapshot: {
          streamId,
          sessionId: session.sessionId,
          agentId: session.agentId,
          appId: WELL_KNOWN_APP_IDS.FILE,
          appName: 'Debugger Script',
          windowId,
          windowName: windowId,
          timestamp,
          updatedAt: timestamp,
          status: 'running',
          frames: [frame],
        },
      });

      scriptInfo.initialized = true;
    }

    return { streamId, displayName: windowId };
  }

  /**
   * Close and clean up a debugger session
   */
  async closeDebuggerSession(internalSessionId: string): Promise<void> {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state) {
      return;
    }

    try {
      // Disable debugger before detaching
      if (state.enabled) {
        await state.cdpSession.send('Debugger.disable').catch(() => {});
      }
      await state.cdpSession.detach().catch(() => {});
    } catch (error) {
      console.warn(
        `⚠️ [BrowserService] Error closing debugger session:`,
        error instanceof Error ? error.message : error
      );
    }

    this.debuggerSessions.delete(internalSessionId);
    console.log(`🐛 [BrowserService] Debugger session closed for ${internalSessionId}`);
  }

  /**
   * Handle Debugger.scriptParsed CDP event
   */
  private handleDebuggerScriptParsed(internalSessionId: string, params: any): void {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state) return;

    const scriptInfo: DebuggerScriptState = {
      scriptId: params.scriptId,
      url: params.url || '(inline)',
      startLine: params.startLine || 0,
      endLine: params.endLine || 0,
      hasSourceMap: Boolean(params.sourceMapURL),
    };

    scriptInfo.displayName = this.buildDebuggerScriptDisplayName(scriptInfo);
    state.scripts.set(params.scriptId, scriptInfo);
  }

  /**
   * Handle Debugger.paused CDP event
   */
  private handleDebuggerPaused(internalSessionId: string, params: any): void {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state) return;

    const topFrame = params.callFrames?.[0];
    const pauseLocation = topFrame?.location;

    state.isPaused = true;
    state.pausedAt = pauseLocation
      ? {
          scriptId: pauseLocation.scriptId,
          lineNumber: pauseLocation.lineNumber,
          columnNumber: pauseLocation.columnNumber || 0,
          functionName: topFrame.functionName || undefined,
        }
      : undefined;

    // Map pause reason from CDP to our type
    const reasonMap: Record<string, DebuggerSessionState['pauseReason']> = {
      debugCommand: 'step',
      DOM: 'other',
      EventListener: 'other',
      XHR: 'other',
      promiseRejection: 'exception',
      exception: 'exception',
      assert: 'exception',
      CSPViolation: 'other',
      debuggerStatement: 'debuggerStatement',
      breakpoint: 'breakpoint',
      ambiguous: 'other',
      instrumentation: 'other',
      step: 'step',
    };
    state.pauseReason = reasonMap[params.reason] || 'other';

    // Handle exception info
    if (params.data && (params.reason === 'exception' || params.reason === 'promiseRejection')) {
      state.exception = {
        text: params.data.description || params.data.value || 'Unknown exception',
        objectId: params.data.objectId,
      };
    } else {
      state.exception = undefined;
    }

    // Parse call stack
    state.callStack = params.callFrames?.map((frame: any) => {
      const scriptInfo = state.scripts.get(frame.location?.scriptId);
      return {
        callFrameId: frame.callFrameId,
        functionName: frame.functionName || '(anonymous)',
        scriptId: frame.location?.scriptId || '',
        url: frame.url || scriptInfo?.url || 'unknown',
        lineNumber: frame.location?.lineNumber || 0,
        columnNumber: frame.location?.columnNumber || 0,
        scopeChain: frame.scopeChain?.map((scope: any) => ({
          type: scope.type || 'local',
          name: scope.name,
          objectId: scope.object?.objectId,
        })),
      };
    });

    console.log(
      `🛑 [BrowserService] Debugger paused at ${state.pausedAt?.functionName || 'anonymous'}:${state.pausedAt?.lineNumber} (${state.pauseReason})`
    );

    // Emit live stream annotation if we have a stream
    this.emitDebuggerAnnotation(internalSessionId, 'debugger_paused', state.pausedAt?.scriptId);
  }

  /**
   * Handle Debugger.resumed CDP event
   */
  private handleDebuggerResumed(internalSessionId: string): void {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state) return;

    const previousScriptId = state.pausedAt?.scriptId;
    state.isPaused = false;
    state.pausedAt = undefined;
    state.pauseReason = undefined;
    state.exception = undefined;
    state.callStack = undefined;

    console.log(`▶️ [BrowserService] Debugger resumed for ${internalSessionId}`);

    // Emit live stream annotation
    this.emitDebuggerAnnotation(internalSessionId, 'debugger_resumed', previousScriptId);
  }

  /**
   * Emit a debugger annotation to the live stream
   */
  private async emitDebuggerAnnotation(
    internalSessionId: string,
    action:
      | 'debugger_enabled'
      | 'debugger_paused'
      | 'debugger_resumed'
      | 'debugger_breakpoint_set'
      | 'debugger_breakpoint_removed'
      | 'debugger_step'
      | 'debugger_exception',
    scriptHintId?: string
  ): Promise<void> {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state) return;

    let targetScript: DebuggerScriptState | undefined;
    if (scriptHintId) {
      targetScript = state.scripts.get(scriptHintId);
    }
    if (!targetScript && state.pausedAt) {
      targetScript = state.scripts.get(state.pausedAt.scriptId);
    }
    if (!targetScript) {
      const iterator = state.scripts.values().next();
      targetScript = iterator.value;
    }
    if (!targetScript) {
      return;
    }

    const streamInfo = await this.ensureDebuggerFileStream(internalSessionId, targetScript);
    if (!streamInfo) {
      return;
    }

    const debugState = this.getDebuggerStateSnapshot(internalSessionId);
    if (!debugState) return;

    try {
      await this.liveStreamControllerService.annotateStreamAction({
        agentId: state.agentId,
        sessionId: state.sessionId,
        streamId: streamInfo.streamId,
        streamType: 'file',
        toolResult: {
          _meta: {
            action,
            toolReason: this.getDebuggerActionReason(action, state),
            displayName: 'Debugger',
            toolId: 'debugger',
            filePath: targetScript.assetSharedPath ?? targetScript.url ?? streamInfo.displayName,
            windowId: streamInfo.displayName,
            windowTitle: streamInfo.displayName,
            scriptId: targetScript.scriptId,
            scriptUrl: targetScript.url,
            debugState,
          },
        },
      });
    } catch (error) {
      console.warn(
        `⚠️ [BrowserService] Failed to emit debugger annotation:`,
        error instanceof Error ? error.message : error
      );
    }
  }

  /**
   * Get a human-readable reason for a debugger action
   */
  private getDebuggerActionReason(action: string, state: DebuggerSessionState): string {
    switch (action) {
      case 'debugger_enabled':
        return 'JavaScript debugging enabled';
      case 'debugger_paused':
        if (state.pausedAt) {
          const funcName = state.pausedAt.functionName || 'anonymous';
          const line = state.pausedAt.lineNumber;
          const reason = state.pauseReason || 'breakpoint';
          return `Paused at ${funcName}:${line} (${reason})`;
        }
        return 'Execution paused';
      case 'debugger_resumed':
        return 'Execution resumed';
      case 'debugger_breakpoint_set':
        return `Breakpoint set (${state.breakpoints.size} total)`;
      case 'debugger_breakpoint_removed':
        return `Breakpoint removed (${state.breakpoints.size} remaining)`;
      case 'debugger_step':
        return 'Stepped to next statement';
      case 'debugger_exception':
        return state.exception?.text || 'Exception caught';
      default:
        return action;
    }
  }

  /**
   * List all parsed scripts in the debugger session
   */
  getDebuggerScripts(internalSessionId: string): DebuggerScriptInfo[] {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state) return [];
    return Array.from(state.scripts.values());
  }

  /**
   * List all breakpoints in the debugger session
   */
  getDebuggerBreakpoints(internalSessionId: string): DebuggerBreakpointInfo[] {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state) return [];
    return Array.from(state.breakpoints.values());
  }

  /**
   * Add a breakpoint and track it in the session state
   */
  async addDebuggerBreakpoint(
    internalSessionId: string,
    options: {
      url?: string;
      urlRegex?: string;
      scriptId?: string;
      lineNumber: number;
      columnNumber?: number;
      condition?: string;
    }
  ): Promise<DebuggerBreakpointInfo | null> {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state) {
      console.warn(`⚠️ [BrowserService] No debugger session for ${internalSessionId}`);
      return null;
    }

    try {
      let result: any;

      if (options.scriptId) {
        // Set breakpoint by script ID (more precise)
        result = await state.cdpSession.send('Debugger.setBreakpoint', {
          location: {
            scriptId: options.scriptId,
            lineNumber: options.lineNumber,
            columnNumber: options.columnNumber || 0,
          },
          condition: options.condition,
        });
      } else {
        // Set breakpoint by URL (works across page reloads)
        result = await state.cdpSession.send('Debugger.setBreakpointByUrl', {
          url: options.url,
          urlRegex: options.urlRegex,
          lineNumber: options.lineNumber,
          columnNumber: options.columnNumber || 0,
          condition: options.condition,
        });
      }

      const breakpointInfo: DebuggerBreakpointInfo = {
        breakpointId: result.breakpointId,
        url: options.url || options.urlRegex || `script:${options.scriptId}`,
        lineNumber: options.lineNumber,
        columnNumber: options.columnNumber,
        condition: options.condition,
      };

      state.breakpoints.set(result.breakpointId, breakpointInfo);
      console.log(
        `🔴 [BrowserService] Breakpoint set: ${breakpointInfo.breakpointId} at line ${options.lineNumber}`
      );

      this.emitDebuggerAnnotation(internalSessionId, 'debugger_breakpoint_set');
      return breakpointInfo;
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to set breakpoint:`,
        error instanceof Error ? error.message : error
      );
      return null;
    }
  }

  /**
   * Remove a breakpoint by ID
   */
  async removeDebuggerBreakpoint(
    internalSessionId: string,
    breakpointId: string
  ): Promise<boolean> {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state) return false;

    try {
      await state.cdpSession.send('Debugger.removeBreakpoint', { breakpointId });
      state.breakpoints.delete(breakpointId);
      console.log(`⚪ [BrowserService] Breakpoint removed: ${breakpointId}`);
      this.emitDebuggerAnnotation(internalSessionId, 'debugger_breakpoint_removed');
      return true;
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to remove breakpoint:`,
        error instanceof Error ? error.message : error
      );
      return false;
    }
  }

  /**
   * Set pause on exceptions behavior
   */
  async setDebuggerPauseOnExceptions(
    internalSessionId: string,
    mode: 'none' | 'uncaught' | 'all'
  ): Promise<boolean> {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state) return false;

    try {
      await state.cdpSession.send('Debugger.setPauseOnExceptions', { state: mode });
      state.pauseOnExceptions = mode;
      console.log(`⚠️ [BrowserService] Pause on exceptions set to: ${mode}`);
      return true;
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to set pause on exceptions:`,
        error instanceof Error ? error.message : error
      );
      return false;
    }
  }

  /**
   * Resume execution (when paused)
   */
  async debuggerResume(internalSessionId: string): Promise<boolean> {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state || !state.isPaused) return false;

    try {
      await state.cdpSession.send('Debugger.resume');
      return true;
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to resume:`,
        error instanceof Error ? error.message : error
      );
      return false;
    }
  }

  /**
   * Step over (when paused)
   */
  async debuggerStepOver(internalSessionId: string): Promise<boolean> {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state || !state.isPaused) return false;

    try {
      await state.cdpSession.send('Debugger.stepOver');
      this.emitDebuggerAnnotation(internalSessionId, 'debugger_step');
      return true;
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to step over:`,
        error instanceof Error ? error.message : error
      );
      return false;
    }
  }

  /**
   * Step into (when paused)
   */
  async debuggerStepInto(internalSessionId: string): Promise<boolean> {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state || !state.isPaused) return false;

    try {
      await state.cdpSession.send('Debugger.stepInto');
      this.emitDebuggerAnnotation(internalSessionId, 'debugger_step');
      return true;
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to step into:`,
        error instanceof Error ? error.message : error
      );
      return false;
    }
  }

  /**
   * Step out (when paused)
   */
  async debuggerStepOut(internalSessionId: string): Promise<boolean> {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state || !state.isPaused) return false;

    try {
      await state.cdpSession.send('Debugger.stepOut');
      this.emitDebuggerAnnotation(internalSessionId, 'debugger_step');
      return true;
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to step out:`,
        error instanceof Error ? error.message : error
      );
      return false;
    }
  }

  /**
   * Restart execution from a call frame
   */
  async debuggerRestartFrame(internalSessionId: string, callFrameId: string): Promise<boolean> {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state || !state.isPaused) return false;

    try {
      await state.cdpSession.send('Debugger.restartFrame', { callFrameId });
      return true;
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to restart frame:`,
        error instanceof Error ? error.message : error
      );
      return false;
    }
  }

  /**
   * Evaluate expression in the context of a call frame
   */
  async debuggerEvaluate(
    internalSessionId: string,
    expression: string,
    callFrameId?: string
  ): Promise<{ result: any; exceptionDetails?: any } | null> {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state) return null;

    try {
      if (callFrameId && state.isPaused) {
        // Evaluate on specific call frame when paused
        const result = await state.cdpSession.send('Debugger.evaluateOnCallFrame', {
          callFrameId,
          expression,
          generatePreview: true,
          throwOnSideEffect: false,
        });
        return result as { result: any; exceptionDetails?: any };
      } else {
        // Evaluate in global context
        const result = await state.cdpSession.send('Runtime.evaluate', {
          expression,
          generatePreview: true,
          awaitPromise: true,
        });
        return result as { result: any; exceptionDetails?: any };
      }
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to evaluate:`,
        error instanceof Error ? error.message : error
      );
      return null;
    }
  }

  /**
   * Get script source code
   */
  async getDebuggerScriptSource(
    internalSessionId: string,
    scriptId: string
  ): Promise<{ scriptSource: string; bytecode?: string } | null> {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state) return null;

    try {
      const result = await state.cdpSession.send('Debugger.getScriptSource', { scriptId });
      return result as { scriptSource: string; bytecode?: string };
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to get script source:`,
        error instanceof Error ? error.message : error
      );
      return null;
    }
  }

  /**
   * Get variables in a scope
   */
  async getDebuggerScopeVariables(
    internalSessionId: string,
    objectId: string
  ): Promise<DebuggerVariable[]> {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state) return [];

    try {
      const result = await state.cdpSession.send('Runtime.getProperties', {
        objectId,
        ownProperties: true,
        accessorPropertiesOnly: false,
        generatePreview: true,
      });

      return (result.result || []).map((prop: any) => ({
        name: prop.name,
        value: this.formatDebuggerValue(prop.value),
        type: prop.value?.type || 'undefined',
        objectId: prop.value?.objectId,
      }));
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to get scope variables:`,
        error instanceof Error ? error.message : error
      );
      return [];
    }
  }

  /**
   * Set a variable value in the current scope
   */
  async setDebuggerVariableValue(
    internalSessionId: string,
    scopeNumber: number,
    variableName: string,
    callFrameId: string,
    newValue: { value?: any; objectId?: string; unserializableValue?: string }
  ): Promise<boolean> {
    const state = this.debuggerSessions.get(internalSessionId);
    if (!state || !state.isPaused) return false;

    try {
      await state.cdpSession.send('Debugger.setVariableValue', {
        scopeNumber,
        variableName,
        newValue,
        callFrameId,
      });
      return true;
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to set variable value:`,
        error instanceof Error ? error.message : error
      );
      return false;
    }
  }

  /**
   * Format a CDP RemoteObject value for display
   */
  private formatDebuggerValue(value: any): string {
    if (!value) return 'undefined';
    if (value.unserializableValue) return value.unserializableValue;
    if (value.type === 'undefined') return 'undefined';
    if (value.type === 'string') return JSON.stringify(value.value);
    if (value.type === 'number' || value.type === 'boolean') return String(value.value);
    if (value.type === 'symbol') return value.description || 'Symbol';
    if (value.type === 'function') return value.description || 'function';
    if (value.type === 'object') {
      if (value.subtype === 'null') return 'null';
      if (value.subtype === 'array') return value.description || 'Array';
      if (value.subtype === 'regexp') return value.description || 'RegExp';
      if (value.subtype === 'date') return value.description || 'Date';
      if (value.subtype === 'error') return value.description || 'Error';
      if (value.preview) {
        // Use preview for objects
        const entries = value.preview.properties || [];
        const props = entries.slice(0, 3).map((p: any) => `${p.name}: ${p.value}`);
        const more = entries.length > 3 ? ', ...' : '';
        return `{${props.join(', ')}${more}}`;
      }
      return value.description || value.className || 'Object';
    }
    return String(value.value ?? value.description ?? 'unknown');
  }

  // ========== End CDP Debugger Session Management ==========

  private async captureScreenshotViaCDP(
    session: BrowserSession,
    options: { fullPage?: boolean }
  ): Promise<Buffer | null> {
    try {
      const client = await this.createCDPSession(session);
      try {
        const { data } = await client.send('Page.captureScreenshot', {
          format: 'png',
          quality: undefined,
          fromSurface: true,
          captureBeyondViewport: Boolean(options.fullPage),
        });
        return Buffer.from(data, 'base64');
      } finally {
        await client.detach().catch(() => {});
      }
    } catch (error) {
      console.warn(
        '⚠️ [BrowserService] CDP screenshot capture failed:',
        error instanceof Error ? error.message : error
      );
      return null;
    }
  }

  private async captureScreenshotBuffer(
    session: BrowserSession,
    options: { fullPage?: boolean } = {}
  ): Promise<Buffer | null> {
    if (typeof session.page.isClosed === 'function' && session.page.isClosed()) {
      console.log(
        `ℹ️ [BrowserService] Page already closed for session ${session.sessionId}; skipping screenshot.`
      );
      return null;
    }

    // When sessions were launched without focus, avoid forcing the browser to front.
    if (session.startInFocus) {
      // Bring page to front to prevent Chrome from throttling rendering.
      try {
        await session.page.bringToFront();
      } catch (error) {
        console.warn('⚠️ [BrowserService] Failed to bring page to front:', error);
        // Continue anyway - might still work
      }
    }

    const screenshotTimeout =
      PlaywrightBrowserProvider.SCREENSHOT_TIMEOUT_MS > 0
        ? PlaywrightBrowserProvider.SCREENSHOT_TIMEOUT_MS
        : undefined;

    // Playwright doesn't support webp natively, use jpeg and we'll convert to webp manually
    const screenshotOptions: Parameters<Page['screenshot']>[0] = {
      fullPage: options.fullPage ?? false,
      type: 'jpeg',
      quality: 85,
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
      timeout: screenshotTimeout,
    };

    // Try Playwright standard capture first with a bounded timeout
    try {
      return await session.page.screenshot(screenshotOptions);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const timeoutNote =
        screenshotTimeout !== undefined ? ` (timeout ${screenshotTimeout}ms)` : '';
      console.warn(
        `⚠️ [BrowserService] page.screenshot failed${timeoutNote}, switching to CDP fallback:`,
        errorMessage
      );
      return await this.captureScreenshotViaCDP(session, options);
    }
  }

  private async writeScreenshot(
    session: BrowserSession,
    screenshotPath: string,
    options: { fullPage?: boolean } = {}
  ): Promise<boolean> {
    const buffer = await this.captureScreenshotBuffer(session, options);
    if (!buffer) {
      return false;
    }

    await fs.promises.mkdir(path.dirname(screenshotPath), { recursive: true });

    // Skip Sharp compression - just save the raw buffer from Playwright/CDP
    // It's already in an efficient format (JPEG by default)
    await fs.promises.writeFile(screenshotPath, buffer);

    return true;
  }

  /**
   * Set up network blocking based on allowed origins
   */
  private expandKnownAllowedOrigins(allowedOrigins: string[]): string[] {
    const normalized = allowedOrigins
      .filter((origin): origin is string => typeof origin === 'string')
      .map(origin => origin.trim())
      .filter(origin => origin.length > 0);
    const lowerOrigins = new Set(normalized.map(origin => origin.toLowerCase()));
    const hasRedditScope = Array.from(lowerOrigins).some(origin =>
      /^https:\/\/(?:\*\.)?(?:www\.)?reddit\.com\/\*/.test(origin)
    );
    if (hasRedditScope) {
      const redditDependencies = [
        'https://*.reddit.com/*',
        'https://redditstatic.com/*',
        'https://*.redditstatic.com/*',
        'https://redd.it/*',
        'https://*.redd.it/*',
        'https://redditmedia.com/*',
        'https://*.redditmedia.com/*',
      ];
      for (const dependency of redditDependencies) {
        const lowered = dependency.toLowerCase();
        if (!lowerOrigins.has(lowered)) {
          normalized.push(dependency);
          lowerOrigins.add(lowered);
        }
      }
    }
    return Array.from(new Set(normalized));
  }

  private async resolveAllowedOriginsForSession(
    options: BrowserSecurityOptions,
    fallbackProfileId?: string
  ): Promise<string[] | null> {
    if (Array.isArray(options.allowedOrigins) && options.allowedOrigins.length > 0) {
      return this.expandKnownAllowedOrigins(options.allowedOrigins);
    }

    const profileId = options.browserProfileId ?? fallbackProfileId;
    if (!profileId) {
      return null;
    }

    try {
      const profile = await this.browserProfileService.getProfile(profileId);
      if (!profile) {
        return null;
      }
      const origins = profile.settings?.securitySettings?.allowedOrigins;
      if (!origins || origins.length === 0) {
        return null;
      }
      console.log(
        `📋 [BrowserService] Using allowed origins from profile ${profileId}: ${origins.join(', ')}`
      );
      return this.expandKnownAllowedOrigins(origins);
    } catch (error) {
      console.warn(
        `⚠️ [BrowserService] Failed to resolve allowed origins for profile ${profileId}:`,
        error
      );
      return null;
    }
  }

  private async setupNetworkBlocking(
    session: BrowserSession,
    allowedOrigins: string[] | null | undefined
  ): Promise<void> {
    // Clear any previous network interception before applying new rules
    try {
      await session.context.unroute('**/*');
    } catch (error) {
      console.warn(
        `⚠️ [BrowserService] Failed to clear previous network routes for session ${session.sessionId}:`,
        error
      );
    }

    if (!allowedOrigins || allowedOrigins.length === 0) {
      session.networkBlockingEnabled = false;
      session.networkBlockingAllowedOrigins = null;
      console.log(
        `🔓 [BrowserService] Network blocking disabled for session: ${session.sessionId}`
      );
      return;
    }

    await session.context.route('**/*', route => {
      const request = route.request();
      const url = request.url();

      if (this.isDomainAllowed(url, allowedOrigins)) {
        route.continue();
      } else {
        console.warn(
          `🚫 [BrowserService] Blocked request: ${url}. Allowed origins: ${allowedOrigins.join(', ')}`
        );
        route.abort();
      }
    });

    session.networkBlockingEnabled = true;
    session.networkBlockingAllowedOrigins = [...allowedOrigins];
    console.log(
      `🔒 [BrowserService] Network blocking active for session: ${session.sessionId}. Allowed origins: ${allowedOrigins.join(', ')}`
    );
  }

  /**
   * Get existing session
   */
  getSession(sessionId: string): BrowserSession | undefined {
    return this.findSession(sessionId);
  }

  hasSession(sessionId: string): boolean {
    return Boolean(this.findSession(sessionId));
  }

  /**
   * Get the internal session ID for a session (used for debugger session management)
   */
  getInternalSessionId(sessionId: string, windowId?: string): string | undefined {
    const normalizedBrowserId = this.normalizeBrowserId(windowId);
    const session = this.findSession(sessionId, undefined, normalizedBrowserId);
    return session?.internalSessionId;
  }

  /**
   * List all active sessions
   */
  listSessions(): BrowserSession[] {
    return Array.from(this.sessions.values());
  }

  async startScreencast(
    sessionId: string,
    listener: (frame: { data: string; metadata: Record<string, any>; format: string }) => void,
    options?: {
      format?: 'jpeg' | 'png';
      quality?: number;
      everyNthFrame?: number;
      maxWidth?: number;
      maxHeight?: number;
    }
  ): Promise<() => Promise<void>> {
    const session = this.requireSession(sessionId);

    if (
      session.runtime !== 'chrome' &&
      session.runtime !== 'electron' &&
      !this.isElectronAutomationRuntime(session.runtime)
    ) {
      throw new Error(
        `Screencast is only supported for chromium or electron sessions (session: ${sessionId})`
      );
    }

    const format = options?.format ?? 'jpeg';
    const quality = format === 'jpeg' ? (options?.quality ?? 70) : undefined;
    const everyNthFrame = Math.max(1, options?.everyNthFrame ?? 3);
    const maxWidth = Math.max(360, Math.min(1920, options?.maxWidth ?? 1280));
    const maxHeight = Math.max(240, Math.min(1080, options?.maxHeight ?? 720));

    const screencastKey = session.internalSessionId;
    let screencast = this.screencastSessions.get(screencastKey);

    if (!screencast) {
      const cdpSession = await session.context.newCDPSession(session.page);

      const listeners = new Set<typeof listener>();
      const handler = async (payload: any) => {
        if (!payload) {
          return;
        }

        try {
          const frameData = payload.data;
          if (typeof frameData === 'string' && frameData.length > 0) {
            const metadata = {
              ...payload.metadata,
              timestamp: Date.now(), // Override any CDP timestamp (which is in seconds) with milliseconds
            };

            listeners.forEach(cb => {
              try {
                cb({ data: frameData, metadata, format });
              } catch (error) {
                console.warn('⚠️ [BrowserService] Screencast listener error:', error);
              }
            });
          }

          if (payload.sessionId) {
            try {
              await cdpSession.send('Page.screencastFrameAck', { sessionId: payload.sessionId });
            } catch (ackError) {
              console.warn('⚠️ [BrowserService] Failed to ACK screencast frame:', ackError);
            }
          }
        } catch (handlerError) {
          console.warn('⚠️ [BrowserService] Screencast handler failure:', handlerError);
        }
      };

      cdpSession.on('Page.screencastFrame', handler);

      try {
        const screencastParams: Record<string, unknown> = {
          format,
          everyNthFrame,
        };
        if (typeof quality === 'number') {
          screencastParams.quality = quality;
        }
        if (maxWidth) {
          screencastParams.width = maxWidth;
        }
        if (maxHeight) {
          screencastParams.height = maxHeight;
        }

        await cdpSession.send('Page.startScreencast', screencastParams as any);
      } catch (startError) {
        cdpSession.removeListener('Page.screencastFrame', handler);
        throw startError;
      }

      screencast = {
        cdpSession,
        handler,
        listeners,
        format,
        quality: quality ?? 0,
        everyNthFrame,
        maxWidth,
        maxHeight,
      };

      this.screencastSessions.set(screencastKey, screencast);
    } else {
      // Align existing screencast settings with requested options if they differ
      const desiredEveryNthFrame = everyNthFrame;
      const desiredQuality = quality ?? screencast.quality;
      const desiredMaxWidth = maxWidth;
      const desiredMaxHeight = maxHeight;

      if (
        desiredEveryNthFrame !== screencast.everyNthFrame ||
        desiredQuality !== screencast.quality ||
        desiredMaxWidth !== screencast.maxWidth ||
        desiredMaxHeight !== screencast.maxHeight
      ) {
        void this.updateScreencastSettings(sessionId, {
          everyNthFrame: desiredEveryNthFrame,
          quality: desiredQuality,
          maxWidth: desiredMaxWidth,
          maxHeight: desiredMaxHeight,
        });
      }
    }

    screencast.listeners.add(listener);

    const unsubscribe = async () => {
      const existing = this.screencastSessions.get(screencastKey);
      if (!existing) {
        return;
      }
      existing.listeners.delete(listener);
      if (existing.listeners.size === 0) {
        await this.stopScreencast(sessionId, session.agentId).catch(error =>
          console.warn(`⚠️ [BrowserService] Failed to stop screencast for ${sessionId}:`, error)
        );
      }
    };

    return unsubscribe;
  }

  async stopScreencast(sessionId: string, agentId?: string): Promise<void> {
    const screencastKey = this.resolveScreencastKey(sessionId, agentId);
    if (!screencastKey) {
      return;
    }

    const screencast = this.screencastSessions.get(screencastKey);
    if (!screencast) {
      return;
    }

    try {
      await screencast.cdpSession.send('Page.stopScreencast');
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to stop screencast for ${sessionId}:`, error);
    }

    try {
      screencast.cdpSession.removeListener('Page.screencastFrame', screencast.handler);
    } catch (removeError) {
      console.warn(
        `⚠️ [BrowserService] Failed to remove screencast listener for ${sessionId}:`,
        removeError
      );
    }

    screencast.listeners.clear();
    this.screencastSessions.delete(screencastKey);
  }

  async updateScreencastSettings(
    sessionId: string,
    options: {
      everyNthFrame?: number;
      quality?: number;
      maxWidth?: number;
      maxHeight?: number;
    }
  ): Promise<boolean> {
    const session = this.findSession(sessionId);
    if (!session) {
      console.warn(
        `⚠️ [BrowserService] Cannot update screencast settings - session not found: ${sessionId}`
      );
      return false;
    }

    // Use session.internalSessionId directly - this is the key used when registering the screencast
    const entry = this.screencastSessions.get(session.internalSessionId);
    if (!entry) {
      console.warn(
        `⚠️ [BrowserService] Cannot update screencast settings for ${sessionId} - screencast entry missing`
      );
      return false;
    }

    const nextEveryNthFrame = Math.max(1, options.everyNthFrame ?? entry.everyNthFrame ?? 3);
    const nextQuality =
      typeof options.quality === 'number'
        ? Math.min(100, Math.max(10, options.quality))
        : entry.quality;
    const nextMaxWidth =
      typeof options.maxWidth === 'number'
        ? Math.max(360, Math.min(1920, options.maxWidth))
        : entry.maxWidth;
    const nextMaxHeight =
      typeof options.maxHeight === 'number'
        ? Math.max(240, Math.min(1080, options.maxHeight))
        : entry.maxHeight;

    if (
      nextEveryNthFrame === entry.everyNthFrame &&
      nextQuality === entry.quality &&
      nextMaxWidth === entry.maxWidth &&
      nextMaxHeight === entry.maxHeight
    ) {
      return true;
    }

    try {
      try {
        await entry.cdpSession.send('Page.stopScreencast');
      } catch (stopError) {
        console.warn(
          `⚠️ [BrowserService] Failed to stop screencast before updating settings for ${sessionId}:`,
          stopError
        );
      }

      entry.cdpSession.removeListener('Page.screencastFrame', entry.handler);
      entry.cdpSession.on('Page.screencastFrame', entry.handler);

      const startParams: Record<string, unknown> = {
        format: entry.format,
        everyNthFrame: nextEveryNthFrame,
      };
      if (entry.format === 'jpeg') {
        startParams.quality = nextQuality;
      }
      if (nextMaxWidth) {
        startParams.width = nextMaxWidth;
      }
      if (nextMaxHeight) {
        startParams.height = nextMaxHeight;
      }

      await entry.cdpSession.send('Page.startScreencast', startParams as any);

      entry.everyNthFrame = nextEveryNthFrame;
      entry.quality = nextQuality;
      entry.maxWidth = nextMaxWidth;
      entry.maxHeight = nextMaxHeight;

      console.log(
        `🔄 [BrowserService] Updated screencast settings for ${sessionId}: everyNthFrame=${nextEveryNthFrame}, quality=${nextQuality}, width=${nextMaxWidth}, height=${nextMaxHeight}`
      );

      return true;
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to restart screencast with updated settings for ${sessionId}:`,
        error
      );
      return false;
    }
  }

  /**
   * Check if a browser session has a live backend (browser process still running)
   * Similar to terminal service's hasLiveSession
   */
  private hasLiveBrowserSession(session: BrowserSession): boolean {
    if (!session.browserPid) {
      // No PID tracked, assume it's not live
      return false;
    }

    try {
      // Check if process exists by sending signal 0 (doesn't actually send a signal)
      // This will throw if the process doesn't exist
      process.kill(session.browserPid, 0);
      return true;
    } catch (error: any) {
      // ESRCH means process doesn't exist
      // EPERM means process exists but we don't have permission (still alive)
      if (error.code === 'EPERM') {
        return true;
      }
      return false;
    }
  }

  /**
   * Find running browser processes and their PIDs for profile-associated sessions
   */
  private async findRunningBrowserProcessesForProfile(): Promise<Map<string, number>> {
    const processBySessionPath = new Map<string, number>();

    if (process.platform !== 'darwin' && process.platform !== 'linux') {
      return processBySessionPath;
    }

    try {
      const storageManager = this.storageManager as FileStorageManager;
      const userDataRoot = storageManager.userDataPath;
      if (!userDataRoot) {
        return processBySessionPath;
      }

      const { stdout } = await execAsync('ps -axo pid=,command=');
      const lines = stdout
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);

      for (const line of lines) {
        const firstSpace = line.indexOf(' ');
        if (firstSpace <= 0) continue;

        const pidStr = line.substring(0, firstSpace).trim();
        const command = line.substring(firstSpace + 1).trim();

        // Look for Chrome processes with user-data-dir in our sessions
        if (command.includes('Google Chrome') && command.includes('user-data-dir=')) {
          const match = command.match(/user-data-dir=([^\s]+)/);
          if (match) {
            const userDataDir = match[1];
            // Extract session ID from path like .../agents/{agent}/sessions/{sessionId}/browser/profile
            // or .../sessions/{sessionId}/browser/profile
            const sessionMatch = userDataDir.match(/\/sessions\/([^\/]+)/);
            if (sessionMatch) {
              const sessionId = sessionMatch[1]; // Just the session ID
              const pid = parseInt(pidStr, 10);
              if (!isNaN(pid)) {
                processBySessionPath.set(sessionId, pid);
              }
            }
          }
        }
      }
    } catch (error) {
      console.warn('⚠️ [BrowserService] Failed to scan for running browser processes:', error);
    }

    return processBySessionPath;
  }

  /**
   * Get sessions for a specific profile
   */
  async getSessionsForProfile(profileId: string): Promise<any[]> {
    const history = this.getProfileHistoryMap(profileId);

    // Scan for running browser processes (including orphaned ones)
    const runningProcesses = await this.findRunningBrowserProcessesForProfile();

    // Ensure current active sessions are represented in history
    for (const session of this.sessions.values()) {
      if (session.browserProfileId !== profileId) {
        continue;
      }

      let record = history.get(session.sessionId);
      if (!record) {
        record = this.createProfileSessionRecord(session);
        history.set(session.sessionId, record);
      } else {
        record.status = 'active';
        record.endTime = undefined;
        try {
          record.lastUrl = session.page.url();
        } catch {
          // ignore URL read errors
        }
      }
    }

    const results: any[] = [];
    for (const record of Array.from(history.values())) {
      const activeSession = this.findSession(record.sessionId, record.agentId);
      let isActive = false;
      let currentUrl = record.lastUrl || 'about:blank';
      let currentTitle = record.lastTitle || '';

      if (activeSession) {
        // Check if the browser process is actually still running
        isActive = this.hasLiveBrowserSession(activeSession);

        if (isActive) {
          try {
            currentUrl = activeSession.page.url();
            record.lastUrl = currentUrl;
            currentTitle = (await activeSession.page.title())?.trim?.() || currentTitle;
            record.lastTitle = currentTitle || undefined;
          } catch {
            // Page might be closed even if process is running
            isActive = false;
          }
        }
      } else {
        // Session not in memory, but check if browser process is still running
        // by looking up the session ID in our running processes map
        const pid = runningProcesses.get(record.sessionId);
        if (pid) {
          // Process is running - check if it's actually alive
          try {
            process.kill(pid, 0);
            isActive = true;
          } catch {
            // Process not running
          }
        }
      }

      if (isActive) {
        // Mark as active if process is running
        record.status = 'active';
        record.endTime = undefined;
      } else if (record.status === 'active' && !record.endTime) {
        // Session was active but process is no longer running; mark as completed
        record.status = 'ended';
        record.endTime = record.endTime || new Date().toISOString();
      }

      const durationMs = record.endTime
        ? new Date(record.endTime).getTime() - new Date(record.startTime).getTime()
        : undefined;
      const sessionBrowserId = activeSession?.windowId ?? record.windowId;
      if (sessionBrowserId) {
        const normalizedBrowserId = this.normalizeBrowserId(sessionBrowserId);
        record.windowId = normalizedBrowserId;
        record.streamId = deriveStreamIdFromWindow(
          record.sessionId,
          normalizedBrowserId,
          normalizedBrowserId
        );
      }

      results.push({
        sessionId: record.sessionId,
        agentId: record.agentId,
        browserProfileId: record.profileId,
        createdAt: record.startTime,
        endedAt: record.endTime,
        currentUrl,
        currentTitle: currentTitle || undefined,
        networkRequests: 'captured_via_tracing',
        consoleLogs: activeSession ? activeSession.consoleLogs.length : undefined,
        isActive,
        status: record.status,
        runtime: record.runtime,
        durationMs,
        recordingPath: record.recordingPath,
        thumbnailPath: record.thumbnailPath,
        streamId: record.streamId,
      });
    }

    // Sort newest first
    results.sort((a, b) => {
      const timeA = new Date(a.createdAt).getTime();
      const timeB = new Date(b.createdAt).getTime();
      return timeB - timeA;
    });

    return results;
  }

  /**
   * Close a specific session and return the recording path if available
   */
  async closeSession(
    sessionId: string,
    agentId?: string,
    windowId?: string
  ): Promise<{ recordingPath?: string; thumbnailPath?: string }> {
    const session = this.findSession(sessionId, agentId, windowId);
    if (!session) {
      console.warn(`⚠️ [BrowserService] Session not found: ${sessionId}`);
      return {};
    }

    try {
      await this.stopScreencast(sessionId, session.agentId).catch(error => {
        console.warn(
          `⚠️ [BrowserService] Failed to stop screencast during close for ${sessionId}:`,
          error
        );
      });

      await this.finalizeProfileSession(session, undefined, undefined);

      // Save final trace data before closing context
      await this.saveTraceData(sessionId);

      this.teardownNetworkLogging(session);

      if (session.electronApp) {
        this.teardownElectronLogging(session);
        await session.electronApp.close();
      } else if (session.browser) {
        await session.browser.close();
      } else {
        await session.context.close();
      }

      // Aggressively ensure Chrome is dead if we launched it
      if (session.runtime === 'chrome' && session.browserPid) {
        try {
          process.kill(session.browserPid, 'SIGTERM');
          // Wait briefly then force kill
          setTimeout(() => {
            try {
              process.kill(session.browserPid!, 0);
              console.warn(
                `⚠️ [BrowserService] Chrome process ${session.browserPid} still alive after close, sending SIGKILL`
              );
              process.kill(session.browserPid!, 'SIGKILL');
            } catch {
              // Process gone
            }
          }, 2000);
        } catch {
          // Process likely gone
        }
      }

      await this.ensureChromeTerminated(session);

      this.unregisterSessionInstance(session);
      if (session.agentId) {
        this.refreshAgentActiveSession(session.agentId);
      }
      if (session.browserProfileId) {
        const profileId = session.browserProfileId;
        const hasRemainingSession = Array.from(this.sessions.values()).some(
          active => active.browserProfileId === profileId
        );
        if (!hasRemainingSession) {
          try {
            await this.browserProfileService.markProfileAsInactive(profileId);
          } catch (profileError) {
            console.warn(
              `⚠️ [BrowserService] Failed to mark profile ${profileId} inactive:`,
              profileError
            );
          }
        }
      }

      console.log(`🔄 [BrowserService] Closed session: ${sessionId}`);
      return {};
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Error closing session ${sessionId}: ${error}`);
      return {};
    } finally {
      this.releaseDebuggingPort(session.internalSessionId);
    }
  }

  /**
   * Close all sessions
   */
  async closeAllSessions(): Promise<void> {
    const activeSessions = Array.from(this.sessions.values());
    await Promise.all(
      activeSessions.map(session =>
        this.closeSession(session.sessionId, session.agentId, session.windowId)
      )
    );

    // Reset port counter
    PlaywrightBrowserProvider.activeDebuggingPorts.clear();
    this.sessionPorts.clear();
    PlaywrightBrowserProvider.nextAvailablePort = PlaywrightBrowserProvider.REMOTE_DEBUG_PORT;
    this.agentActiveSessions.clear();
    console.log(`🔄 [BrowserService] All sessions closed, port counter reset`);

    // Ensure any orphaned browser processes are fully terminated
    try {
      const [chromiumKilled, electronKilled] = await Promise.all([
        this.terminateOrphanChromiumProcesses(),
        this.terminateOrphanElectronProcesses(),
      ]);

      if (chromiumKilled + electronKilled > 0) {
        console.log(
          `🧹 [BrowserService] Force terminated ${chromiumKilled} chromium and ${electronKilled} electron orphan processes after session cleanup`
        );
      }
    } catch (cleanupError) {
      console.warn(
        `⚠️ [BrowserService] Failed to terminate orphaned browser processes after closeAllSessions:`,
        cleanupError
      );
    }
  }

  private async terminateOrphanChromiumProcesses(): Promise<number> {
    if (process.platform === 'win32') {
      return 0;
    }

    const storageManager = this.storageManager as FileStorageManager;
    const userDataRoot = storageManager.userDataPath;
    if (!userDataRoot) {
      return 0;
    }

    try {
      const { stdout } = await execAsync('ps -axo pid=,command=');
      const lines = stdout
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);

      let killed = 0;
      for (const line of lines) {
        const firstSpace = line.indexOf(' ');
        if (firstSpace <= 0) {
          continue;
        }

        const pidStr = line.slice(0, firstSpace).trim();
        const pid = Number(pidStr);
        if (!Number.isFinite(pid) || pid <= 0 || pid === process.pid) {
          continue;
        }

        const command = line.slice(firstSpace + 1);
        if (!command.includes('--user-data-dir=')) {
          continue;
        }

        const dirMatch = command.match(/--user-data-dir=(\"[^\"]+\"|\S+)/);
        if (!dirMatch) {
          continue;
        }

        let profilePath = dirMatch[1];
        if (profilePath.startsWith('"') && profilePath.endsWith('"')) {
          profilePath = profilePath.slice(1, -1);
        }

        if (!this.isPathWithin(profilePath, userDataRoot)) {
          continue;
        }

        const isTracked = Array.from(this.sessions.values()).some(session => {
          if (session.runtime !== 'chrome') {
            return false;
          }

          try {
            const sessionProfile = path.join(
              this.getSessionFolderPath(session.sessionId, session.agentId, session.windowId),
              'profile'
            );
            return this.isPathWithin(profilePath, sessionProfile);
          } catch {
            return false;
          }
        });

        if (isTracked) {
          continue;
        }

        try {
          process.kill(pid, 'SIGKILL');
          killed++;
          console.log(`🛑 [BrowserService] Force killed orphan Chromium process PID ${pid}`);
        } catch (error) {
          console.warn(
            `⚠️ [BrowserService] Failed to kill orphan Chromium process PID ${pid}:`,
            error
          );
        }
      }

      return killed;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Unable to enumerate Chromium processes:`, error);
      return 0;
    }
  }

  private async terminateOrphanElectronProcesses(): Promise<number> {
    if (process.platform === 'win32') {
      return 0;
    }

    const storageManager = this.storageManager as FileStorageManager;
    const userDataRoot = storageManager.userDataPath;
    if (!userDataRoot) {
      return 0;
    }

    try {
      const { stdout } = await execAsync('ps -axo pid=,command=');
      const lines = stdout
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);

      let killed = 0;
      for (const line of lines) {
        const firstSpace = line.indexOf(' ');
        if (firstSpace <= 0) {
          continue;
        }

        const pidStr = line.slice(0, firstSpace).trim();
        const pid = Number(pidStr);
        if (!Number.isFinite(pid) || pid <= 0 || pid === process.pid) {
          continue;
        }

        const command = line.slice(firstSpace + 1);
        if (!command.includes('electron-runner/main.js')) {
          continue;
        }

        if (!this.commandIncludesPath(command, userDataRoot)) {
          continue;
        }

        const isTracked = Array.from(this.sessions.values()).some(session => {
          if (session.runtime !== 'electron') {
            return false;
          }

          try {
            const sessionFolder = this.getSessionFolderPath(
              session.sessionId,
              session.agentId,
              session.windowId
            );
            return this.commandIncludesPath(command, sessionFolder);
          } catch {
            return false;
          }
        });

        if (isTracked) {
          continue;
        }

        try {
          process.kill(pid, 'SIGKILL');
          killed++;
          console.log(`🛑 [BrowserService] Force killed orphan Electron process PID ${pid}`);
        } catch (error) {
          console.warn(
            `⚠️ [BrowserService] Failed to kill orphan Electron process PID ${pid}:`,
            error
          );
        }
      }

      return killed;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Unable to enumerate Electron processes:`, error);
      return 0;
    }
  }

  private commandIncludesPath(command: string, rawPath: string): boolean {
    if (!command || !rawPath) {
      return false;
    }

    const normalizedCommand = command.replace(/\\/g, '/');
    const normalizedPath = rawPath.replace(/\\/g, '/');

    if (normalizedCommand.includes(normalizedPath)) {
      return true;
    }

    const escapedSpaces = normalizedPath.replace(/ /g, '\\ ');
    if (normalizedCommand.includes(escapedSpaces)) {
      return true;
    }

    if (normalizedCommand.includes(`"${normalizedPath}"`)) {
      return true;
    }

    if (normalizedCommand.includes(`"${escapedSpaces}"`)) {
      return true;
    }

    return false;
  }

  private isPathWithin(targetPath: string, rootPath: string): boolean {
    if (!targetPath || !rootPath) {
      return false;
    }

    try {
      const normalizedTarget = path.resolve(targetPath);
      const normalizedRoot = path.resolve(rootPath);

      if (normalizedTarget === normalizedRoot) {
        return true;
      }

      return normalizedTarget.startsWith(`${normalizedRoot}${path.sep}`);
    } catch {
      return false;
    }
  }

  /**
   * Extract high-level page overview for analysis
   */
  async extractPageOverview(sessionId: string): Promise<any> {
    const session = this.requireSession(sessionId);

    try {
      const page = session.page;

      // Basic page information
      const title = await page.title();
      const url = page.url();
      const viewport = page.viewportSize();

      // Extract clean page text (innerText excludes scripts/styles automatically)
      const pageText = await page
        .locator('body')
        .innerText()
        .catch(() => '');

      // Get recent network activity
      const recentRequests = [
        {
          note: 'Network requests captured via Playwright tracing',
          location: 'See trace files in session folder',
        },
      ];

      // Get recent console activity
      const recentConsole = session.consoleLogs.slice(-10).map(log => ({
        type: log.type,
        text: log.text.substring(0, 200),
        timestamp: new Date(log.timestamp).toISOString(),
      }));

      return {
        page: {
          title,
          url,
          viewport,
        },
        pageText: pageText,
        activity: {
          networkRequests: recentRequests,
          consoleLogs: recentConsole,
        },
        stats: {
          totalNetworkRequests: 'captured_via_tracing',
          totalConsoleLogs: session.consoleLogs.length,
          extractedAt: new Date().toISOString(),
        },
      };
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to extract page overview: ${error}`);
      throw error;
    }
  }

  /**
   * Save basic page metadata including screenshot
   */
  private async saveBasicPageMetadata(
    session: BrowserSession,
    sessionPath: string,
    url: string
  ): Promise<void> {
    try {
      const title = await session.page.title();
      const currentUrl = session.page.url();

      // Capture a fresh screenshot for metadata since desktop live streams own visuals now
      let screenshotFilename: string | undefined;
      const screenshotBuffer = await this.captureScreenshotBuffer(session);
      if (screenshotBuffer) {
        const screenshotPath = path.join(sessionPath, 'screenshot.jpeg');
        await fs.promises.writeFile(screenshotPath, screenshotBuffer);
        screenshotFilename = path.basename(screenshotPath);
      }

      await this.savePageHtmlSnapshot(session, path.join(sessionPath, 'index.html'));

      const metadata = {
        originalUrl: url,
        finalUrl: currentUrl,
        title,
        captureTime: new Date().toISOString(),
        sessionId: session.sessionId,
        agentId: session.agentId,
        browserProfileId: session.browserProfileId,
        runtime: session.runtime,
        networkRequestsCount: 'captured_via_tracing',
        consoleLogsCount: session.consoleLogs.length,
        screenshot: screenshotFilename,
      };

      await fs.promises.writeFile(
        path.join(sessionPath, 'page-metadata.json'),
        JSON.stringify(metadata, null, 2),
        'utf-8'
      );
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to save metadata:`, error);
    }
  }

  /**
   * Capture screenshot for a session.
   * Tries to get the latest live stream frame first, falls back to direct page screenshot.
   * If targetPath is provided, copies the screenshot to that location.
   * Returns the path to the screenshot or null if capture failed.
   */
  async captureScreenshot(sessionId: string, targetPath?: string): Promise<string | null> {
    const session = this.requireSession(sessionId);

    try {
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.windowId);
      const screenshotsDir = targetPath ?? path.join(sessionPath, 'screenshots');
      await fs.promises.mkdir(screenshotsDir, { recursive: true });

      const filename = `screenshot-${Date.now()}.jpg`;
      const screenshotPath = path.join(screenshotsDir, filename);

      const success = await this.writeScreenshot(session, screenshotPath);
      if (success) {
        return screenshotPath;
      }

      return null;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to capture screenshot for ${sessionId}:`, error);
      return null;
    }
  }

  /**
   * Click at specific coordinates
   */
  async clickAtCoordinates(
    sessionId: string,
    x: number,
    y: number,
    options?: {
      implicitWaitMs?: number;
      clickType?: 'left' | 'right' | 'double';
    }
  ): Promise<any> {
    const session = this.requireSession(sessionId);
    const performClick = async (activeSession: BrowserSession): Promise<any> => {
      activeSession.lastActivity = Date.now();
      await this.syncToTrulyActivePage(activeSession);

      console.log(
        `🖱️ [BrowserService] Clicking at coordinates (${x}, ${y}) with human-like movement`
      );

      const implicitWaitMs = Math.max(
        0,
        Math.min(typeof options?.implicitWaitMs === 'number' ? options.implicitWaitMs : 200, 1000)
      );

      // Track pages before clicking to detect new tab creation
      const pagesBefore = activeSession.context.pages();
      const pagesCountBefore = pagesBefore.length;

      // Simulate human-like mouse movement with jitter
      const jitterRadius = 3; // Small jitter radius for realism
      const steps = 3 + Math.floor(Math.random() * 3); // 3-5 movement steps

      // Get current mouse position (or use a random starting point near target)
      const startX = x + (Math.random() - 0.5) * 20; // Start within 20px of target
      const startY = y + (Math.random() - 0.5) * 20;

      // Move to starting position
      await activeSession.page.mouse.move(startX, startY);

      // Create jittery path to target
      for (let i = 0; i < steps; i++) {
        const progress = (i + 1) / steps;
        const currentX = startX + (x - startX) * progress + (Math.random() - 0.5) * jitterRadius;
        const currentY = startY + (y - startY) * progress + (Math.random() - 0.5) * jitterRadius;

        await activeSession.page.mouse.move(currentX, currentY);
        await activeSession.page.waitForTimeout(20 + Math.random() * 60); // quicker but still human-like
      }

      const clickType = options?.clickType ?? 'left';
      const button = clickType === 'right' ? 'right' : 'left';
      const clickCount = clickType === 'double' ? 2 : 1;

      // Final precise move to target and click
      await activeSession.page.mouse.move(x, y);
      await activeSession.page.waitForTimeout(40 + Math.random() * 80); // Brief pause before click
      await activeSession.page.mouse.click(x, y, { button, clickCount });

      // Wait for potential page changes
      await activeSession.page.waitForTimeout(Math.max(implicitWaitMs, 120));

      // Check if new tabs were opened and switch to the most recently opened one
      const pagesAfter = activeSession.context.pages();
      const pagesCountAfter = pagesAfter.length;

      if (pagesCountAfter > pagesCountBefore) {
        // New tab(s) were opened, switch to the newest one
        const newPage = pagesAfter[pagesCountAfter - 1];
        console.log(`🔄 [BrowserService] Click opened new tab, switching to it (${newPage.url()})`);

        // Update session to use the new page
        activeSession.page = newPage;
        if (activeSession.startInFocus) {
          await newPage.bringToFront();
        }

        // Set up event listeners for the new page
        this.setupPageEventListeners(newPage, activeSession);

        // Wait for the new page to be ready
        await newPage.waitForTimeout(Math.max(implicitWaitMs, 250));
      }

      // Screenshot capture is now handled by ToolExecutionStreamingInterceptor via WindowRecordingService

      return {
        success: true,
        action: 'click',
        coordinates: { x, y },
        currentUrl: activeSession.page.url(),
        newTabOpened: pagesCountAfter > pagesCountBefore,
        totalTabs: pagesCountAfter,
      };
    };

    try {
      return await performClick(session);
    } catch (error) {
      if (this.isClosedContextError(error)) {
        const recoveredSession = await this.recoverSessionAfterClosedContext(
          session,
          'clickAtCoordinates'
        );
        if (recoveredSession) {
          return performClick(recoveredSession);
        }
      }
      console.error(`❌ [BrowserService] Click at coordinates failed: ${error}`);
      throw error;
    }
  }

  /**
   * Move pointer without clicking
   */
  async movePointer(sessionId: string, x: number, y: number): Promise<void> {
    const session = this.requireSession(sessionId);
    session.lastActivity = Date.now();

    try {
      await this.syncToTrulyActivePage(session);
      await session.page.mouse.move(x, y);
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to move pointer to (${x}, ${y}) for ${sessionId}:`,
        error
      );
      throw error;
    }
  }

  /**
   * Enhanced typing with support for special keys
   */
  async typeWithSpecialKeys(
    sessionId: string,
    text: string,
    options: {
      pressEnter?: boolean;
      specialKeys?: string[];
      clearBehavior?: 'none' | 'selectAllDelete';
      abortSignal?: AbortSignal;
    } = {}
  ): Promise<any> {
    const session = this.requireSession(sessionId);
    const throwIfAbortRequested = () => {
      const abortSignal = options.abortSignal;
      if (!abortSignal?.aborted) {
        return;
      }
      throw abortSignal.reason instanceof Error
        ? abortSignal.reason
        : new Error('Browser typing cancelled');
    };
    const performTyping = async (activeSession: BrowserSession): Promise<any> => {
      throwIfAbortRequested();
      activeSession.lastActivity = Date.now();

      // Sync to truly active page before typing
      await this.syncToTrulyActivePage(activeSession);
      throwIfAbortRequested();

      const { pressEnter = false, specialKeys = [], clearBehavior = 'none' } = options;
      let typingMethod = 'playwright-keyboard-type';
      let cdpSession: CDPSession | null = null;

      try {
        cdpSession = await this.createCDPSession(activeSession);
      } catch {
        cdpSession = null;
      }

      if (cdpSession) {
        const activeCdpSession = cdpSession;
        try {
          await CdpBrowserAutomationService.runCdpTypingSequence({
            text,
            clearBeforeType: clearBehavior === 'selectAllDelete',
            pressEnter,
            specialKeys,
            throwIfCancelled: throwIfAbortRequested,
            processEscapeSequences: value => this.processEscapeSequences(value),
            dispatchKeyEvent: async params => {
              throwIfAbortRequested();
              await activeCdpSession.send('Input.dispatchKeyEvent', params);
            },
            dispatchText: async textChunk => {
              if (!textChunk) {
                return;
              }
              throwIfAbortRequested();
              await activeCdpSession.send('Input.insertText', { text: textChunk });
            },
          });
          typingMethod = 'playwright-cdp-dispatch';
        } catch (cdpTypingError) {
          console.warn(
            `⚠️ [BrowserService] Playwright CDP typing failed; falling back to keyboard events: ${cdpTypingError}`
          );
        } finally {
          await activeCdpSession.detach().catch(() => undefined);
        }
      }

      if (typingMethod !== 'playwright-cdp-dispatch') {
        const segments = CdpBrowserAutomationService.parseTypingSegments(text, {
          normalizeChord: token => CdpBrowserAutomationService.normalizeChordForPlaywright(token),
        });
        const resolvedDelay = Number(process.env.AGLIT_BROWSER_TYPING_DELAY_MS);
        const typingDelay =
          Number.isFinite(resolvedDelay) && resolvedDelay >= 0 ? resolvedDelay : 0;

        if (clearBehavior === 'selectAllDelete') {
          const selectAllChord = process.platform === 'darwin' ? 'Meta+A' : 'Control+A';
          throwIfAbortRequested();
          await activeSession.page.keyboard.press(selectAllChord, { delay: typingDelay });
          await activeSession.page.waitForTimeout(Math.max(typingDelay, 40));
          throwIfAbortRequested();
          await activeSession.page.keyboard.press('Backspace', { delay: typingDelay });
          await activeSession.page.waitForTimeout(Math.max(typingDelay, 40));
        }

        await CdpBrowserAutomationService.runBufferedTypingSequence({
          segments,
          maxTextChunkLength: 1,
          throwIfCancelled: throwIfAbortRequested,
          processEscapeSequences: value => this.processEscapeSequences(value),
          pressEnter,
          specialKeys,
          onTypeTextChunk: async textChunk => {
            // Use real key events instead of insertText so spreadsheet/grid apps receive keydown/keyup.
            throwIfAbortRequested();
            await activeSession.page.keyboard.type(textChunk, { delay: typingDelay });
          },
          onPressKey: async key => {
            throwIfAbortRequested();
            await activeSession.page.keyboard.press(key, { delay: typingDelay });
          },
        });
      }

      return {
        success: true,
        action: 'type',
        text,
        typingMethod,
        specialKeys: pressEnter ? ['Enter', ...specialKeys] : specialKeys,
        currentUrl: activeSession.page.url(),
      };
    };

    try {
      return await performTyping(session);
    } catch (error) {
      if (this.isClosedContextError(error)) {
        const recoveredSession = await this.recoverSessionAfterClosedContext(
          session,
          'typeWithSpecialKeys'
        );
        if (recoveredSession) {
          return performTyping(recoveredSession);
        }
      }
      console.error(`❌ [BrowserService] Enhanced typing failed: ${error}`);
      throw error;
    }
  }

  async scrollBy(sessionId: string, deltas: { deltaX?: number; deltaY?: number }): Promise<void> {
    const session = this.requireSession(sessionId);

    const deltaX = typeof deltas.deltaX === 'number' ? deltas.deltaX : 0;
    const deltaY = typeof deltas.deltaY === 'number' ? deltas.deltaY : 0;

    if (!deltaX && !deltaY) {
      return;
    }

    try {
      await this.syncToTrulyActivePage(session);
      await session.page.mouse.wheel(deltaX, deltaY);
    } catch (error) {
      console.error(`❌ [BrowserService] Scroll failed:`, error);
      throw error;
    }
  }

  /**
   * Real-time mouse down event for drag operations
   */
  async mouseDown(
    sessionId: string,
    _x: number,
    _y: number,
    button: 'left' | 'right' | 'middle' = 'left'
  ): Promise<void> {
    const session = this.requireSession(sessionId);

    try {
      await this.syncToTrulyActivePage(session);
      await session.page.mouse.down({ button });
    } catch (error) {
      console.error(`❌ [BrowserService] Mouse down failed:`, error);
      throw error;
    }
  }

  /**
   * Real-time mouse move event for hover and drag
   */
  async mouseMove(sessionId: string, x: number, y: number): Promise<void> {
    const session = this.requireSession(sessionId);

    try {
      await this.syncToTrulyActivePage(session);
      await session.page.mouse.move(x, y);
    } catch (error) {
      console.error(`❌ [BrowserService] Mouse move failed:`, error);
      throw error;
    }
  }

  /**
   * Real-time mouse up event for drag end
   */
  async mouseUp(
    sessionId: string,
    _x: number,
    _y: number,
    button: 'left' | 'right' | 'middle' = 'left'
  ): Promise<void> {
    const session = this.requireSession(sessionId);

    try {
      await this.syncToTrulyActivePage(session);
      await session.page.mouse.up({ button });
    } catch (error) {
      console.error(`❌ [BrowserService] Mouse up failed:`, error);
      throw error;
    }
  }

  /**
   * Real-time wheel event for smooth scrolling
   */
  async mouseWheel(sessionId: string, deltaX: number, deltaY: number): Promise<void> {
    const session = this.requireSession(sessionId);

    try {
      await this.syncToTrulyActivePage(session);
      await session.page.mouse.wheel(deltaX, deltaY);
    } catch (error) {
      console.error(`❌ [BrowserService] Mouse wheel failed:`, error);
      throw error;
    }
  }

  /**
   * Get session statistics
   */
  getSessionStats(sessionId: string): any {
    const session = this.findSession(sessionId);
    if (!session) {
      return null;
    }

    const preferredUrl = this.resolveDisplayUrl(session) ?? safePageUrl(session.page);

    return {
      sessionId: session.sessionId,
      agentId: session.agentId,
      browserProfileId: session.browserProfileId,
      createdAt: session.createdAt,
      networkRequests: 'captured_via_tracing',
      consoleLogs: session.consoleLogs.length,
      currentUrl: preferredUrl ?? session.page.url(),
    };
  }

  private resolveDisplayUrl(session: BrowserSession): string | undefined {
    const primaryUrl = safePageUrl(session.page);
    if (primaryUrl && !isDevtoolsLikeUrl(primaryUrl)) {
      return primaryUrl;
    }

    try {
      const pages = session.context.pages();
      for (const page of pages) {
        if (page === session.page) {
          continue;
        }
        const candidateUrl = safePageUrl(page);
        if (candidateUrl && !isDevtoolsLikeUrl(candidateUrl)) {
          session.page = page;
          return candidateUrl;
        }
      }
    } catch {
      // Ignore errors while probing alternate pages
    }

    return undefined;
  }

  async ensureDeveloperConsoleVisible(
    sessionId: string,
    options?: { agentId?: string; force?: boolean; waitMs?: number }
  ): Promise<void> {
    const session = this.requireSession(sessionId, options?.agentId);

    if (!options?.force && session.devtoolsShown) {
      return;
    }

    try {
      if (session.runtime === 'electron') {
        // Temporarily disabled: await this.ensureElectronDevtoolsVisible(session, {
        //   waitMs: options?.waitMs,
        // });
        session.devtoolsShown = true;
        return;
      }

      await this.syncToTrulyActivePage(session).catch(() => undefined);
      if (session.startInFocus) {
        try {
          await session.page.bringToFront();
        } catch {
          // Bringing to front is best-effort; continue even if it fails (e.g., headless contexts)
        }
      }

      const shortcut = process.platform === 'darwin' ? 'Meta+Alt+I' : 'Control+Shift+I';
      await session.page.keyboard.press(shortcut, { delay: 50 });

      const waitMs =
        typeof options?.waitMs === 'number' && Number.isFinite(options.waitMs)
          ? Math.max(0, options.waitMs)
          : 350;
      if (waitMs > 0) {
        await session.page.waitForTimeout(waitMs);
      }

      session.devtoolsShown = true;

      try {
        const client = await session.page.context().newCDPSession(session.page);
        await client.send('Runtime.evaluate', {
          expression: `
            if (window.InspectorFrontendHost && typeof window.UI !== 'undefined') {
              try {
                const host = window.InspectorFrontendHost;
                if (host.setDockSide) {
                  host.setDockSide('undocked', true);
                } else if (host.requestSetDockSide) {
                  host.requestSetDockSide('undocked');
                }
                const panels = window.UI?.inspectorView?.panel('console');
                if (panels && window.UI.inspectorView) {
                  window.UI.inspectorView.showPanel('console');
                }
              } catch (e) {
                console.error('DevTools undock error', e);
              }
            }
          `,
          includeCommandLineAPI: true,
          contextId: undefined,
        });
        await client.detach().catch(() => undefined);
      } catch (error) {
        console.warn(
          `⚠️ [BrowserService] Unable to finalize DevTools undock for session ${sessionId}:`,
          error
        );
      }
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to open developer console for ${sessionId}:`, error);
      if (options?.force) {
        session.devtoolsShown = false;
      }
    }
  }

  async getConsoleLogSnapshot(
    sessionId: string,
    options?: {
      agentId?: string;
      page?: number;
      pageSize?: number;
      levels?: string[];
      search?: string | null;
      includeArguments?: boolean;
    }
  ): Promise<BrowserConsoleLogSnapshot> {
    const session = this.requireSession(sessionId, options?.agentId);

    const logsWithIndex = Array.isArray(session.consoleLogs)
      ? session.consoleLogs.map((entry, index) => ({ entry, index }))
      : [];

    const countsByLevel = logsWithIndex.reduce<Record<string, number>>((acc, item) => {
      const key = (item.entry.type || 'log').toLowerCase();
      acc[key] = (acc[key] ?? 0) + 1;
      return acc;
    }, {});

    const requestedLevels = Array.isArray(options?.levels)
      ? options!.levels
          .map(level => level?.toString().trim())
          .filter(level => level)
          .map(level => level!.toLowerCase())
      : [];
    const levelFilter =
      requestedLevels.length > 0 ? new Set<string>(requestedLevels.map(level => level)) : null;

    const searchQuery =
      typeof options?.search === 'string' ? options.search.trim().toLowerCase() : '';

    let filtered = logsWithIndex;

    if (levelFilter) {
      filtered = filtered.filter(item => levelFilter.has((item.entry.type || 'log').toLowerCase()));
    }

    if (searchQuery) {
      filtered = filtered.filter(item => {
        const message = item.entry.text ?? '';
        if (message.toLowerCase().includes(searchQuery)) {
          return true;
        }
        if (item.entry.location && item.entry.location.toLowerCase().includes(searchQuery)) {
          return true;
        }
        if (Array.isArray(item.entry.args) && item.entry.args.length > 0) {
          return item.entry.args.some(arg =>
            this.formatConsoleArgument(arg).toLowerCase().includes(searchQuery)
          );
        }
        return false;
      });
    }

    const sorted = filtered
      .slice()
      .sort((a, b) => (b.entry.timestamp || 0) - (a.entry.timestamp || 0));

    const pageSize = Math.min(Math.max(options?.pageSize ?? 25, 5), 200);
    const total = sorted.length;
    const totalPages = total === 0 ? 1 : Math.max(1, Math.ceil(total / pageSize));
    const requestedPage = Math.max(1, options?.page ?? 1);
    const page = Math.min(requestedPage, totalPages);
    const offset = (page - 1) * pageSize;
    const pageEntries = total > 0 ? sorted.slice(offset, offset + pageSize) : [];

    const includeArgs = options?.includeArguments ?? false;

    const entries: BrowserConsoleLogEntryView[] = pageEntries.map(item => {
      const formattedArgs = includeArgs
        ? (item.entry.args ?? []).map(arg => this.formatConsoleArgument(arg))
        : [];

      return {
        index: item.index,
        timestamp: new Date(item.entry.timestamp || Date.now()).toISOString(),
        level: item.entry.type || 'log',
        message: item.entry.text ?? '',
        location: item.entry.location ?? null,
        arguments: includeArgs ? formattedArgs : undefined,
        preview: this.formatConsolePreview(item.entry, formattedArgs),
      };
    });

    const hasMore = offset + pageEntries.length < total;

    const sessionPath = this.getSessionFolderPath(
      session.sessionId,
      session.agentId,
      session.windowId
    );
    try {
      await this.saveCurrentConsoleLogs(session, sessionPath);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Unable to persist console logs for ${sessionId}:`, error);
    }

    const hostPath = path.join(sessionPath, 'console-logs.json');
    const assetPath = this.toSessionAssetUri(hostPath);
    const sharedPath = this.toSharedPath(hostPath);

    return {
      sessionId,
      page,
      pageSize,
      total,
      totalPages,
      hasMore,
      countsByLevel,
      filters: {
        levels: levelFilter ? Array.from(levelFilter) : undefined,
        search: searchQuery || null,
      },
      entries,
      file: {
        hostPath,
        assetPath,
        sharedPath,
      },
    };
  }

  private buildSessionPathDetails(
    sessionPath: string,
    latestScreenshotPath?: string | null
  ): BrowserSessionPathDetails {
    let hostScreenshotPath: string | undefined;

    if (latestScreenshotPath) {
      const normalizedLatest = path.resolve(latestScreenshotPath);
      if (this.isPathWithin(normalizedLatest, sessionPath) && fs.existsSync(normalizedLatest)) {
        hostScreenshotPath = normalizedLatest;
      }
    }

    if (!hostScreenshotPath) {
      const pointerPath = path.join(sessionPath, 'latest-screenshot.txt');
      try {
        const relative = fs.readFileSync(pointerPath, 'utf-8').trim();
        if (relative) {
          const resolved = path.resolve(sessionPath, relative);
          if (this.isPathWithin(resolved, sessionPath) && fs.existsSync(resolved)) {
            hostScreenshotPath = resolved;
          }
        }
      } catch {
        // ignore pointer failures
      }
    }

    if (!hostScreenshotPath) {
      const latestJpg = path.join(sessionPath, 'screenshots', 'latest.jpg');
      const latestPng = path.join(sessionPath, 'screenshots', 'latest.png');
      if (fs.existsSync(latestJpg)) {
        hostScreenshotPath = latestJpg;
      } else {
        hostScreenshotPath = latestPng;
      }
    }

    const hostNetworkPath = path.join(sessionPath, 'network-requests');
    const hostConsolePath = path.join(sessionPath, 'console-logs.json');
    const hostHtmlCandidate = path.join(sessionPath, 'index.html');
    const hostHtmlPath = fs.existsSync(hostHtmlCandidate) ? hostHtmlCandidate : undefined;
    const hostActionsPath = path.join(sessionPath, 'user-actions.json');

    const sharedHtmlPath = hostHtmlPath ? this.toPreferredSharedPath(hostHtmlPath) : undefined;

    return {
      sessionPath: this.toPreferredSharedPath(sessionPath),
      screenshotPath: this.toPreferredSharedPath(hostScreenshotPath),
      networkRequestsPath: this.toPreferredSharedPath(hostNetworkPath),
      consoleLogsPath: this.toPreferredSharedPath(hostConsolePath),
      pageHtmlPath: sharedHtmlPath,
      userActionsPath: this.toPreferredSharedPath(hostActionsPath),
      hostPaths: {
        sessionPath,
        screenshotPath: hostScreenshotPath,
        networkRequestsPath: hostNetworkPath,
        consoleLogsPath: hostConsolePath,
        ...(hostHtmlPath ? { pageHtmlPath: hostHtmlPath } : {}),
        userActionsPath: hostActionsPath,
      },
    };
  }

  private buildCapturePathDetails(
    hostCapturePath?: string | null,
    hostTraceZipPath?: string | null
  ): BrowserCapturePathDetails | undefined {
    if (!hostCapturePath) {
      return undefined;
    }

    const screenshotHost = path.join(hostCapturePath, 'screenshot.png');
    const indexHost = path.join(hostCapturePath, 'index.html');
    const networkHost = path.join(hostCapturePath, 'network-requests');
    const consoleHost = path.join(hostCapturePath, 'console-logs.json');
    return {
      capturePath: this.toPreferredSharedPath(hostCapturePath),
      screenshotPath: this.toPreferredSharedPath(screenshotHost),
      indexHtmlPath: this.toPreferredSharedPath(indexHost),
      networkRequestsPath: this.toPreferredSharedPath(networkHost),
      consoleLogsPath: this.toPreferredSharedPath(consoleHost),
      traceZipPath: hostTraceZipPath ? this.toPreferredSharedPath(hostTraceZipPath) : undefined,
      hostPaths: {
        capturePath: hostCapturePath,
        screenshotPath: screenshotHost,
        indexHtmlPath: indexHost,
        networkRequestsPath: networkHost,
        consoleLogsPath: consoleHost,
        traceZipPath: hostTraceZipPath ?? undefined,
      },
    };
  }

  async buildQuickToolMetadata(
    sessionId: string,
    options?: {
      url?: string;
      title?: string;
      capturePath?: string;
      traceZipPath?: string;
      agentId?: string;
      windowId?: string;
    }
  ): Promise<BrowserToolMetadata> {
    const session = this.requireSession(sessionId);

    const timestamp = new Date().toISOString();

    let currentUrl = options?.url;
    if (!currentUrl) {
      try {
        currentUrl = session.page.url();
      } catch {
        currentUrl = '';
      }
    }

    let title = options?.title;
    if (!title) {
      try {
        title = await session.page.title();
      } catch {
        title = '';
      }
    }

    const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.windowId);
    const sessionPaths = this.buildSessionPathDetails(sessionPath, session.latestScreenshotPath);
    const sanitizedSessionPaths = this.sanitizePathDetails(sessionPaths)!;

    const capturePaths = this.buildCapturePathDetails(options?.capturePath, options?.traceZipPath);
    const sanitizedCapturePaths = this.sanitizePathDetails(capturePaths);

    const metadata: BrowserToolMetadata = {
      sessionId,
      agentId: session.agentId,
      url: currentUrl,
      title,
      timestamp,
      pageOverview: null,
      humanReadableContent: undefined,
      sessionStats: this.getSessionStats(sessionId),
      pageMetadata: {
        title,
        url: currentUrl,
        timestamp,
        viewport: (() => {
          try {
            return session.page.viewportSize();
          } catch {
            return null;
          }
        })(),
        sessionId,
        agentId: session.agentId,
      },
      paths: {
        session: sanitizedSessionPaths,
        capture: sanitizedCapturePaths,
      },
      capturePath: sanitizedCapturePaths?.capturePath,
      screenshotPath: sanitizedSessionPaths.screenshotPath,
      indexHtmlPath: sanitizedCapturePaths?.indexHtmlPath,
      networkRequestsPath:
        sanitizedCapturePaths?.networkRequestsPath ?? sanitizedSessionPaths.networkRequestsPath,
      consoleLogsPath:
        sanitizedCapturePaths?.consoleLogsPath ?? sanitizedSessionPaths.consoleLogsPath,
      traceZipPath: sanitizedCapturePaths?.traceZipPath,
    };

    return metadata;
  }

  async getLightweightMetadata(
    sessionId: string,
    options?: {
      url?: string;
      title?: string;
      capturePath?: string;
      traceZipPath?: string;
      agentId?: string;
      windowId?: string;
    }
  ): Promise<{ metadata: BrowserToolMetadata; preview: string }> {
    const metadata = await this.buildQuickToolMetadata(sessionId, options);
    const preview = this.formatMetadataPreview(metadata);
    return { metadata, preview };
  }

  toSharedPath(hostPath: string | null | undefined): string | undefined {
    if (!hostPath) {
      return undefined;
    }

    const normalizedHost = path.resolve(hostPath);
    const userDataRoot = path.resolve(this.storageManager.userDataPath);

    if (!normalizedHost.startsWith(userDataRoot)) {
      return undefined;
    }

    const relative = path.relative(userDataRoot, normalizedHost).split(path.sep).join('/');
    return relative ? `~/.aglit-ai/${relative}` : '~/.aglit-ai';
  }

  private toPreferredSharedPath(hostPath: string | null | undefined): string {
    if (!hostPath) {
      return 'Unavailable';
    }

    const shared = this.toSharedPath(hostPath);
    if (shared) {
      return shared;
    }

    console.warn(
      `⚠️ [BrowserService] Unable to map path to ~/.aglit-ai shared location: ${hostPath}`
    );
    return hostPath;
  }

  private sanitizePathDetails<T extends { hostPaths?: Record<string, any> }>(
    details?: T | null
  ): Omit<T, 'hostPaths'> | undefined {
    if (!details) {
      return undefined;
    }

    const { hostPaths: _hostPaths, ...rest } = details;
    return rest as Omit<T, 'hostPaths'>;
  }

  toSessionAssetUri(hostPath: string | null | undefined): string | undefined {
    if (!hostPath) {
      return undefined;
    }

    const normalizedHost = path.resolve(hostPath);
    const userDataRoot = path.resolve(this.storageManager.userDataPath);
    if (!normalizedHost.startsWith(userDataRoot)) {
      return undefined;
    }

    const relative = path.relative(userDataRoot, normalizedHost).split(path.sep).join('/');
    if (!relative) {
      return undefined;
    }

    const match = relative.match(/^agents\/([^/]+)\/sessions\/([^/]+)\/?(.*)$/);
    if (match) {
      const [, agentId, sessionId, remaining] = match;
      const encodedAgent = encodeURIComponent(agentId);
      const encodedSession = encodeURIComponent(sessionId);
      const encodedRest = remaining
        ? remaining
            .split('/')
            .map(segment => encodeURIComponent(segment))
            .join('/')
        : '';
      return encodedRest
        ? `/session-assets/${encodedAgent}/${encodedSession}/${encodedRest}`
        : `/session-assets/${encodedAgent}/${encodedSession}`;
    }

    return `${APP_SCHEME}://session/${relative}`;
  }

  protected formatConsolePreview(entry: ConsoleLogEntry, formattedArgs: string[]): string {
    const level = (entry.type || 'log').toUpperCase();
    const timestamp = entry.timestamp ? new Date(entry.timestamp).toISOString() : undefined;
    const baseMessage = entry.text?.trim() || '(no message)';
    const argSuffix =
      formattedArgs.length > 0
        ? ` — ${this.truncateConsoleString(formattedArgs.join(' • '), 200)}`
        : '';

    const location =
      entry.location && entry.location.trim().length > 0
        ? ` @ ${this.truncateConsoleString(entry.location.trim(), 120)}`
        : '';

    const pieces = [
      `[${level}] ${this.truncateConsoleString(baseMessage, 240)}${argSuffix}${location}`,
    ];
    if (timestamp) {
      pieces.push(`(${timestamp})`);
    }

    return pieces.join(' ');
  }

  protected formatConsoleArgument(value: unknown): string {
    const MAX_LENGTH = 400;

    if (value === null) {
      return 'null';
    }
    if (value === undefined) {
      return 'undefined';
    }
    if (typeof value === 'string') {
      return this.truncateConsoleString(value, MAX_LENGTH);
    }
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
      return String(value);
    }
    if (typeof value === 'symbol') {
      return value.toString();
    }
    if (typeof value === 'function') {
      const source = value.toString();
      return this.truncateConsoleString(source, MAX_LENGTH);
    }

    try {
      const serialized = JSON.stringify(value, null, 2);
      if (serialized && serialized.length > 0) {
        return this.truncateConsoleString(serialized, MAX_LENGTH);
      }
    } catch {
      // Fallback to default string conversion if JSON serialization fails (e.g., circular refs)
    }

    const fallback = Object.prototype.toString.call(value);
    return this.truncateConsoleString(fallback, MAX_LENGTH);
  }

  protected truncateConsoleString(value: string, maxLength: number): string {
    if (value.length <= maxLength) {
      return value;
    }
    const truncated = value.slice(0, Math.max(0, maxLength - 1)).trimEnd();
    return `${truncated}…`;
  }

  /**
   * Produce a human-friendly preview string for tool responses.
   */
  formatMetadataPreview(metadata?: BrowserToolMetadata | null): string {
    if (!metadata) {
      return '';
    }

    const lines: string[] = [];
    lines.push('---');
    lines.push('Metadata Overview:');

    const sessionPath = metadata.paths?.session?.sessionPath ?? 'Unavailable';
    lines.push(`Session Path at: ${sessionPath}`);

    const capturePath = metadata.capturePath ?? metadata.paths?.capture?.capturePath;
    if (capturePath) {
      lines.push(`Capture Path: ${capturePath}`);
      lines.push(
        `  → Contains trace-*.zip files with network requests, console logs, DOM snapshots`
      );
      lines.push(
        `  → Extract data: unzip -p ${capturePath}/trace-*.zip trace.network | jq '.events[]'`
      );
    }

    lines.push(`Screenshot at: ${metadata.screenshotPath ?? 'Unavailable'}`);
    lines.push(`Console Logs at: ${metadata.consoleLogsPath ?? 'Unavailable'}`);

    if (metadata.traceZipPath) {
      lines.push(`Playwright Trace ZIP at: ${metadata.traceZipPath}`);
      lines.push(
        `  → Contains: network requests, console logs, DOM snapshots, screenshots, user actions`
      );
    }

    const pageHtmlPath =
      metadata.paths?.session?.pageHtmlPath ?? metadata.paths?.capture?.indexHtmlPath;
    if (pageHtmlPath) {
      lines.push(`Page HTML at: ${pageHtmlPath}`);
    }

    if (metadata.humanReadableContent) {
      lines.push('');
      lines.push('Human-readable Preview:');
      lines.push(metadata.humanReadableContent);
    }

    return lines.join('\n');
  }

  private scoreElectronAutomationPage(page: Page, appIdHint?: string): number {
    const url = (safePageUrl(page) || '').trim().toLowerCase();
    if (!url) {
      return -60;
    }
    if (isDevtoolsLikeUrl(url)) {
      return -200;
    }
    if (url.startsWith('chrome-error://')) {
      return -180;
    }
    if (/^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/.test(url)) {
      // CDP shell/root pages are not app renderers and break UI automation.
      return -230;
    }
    if (/^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/(?:json|devtools)(?:\/|$)/.test(url)) {
      return -240;
    }
    if (url === 'about:blank') {
      return -80;
    }

    let score = 0;
    if (url.startsWith('file://')) {
      score += 40;
    } else if (url.startsWith('https://')) {
      score += 25;
    } else if (url.startsWith('http://')) {
      score += 20;
      if (url.includes('localhost') || url.includes('127.0.0.1')) {
        score += 5;
      }
    }

    const normalizedHint = typeof appIdHint === 'string' ? appIdHint.trim().toLowerCase() : '';
    if (normalizedHint) {
      if (url.includes(normalizedHint)) {
        score += 70;
      }
      if (url.includes(`${normalizedHint}.app`)) {
        score += 50;
      }
    }

    return score;
  }

  private async selectPreferredElectronAutomationPage(
    contexts: BrowserContext[],
    appIdHint?: string
  ): Promise<{ context: BrowserContext; page: Page } | null> {
    let best: { context: BrowserContext; page: Page; score: number } | null = null;
    for (const context of contexts) {
      const pages = context.pages();
      for (const page of pages) {
        let score = this.scoreElectronAutomationPage(page, appIdHint);
        try {
          const visibility = await page.evaluate(() => ({
            isVisible: document.visibilityState === 'visible' && !document.hidden,
            hasFocus:
              typeof document.hasFocus === 'function'
                ? document.hasFocus()
                : document.visibilityState === 'visible',
          }));
          if (visibility.isVisible) {
            score += 120;
          }
          if (visibility.hasFocus) {
            score += 80;
          }
        } catch {
          // Ignore evaluation failures and fall back to URL-only scoring.
        }
        if (!best || score > best.score) {
          best = { context, page, score };
        }
      }
    }
    return best ? { context: best.context, page: best.page } : null;
  }

  /**
   * Get all pages/tabs in a browser session
   */
  /**
   * Sync session.page to the truly active page from browser
   */
  private async syncToTrulyActivePage(session: BrowserSession): Promise<void> {
    try {
      const allPages = session.context.pages();

      if (this.isElectronAutomationRuntime(session.runtime)) {
        const preferred = await this.selectPreferredElectronAutomationPage(
          [session.context],
          session.automationAppId
        );
        if (preferred && preferred.page !== session.page) {
          const targetUrl = safePageUrl(preferred.page) ?? 'unknown';
          console.log(`🔄 [BrowserService] Syncing electron-automation page to: ${targetUrl}`);
          session.page = preferred.page;
        }
        return;
      }

      for (const page of allPages) {
        const pageUrl = safePageUrl(page);
        if (isDevtoolsLikeUrl(pageUrl)) {
          continue;
        }
        try {
          const isTrulyActive = await page.evaluate(() => {
            return document.visibilityState === 'visible' && !document.hidden;
          });

          if (isTrulyActive && page !== session.page) {
            console.log(
              `🔄 [BrowserService] Syncing to truly active page: ${pageUrl ?? 'unknown'}`
            );
            session.page = page;
            break;
          }
        } catch (error) {
          // Skip pages that can't be evaluated
          continue;
        }
      }

      const currentUrl = safePageUrl(session.page);
      if (!currentUrl || isDevtoolsLikeUrl(currentUrl)) {
        for (const fallback of allPages) {
          const fallbackUrl = safePageUrl(fallback);
          if (fallbackUrl && !isDevtoolsLikeUrl(fallbackUrl)) {
            session.page = fallback;
            break;
          }
        }
      }
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Could not sync to truly active page: ${error}`);
    }
  }

  async getAllPages(
    sessionId: string
  ): Promise<{ index: number; url: string; title: string; isActive: boolean }[]> {
    const session = this.requireSession(sessionId);

    // Sync to truly active page first
    await this.syncToTrulyActivePage(session);

    const allPages = session.context.pages();
    const syncedActivePage = session.page;

    const enrichedPages = await Promise.all(
      allPages.map(async (page, index) => {
        try {
          const isSessionActive = page === syncedActivePage;
          let fallbackActive = false;
          if (!isSessionActive) {
            fallbackActive = await page
              .evaluate(() => {
                return document.visibilityState === 'visible' && !document.hidden;
              })
              .catch(() => false);
          }

          return {
            index,
            url: page.url(),
            title: await page.title(),
            isSessionActive,
            fallbackActive,
          };
        } catch (error) {
          return {
            index,
            url: 'about:blank',
            title: 'Loading...',
            isSessionActive: false,
            fallbackActive: false,
          };
        }
      })
    );

    let activeIndex = enrichedPages.findIndex(entry => entry.isSessionActive);
    if (activeIndex === -1) {
      activeIndex = enrichedPages.findIndex(entry => entry.fallbackActive);
    }

    return enrichedPages.map(entry => ({
      index: entry.index,
      url: entry.url,
      title: entry.title,
      isActive: activeIndex >= 0 ? entry.index === activeIndex : false,
    }));
  }

  /**
   * Switch to a specific page/tab by index
   */
  async switchToPage(
    sessionId: string,
    pageIndex: number
  ): Promise<{ success: boolean; url: string; title: string }> {
    const session = this.requireSession(sessionId);

    const allPages = session.context.pages();

    if (pageIndex < 0 || pageIndex >= allPages.length) {
      throw new Error(
        `Page index ${pageIndex} is out of range. Available pages: 0-${allPages.length - 1}`
      );
    }

    const targetPage = allPages[pageIndex];

    // Update the session to use the new page
    session.page = targetPage;

    if (session.startInFocus) {
      try {
        await targetPage.bringToFront();
      } catch (error) {
        // Some runtimes (headless/background) may not support bringToFront; surface only when we expect focus
        console.warn(
          `⚠️ [BrowserService] Failed to bring tab ${pageIndex} to front for session ${sessionId}:`,
          error
        );
      }
    }

    // Re-sync session.page so subsequent tools see the newly foregrounded tab
    await this.syncToTrulyActivePage(session).catch(() => undefined);

    // Wait for page to be ready
    await targetPage.waitForTimeout(500);

    return {
      success: true,
      url: targetPage.url(),
      title: await targetPage.title(),
    };
  }

  /**
   * Create a new tab/page in the browser session
   */
  async createNewPage(
    sessionId: string,
    url?: string
  ): Promise<{ success: boolean; pageIndex: number; url: string; title: string }> {
    const session = this.requireSession(sessionId);

    if (session.runtime === 'electron' || this.isElectronAutomationRuntime(session.runtime)) {
      throw new Error('Electron runtime does not support opening additional tabs.');
    }

    // Create new page
    const newPage = await session.context.newPage();

    // Setup logging for the new page
    this.setupPageEventListeners(newPage, session);

    // Navigate if URL is provided
    if (url) {
      await newPage.goto(url, { waitUntil: 'domcontentloaded' });
    }

    // Update session to use the new page
    session.page = newPage;

    // Get the index of the new page
    const allPages = session.context.pages();
    const pageIndex = allPages.indexOf(newPage);

    return {
      success: true,
      pageIndex,
      url: newPage.url(),
      title: await newPage.title(),
    };
  }

  /**
   * Close a specific page/tab by index
   */
  async closePage(
    sessionId: string,
    pageIndex: number
  ): Promise<{ success: boolean; remainingPages: number }> {
    const session = this.requireSession(sessionId);

    if (session.runtime === 'electron' || this.isElectronAutomationRuntime(session.runtime)) {
      throw new Error(
        'Electron runtime does not support closing individual tabs. Use close_browser instead.'
      );
    }

    const allPages = session.context.pages();

    if (pageIndex < 0 || pageIndex >= allPages.length) {
      throw new Error(
        `Page index ${pageIndex} is out of range. Available pages: 0-${allPages.length - 1}`
      );
    }

    if (allPages.length === 1) {
      throw new Error(
        'Cannot close the last remaining page. Use close_browser to close the entire session.'
      );
    }

    const targetPage = allPages[pageIndex];
    const isCurrentPage = targetPage === session.page;

    // Close the page
    await targetPage.close();

    // If we closed the current page, switch to another page
    if (isCurrentPage) {
      const remainingPages = session.context.pages();
      if (remainingPages.length > 0) {
        session.page = remainingPages[0];
        if (session.startInFocus) {
          await session.page.bringToFront();
        }
      }
    }

    return {
      success: true,
      remainingPages: session.context.pages().length,
    };
  }

  /**
   * Setup event listeners for a page (for console logging)
   */
  private setupPageEventListeners(page: any, session: BrowserSession): void {
    // Setup console logging
    page.on('console', (msg: any) => {
      const logEntry: ConsoleLogEntry = {
        timestamp: Date.now(),
        type: msg.type(),
        text: msg.text(),
        args: msg.args().map((arg: any) => arg.toString()),
      };

      session.consoleLogs.push(logEntry);
      if (session.consoleLogs.length > PlaywrightBrowserProvider.MAX_CONSOLE_LOGS) {
        session.consoleLogs.shift();
      }
    });
  }

  /**
   * Process escape sequences in text
   */
  private processEscapeSequences(text: string): string {
    return text
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\r/g, '\r')
      .replace(/\\\\/g, '\\');
  }

  private async prepareCleanDirectory(targetDir: string): Promise<void> {
    try {
      await fs.promises.rm(targetDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
    await fs.promises.mkdir(targetDir, { recursive: true });
  }

  private buildNetworkRequestFilename(
    index: number,
    method: string | undefined,
    url: string | undefined,
    duplicateTracker: Map<string, number>
  ): string {
    const methodPart = (method || 'UNKNOWN').toUpperCase();
    const sanitizedUrl =
      this.sanitizeUrlForFilename(url || 'unknown-request').slice(0, 80) || 'request';
    const baseName = `${String(index).padStart(3, '0')}-${methodPart}-${sanitizedUrl}`;
    const duplicateCount = duplicateTracker.get(baseName) ?? 0;
    duplicateTracker.set(baseName, duplicateCount + 1);
    return duplicateCount === 0 ? `${baseName}.json` : `${baseName}-${duplicateCount}.json`;
  }

  private async writeNetworkRequestsFromSessionLogs(
    logs: NetworkLogEntry[],
    targetDir: string
  ): Promise<NetworkRequestSummaryEntry[]> {
    if (!logs || logs.length === 0) {
      return [];
    }

    const summary: NetworkRequestSummaryEntry[] = [];
    const duplicateTracker = new Map<string, number>();

    const pendingWrites: Promise<void>[] = [];
    const maxConcurrentWrites = 10;

    const flushPendingWrites = async () => {
      if (pendingWrites.length === 0) {
        return;
      }
      const writes = pendingWrites.splice(0, pendingWrites.length);
      await Promise.all(writes);
    };

    for (let index = 0; index < logs.length; index++) {
      const log = logs[index];
      const filename = this.buildNetworkRequestFilename(
        index + 1,
        log.method,
        log.url,
        duplicateTracker
      );

      const payload = {
        ...log,
        capturedAt: new Date(log.timestamp).toISOString(),
        capturedSource: 'session',
      };

      const writePromise = fs.promises.writeFile(
        path.join(targetDir, filename),
        JSON.stringify(payload, null, 2),
        'utf-8'
      );
      pendingWrites.push(writePromise);

      if (pendingWrites.length >= maxConcurrentWrites) {
        await flushPendingWrites();
      }

      summary.push({
        index: index + 1,
        method: (log.method || 'UNKNOWN').toUpperCase(),
        url: log.url,
        status: log.status ?? log.error ?? 'unknown',
        timestamp: log.timestamp,
        durationMs: null,
        file: filename,
        source: 'session',
      });
    }

    await flushPendingWrites();

    return summary;
  }

  private async writeNetworkRequestsFromTraceZip(
    traceZipPath: string,
    targetDir: string
  ): Promise<NetworkRequestSummaryEntry[]> {
    try {
      const AdmZip = require('adm-zip');
      const zip = new AdmZip(traceZipPath);
      const networkEntry = zip.getEntry('trace.network');

      if (!networkEntry) {
        return [];
      }

      const raw = networkEntry.getData().toString('utf-8');
      const lines = raw
        .split(/\r?\n/)
        .map((line: string) => line.trim())
        .filter(Boolean);

      if (lines.length === 0) {
        return [];
      }

      const summary: NetworkRequestSummaryEntry[] = [];
      const duplicateTracker = new Map<string, number>();
      let captureIndex = 0;

      for (const line of lines) {
        let record: any;
        try {
          record = JSON.parse(line);
        } catch (error) {
          console.warn(`⚠️ [BrowserService] Failed to parse trace network line:`, error);
          continue;
        }

        if (!record || record.type !== 'resource-snapshot' || !record.snapshot) {
          continue;
        }

        captureIndex += 1;

        const request = record.snapshot.request ?? {};
        const response = record.snapshot.response ?? {};
        const filename = this.buildNetworkRequestFilename(
          captureIndex,
          request.method,
          request.url,
          duplicateTracker
        );

        const payload = {
          type: record.type,
          timestamp: record.snapshot.startedDateTime ?? null,
          durationMs: record.snapshot.time ?? null,
          request: request,
          response: response,
          cache: record.snapshot.cache ?? {},
          timings: record.snapshot.timings ?? {},
          metadata: {
            pageRef: record.snapshot.pageref,
            frameRef: record.snapshot._frameref,
            monotonicTime: record.snapshot._monotonicTime,
            serverIPAddress: record.snapshot.serverIPAddress,
            serverPort: record.snapshot._serverPort,
            securityDetails: record.snapshot._securityDetails,
          },
          capturedSource: 'trace',
        };

        await fs.promises.writeFile(
          path.join(targetDir, filename),
          JSON.stringify(payload, null, 2),
          'utf-8'
        );

        summary.push({
          index: captureIndex,
          method: (request.method || 'UNKNOWN').toUpperCase(),
          url: request.url,
          status: response.status ?? response.statusText ?? 'unknown',
          timestamp: record.snapshot.startedDateTime ?? null,
          durationMs: record.snapshot.time ?? null,
          file: filename,
          source: 'trace',
        });
      }

      return summary;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to extract network requests from trace:`, error);
      return [];
    }
  }

  private async writeNetworkSummaryFile(
    targetDir: string,
    summary: NetworkRequestSummaryEntry[]
  ): Promise<void> {
    const summaryPath = path.join(targetDir, 'requests-summary.json');
    const serialized = JSON.stringify(summary, null, 2);
    await fs.promises.writeFile(summaryPath, serialized, 'utf-8');
  }

  /**
   * Move current logs to history folder before saving new current logs
   */
  private async moveCurrentLogsToHistory(sessionPath: string, _newUrl: string): Promise<void> {
    const currentNetworkRequestsPath = path.join(sessionPath, 'network-requests');
    const currentConsoleLogsPath = path.join(sessionPath, 'console-logs.json');
    const currentMetadataPath = path.join(sessionPath, 'page-metadata.json');
    const currentScreenshotPath = path.join(sessionPath, 'screenshot.png');

    // Check if current data exists (check for network-requests folder)
    const hasCurrentData = await fs.promises
      .access(currentNetworkRequestsPath)
      .then(() => true)
      .catch(() => false);

    if (!hasCurrentData) {
      return; // No current data to move
    }

    // Create history folder
    const historyPath = path.join(sessionPath, 'history');
    await fs.promises.mkdir(historyPath, { recursive: true });

    // Read current metadata to get the URL
    let previousUrl = 'unknown';
    try {
      const metadata = JSON.parse(await fs.promises.readFile(currentMetadataPath, 'utf-8'));
      previousUrl = metadata.url || 'unknown';
    } catch (error) {
      console.warn('⚠️ [BrowserService] Could not read previous metadata for history');
    }

    // Create timestamped history folder
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('.')[0];
    const sanitizedUrl = this.sanitizeUrlForFilename(previousUrl);
    const historyFolderName = `${timestamp}-${sanitizedUrl}`;
    const historyFolderPath = path.join(historyPath, historyFolderName);

    await fs.promises.mkdir(historyFolderPath, { recursive: true });

    // Move current data to history (folders and files)
    const itemsToMove = [
      {
        from: currentNetworkRequestsPath,
        to: path.join(historyFolderPath, 'network-requests'),
        isFolder: true,
      },
      {
        from: currentConsoleLogsPath,
        to: path.join(historyFolderPath, 'console-logs.json'),
        isFolder: false,
      },
      {
        from: currentMetadataPath,
        to: path.join(historyFolderPath, 'page-metadata.json'),
        isFolder: false,
      },
      {
        from: currentScreenshotPath,
        to: path.join(historyFolderPath, 'screenshot.png'),
        isFolder: false,
      },
    ];

    for (const { from, to } of itemsToMove) {
      try {
        await fs.promises.access(from);
        await fs.promises.rename(from, to);
      } catch (error) {
        // File/folder doesn't exist, continue
      }
    }

    console.log(
      `📁 [BrowserService] Moved previous data to history: ${historyFolderName} (including network-requests/ folder)`
    );
  }

  /**
   * Save current page data to session root for quick analysis
   */
  private async saveCurrentPageData(
    session: BrowserSession,
    sessionPath: string,
    _url: string
  ): Promise<void> {
    // Create network-requests directory in session root (extraction happens during analysis)
    const networkRequestsPath = path.join(sessionPath, 'network-requests');
    await fs.promises.mkdir(networkRequestsPath, { recursive: true });

    // Screenshot capture is now handled by ToolExecutionStreamingInterceptor via WindowRecordingService
    await Promise.all([
      this.saveCurrentConsoleLogs(session, sessionPath),
      this.saveUserActions(session, sessionPath),
      this.savePageHtmlSnapshot(session, path.join(sessionPath, 'index.html')),
    ]);

    console.log(
      `📄 [BrowserService] Saved current page data: console-logs.json, user-actions.json, and refreshed network-requests/ artifacts.`
    );
  }

  private async savePageHtmlSnapshot(session: BrowserSession, targetFile: string): Promise<void> {
    try {
      const htmlContent = await session.page.content();
      await fs.promises.writeFile(targetFile, htmlContent, 'utf-8');
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to save page HTML snapshot: ${error}`);
    }
  }

  /**
   * Create historical capture in organized folder structure
   * Returns object with capturePath and traceZipPath
   */
  private async createHistoricalCapture(
    sessionId: string,
    url: string,
    agentId: string
  ): Promise<{ capturePath: string; traceZipPath: string | null }> {
    const session = this.requireSession(sessionId, agentId);

    const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.windowId);
    const capturePath = await this.createCaptureFolder(
      sessionId,
      session.windowId,
      url,
      session.agentId
    );

    // Save organized historical data
    // Screenshot capture is now handled by ToolExecutionStreamingInterceptor via WindowRecordingService
    const [traceZipPath] = await Promise.all([
      this.saveNetworkRequests(session, capturePath),
      this.saveConsoleLogs(session, capturePath),
    ]);

    // Generate analysis guide (keep claude.md)
    await this.generateClaudeAnalysisGuide(sessionPath);

    return { capturePath, traceZipPath };
  }

  /**
   * Save current console logs as JSON file to session root
   */
  private async saveCurrentConsoleLogs(
    session: BrowserSession,
    sessionPath: string
  ): Promise<void> {
    const consoleLogsPath = path.join(sessionPath, 'console-logs.json');
    await fs.promises.writeFile(
      consoleLogsPath,
      JSON.stringify(session.consoleLogs, null, 2),
      'utf-8'
    );
  }

  /**
   * Save user actions to session root
   */
  private async saveUserActions(session: BrowserSession, sessionPath: string): Promise<void> {
    const userActionsPath = path.join(sessionPath, 'user-actions.json');
    const userActions = {
      sessionId: session.sessionId,
      agentId: session.agentId,
      timestamp: new Date().toISOString(),
      actions: session.userActions || [],
    };

    await fs.promises.writeFile(userActionsPath, JSON.stringify(userActions, null, 2), 'utf-8');
  }

  /**
   * Clear session folder data for a fresh start
   * This removes all captured data (screenshots, network logs, traces, etc.) from the session folder
   */
  async clearSessionData(sessionId: string, agentId: string, windowId?: string): Promise<void> {
    try {
      const activeSession = this.findSession(sessionId, agentId);
      const resolvedBrowserId = activeSession
        ? activeSession.windowId
        : this.normalizeBrowserId(windowId);
      const sessionPath = this.getSessionFolderPath(sessionId, agentId, resolvedBrowserId);

      // Check if session folder exists
      if (!fs.existsSync(sessionPath)) {
        console.log(`📁 [BrowserService] No existing session data to clear for: ${sessionId}`);
        return;
      }

      // List of items to remove
      const itemsToRemove = [
        'network-logs.json',
        'console-logs.json',
        'page-metadata.json',
        'user-actions.json',
        'screenshot.png',
        'latest-screenshot.txt',
        'screenshots',
        'history',
        'network-requests',
        'trace-data',
        'recordings',
      ];

      console.log(`🧹 [BrowserService] Clearing session data for: ${sessionId}`);

      // Remove each item
      for (const item of itemsToRemove) {
        const itemPath = path.join(sessionPath, item);
        if (fs.existsSync(itemPath)) {
          const stat = fs.lstatSync(itemPath);
          if (stat.isDirectory()) {
            await fs.promises.rm(itemPath, { recursive: true, force: true });
            console.log(`🗑️ [BrowserService] Removed directory: ${item}`);
          } else {
            await fs.promises.unlink(itemPath);
            console.log(`🗑️ [BrowserService] Removed file: ${item}`);
          }
        }
      }

      // Clear in-memory session data if session exists
      if (activeSession && this.normalizeBrowserId(activeSession.windowId) === resolvedBrowserId) {
        const session = activeSession;
        session.networkLogs = [];
        session.consoleLogs = [];
        session.userActions = [];
        console.log(`🧹 [BrowserService] Cleared in-memory session data for: ${sessionId}`);
      }

      console.log(`✅ [BrowserService] Session data cleared successfully for: ${sessionId}`);
    } catch (error) {
      console.error(`❌ [BrowserService] Failed to clear session data for ${sessionId}:`, error);
      throw new Error(
        `Failed to clear session data: ${error instanceof Error ? error.message : error}`
      );
    }
  }
}
