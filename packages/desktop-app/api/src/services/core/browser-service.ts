import { exec, execFile } from 'child_process';
import { randomUUID } from 'crypto';
import { screen } from 'electron';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import type {
  Browser,
  BrowserContext,
  CDPSession,
  ElectronApplication,
  Page,
  Video,
} from 'playwright';
import sharp from 'sharp';
import { container, inject, singleton } from 'tsyringe';
import { promisify } from 'util';
import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';
import { PathManager } from '../../utils/path-manager';
import { AgentManagementService } from '../agent/agent-management-service';
import { BrowserProfileService, type BrowserProfile } from '../profile/browser-profile-service';
import { deriveBrowserStreamId } from '../provider/utils/tool-event-utils';
import { DesktopService } from './desktop-service';
import { FileStorageManager } from './file-storage-manager';
import { SessionManager } from './session-manager';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import { StreamStateRepository } from '../live-stream/stream-state-repository';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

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

type BrowserRuntime = 'chrome' | 'electron' | 'aglit-self';

export interface BrowserSecurityOptions {
  allowedOrigins?: string[];
  // headless?: boolean;  // Commented out - always run in headed mode
  timeoutMs?: number;
  browserProfileId?: string;
  runtime?: BrowserRuntime;
  electronMainPath?: string;
  startInFocus?: boolean;
  forkProfile?: boolean; // If true, clone profile data to isolated session directory
  displayNumber?: number; // Which display/screen to open the window on (0 = primary, 1 = secondary, etc.)
  selfAutomationAppId?: string; // Target app identifier for aglit-self runtime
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
  browserId: string;
  internalSessionId: string;
  browserProfileId?: string;
  networkLogs: NetworkLogEntry[];
  consoleLogs: ConsoleLogEntry[];
  userActions: UserActionEntry[];
  agentId: string;
  createdAt: Date;
  traceDumpInterval?: NodeJS.Timeout; // Periodic trace dump timer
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
  recording?: {
    streamId: string;
    startTime: number;
    fps: number;
    unsubscribe: () => Promise<void>;
  };
  liveStream?: {
    streamId: string;
    label: string;
    unsubscribe: () => Promise<void>;
  };
  networkBlockingEnabled?: boolean;
  networkBlockingAllowedOrigins?: string[] | null;
  profileForked?: boolean;
  sessionProfilePath?: string;
  profileSourcePath?: string;
  latestStreamFrame?: {
    data: string;
    mimeType: string;
    capturedAt: number;
  };
  selfAutomationAppId?: string;
}

export interface ManualCaptureArtifacts {
  capturePath: string;
  captureAssetPath?: string;
  screenshotPath?: string | null;
  screenshotAssetPath?: string;
  consoleLogsPath?: string;
  consoleLogsAssetPath?: string;
  networkRequestsPath?: string;
  networkRequestsAssetPath?: string;
  userActionsPath?: string;
  userActionsAssetPath?: string;
  traceZipPath?: string | null;
  traceZipAssetPath?: string;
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
  status: 'active' | 'ended';
  recordingPath?: string;
  thumbnailPath?: string;
  browserId?: string;
  streamId?: string;
}

interface SelfAutomationConfig {
  port: number;
  host: string;
  updatedAt?: string;
  pid?: number;
  token?: string;
  appId?: string;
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

export interface BrowserConsoleStreamFrame {
  sequence: number;
  entry: ConsoleLogEntry;
  isReplay?: boolean;
}

export interface BrowserConsoleStreamOptions {
  includeHistory?: boolean;
  historyLimit?: number;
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
  sessionPath?: string;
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
export class BrowserService {
  private static readonly DEFAULT_WINDOW_BOUNDS = Object.freeze({
    width: 1400,
    height: 900,
  });
  private sessions: Map<string, BrowserSession> = new Map();
  private sessionAliases: Map<string, Set<string>> = new Map();
  private storageManager: FileStorageManager;
  private defaultSessionId = 'default';
  private playwrightModule: typeof import('playwright') | null = null;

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
  private static nextAvailablePort = BrowserService.REMOTE_DEBUG_PORT;
  private static readonly activeDebuggingPorts: Set<number> = new Set();
  private static portLock: Promise<void> = Promise.resolve();
  private sessionPorts: Map<string, number> = new Map();
  private profileSessionHistory: Map<string, Map<string, BrowserProfileSessionRecord>> = new Map();
  private agentActiveSessions: Map<string, Map<string, string>> = new Map();
  private manualCaptureSessions: Map<string, { startedAt: number; browserId: string }> = new Map();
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
  private consoleStreamSubscribers: Map<string, Set<(frame: BrowserConsoleStreamFrame) => void>> =
    new Map();
  private consoleStreamSequences: Map<string, number> = new Map();
  private chromeExecutablePath: string | null = null;

  constructor(
    @inject('StorageManager') storageManager: FileStorageManager,
    @inject('BrowserProfileService') private browserProfileService: BrowserProfileService,
    @inject('SessionManager') private sessionManager: SessionManager,
    @inject('DesktopService') private desktopService: DesktopService,
    @inject(LiveStreamControllerService)
    private readonly liveStreamControllerService: LiveStreamControllerService
  ) {
    this.storageManager = storageManager;
    console.log('🔧 [BrowserService] Initialized with StorageManager integration');
  }

  private normalizeBrowserId(browserId: string | undefined): string {
    if (typeof browserId !== 'string') {
      return 'default';
    }
    const normalized = browserId.trim();
    return normalized.length > 0 ? normalized : 'default';
  }

