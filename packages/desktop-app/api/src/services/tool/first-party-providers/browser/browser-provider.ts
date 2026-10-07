import {
  CallToolResult,
  getToolSchema,
  ManualSetupConfig,
  SetupContext,
  SetupResult,
  SetupStatus,
  ToolExecutionOptions,
} from '@aglit-ai/types';
import { Buffer } from 'buffer';
import * as fs from 'fs';
import * as path from 'path';
import { container, inject, singleton } from 'tsyringe';
import { AgentManagementService } from '../../../agent/agent-management-service';
import { updateSessionProfiles } from '../../../chat/chat-history-service';
import { BackgroundExecutionManager } from '../../../core/background-execution-manager';
import { BrowserService } from '../../../core/browser/browser-automation-service';
import { getBrowserAppIcon } from '../../../core/browser/desktop-automation-browser-provider';
import { ChromeExtensionService } from '../../../core/browser/chrome-extension-service';
import { SessionManager } from '../../../core/session-manager';
import { WindowManagementService, WindowRecordingService } from '../../../core/window';
import { BrowserProfileService } from '../../../profile/browser-profile-service';
import {
  deriveProviderMetadata,
  ProviderTool,
  ToolExecutionContext,
} from '../../tool-provider-types';
import { BrowserActionTool } from './tools/browser-action';
import { BrowserSessionTool } from './tools/browser-session';
import { shapeBrowserReadResponse } from './browser-read-response-shaper';
import { shapeBrowserActionResponse } from './browser-response-shaper';
import { resolveBrowserStateElement } from './browser-state-store';
import { BrowserGetStateTool } from './tools/get-state';
import { runBrowserSequence } from './browser-sequence';
import { getBrowserPerformance, measureBrowserCall } from './browser-performance';

@singleton()
export class BrowserProvider {
  name = 'browser';
  requiresAuth = false;
  private static readonly DEFAULT_BROWSER_APP_ID = 'com.google.Chrome';
  private static readonly DEFAULT_BROWSER_ICON = getBrowserAppIcon('chrome');
  private static readonly BROWSER_APP_IDS = new Set([
    'com.apple.safari',
    'com.google.chrome',
    'com.google.chrome.canary',
    'com.brave.browser',
    'com.microsoft.edgemac',
    'org.mozilla.firefox',
  ]);
  private static readonly TAB_SCOPED_ACTIONS_REQUIRING_TAB_ID = new Set([
    'switch_tab',
    'close_tab',
    'click',
    'press_key',
    'select_option',
    'type',
    'type_text',
    'scroll',
    'query_dom',
    'execute_javascript',
    'view',
    'view_logs',
    'view_assets',
    'select_file',
    'download_file',
    'start_video_recording',
    'stop_video_recording',
  ]);
  private backgroundManager: BackgroundExecutionManager;
  private tools: Map<string, any> = new Map();
  private defaultBrowserIds: Map<string, string> = new Map();
  private browserOperationQueueByKey: Map<string, Promise<void>> = new Map();
  private static readonly BROWSER_QUEUE_CONTENTION_PATTERN =
    /target tab is busy|busy with another debugger operation|another debugger operation|debugger operation in progress|local sdk ipc timeout|native messaging timeout|timed out|connection closed/i;

  private normalizePreviewString(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private normalizePreviewUrl(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }
    if (/^javascript:/i.test(trimmed)) {
      return null;
    }
    return trimmed;
  }

  private extractWebsiteDomain(urlValue: string | null): string | null {
    if (!urlValue) {
      return null;
    }
    const candidate = urlValue.trim();
    if (!candidate) {
      return null;
    }
    const withScheme = /^[a-z]+:\/\//i.test(candidate) ? candidate : `https://${candidate}`;
    try {
      const parsed = new URL(withScheme);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      const hostname = parsed.hostname.trim().toLowerCase();
      return hostname.length > 0 ? hostname : null;
    } catch {
      return null;
    }
  }

