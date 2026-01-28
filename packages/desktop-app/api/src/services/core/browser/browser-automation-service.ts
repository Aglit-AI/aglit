import type { LiveStreamController } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';

import { BrowserProfileService } from '../../profile/browser-profile-service';
import { FileStorageManager } from '../file-storage-manager';
import { SessionManager } from '../session-manager';
import { WindowManagementService } from '../window';
import {
  BrowserProviderJavaScriptResult,
  BrowserProviderNavigateOptions,
  BrowserProviderNavigationResult,
  BrowserProviderPageInfo,
  BrowserProviderScreenshotOptions,
  BrowserProviderScreenshotResult,
  selectBrowserProvider,
} from './browser-provider-interface';
import { ChromeExtensionService } from './chrome-extension-service';
import { DesktopAutomationBrowserProvider } from './desktop-automation-browser-provider';
import {
  BrowserConsoleLogSnapshot,
  BrowserNavigationResult,
  BrowserSecurityOptions,
  BrowserSessionPathDetails,
  BrowserToolMetadata,
  ConsoleLogEntry,
  PlaywrightBrowserProvider,
} from './playwright-browser-provider';
import { ensureFinalExpressionReturns } from './javascript-expression-utils';

interface DesktopSessionRecord {
  agentId: string;
  sessionId: string;
  windowId: string;
  browserProfileId?: string;
}

type BrowserRuntimeVariant = 'playwright' | 'desktop';

@singleton()
export class BrowserAutomationService extends PlaywrightBrowserProvider {
  private readonly storageManagerRef: FileStorageManager;
  private readonly desktopProvider: DesktopAutomationBrowserProvider;
  private readonly browserProfileServiceRef: BrowserProfileService;
  private readonly windowManagementServiceRef: WindowManagementService;
  private readonly desktopSessions: Map<string, DesktopSessionRecord>;
  private readonly desktopSessionsByWindowId: Map<string, string>;
  private readonly chromeExtensionService: ChromeExtensionService;

  constructor(
    @inject('StorageManager') storageManager: FileStorageManager,
    @inject('BrowserProfileService') browserProfileService: BrowserProfileService,
    @inject('SessionManager') sessionManager: SessionManager,
    @inject('LiveStreamControllerService') liveStreamControllerService: LiveStreamController,
    @inject(WindowManagementService) windowManagementService: WindowManagementService,
    @inject(DesktopAutomationBrowserProvider) desktopProvider: DesktopAutomationBrowserProvider,
    @inject(ChromeExtensionService) chromeExtensionService: ChromeExtensionService
  ) {
    super(
      storageManager,
      browserProfileService,
      sessionManager,
      liveStreamControllerService,
      windowManagementService
    );
    this.storageManagerRef = storageManager;
    this.desktopProvider = desktopProvider;
    this.browserProfileServiceRef = browserProfileService;
    this.windowManagementServiceRef = windowManagementService;
    this.chromeExtensionService = chromeExtensionService;
    this.desktopSessions = new Map();
    this.desktopSessionsByWindowId = new Map();
  }