  private ensureRecordStreamMetadata(
    record: BrowserProfileSessionRecord,
    session?: BrowserSession | null
  ): void {
    if (!record) {
      return;
    }

    const sessionBrowserId = session?.browserId;
    const normalizedBrowserId = record.browserId
      ? this.normalizeBrowserId(record.browserId)
      : sessionBrowserId
        ? this.normalizeBrowserId(sessionBrowserId)
        : undefined;

    if (normalizedBrowserId) {
      record.browserId = normalizedBrowserId;
    }

    if (!record.streamId && normalizedBrowserId) {
      record.streamId = deriveBrowserStreamId(record.sessionId, {
        browserId: normalizedBrowserId,
      });
    }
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

  private buildInternalSessionId(sessionId: string, agentId: string): string {
    const normalizedAgent = (agentId || 'unknown-agent').trim() || 'unknown-agent';
    const normalizedSession = (sessionId || this.defaultSessionId).trim() || this.defaultSessionId;
    return `${normalizedAgent}::${normalizedSession}`;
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
    this.consoleStreamSubscribers.delete(aliasKey);
    this.consoleStreamSequences.delete(aliasKey);
  }

  private resolveInternalSessionId(sessionId: string, agentId?: string): string | undefined {
    if (!sessionId) {
      return undefined;
    }

    if (agentId) {
      const composite = this.buildInternalSessionId(sessionId, agentId);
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
      if (key.endsWith(`::${sessionId}`)) {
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

  private findSession(sessionId: string, agentId?: string): BrowserSession | undefined {
    const key = this.resolveInternalSessionId(sessionId, agentId);
    return key ? this.sessions.get(key) : undefined;
  }

  getSessionInfo(sessionId: string): { sessionId: string; agentId: string } | null {
    const session = this.findSession(sessionId);
    if (!session) {
      return null;
    }
    return {
      sessionId: session.sessionId,
      agentId: session.agentId,
    };
  }

  private requireSession(sessionId: string, agentId?: string): BrowserSession {
    const session = this.findSession(sessionId, agentId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}${agentId ? ` (agent: ${agentId})` : ''}`);
    }
    return session;
  }

  private getProfileHistoryMap(profileId: string): Map<string, BrowserProfileSessionRecord> {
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
        console.log(
          `📂 [BrowserService] Loaded ${records.length} session records for profile ${profileId}`
        );
      }
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to load profile history for ${profileId}:`, error);
    }
  }

  private saveProfileHistoryToDisk(profileId: string): void {
    try {
      const history = this.profileSessionHistory.get(profileId);
      if (!history || history.size === 0) {
        return;
      }

      const records = Array.from(history.values());
      const historyPath = this.getProfileHistoryFilePath(profileId);
      fs.writeFileSync(historyPath, JSON.stringify(records, null, 2), 'utf-8');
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
    const normalizedBrowserId = this.normalizeBrowserId(session.browserId);

    return {
      sessionId: session.sessionId,
      profileId,
      agentId: session.agentId,
      runtime: session.runtime,
      startTime: session.createdAt.toISOString(),
      lastUrl: currentUrl,
      status: 'active',
      browserId: normalizedBrowserId,
      streamId: deriveBrowserStreamId(session.sessionId, { browserId: normalizedBrowserId }),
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
      this.ensureRecordStreamMetadata(record, session);
      record.status = 'active';
      record.endTime = undefined;
      try {
        record.lastUrl = session.page.url();
      } catch {
        // ignore
      }
    }

    // Persist to disk
    this.saveProfileHistoryToDisk(session.browserProfileId);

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
    this.ensureRecordStreamMetadata(record, session);
    try {
      record.lastUrl = session.page.url();
    } catch {
      // ignore
    }

    // Persist to disk
    this.saveProfileHistoryToDisk(session.browserProfileId);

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

    if (process.env.AGLIT_PLAYWRIGHT_PATH) {
      candidates.push(process.env.AGLIT_PLAYWRIGHT_PATH);
    }

    const appPath = PathManager.getAppInstallationPath();
    const workspaceRoot = PathManager.findWorkspaceRoot?.() ?? null;

    const candidatePaths = [
      path.join(appPath, 'packages/desktop-app/node_modules/playwright'),
      path.join(appPath, 'desktop-app/node_modules/playwright'),
      path.join(appPath, 'node_modules/playwright'),
      path.join(appPath, 'resources/app/node_modules/playwright'),
      path.join(appPath, 'app/node_modules/playwright'),
      path.join(appPath, 'app.asar.unpacked/node_modules/playwright'),
      path.join(appPath, 'app.asar/node_modules/playwright'),
      path.join(appPath, '..', 'node_modules/playwright'),
    ];

    for (const candidate of candidatePaths) {
      candidates.push(candidate);
    }

    if (workspaceRoot) {
      candidates.push(path.join(workspaceRoot, 'packages/desktop-app/node_modules/playwright'));
      candidates.push(path.join(workspaceRoot, 'node_modules/playwright'));
    }

    for (const candidate of candidates) {
      if (!candidate) {
        continue;
      }

      const normalized = path.resolve(candidate);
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

    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const module = require('playwright');
      console.log('🔍 [BrowserService] Falling back to default Playwright module resolution');
      return module;
    } catch (error) {
      throw new Error(
        `Unable to locate a Playwright installation for browser automation: ${error instanceof Error ? error.message : error}`
      );
    }
  }

  /**
   * Get Playwright module and ensure browsers are installed
   */
  private async getPlaywrightModuleSafe(): Promise<typeof import('playwright')> {
    return this.getPlaywrightModule();
  }

  /**
   * Get the Playwright browsers path (bundled or fallback to cache)
   */
  /**
   * Ensure Playwright browsers are installed
   * This checks bundled browsers first, then falls back to user cache
   */
  private async ensurePlaywrightBrowsersInstalled(): Promise<void> {
    return;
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

  private findLatestSessionId(agentId: string, browserId?: string): string | undefined {
    const normalizedBrowserId = browserId ? this.normalizeBrowserId(browserId) : undefined;
    let latestSessionId: string | undefined;
    let latestTimestamp = -Infinity;

    for (const session of this.sessions.values()) {
      if (session.agentId !== agentId) {
        continue;
      }

      if (
        normalizedBrowserId &&
        this.normalizeBrowserId(session.browserId) !== normalizedBrowserId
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
    browserId: string
  ): void {
    if (!agentId || !sessionId) {
      return;
    }
    const resolvedBrowserId =
      typeof browserId === 'string' && browserId.trim().length > 0
        ? browserId.trim()
        : this.generateBrowserId();
    const normalizedBrowserId = this.normalizeBrowserId(resolvedBrowserId);
    let browserMap = this.agentActiveSessions.get(agentId);
    if (!browserMap) {
      browserMap = new Map();
      this.agentActiveSessions.set(agentId, browserMap);
    }
    browserMap.set(normalizedBrowserId, sessionId);
  }

  private refreshAgentActiveSession(agentId: string): void {
    const browserMap = new Map<string, string>();
    for (const session of this.sessions.values()) {
      if (session.agentId !== agentId) {
        continue;
      }
      const normalizedBrowserId = this.normalizeBrowserId(session.browserId);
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

  getLatestSessionIdForAgent(agentId: string, browserId?: string): string | undefined {
    if (!agentId) {
      return undefined;
    }

    const normalizedBrowserId = this.normalizeBrowserId(browserId);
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
    browserId?: string
  ): string | undefined {
    const normalizedBrowserId = this.normalizeBrowserId(browserId);

    if (requestedSessionId) {
      if (agentId) {
        let map = this.agentActiveSessions.get(agentId);
        if (!map) {
          map = new Map();
          this.agentActiveSessions.set(agentId, map);
        }
        map.set(normalizedBrowserId, requestedSessionId);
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
    browserId?: string
  ): BrowserSession | undefined {
    const resolvedSessionId = this.resolveSessionIdForAgent(agentId, requestedSessionId, browserId);
    if (!resolvedSessionId) {
      return undefined;
    }

    const session = this.findSession(resolvedSessionId, agentId);
    if (session) {
      this.updateAgentActiveSession(agentId, session.sessionId, session.browserId);
    }
    return session;
  }

  /**
   * Acquire a debugging port for a session, ensuring uniqueness across processes.
   */
  private async acquireDebuggingPort(internalSessionId: string): Promise<number> {
    return BrowserService.runWithPortLock(async () => {
      let port = BrowserService.nextAvailablePort;
      const maxAttempts = BrowserService.MAX_DEBUG_PORT - BrowserService.REMOTE_DEBUG_PORT + 1;

      for (let attempts = 0; attempts < maxAttempts; attempts++) {
        if (port > BrowserService.MAX_DEBUG_PORT) {
          port = BrowserService.REMOTE_DEBUG_PORT;
        }

        if (BrowserService.activeDebuggingPorts.has(port)) {
          port++;
          continue;
        }

        if (!(await this.isPortAvailable(port))) {
          port++;
          continue;
        }

        BrowserService.activeDebuggingPorts.add(port);
        BrowserService.nextAvailablePort = port + 1;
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
    const previousLock = BrowserService.portLock;
    BrowserService.portLock = previousLock.then(() => waitForRelease);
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

    BrowserService.activeDebuggingPorts.delete(port);
    this.sessionPorts.delete(internalSessionId);

    if (port < BrowserService.nextAvailablePort) {
      BrowserService.nextAvailablePort = Math.max(port, BrowserService.REMOTE_DEBUG_PORT);
    }
  }

  private registerExistingDebuggingPort(internalSessionId: string, port: number): void {
    if (!BrowserService.activeDebuggingPorts.has(port)) {
      BrowserService.activeDebuggingPorts.add(port);
    }
    this.sessionPorts.set(internalSessionId, port);
    if (BrowserService.nextAvailablePort <= port) {
      BrowserService.nextAvailablePort = port + 1;
    }
  }

  /**
   * Get session folder path using StorageManager
   */
  private getSessionFolderPath(sessionId: string, agentId: string, browserId: string): string {
    if (!agentId) {
      throw new Error('Agent ID is required for browser session management');
    }
    const normalizedBrowserId = this.normalizeBrowserId(browserId);
    return this.storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'browsers', normalizedBrowserId],
      { ensureDirectory: true }
    );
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

      for (const allowedPattern of allowedOrigins) {
        if (allowedPattern.includes('*')) {
          const regexPattern = allowedPattern.replace(/\./g, '\\.').replace(/\*/g, '.*');
          const regex = new RegExp(`^${regexPattern}$`);

          if (regex.test(requestOrigin) || regex.test(url)) {
            return true;
          }
        } else {
          if (requestOrigin === allowedPattern || url.startsWith(allowedPattern)) {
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
    browserId?: string
  ): Promise<BrowserSession> {
    if (!agentId) {
      throw new Error('Agent ID is required for browser session management');
    }

    const normalizedBrowserId = this.normalizeBrowserId(browserId);
    const internalSessionId = this.buildInternalSessionId(sessionId, agentId);
    let existingSession = this.sessions.get(internalSessionId);
    const requestedRuntimeRaw = options.runtime;
    const isSelfBrowserId = normalizedBrowserId.startsWith('aglit-self');
    const preferSelfRuntime = !requestedRuntimeRaw && isSelfBrowserId;
    const normalizedRequestedRuntime: BrowserRuntime =
      requestedRuntimeRaw === 'electron'
        ? 'electron'
        : requestedRuntimeRaw === 'aglit-self' || preferSelfRuntime
          ? 'aglit-self'
          : 'chrome';
    const runtime: BrowserRuntime = normalizedRequestedRuntime;
    const isChromeRuntime = runtime === 'chrome';

    if (existingSession) {
      if (this.normalizeBrowserId(existingSession.browserId) !== normalizedBrowserId) {
        console.log(
          `ℹ️ [BrowserService] Session ${sessionId} belongs to browser ${existingSession.browserId}; rekeying active session mapping for agent ${agentId} -> ${normalizedBrowserId}`
        );
        existingSession.browserId = normalizedBrowserId;
      }

      const existingRuntime = existingSession.runtime;

      if (requestedRuntimeRaw && normalizedRequestedRuntime !== existingRuntime) {
        console.log(
          `🔁 [BrowserService] Closing session ${sessionId} for runtime switch: ${existingRuntime} → ${normalizedRequestedRuntime}`
        );
        await this.closeSession(sessionId, agentId).catch(closeError => {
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
      forkProfile: forkProfileOption,
      displayNumber, // Which display/screen to open the window on
    } = options;

    let forkProfile = typeof forkProfileOption === 'boolean' ? forkProfileOption : undefined;

    const toolTimeout = Math.min(timeoutMs, BrowserService.TOOL_TIMEOUT_MS);

    let allowedOrigins = optionsAllowedOrigins;
    let loadedBrowserProfile: BrowserProfile | null = null;

    if (browserProfileId) {
      try {
        loadedBrowserProfile = await this.browserProfileService.getProfile(browserProfileId);
        if (loadedBrowserProfile) {
          if (forkProfile === undefined) {
            const sharedSetting = loadedBrowserProfile.settings?.sessionOptions?.sharedProfileData;
            forkProfile = sharedSetting === false;
          }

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
      forkProfile = !browserProfileId;
    }

    const selfAutomationAppId =
      runtime === 'aglit-self'
        ? this.resolveSelfAutomationAppId(normalizedBrowserId, options)
        : undefined;

    if (runtime === 'aglit-self') {
      return this.attachToSelfRuntime({
        agentId,
        sessionId,
        browserId: normalizedBrowserId,
        internalSessionId,
        timeoutMs,
        allowedOrigins,
        sessionPath,
        appId: selfAutomationAppId ?? 'default',
      });
    }

    const {
      sessionPath: sessionProfilePath,
      sourceProfilePath,
      forked: profileForked,
    } = await this.prepareSessionProfile(sessionId, agentId, browserProfileId, forkProfile);

    let existingChrome: ChromeProcessInfo | null = null;

    if (isChromeRuntime) {
      existingChrome = await this.findChromeProcessForProfile(sessionProfilePath);

      if (existingChrome && existingChrome.debuggingPort === undefined) {
        console.warn(
          `⚠️ [BrowserService] Found Chrome process for ${sessionId} but could not determine debugging port. Terminating for clean relaunch.`
        );
        await this.killChromeProcess(existingChrome.pid, sessionProfilePath);
        await this.delay(1000);
        existingChrome = null;
      }
    }

    let debuggingPort: number | undefined;
    if (isChromeRuntime) {
      if (existingChrome?.debuggingPort !== undefined) {
        debuggingPort = existingChrome.debuggingPort;
        this.registerExistingDebuggingPort(internalSessionId, debuggingPort);
      } else {
        debuggingPort = await this.acquireDebuggingPort(internalSessionId);
      }
    }

    // Attempt to reconnect to an existing Chrome process when possible
    if (isChromeRuntime && existingChrome && debuggingPort !== undefined) {
      console.log(
        `🔄 [BrowserService] Reusing Chrome process (PID: ${existingChrome.pid}) for session ${sessionId} on port ${debuggingPort}`
      );

      try {
        const playwrightModule = await this.getPlaywrightModuleSafe();
        const chromiumLauncher = playwrightModule.chromium;

        const waitTimeout = Math.max(timeoutMs, 45000);
        const wsEndpoint = await this.waitForChromeReady(debuggingPort, waitTimeout);
        const browser = await chromiumLauncher.connectOverCDP(wsEndpoint);

        let context = browser.contexts()[0];
        if (!context) {
          context = await browser.newContext();
        }

        let page = context.pages()[0];
        if (!page) {
          page = await context.newPage();
        }

        context.setDefaultTimeout(timeoutMs);
        context.setDefaultNavigationTimeout(timeoutMs);
        page.setDefaultTimeout(timeoutMs);

        const session: BrowserSession = {
          browser,
          context,
          page,
          sessionId,
          browserId: normalizedBrowserId,
          internalSessionId,
          browserProfileId,
          networkLogs: [],
          consoleLogs: [],
          userActions: [],
          agentId,
          createdAt: new Date(),
          runtime,
          browserPid: existingChrome.pid,
          debuggingPort,
          tracingSupported: false,
          tracingActive: false,
          latestScreenshotPath: this.readLatestScreenshotPath(sessionPath) ?? undefined,
          devtoolsShown: false,
          startInFocus,
          previousFrontmostProcess: null,
          needsWarmupFocus: false,
          electronLogs: [],
          electronLogListeners: {},
          profileForked,
          sessionProfilePath,
          profileSourcePath: sourceProfilePath,
          networkBlockingEnabled: false,
          networkBlockingAllowedOrigins: null,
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
        await this.setupNativeTracing(session);

        await this.setupNetworkBlocking(session, allowedOrigins);

        await this.registerProfileSessionStart(session);

        console.log(
          `✅ [BrowserService] Reconnected to existing Chrome process: ${sessionId} (port: ${debuggingPort})`
        );

        return session;
      } catch (reconnectError) {
        console.warn(
          `⚠️ [BrowserService] Failed to reconnect to existing Chrome process: ${reconnectError}. Terminating and relaunching.`
        );
        this.releaseDebuggingPort(internalSessionId);
        await this.killChromeProcess(existingChrome.pid, sessionProfilePath);
        await this.delay(1000);
        debuggingPort = await this.acquireDebuggingPort(internalSessionId);
        existingChrome = null;
      }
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

        const commonArgs = [
          '--disable-background-timer-throttling',
          '--disable-backgrounding-occluded-windows',
          '--disable-renderer-backgrounding',
          '--auto-open-devtools-for-tabs',
          `--window-size=${BrowserService.DEFAULT_WINDOW_BOUNDS.width},${BrowserService.DEFAULT_WINDOW_BOUNDS.height}`,
        ];

        const chromiumLauncher = playwrightModule.chromium;
        if (!chromiumLauncher) {
          throw new Error(
            'Chromium launcher not available in the Playwright module. Please ensure Playwright is installed correctly.'
          );
        }

        const recordingsDir = path.join(sessionPath, 'recordings');
        try {
          await fs.promises.mkdir(recordingsDir, { recursive: true });
        } catch (mkdirError) {
          console.warn(
            `⚠️ [BrowserService] Unable to ensure recordings directory for ${sessionId}:`,
            mkdirError
          );
        }

        const buildLaunchOptions = (executable: string) => ({
          headless: false,
          executablePath: executable,
          args: [`--remote-debugging-port=${debuggingPort}`, ...commonArgs],
          useWebSocket: true,
          viewport: null, // Use full window size
          recordVideo: {
            dir: recordingsDir,
            size: { width: 1280, height: 720 },
          },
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
        page = context.pages()[0] || (await context.newPage());
        const launchedBrowser = context.browser();
        if (launchedBrowser) {
          browser = launchedBrowser;
        }
      }

      const perOperationTimeout = Math.min(timeoutMs, BrowserService.TOOL_TIMEOUT_MS);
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
        browserId: normalizedBrowserId,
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

      console.log(`📋 [BrowserService] Session created with on-demand trace analysis mode`);

      // Navigate to last URL if reopening a previous session
      if (lastUrl) {
        console.log(`🌐 [BrowserService] Restoring session to last URL: ${lastUrl}`);
        page.goto(lastUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(error => {
          console.warn(`⚠️ [BrowserService] Failed to restore last URL: ${error}`);
        });
      }

      await this.setupNetworkBlocking(session, allowedOrigins);

      await this.registerProfileSessionStart(session);

      if (isChromeRuntime) {
        console.log(
          `✅ [BrowserService] Browser session ready: ${sessionId} (port: ${debuggingPort})`
        );
      } else {
        console.log(`✅ [BrowserService] Electron session ready: ${sessionId}`);
      }

      void this.startLiveStream(session).catch(error => {
        console.warn(
          `⚠️ [BrowserService] Failed to initialize live stream for session ${sessionId}:`,
          error
        );
      });

      // Auto-start screen recording using macOS screencapture (separate process, non-blocking)
      const shouldStartNativeRecording = process.platform === 'darwin';
      if (shouldStartNativeRecording) {
        try {
          await this.startScreenRecording(sessionId, session.agentId);
          console.log(
            `🎥 [BrowserService] Auto-started screen recording for session: ${sessionId}`
          );
        } catch (recordingError) {
          console.warn(
            `⚠️ [BrowserService] Failed to auto-start screen recording for session ${sessionId}:`,
            recordingError
          );
          // Don't fail session creation if recording fails
        }
      }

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
   * Create a new macOS Space and return its index
   */
  private async createNewSpace(): Promise<number | null> {
    if (process.platform !== 'darwin') {
      return null;
    }

    try {
      // Use Mission Control to create a new Space
      await execFileAsync('osascript', [
        '-e',
        'tell application "System Events" to tell process "Dock"',
        '-e',
        'set frontmost to true',
        '-e',
        'keystroke "F3" using {control down}',
        '-e',
        'delay 0.5',
        '-e',
        'click button 1 of group 1 of group 1', // Click "Add Desktop" button
        '-e',
        'delay 0.5',
        '-e',
        'keystroke "F3" using {control down}', // Exit Mission Control
        '-e',
        'end tell',
      ]);

      console.log('✅ [BrowserService] Created new macOS Space');

      // Get the count of Spaces to determine the new Space number
      const { stdout } = await execFileAsync('osascript', [
        '-e',
        'tell application "System Events" to tell process "Dock"',
        '-e',
        'return count of list 1 of group 1 of group 1',
        '-e',
        'end tell',
      ]);

      const spaceCount = parseInt(stdout.trim(), 10);
      return isNaN(spaceCount) ? null : spaceCount;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to create new Space: ${error}`);
      return null;
    }
  }

  /**
   * Get window position arguments for a specific display
   */
  private getDisplayWindowPosition(displayNumber?: number): string[] {
    if (displayNumber === undefined || displayNumber === 0) {
      // Use primary display with maximized window
      return ['--start-maximized'];
    }

    try {
      const displays = screen.getAllDisplays();

      if (displayNumber >= displays.length) {
        console.warn(
          `⚠️ [BrowserService] Display ${displayNumber} not found, using primary display`
        );
        return ['--start-maximized'];
      }

      const targetDisplay = displays[displayNumber];
      const { x, y, width, height } = targetDisplay.bounds;

      // Position window on the target display
      return [`--window-position=${x},${y}`, `--window-size=${width},${height}`];
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to get display bounds: ${error}`);
      return ['--start-maximized'];
    }
  }

  /**
   * Move Chrome window to a specific macOS Space
   */
  private async moveWindowToSpace(spaceNumber: number): Promise<void> {
    if (process.platform !== 'darwin') {
      return;
    }

    try {
      // Wait a moment for the window to appear
      await new Promise(resolve => setTimeout(resolve, 1000));

      // Use Accessibility API to move the window
      await execFileAsync('osascript', [
        '-e',
        'tell application "System Events"',
        '-e',
        `set theWindows to windows of application process "Google Chrome"`,
        '-e',
        'if (count of theWindows) > 0 then',
        '-e',
        'set theWindow to item 1 of theWindows',
        '-e',
        `set value of attribute "AXFullScreen" of theWindow to false`,
        '-e',
        'end if',
        '-e',
        'end tell',
        '-e',
        'tell application "System Events" to tell process "Dock"',
        '-e',
        'keystroke "F3" using {control down}',
        '-e',
        'delay 0.5',
        '-e',
        'end tell',
        '-e',
        `delay 0.2`,
        '-e',
        'tell application "System Events"',
        '-e',
        'keystroke "F3" using {control down}',
        '-e',
        'end tell',
      ]);

      console.log(`✅ [BrowserService] Moved window to Space ${spaceNumber}`);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to move window to Space: ${error}`);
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

  /**
   * Launch Chrome in the background on macOS and attach via CDP
   */
  private async launchMacBackgroundChrome(params: {
    chromePath: string;
    sessionProfilePath: string;
    debuggingPort: number;
    timeoutMs: number;
    commonArgs: string[];
    previousFrontmostProcess: string | null;
    chromiumLauncher: (typeof import('playwright'))['chromium'];
    displayNumber?: number;
  }): Promise<{ browser: Browser; context: BrowserContext; page: Page }> {
    const {
      chromePath,
      sessionProfilePath,
      debuggingPort,
      timeoutMs,
      commonArgs,
      previousFrontmostProcess,
      chromiumLauncher,
      displayNumber,
    } = params;

    if (process.platform !== 'darwin') {
      throw new Error('launchMacBackgroundChrome can only be used on macOS');
    }

    const chromeAppPath = path.dirname(path.dirname(path.dirname(chromePath)));
    const displayArgs = this.getDisplayWindowPosition(displayNumber);

    if (displayNumber !== undefined && displayNumber > 0) {
      console.log(`🖥️ [BrowserService] Opening browser on display ${displayNumber}`);
    }

    const chromeArgs = [
      `--remote-debugging-port=${debuggingPort}`,
      `--user-data-dir=${sessionProfilePath}`,
      '--no-first-run',
      '--no-default-browser-check',
      ...displayArgs, // Use display-specific positioning
      ...commonArgs,
    ];

    try {
      // Use -n flag to create a new Chrome instance for this session
      // Each session gets its own isolated Chrome process with unique profile and debugging port
      await execFileAsync('open', ['-g', '-j', '-n', '-a', chromeAppPath, '--args', ...chromeArgs]);
      console.log(`🌙 [BrowserService] Launched Chrome via open -g on port ${debuggingPort}`);
    } catch (error) {
      console.error(`❌ [BrowserService] Failed to launch Chrome in background: ${error}`);
      throw error;
    }

    // Focus restoration removed - let user manage window focus manually

    const waitTimeout = Math.max(timeoutMs, 45000);
    const wsEndpoint = await this.waitForChromeReady(debuggingPort, waitTimeout);
    const browser = await chromiumLauncher.connectOverCDP(wsEndpoint);

    let context = browser.contexts()[0];
    if (!context) {
      context = await browser.newContext();
    }

    let page = context.pages()[0];
    if (!page) {
      page = await context.newPage();
    }

    // Viewport size automatically matches window size when viewport: null is set

    context.setDefaultTimeout(timeoutMs);
    context.setDefaultNavigationTimeout(timeoutMs);
    page.setDefaultTimeout(timeoutMs);

    return { browser, context, page };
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

  private resolveSelfAutomationAppId(browserId: string, options?: BrowserSecurityOptions): string {
    if (options?.selfAutomationAppId) {
      return PathManager.normalizeSelfAutomationAppId(options.selfAutomationAppId);
    }

    if (browserId?.toLowerCase().startsWith('aglit-self')) {
      const parts = browserId.split(':');
      if (parts.length > 1) {
        return PathManager.normalizeSelfAutomationAppId(parts.slice(1).join(':'));
      }
    }

    return 'default';
  }

  private readSelfAutomationConfig(appId: string): SelfAutomationConfig | null {
    try {
      const configPath = PathManager.getSelfAutomationConfigPath(appId);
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
      console.warn('⚠️ [BrowserService] Failed to read self-automation config:', error);
      return null;
    }
  }

  private async attachToSelfRuntime(params: {
    agentId: string;
    sessionId: string;
    browserId: string;
    internalSessionId: string;
    timeoutMs: number;
    allowedOrigins?: string[] | null;
    sessionPath: string;
    appId: string;
  }): Promise<BrowserSession> {
    const config = this.readSelfAutomationConfig(params.appId);
    if (!config) {
      throw new Error(
        `Self automation runtime is not configured for app "${params.appId}". Launch the corresponding desktop app with self automation enabled to attach.`
      );
    }

    const playwrightModule = await this.getPlaywrightModuleSafe();
    const chromiumLauncher = playwrightModule.chromium;

    const waitTimeout = Math.max(params.timeoutMs, 45000);
    const wsEndpoint = await this.waitForChromeReady(
      config.port,
      waitTimeout,
      config.host,
      config.token
    );
    const browser = await chromiumLauncher.connectOverCDP(wsEndpoint);

    let context = browser.contexts()[0];
    if (!context) {
      context = await browser.newContext();
    }

    let page = context.pages()[0];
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
      browserId: params.browserId,
      internalSessionId: params.internalSessionId,
      networkLogs: [],
      consoleLogs: [],
      userActions: [],
      agentId: params.agentId,
      createdAt: new Date(),
      runtime: 'aglit-self',
      browserPid: config.pid,
      debuggingPort: config.port,
      tracingSupported: false,
      tracingActive: false,
      latestScreenshotPath: this.readLatestScreenshotPath(params.sessionPath) ?? undefined,
      devtoolsShown: false,
      startInFocus: true,
      previousFrontmostProcess: null,
      needsWarmupFocus: false,
      electronLogs: [],
      electronLogListeners: {},
      profileForked: false,
      sessionProfilePath: undefined,
      profileSourcePath: undefined,
      networkBlockingEnabled: false,
      networkBlockingAllowedOrigins: null,
      selfAutomationAppId: params.appId,
    };

    this.registerSessionInstance(session);
    this.updateAgentActiveSession(params.agentId, params.sessionId, params.browserId);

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
      `🤝 [BrowserService] Attached to self automation session ${params.sessionId} for app "${params.appId}" (${config.host}:${config.port})`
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
    width: ${BrowserService.DEFAULT_WINDOW_BOUNDS.width},
    height: ${BrowserService.DEFAULT_WINDOW_BOUNDS.height},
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

    const previousProcess = session.previousFrontmostProcess;
    if (!previousProcess) {
      return;
    }

    try {
      await session.page.bringToFront();
    } catch (error) {
      console.warn('⚠️ [BrowserService] Unable to temporarily focus browser:', error);
      return;
    }

    const focusDuration = Math.max(0, BrowserService.WARMUP_FOCUS_DURATION_MS);

    // Make warmup focus blocking to ensure browser stays in focus during recording/streaming setup
    console.log(
      `🎯 [BrowserService] Keeping browser in focus for ${focusDuration}ms to ensure recording stability`
    );
    if (focusDuration > 0) {
      await this.delay(focusDuration);
    }

    // Focus restoration removed - let user manage window focus manually
  }

  // Focus restoration methods removed - let user manage window focus manually

  /**
   * Navigate to a URL and return basic result
   */
  async navigateToUrl(
    sessionId: string,
    browserId: string | undefined,
    url: string,
    options: BrowserSecurityOptions = {},
    agentId: string,
    retryAttempt: number = 0
  ): Promise<BrowserNavigationResult> {
    const normalizedBrowserId = this.normalizeBrowserId(browserId);
    let lastKnownAgentId: string | undefined = agentId;

    const attemptNavigation = async () => {
      const session = await this.getOrCreateSession(
        sessionId,
        options,
        agentId,
        normalizedBrowserId
      );
      lastKnownAgentId = session.agentId;

      await this.prepareWarmupFocus(session);

      // Sync to truly active page before navigating
      await this.syncToTrulyActivePage(session);

      console.log(`🌐 [BrowserService] Navigating to: ${url}`);

      const navigationTimeout = Math.min(
        typeof options.timeoutMs === 'number'
          ? options.timeoutMs
          : BrowserService.DEFAULT_NAVIGATION_TIMEOUT_MS,
        BrowserService.TOOL_TIMEOUT_MS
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
      const postNavDelay = BrowserService.POST_NAVIGATION_FOCUS_DELAY_MS;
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

      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.browserId);

      // Create session folder if it doesn't exist
      await fs.promises.mkdir(sessionPath, { recursive: true });

      // Save basic page data including screenshot (network logs captured asynchronously)
      await this.saveBasicPageMetadata(session, sessionPath, url);

      console.log(`✅ [BrowserService] Navigation completed: ${title || currentUrl}`);

      return { title, currentUrl, sessionPath };
    };

    try {
      const { title, currentUrl, sessionPath } = await attemptNavigation();

      return {
        sessionId,
        url: currentUrl,
        title,
        success: true,
        sessionPath,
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

    const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.browserId);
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

  async startManualCaptureSession(sessionId: string): Promise<void> {
    const session = this.requireSession(sessionId);
    if (this.manualCaptureSessions.has(sessionId)) {
      console.log(`ℹ️ [BrowserService] Manual capture already active for session ${sessionId}`);
      return;
    }
    this.manualCaptureSessions.set(sessionId, {
      startedAt: Date.now(),
      browserId: session.browserId,
    });
    console.log(`🎬 [BrowserService] Manual capture started for session ${sessionId}`);
  }

  async completeManualCaptureSession(
    sessionId: string,
    url?: string
  ): Promise<ManualCaptureArtifacts> {
    if (!this.manualCaptureSessions.has(sessionId)) {
      throw new Error(
        'No manual capture is active for this browser session. Call 1p_browser_start_capture first.'
      );
    }
    const session = this.requireSession(sessionId);
    const { capturePath, traceZipPath } = await this.saveFullPageCapture(sessionId, url);

    if (session.tracingSupported && session.tracingActive) {
      try {
        await this.takeTraceSnapshot(sessionId);
      } catch (error) {
        console.warn(
          `⚠️ [BrowserService] Failed to capture trace snapshot after manual capture for ${sessionId}:`,
          error
        );
      }
    }

    const artifacts = await this.describeManualCaptureArtifacts(session, capturePath, traceZipPath);
    this.manualCaptureSessions.delete(sessionId);
    return artifacts;
  }

  /**
   * Trigger background page capture (fire-and-forget)
   * Use this helper in browser tools after state-changing operations
   */
  triggerBackgroundCapture(sessionId: string, url?: string, toolName?: string): void {
    (async () => {
      try {
        const logPrefix = toolName ? `[${toolName}]` : '[BackgroundCapture]';
        console.log(`📄 ${logPrefix} Starting background capture for session: ${sessionId}`);
        const session = this.requireSession(sessionId);
        const sessionPath = this.getSessionFolderPath(
          sessionId,
          session.agentId,
          session.browserId
        );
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
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.browserId);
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
   * Trigger an on-demand trace dump for analysis (called by browser_analyze tool)
   */
  async triggerAnalysisTraceDump(sessionId: string): Promise<string | null> {
    const session = this.findSession(sessionId);
    if (!session) {
      console.warn(`⚠️ [BrowserService] Session not found for analysis trace dump: ${sessionId}`);
      return null;
    }

    try {
      console.log(`🔍 [BrowserService] Triggering analysis trace dump for session: ${sessionId}`);

      // Take trace dump (creates trace files)
      await this.takePeriodicTraceDump(sessionId);

      // Extract network data directly to session root for analysis
      console.log(`📋 [BrowserService] Extracting network request files for analysis...`);
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.browserId);
      await this.saveNetworkRequests(session, sessionPath);

      // Return the session path which contains network-requests folder
      return sessionPath;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Analysis trace dump failed for ${sessionId}:`, error);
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
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.browserId);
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
        const extractedFiles = await fs.promises.readdir(tempExtractDir);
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
      const allFiles = await fs.promises.readdir(sourceDir);

      // Look for trace.json or other common Playwright trace files
      const traceJsonPath = path.join(sourceDir, 'trace.json');
      const traceNetworkPath = path.join(sourceDir, 'trace.network');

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
      if (zipFiles.length > BrowserService.MAX_TRACE_FILES) {
        const filesToDelete = zipFiles
          .sort((a, b) => a.mtime.getTime() - b.mtime.getTime())
          .slice(0, zipFiles.length - BrowserService.MAX_TRACE_FILES);

        for (const file of filesToDelete) {
          await fs.promises.unlink(file.path);
          console.log(`🗑️ [BrowserService] Cleaned up old trace file: ${path.basename(file.path)}`);
        }
      }

      // Clean up old screenshots
      const screenshotsDir = path.join(targetDir, 'screenshots');
      if (await this.fileExists(screenshotsDir)) {
        const screenshots = await this.getFilesByPattern(screenshotsDir, /\.(png|jpg|jpeg)$/);
        if (screenshots.length > BrowserService.MAX_SCREENSHOT_FILES) {
          const filesToDelete = screenshots
            .sort((a, b) => a.mtime.getTime() - b.mtime.getTime())
            .slice(0, screenshots.length - BrowserService.MAX_SCREENSHOT_FILES);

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
        if (actionFiles.length > BrowserService.MAX_ACTION_FILES) {
          const filesToDelete = actionFiles
            .sort((a, b) => a.mtime.getTime() - b.mtime.getTime())
            .slice(0, actionFiles.length - BrowserService.MAX_ACTION_FILES);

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
        if (networkFiles.length > BrowserService.MAX_NETWORK_FILES) {
          const filesToDelete = networkFiles
            .sort((a, b) => a.mtime.getTime() - b.mtime.getTime())
            .slice(0, networkFiles.length - BrowserService.MAX_NETWORK_FILES);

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
    browserId: string,
    url: string,
    agentId: string
  ): Promise<string> {
    const sessionPath = this.getSessionFolderPath(sessionId, agentId, browserId);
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
   * Get folder structure description for browser captures analysis
   * Returns a mapping of folder/file paths to their descriptions
   */
  getCapturesFolderStructureDescription(): Record<string, string> {
    return {
      'history/': 'Root history directory containing all page visit captures',
      'history/{number}-{timestamp}-{domain}/':
        'Individual page capture folder with sequential number, timestamp, and domain',
      'history/{capture}/network-requests/':
        'Directory containing individual HTTP request/response files',
      'history/{capture}/network-requests/{number}-{method}-{url}.txt':
        'Individual network request file with complete REQUEST and RESPONSE sections plus metadata',
      'history/{capture}/index.html': 'Complete HTML content of the captured page',
      'history/{capture}/page-metadata.json':
        'Page metadata including title, URL, timestamp, and viewport info',
      'history/{capture}/console-logs.json': 'JavaScript console logs and errors from the page',
      'history/{capture}/external-asset-references.json':
        'References to external assets and resources',
      'history/{capture}/styles/': 'CSS files and stylesheets extracted from the page',
      'history/{capture}/scripts/': 'JavaScript files extracted from the page',
      'history/{capture}/images/': 'Image files referenced or embedded in the page',
      'history/{capture}/resources/': 'Other resources like fonts, manifests, etc.',
    };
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
   * @param forkProfile - If true, clone profile data to isolated session directory instead of using shared profile
   */
  private async prepareSessionProfile(
    sessionId: string,
    agentId: string,
    browserProfileId?: string,
    forkProfile: boolean = false
  ): Promise<{ sessionPath: string; sourceProfilePath?: string; forked: boolean }> {
    if (!agentId) {
      throw new Error('Agent ID is required for browser session management');
    }

    // If a browser profile is specified
    if (browserProfileId) {
      try {
        // Fork mode: Clone profile data to isolated session directory
        if (forkProfile) {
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
        }

        // Shared mode: Use persistent profile directory (original behavior)
        const profileDataPath =
          this.browserProfileService.getProfileDataDirectory(browserProfileId);
        const browserProfilePath = path.join(profileDataPath, 'browser-data');
        await fs.promises.mkdir(browserProfilePath, { recursive: true });
        console.log(
          `🔄 [BrowserService] Using persistent profile directory: ${browserProfilePath}`
        );
        return {
          sessionPath: browserProfilePath,
          sourceProfilePath: browserProfilePath,
          forked: false,
        };
      } catch (error) {
        console.warn(
          `⚠️ [BrowserService] Failed to use browser profile directory, falling back to temporary: ${error}`
        );
      }
    }

    // Fallback to temporary session-specific profile (no persistence)
    const sessionProfilePath = this.storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'browser', 'profile'],
      { ensureDirectory: true }
    );
    console.log(
      `🔄 [BrowserService] Using session directory for profile data: ${sessionProfilePath}`
    );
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
      if (session.consoleLogs.length > BrowserService.MAX_CONSOLE_LOGS) {
        session.consoleLogs.shift();
      }

      this.emitConsoleStream(session, logEntry);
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
        if (session.networkLogs.length > BrowserService.MAX_NETWORK_LOGS) {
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

      if (session.networkLogs.length > BrowserService.MAX_NETWORK_LOGS) {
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

      const overflow = session.electronLogs!.length - BrowserService.MAX_CONSOLE_LOGS;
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

  private getNextConsoleSequence(sessionId: string): number {
    const next = (this.consoleStreamSequences.get(sessionId) ?? 0) + 1;
    this.consoleStreamSequences.set(sessionId, next);
    return next;
  }

  private emitConsoleStream(session: BrowserSession, entry: ConsoleLogEntry): void {
    const sequence = this.getNextConsoleSequence(session.sessionId);
    const subscribers = this.consoleStreamSubscribers.get(session.sessionId);
    if (!subscribers || subscribers.size === 0) {
      return;
    }

    for (const handler of subscribers) {
      try {
        handler({ sequence, entry });
      } catch (error) {
        console.warn(
          `⚠️ [BrowserService] Console stream handler failed for ${session.sessionId}:`,
          error
        );
      }
    }
  }

  async startConsoleStream(
    sessionId: string,
    handler: (frame: BrowserConsoleStreamFrame) => void,
    options?: BrowserConsoleStreamOptions
  ): Promise<() => void> {
    const session = this.requireSession(sessionId);
    const includeHistory = options?.includeHistory !== false;
    const historyLimit = options?.historyLimit ?? 200;
    const sessionKey = session.sessionId;

    let subscribers = this.consoleStreamSubscribers.get(sessionKey);
    if (!subscribers) {
      subscribers = new Set();
      this.consoleStreamSubscribers.set(sessionKey, subscribers);
    }
    subscribers.add(handler);

    if (includeHistory && session.consoleLogs.length > 0) {
      const startIndex = Math.max(0, session.consoleLogs.length - historyLimit);
      let sequence = this.consoleStreamSequences.get(sessionKey) ?? 0;
      for (let index = startIndex; index < session.consoleLogs.length; index++) {
        const entry = session.consoleLogs[index];
        sequence += 1;
        try {
          handler({ sequence, entry, isReplay: true });
        } catch (error) {
          console.warn(
            `⚠️ [BrowserService] Console stream handler failed while replaying history for ${sessionId}:`,
            error
          );
        }
      }
      this.consoleStreamSequences.set(sessionKey, sequence);
    }

    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;

      const registered = this.consoleStreamSubscribers.get(sessionKey);
      if (!registered) {
        return;
      }
      registered.delete(handler);
      if (registered.size === 0) {
        this.consoleStreamSubscribers.delete(sessionKey);
      }
    };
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

  /**
   * Take a periodic trace dump (similar to snapshot but optimized for real-time use)
   */
  private async takePeriodicTraceDump(sessionId: string): Promise<void> {
    const session = this.findSession(sessionId);
    if (!session) {
      return; // Session might have been closed
    }

    if (this.isContextClosed(session)) {
      session.tracingActive = false;
      session.tracingSupported = false;
      console.log(
        `ℹ️ [BrowserService] Browser context already closed for session ${sessionId}; skipping periodic trace dump.`
      );
      return;
    }

    try {
      const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.browserId);
      const traceDataPath = path.join(sessionPath, 'trace-data');

      // Ensure trace-data directory exists
      await fs.promises.mkdir(traceDataPath, { recursive: true });

      // Take a snapshot without stopping tracing
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('.')[0];
      const dumpPath = path.join(traceDataPath, `periodic-${timestamp}.zip`);

      const tracingReady = session.tracingSupported && session.tracingActive;

      if (tracingReady) {
        // For on-demand analysis dumps, create a lightweight trace without extraction
        // This speeds up the process significantly since we don't need the full trace data
        try {
          if (typeof session.context.tracing.stopChunk === 'function') {
            await session.context.tracing.stopChunk({ path: dumpPath });
            const stats = await fs.promises.stat(dumpPath).catch(() => null);
            if (stats) {
              console.log(
                `📝 [BrowserService] Trace chunk saved to: ${dumpPath} (${stats.size} bytes)`
              );
            }

            if (typeof session.context.tracing.startChunk === 'function') {
              await session.context.tracing.startChunk({
                title: `Session-${session.sessionId}-Agent-${session.agentId}-Analysis-${timestamp}`,
              });
            }
          } else {
            throw new Error('Tracing chunk API not available');
          }
        } catch (chunkError) {
          // Fallback to stop/start if chunk method fails
          console.log(
            `📝 [BrowserService] Chunk method failed, using fallback stop/start:`,
            chunkError
          );

          try {
            await session.context.tracing.stop({ path: dumpPath });
          } catch (stopError) {
            if (
              stopError instanceof Error &&
              /Must start tracing before stopping/i.test(stopError.message)
            ) {
              console.log(
                `ℹ️ [BrowserService] Periodic trace dump skipped; tracing never started for session ${session.sessionId}.`
              );
              session.tracingActive = false;
              session.tracingSupported = false;
              return;
            }
            throw stopError;
          }
          session.tracingActive = false;

          // Skip extraction here too for speed
          await session.context.tracing.start({
            screenshots: true,
            snapshots: true,
            sources: true,
            title: `Session-${session.sessionId}-Agent-${session.agentId}-Analysis-${timestamp}`,
          });
          session.tracingActive = true;
          session.tracingSupported = true;
        }
      } else {
        console.log(
          `ℹ️ [BrowserService] Skipping periodic trace dump for session ${sessionId} because tracing is ${session.tracingSupported ? 'inactive' : 'unsupported'}.`
        );
      }

      // Save current network and console logs for immediate analysis (screenshots available via stream frames)
      await this.saveCurrentSessionLogs(session);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Periodic trace dump failed for ${sessionId}:`, error);
    }
  }

  /**
   * Save current session logs immediately (for periodic dumps)
   */
  private async saveCurrentSessionLogs(
    session: BrowserSession,
    latestScreenshotPath?: string | null
  ): Promise<void> {
    try {
      if (typeof session.page.isClosed === 'function' && session.page.isClosed()) {
        console.log(
          `ℹ️ [BrowserService] Page already closed for session ${session.sessionId}; skipping current session log save.`
        );
        return;
      }

      const sessionPath = this.getSessionFolderPath(
        session.sessionId,
        session.agentId,
        session.browserId
      );

      const networkRequestsPath = path.join(sessionPath, 'network-requests');
      await this.prepareCleanDirectory(networkRequestsPath);
      const currentSummary = await this.writeNetworkRequestsFromSessionLogs(
        session.networkLogs,
        networkRequestsPath
      );
      await this.writeNetworkSummaryFile(networkRequestsPath, currentSummary);

      // Prepare file paths
      const networkLogsPath = path.join(sessionPath, 'network-logs.json');
      const consoleLogsPath = path.join(sessionPath, 'console-logs.json');
      const metadataPath = path.join(sessionPath, 'page-metadata.json');

      // Get current page metadata
      const title = await session.page.title();
      const currentUrl = session.page.url();
      const metadata = {
        sessionId: session.sessionId,
        agentId: session.agentId,
        title,
        url: currentUrl,
        timestamp: new Date().toISOString(),
        networkRequestsCount: 'captured_via_tracing',
        consoleLogsCount: session.consoleLogs.length,
        // Add screenshot hints for LLM
        latestScreenshot: latestScreenshotPath ? path.basename(latestScreenshotPath) : null,
        screenshotHint: latestScreenshotPath
          ? `The most recent screenshot is '${path.basename(latestScreenshotPath)}' in the trace-data/screenshots/ folder. This shows the current state of the page as of ${new Date().toISOString()}.`
          : null,
      };

      // Write all files in parallel
      await Promise.all([
        fs.promises.writeFile(
          networkLogsPath,
          JSON.stringify(session.networkLogs, null, 2),
          'utf-8'
        ),
        fs.promises.writeFile(
          consoleLogsPath,
          JSON.stringify(session.consoleLogs, null, 2),
          'utf-8'
        ),
        fs.promises.writeFile(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8'),
      ]);

      console.log(
        `📝 [BrowserService] Current session logs refreshed: network logs=${session.networkLogs.length}, network artifacts=${currentSummary.length}, console logs=${session.consoleLogs.length}`
      );
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to save current session logs:`, error);
    }
  }

  private async createCDPSession(session: BrowserSession) {
    const client = await session.context.newCDPSession(session.page);
    return client;
  }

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
      BrowserService.SCREENSHOT_TIMEOUT_MS > 0 ? BrowserService.SCREENSHOT_TIMEOUT_MS : undefined;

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

    // Convert JPEG to WebP if the path requests webp
    if (screenshotPath.endsWith('.webp')) {
      // Use quality 60 with effort 4 for fast compression that typically stays under 100KB
      // Single compression attempt instead of iterative loop for better performance
      const webpBuffer = await sharp(buffer).webp({ quality: 60, effort: 4 }).toBuffer();
      await fs.promises.writeFile(screenshotPath, webpBuffer);
    } else {
      await fs.promises.writeFile(screenshotPath, buffer);
    }

    return true;
  }

  /**
   * Set up network blocking based on allowed origins
   */
  private async resolveAllowedOriginsForSession(
    options: BrowserSecurityOptions,
    fallbackProfileId?: string
  ): Promise<string[] | null> {
    if (Array.isArray(options.allowedOrigins) && options.allowedOrigins.length > 0) {
      return [...options.allowedOrigins];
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
      return [...origins];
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
        // Silently block requests to disallowed domains
        route.abort();
      }
    });

    session.networkBlockingEnabled = true;
    session.networkBlockingAllowedOrigins = [...allowedOrigins];
    console.log(`🔒 [BrowserService] Network blocking active for session: ${session.sessionId}`);
  }

  /**
   * Get existing session
   */
  getSession(sessionId: string): BrowserSession | undefined {
    return this.findSession(sessionId);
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
      session.runtime !== 'aglit-self'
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
              timestamp: Date.now(),
              ...payload.metadata,
            };

            session.latestStreamFrame = {
              data: frameData,
              mimeType: format === 'png' ? 'image/png' : 'image/jpeg',
              capturedAt: metadata.timestamp,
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

    const screencastKey = this.resolveScreencastKey(sessionId, session.agentId);
    if (!screencastKey) {
      console.warn(
        `⚠️ [BrowserService] Cannot update screencast settings for ${sessionId} - screencast key missing`
      );
      return false;
    }

    const entry = this.screencastSessions.get(screencastKey);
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

    const results = Array.from(history.values()).map(record => {
      const activeSession = this.findSession(record.sessionId, record.agentId);
      let isActive = false;
      let currentUrl = record.lastUrl || 'about:blank';

      if (activeSession) {
        // Check if the browser process is actually still running
        isActive = this.hasLiveBrowserSession(activeSession);

        if (isActive) {
          try {
            currentUrl = activeSession.page.url();
            record.lastUrl = currentUrl;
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
      this.ensureRecordStreamMetadata(record, activeSession ?? null);

      return {
        sessionId: record.sessionId,
        agentId: record.agentId,
        browserProfileId: record.profileId,
        createdAt: record.startTime,
        endedAt: record.endTime,
        currentUrl,
        networkRequests: 'captured_via_tracing',
        consoleLogs: activeSession ? activeSession.consoleLogs.length : undefined,
        isActive,
        status: record.status,
        runtime: record.runtime,
        durationMs,
        recordingPath: record.recordingPath,
        thumbnailPath: record.thumbnailPath,
        streamId: record.streamId,
      };
    });

    // Sort newest first
    results.sort((a, b) => {
      const timeA = new Date(a.createdAt).getTime();
      const timeB = new Date(b.createdAt).getTime();
      return timeB - timeA;
    });

    return results;
  }

  /**
   * Finalize replay assets for a running session without tearing down the browser instance.
   */
  async finalizeSessionReplay(
    sessionId: string,
    agentId?: string
  ): Promise<{ recordingPath?: string; thumbnailPath?: string }> {
    const session = this.findSession(sessionId, agentId);
    if (!session) {
      console.warn(`⚠️ [BrowserService] Session not found while finalizing replay: ${sessionId}`);
      return {};
    }

    const effectiveAgentId = session.agentId ?? agentId ?? 'default';

    try {
      await this.stopScreencast(sessionId, effectiveAgentId).catch(error => {
        console.warn(
          `⚠️ [BrowserService] Failed to stop screencast during finalize for ${sessionId}:`,
          error
        );
      });

      let recordingPath: string | undefined;
      let thumbnailPath: string | undefined;

      const recordingAssets = await this.ensureSessionRecordingAssets(sessionId, effectiveAgentId);
      if (recordingAssets) {
        recordingPath = recordingAssets.recordingPath ?? recordingPath;
        thumbnailPath = recordingAssets.thumbnailPath ?? thumbnailPath;
      }

      if (!thumbnailPath) {
        try {
          const screenshotHostPath = await this.captureScreenshot(sessionId);
          if (screenshotHostPath) {
            thumbnailPath =
              this.toSessionAssetUri(screenshotHostPath) ??
              this.toSharedPath(screenshotHostPath) ??
              screenshotHostPath;
          }
        } catch (screenshotError) {
          console.warn(
            `⚠️ [BrowserService] Failed to capture thumbnail screenshot for ${sessionId}:`,
            screenshotError
          );
        }
      }

      try {
        await this.finalizeProfileSession(session, recordingPath, thumbnailPath);
      } catch (finalizeError) {
        console.warn(
          `⚠️ [BrowserService] Failed to finalize profile session for ${sessionId}:`,
          finalizeError
        );
      }

      return { recordingPath, thumbnailPath };
    } catch (error) {
      console.warn(
        `⚠️ [BrowserService] Error finalizing replay for session ${sessionId}: ${error}`
      );
      return {};
    }
  }

  /**
   * Close a specific session and return the recording path if available
   */
  async closeSession(
    sessionId: string,
    agentId?: string
  ): Promise<{ recordingPath?: string; thumbnailPath?: string }> {
    const session = this.findSession(sessionId, agentId);
    if (!session) {
      console.warn(`⚠️ [BrowserService] Session not found: ${sessionId}`);
      return {};
    }

    try {
      await this.stopLiveStream(session).catch(error => {
        console.warn(
          `⚠️ [BrowserService] Failed to stop live stream during close for ${sessionId}:`,
          error
        );
      });

      await this.stopScreencast(sessionId, session.agentId).catch(error => {
        console.warn(
          `⚠️ [BrowserService] Failed to stop screencast during close for ${sessionId}:`,
          error
        );
      });

      // Stop screen recording if active and save paths
      let recordingPath: string | undefined;
      let thumbnailPath: string | undefined;
      if (session.recording) {
        try {
          const result = await this.stopScreenRecording(sessionId, session.agentId);
          if (result) {
            recordingPath = result.recordingPath;
            thumbnailPath = result.thumbnailPath;
          }
        } catch (recordingError) {
          console.warn(
            `⚠️ [BrowserService] Failed to stop recording for ${sessionId}:`,
            recordingError
          );
        }
      }

      await this.finalizeProfileSession(session, recordingPath, thumbnailPath);

      // Clear periodic trace dump timer
      if (session.traceDumpInterval) {
        clearInterval(session.traceDumpInterval);
        session.traceDumpInterval = undefined;
      }

      // Save final trace data before closing context
      await this.saveTraceData(sessionId);

      this.teardownNetworkLogging(session);

      const recordedVideos: Video[] = [];
      try {
        for (const page of session.context.pages()) {
          const video = page.video();
          if (video) {
            recordedVideos.push(video);
          }
        }
      } catch (videoError) {
        console.warn(
          `⚠️ [BrowserService] Unable to collect video references prior to closing ${sessionId}:`,
          videoError
        );
      }

      if (session.electronApp) {
        this.teardownElectronLogging(session);
        await session.electronApp.close();
      } else if (session.browser) {
        await session.browser.close();
      } else {
        await session.context.close();
      }

      await this.ensureChromeTerminated(session);

      if (!recordingPath || !thumbnailPath) {
        if (recordedVideos.length > 0) {
          await this.waitForPlaywrightVideos(recordedVideos, sessionId);
        }
        const assets = await this.locateRecordingAssetsOnDisk(
          session.sessionId,
          session.agentId ?? agentId ?? 'default',
          session.browserId
        );
        if (!recordingPath && assets.recordingHostPath) {
          recordingPath =
            this.toSessionAssetUri(assets.recordingHostPath) ??
            this.toSharedPath(assets.recordingHostPath) ??
            assets.recordingHostPath;
        }
        if (!thumbnailPath && assets.thumbnailHostPath) {
          thumbnailPath =
            this.toSessionAssetUri(assets.thumbnailHostPath) ??
            this.toSharedPath(assets.thumbnailHostPath) ??
            assets.thumbnailHostPath;
        }
      }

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
      return { recordingPath, thumbnailPath };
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
      activeSessions.map(session => this.closeSession(session.sessionId, session.agentId))
    );

    // Reset port counter
    BrowserService.activeDebuggingPorts.clear();
    this.sessionPorts.clear();
    BrowserService.nextAvailablePort = BrowserService.REMOTE_DEBUG_PORT;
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
              this.getSessionFolderPath(session.sessionId, session.agentId, session.browserId),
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
              session.browserId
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
   * Get clickable elements on the page
   */
  async getClickableElements(sessionId: string): Promise<any[]> {
    const session = this.requireSession(sessionId);

    try {
      const clickableElements = await session.page.evaluate(() => {
        const selectors = [
          'button',
          'a[href]',
          'input[type="button"]',
          'input[type="submit"]',
          '[onclick]',
          '[role="button"]',
          '.btn, .button',
          'select',
        ];

        const elements: any[] = [];

        selectors.forEach(selector => {
          document.querySelectorAll(selector).forEach((el, index) => {
            const rect = el.getBoundingClientRect();
            const isVisible = !!(rect.width && rect.height && (el as HTMLElement).offsetParent);

            if (isVisible && elements.length < 20) {
              elements.push({
                selector: selector,
                index,
                tagName: el.tagName.toLowerCase(),
                text: el.textContent?.trim().substring(0, 50) || '',
                id: el.id || undefined,
                className: el.className || undefined,
                href: (el as HTMLAnchorElement).href || undefined,
                type: (el as HTMLInputElement).type || undefined,
                position: {
                  x: Math.round(rect.x),
                  y: Math.round(rect.y),
                  width: Math.round(rect.width),
                  height: Math.round(rect.height),
                },
              });
            }
          });
        });

        return elements.slice(0, 20); // Limit to 20 most relevant elements
      });

      return clickableElements;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to get clickable elements: ${error}`);
      return [];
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

      // Get screenshot from live stream instead of capturing a new one
      const screenshotPath = await this.getLiveStreamScreenshot(
        session.sessionId,
        session.agentId,
        session.browserId,
        sessionPath
      );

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
        screenshot: screenshotPath ? path.basename(screenshotPath) : undefined,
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
   * Get the latest screenshot from the live stream and copy it to the session folder
   */
  private async getLiveStreamScreenshot(
    sessionId: string,
    agentId: string,
    browserId: string,
    sessionPath: string
  ): Promise<string | null> {
    try {
      // Construct the stream ID for browser streams
      const streamId = `${sessionId}:browser:browser-${browserId}`;
      const sanitizedStreamId = streamId.replace(/[^a-zA-Z0-9_:-]/g, '_');

      // Get the live stream frames directory
      const liveStreamFramesPath = this.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, 'live-streams', sanitizedStreamId, 'frames'],
        { ensureDirectory: false }
      );

      if (!fs.existsSync(liveStreamFramesPath)) {
        console.warn(
          `⚠️ [BrowserService] Live stream frames directory not found: ${liveStreamFramesPath}`
        );
        return null;
      }

      // Find the latest frame
      const frameFiles = fs
        .readdirSync(liveStreamFramesPath)
        .filter(f => f.startsWith('frame-') && f.endsWith('.jpg'))
        .sort()
        .reverse();

      if (frameFiles.length === 0) {
        console.warn(`⚠️ [BrowserService] No live stream frames found in ${liveStreamFramesPath}`);
        return null;
      }

      const latestFrame = frameFiles[0];
      const sourceFramePath = path.join(liveStreamFramesPath, latestFrame);

      // Copy to session screenshots directory
      const screenshotDir = path.join(sessionPath, 'screenshots');
      await fs.promises.mkdir(screenshotDir, { recursive: true });

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const destPath = path.join(screenshotDir, `${timestamp}-from-livestream.jpg`);

      await fs.promises.copyFile(sourceFramePath, destPath);

      console.log(
        `📸 [BrowserService] Copied live stream screenshot ${latestFrame} to ${destPath}`
      );

      return destPath;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to get live stream screenshot:`, error);
      return null;
    }
  }

  /**
   * Save network logs and console logs to disk for browser analysis
   */
  private async saveSessionLogs(session: BrowserSession, sessionPath: string): Promise<void> {
    try {
      const networkRequestsPath = path.join(sessionPath, 'network-requests');
      await this.prepareCleanDirectory(networkRequestsPath);
      const networkSummary = await this.writeNetworkRequestsFromSessionLogs(
        session.networkLogs,
        networkRequestsPath
      );
      await this.writeNetworkSummaryFile(networkRequestsPath, networkSummary);

      // Save network logs
      const networkLogsPath = path.join(sessionPath, 'network-logs.json');
      await fs.promises.writeFile(
        networkLogsPath,
        JSON.stringify(session.networkLogs, null, 2),
        'utf-8'
      );

      // Save console logs
      const consoleLogsPath = path.join(sessionPath, 'console-logs.json');
      await fs.promises.writeFile(
        consoleLogsPath,
        JSON.stringify(session.consoleLogs, null, 2),
        'utf-8'
      );

      console.log(
        `📝 [BrowserService] Saved network logs (${session.networkLogs.length}), network request files (${networkSummary.length}), and console logs (${session.consoleLogs.length}) to ${sessionPath}`
      );
      console.log(
        `📝 [BrowserService] Session details: sessionId=${session.sessionId}, agentId=${session.agentId}`
      );
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to save session logs:`, error);
    }
  }

  /**
   * Capture screenshot for a session and save to session folder
   */
  async captureScreenshot(sessionId: string, sessionPath?: string): Promise<string | null> {
    const session = this.requireSession(sessionId);

    try {
      const sessionRootPath = this.getSessionFolderPath(
        sessionId,
        session.agentId,
        session.browserId
      );
      const basePath = sessionPath ? sessionPath : sessionRootPath;
      const pageUrl = (() => {
        try {
          return session.page.url();
        } catch {
          return null;
        }
      })();

      let domain = 'unknown-site';
      if (pageUrl) {
        try {
          const parsed = new URL(pageUrl);
          domain = parsed.hostname || domain;
        } catch {
          domain = 'unknown-site';
        }
      }

      const domainSlug =
        domain
          .toLowerCase()
          .replace(/[^a-z0-9.-]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 120) || 'unknown-site';

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const screenshotDir = path.join(basePath, 'screenshots', domainSlug);
      await fs.promises.mkdir(screenshotDir, { recursive: true });

      const screenshotPath = path.join(screenshotDir, `${timestamp}.webp`);
      const captured = await this.writeScreenshot(session, screenshotPath, {
        fullPage: false,
      });

      if (!captured) {
        console.warn(
          `⚠️ [BrowserService] Unable to capture screenshot via page.screenshot for ${sessionId}`
        );
        return null;
      }

      if (path.resolve(basePath) === path.resolve(sessionRootPath)) {
        session.latestScreenshotPath = screenshotPath;
        try {
          const latestPointer = path.join(basePath, 'latest-screenshot.txt');
          const relativePath = path.relative(basePath, screenshotPath);
          await fs.promises.writeFile(latestPointer, relativePath, 'utf-8');
        } catch (pointerError) {
          console.warn(
            `⚠️ [BrowserService] Failed to update latest screenshot pointer for ${sessionId}:`,
            pointerError
          );
        }

        try {
          const latestDir = path.join(basePath, 'screenshots');
          await fs.promises.mkdir(latestDir, { recursive: true });
          const normalizedLatest = path.join(latestDir, 'latest.webp');
          await fs.promises.copyFile(screenshotPath, normalizedLatest);
        } catch (copyError) {
          console.warn(
            `⚠️ [BrowserService] Failed to update latest.webp for ${sessionId}:`,
            copyError
          );
        }
      }

      return screenshotPath;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to capture screenshot: ${error}`);
      return null;
    }
  }

  /**
   * Capture and save screenshot in capture folder
   */
  private async captureAndSaveScreenshot(
    session: BrowserSession,
    capturePath: string
  ): Promise<void> {
    try {
      const screenshotPath = path.join(capturePath, 'screenshot.webp');

      await this.writeScreenshot(session, screenshotPath, { fullPage: true });
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to save screenshot to capture: ${error}`);
    }
  }

  /**
   * Click at specific coordinates
   */
  async clickAtCoordinates(
    sessionId: string,
    x: number,
    y: number,
    options?: { implicitWaitMs?: number }
  ): Promise<any> {
    const session = this.requireSession(sessionId);

    try {
      await this.syncToTrulyActivePage(session);

      console.log(
        `🖱️ [BrowserService] Clicking at coordinates (${x}, ${y}) with human-like movement`
      );

      const implicitWaitMs = Math.max(
        0,
        Math.min(typeof options?.implicitWaitMs === 'number' ? options.implicitWaitMs : 200, 1000)
      );

      // Track pages before clicking to detect new tab creation
      const pagesBefore = session.context.pages();
      const pagesCountBefore = pagesBefore.length;

      // Simulate human-like mouse movement with jitter
      const jitterRadius = 3; // Small jitter radius for realism
      const steps = 3 + Math.floor(Math.random() * 3); // 3-5 movement steps

      // Get current mouse position (or use a random starting point near target)
      const startX = x + (Math.random() - 0.5) * 20; // Start within 20px of target
      const startY = y + (Math.random() - 0.5) * 20;

      // Move to starting position
      await session.page.mouse.move(startX, startY);

      // Create jittery path to target
      for (let i = 0; i < steps; i++) {
        const progress = (i + 1) / steps;
        const currentX = startX + (x - startX) * progress + (Math.random() - 0.5) * jitterRadius;
        const currentY = startY + (y - startY) * progress + (Math.random() - 0.5) * jitterRadius;

        await session.page.mouse.move(currentX, currentY);
        await session.page.waitForTimeout(20 + Math.random() * 60); // quicker but still human-like
      }

      // Final precise move to target and click
      await session.page.mouse.move(x, y);
      await session.page.waitForTimeout(40 + Math.random() * 80); // Brief pause before click
      await session.page.mouse.click(x, y);

      // Wait for potential page changes
      await session.page.waitForTimeout(Math.max(implicitWaitMs, 120));

      // Check if new tabs were opened and switch to the most recently opened one
      const pagesAfter = session.context.pages();
      const pagesCountAfter = pagesAfter.length;

      if (pagesCountAfter > pagesCountBefore) {
        // New tab(s) were opened, switch to the newest one
        const newPage = pagesAfter[pagesCountAfter - 1];
        console.log(`🔄 [BrowserService] Click opened new tab, switching to it (${newPage.url()})`);

        // Update session to use the new page
        session.page = newPage;
        if (session.startInFocus) {
          await newPage.bringToFront();
        }

        // Set up event listeners for the new page
        this.setupPageEventListeners(newPage, session);

        // Wait for the new page to be ready
        await newPage.waitForTimeout(Math.max(implicitWaitMs, 250));
      }

      // Capture screenshot after click (from the currently active page)
      const screenshotPath = await this.captureScreenshot(sessionId);

      return {
        success: true,
        action: 'click',
        coordinates: { x, y },
        screenshot: screenshotPath ? path.basename(screenshotPath) : undefined,
        currentUrl: session.page.url(),
        newTabOpened: pagesCountAfter > pagesCountBefore,
        totalTabs: pagesCountAfter,
      };
    } catch (error) {
      console.error(`❌ [BrowserService] Click at coordinates failed: ${error}`);
      throw error;
    }
  }

  /**
   * Move pointer without clicking
   */
  async movePointer(sessionId: string, x: number, y: number): Promise<void> {
    const session = this.requireSession(sessionId);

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
   * Get current page screenshot as base64
   */
  async getPageScreenshot(sessionId: string): Promise<string | null> {
    const session = this.requireSession(sessionId);

    try {
      const buffer = await this.captureScreenshotBuffer(session, { fullPage: true });
      return buffer ? buffer.toString('base64') : null;
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to get screenshot: ${error}`);
      return null;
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
    } = {}
  ): Promise<any> {
    const session = this.requireSession(sessionId);

    try {
      // Sync to truly active page before typing
      await this.syncToTrulyActivePage(session);

      const { pressEnter = false, specialKeys = [], clearBehavior = 'none' } = options;

      // Process escape sequences in the text
      const segments = this.parseTypingSegments(text);

      const resolvedDelay = Number(process.env.AGLIT_BROWSER_TYPING_DELAY_MS);
      const typingDelay = Number.isFinite(resolvedDelay) && resolvedDelay >= 0 ? resolvedDelay : 0;

      if (clearBehavior === 'selectAllDelete') {
        const selectAllChord = process.platform === 'darwin' ? 'Meta+A' : 'Control+A';
        await session.page.keyboard.press(selectAllChord, { delay: typingDelay });
        await session.page.waitForTimeout(Math.max(typingDelay, 40));
        await session.page.keyboard.press('Backspace', { delay: typingDelay });
        await session.page.waitForTimeout(Math.max(typingDelay, 40));
      }

      let pendingTextBuffer = '';
      const flushPendingText = async () => {
        if (!pendingTextBuffer) {
          return;
        }
        await session.page.keyboard.insertText(pendingTextBuffer);
        if (typingDelay > 0) {
          await session.page.waitForTimeout(typingDelay);
        }
        pendingTextBuffer = '';
      };

      for (const segment of segments) {
        if (segment.type === 'text') {
          const processedText = this.processEscapeSequences(segment.value);
          for (const char of processedText) {
            if (char === '\n' || char === '\r') {
              await flushPendingText();
              await session.page.keyboard.press('Enter', { delay: typingDelay });
            } else if (char === '\t') {
              await flushPendingText();
              await session.page.keyboard.press('Tab', { delay: typingDelay });
            } else {
              pendingTextBuffer += char;
            }
          }
        } else if (segment.type === 'chord') {
          await flushPendingText();
          await session.page.keyboard.press(segment.chord, { delay: typingDelay });
        }
      }

      await flushPendingText();

      // Press Enter if requested
      if (pressEnter) {
        await flushPendingText();
        await session.page.keyboard.press('Enter', { delay: typingDelay });
      }

      // Press any additional special keys
      for (const key of specialKeys) {
        await session.page.keyboard.press(key, { delay: typingDelay });
      }

      return {
        success: true,
        action: 'type',
        text,
        specialKeys: pressEnter ? ['Enter', ...specialKeys] : specialKeys,
        currentUrl: session.page.url(),
      };
    } catch (error) {
      console.error(`❌ [BrowserService] Enhanced typing failed: ${error}`);
      throw error;
    }
  }

  private parseTypingSegments(
    text: string
  ): Array<{ type: 'text'; value: string } | { type: 'chord'; chord: string }> {
    const segments: Array<{ type: 'text'; value: string } | { type: 'chord'; chord: string }> = [];
    const chordRegex = /<([^>]+)>/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = chordRegex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        segments.push({ type: 'text', value: text.slice(lastIndex, match.index) });
      }

      const chord = this.normalizeChord(match[1]);
      if (chord) {
        segments.push({ type: 'chord', chord });
      } else {
        segments.push({ type: 'text', value: `<${match[1]}>` });
      }

      lastIndex = chordRegex.lastIndex;
    }

    if (lastIndex < text.length) {
      segments.push({ type: 'text', value: text.slice(lastIndex) });
    }

    return segments;
  }

  private normalizeChord(token: string): string | null {
    const parts = token
      .split('+')
      .map(part => part.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      return null;
    }

    const modifiers: string[] = [];
    const keyPart = parts[parts.length - 1];

    for (let i = 0; i < parts.length - 1; i++) {
      const normalized = this.mapModifierToPlaywright(parts[i]);
      if (normalized) {
        modifiers.push(normalized);
      }
    }

    const normalizedKey = this.mapKeyToPlaywright(keyPart);
    if (!normalizedKey) {
      return null;
    }

    const chordParts = modifiers.length > 0 ? [...modifiers, normalizedKey] : [normalizedKey];
    return chordParts.join('+');
  }

  private mapModifierToPlaywright(input: string): string | null {
    const normalized = input.toLowerCase();
    switch (normalized) {
      case 'cmd':
      case 'command':
      case '⌘':
        return 'Meta';
      case 'ctrl':
      case 'control':
      case '⌃':
        return 'Control';
      case 'alt':
      case 'option':
      case '⌥':
        return 'Alt';
      case 'shift':
      case '⇧':
        return 'Shift';
      default:
        return null;
    }
  }

  private mapKeyToPlaywright(input: string): string | null {
    const normalized = input.toLowerCase();
    switch (normalized) {
      case 'enter':
      case 'return':
        return 'Enter';
      case 'tab':
        return 'Tab';
      case 'escape':
      case 'esc':
        return 'Escape';
      case 'space':
      case 'spacebar':
        return 'Space';
      case 'backspace':
      case 'delete':
        return 'Backspace';
      case 'up':
      case 'arrowup':
        return 'ArrowUp';
      case 'down':
      case 'arrowdown':
        return 'ArrowDown';
      case 'left':
      case 'arrowleft':
        return 'ArrowLeft';
      case 'right':
      case 'arrowright':
        return 'ArrowRight';
      default:
        return input.length === 1 ? input.toUpperCase() : null;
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
    x: number,
    y: number,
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
    x: number,
    y: number,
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

  getDisplayUrlForSession(sessionId: string): string | undefined {
    const session = this.findSession(sessionId);
    if (!session) {
      return undefined;
    }
    return this.resolveDisplayUrl(session);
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
        await this.ensureElectronDevtoolsVisible(session, {
          waitMs: options?.waitMs,
        });
        session.devtoolsShown = true;
        return;
      }

      await this.syncToTrulyActivePage(session).catch(() => undefined);
      if (session.startInFocus || options?.force) {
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
      console.log(`🛠️ [BrowserService] Developer console opened for session ${sessionId}`);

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

  private async ensureElectronDevtoolsVisible(
    session: BrowserSession,
    options?: { waitMs?: number }
  ): Promise<void> {
    if (!session.electronApp) {
      console.warn(
        `⚠️ [BrowserService] Electron app reference missing; cannot open devtools for ${session.sessionId}`
      );
      return;
    }

    try {
      const opened = await session.electronApp.evaluate(({ BrowserWindow }) => {
        try {
          const windows = BrowserWindow.getAllWindows();
          if (!windows || windows.length === 0) {
            return { success: false, reason: 'no_windows' };
          }

          const focused = BrowserWindow.getFocusedWindow();
          const target =
            focused && !focused.isDestroyed() ? focused : windows.find(win => !win.isDestroyed());
          if (!target) {
            return { success: false, reason: 'no_target_window' };
          }

          const isOpen = target.webContents.isDevToolsOpened();
          if (!isOpen) {
            target.webContents.openDevTools({ mode: 'right' });
          } else {
            const devtools = target.webContents.devToolsWebContents;
            if (devtools && !devtools.isDestroyed()) {
              devtools.focus();
            }
          }

          target.focus();
          return {
            success: true,
            wasOpen: isOpen,
            isOpen: target.webContents.isDevToolsOpened(),
          };
        } catch (error) {
          return { success: false, reason: (error as Error).message ?? 'unknown_error' };
        }
      });

      if (!opened?.success) {
        console.warn(
          `⚠️ [BrowserService] Unable to open Electron devtools for ${session.sessionId}:`,
          opened?.reason ?? 'unknown failure'
        );
      } else {
        console.log(
          `🛠️ [BrowserService] Electron devtools ${
            opened.wasOpen ? 'already open' : 'opened'
          } for session ${session.sessionId}`
        );
      }

      const waitMs =
        typeof options?.waitMs === 'number' && Number.isFinite(options.waitMs)
          ? Math.max(0, options.waitMs)
          : 350;
      if (waitMs > 0) {
        await session.page.waitForTimeout(waitMs);
      }
    } catch (error) {
      console.warn(
        `⚠️ [BrowserService] Failed to evaluate Electron devtools open for ${session.sessionId}:`,
        error
      );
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

    const entries: BrowserConsoleLogEntryView[] = pageEntries.map((item, ordinal) => {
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
      session.browserId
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

  /**
   * Generate standardized metadata for browser tool responses
   */
  async generateToolMetadata(
    sessionId: string,
    capturePath?: string
  ): Promise<BrowserToolMetadata> {
    const session = this.requireSession(sessionId);

    const timestamp = new Date().toISOString();
    const title = await session.page.title();
    const currentUrl = session.page.url();
    const sessionStats = this.getSessionStats(sessionId);

    let pageOverview: any = null;
    try {
      pageOverview = await this.extractPageOverview(sessionId);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to generate page overview for metadata: ${error}`);
    }

    let humanReadableContent: string | undefined;
    try {
      humanReadableContent = await this.getAccessibilityPreview(session.page);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Accessibility snapshot failed: ${error}`);
    }

    if (!humanReadableContent) {
      try {
        const fallbackText = await session.page
          .locator('body')
          .innerText()
          .catch(() => '');
        humanReadableContent = this.sanitizeHumanReadableContent(fallbackText);
      } catch (error) {
        console.warn(`⚠️ [BrowserService] Failed to capture human readable content: ${error}`);
        humanReadableContent = undefined;
      }
    }

    const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.browserId);
    const sessionPaths = this.buildSessionPathDetails(sessionPath, session.latestScreenshotPath);
    const sanitizedSessionPaths = this.sanitizePathDetails(sessionPaths)!;

    const capturePaths = this.buildCapturePathDetails(capturePath);
    const sanitizedCapturePaths = this.sanitizePathDetails(capturePaths);
    if (capturePaths) {
      await this.ensureCaptureArtifacts(session, capturePaths, {
        title,
        url: currentUrl,
        timestamp,
        sessionId,
        agentId: session.agentId,
        sessionStats,
      });
    }

    const pageMetadata = {
      title,
      url: currentUrl,
      timestamp,
      viewport: session.page.viewportSize(),
      sessionId,
      agentId: session.agentId,
    };

    const metadata: BrowserToolMetadata = {
      sessionId,
      agentId: session.agentId,
      url: currentUrl,
      title,
      timestamp,
      pageOverview,
      humanReadableContent,
      sessionStats,
      pageMetadata,
      paths: {
        session: sanitizedSessionPaths,
        capture: sanitizedCapturePaths,
      },
      capturePath: sanitizedCapturePaths?.capturePath,
      screenshotPath: sanitizedCapturePaths?.screenshotPath ?? sanitizedSessionPaths.screenshotPath,
      indexHtmlPath: sanitizedCapturePaths?.indexHtmlPath,
      networkRequestsPath:
        sanitizedCapturePaths?.networkRequestsPath ?? sanitizedSessionPaths.networkRequestsPath,
      consoleLogsPath:
        sanitizedCapturePaths?.consoleLogsPath ?? sanitizedSessionPaths.consoleLogsPath,
    };

    return metadata;
  }

  async buildQuickToolMetadata(
    sessionId: string,
    options?: { url?: string; title?: string; capturePath?: string; traceZipPath?: string }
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

    const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.browserId);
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
    options?: { url?: string; title?: string; capturePath?: string; traceZipPath?: string }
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

    return `aglit-session://${relative}`;
  }

  private sanitizeHumanReadableContent(value?: string | null): string | undefined {
    if (!value) {
      return undefined;
    }

    let text = value
      .replace(/\r\n?/g, '\n')
      .replace(/<\/(p|div|li|br|tr|table|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\u00a0/g, ' ');

    text = text
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.length > 0)
      .join('\n');

    text = text.replace(/[ \t]{2,}/g, ' ');

    if (!text) {
      return undefined;
    }

    if (text.length > 800) {
      text = text.slice(0, 800).trim();
      if (!/[.!?…]$/.test(text)) {
        text += '…';
      }
    }

    return text;
  }

  private formatConsolePreview(entry: ConsoleLogEntry, formattedArgs: string[]): string {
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

  private formatConsoleArgument(value: unknown): string {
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

  private truncateConsoleString(value: string, maxLength: number): string {
    if (value.length <= maxLength) {
      return value;
    }
    const truncated = value.slice(0, Math.max(0, maxLength - 1)).trimEnd();
    return `${truncated}…`;
  }

  private async getAccessibilityPreview(page: Page): Promise<string | undefined> {
    try {
      const snapshot = await page.accessibility.snapshot({ interestingOnly: true });
      if (!snapshot) {
        return undefined;
      }

      const collectText = (node: any, results: string[]): void => {
        if (!node) {
          return;
        }

        const parts: string[] = [];
        if (typeof node.name === 'string') {
          parts.push(node.name.trim());
        }
        if (typeof node.value === 'string') {
          parts.push(node.value.trim());
        }
        if (typeof node.description === 'string') {
          parts.push(node.description.trim());
        }

        const text = parts.filter(Boolean).join(' ').trim();
        if (text) {
          results.push(text);
        }

        if (Array.isArray(node.children)) {
          for (const child of node.children) {
            collectText(child, results);
          }
        }
      };

      const results: string[] = [];
      collectText(snapshot, results);

      const combined = results
        .map(segment => segment.replace(/[\s\u00a0]+/g, ' ').trim())
        .filter(Boolean)
        .join('\n');

      return this.sanitizeHumanReadableContent(combined);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Accessibility snapshot processing failed: ${error}`);
      throw error;
    }
  }

  private async buildFallbackMetadata(session: BrowserSession): Promise<BrowserToolMetadata> {
    const timestamp = new Date().toISOString();

    let title = '';
    try {
      title = await session.page.title();
    } catch {
      title = '';
    }

    let currentUrl = '';
    try {
      currentUrl = session.page.url();
    } catch {
      currentUrl = '';
    }

    let viewport: ReturnType<Page['viewportSize']>;
    try {
      viewport = session.page.viewportSize();
    } catch {
      viewport = null;
    }

    const sessionStats = this.getSessionStats(session.sessionId);
    const sessionPath = this.getSessionFolderPath(
      session.sessionId,
      session.agentId,
      session.browserId
    );
    const sessionPaths = this.buildSessionPathDetails(sessionPath, session.latestScreenshotPath);
    const sanitizedSessionPaths = this.sanitizePathDetails(sessionPaths)!;

    return {
      sessionId: session.sessionId,
      agentId: session.agentId,
      url: currentUrl,
      title,
      timestamp,
      pageOverview: null,
      humanReadableContent: undefined,
      sessionStats,
      pageMetadata: {
        title,
        url: currentUrl,
        timestamp,
        viewport,
        sessionId: session.sessionId,
        agentId: session.agentId,
      },
      paths: {
        session: sanitizedSessionPaths,
        capture: undefined,
      },
      capturePath: undefined,
      screenshotPath: sanitizedSessionPaths.screenshotPath,
      indexHtmlPath: undefined,
      networkRequestsPath: sanitizedSessionPaths.networkRequestsPath,
      consoleLogsPath: sanitizedSessionPaths.consoleLogsPath,
    };
  }

  async getMetadataWithPreview(
    sessionId: string,
    capturePath?: string
  ): Promise<{ metadata: BrowserToolMetadata; preview: string }> {
    const session = this.requireSession(sessionId);

    let metadata: BrowserToolMetadata;
    try {
      metadata = await this.generateToolMetadata(sessionId, capturePath);
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Falling back to minimal metadata for ${sessionId}:`, error);
      metadata = await this.buildFallbackMetadata(session);
    }

    const preview = this.formatMetadataPreview(metadata);
    return { metadata, preview };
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

  private async ensureCaptureArtifacts(
    session: BrowserSession,
    capturePaths: BrowserCapturePathDetails,
    context: {
      title: string;
      url: string;
      timestamp: string;
      sessionId: string;
      agentId: string;
      sessionStats: any;
    }
  ): Promise<void> {
    try {
      const targetCapturePath = capturePaths.hostPaths?.capturePath ?? capturePaths.capturePath;
      const targetHtmlPath = capturePaths.hostPaths?.indexHtmlPath ?? capturePaths.indexHtmlPath;
      const targetMetadataPath = targetCapturePath
        ? path.join(targetCapturePath, 'page-metadata.json')
        : undefined;

      await fs.promises.mkdir(targetCapturePath, { recursive: true });

      try {
        const htmlContent = await session.page.content();
        await fs.promises.writeFile(targetHtmlPath, htmlContent, 'utf-8');
      } catch (error) {
        console.warn(`⚠️ [BrowserService] Failed to write capture HTML: ${error}`);
      }

      const metadataPayload = {
        title: context.title,
        url: context.url,
        timestamp: context.timestamp,
        sessionId: context.sessionId,
        agentId: context.agentId,
        sessionStats: context.sessionStats,
        viewport: session.page.viewportSize(),
      };

      if (targetMetadataPath) {
        try {
          await fs.promises.writeFile(
            targetMetadataPath,
            JSON.stringify(metadataPayload, null, 2),
            'utf-8'
          );
        } catch (error) {
          console.warn(`⚠️ [BrowserService] Failed to write capture metadata: ${error}`);
        }
      }
    } catch (error) {
      console.warn(`⚠️ [BrowserService] Failed to ensure capture artifacts: ${error}`);
    }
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

    // Always try to bring the tab to the foreground so the physical browser reflects the change
    try {
      await targetPage.bringToFront();
    } catch (error) {
      // Some runtimes (headless/background) may not support bringToFront; surface only when we expect focus
      if (session.startInFocus) {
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

    if (session.runtime === 'electron' || session.runtime === 'aglit-self') {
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

    if (session.runtime === 'electron' || session.runtime === 'aglit-self') {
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
      if (session.consoleLogs.length > BrowserService.MAX_CONSOLE_LOGS) {
        session.consoleLogs.shift();
      }

      this.emitConsoleStream(session, logEntry);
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
  private async moveCurrentLogsToHistory(sessionPath: string, newUrl: string): Promise<void> {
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

    for (const { from, to, isFolder } of itemsToMove) {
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
    url: string
  ): Promise<void> {
    // Create network-requests directory in session root (extraction happens during analysis)
    const networkRequestsPath = path.join(sessionPath, 'network-requests');
    await fs.promises.mkdir(networkRequestsPath, { recursive: true });

    await Promise.all([
      this.saveCurrentConsoleLogs(session, sessionPath),
      this.saveUserActions(session, sessionPath),
      this.captureScreenshot(session.sessionId, sessionPath),
      this.savePageHtmlSnapshot(session, path.join(sessionPath, 'index.html')),
    ]);

    console.log(
      `📄 [BrowserService] Saved current page data: console-logs.json, user-actions.json, screenshots, and refreshed network-requests/ artifacts.`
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

    const sessionPath = this.getSessionFolderPath(sessionId, session.agentId, session.browserId);
    const capturePath = await this.createCaptureFolder(
      sessionId,
      session.browserId,
      url,
      session.agentId
    );

    // Save organized historical data
    const [traceZipPath] = await Promise.all([
      this.saveNetworkRequests(session, capturePath),
      this.saveConsoleLogs(session, capturePath),
      this.captureScreenshot(sessionId, capturePath),
    ]);

    // Generate analysis guide (keep claude.md)
    await this.generateClaudeAnalysisGuide(sessionPath);

    return { capturePath, traceZipPath };
  }

  private async describeManualCaptureArtifacts(
    session: BrowserSession,
    capturePath: string,
    traceZipPath: string | null
  ): Promise<ManualCaptureArtifacts> {
    const exists = async (target: string | null | undefined): Promise<boolean> => {
      if (!target) {
        return false;
      }
      try {
        await fs.promises.access(target, fs.constants.F_OK);
        return true;
      } catch {
        return false;
      }
    };

    const networkRequestsPath = path.join(capturePath, 'network-requests');
    const consoleLogsPath = path.join(capturePath, 'console-logs.json');
    const userActionsPath = path.join(capturePath, 'user-actions.json');

    const screenshotPath = await this.findLatestScreenshotInCapture(capturePath);

    const artifacts: ManualCaptureArtifacts = {
      capturePath,
      captureAssetPath: this.toSessionAssetUri(capturePath),
      traceZipPath,
      traceZipAssetPath: this.toSessionAssetUri(traceZipPath ?? undefined),
    };

    if (await exists(networkRequestsPath)) {
      artifacts.networkRequestsPath = networkRequestsPath;
      artifacts.networkRequestsAssetPath = this.toSessionAssetUri(networkRequestsPath);
    }

    if (await exists(consoleLogsPath)) {
      artifacts.consoleLogsPath = consoleLogsPath;
      artifacts.consoleLogsAssetPath = this.toSessionAssetUri(consoleLogsPath);
    }

    if (await exists(userActionsPath)) {
      artifacts.userActionsPath = userActionsPath;
      artifacts.userActionsAssetPath = this.toSessionAssetUri(userActionsPath);
    }

    if (await exists(screenshotPath)) {
      artifacts.screenshotPath = screenshotPath;
      artifacts.screenshotAssetPath = this.toSessionAssetUri(screenshotPath ?? undefined);
    }

    return artifacts;
  }

  private async findLatestScreenshotInCapture(capturePath: string): Promise<string | null> {
    const screenshotsRoot = path.join(capturePath, 'screenshots');
    try {
      const domainFolders = await fs.promises.readdir(screenshotsRoot);
      let latest: { path: string; mtime: number } | null = null;

      for (const domain of domainFolders) {
        const domainPath = path.join(screenshotsRoot, domain);
        let domainStat: fs.Stats;
        try {
          domainStat = await fs.promises.stat(domainPath);
        } catch {
          continue;
        }
        if (!domainStat.isDirectory()) {
          continue;
        }

        const files = await fs.promises.readdir(domainPath);
        for (const file of files) {
          const filePath = path.join(domainPath, file);
          let fileStat: fs.Stats;
          try {
            fileStat = await fs.promises.stat(filePath);
          } catch {
            continue;
          }
          if (!fileStat.isFile()) {
            continue;
          }
          if (!latest || fileStat.mtimeMs > latest.mtime) {
            latest = { path: filePath, mtime: fileStat.mtimeMs };
          }
        }
      }

      return latest?.path ?? null;
    } catch {
      return null;
    }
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
   * Start screen recording by subscribing to the active screencast feed. Frames are persisted
   * through the live-stream controller pipeline rather than an ffmpeg encoder.
   */
  async startScreenRecording(sessionId: string, agentId: string): Promise<void> {
    const session = this.requireSession(sessionId);

    // Check if already recording
    if (session.recording) {
      console.warn(`⚠️ [BrowserService] Recording already active for session: ${sessionId}`);
      return;
    }

    const streamId = deriveBrowserStreamId(sessionId, { browserId: session.browserId });
    const fps = 10;
    const maxWidth = 1280;
    const maxHeight = 720;

    console.log(`🎥 [BrowserService] Starting screen recording for session ${sessionId}`);

    // Start screencast for live viewing (no continuous recording needed)
    const unsubscribe = await this.startScreencast(
      sessionId,
      () => {
        // Frame callback removed - no continuous recording needed
        // Browser screenshots are already persisted via separate mechanism
      },
      {
        format: 'jpeg',
        quality: 70,
        everyNthFrame: 2,
        maxWidth,
        maxHeight,
      }
    );

    session.recording = {
      streamId,
      startTime: Date.now(),
      fps,
      unsubscribe,
    };

    console.log(`✅ [BrowserService] Recording started for session ${sessionId}`);
  }

  private async startLiveStream(session: BrowserSession): Promise<void> {
    if (session.liveStream) {
      return;
    }

    const streamId = deriveBrowserStreamId(session.sessionId, { browserId: session.browserId });

    // Count existing browser streams to number this one
    // Use streamStateRepository to load current state
    const streamStateRepository = container.resolve<StreamStateRepository>('StreamStateRepository');
    const existingState = streamStateRepository.loadState(session.agentId, session.sessionId);
    const existingBrowsers = Object.values(existingState || {}).filter(
      entry => entry.streamType === 'browser'
    );
    const browserNumber = existingBrowsers.length + 1;
    const streamLabel = `Browser #${browserNumber}`;

    try {
      await this.liveStreamControllerService.publishEvent(session.agentId, session.sessionId, {
        type: 'browser_stream_begin',
        streamId,
        streamName: streamLabel,
        frame: `${streamLabel} stream starting…`,
        timestamp: Date.now(),
      });

      await this.liveStreamControllerService.persistStreamSnapshot({
        agentId: session.agentId,
        sessionId: session.sessionId,
        streamId,
        streamType: 'browser',
        snapshot: {
          title: streamLabel,
          status: 'running',
          updatedAt: Date.now(),
          url: safePageUrl(session.page),
        },
      });

      const unsubscribe = await this.startScreencast(
        session.sessionId,
        frame => {
          void this.handleBrowserLiveFrame(session, streamId, streamLabel, frame).catch(error => {
            console.warn('⚠️ [BrowserService] Failed to process live stream frame:', error);
          });
        },
        {
          format: 'png',
          everyNthFrame: 2,
          maxWidth: 1280,
          maxHeight: 720,
        }
      );

      session.liveStream = {
        streamId,
        label: streamLabel,
        unsubscribe,
      };
      console.log(`🎥 [BrowserService] Live stream started for session ${session.sessionId}`);
    } catch (error) {
      console.warn(
        `⚠️ [BrowserService] Failed to start live stream for ${session.sessionId}:`,
        error
      );
    }
  }

  private async stopLiveStream(session: BrowserSession, reason?: string): Promise<void> {
    if (!session.liveStream) {
      return;
    }

    const { streamId, label, unsubscribe } = session.liveStream;
    session.liveStream = undefined;

    try {
      await unsubscribe();
    } catch (error) {
      console.warn(
        `⚠️ [BrowserService] Failed to unsubscribe live stream for ${session.sessionId}:`,
        error
      );
    }

    const timestamp = Date.now();
    const message =
      reason === 'error' ? `${label} stream ended due to an error.` : `${label} stream ended.`;

    await this.liveStreamControllerService.publishEvent(session.agentId, session.sessionId, {
      type: 'browser_stream_end',
      streamId,
      streamName: label,
      frame: message,
      timestamp,
    });

    await this.liveStreamControllerService.persistStreamSnapshot({
      agentId: session.agentId,
      sessionId: session.sessionId,
      streamId,
      streamType: 'browser',
      snapshot: {
        title: label,
        status: 'ended',
        updatedAt: timestamp,
      },
    });
  }

  private async persistBrowserStreamFrame(
    session: BrowserSession,
    streamId: string,
    frameData: string,
    format: string,
    timestamp: number
  ): Promise<{ assetPath?: string; hostPath?: string; mimeType?: string }> {
    const sessionPath = this.getSessionFolderPath(
      session.sessionId,
      session.agentId,
      session.browserId
    );
    const framesDir = path.join(sessionPath, 'live-stream', 'browser', streamId);
    await fs.promises.mkdir(framesDir, { recursive: true });

    const rawBuffer = Buffer.from(frameData, 'base64');

    // Skip empty frames - prevents writing 0-byte files
    if (rawBuffer.length === 0) {
      console.warn(`⚠️ [BrowserService] Skipping empty frame for ${streamId}`);
      return {};
    }

    let bufferToWrite: Uint8Array = rawBuffer;
    let extension = format === 'png' ? 'png' : 'jpg';
    let mimeType = format === 'png' ? 'image/png' : 'image/jpeg';

    try {
      // Use quality 60 with effort 4 for fast compression that typically stays under 100KB
      // Single compression attempt instead of iterative loop for better performance
      const webpBuffer = await sharp(rawBuffer).webp({ quality: 60, effort: 4 }).toBuffer();
      bufferToWrite = webpBuffer;
      extension = 'webp';
      mimeType = 'image/webp';
    } catch (error) {
      console.warn(
        `⚠️ [BrowserService] Failed to convert browser frame to webp; falling back to raw format (${extension}):`,
        error
      );
    }

    const filename = `frame-${timestamp}-${Math.random().toString(36).slice(2, 8)}.${extension}`;
    const hostPath = path.join(framesDir, filename);
    await fs.promises.writeFile(hostPath, bufferToWrite);

    const assetPath = this.toSessionAssetUri(hostPath);
    return { assetPath, hostPath, mimeType };
  }

  private async handleBrowserLiveFrame(
    session: BrowserSession,
    streamId: string,
    streamLabel: string,
    frame: { data: string; metadata: Record<string, any>; format: string }
  ): Promise<void> {
    if (!frame.data) {
      return;
    }

    const timestamp =
      typeof frame.metadata?.timestamp === 'number' ? frame.metadata.timestamp : Date.now();
    const initialMimeType = frame.format === 'png' ? 'image/png' : 'image/jpeg';
    session.latestStreamFrame = {
      data: frame.data,
      mimeType: initialMimeType,
      capturedAt: timestamp,
    };

    const persistedFrame = await this.persistBrowserStreamFrame(
      session,
      streamId,
      frame.data,
      frame.format,
      timestamp
    );
    const mimeType =
      persistedFrame?.mimeType ??
      (frame.format === 'png' ? 'image/png' : frame.format === 'jpeg' ? 'image/jpeg' : 'image/png');
    session.latestStreamFrame.mimeType = mimeType;

    const liveEvent: LiveStreamEvent = {
      type: 'browser_stream_frame',
      streamId,
      streamName: streamLabel,
      frame: '', // Empty - continuous persistence manages media
      timestamp,
    };

    await this.liveStreamControllerService.publishEvent(
      session.agentId,
      session.sessionId,
      liveEvent
    );

    // Update URL metadata - preserve annotations while updating URL
    const streamStateRepository = container.resolve<any>('StreamStateRepository');
    streamStateRepository.updateStream(session.agentId, session.sessionId, streamId, {
      updatedAt: timestamp,
      url: safePageUrl(session.page),
      media: {
        metadata: {
          url: safePageUrl(session.page),
        },
      },
    });

    // Broadcast a lightweight update so UI sees URL + preserved annotations
    // This ensures annotations persist even when frames aren't actively arriving
    const state = streamStateRepository.loadState(session.agentId, session.sessionId);
    const currentStream = state[streamId];
    if (currentStream?.media) {
      const refreshEvent = {
        type: 'browser_stream_update' as const,
        streamId,
        streamName: currentStream.title || streamLabel,
        timestamp,
        status: (currentStream.status as 'running' | 'ended' | 'error') ?? 'running',
        media: currentStream.media, // Includes annotations from smart merge
        metadata: {
          ...currentStream.media.metadata,
          snapshot: currentStream,
        },
      };
      await this.liveStreamControllerService.publishEvent(
        session.agentId,
        session.sessionId,
        refreshEvent
      );
    }
  }

  /**
   * Stop screen recording for a browser session
   */
  async stopScreenRecording(
    sessionId: string,
    agentId: string
  ): Promise<{ recordingPath?: string; thumbnailPath?: string } | null> {
    const session = this.requireSession(sessionId);

    if (!session.recording) {
      console.warn(`⚠️ [BrowserService] No active recording found for session: ${sessionId}`);
      return null;
    }

    try {
      const { streamId, unsubscribe } = session.recording;

      await unsubscribe().catch(error => {
        console.warn(
          `⚠️ [BrowserService] Failed to unsubscribe screencast for ${sessionId}:`,
          error
        );
      });

      console.log(`⏹️  [BrowserService] Stopping recording for session ${sessionId}`);

      // Capture final thumbnail for the recording
      let thumbnailPath: string | undefined;
      try {
        const screenshotHostPath = await this.captureScreenshot(sessionId);
        if (screenshotHostPath) {
          thumbnailPath =
            this.toSessionAssetUri(screenshotHostPath) ??
            this.toSharedPath(screenshotHostPath) ??
            screenshotHostPath;
        }
      } catch (screenshotError) {
        console.warn(
          `⚠️ [BrowserService] Failed to capture fallback thumbnail for ${sessionId}:`,
          screenshotError
        );
      }

      // Clear recording state
      session.recording = undefined;

      // No continuous recording, video will be generated on-demand from screenshots
      return { thumbnailPath };
    } catch (error) {
      console.error(
        `❌ [BrowserService] Failed to stop recording for session ${sessionId}:`,
        error
      );
      throw error;
    }
  }

  private async waitForPlaywrightVideos(videos: Video[], sessionId: string): Promise<void> {
    if (videos.length === 0) {
      return;
    }

    await Promise.allSettled(
      videos.map(async video => {
        try {
          await video.path();
        } catch (error) {
          console.warn(
            `⚠️ [BrowserService] Failed to finalize Playwright recording for ${sessionId}:`,
            error
          );
        }
      })
    );
  }

  private async locateRecordingAssetsOnDisk(
    sessionId: string,
    agentId: string,
    browserId?: string
  ): Promise<{ recordingHostPath?: string; thumbnailHostPath?: string }> {
    try {
      const activeSession = this.findSession(sessionId, agentId);
      const resolvedBrowserId = activeSession
        ? activeSession.browserId
        : this.normalizeBrowserId(browserId);
      const sessionPath = this.getSessionFolderPath(sessionId, agentId, resolvedBrowserId);
      const recordingsDir = path.join(sessionPath, 'recordings');
      if (!fs.existsSync(recordingsDir)) {
        return {};
      }

      const entries = await fs.promises.readdir(recordingsDir);
      let latestVideo: { path: string; mtime: number } | null = null;
      let latestThumbnail: { path: string; mtime: number } | null = null;

      for (const entry of entries) {
        const absolutePath = path.join(recordingsDir, entry);
        let stats: fs.Stats;
        try {
          stats = await fs.promises.stat(absolutePath);
        } catch {
          continue;
        }
        if (!stats.isFile()) {
          continue;
        }
        const extension = path.extname(entry).toLowerCase();
        if (['.mov', '.mp4', '.webm', '.m4v', '.mpg', '.mpeg'].includes(extension)) {
          if (!latestVideo || stats.mtimeMs > latestVideo.mtime) {
            latestVideo = { path: absolutePath, mtime: stats.mtimeMs };
          }
          continue;
        }
        if (['.png', '.jpg', '.jpeg', '.webp'].includes(extension)) {
          if (!latestThumbnail || stats.mtimeMs > latestThumbnail.mtime) {
            latestThumbnail = { path: absolutePath, mtime: stats.mtimeMs };
          }
        }
      }

      return {
        recordingHostPath: latestVideo?.path,
        thumbnailHostPath: latestThumbnail?.path,
      };
    } catch (error) {
      console.warn(
        `⚠️ [BrowserService] Failed to locate recording assets on disk for session ${sessionId}:`,
        error
      );
      return {};
    }
  }

  async ensureSessionRecordingAssets(
    sessionId: string,
    agentId: string
  ): Promise<{ recordingPath?: string; thumbnailPath?: string; durationMs?: number } | null> {
    let recordingPath: string | undefined;
    let thumbnailPath: string | undefined;

    const session = this.findSession(sessionId, agentId);

    if (session?.recording) {
      try {
        const stopped = await this.stopScreenRecording(sessionId, agentId);
        if (stopped) {
          recordingPath = stopped.recordingPath ?? recordingPath;
          thumbnailPath = stopped.thumbnailPath ?? thumbnailPath;
        }
      } catch (error) {
        console.warn(
          `⚠️ [BrowserService] Failed to stop active recording for session ${sessionId}:`,
          error
        );
      }
    }

    if (!recordingPath || !thumbnailPath) {
      const assets = await this.locateRecordingAssetsOnDisk(sessionId, agentId, session?.browserId);
      if (!recordingPath && assets.recordingHostPath) {
        recordingPath =
          this.toSessionAssetUri(assets.recordingHostPath) ??
          this.toSharedPath(assets.recordingHostPath) ??
          assets.recordingHostPath;
      }
      if (!thumbnailPath && assets.thumbnailHostPath) {
        thumbnailPath =
          this.toSessionAssetUri(assets.thumbnailHostPath) ??
          this.toSharedPath(assets.thumbnailHostPath) ??
          assets.thumbnailHostPath;
      }
    }

    if (!recordingPath && !thumbnailPath) {
      return null;
    }

    const profileRecord =
      session?.browserProfileId && session.browserProfileId.length > 0
        ? {
            profileId: session.browserProfileId,
            record: this.getProfileHistoryMap(session.browserProfileId).get(session.sessionId),
          }
        : this.findProfileSessionRecord(sessionId);

    if (profileRecord?.record) {
      const { profileId, record } = profileRecord;
      this.ensureRecordStreamMetadata(record, session ?? null);
      let changed = false;
      if (recordingPath && record.recordingPath !== recordingPath) {
        record.recordingPath = recordingPath;
        changed = true;
      }
      if (thumbnailPath && record.thumbnailPath !== thumbnailPath) {
        record.thumbnailPath = thumbnailPath;
        changed = true;
      }
      if (changed) {
        if (!record.endTime) {
          record.endTime = new Date().toISOString();
        }
        if (record.status === 'active') {
          record.status = 'ended';
        }
        this.saveProfileHistoryToDisk(profileId);
      }
    }

    return { recordingPath, thumbnailPath };
  }

  /**
   * Clear session folder data for a fresh start
   * This removes all captured data (screenshots, network logs, traces, etc.) from the session folder
   */
  async clearSessionData(sessionId: string, agentId: string, browserId?: string): Promise<void> {
    try {
      const activeSession = this.findSession(sessionId, agentId);
      const resolvedBrowserId = activeSession
        ? activeSession.browserId
        : this.normalizeBrowserId(browserId);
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
      if (activeSession && this.normalizeBrowserId(activeSession.browserId) === resolvedBrowserId) {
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