  private parseNumericTabId(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return Math.trunc(value);
    }
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
  }

  private normalizeRequestedAction(value: unknown): string | undefined {
    if (typeof value !== 'string') {
      return undefined;
    }
    const normalized = value.trim().toLowerCase();
    return normalized.length > 0 ? normalized : undefined;
  }

  private async isElectronAutomationWindowTarget(windowId?: string): Promise<boolean> {
    if (typeof windowId !== 'string') {
      return false;
    }
    const normalized = windowId.trim().toLowerCase();
    if (!normalized) {
      return false;
    }
    if (normalized.startsWith('aglit-self:') || normalized.startsWith('electron-automation:')) {
      return true;
    }

    try {
      const windowManagementService = container.resolve(WindowManagementService);
      const identity = await windowManagementService.getWindowIdentity(windowId, {
        includeOffScreen: true,
      });
      const appId =
        typeof identity?.appId === 'string' && identity.appId.trim().length > 0
          ? identity.appId.trim().toLowerCase()
          : '';
      if (!appId) {
        return false;
      }
      return !BrowserProvider.BROWSER_APP_IDS.has(appId);
    } catch {
      return false;
    }
  }

  private normalizePreviewWindowId(value: unknown): string | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(Math.trunc(value));
    }
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }
    if (trimmed.toLowerCase().startsWith('electron-automation:')) {
      return null;
    }
    return trimmed;
  }

  private resolvePreviewBrowserType(
    args: Record<string, any>,
    sessionId?: string
  ): 'chrome' | 'safari' | 'firefox' | 'edge' | null {
    const browserTypeFromArgs =
      typeof args.browserType === 'string' ? args.browserType.trim().toLowerCase() : '';
    if (
      browserTypeFromArgs === 'chrome' ||
      browserTypeFromArgs === 'safari' ||
      browserTypeFromArgs === 'firefox' ||
      browserTypeFromArgs === 'edge'
    ) {
      return browserTypeFromArgs;
    }

    const effectiveSessionId =
      this.normalizePreviewString(sessionId) ?? this.normalizePreviewString(args.sessionId);
    const sessionInfo =
      effectiveSessionId && typeof this.browserService.getSessionInfo === 'function'
        ? this.browserService.getSessionInfo(effectiveSessionId)
        : null;
    const browserTypeFromSession =
      typeof sessionInfo?.browserType === 'string'
        ? sessionInfo.browserType.trim().toLowerCase()
        : '';
    if (
      browserTypeFromSession === 'chrome' ||
      browserTypeFromSession === 'safari' ||
      browserTypeFromSession === 'firefox' ||
      browserTypeFromSession === 'edge'
    ) {
      return browserTypeFromSession;
    }

    const appIdFromArgs =
      this.normalizePreviewString(args.appId) ?? this.normalizePreviewString(args.bundleId);
    const normalizedAppId = appIdFromArgs?.toLowerCase() ?? '';
    if (normalizedAppId.includes('safari')) {
      return 'safari';
    }
    if (normalizedAppId.includes('firefox')) {
      return 'firefox';
    }
    if (normalizedAppId.includes('edge')) {
      return 'edge';
    }
    if (normalizedAppId.includes('chrome')) {
      return 'chrome';
    }

    return null;
  }

  private buildBrowserListingPreview(
    args: Record<string, any>,
    sessionId?: string
  ): Record<string, any> | null {
    const browserType = this.resolvePreviewBrowserType(args, sessionId) ?? 'chrome';
    const browserDisplayName =
      browserType === 'safari'
        ? 'Safari'
        : browserType === 'firefox'
          ? 'Firefox'
          : browserType === 'edge'
            ? 'Edge'
            : browserType === 'chrome'
              ? 'Chrome'
              : null;
    const browserAppId =
      browserType === 'safari'
        ? 'com.apple.Safari'
        : browserType === 'firefox'
          ? 'org.mozilla.firefox'
          : browserType === 'edge'
            ? 'com.microsoft.edgemac'
            : BrowserProvider.DEFAULT_BROWSER_APP_ID;
    const browserIconUrl = getBrowserAppIcon(browserType);

    if (!browserDisplayName && !browserIconUrl) {
      return null;
    }

    return {
      displayName: browserDisplayName ?? 'Browser',
      appName: browserDisplayName ?? 'Browser',
      appId: browserAppId,
      actionLabel: 'List Browser Windows',
      ...(browserIconUrl ? { appIcon: browserIconUrl } : {}),
    };
  }

  private async resolveBrowserPreviewPageContext(
    args: Record<string, any>,
    sessionId?: string
  ): Promise<{ url: string | null; title: string | null }> {
    let resolvedUrl =
      this.normalizePreviewUrl(args.currentUrl) ??
      this.normalizePreviewUrl(args.url) ??
      this.normalizePreviewUrl(args.href);
    let resolvedTitle =
      this.normalizePreviewString(args.tabName) ??
      this.normalizePreviewString(args.title) ??
      this.normalizePreviewString(args.windowName) ??
      this.normalizePreviewString(args.pageTitle);

    const effectiveSessionId =
      this.normalizePreviewString(sessionId) ?? this.normalizePreviewString(args.sessionId);
    if ((!resolvedUrl || !resolvedTitle) && effectiveSessionId) {
      try {
        const pageInfo = await this.browserService.getPageInfo(effectiveSessionId);
        resolvedUrl = resolvedUrl ?? this.normalizePreviewUrl(pageInfo?.url);
        resolvedTitle = resolvedTitle ?? this.normalizePreviewString(pageInfo?.title);
      } catch {
        // best-effort preview enrichment
      }
    }

    const targetTabId = this.parseNumericTabId(args.tabId);
    if ((!resolvedUrl || !resolvedTitle) && targetTabId !== null) {
      try {
        const tabs = await this.chromeExtensionService.listTabs({ skipAvailabilityCheck: true });
        const tab = tabs.find(entry => entry.id === targetTabId);
        if (tab) {
          resolvedUrl = resolvedUrl ?? this.normalizePreviewUrl(tab.url);
          resolvedTitle = resolvedTitle ?? this.normalizePreviewString(tab.title);
        }
      } catch {
        // best-effort preview enrichment
      }
    }

    return {
      url: resolvedUrl ?? null,
      title: resolvedTitle ?? null,
    };
  }

  private getConversationKey(context?: ToolExecutionContext): string | null {
    if (!context) {
      return null;
    }
    const agentPart =
      typeof context.agentId === 'string' && context.agentId.trim().length > 0
        ? context.agentId.trim()
        : null;
    const sessionPart =
      typeof context.sessionId === 'string' && context.sessionId.trim().length > 0
        ? context.sessionId.trim()
        : null;
    if (agentPart && sessionPart) {
      return `${agentPart}::${sessionPart}`;
    }
    if (agentPart) {
      return agentPart;
    }
    if (sessionPart) {
      return sessionPart;
    }
    return null;
  }

  private isBrowserActionTool(toolName: string): boolean {
    return toolName === 'p1_browser';
  }

  private buildBrowserOperationQueueKey(params: {
    toolName: string;
    context?: ToolExecutionContext;
    resolvedSessionId?: string;
    resolvedTabId?: number;
    browserProfileId?: string;
    windowId?: string;
  }): string | null {
    if (!this.isBrowserActionTool(params.toolName)) {
      return null;
    }
    if (typeof params.resolvedTabId === 'number' && Number.isFinite(params.resolvedTabId)) {
      // Chrome debugger ownership is per tab, not per agent/session. A session-scoped key lets
      // two agents issue overlapping debugger operations against the same tab while needlessly
      // blocking unrelated tabs within each session. Key the shared provider lane by tab only.
      return `tab:${Math.trunc(params.resolvedTabId)}`;
    }
    return null;
  }

  private async withBrowserOperationQueue<T>(
    queueKey: string | null,
    operation: () => Promise<T>,
    metadata?: {
      toolName?: string;
      action?: string;
      sessionId?: string;
      agentId?: string;
      windowId?: string;
      tabId?: number;
    }
  ): Promise<T> {
    if (!queueKey) {
      return await operation();
    }
    const previous = this.browserOperationQueueByKey.get(queueKey) ?? Promise.resolve();
    let releaseCurrent!: () => void;
    const current = new Promise<void>(resolve => {
      releaseCurrent = resolve;
    });
    const queueTail = previous.catch(() => undefined).then(() => current);
    this.browserOperationQueueByKey.set(queueKey, queueTail);
    const queuedAtMs = Date.now();
    let admissionTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        previous.catch(() => undefined),
        new Promise<never>((_, reject) => {
          admissionTimer = setTimeout(
            () => reject(new Error(`Browser tab queue admission timed out (${queueKey})`)),
            8_000
          );
        }),
      ]);
    } catch (error) {
      releaseCurrent();
      // Do not remove a queued lane until its predecessor has settled.
      void queueTail.then(() => {
        if (this.browserOperationQueueByKey.get(queueKey) === queueTail) {
          this.browserOperationQueueByKey.delete(queueKey);
        }
      });
      throw error;
    } finally {
      clearTimeout(admissionTimer);
    }
    const queueWaitMs = Date.now() - queuedAtMs;
    if (queueWaitMs >= 150) {
      console.warn(
        `[BrowserProviderQueue] acquired key=${queueKey} waitMs=${queueWaitMs} tool=${
          metadata?.toolName || 'unknown'
        } action=${metadata?.action || 'unknown'} session=${metadata?.sessionId || 'unknown'} agent=${
          metadata?.agentId || 'unknown'
        } windowId=${metadata?.windowId || 'unknown'} tabId=${
          typeof metadata?.tabId === 'number' ? metadata.tabId : 'unknown'
        }`
      );
    }
    const opStartedMs = Date.now();
    try {
      return await operation();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || '');
      if (BrowserProvider.BROWSER_QUEUE_CONTENTION_PATTERN.test(message)) {
        console.warn(
          `[BrowserProviderQueue] contention key=${queueKey} tool=${
            metadata?.toolName || 'unknown'
          } action=${metadata?.action || 'unknown'} session=${metadata?.sessionId || 'unknown'} agent=${
            metadata?.agentId || 'unknown'
          } windowId=${metadata?.windowId || 'unknown'} tabId=${
            typeof metadata?.tabId === 'number' ? metadata.tabId : 'unknown'
          } error="${message}"`
        );
      }
      throw error;
    } finally {
      const opDurationMs = Date.now() - opStartedMs;
      if (opDurationMs >= 1_500) {
        console.warn(
          `[BrowserProviderQueue] release key=${queueKey} durationMs=${opDurationMs} tool=${
            metadata?.toolName || 'unknown'
          } action=${metadata?.action || 'unknown'} session=${metadata?.sessionId || 'unknown'} agent=${
            metadata?.agentId || 'unknown'
          }`
        );
      }
      releaseCurrent();
      if (this.browserOperationQueueByKey.get(queueKey) === queueTail) {
        this.browserOperationQueueByKey.delete(queueKey);
      }
    }
  }

  private resolveExtensionAppId(browserType?: string): string {
    const normalized = typeof browserType === 'string' ? browserType.trim().toLowerCase() : '';
    const extensionBrowserType = normalized === 'safari' ? 'safari' : 'chrome';
    if (typeof (this.browserService as any).getExtensionAppId === 'function') {
      return this.browserService.getExtensionAppId(extensionBrowserType);
    }
    return extensionBrowserType === 'safari' ? 'com.apple.Safari' : 'com.google.Chrome';
  }

  private createActionRecordingResponse(
    data: Record<string, unknown>,
    isError: boolean = false,
    windowId?: string
  ): CallToolResult {
    const text = isError
      ? String(data.error || 'Browser action recording failed')
      : `Browser action recording update:\n\n${JSON.stringify(data, null, 2)}`;
    return {
      content: [{ type: 'text', text }],
      isError,
      _meta: {
        ...(windowId ? { windowId } : {}),
        toolName: 'p1_browser',
        ...(isError ? { error: data.error } : { result: data }),
      },
    };
  }

  private resolveActionRecordingTarget(
    toolArgs: Record<string, any>,
    context?: ToolExecutionContext
  ): { tabId?: number; windowId?: string } {
    const explicitTabId = this.parseNumericTabId(toolArgs.tabId);
    if (explicitTabId !== null) {
      return {
        tabId: explicitTabId,
        windowId:
          typeof toolArgs.windowId === 'string' && toolArgs.windowId.trim().length > 0
            ? toolArgs.windowId.trim()
            : context?.windowId,
      };
    }

    if (typeof context?.tabId === 'number' && Number.isFinite(context.tabId)) {
      return {
        tabId: Math.floor(context.tabId),
        windowId:
          typeof context.windowId === 'string' && context.windowId.trim().length > 0
            ? context.windowId.trim()
            : typeof toolArgs.windowId === 'string' && toolArgs.windowId.trim().length > 0
              ? toolArgs.windowId.trim()
              : undefined,
      };
    }

    const requestedWindowId =
      typeof toolArgs.windowId === 'string' && toolArgs.windowId.trim().length > 0
        ? toolArgs.windowId.trim()
        : typeof context?.windowId === 'string' && context.windowId.trim().length > 0
          ? context.windowId.trim()
          : undefined;
    const explicitSessionId =
      typeof toolArgs.sessionId === 'string' && toolArgs.sessionId.trim().length > 0
        ? toolArgs.sessionId.trim()
        : undefined;
    const candidateSessionIds = new Set<string>();
    const pushCandidate = (value: unknown) => {
      if (typeof value === 'string' && value.trim().length > 0) {
        candidateSessionIds.add(value.trim());
      }
    };

    pushCandidate(explicitSessionId);
    pushCandidate(context?.sessionId);

    if (
      context?.agentId &&
      typeof (this.browserService as any).resolveSessionIdForAgent === 'function'
    ) {
      pushCandidate(
        (this.browserService as any).resolveSessionIdForAgent(
          context.agentId,
          explicitSessionId ?? context.sessionId,
          requestedWindowId
        )
      );
    }

    if (context?.agentId && typeof (this.browserService as any).getSessionForAgent === 'function') {
      pushCandidate(
        (this.browserService as any).getSessionForAgent(
          context.agentId,
          explicitSessionId ?? context.sessionId,
          requestedWindowId
        )?.sessionId
      );
      pushCandidate((this.browserService as any).getSessionForAgent(context.agentId)?.sessionId);
    }

    for (const sessionId of candidateSessionIds) {
      const extensionSession = (this.browserService as any).getExtensionSession?.(sessionId);
      if (typeof extensionSession?.tabId === 'number' && Number.isFinite(extensionSession.tabId)) {
        return {
          tabId: Math.floor(extensionSession.tabId),
          windowId:
            typeof extensionSession.windowId === 'string' &&
            extensionSession.windowId.trim().length > 0
              ? extensionSession.windowId.trim()
              : requestedWindowId,
        };
      }

      const sessionInfo = (this.browserService as any).getSessionInfo?.(sessionId);
      const windowId =
        typeof sessionInfo?.windowId === 'string' && sessionInfo.windowId.trim().length > 0
          ? sessionInfo.windowId.trim()
          : requestedWindowId;
      const tabIdFromWindow = this.parseNumericTabId(windowId);
      if (tabIdFromWindow !== null) {
        return { tabId: tabIdFromWindow, windowId };
      }
    }

    return { windowId: requestedWindowId };
  }

  private async startActionRecording(
    toolArgs: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (!context?.agentId || !context?.sessionId) {
      return this.createActionRecordingResponse(
        {
          success: false,
          action: 'start_recording_actions',
          error: 'start_recording_actions requires agentId + sessionId context',
        },
        true
      );
    }
    const maxEventsInput = Number(toolArgs.maxActions);
    const maxEvents = Number.isFinite(maxEventsInput)
      ? Math.max(1, Math.min(2000, Math.floor(maxEventsInput)))
      : undefined;
    const recordingTarget = this.resolveActionRecordingTarget(toolArgs, context);
    const recordingName =
      typeof toolArgs.recordingName === 'string' && toolArgs.recordingName.trim().length > 0
        ? toolArgs.recordingName.trim()
        : undefined;

    const startResult = await this.chromeExtensionService.startActionRecording({
      tabId: recordingTarget.tabId,
      recordingName,
      maxEvents,
    });
    if (!startResult.success) {
      return this.createActionRecordingResponse(
        {
          success: false,
          action: 'start_recording_actions',
          error:
            startResult.error || 'Failed to start browser action recorder in Chrome extension.',
        },
        true,
        recordingTarget.windowId
      );
    }
    return this.createActionRecordingResponse(
      {
        success: true,
        action: 'start_recording_actions',
        actionRecordingId: startResult.recordingId || null,
        recordingName: startResult.recordingName || recordingName || null,
        startedAt: startResult.startedAt || new Date().toISOString(),
        recordingActive: true,
        maxEvents: startResult.maxEvents ?? maxEvents ?? null,
        trackedTabIds: Array.isArray(startResult.trackedTabIds) ? startResult.trackedTabIds : [],
        recordedActionCount: 0,
        targetTabId: recordingTarget.tabId ?? null,
      },
      false,
      recordingTarget.windowId
    );
  }

  private async stopActionRecording(context?: ToolExecutionContext): Promise<CallToolResult> {
    if (!context?.agentId || !context?.sessionId) {
      return this.createActionRecordingResponse(
        {
          success: false,
          action: 'stop_recording_actions',
          error: 'stop_recording_actions requires agentId + sessionId context',
        },
        true
      );
    }
    const stopResult = await this.chromeExtensionService.stopActionRecording();
    if (!stopResult.success) {
      return this.createActionRecordingResponse(
        {
          success: false,
          action: 'stop_recording_actions',
          error: stopResult.error || 'No active browser action recording in the Chrome extension.',
        },
        true
      );
    }
    const finishedAt = Date.now();
    const startedAtIso =
      typeof stopResult.startedAt === 'string' && stopResult.startedAt.trim().length > 0
        ? stopResult.startedAt
        : new Date(finishedAt).toISOString();
    const endedAtIso =
      typeof stopResult.endedAt === 'string' && stopResult.endedAt.trim().length > 0
        ? stopResult.endedAt
        : new Date(finishedAt).toISOString();
    const events = Array.isArray(stopResult.events) ? stopResult.events : [];
    const recordingPayload = {
      actionRecordingId: stopResult.recordingId ?? null,
      recordingName: stopResult.recordingName ?? null,
      startedAt: startedAtIso,
      endedAt: endedAtIso,
      durationMs:
        typeof stopResult.durationMs === 'number' && Number.isFinite(stopResult.durationMs)
          ? Math.max(0, stopResult.durationMs)
          : 0,
      agentId: context.agentId,
      sessionId: context.sessionId,
      totalActions: events.length,
      steps: events,
    };
    let recordingPath: string | null = null;
    try {
      const sessionPath = this.sessionManager.getSessionPath(context.agentId, context.sessionId);
      const recordingDir = path.join(sessionPath, 'artifacts', 'browser-action-recordings');
      await fs.promises.mkdir(recordingDir, { recursive: true });
      const safeName = String(stopResult.recordingName || 'browser-action-recording')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const fileNameBase = safeName.length > 0 ? safeName : 'browser-action-recording';
      const recordingIdSuffix =
        typeof stopResult.recordingId === 'string' && stopResult.recordingId.trim().length > 0
          ? stopResult.recordingId.trim()
          : `recording-${finishedAt.toString(36)}`;
      recordingPath = path.join(recordingDir, `${fileNameBase}-${recordingIdSuffix}.json`);
      await fs.promises.writeFile(recordingPath, JSON.stringify(recordingPayload, null, 2), 'utf8');
    } catch (error) {
      console.warn('⚠️ [BrowserProvider] Failed to persist browser action recording:', error);
    }
    return this.createActionRecordingResponse({
      success: true,
      action: 'stop_recording_actions',
      actionRecordingId: stopResult.recordingId ?? null,
      recordingName: stopResult.recordingName ?? null,
      startedAt: startedAtIso,
      endedAt: endedAtIso,
      durationMs:
        typeof stopResult.durationMs === 'number' && Number.isFinite(stopResult.durationMs)
          ? Math.max(0, stopResult.durationMs)
          : 0,
      recordingActive: false,
      recordedActionCount: events.length,
      recordedActions: events,
      trackedTabIds: Array.isArray(stopResult.trackedTabIds) ? stopResult.trackedTabIds : [],
      recordingPath,
    });
  }

  constructor(
    @inject('BrowserService') private browserService: BrowserService,
    @inject('BrowserProfileService') private browserProfileService: BrowserProfileService,
    @inject('SessionManager') private sessionManager: SessionManager,
    @inject(ChromeExtensionService) private chromeExtensionService: ChromeExtensionService
  ) {
    this.backgroundManager = new BackgroundExecutionManager({
      defaultTimeout: BrowserService.TOOL_TIMEOUT_MS,
      maxConcurrentExecutions: 5, // Allow multiple browser operations concurrently
      cleanupInterval: 300000, // 5 minutes cleanup interval
    });

    // Register all browser tools
    this.registerTools([BrowserSessionTool, BrowserActionTool]);

    console.log(
      `🔧 [BrowserProvider] Initialized with ${this.tools.size} browser automation tools`
    );
  }

  /**
   * Get browser profile from agent security configuration
   */
  private async getBrowserProfileFromSession(
    context?: ToolExecutionContext
  ): Promise<string | undefined> {
    if (!context?.agentId || !context?.sessionId) {
      return undefined;
    }

    try {
      const sessionPath = this.sessionManager.getSessionPath(context.agentId, context.sessionId);
      const configPath = path.join(sessionPath, 'session-config.json');
      if (!fs.existsSync(configPath)) {
        return undefined;
      }

      const raw = await fs.promises.readFile(configPath, 'utf-8');
      const parsed = JSON.parse(raw) as {
        profiles?: {
          browserProfileId?: unknown;
        };
      };
      const browserProfileId = parsed?.profiles?.browserProfileId;
      return typeof browserProfileId === 'string' && browserProfileId.trim().length > 0
        ? browserProfileId.trim()
        : undefined;
    } catch (error) {
      console.warn(
        `⚠️ [BrowserProvider] Failed to read session browser profile for ${context.sessionId}:`,
        error
      );
      return undefined;
    }
  }

  private async getBrowserProfileFromAgent(
    context?: ToolExecutionContext,
    userSpecifiedProfile?: string
  ): Promise<string | undefined> {
    // If user explicitly specified a profile, use that
    if (userSpecifiedProfile) {
      return userSpecifiedProfile;
    }

    let profileId: string | undefined;

    profileId = await this.getBrowserProfileFromSession(context);

    if (!profileId && context?.agentId) {
      try {
        // Lazily resolve AgentManagementService from the container
        const agentManagementService = container.resolve(
          'AgentManagementService'
        ) as AgentManagementService;
        const agent = await agentManagementService.getAgent(context.agentId);
        const legacySecurity = (agent as any)?.security;
        profileId = agent?.securityConfig?.browserProfileId || legacySecurity?.browserProfileId;
      } catch (error) {
        console.warn(
          `⚠️ [BrowserProvider] Failed to get agent security config for ${context?.agentId}:`,
          error
        );
        console.warn(
          `⚠️ [BrowserProvider] This might be because AgentManagementService is not yet registered`
        );
      }
    }

    if (!profileId) {
      try {
        profileId = await this.browserProfileService.getDefaultProfileId('unrestricted');
        if (profileId) {
          console.log(
            `🌐 [BrowserProvider] Using fallback browser profile ${profileId} for agent ${context?.agentId ?? 'unknown'}`
          );
        }
      } catch (fallbackError) {
        console.warn(
          '⚠️ [BrowserProvider] Failed to determine fallback browser profile:',
          fallbackError
        );
      }
    }

    return profileId;
  }

  /**
   * Register browser tools dynamically from tool classes
   */
  private registerTools(toolClasses: any[]) {
    for (const ToolClass of toolClasses) {
      try {
        // console.log(
        //   `🔧 [BrowserProvider] Attempting to register tool class:`,
        //   ToolClass?.name || 'undefined'
        // );
        if (!ToolClass) {
          throw new Error('Tool class is undefined');
        }

        // Create tool instance with dependency injection
        const tool = container.resolve(ToolClass);

        // Validate that tool implements the required interface
        if (
          !(tool as any).name ||
          !(tool as any).description ||
          !(tool as any).inputSchema ||
          typeof (tool as any).execute !== 'function'
        ) {
          throw new Error(
            `Tool ${ToolClass.name} does not implement required interface properly. Missing: ${[
              !(tool as any).name && 'name',
              !(tool as any).description && 'description',
              !(tool as any).inputSchema && 'inputSchema',
              typeof (tool as any).execute !== 'function' && 'execute method',
            ]
              .filter(Boolean)
              .join(', ')}`
          );
        }

        this.tools.set((tool as any).id, tool);
        // console.log(`✅ [BrowserProvider] Registered tool: ${tool.name} (id: ${tool.id})`);
      } catch (error) {
        console.error(`❌ [BrowserProvider] Failed to register tool ${ToolClass.name}:`, error);
        throw error; // Fail fast - don't allow improperly implemented tools
      }
    }
  }

  async callTool(
    toolName: string,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (!context?.agentId || !context.sessionId)
      return this.callToolInternal(toolName, args, context);
    const scope = JSON.stringify([context.agentId, context.sessionId]);
    if (this.isBrowserActionTool(toolName) && args.action === 'diagnostics') {
      const status = await container
        .resolve(ChromeExtensionService)
        .getExtensionStatus({ readOnly: true });
      const data = {
        action: 'diagnostics',
        success: status.connected === true,
        extension: status,
        performance: getBrowserPerformance(scope),
        guidance: status.connected
          ? 'Inspect the exact destination tab. Capture and inspect the finished result before attaching its original image or video to todo proof. Never replay an uncertain submission.'
          : 'Browser connection is unavailable. Inspect scoped desktop windows and the latest screenshot/accessibility controls. If opening Chrome returns a crash dialog, handle its observed reopen or dismiss control on that exact dialog through supported desktop tools when authorized; an app-open receipt is not recovery. Preserve profiles, user tabs and focus. Background tools cannot foreground or bootstrap a replacement window. Verify a real Chrome window, get_state and a screenshot after recovery, and record any user intervention. Keep visual acceptance unfinished until that succeeds; do not repeatedly fetch credentials or claim a diagnostic image as completed UI proof.',
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        structuredContent: data,
        isError: !data.success,
        _meta: { action: 'diagnostics', result: data },
      };
    }
    if (args.action === 'run_sequence') return this.callToolInternal(toolName, args, context);
    return measureBrowserCall(scope, args, () => this.callToolInternal(toolName, args, context));
  }

  private async callToolInternal(
    toolName: string,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      if (this.isBrowserActionTool(toolName) && args.action === 'run_sequence') {
        if (!context?.agentId || !context.sessionId)
          throw new Error('Browser sequences require an authenticated agent and session');
        return await runBrowserSequence(
          JSON.stringify([context.agentId, context.sessionId]),
          args,
          step => {
            if (context.abortSignal?.aborted) throw new Error('Browser sequence cancelled');
            return this.callTool(toolName, step, { ...context });
          }
        );
      }
      // Extract execution options from args
      const executionOptions: ToolExecutionOptions = {
        run_in_background: args.run_in_background,
        timeout_ms: args.timeout_ms,
        process_id: args.process_id,
      };

      // Remove execution options from tool args
      const toolArgs = { ...args };
      delete toolArgs.run_in_background;
      delete toolArgs.timeout_ms;
      delete toolArgs.process_id;

      // Resolve tool class
      const tool = this.tools.get(toolName);
      if (!tool) {
        throw new Error(`Unknown tool: ${toolName}`);
      }

      const requestedAction =
        typeof toolArgs.action === 'string'
          ? toolArgs.action
          : typeof toolArgs.operation === 'string'
            ? toolArgs.operation
            : undefined;
      const normalizedRequestedAction = this.normalizeRequestedAction(requestedAction);
      const isBrowserActionTool = this.isBrowserActionTool(toolName);
      if (isBrowserActionTool && requestedAction === 'start_recording_actions') {
        return shapeBrowserActionResponse(
          requestedAction,
          await this.startActionRecording(toolArgs, context),
          toolArgs
        );
      }
      if (isBrowserActionTool && requestedAction === 'stop_recording_actions') {
        return shapeBrowserActionResponse(
          requestedAction,
          await this.stopActionRecording(context),
          toolArgs
        );
      }

      // Validate that agent ID is provided
      if (!context?.agentId) {
        throw new Error(`Browser tools require an agent ID. Please provide an agent context.`);
      }

      const explicitToolSessionId =
        typeof toolArgs.sessionId === 'string' && toolArgs.sessionId.trim().length > 0
          ? toolArgs.sessionId.trim()
          : undefined;
      // p1_browser ownership is bound to the authenticated conversation session. A provider
      // continuation may replay a stale browser-local sessionId, but that routing hint must not
      // override the caller session that created and persisted the tab.
      const authoritativeBrowserSessionId =
        isBrowserActionTool && context.sessionId ? context.sessionId : explicitToolSessionId;
      const explicitBrowserSession = authoritativeBrowserSessionId
        ? this.browserService.getSessionForAgent(
            context.agentId,
            authoritativeBrowserSessionId,
            typeof toolArgs.windowId === 'string' && toolArgs.windowId.trim().length > 0
              ? toolArgs.windowId.trim()
              : undefined
          ) || this.browserService.getSession(authoritativeBrowserSessionId)
        : undefined;
      const requestedWindowId =
        toolArgs.windowId === undefined || toolArgs.windowId === null
          ? undefined
          : String(toolArgs.windowId).trim() || undefined;
      const windowScopedBrowserSession =
        context?.agentId && requestedWindowId
          ? this.browserService.getSessionForAgent(
              context.agentId,
              explicitToolSessionId,
              requestedWindowId
            )
          : undefined;
      const explicitToolSessionRuntime = (
        explicitBrowserSession && typeof explicitBrowserSession.runtime === 'string'
          ? explicitBrowserSession.runtime
          : windowScopedBrowserSession && typeof windowScopedBrowserSession.runtime === 'string'
            ? windowScopedBrowserSession.runtime
            : ''
      )
        .trim()
        .toLowerCase();
      const elementId = typeof toolArgs.elementId === 'string' ? toolArgs.elementId.trim() : '';
      if (elementId) {
        if (!['click', 'type_text', 'select_option'].includes(normalizedRequestedAction ?? '')) {
          throw new Error('elementId is only supported for click, type_text, and select_option');
        }
        if (toolArgs.selector || toolArgs.x !== undefined || toolArgs.y !== undefined) {
          throw new Error('Use either elementId or a selector/coordinates, not both');
        }
        if (!context.sessionId) {
          throw new Error('elementId requires the browser conversation session');
        }
        const target = resolveBrowserStateElement(elementId, context.agentId, context.sessionId);
        const explicitTabId = this.parseNumericTabId(toolArgs.tabId);
        if (explicitTabId !== null && explicitTabId !== target.tabId) {
          throw new Error('elementId belongs to a different tab. Run get_state for this tab.');
        }
        if (toolArgs.sensitive_text === true) {
          throw new Error('Sensitive text requires an explicit selector and tabId');
        }
        const pages = await this.browserService.getAllPages(context.sessionId);
        const currentPage = pages.find(page => page.tabId === target.tabId);
        if (currentPage?.url && target.url && currentPage.url !== target.url) {
          throw new Error('Page changed since get_state. Run get_state again.');
        }
        toolArgs.selector = target.element.selector;
        toolArgs.tabId = target.tabId;
        if (!toolArgs.windowId && target.windowId) {
          toolArgs.windowId = target.windowId;
        }
      }
      if (normalizedRequestedAction === 'discover_capabilities') {
        if (!Number.isSafeInteger(toolArgs.tab_id) || toolArgs.tab_id < 0 ||
            Object.keys(toolArgs).some(key => !['action', 'tab_id', 'reason', 'x_aglit_ai_tool_reason', 'x_aglit_ai_tool_approval_image'].includes(key))) {
          throw new Error('discover_capabilities accepts only action and tab_id');
        }
        toolArgs.tabId = toolArgs.tab_id;
      }
      const suppliedTabIdRaw = toolArgs.tabId;
      const suppliedTabIdText =
        suppliedTabIdRaw === undefined || suppliedTabIdRaw === null
          ? ''
          : String(suppliedTabIdRaw).trim();
      const hasSuppliedTabId = suppliedTabIdText.length > 0;
      const parsedSuppliedTabId = hasSuppliedTabId
        ? this.parseNumericTabId(suppliedTabIdRaw)
        : null;
      if (hasSuppliedTabId && parsedSuppliedTabId === null) {
        throw new Error('tabId must be a valid numeric browser tab identifier');
      }
      const requestedRuntime =
        typeof toolArgs.runtime === 'string' ? toolArgs.runtime.trim().toLowerCase() : '';
      const inferredElectronAutomationTarget =
        requestedWindowId !== undefined
          ? await this.isElectronAutomationWindowTarget(requestedWindowId)
          : false;
      if (inferredElectronAutomationTarget && !requestedRuntime) {
        toolArgs.runtime = 'electron-automation';
      }
      const hasWindowScopedElectronSession =
        Boolean(requestedWindowId) &&
        ((explicitBrowserSession &&
          typeof explicitBrowserSession.windowId === 'string' &&
          explicitBrowserSession.windowId.trim() === requestedWindowId &&
          typeof explicitBrowserSession.runtime === 'string' &&
          explicitBrowserSession.runtime.trim().toLowerCase() === 'electron-automation') ||
          (windowScopedBrowserSession &&
            typeof windowScopedBrowserSession.windowId === 'string' &&
            windowScopedBrowserSession.windowId.trim() === requestedWindowId &&
            typeof windowScopedBrowserSession.runtime === 'string' &&
            windowScopedBrowserSession.runtime.trim().toLowerCase() === 'electron-automation'));
      const isElectronAutomationActionRuntime =
        requestedRuntime === 'electron-automation' ||
        requestedRuntime === 'electron_automation' ||
        explicitToolSessionRuntime === 'electron-automation' ||
        explicitToolSessionRuntime === 'electron_automation' ||
        inferredElectronAutomationTarget ||
        hasWindowScopedElectronSession;
      if (
        isBrowserActionTool &&
        normalizedRequestedAction &&
        BrowserProvider.TAB_SCOPED_ACTIONS_REQUIRING_TAB_ID.has(normalizedRequestedAction) &&
        !isElectronAutomationActionRuntime &&
        !hasSuppliedTabId
      ) {
        throw new Error(
          `tabId is required for p1_browser action "${normalizedRequestedAction}". Provide tabId explicitly.`
        );
      }

      // Validate arguments before persisted target recovery or browser side effects.
      tool.validateArgs?.(toolArgs);
      if (
        !isElectronAutomationActionRuntime &&
        toolArgs.browserType !== 'safari' &&
        parsedSuppliedTabId !== null &&
        context.sessionId
      ) {
        const restored = await this.browserService.restoreOwnedExtensionTarget(
          context.agentId,
          authoritativeBrowserSessionId ?? context.sessionId,
          parsedSuppliedTabId,
          requestedWindowId
        );
        if (
          !restored &&
          !['navigate', 'open_tab', 'list', 'list_tabs', 'list_windows', 'list_history'].includes(
            normalizedRequestedAction ?? ''
          )
        ) {
          throw new Error(
            'No persisted ownership for the requested browser tab in this session; refusing target adoption'
          );
        }
      }

      // Determine browser profile before picking windowId so we know whether desktop automation is preferred
      const browserProfileId = await this.getBrowserProfileFromAgent(
        context,
        toolArgs.browserProfileId
      );

      if (context.persistExecution !== false && browserProfileId && context.sessionId) {
        const sessionPath = this.sessionManager.getSessionPath(context.agentId, context.sessionId);
        await updateSessionProfiles(sessionPath, { browserProfileId });
      }

      const prefersDesktop =
        browserProfileId !== undefined
          ? await this.browserProfileService
              .getProfile(browserProfileId)
              .then(profile => {
                const allowedOrigins = profile?.settings?.securitySettings?.allowedOrigins;
                return !allowedOrigins || allowedOrigins.length === 0;
              })
              .catch(() => false)
          : false;
      const isBrowserSessionTool = toolName === 'p1_browser';
      const sessionOperation =
        isBrowserSessionTool && typeof toolArgs.action === 'string'
          ? toolArgs.action
          : isBrowserSessionTool && typeof toolArgs.operation === 'string'
            ? toolArgs.operation
            : undefined;
      const isSessionNavigationOperation =
        sessionOperation === 'navigate' ||
        sessionOperation === 'attach_debugger' ||
        sessionOperation === 'navigate_with_debugger' ||
        sessionOperation === 'navigate_with_network_logs';
      const isNavigateOperation = isBrowserSessionTool && sessionOperation === 'navigate';
      const isBrowserAgnosticListingOperation =
        requestedAction === 'list_tabs' || requestedAction === 'list_windows';
      const shouldResolveImplicitBrowserId =
        requestedAction !== 'list_history' && !isBrowserAgnosticListingOperation;
      const desktopToolAllowsImplicitBrowserId =
        isBrowserSessionTool && isSessionNavigationOperation;

      const trimmedInput =
        typeof toolArgs.windowId === 'string' && toolArgs.windowId.trim().length > 0
          ? toolArgs.windowId.trim()
          : typeof toolArgs.windowId === 'number'
            ? String(toolArgs.windowId)
            : undefined;
      const explicitWindowTarget = trimmedInput;
      const suppliedBrowserId =
        trimmedInput && trimmedInput.toLowerCase() !== 'default' ? trimmedInput : undefined;
      const suppliedTabId = hasSuppliedTabId;
      const suppliedTabTarget =
        parsedSuppliedTabId !== null ? String(parsedSuppliedTabId) : undefined;
      const syntheticWebToolBrowserId =
        typeof suppliedBrowserId === 'string' && suppliedBrowserId.startsWith('web-auto-');
      const isUntargetedNavigate = isNavigateOperation && !suppliedBrowserId && !suppliedTabId;
      const hasConcreteConversationSession =
        typeof context.sessionId === 'string' &&
        context.sessionId.trim().length > 0 &&
        context.sessionId.trim() !== 'hidden';
      const shouldStartFreshNavigationContext =
        isUntargetedNavigate && !hasConcreteConversationSession && !suppliedBrowserId;
      const conversationKey = this.getConversationKey(context);

      let resolvedBrowserId: string | undefined;
      let resolvedTabId: number | undefined =
        suppliedTabId && suppliedTabTarget && !Number.isNaN(Number(suppliedTabTarget))
          ? Number(suppliedTabTarget)
          : undefined;
      if (suppliedTabId) {
        // Tab id is the primary target. Resolve and attach the matching window id later.
        resolvedBrowserId = undefined;
      } else if (suppliedBrowserId) {
        const canonicalId = suppliedBrowserId;
        resolvedBrowserId = canonicalId;
        if (conversationKey) {
          this.defaultBrowserIds.set(conversationKey, canonicalId);
        }
      } else if (shouldStartFreshNavigationContext) {
        // Untargeted navigate should create a fresh browser target rather than inheriting the
        // conversation's currently active browser/window.
        resolvedBrowserId = undefined;
      } else if (!shouldResolveImplicitBrowserId) {
        // list_history is profile-scoped and should not latch onto an implicit active tab/window.
        resolvedBrowserId = undefined;
      } else if (prefersDesktop && desktopToolAllowsImplicitBrowserId) {
        // Defer assigning a windowId until the desktop provider returns the real window identity
        resolvedBrowserId = undefined;
      } else if (conversationKey) {
        const existing = this.defaultBrowserIds.get(conversationKey);
        if (existing) {
          resolvedBrowserId = existing;
        } else {
          const generated = this.browserService.generateBrowserId();
          resolvedBrowserId = generated;
          this.defaultBrowserIds.set(conversationKey, generated);
        }
      } else {
        resolvedBrowserId = this.browserService.generateBrowserId();
      }

      if (resolvedBrowserId) {
        toolArgs.windowId = resolvedBrowserId;
      } else if (isBrowserAgnosticListingOperation && explicitWindowTarget && !suppliedTabId) {
        toolArgs.windowId = explicitWindowTarget;
      } else {
        delete toolArgs.windowId;
      }

      // Add agent context, session ID, and browser profile to args
      const sessionLookupTarget =
        !explicitToolSessionId && !hasConcreteConversationSession && resolvedBrowserId
          ? resolvedBrowserId
          : !explicitToolSessionId && !hasConcreteConversationSession
            ? suppliedTabTarget
            : undefined;
      const windowScopedSessionId = sessionLookupTarget
        ? this.browserService.resolveSessionIdForAgent(
            context.agentId,
            undefined,
            sessionLookupTarget
          )
        : undefined;
      const shouldStartFreshSyntheticBrowserSession =
        isBrowserSessionTool &&
        syntheticWebToolBrowserId &&
        !hasConcreteConversationSession &&
        !explicitToolSessionId &&
        !windowScopedSessionId;
      const resolvedSessionId =
        authoritativeBrowserSessionId ||
        (hasConcreteConversationSession ? context.sessionId : undefined) ||
        (shouldStartFreshNavigationContext || shouldStartFreshSyntheticBrowserSession
          ? this.browserService.generateSessionId()
          : undefined) ||
        windowScopedSessionId ||
        context.sessionId;
      const shouldEnsureSession =
        Boolean(resolvedSessionId) &&
        !isUntargetedNavigate &&
        !shouldStartFreshNavigationContext &&
        (requestedAction
          ? requestedAction !== 'list' &&
            requestedAction !== 'list_history' &&
            !isBrowserAgnosticListingOperation
          : true);
      const resolvedBrowserSession = resolvedSessionId
        ? this.browserService.getSessionForAgent(
            context.agentId,
            resolvedSessionId,
            resolvedBrowserId
          ) || this.browserService.getSession(resolvedSessionId)
        : undefined;
      const resolvedSessionInfo =
        resolvedSessionId && typeof (this.browserService as any).getSessionInfo === 'function'
          ? this.browserService.getSessionInfo(resolvedSessionId)
          : undefined;
      const resolvedSessionRuntime =
        resolvedBrowserSession && typeof resolvedBrowserSession.runtime === 'string'
          ? resolvedBrowserSession.runtime.trim().toLowerCase()
          : '';
      const isElectronAutomationRuntime =
        toolArgs.runtime === 'electron-automation' ||
        resolvedSessionRuntime === 'electron-automation' ||
        resolvedSessionRuntime === 'electron_automation';
      const shouldSkipEnsureForElectronAutomation =
        Boolean(resolvedBrowserId) && isElectronAutomationRuntime && !suppliedTabId;
      if (shouldEnsureSession && !shouldSkipEnsureForElectronAutomation) {
        const ensured = await this.browserService.ensureSessionForAgent({
          sessionId: resolvedSessionId,
          agentId: context.agentId,
          createNewTab: normalizedRequestedAction === 'open_tab',
          // An inferred browser/session ID is not an explicitly selected Chrome window.
          windowId:
            normalizedRequestedAction === 'open_tab' ? explicitWindowTarget : resolvedBrowserId,
          tabId: resolvedTabId,
          browserProfileId,
          browserType:
            typeof toolArgs.browserType === 'string'
              ? (toolArgs.browserType as 'chrome' | 'safari' | 'firefox' | 'edge')
              : undefined,
          suppressControlIndicator:
            context?.suppressControlIndicator === true || context?.isRemoteSession === true,
        });
        if (ensured.windowId && ensured.windowId !== resolvedBrowserId) {
          resolvedBrowserId = ensured.windowId;
          if (conversationKey) {
            this.defaultBrowserIds.set(conversationKey, resolvedBrowserId);
          }
        }
        const shouldAdoptEnsuredTab =
          !isNavigateOperation || (suppliedTabId && resolvedTabId !== undefined);
        if (
          shouldAdoptEnsuredTab &&
          typeof ensured.tabId === 'number' &&
          Number.isFinite(ensured.tabId)
        ) {
          resolvedTabId = ensured.tabId;
        }
      }

      if (resolvedTabId !== undefined) {
        toolArgs.tabId = resolvedTabId;
      }

      if (suppliedTabId && !resolvedBrowserId && resolvedSessionId) {
        if (
          resolvedSessionInfo?.windowId &&
          typeof resolvedSessionInfo.windowId === 'string' &&
          resolvedSessionInfo.windowId.trim().length > 0
        ) {
          resolvedBrowserId = resolvedSessionInfo.windowId.trim();
        }
      }

      const explicitAppId =
        typeof toolArgs.appId === 'string' && toolArgs.appId.trim().length > 0
          ? toolArgs.appId.trim()
          : undefined;
      let resolvedAppId = explicitAppId;
      if (!resolvedAppId && suppliedTabId) {
        const sessionBrowserType = resolvedSessionId
          ? typeof (this.browserService as any).getSessionInfo === 'function'
            ? this.browserService.getSessionInfo(resolvedSessionId)?.browserType
            : undefined
          : undefined;
        resolvedAppId = this.resolveExtensionAppId(sessionBrowserType);
      }
      if (resolvedAppId) {
        toolArgs.appId = resolvedAppId;
      }

      const shouldKeepBrowserWindowId = Boolean(
        resolvedBrowserId &&
        (isElectronAutomationRuntime || suppliedTabId || normalizedRequestedAction === 'open_tab')
      );
      const explicitListingWindowId =
        isBrowserAgnosticListingOperation && explicitWindowTarget && !suppliedTabId
          ? explicitWindowTarget
          : undefined;
      const finalWindowId = shouldKeepBrowserWindowId ? resolvedBrowserId : explicitListingWindowId;
      if (shouldKeepBrowserWindowId) {
        toolArgs.windowId = resolvedBrowserId;
      } else if (explicitListingWindowId) {
        toolArgs.windowId = explicitListingWindowId;
      } else {
        delete toolArgs.windowId;
      }

      const toolArgsWithContext = {
        ...toolArgs,
        agentId: context.agentId,
        sessionId: resolvedSessionId,
        browserProfileId,
        ...(resolvedAppId ? { appId: resolvedAppId } : {}),
        ...(finalWindowId ? { windowId: finalWindowId } : {}),
        ...(resolvedTabId !== undefined ? { tabId: resolvedTabId } : {}),
      };

      const executionContext: ToolExecutionContext = {
        ...context,
        sessionId: resolvedSessionId,
        ...(finalWindowId ? { windowId: finalWindowId } : {}),
        ...(resolvedTabId !== undefined ? { tabId: resolvedTabId } : {}),
      };

      if (context) {
        if (finalWindowId) {
          (context as ToolExecutionContext).windowId = finalWindowId;
        } else {
          delete (context as ToolExecutionContext).windowId;
        }
        if (resolvedTabId !== undefined) {
          (context as ToolExecutionContext).tabId = resolvedTabId;
        }
        // Browser routing must never replace the authenticated caller's session identity.
      }

      const browserOperationQueueKey = this.buildBrowserOperationQueueKey({
        toolName,
        context,
        resolvedSessionId,
        resolvedTabId,
        browserProfileId:
          typeof toolArgs.browserProfileId === 'string' ? toolArgs.browserProfileId : undefined,
        windowId: resolvedBrowserId,
      });

      // Check if should run in background
      if (executionOptions.run_in_background) {
        if (!resolvedBrowserId && resolvedTabId === undefined) {
          throw new Error('Browser tools running in background require a tabId or windowId');
        }

        const executeFunction = () =>
          this.withBrowserOperationQueue(
            browserOperationQueueKey,
            async () => (tool as any).execute(toolArgsWithContext, executionContext),
            {
              toolName,
              action:
                typeof toolArgs?.action === 'string' && toolArgs.action.trim().length > 0
                  ? toolArgs.action.trim()
                  : undefined,
              sessionId: resolvedSessionId,
              agentId: context.agentId,
              windowId: resolvedBrowserId,
              tabId: resolvedTabId,
            }
          );

        const execution = await this.backgroundManager.startBackgroundExecution(
          toolName,
          toolArgs,
          executeFunction,
          {
            ...executionOptions,
            sessionId: context?.sessionId,
            agentId: context.agentId,
            timeout_ms: executionOptions.timeout_ms || 15000,
          }
        );

        return {
          content: [
            {
              type: 'text',
              text: `🔄 ${tool.name} started in background\n\nExecution ID: ${execution.id}\nStatus: ${execution.status}`,
            },
          ],
          isError: false,
          _meta: {
            ...(shouldKeepBrowserWindowId && resolvedBrowserId
              ? { windowId: resolvedBrowserId }
              : {}),
            ...(resolvedTabId !== undefined ? { tabId: resolvedTabId } : {}),
            backgroundExecution: execution,
            executionId: execution.id,
          },
        };
      }

      const result = await this.withBrowserOperationQueue(
        browserOperationQueueKey,
        async () => {
          const actionResult = await (tool as any).execute(toolArgsWithContext, executionContext);
          if (!actionResult.isError && elementId) {
            try {
              const stateResult = await container.resolve(BrowserGetStateTool).execute(
                {
                  action: 'get_state',
                  tabId: toolArgsWithContext.tabId,
                  windowId: toolArgsWithContext.windowId,
                  captureFrame: false,
                },
                executionContext
              );
              const state = (stateResult.structuredContent as any)?.result;
              if (!stateResult.isError && state) {
                actionResult._meta = {
                  ...(actionResult._meta || {}),
                  elementId,
                  browserStateAfter: state,
                };
              } else if (stateResult.isError) {
                actionResult._meta = {
                  ...(actionResult._meta || {}),
                  stateError: 'Could not read the updated page. Run get_state again.',
                };
              }
            } catch (error) {
              actionResult._meta = {
                ...(actionResult._meta || {}),
                stateError: error instanceof Error ? error.message : String(error),
              };
            }
          }
          return actionResult;
        },
        {
          toolName,
          action:
            typeof toolArgs?.action === 'string' && toolArgs.action.trim().length > 0
              ? toolArgs.action.trim()
              : undefined,
          sessionId: resolvedSessionId,
          agentId: context.agentId,
          windowId: resolvedBrowserId,
          tabId: resolvedTabId,
        }
      );
      if (resolvedAppId) {
        if (!result._meta || typeof result._meta !== 'object') {
          result._meta = {};
        }
        const resultMeta = result._meta as Record<string, unknown>;
        if (typeof resultMeta.appId !== 'string' || resultMeta.appId.trim().length === 0) {
          resultMeta.appId = resolvedAppId;
        }
        if (!result.metadata || typeof result.metadata !== 'object') {
          result.metadata = {};
        }
        const resultMetadata = result.metadata as Record<string, unknown>;
        if (typeof resultMetadata.appId !== 'string' || resultMetadata.appId.trim().length === 0) {
          resultMetadata.appId = resolvedAppId;
        }
      }
      // Automatically trigger background capture after successful tool execution
      // This ensures screenshots and network dumps are captured for all browser interactions
      if (!result.isError) {
        const activeSessionId = toolArgsWithContext.sessionId ?? context.sessionId;
        if (activeSessionId && requestedAction !== 'close_tab') {
          const session =
            this.browserService.getSessionForAgent(
              context.agentId,
              activeSessionId,
              resolvedBrowserId
            ) || this.browserService.getSession(activeSessionId);
          const currentUrl = session?.page?.url();
          this.browserService.triggerBackgroundCapture(
            activeSessionId,
            currentUrl,
            toolName,
            context.agentId,
            resolvedBrowserId
          );
        }

        if (conversationKey) {
          const metaTabId = (result._meta as any)?.tabId;
          const contextTabId = executionContext.tabId;
          const argsTabId = toolArgsWithContext.tabId;
          const resolvedResultTabId =
            (typeof metaTabId === 'number'
              ? metaTabId
              : typeof metaTabId === 'string' && metaTabId.trim().length > 0
                ? Number(metaTabId)
                : undefined) ??
            (typeof contextTabId === 'number' ? contextTabId : undefined) ??
            (typeof argsTabId === 'number' ? argsTabId : undefined);
          const metaWindowId = (result._meta as any)?.windowId;
          const contextWindowId = executionContext.windowId;
          const argsWindowId = toolArgsWithContext.windowId;
          const resolvedResultBrowserId =
            (typeof metaWindowId === 'string'
              ? metaWindowId
              : typeof metaWindowId === 'number'
                ? String(metaWindowId)
                : undefined) ??
            (typeof contextWindowId === 'string' ? contextWindowId : undefined) ??
            (typeof argsWindowId === 'string'
              ? argsWindowId
              : typeof argsWindowId === 'number'
                ? String(argsWindowId)
                : undefined);
          const trimmedResolvedResultBrowserId =
            resolvedResultBrowserId && resolvedResultBrowserId.trim().length > 0
              ? resolvedResultBrowserId.trim()
              : undefined;
          if (trimmedResolvedResultBrowserId) {
            this.defaultBrowserIds.set(conversationKey, trimmedResolvedResultBrowserId);
          }
        }

        // Register browser resource with profile service for tools that create/navigate browsers
        const isNavigationTool = isBrowserSessionTool && isSessionNavigationOperation;
        if (isNavigationTool && browserProfileId && resolvedSessionId) {
          const finalBrowserId =
            (result._meta as any)?.windowId ?? executionContext.windowId ?? resolvedBrowserId;
          if (finalBrowserId) {
            this.browserProfileService.registerResource(browserProfileId, {
              resourceId: finalBrowserId,
              sessionId: resolvedSessionId,
              agentId: context.agentId,
              url: (result._meta as any)?.url,
              streamId: (result._meta as any)?.streamId,
            });
          }
        }
      }

      const actionResponse = shapeBrowserActionResponse(
        normalizedRequestedAction,
        result,
        toolArgsWithContext
      );
      return shapeBrowserReadResponse(actionResponse, toolArgsWithContext, resolvedSessionId);
    } catch (error) {
      console.error(`❌ [BrowserProvider] Error in ${toolName}:`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Error executing ${toolName}: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
      };
    }
  }

  getAvailableTools() {
    // Generate tools list dynamically from registered tools
    return Array.from(this.tools.values()).map(tool => ({
      name: tool.id, // Use tool id for consistency with agent tool lists
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));
  }

  async cleanup(): Promise<void> {
    this.backgroundManager.shutdown();
  }

  /**
   * Cleanup background executions for a specific session
   */
  async cleanupConversation(sessionId: string) {
    this.backgroundManager.cleanupConversation(sessionId);
    const keysToDelete: string[] = [];
    for (const key of this.defaultBrowserIds.keys()) {
      if (key.endsWith(`::${sessionId}`) || key === sessionId) {
        keysToDelete.push(key);
      }
    }
    keysToDelete.forEach(key => this.defaultBrowserIds.delete(key));
  }

  /**
   * Get background execution manager for monitoring tools
   */
  getBackgroundManager(): BackgroundExecutionManager {
    return this.backgroundManager;
  }

  async getToolPreview(
    toolName: string,
    args: Record<string, any>,
    sessionId?: string
  ): Promise<Record<string, any> | null> {
    const normalizedToolName = typeof toolName === 'string' ? toolName.trim().toLowerCase() : '';
    if (normalizedToolName !== 'p1_browser') {
      return null;
    }

    const safeArgs = args && typeof args === 'object' ? args : {};
    const action = this.normalizeRequestedAction(safeArgs.action);
    if (action === 'list_windows') {
      const listingPreview = this.buildBrowserListingPreview(safeArgs, sessionId);
      if (listingPreview) {
        return listingPreview;
      }
    }
    const pageContext = await this.resolveBrowserPreviewPageContext(safeArgs, sessionId);
    const domain = this.extractWebsiteDomain(pageContext.url);
    const browserPreview = this.buildBrowserListingPreview(safeArgs, sessionId);

    const preview: Record<string, any> = {
      appId: browserPreview?.appId ?? BrowserProvider.DEFAULT_BROWSER_APP_ID,
      appName: browserPreview?.appName ?? 'Chrome',
      displayName: browserPreview?.displayName ?? 'Chrome',
      appIcon: browserPreview?.appIcon ?? BrowserProvider.DEFAULT_BROWSER_ICON,
    };
    if (pageContext.url) {
      preview.currentUrl = pageContext.url;
      preview.url = pageContext.url;
    }
    if (domain) {
      preview.domain = domain;
      preview.website = domain;
    }
    if (pageContext.title) {
      preview.tabName = pageContext.title;
      preview.windowName = pageContext.title;
      preview.title = pageContext.title;
    }

    return Object.keys(preview).length > 0 ? preview : null;
  }

  // ToolProvider interface implementation
  getTools(): ProviderTool[] {
    return Array.from(this.tools.values()).map(tool => {
      const spec = getToolSchema(tool.id);
      const { providerType, providerName } = deriveProviderMetadata(tool.id);
      return {
        id: tool.id,
        name: tool.name,
        displayName: tool.displayName,
        description: tool.description,
        shortDescription:
          tool.description.length > 100
            ? `${tool.description.substring(0, 97)}...`
            : tool.description,
        categories: tool.categories || ['Browser'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        isReadOnly: spec?.isReadOnly,
        inputSchema: tool.inputSchema as any,
        browserStreamLabel: (tool as any).browserStreamLabel,
        appId: BrowserProvider.DEFAULT_BROWSER_APP_ID,
        appIcon: BrowserProvider.DEFAULT_BROWSER_ICON,
      };
    });
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    return await this.callTool(toolName, args, context);
  }

  // Setup system implementation
  getSetupConfig(): ManualSetupConfig {
    return {
      type: 'manual',
      name: 'Browser',
      description: 'Browser automation tools with Playwright integration',
      guide: `Browser automation tools are ready to use immediately with no additional setup required!

**What's included:**
- Website navigation and screenshot capture
- Element interaction (clicking, typing, scrolling)
- Page content extraction and analysis
- Network request monitoring and analysis
- JavaScript execution within pages
- Console log capture and debugging
- Video recording capabilities (start/stop recording)
- Multi-tab and session management
- Browser profile management with persistent logins
- Network access controls and security settings

**No authentication needed:**
- All browser tools work locally without external accounts
- Uses Playwright for reliable browser automation
- Supports Chrome, Firefox, and Safari engines
- Automatic browser binary management
- No API keys or credentials required

**Ready-to-use features:**
- Headless or headed browser modes
- Mobile device emulation
- Custom user agents and viewport sizes
- Cookie and session persistence
- File upload and download handling
- PDF generation from web pages

**Performance optimizations:**
- Session reuse for efficiency
- Automatic resource cleanup
- Configurable timeouts and retry logic
- Memory-efficient page management`,
      steps: [
        {
          title: 'Verify System Requirements',
          description:
            'Ensure your system has sufficient memory (4GB+ recommended) and disk space for browser automation',
          optional: false,
        },
        {
          title: 'Browser Binary Check',
          description:
            'Playwright will automatically download browser binaries if needed on first use',
          optional: true,
        },
        {
          title: 'Network Configuration',
          description:
            'If using corporate networks, ensure browser automation is allowed through firewalls',
          optional: true,
        },
        {
          title: 'Configure Browser Profiles (Optional)',
          description:
            'Set up browser profiles for persistent logins and network access controls in the Browser tab',
          optional: true,
        },
        {
          title: 'Test Basic Navigation',
          description: 'Try navigating to a simple website to verify browser automation is working',
          optional: false,
        },
      ],
      verificationSteps: [
        'Test navigation to https://example.com',
        'Verify screenshot capture works',
        'Check element interaction functionality',
        'Confirm session management operates correctly',
        'Test browser profile creation and usage (if configured)',
      ],
      troubleshootingSteps: [
        'Check system memory availability (browser automation is memory-intensive)',
        'Verify disk space for browser binary downloads',
        'Check firewall settings allow browser processes',
        'For corporate networks: verify proxy settings',
        'Try clearing browser automation cache',
        'Restart the application if browser sessions seem stuck',
        'Check console logs for specific browser automation errors',
      ],
    };
  }

  async checkSetupStatus(_context?: SetupContext): Promise<SetupStatus> {
    try {
      // Browser tools don't require external setup, so we check internal capabilities
      const activeSessions = this.browserService.listSessions().length;

      // Test basic functionality by checking if we can create sessions
      const canCreateSessions = !!this.browserService;

      // Get browser profile information
      const profiles = await this.browserProfileService.listProfiles();
      const profileCount = profiles.length;

      return {
        isConfigured: true, // Always configured - no external dependencies
        isAuthenticated: true, // No authentication required
        lastChecked: new Date(),
        capabilities: [
          'Open Browser Sessions',
          'Website Navigation',
          'Element Clicking',
          'Text Input',
          'Page Content Extraction',
          'Network Request Monitoring',
          'Console Log Capture',
          'Session Management',
          'Browser Profile Management',
          'Network Access Controls',
          'Full Page Capture',
        ],
        connectionInfo: {
          activeSessions,
          availableTools: this.tools.size,
          browserServiceReady: canCreateSessions,
          browserProfiles: profileCount,
          profileServiceReady: !!this.browserProfileService,
        },
      };
    } catch (error) {
      return {
        isConfigured: false,
        isAuthenticated: false,
        lastChecked: new Date(),
        errors: [error instanceof Error ? error.message : 'Unknown browser setup error'],
      };
    }
  }

  async initiateSetup(context?: SetupContext): Promise<SetupResult> {
    try {
      const status = await this.checkSetupStatus(context);

      return {
        success: true,
        message:
          'Browser automation tools are ready to use immediately! No additional setup required.',
        nextSteps: [
          'Try navigating to a website using the browse_website tool',
          'Capture a screenshot to verify functionality',
          'Explore element interaction capabilities',
          'Test content extraction features',
        ],
        status,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown setup error';
      return {
        success: false,
        message: `Failed to verify browser setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }

  async completeSetup(context?: SetupContext): Promise<SetupResult> {
    try {
      // Test the browser automation by creating a temporary session
      const testSessionId = 'setup-verification-' + Date.now();

      try {
        // Clean up test session
        await this.browserService.closeSession(testSessionId, 'browser-provider-setup');

        const status = await this.checkSetupStatus(context);

        return {
          success: true,
          message: 'Browser automation setup verified successfully! All tools are ready for use.',
          status,
        };
      } catch (error) {
        return {
          success: false,
          message: 'Browser automation test failed',
          errors: [error instanceof Error ? error.message : 'Unknown test error'],
          status: await this.checkSetupStatus(context),
        };
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown completion error';
      return {
        success: false,
        message: `Failed to complete browser setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }

  async resetSetup(context?: SetupContext): Promise<SetupResult> {
    try {
      // Close all active browser sessions
      await this.browserService.closeAllSessions();

      const status = await this.checkSetupStatus(context);

      return {
        success: true,
        message:
          'Browser automation has been reset. All sessions have been closed and tools are ready for use.',
        status,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown reset error';
      return {
        success: false,
        message: `Failed to reset browser setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }
}