  private sanitizeWindowIdForPath(windowId: string): string {
    const trimmed = typeof windowId === 'string' ? windowId.trim() : '';
    return (trimmed || 'window').replace(/[\\/:*?"<>|]+/g, '_');
  }

  private getDesktopSession(sessionId: string): DesktopSessionRecord | null {
    return this.desktopSessions.get(sessionId) ?? null;
  }

  private findDesktopSession(
    sessionId: string,
    agentId?: string,
    windowId?: string
  ): DesktopSessionRecord | null {
    const record = this.getDesktopSession(sessionId);
    if (!record) {
      return null;
    }

    if (agentId && record.agentId !== agentId) {
      return null;
    }

    if (windowId && record.windowId !== windowId) {
      return null;
    }

    return record;
  }

  private isDesktopAutomationSession(
    sessionId: string,
    agentId?: string,
    windowId?: string
  ): boolean {
    return this.findDesktopSession(sessionId, agentId, windowId) !== null;
  }

  private async shouldUseChromeExtension(windowId: string): Promise<boolean> {
    if (!this.chromeExtensionService) {
      return false;
    }

    if (!windowId) {
      return true;
    }

    try {
      const windowInfo = await this.windowManagementServiceRef.getWindowById(windowId, {
        includeOffScreen: true,
      });
      if (!windowInfo) {
        const hasPlaywrightSession = !!this.getSessionByWindowIdentifier(windowId);
        return !hasPlaywrightSession;
      }

      const appName = (windowInfo.appName || '').toLowerCase();
      const appId = (windowInfo.appId || '').toLowerCase();
      return appName.includes('chrome') || appId.includes('chrome');
    } catch {
      return false;
    }
  }

  private async tryExecuteViaChromeExtension(
    windowId: string,
    code: string
  ): Promise<BrowserProviderJavaScriptResult | null> {
    if (!(await this.shouldUseChromeExtension(windowId))) {
      return null;
    }

    const extensionResult = await this.chromeExtensionService.executeJavaScript(code);
    if (extensionResult.success) {
      return {
        success: true,
        returnValue: extensionResult.result,
      };
    }

    if (extensionResult.error === 'Chrome extension not available') {
      return null;
    }

    return {
      success: false,
      error: extensionResult.error || 'Chrome extension execution failed',
    };
  }

  private trackDesktopSession(
    sessionId: string,
    agentId: string,
    windowId: string,
    browserProfileId?: string
  ): void {
    if (!agentId) {
      throw new Error('Agent ID is required for desktop automation sessions');
    }

    if (!windowId || !windowId.trim()) {
      throw new Error('Desktop automation sessions require a windowId');
    }

    const canonicalWindowId = windowId.trim();
    this.desktopSessions.set(sessionId, {
      agentId,
      sessionId,
      windowId: canonicalWindowId,
      browserProfileId,
    });
    this.desktopSessionsByWindowId.set(canonicalWindowId, sessionId);
  }

  private untrackDesktopSession(sessionId: string): void {
    const record = this.desktopSessions.get(sessionId);
    if (record) {
      this.desktopSessionsByWindowId.delete(record.windowId);
    }
    this.desktopSessions.delete(sessionId);
  }

  private ensureDesktopSessionPath(sessionId: string, agentId: string, windowId: string): string {
    const sanitizedWindowId = this.sanitizeWindowIdForPath(windowId);
    return this.storageManagerRef.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'browsers', sanitizedWindowId],
      { ensureDirectory: true }
    );
  }

  private async resolveDesktopPreferenceFromProfile(profileId?: string): Promise<boolean | null> {
    if (!profileId) {
      return null;
    }

    try {
      const profile = await this.browserProfileServiceRef.getProfile(profileId);
      if (!profile) {
        return null;
      }
      const allowedOrigins = profile.settings?.securitySettings?.allowedOrigins;
      const hasSandboxRestrictions = Array.isArray(allowedOrigins) && allowedOrigins.length > 0;
      return hasSandboxRestrictions ? false : true;
    } catch {
      return null;
    }
  }

  private async shouldUseDesktopAutomation(options?: BrowserSecurityOptions): Promise<boolean> {
    if (process.platform !== 'darwin') {
      return false;
    }

    const profilePreference = await this.resolveDesktopPreferenceFromProfile(
      options?.browserProfileId
    );
    if (profilePreference !== null) {
      return profilePreference;
    }

    const allowedOrigins = options?.allowedOrigins;
    const hasSandboxRestrictions = Array.isArray(allowedOrigins) && allowedOrigins.length > 0;
    return (
      selectBrowserProvider({
        profileId: options?.browserProfileId,
        isSandboxed: hasSandboxRestrictions,
        platform: process.platform,
      }) === 'osa'
    );
  }

  async navigateToUrl(
    sessionId: string,
    windowId: string | undefined,
    url: string,
    options: BrowserSecurityOptions = {},
    agentId: string,
    retryAttempt: number = 0
  ): Promise<BrowserNavigationResult> {
    if (await this.shouldUseDesktopAutomation(options)) {
      return this.navigateWithDesktopAutomation(sessionId, windowId, url, options, agentId);
    }

    this.untrackDesktopSession(sessionId);
    return super.navigateToUrl(sessionId, windowId, url, options, agentId, retryAttempt);
  }

  private resolveRuntime(sessionId: string): BrowserRuntimeVariant {
    return this.isDesktopAutomationSession(sessionId) ? 'desktop' : 'playwright';
  }

  private assertNeverRuntime(value: never): never {
    throw new Error(`Unsupported browser runtime variant: ${value as string}`);
  }

  private async performDesktopNavigation(
    sessionId: string,
    requestedBrowserId: string | undefined,
    agentId: string,
    navigate: () => Promise<BrowserProviderNavigationResult>,
    browserProfileId?: string
  ): Promise<BrowserNavigationResult> {
    const result = await navigate();
    if (!result.success) {
      return result;
    }

    const rawWindowId = typeof result.windowId === 'string' ? result.windowId.trim() : '';
    if (!rawWindowId) {
      console.warn(
        '⚠️ [BrowserAutomationService] Desktop navigation succeeded without a windowId; skipping session tracking.'
      );
      return result;
    }

    this.trackDesktopSession(sessionId, agentId, rawWindowId, browserProfileId);
    const sessionPath = this.ensureDesktopSessionPath(sessionId, agentId, rawWindowId);

    // Register desktop session with browser profile history (same as Playwright sessions)
    if (browserProfileId) {
      await this.registerDesktopProfileSession(
        sessionId,
        browserProfileId,
        agentId,
        rawWindowId,
        result.url
      );
    }

    return {
      ...result,
      windowId: rawWindowId,
      sessionPath,
    };
  }

  /**
   * Register a desktop automation session with the browser profile history.
   * This ensures desktop browser sessions appear in the profile's session history
   * alongside Playwright sessions.
   */
  private async registerDesktopProfileSession(
    sessionId: string,
    browserProfileId: string,
    agentId: string,
    windowId: string,
    currentUrl?: string
  ): Promise<void> {
    try {
      const history = this.getProfileHistoryMap(browserProfileId);
      const now = new Date();

      if (!history.has(sessionId)) {
        // Create new session record - streamId is just windowId (no legacy prefix)
        history.set(sessionId, {
          sessionId,
          profileId: browserProfileId,
          agentId,
          runtime: 'chrome' as const,
          startTime: now.toISOString(),
          lastUrl: currentUrl,
          status: 'active' as const,
          windowId,
          streamId: windowId,
        });
        console.log(
          `📝 [BrowserAutomationService] Registered desktop session ${sessionId} with profile ${browserProfileId}`
        );
      } else {
        // Update existing record
        const record = history.get(sessionId)!;
        record.status = 'active';
        record.lastUrl = currentUrl;
        record.windowId = windowId;
      }

      // Persist to disk
      this.saveProfileHistory(browserProfileId);

      // Update profile stats
      await this.browserProfileServiceRef.recordSessionStart(browserProfileId, now);
    } catch (error) {
      console.warn(
        `⚠️ [BrowserAutomationService] Failed to register desktop session ${sessionId} with profile ${browserProfileId}:`,
        error
      );
    }
  }

  private resolveDesktopSharedPath(hostPath?: string | null): string {
    if (!hostPath) {
      return 'Unavailable';
    }

    const normalizedHost = path.resolve(hostPath);
    const userDataRoot = path.resolve(this.storageManagerRef.userDataPath);
    if (normalizedHost.startsWith(userDataRoot)) {
      const relative = path.relative(userDataRoot, normalizedHost).split(path.sep).join('/');
      return relative ? `~/.aglit-ai/${relative}` : '~/.aglit-ai';
    }

    return normalizedHost;
  }

  private findFirstExistingPath(candidates: string[]): string | undefined {
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return undefined;
  }

  private buildDesktopSessionPaths(sessionPath: string): BrowserSessionPathDetails {
    const screenshotHost = this.findFirstExistingPath([
      path.join(sessionPath, 'screenshots', 'latest.jpg'),
      path.join(sessionPath, 'screenshots', 'latest.png'),
      path.join(sessionPath, 'latest-screenshot.jpg'),
      path.join(sessionPath, 'latest-screenshot.png'),
    ]);

    const hostNetworkPath = path.join(sessionPath, 'network-requests');
    const hostConsolePath = path.join(sessionPath, 'console-logs.json');
    const hostActionsPath = path.join(sessionPath, 'user-actions.json');
    const pageHtmlHost = this.findFirstExistingPath([path.join(sessionPath, 'index.html')]);

    return {
      sessionPath: this.resolveDesktopSharedPath(sessionPath),
      screenshotPath: this.resolveDesktopSharedPath(screenshotHost),
      networkRequestsPath: this.resolveDesktopSharedPath(hostNetworkPath),
      consoleLogsPath: this.resolveDesktopSharedPath(hostConsolePath),
      pageHtmlPath: pageHtmlHost ? this.resolveDesktopSharedPath(pageHtmlHost) : undefined,
      userActionsPath: this.resolveDesktopSharedPath(hostActionsPath),
      hostPaths: {
        sessionPath,
        screenshotPath: screenshotHost ?? '',
        networkRequestsPath: hostNetworkPath,
        consoleLogsPath: hostConsolePath,
        ...(pageHtmlHost ? { pageHtmlPath: pageHtmlHost } : {}),
        userActionsPath: hostActionsPath,
      },
    };
  }

  private async buildDesktopToolMetadata(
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
    const desktopSession = this.getDesktopSession(sessionId);
    if (!desktopSession) {
      throw new Error(`Desktop session not found: ${sessionId}`);
    }

    const timestamp = new Date().toISOString();
    let currentUrl = options?.url;
    let title = options?.title;
    if (!currentUrl || !title) {
      try {
        const pageInfo = await this.desktopProvider.getPageInfo(sessionId);
        currentUrl = currentUrl ?? pageInfo.url;
        title = title ?? pageInfo.title;
      } catch {
        currentUrl = currentUrl ?? '';
        title = title ?? '';
      }
    }

    const sessionPath = this.ensureDesktopSessionPath(
      sessionId,
      desktopSession.agentId,
      desktopSession.windowId
    );
    const sessionPaths = this.buildDesktopSessionPaths(sessionPath);

    const metadata: BrowserToolMetadata = {
      sessionId,
      agentId: desktopSession.agentId,
      url: currentUrl ?? '',
      title: title ?? '',
      timestamp,
      pageOverview: null,
      sessionStats: this.getSessionStats(sessionId),
      pageMetadata: {
        title: title ?? '',
        url: currentUrl ?? '',
        timestamp,
        viewport: null,
        sessionId,
        agentId: desktopSession.agentId,
      },
      paths: {
        session: sessionPaths,
      },
      capturePath: undefined,
      screenshotPath: sessionPaths.screenshotPath,
      indexHtmlPath: sessionPaths.pageHtmlPath,
      networkRequestsPath: sessionPaths.networkRequestsPath,
      consoleLogsPath: sessionPaths.consoleLogsPath,
      traceZipPath: undefined,
    };

    return metadata;
  }

  private async navigateWithDesktopAutomation(
    sessionId: string,
    windowId: string | undefined,
    url: string,
    options: BrowserSecurityOptions,
    agentId: string
  ): Promise<BrowserNavigationResult> {
    const desktopOptions: BrowserProviderNavigateOptions = {
      browserType: options.browserType || 'chrome',
      displayNumber: options.displayNumber,
      timeoutMs: options.timeoutMs,
      agentId,
    };

    return this.performDesktopNavigation(
      sessionId,
      windowId,
      agentId,
      () => this.desktopProvider.navigate(sessionId, url, desktopOptions),
      options.browserProfileId
    );
  }

  async navigateWithDesktopAutomationNetworkLogs(
    sessionId: string,
    windowId: string,
    url: string,
    agentId: string,
    browserProfileId?: string
  ): Promise<BrowserNavigationResult> {
    return this.performDesktopNavigation(
      sessionId,
      windowId,
      agentId,
      () => this.desktopProvider.navigateWithNetworkLogs(sessionId, url, { agentId }),
      browserProfileId
    );
  }

  async triggerDesktopDownload(
    sessionId: string,
    url: string,
    options?: { newTab?: boolean }
  ): Promise<{ success: boolean }> {
    return this.desktopProvider.triggerDownload(sessionId, url, options);
  }

  async createNewPage(
    sessionId: string,
    url?: string
  ): Promise<{ success: boolean; pageIndex: number; url: string; title: string }> {
    const runtime = this.resolveRuntime(sessionId);
    switch (runtime) {
      case 'desktop': {
        const result = await this.desktopProvider.createNewTab(sessionId, url);
        return {
          success: result.success,
          pageIndex: result.pageIndex,
          url: result.url,
          title: result.title,
        };
      }
      case 'playwright':
        return super.createNewPage(sessionId, url);
      default:
        return this.assertNeverRuntime(runtime);
    }
  }

  async getAllPages(
    sessionId: string
  ): Promise<{ index: number; url: string; title: string; isActive: boolean }[]> {
    const runtime = this.resolveRuntime(sessionId);
    switch (runtime) {
      case 'desktop': {
        try {
          const tabs = await this.desktopProvider.listTabs(sessionId);
          if (tabs.length === 0) {
            const pageInfo = await this.desktopProvider.getPageInfo(sessionId);
            return [
              {
                index: 0,
                url: pageInfo.url ?? '',
                title: pageInfo.title ?? 'Browser Window',
                isActive: true,
              },
            ];
          }
          return tabs;
        } catch (error) {
          console.warn('[BrowserAutomationService] Failed to list desktop tabs:', error);
          return [];
        }
      }
      case 'playwright':
        return super.getAllPages(sessionId);
      default:
        return this.assertNeverRuntime(runtime);
    }
  }

  async closePage(
    sessionId: string,
    pageIndex: number
  ): Promise<{ success: boolean; remainingPages: number }> {
    const runtime = this.resolveRuntime(sessionId);
    switch (runtime) {
      case 'desktop': {
        const result = await this.desktopProvider.closeTab(sessionId, pageIndex);
        return {
          success: result.success,
          remainingPages: result.remainingTabs,
        };
      }
      case 'playwright':
        return super.closePage(sessionId, pageIndex);
      default:
        return this.assertNeverRuntime(runtime);
    }
  }

  async switchToPage(
    sessionId: string,
    pageIndex: number
  ): Promise<{ success: boolean; url: string; title: string }> {
    const runtime = this.resolveRuntime(sessionId);
    switch (runtime) {
      case 'desktop':
        return this.desktopProvider.switchToTab(sessionId, pageIndex);
      case 'playwright':
        return super.switchToPage(sessionId, pageIndex);
      default:
        return this.assertNeverRuntime(runtime);
    }
  }

  isOSASession(sessionId: string, agentId: string, windowId?: string): boolean {
    return this.isDesktopAutomationSession(sessionId, agentId, windowId);
  }

  async closeSession(
    sessionId: string,
    agentId?: string,
    windowId?: string
  ): Promise<{ recordingPath?: string; thumbnailPath?: string }> {
    const desktopEntry = this.findDesktopSession(sessionId, agentId, windowId);
    if (desktopEntry) {
      await this.desktopProvider.closeSession(sessionId);
      this.untrackDesktopSession(sessionId);
      return {};
    }

    this.untrackDesktopSession(sessionId);
    return super.closeSession(sessionId, agentId, windowId);
  }

  async closeAllSessions(): Promise<void> {
    await Promise.all([super.closeAllSessions(), this.desktopProvider.closeAllSessions()]);
    this.desktopSessions.clear();
    this.desktopSessionsByWindowId.clear();
  }

  /**
   * Close a browser session by windowId only (simpler API for resource cleanup)
   */
  async closeByWindowId(windowId: string): Promise<boolean> {
    // First check Playwright sessions
    const playwrightSession = this.getSessionByWindowIdentifier(windowId);
    if (playwrightSession) {
      await this.closeSession(
        playwrightSession.sessionId,
        playwrightSession.agentId,
        playwrightSession.windowId
      );
      return true;
    }

    // Check desktop automation sessions
    const desktopSessionId = this.desktopSessionsByWindowId.get(windowId.trim());
    if (desktopSessionId) {
      await this.desktopProvider.closeSession(desktopSessionId);
      this.untrackDesktopSession(desktopSessionId);
      return true;
    }

    const fallbackClosed = await this.desktopProvider.closeWindowById(windowId);
    if (fallbackClosed) {
      return true;
    }

    return false;
  }

  /**
   * Get all active browser windows for a security profile (for close all)
   */
  getActiveWindowsForSecurityProfile(
    browserProfileId: string
  ): Array<{ sessionId: string; agentId: string; windowId: string }> {
    const sessions = this.listSessions();
    const windows = sessions
      .filter(s => s.browserProfileId === browserProfileId)
      .map(s => ({ sessionId: s.sessionId, agentId: s.agentId, windowId: s.windowId }));

    for (const record of this.desktopSessions.values()) {
      if (record.browserProfileId === browserProfileId) {
        windows.push({
          sessionId: record.sessionId,
          agentId: record.agentId,
          windowId: record.windowId,
        });
      }
    }

    return windows;
  }

  /**
   * Get all active browser windows for a chat session (for close resources)
   */
  getActiveWindowsForChatSession(
    chatSessionId: string
  ): Array<{ sessionId: string; agentId: string; windowId: string }> {
    const sessions = this.listSessions();
    const windows = sessions
      .filter(s => s.sessionId === chatSessionId)
      .map(s => ({ sessionId: s.sessionId, agentId: s.agentId, windowId: s.windowId }));

    for (const record of this.desktopSessions.values()) {
      if (record.sessionId === chatSessionId) {
        windows.push({
          sessionId: record.sessionId,
          agentId: record.agentId,
          windowId: record.windowId,
        });
      }
    }

    return windows;
  }

  hasSession(sessionId: string): boolean {
    return super.hasSession(sessionId) || this.desktopProvider.hasSession(sessionId);
  }

  resolveSessionIdForAgent(
    agentId?: string,
    requestedSessionId?: string,
    windowId?: string
  ): string | undefined {
    const sessionId = super.resolveSessionIdForAgent(agentId, requestedSessionId, windowId);
    if (sessionId || !windowId) {
      return sessionId;
    }

    const trimmedBrowserId = windowId.trim();
    return this.desktopSessionsByWindowId.get(trimmedBrowserId);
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
    if (!this.isDesktopAutomationSession(sessionId, options?.agentId)) {
      return super.getConsoleLogSnapshot(sessionId, options);
    }

    const desktopSession = this.getDesktopSession(sessionId);
    if (!desktopSession) {
      throw new Error(`Desktop browser session not found: ${sessionId}`);
    }

    const rawLogs = await this.desktopProvider.getConsoleLogs(sessionId);
    const normalizedLogs: ConsoleLogEntry[] = Array.isArray(rawLogs)
      ? rawLogs.map(entry => ({
          timestamp: typeof entry.timestamp === 'number' ? entry.timestamp : Date.now(),
          type: entry.type || 'log',
          text: entry.text || '',
          location: entry.location ?? undefined,
          args: Array.isArray(entry.args) ? entry.args : [],
        }))
      : [];

    const logsWithIndex = normalizedLogs.map((entry, index) => ({ entry, index }));

    const countsByLevel = logsWithIndex.reduce<Record<string, number>>((acc, item) => {
      const key = (item.entry.type || 'log').toLowerCase();
      acc[key] = (acc[key] ?? 0) + 1;
      return acc;
    }, {});

    const requestedLevels = Array.isArray(options?.levels)
      ? options.levels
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

    const entries = pageEntries.map(item => {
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

    const sessionPath = this.ensureDesktopSessionPath(
      sessionId,
      desktopSession.agentId,
      desktopSession.windowId
    );
    const sessionPaths = this.buildDesktopSessionPaths(sessionPath);

    const hostPath = sessionPaths.hostPaths?.consoleLogsPath ?? sessionPaths.consoleLogsPath;

    try {
      await fs.promises.mkdir(path.dirname(hostPath), { recursive: true });
      await fs.promises.writeFile(hostPath, JSON.stringify(rawLogs ?? [], null, 2), 'utf-8');
    } catch (error) {
      console.warn(
        `⚠️ [BrowserAutomationService] Unable to persist desktop console logs for ${sessionId}:`,
        error
      );
    }

    const assetPath = this.toSessionAssetUri(hostPath);
    const sharedPath = sessionPaths.consoleLogsPath;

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

  getSessionInfo(sessionId: string) {
    return super.getSessionInfo(sessionId) ?? this.desktopProvider.getSessionInfo(sessionId);
  }

  async listBrowsersForAgent(agentId: string) {
    const browsers = await super.listBrowsersForAgent(agentId);
    const desktopSessions = await this.desktopProvider.listSessionsForAgent(agentId);
    return [...browsers, ...desktopSessions];
  }

  async getPageInfo(sessionId: string): Promise<BrowserProviderPageInfo> {
    if (this.isDesktopAutomationSession(sessionId)) {
      return this.desktopProvider.getPageInfo(sessionId);
    }
    return super.getPageInfo(sessionId);
  }

  override getSessionStats(sessionId: string): any {
    const stats = super.getSessionStats(sessionId);
    if (stats) {
      return stats;
    }

    const desktopSession = this.getDesktopSession(sessionId);
    if (!desktopSession) {
      return null;
    }

    const sessionInfo = this.desktopProvider.getSessionInfo(sessionId);
    return {
      sessionId,
      agentId: desktopSession.agentId,
      browserProfileId: undefined,
      createdAt: sessionInfo?.createdAt,
      networkRequests: 'captured_via_desktop',
      consoleLogs: 0,
      currentUrl: sessionInfo?.url ?? '',
    };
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
    if (!this.isDesktopAutomationSession(sessionId)) {
      return super.getLightweightMetadata(sessionId, options);
    }

    const metadata = await this.buildDesktopToolMetadata(sessionId, options);
    const preview = this.formatMetadataPreview(metadata);
    return { metadata, preview };
  }

  async executeJavaScript(
    windowId: string,
    code: string
  ): Promise<BrowserProviderJavaScriptResult> {
    const trimmedWindowId = typeof windowId === 'string' ? windowId.trim() : '';
    const extensionResult = await this.tryExecuteViaChromeExtension(trimmedWindowId, code);
    if (extensionResult) {
      return extensionResult;
    }

    if (process.platform === 'darwin') {
      try {
        return await this.desktopProvider.executeJavaScript(windowId, code);
      } catch {
        // Fall through to Playwright if AppleScript fails.
      }
    }

    if (trimmedWindowId) {
      const playwrightSession = this.getSessionByWindowIdentifier(trimmedWindowId);
      if (playwrightSession) {
        try {
          const normalized = ensureFinalExpressionReturns(code);
          const executableCode = normalized.code;
          if (normalized.addedImplicitReturn) {
            console.log(
              '[BrowserAutomationService] Auto-added return statement to capture script result.'
            );
          }

          const returnValue = await playwrightSession.page.evaluate(
            ({ script }) => {
              const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
              const fn = new AsyncFunction(script);
              return fn();
            },
            { script: executableCode }
          );

          playwrightSession.lastActivity = Date.now();

          return {
            success: true,
            returnValue,
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return {
            success: false,
            error: message,
          };
        }
      }
    }

    return {
      success: false,
      error: 'No available browser automation backend to execute JavaScript.',
    };
  }

  async clickAtCoordinates(
    sessionId: string,
    x: number,
    y: number,
    options?: { implicitWaitMs?: number }
  ): Promise<any> {
    if (this.isDesktopAutomationSession(sessionId)) {
      return this.desktopProvider.click(sessionId, x, y);
    }
    return super.clickAtCoordinates(sessionId, x, y, options);
  }

  async typeWithSpecialKeys(
    sessionId: string,
    text: string,
    options: {
      pressEnter?: boolean;
      specialKeys?: string[];
      clearBehavior?: 'none' | 'selectAllDelete';
    } = {}
  ): Promise<any> {
    if (this.isDesktopAutomationSession(sessionId)) {
      return this.desktopProvider.type(sessionId, text, {
        pressEnter: options.pressEnter,
        clearBeforeType: options.clearBehavior === 'selectAllDelete',
      });
    }
    return super.typeWithSpecialKeys(sessionId, text, options);
  }

  async scrollBy(sessionId: string, deltas: { deltaX?: number; deltaY?: number }): Promise<void> {
    if (this.isDesktopAutomationSession(sessionId)) {
      await this.desktopProvider.scroll(sessionId, deltas.deltaX ?? 0, deltas.deltaY ?? 0);
      return;
    }
    await super.scrollBy(sessionId, deltas);
  }

  triggerBackgroundCapture(
    sessionId: string,
    url?: string,
    toolName?: string,
    agentId?: string,
    windowId?: string
  ): void {
    if (this.isDesktopAutomationSession(sessionId, agentId, windowId)) {
      // Desktop automation already streams in the background; skip Playwright-specific capture logic.
      return;
    }
    super.triggerBackgroundCapture(sessionId, url, toolName, agentId, windowId);
  }

  async screenshot(
    sessionId: string,
    savePath: string,
    options?: BrowserProviderScreenshotOptions
  ): Promise<BrowserProviderScreenshotResult> {
    if (this.isDesktopAutomationSession(sessionId)) {
      return this.desktopProvider.screenshot(sessionId, savePath, options);
    }
    return super.screenshot(sessionId, savePath, options);
  }

  /**
   * Override to include desktop automation sessions in the profile session history.
   * This ensures OSA browser sessions appear alongside Playwright sessions.
   */
  async getSessionsForProfile(profileId: string): Promise<any[]> {
    // Get base results from parent (Playwright sessions)
    const baseResults = await super.getSessionsForProfile(profileId);
    const history = this.getProfileHistoryMap(profileId);

    // Check if any desktop sessions are active for this profile
    for (const [sessionId, desktopRecord] of this.desktopSessions.entries()) {
      const historyRecord = history.get(sessionId);
      if (!historyRecord || historyRecord.profileId !== profileId) {
        continue;
      }

      // Check if the desktop provider still has this session active
      const isActive = this.desktopProvider.hasSession(sessionId);
      if (isActive) {
        historyRecord.status = 'active';
        historyRecord.endTime = undefined;

        // Get current URL from desktop provider
        const sessionInfo = this.desktopProvider.getSessionInfo(sessionId);
        if (sessionInfo?.url) {
          historyRecord.lastUrl = sessionInfo.url;
        }
      }
    }

    // Re-map with updated desktop session status
    return baseResults.map(result => {
      const desktopRecord = this.desktopSessions.get(result.sessionId);
      if (desktopRecord) {
        const isActive = this.desktopProvider.hasSession(result.sessionId);
        const sessionInfo = this.desktopProvider.getSessionInfo(result.sessionId);
        return {
          ...result,
          isActive,
          status: isActive ? 'active' : result.status,
          currentUrl: sessionInfo?.url || result.currentUrl,
          runtime: 'chrome', // OSA uses native Chrome
        };
      }
      return result;
    });
  }
}

export type {
  BrowserConsoleLogSnapshot,
  BrowserSecurityOptions,
  BrowserToolMetadata,
  ElectronLogEntry,
} from './playwright-browser-provider';
export { BrowserAutomationService as BrowserService };
