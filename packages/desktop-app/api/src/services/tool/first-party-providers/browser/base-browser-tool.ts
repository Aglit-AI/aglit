import { existsSync, promises as fs } from 'node:fs';
import * as path from 'node:path';

import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';

import type { BrowserToolMetadata } from '../../../core/browser/browser-automation-service';
import { BrowserService } from '../../../core/browser/browser-automation-service';
import { DesktopService } from '../../../core/desktop-automation-service';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import {
  getAppIconBase64,
  getWindowById,
  getWindowIdentity,
} from '../../../core/window/window-management-service';
import { ToolExecutionContext } from '../../tool-provider-types';
import { BaseTool } from '../base-tool';
import { buildDefaultToolReason } from '../../tool-reason';
import { resolveCanonicalToolAppIcon } from '../../tool-presentation-icon';
import { isEffectivelyBlankProofImage } from '../../proof-image-quality';
import { shapeBrowserReadResponse } from './browser-read-response-shaper';

type ToolContentArray = NonNullable<CallToolResult['content']>;
type ToolContentItem = ToolContentArray extends Array<infer T> ? T : never;

/**
 * Extract reason from tool args, checking `x_aglit_ai_tool_reason`
 */
export function extractReasonFromArgs(args: Record<string, unknown>, defaultReason = ''): string {
  const candidates = [args?.x_aglit_ai_tool_reason];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  const fallback =
    typeof defaultReason === 'string' && defaultReason.trim().length > 0
      ? defaultReason.trim()
      : 'Browser action';
  return fallback;
}

type BrowserResourceEntry = string;

interface BrowserResourceSummary {
  capture?: BrowserResourceEntry;
  pageHtml?: BrowserResourceEntry;
  consoleLogs?: BrowserResourceEntry;
  userActions?: BrowserResourceEntry;
  networkRequests?: BrowserResourceEntry;
  trace?: BrowserResourceEntry;
}

export interface BrowserToolCaptureEntry {
  sessionId: string;
  capturePath?: string;
  traceSnapshotPath?: string | null;
  captureError?: string;
  traceError?: string;
}

export interface BrowserToolCaptureData {
  entries: BrowserToolCaptureEntry[];
}

export interface BrowserToolRunResult {
  result: CallToolResult;
  sessionId?: string | string[];
  captureUrl?: string | string[];
  captureData?: BrowserToolCaptureData;
  skipAutomaticCapture?: boolean;
  afterCapture?: () => Promise<void> | void;
}

const isElectronAutomationWindowId = (windowId?: string): boolean => {
  if (typeof windowId !== 'string') {
    return false;
  }
  const normalized = windowId.trim().toLowerCase();
  return normalized.startsWith('aglit-self:');
};

const BROWSER_WEBSITE_ACTIONS = new Set([
  'navigate',
  'navigate_with_network_logs',
  'open_tab',
  'switch_tab',
  'close_tab',
  'click',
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
]);

const BROWSER_TAB_TARGETED_ACTIONS = new Set([
  'switch_tab',
  'close_tab',
  'click',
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
  'check_download_progress',
]);

const COMMON_SECOND_LEVEL_DOMAINS = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac']);

const isIpv4Host = (host: string): boolean => /^(\d{1,3}\.){3}\d{1,3}$/.test(host);

const isIpv6Host = (host: string): boolean => host.includes(':');

const resolveWebsiteHostFromUrl = (value: string): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsedUrl = new URL(trimmed);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return null;
    }
    const hostname = parsedUrl.hostname.trim().toLowerCase();
    return hostname.length > 0 ? hostname : null;
  } catch {
    return null;
  }
};

const resolveWebsiteTokenFromHost = (host: string): string => {
  const normalizedHost = host.replace(/^(www|m)\./, '');
  if (
    normalizedHost === 'localhost' ||
    isIpv4Host(normalizedHost) ||
    isIpv6Host(normalizedHost) ||
    !normalizedHost.includes('.')
  ) {
    return normalizedHost;
  }

  const parts = normalizedHost.split('.').filter(Boolean);
  if (parts.length <= 1) {
    return parts[0] ?? normalizedHost;
  }

  const secondLevel = parts[parts.length - 2] ?? '';
  const useThirdLevel = parts.length >= 3 && COMMON_SECOND_LEVEL_DOMAINS.has(secondLevel);
  if (useThirdLevel) {
    return parts[parts.length - 3] ?? secondLevel;
  }
  return secondLevel;
};

const formatWebsiteDisplayName = (token: string): string => {
  const normalized = token.replace(/[_-]+/g, ' ').trim();
  if (!normalized) {
    return 'Browser';
  }
  return normalized
    .split(/\s+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
};

const resolveWebsiteContextFromUrl = (
  value: string
): { host: string; displayName: string } | null => {
  const host = resolveWebsiteHostFromUrl(value);
  if (!host) {
    return null;
  }
  const domainToken = resolveWebsiteTokenFromHost(host);
  const displayName = formatWebsiteDisplayName(domainToken);
  return {
    host,
    displayName,
  };
};

const formatBrowserActionLabel = (actionType: string): string => {
  const normalizedAction = actionType.trim().toLowerCase();
  if (normalizedAction === 'type_text') {
    return 'Type';
  }
  if (normalizedAction === 'list_windows') {
    return 'List Browser Windows';
  }
  if (normalizedAction === 'query_dom') {
    return 'Query DOM';
  }
  if (normalizedAction === 'execute_javascript') {
    return 'Execute JavaScript';
  }
  if (normalizedAction === 'navigate_with_network_logs') {
    return 'Navigate';
  }
  return normalizedAction
    .split(/[_-]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
};

const resolveWebsiteActionLabel = (actionType: string, websiteName: string): string => {
  const actionLabel = formatBrowserActionLabel(actionType);
  const normalizedAction = actionType.trim().toLowerCase();
  const preposition =
    normalizedAction === 'navigate' || normalizedAction === 'navigate_with_network_logs'
      ? 'to'
      : 'in';
  return `${actionLabel} ${preposition} ${websiteName}`;
};

const resolveWebsiteFaviconUrl = (host: string): string =>
  `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(`https://${host}`)}`;

const resolveBrowserTypeFromAppId = (
  appId: string | undefined
): 'chrome' | 'safari' | 'firefox' | 'edge' | null => {
  if (!appId) {
    return null;
  }
  const normalized = appId.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (normalized.includes('safari')) {
    return 'safari';
  }
  if (normalized.includes('firefox')) {
    return 'firefox';
  }
  if (normalized.includes('edge')) {
    return 'edge';
  }
  if (normalized.includes('chrome')) {
    return 'chrome';
  }
  return null;
};

const resolveBrowserIconFallback = (
  browserType: 'chrome' | 'safari' | 'firefox' | 'edge' | null
): string | undefined => {
  if (!browserType) {
    return undefined;
  }
  const iconByBrowserType: Record<'chrome' | 'safari' | 'firefox' | 'edge', string> = {
    chrome: 'https://cdn.simpleicons.org/googlechrome',
    safari: 'https://cdn.simpleicons.org/safari',
    firefox: 'https://cdn.simpleicons.org/firefoxbrowser',
    edge: 'https://cdn.simpleicons.org/microsoftedge',
  };
  return iconByBrowserType[browserType];
};

const resolveBrowserDisplayName = (
  browserType: 'chrome' | 'safari' | 'firefox' | 'edge' | null
): string | null => {
  if (!browserType) {
    return null;
  }
  const displayNames: Record<'chrome' | 'safari' | 'firefox' | 'edge', string> = {
    chrome: 'Chrome',
    safari: 'Safari',
    firefox: 'Firefox',
    edge: 'Edge',
  };
  return displayNames[browserType];
};

/**
 * Base tool for browser operations. Ensures consistent capture/trace behavior
 * and augments tool results with capture metadata.
 */
export abstract class BaseBrowserTool extends BaseTool {
  protected constructor(protected readonly browserService: BrowserService) {
    super();
  }

  protected normalizeBrowserId(value?: string): string {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
    throw new Error(
      'Browser ID is required. Run p1_browser with action "navigate" to create a browser session.'
    );
  }

  protected getBrowserTabOrWindowId(
    args?: Record<string, any>,
    context?: ToolExecutionContext
  ): string {
    const normalizedAction =
      typeof args?.action === 'string' ? args.action.trim().toLowerCase() : undefined;
    const explicitTabId = this.getTabId(args, context, { includeWindowFallback: false });
    if (args && typeof args.windowId === 'string' && args.windowId.trim().length > 0) {
      return args.windowId.trim();
    }
    // Coerce number to string
    if (args && typeof args.windowId === 'number') {
      return String(args.windowId);
    }
    // Prefer the session's tracked browser window/tab over any ambient/frontmost window hint.
    // This prevents "tab drift" where the user focuses a different Chrome tab and subsequent
    // tool calls accidentally target that tab instead of the session the agent created.
    if (context?.sessionId) {
      const sessionInfo = this.browserService.getSessionInfo(context.sessionId);
      const resolvedWindowId =
        typeof sessionInfo?.windowId === 'string' ? sessionInfo.windowId.trim() : '';
      if (resolvedWindowId) {
        return resolvedWindowId;
      }
    }
    if (context && typeof context.windowId === 'string' && context.windowId.trim().length > 0) {
      return context.windowId.trim();
    }
    if (explicitTabId !== undefined) {
      // Last-resort synthetic target. Never treat tab id as a native window id.
      return `tab-${explicitTabId}`;
    }
    if (
      normalizedAction === 'list_tabs' ||
      normalizedAction === 'list_windows' ||
      normalizedAction === 'open_tab'
    ) {
      const agentId = args?.agentId ?? context?.agentId;
      if (typeof agentId === 'string' && agentId.trim().length > 0) {
        const preferredSessionId =
          typeof context?.sessionId === 'string' &&
          this.browserService.getSessionInfo(context.sessionId)
            ? context.sessionId.trim()
            : undefined;
        const openSession = this.browserService.getSessionForAgent(
          agentId.trim(),
          preferredSessionId,
          undefined
        );
        const resolvedWindowId =
          typeof openSession?.windowId === 'string' && openSession.windowId.trim().length > 0
            ? openSession.windowId.trim()
            : typeof preferredSessionId === 'string'
              ? (() => {
                  const sessionInfo = this.browserService.getSessionInfo(preferredSessionId);
                  return typeof sessionInfo?.windowId === 'string' &&
                    sessionInfo.windowId.trim().length > 0
                    ? sessionInfo.windowId.trim()
                    : '';
                })()
              : '';
        if (resolvedWindowId) {
          return resolvedWindowId;
        }
      }
      return '';
    }
    throw new Error(
      'Browser ID is required. Run p1_browser with action "navigate" to create a browser session.'
    );
  }

  protected getTabId(
    args?: Record<string, any>,
    context?: ToolExecutionContext,
    options?: { includeWindowFallback?: boolean }
  ): number | undefined {
    const includeWindowFallback = options?.includeWindowFallback === true;
    const parse = (raw: unknown): number | undefined => {
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        return raw;
      }
      if (typeof raw === 'string' && raw.trim().length > 0) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          return parsed;
        }
      }
      return undefined;
    };

    const fromArgs = parse(args?.tabId);
    if (fromArgs !== undefined) {
      return fromArgs;
    }
    const fromContext = parse(context?.tabId);
    if (fromContext !== undefined) {
      return fromContext;
    }
    if (!includeWindowFallback) {
      return undefined;
    }
    const fromWindowId = parse(args?.windowId);
    if (fromWindowId !== undefined) {
      return fromWindowId;
    }
    return parse(context?.windowId);
  }

  protected getSessionForAgent(
    agentId: string,
    windowId: string,
    context?: ToolExecutionContext,
    requestedSessionId?: string
  ) {
    const preferredSessionId = requestedSessionId ?? context?.sessionId;

    if (preferredSessionId) {
      const session = this.browserService.getSessionForAgent(agentId, preferredSessionId, windowId);
      if (session) {
        return session;
      }
      const sessionWithoutWindowConstraint = this.browserService.getSessionForAgent(
        agentId,
        preferredSessionId
      );
      if (sessionWithoutWindowConstraint) {
        return sessionWithoutWindowConstraint;
      }
      console.warn(
        `⚠️ [BaseBrowserTool] Preferred session "${preferredSessionId}" not found for agent ${agentId} (${windowId}); refusing cross-session fallback.`
      );
      return undefined;
    }

    return this.browserService.getSessionForAgent(agentId, undefined, windowId);
  }

  protected resolveAgentId(args?: Record<string, any>, context?: ToolExecutionContext): string {
    const normalizeAgentId = (value: unknown): string | undefined => {
      if (typeof value !== 'string') {
        return undefined;
      }
      const normalized = value.trim();
      return normalized.length > 0 ? normalized : undefined;
    };

    // The execution context is populated by the authenticated tool bridge and is
    // authoritative for ownership. Keep the argument only as a compatibility
    // fallback for direct internal callers that do not have an execution context.
    const agentId = normalizeAgentId(context?.agentId) ?? normalizeAgentId(args?.agentId);
    if (!agentId) {
      throw new Error('Agent ID is required for browser session management');
    }
    return agentId;
  }

  /**
   * Check if the current session is using OSA (AppleScript) browser instead of Playwright.
   * OSA sessions are used for no-sandbox profiles on macOS.
   */
  protected isOSASession(agentId: string, sessionId: string, windowId?: string): boolean {
    return this.browserService.isOSASession(sessionId, agentId, windowId);
  }

  /**
   * Check if the OSA browser provider has a session for this agent.
   * This is useful when we need to check if there's an active OSA session even
   * without knowing the exact session ID.
   */
  protected hasOSASession(
    agentId: string,
    windowId: string,
    context?: ToolExecutionContext
  ): boolean {
    const sessionId = context?.sessionId;
    if (!sessionId) {
      return false;
    }
    return this.browserService.isOSASession(sessionId, agentId, windowId);
  }

  protected resolveSession(
    args: Record<string, any>,
    context?: ToolExecutionContext,
    options: { required?: boolean } = {}
  ): {
    agentId: string;
    windowId: string;
    session?: ReturnType<BrowserService['getSessionForAgent']>;
  } {
    const { required = true } = options;
    const agentId = this.resolveAgentId(args, context);
    const windowId = this.getBrowserTabOrWindowId(args, context);
    let session = this.getSessionForAgent(agentId, windowId, context);

    // Recovery: if we have a window-scoped windowId but no session, try resolving by windowId
    if (!session) {
      const mappedSessionId = this.browserService.resolveSessionIdForAgent(
        agentId,
        undefined,
        windowId
      );
      if (mappedSessionId) {
        const recovered = this.browserService.getSessionForAgent(
          agentId,
          mappedSessionId,
          windowId
        );
        if (recovered) {
          session = recovered;
        }
      }
    }

    // Fallback: only try any active session for truly untargeted calls.
    // If the caller provided a session/window/tab context, avoid cross-session drift.
    if (!session) {
      const hasExplicitSessionContext = Boolean(context?.sessionId);
      const hasExplicitWindowArg =
        typeof args?.windowId === 'string' || typeof args?.windowId === 'number';
      const hasExplicitTabArg =
        this.getTabId(args, undefined, { includeWindowFallback: false }) !== undefined;
      const allowUntargetedFallback =
        !hasExplicitSessionContext && !hasExplicitWindowArg && !hasExplicitTabArg;
      if (allowUntargetedFallback) {
        session = this.browserService.getSessionForAgent(agentId);
      }
    }

    if (required && !session) {
      const contextSessionId = context?.sessionId;

      // For desktop/OSA sessions, allow a window-scoped windowId to proceed even if Playwright
      // session objects are not present (desktop automation is tracked separately).
      if (
        contextSessionId &&
        this.browserService.isOSASession(contextSessionId, agentId, windowId)
      ) {
        return { agentId, windowId, session: undefined };
      }

      const message = contextSessionId
        ? `Browser session not found: ${contextSessionId} (windowId: ${windowId}).`
        : `No active browser session found for this agent. Run p1_browser with action "navigate" to create a session.`;
      throw new Error(message);
    }
    return { agentId, windowId: session?.windowId ?? windowId, session };
  }

  protected normalizeWindowIdForDisplay(windowId?: string | null): string | undefined {
    if (typeof windowId !== 'string') {
      return undefined;
    }
    const trimmed = windowId.trim();
    if (!trimmed || trimmed === 'default') {
      return undefined;
    }
    return trimmed;
  }

  protected buildBrowserActionSummary(params: {
    actionLabel: string;
    windowId?: string | null;
    metadata?: BrowserToolMetadata | null;
    url?: string;
    title?: string;
    metadataPreview?: string;
    detailLines?: string[];
    reasonText?: string | null;
  }): { message: string; resources: BrowserResourceSummary } {
    const { actionLabel, windowId, metadata, url, title, detailLines, reasonText } = params;
    const resources = this.collectResourceSummary(metadata);
    const displayWindowId = this.normalizeWindowIdForDisplay(windowId);

    const lines: string[] = [
      `**Browser Action: ${actionLabel}**`,
      `• URL: ${url ?? metadata?.url ?? 'Unknown'}`,
      `• Title: ${title ?? metadata?.title ?? 'Untitled'}`,
    ];
    if (displayWindowId) {
      lines.push(`• Browser: ${displayWindowId}`);
    }

    if (reasonText && reasonText.trim().length > 0) {
      lines.push(`• Reason: ${reasonText.trim()}`);
    }

    if (Array.isArray(detailLines) && detailLines.length > 0) {
      for (const detail of detailLines) {
        if (detail && detail.trim().length > 0) {
          lines.push(`• ${detail.trim()}`);
        }
      }
    }

    return {
      message: lines.join('\n'),
      resources,
    };
  }

  private collectResourceSummary(metadata?: BrowserToolMetadata | null): BrowserResourceSummary {
    if (!metadata) {
      return {};
    }

    const meta = metadata as BrowserToolMetadata;
    const sessionPaths = meta.paths?.session;
    if (!sessionPaths) {
      return {};
    }

    const capturePaths = meta.paths?.capture;

    const summary: BrowserResourceSummary = {};

    const assign = (key: keyof BrowserResourceSummary, entry: BrowserResourceEntry | undefined) => {
      if (entry) {
        summary[key] = entry;
      }
    };

    assign(
      'capture',
      this.resolveResourcePath(
        capturePaths?.capturePath,
        meta.capturePath,
        sessionPaths.sessionPath
      )
    );
    assign(
      'pageHtml',
      this.resolveResourcePath(capturePaths?.indexHtmlPath, sessionPaths.pageHtmlPath)
    );
    assign(
      'consoleLogs',
      this.resolveResourcePath(
        capturePaths?.consoleLogsPath,
        meta.consoleLogsPath,
        sessionPaths.consoleLogsPath
      )
    );
    assign('userActions', this.resolveResourcePath(sessionPaths.userActionsPath));
    if (capturePaths?.networkRequestsPath) {
      assign('networkRequests', this.resolveResourcePath(capturePaths.networkRequestsPath));
    }
    if (capturePaths?.traceZipPath || meta.traceZipPath) {
      assign('trace', this.resolveResourcePath(capturePaths?.traceZipPath, meta.traceZipPath));
    }

    return summary;
  }

  private resolveResourcePath(
    ...candidates: (string | null | undefined)[]
  ): BrowserResourceEntry | undefined {
    const candidate = candidates.find(
      value => typeof value === 'string' && value.trim().length > 0
    );
    if (!candidate) {
      return undefined;
    }

    const trimmed = candidate.trim();
    const sharedPath = trimmed.startsWith('~/.aglit-ai')
      ? trimmed
      : this.browserService.toSharedPath(trimmed);

    if (!sharedPath) {
      return undefined;
    }

    return sharedPath;
  }

  protected abstract executeWithBrowser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult>;

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const actionStartedAt = Date.now();
    const runResult = await this.executeWithBrowser(args, context);
    await this.ensureConsoleStreamingForSessions(runResult.sessionId, args, context);
    const originalContent: ToolContentItem[] = Array.isArray(runResult.result.content)
      ? [...(runResult.result.content as ToolContentItem[])]
      : [];
    let captureData: BrowserToolCaptureData | undefined;

    try {
      captureData = await this.collectCaptureData(args, runResult);
    } finally {
      if (runResult.afterCapture) {
        try {
          await runResult.afterCapture();
        } catch (error) {
          console.warn('⚠️ [BaseBrowserTool] afterCapture hook failed:', error);
        }
      }
    }

    const resultWithCapture = await this.attachCaptureData(
      runResult.result,
      captureData,
      originalContent,
      runResult.sessionId
    );
    const actionType =
      typeof (resultWithCapture._meta as Record<string, unknown> | undefined)?.action === 'string'
        ? ((resultWithCapture._meta as Record<string, unknown>).action as string).trim()
        : '';
    // A closed tab has no post-action proof surface. Do not start or sample another tab's stream.
    if (actionType === 'close_tab') {
      return shapeBrowserReadResponse(
        this.stripScreenshotMetadata(resultWithCapture),
        args,
        runResult.sessionId
      );
    }
    const isHistoryOnlyAction = actionType === 'list_history';
    if (isHistoryOnlyAction) {
      // History listing is profile-scoped read-only metadata; never open/annotate live streams for it.
      return shapeBrowserReadResponse(
        this.stripScreenshotMetadata(resultWithCapture),
        args,
        runResult.sessionId
      );
    }

    const isDiagnosticReadAction = actionType === 'query_dom' || actionType === 'view_logs';
    if (isDiagnosticReadAction) {
      // DOM and console inspection must not depend on screenshot or live-stream health.
      // Waiting for a fresh proof frame here can turn a successful millisecond-scale
      // bridge read into a multi-second timeout when capture is degraded—the exact
      // state these diagnostics are meant to investigate.
      return shapeBrowserReadResponse(
        this.stripScreenshotMetadata(resultWithCapture),
        args,
        runResult.sessionId
      );
    }

    // Explicit views already publish their image. Respect capture suppression here
    // too: starting an annotation stream otherwise takes another screenshot.
    if (!runResult.skipAutomaticCapture) {
      await this.ensureBrowserStreamStarted(resultWithCapture, runResult.sessionId, args, context);
    }

    const annotatedResult = await this.annotateBrowserAction(
      resultWithCapture,
      runResult.sessionId,
      args,
      context
    );

    const resultWithFrame = runResult.skipAutomaticCapture
      ? annotatedResult
      : await this.attachLatestFramePreview(
          annotatedResult,
          args,
          context,
          runResult.sessionId,
          actionStartedAt
        );

    return shapeBrowserReadResponse(
      this.stripScreenshotMetadata(resultWithFrame),
      args,
      runResult.sessionId
    );
  }

  private async ensureConsoleStreamingForSessions(
    sessionIdentifier: string | string[] | undefined,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<void> {
    if (!sessionIdentifier) {
      return;
    }

    const agentId = args?.agentId ?? context?.agentId;
    if (!agentId) {
      return;
    }

    const sessionIds = Array.isArray(sessionIdentifier)
      ? sessionIdentifier.filter(Boolean)
      : sessionIdentifier
        ? [sessionIdentifier]
        : [];

    if (sessionIds.length === 0) {
      return;
    }

    // Temporarily disabled - causing issues with OSA browser sessions
    // await Promise.all(
    //   sessionIds.map(async sessionId => {
    //     try {
    //       await this.browserService.ensureDeveloperConsoleVisible(sessionId, {
    //         agentId,
    //         force: true,
    //         waitMs: 300,
    //       });
    //     } catch (error) {
    //       console.warn(
    //         `⚠️ [BaseBrowserTool] Failed to open developer console for session ${sessionId}:`,
    //         error
    //       );
    //     }
    //   })
    // );
  }

  private async collectCaptureData(
    args: Record<string, any>,
    runResult: BrowserToolRunResult
  ): Promise<BrowserToolCaptureData | undefined> {
    const entriesMap = new Map<string, BrowserToolCaptureEntry>();
    if (runResult.captureData?.entries) {
      for (const entry of runResult.captureData.entries) {
        entriesMap.set(entry.sessionId, { ...entry });
      }
    }

    const sessionIdentifier = runResult.sessionId;
    const hasSession = Array.isArray(sessionIdentifier)
      ? sessionIdentifier.length > 0
      : !!sessionIdentifier;

    const sessionIds = Array.isArray(sessionIdentifier) ? sessionIdentifier : [sessionIdentifier];
    const captureUrls = Array.isArray(runResult.captureUrl)
      ? runResult.captureUrl
      : sessionIds.map(() => runResult.captureUrl ?? args?.url);

    // Extract agentId and windowId from args or result metadata
    const agentId = args?.agentId || (runResult.result._meta as any)?.agentId;
    const rawWindowId = args?.windowId ?? (runResult.result._meta as any)?.windowId;
    const windowId = typeof rawWindowId === 'number' ? String(rawWindowId) : rawWindowId;
    const shouldCapture =
      hasSession &&
      !runResult.result.isError &&
      !runResult.skipAutomaticCapture;

    if (!shouldCapture) {
      return entriesMap.size > 0
        ? { entries: Array.from(entriesMap.values()) }
        : runResult.captureData;
    }

    for (let index = 0; index < sessionIds.length; index++) {
      const id = sessionIds[index];
      if (!id) {
        continue;
      }

      const entry = entriesMap.get(id) ?? { sessionId: id };
      const captureUrl = captureUrls[index];

      // Kick off full capture + trace snapshot in the background to avoid blocking tool completion.
      try {
        this.browserService.triggerBackgroundCapture(
          id,
          captureUrl,
          this.constructor.name,
          agentId,
          windowId
        );
      } catch (error) {
        entry.captureError =
          entry.captureError || (error instanceof Error ? error.message : String(error));
      }

      entriesMap.set(id, entry);
    }

    if (entriesMap.size === 0) {
      return undefined;
    }

    return { entries: Array.from(entriesMap.values()) };
  }

  private stripScreenshotMetadata(result: CallToolResult): CallToolResult {
    let sanitized = result;

    if (result.metadata && typeof result.metadata === 'object') {
      sanitized = {
        ...sanitized,
        metadata: this.removeScreenshotPaths(result.metadata as Record<string, unknown>, true),
      };
    }

    if (result._meta && typeof result._meta === 'object') {
      sanitized = {
        ...sanitized,
        _meta: this.removeScreenshotPaths(
          result._meta as Record<string, unknown>,
          false
        ) as typeof result._meta,
      };
    }

    return sanitized;
  }

  private removeScreenshotPaths(
    source: Record<string, unknown>,
    includePathMetadata: boolean
  ): Record<string, unknown> {
    const clone: Record<string, unknown> = { ...source };

    if ('screenshotPath' in clone) {
      delete clone.screenshotPath;
    }

    if (clone.capture && typeof clone.capture === 'object' && clone.capture !== null) {
      clone.capture = this.removeScreenshotPaths(
        clone.capture as Record<string, unknown>,
        includePathMetadata
      );
    }

    if (clone.paths && typeof clone.paths === 'object' && clone.paths !== null) {
      const paths = clone.paths as Record<string, unknown>;
      const pathsClone: Record<string, unknown> = { ...paths };

      const deleteSegmentScreenshot = (key: string) => {
        const segment = pathsClone[key];
        if (segment && typeof segment === 'object' && 'screenshotPath' in (segment as any)) {
          const updated = { ...(segment as Record<string, unknown>) };
          delete updated.screenshotPath;
          pathsClone[key] = updated;
        }
      };

      deleteSegmentScreenshot('session');
      deleteSegmentScreenshot('capture');

      clone.paths = pathsClone;
    }

    return clone;
  }

  private async attachCaptureData(
    result: CallToolResult,
    captureData: BrowserToolCaptureData | undefined,
    originalContent: ToolContentItem[],
    _sessionIdentifier?: string | string[]
  ): Promise<CallToolResult> {
    let updatedResult = result;

    if (captureData && captureData.entries.length > 0) {
      updatedResult = {
        ...updatedResult,
        _meta: {
          ...updatedResult._meta!,
          capture: this.formatCaptureMeta(captureData),
        },
      };
    }

    if (!originalContent.length) {
      return updatedResult;
    }

    return {
      ...updatedResult,
      content: originalContent,
    };
  }

  private formatCaptureMeta(captureData: BrowserToolCaptureData) {
    const formattedEntries = captureData.entries.map(entry => {
      const sharedCapture = this.browserService.toSharedPath(entry.capturePath ?? undefined);
      const sharedTrace = this.browserService.toSharedPath(entry.traceSnapshotPath ?? undefined);

      return {
        sessionId: entry.sessionId,
        capturePath: sharedCapture,
        traceSnapshotPath: sharedTrace ?? null,
        captureError: entry.captureError,
        traceError: entry.traceError,
      };
    });

    const captureMeta: Record<string, unknown> = {
      entries: formattedEntries,
    };

    if (formattedEntries.length === 1) {
      const [entry] = formattedEntries;
      captureMeta.sessionId = entry.sessionId;
      if (entry.capturePath !== undefined) {
        captureMeta.capturePath = entry.capturePath;
      }
      if (entry.traceSnapshotPath !== undefined) {
        captureMeta.traceSnapshotPath = entry.traceSnapshotPath;
      }
      if (entry.captureError !== undefined) {
        captureMeta.captureError = entry.captureError;
      }
      if (entry.traceError !== undefined) {
        captureMeta.traceError = entry.traceError;
      }
    }

    return captureMeta;
  }

  /**
   * Ensure the browser stream is started before annotation.
   * This must be called before annotateBrowserAction to avoid the "stream not found" issue.
   */
  private async ensureBrowserStreamStarted(
    result: CallToolResult,
    sessionIdentifier: string | string[] | undefined,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<void> {
    try {
      const agentId = (args?.agentId as string | undefined) ?? context?.agentId;
      const browserSessionId = Array.isArray(sessionIdentifier)
        ? sessionIdentifier.find(Boolean)
        : sessionIdentifier;

      if (!agentId || !browserSessionId) {
        return;
      }

      // Get windowId from result _meta/args for stream identity.
      const meta = result._meta as Record<string, unknown> | undefined;
      const rawMetaWindowId = meta?.windowId;
      const rawArgsWindowId = args?.windowId;
      const windowId =
        (typeof rawMetaWindowId === 'string'
          ? rawMetaWindowId
          : typeof rawMetaWindowId === 'number'
            ? String(rawMetaWindowId)
            : undefined) ??
        (typeof rawArgsWindowId === 'string'
          ? rawArgsWindowId
          : typeof rawArgsWindowId === 'number'
            ? String(rawArgsWindowId)
            : undefined);
      const requestedTabId = this.getTabId(args, context, {
        includeWindowFallback: false,
      });
      const tabId =
        (typeof meta?.targetTabId === 'string'
          ? meta.targetTabId.trim() || undefined
          : typeof meta?.targetTabId === 'number' && Number.isFinite(meta.targetTabId)
            ? String(Math.trunc(meta.targetTabId))
            : undefined) ??
        (typeof meta?.tabId === 'string'
          ? meta.tabId.trim() || undefined
          : typeof meta?.tabId === 'number' && Number.isFinite(meta.tabId)
            ? String(Math.trunc(meta.tabId))
            : undefined) ??
        (requestedTabId !== undefined ? String(Math.trunc(requestedTabId)) : undefined);

      if (!windowId) {
        console.log(`[BaseBrowserTool] Cannot start stream - missing windowId`);
        return;
      }
      if (isElectronAutomationWindowId(windowId)) {
        // Synthetic self-automation targets are not real OS browser windows.
        return;
      }
      if (!tabId) {
        console.log('[BaseBrowserTool] Skipping browser stream start - missing tabId', {
          sessionId: browserSessionId,
          windowId,
        });
        return;
      }

      const isOsaSession =
        typeof (this.browserService as { isOSASession?: unknown }).isOSASession === 'function'
          ? this.browserService.isOSASession(browserSessionId, agentId, windowId)
          : false;
      if (!isOsaSession) {
        if (
          typeof (this.browserService as { captureBrowserLiveFrameNow?: unknown })
            .captureBrowserLiveFrameNow === 'function'
        ) {
          await this.browserService.captureBrowserLiveFrameNow(
            browserSessionId,
            agentId,
            windowId,
            this.id,
            tabId
          );
        } else {
          await this.browserService.captureExtensionLiveFrameNow(
            browserSessionId,
            agentId,
            windowId,
            this.id,
            tabId
          );
        }
        return;
      }

      let appId = meta && typeof meta.appId === 'string' ? meta.appId : undefined;
      const tabName =
        typeof meta?.tabName === 'string'
          ? meta.tabName.trim() || undefined
          : typeof meta?.title === 'string'
            ? meta.title.trim() || undefined
            : undefined;
      if (!appId) {
        try {
          const windowInfo = await getWindowById(windowId);
          if (windowInfo?.appId) {
            appId = windowInfo.appId;
          }
        } catch (lookupError) {
          console.warn(
            `[BaseBrowserTool] Failed to look up appId for windowId ${windowId}:`,
            lookupError
          );
        }
      }
      if (!appId) {
        return;
      }

      const desktopService = container.resolve(DesktopService);
      await desktopService.ensureDesktopStreamStarted({
        agentId,
        sessionId: context?.sessionId ?? browserSessionId,
        streamId: windowId,
        streamType: 'browser',
        label: appId,
        alwaysOn: true,
        captureTarget: {
          type: 'app',
          appId,
          windowId,
          tabId,
          tabName,
        },
      });
    } catch (error) {
      console.warn('[BaseBrowserTool] Failed to start browser stream:', error);
    }
  }

  private async annotateBrowserAction(
    result: CallToolResult,
    sessionIdentifier: string | string[] | undefined,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const actionType =
        (result._meta && typeof (result._meta as any).action === 'string'
          ? ((result._meta as any).action as string)
          : undefined) ?? this.id;

      const browserSessionId = Array.isArray(sessionIdentifier)
        ? sessionIdentifier[0]
        : sessionIdentifier;
      const sessionId = browserSessionId ?? context?.sessionId;
      const agentId = (args?.agentId as string | undefined) ?? context?.agentId;

      console.log(`[BaseBrowserTool] annotateBrowserAction called:`, {
        actionType,
        browserSessionId,
        sessionId,
        agentId,
        contextSessionId: context?.sessionId,
      });

      if (!sessionId || !agentId || !actionType) {
        console.warn(`[BaseBrowserTool] Skipping annotation - missing required fields:`, {
          sessionId,
          agentId,
          actionType,
        });
        return result;
      }

      // Get windowId from result _meta only (not metadata)
      // Don't fall back to context.windowId as that might be a different app's window
      const meta = result._meta as Record<string, unknown> | undefined;
      const rawMetaWindowId = meta?.windowId;
      const rawArgsWindowId = args?.windowId;
      const windowId =
        (typeof rawMetaWindowId === 'string'
          ? rawMetaWindowId
          : typeof rawMetaWindowId === 'number'
            ? String(rawMetaWindowId)
            : undefined) ??
        (typeof rawArgsWindowId === 'string'
          ? rawArgsWindowId
          : typeof rawArgsWindowId === 'number'
            ? String(rawArgsWindowId)
            : undefined);
      const isElectronAutomationTarget = windowId ? isElectronAutomationWindowId(windowId) : false;

      // Note: We no longer gate on activeSession/hasDesktopSession - always annotate
      // The session check was too strict and prevented valid stream annotations
      // when the browser session wasn't yet registered in browserService

      const baseMeta = (result._meta as Record<string, unknown> | undefined) ?? {};

      const toolReason = this.resolveToolReason(actionType, args, { ...args, ...baseMeta });

      const annotatedResult: CallToolResult = {
        ...result,
        metadata: this.attachToolReasonToMetadata(result.metadata, toolReason),
        _meta: {
          ...baseMeta,
          action: actionType,
          ...(windowId ? { windowId } : {}),
          toolReason,
          displayName: context?.displayName,
          ...(!(typeof baseMeta.appIcon === 'string' && baseMeta.appIcon.trim().length > 0) &&
          typeof context?.appIcon === 'string' &&
          context.appIcon.trim().length > 0
            ? { appIcon: context.appIcon.trim() }
            : {}),
          toolId: context?.toolId || this.id,
        },
      };

      const existingMetaUrl =
        typeof (annotatedResult._meta as Record<string, unknown>)?.url === 'string'
          ? ((annotatedResult._meta as Record<string, unknown>).url as string).trim()
          : '';
      const existingMetadataUrl =
        typeof (annotatedResult.metadata as Record<string, unknown> | undefined)?.url === 'string'
          ? (((annotatedResult.metadata as Record<string, unknown>).url as string) ?? '').trim()
          : '';
      const argsUrl = typeof args?.url === 'string' ? args.url.trim() : '';
      const sessionUrl = this.browserService.getSession(sessionId)?.page?.url()?.trim() || '';
      const resolvedUrl = existingMetaUrl || existingMetadataUrl || argsUrl || sessionUrl;
      const normalizedActionType = actionType.trim().toLowerCase();
      const shouldUseWebsiteContext =
        !isElectronAutomationTarget && BROWSER_WEBSITE_ACTIONS.has(normalizedActionType);
      const websiteContext =
        shouldUseWebsiteContext && resolvedUrl.length > 0
          ? resolveWebsiteContextFromUrl(resolvedUrl)
          : null;

      if (resolvedUrl.length > 0) {
        if (!annotatedResult.metadata || typeof annotatedResult.metadata !== 'object') {
          annotatedResult.metadata = {};
        }
        const metadataRecord = annotatedResult.metadata as Record<string, unknown>;
        const metaRecord = annotatedResult._meta as Record<string, unknown>;
        if (typeof metadataRecord.url !== 'string' || metadataRecord.url.trim().length === 0) {
          metadataRecord.url = resolvedUrl;
        }
        if (typeof metaRecord.url !== 'string' || metaRecord.url.trim().length === 0) {
          metaRecord.url = resolvedUrl;
        }
      }
      // Use chatSessionId for stream operations to stay consistent with OSA stream persistence
      const chatSessionId = context?.sessionId;
      const effectiveSessionId = chatSessionId || sessionId;
      if (!effectiveSessionId) {
        console.warn('[BaseBrowserTool] Skipping stream annotation due to missing session id');
        return annotatedResult;
      }

      // Get appId from result _meta only (not metadata), fall back to window manager lookup
      let appId = meta && typeof meta.appId === 'string' ? meta.appId : undefined;
      const isExtensionSession = this.browserService.isExtensionSession(sessionId, agentId);
      const requestedTabId = this.getTabId(args, context, {
        includeWindowFallback: false,
      });
      const normalizedExtensionWindowId =
        isExtensionSession && typeof windowId === 'string' ? windowId.trim() : windowId;
      const normalizeIdentifier = (value: unknown): string | undefined => {
        if (typeof value === 'number' && Number.isFinite(value)) {
          return String(Math.trunc(value));
        }
        if (typeof value === 'string') {
          const trimmed = value.trim();
          return trimmed.length > 0 ? trimmed : undefined;
        }
        return undefined;
      };
      const metaResult =
        meta && typeof meta.result === 'object' && meta.result
          ? (meta.result as Record<string, unknown>)
          : undefined;
      const responseTabId =
        normalizeIdentifier(meta?.targetTabId) ??
        normalizeIdentifier(meta?.tabId) ??
        normalizeIdentifier(metaResult?.tabId);
      const extensionStreamWindowId =
        isExtensionSession && normalizedExtensionWindowId
          ? this.browserService.resolveExtensionStreamWindowId(
              sessionId,
              normalizedExtensionWindowId,
              requestedTabId
            )
          : undefined;
      const metadataWindowId = extensionStreamWindowId ?? normalizedExtensionWindowId;
      const requestedTabIdString =
        requestedTabId !== undefined ? String(Math.trunc(requestedTabId)) : undefined;
      const metadataTabId = responseTabId ?? requestedTabIdString;
      const metadataTabName =
        (typeof meta?.tabName === 'string' && meta.tabName.trim().length > 0
          ? meta.tabName.trim()
          : undefined) ||
        (typeof meta?.tabTitle === 'string' && meta.tabTitle.trim().length > 0
          ? meta.tabTitle.trim()
          : undefined) ||
        (typeof meta?.title === 'string' && meta.title.trim().length > 0
          ? meta.title.trim()
          : undefined);
      const electronIdentity = isElectronAutomationTarget
        ? await this.resolveElectronAutomationIdentity(windowId, args, meta ?? {})
        : {};

      // If appId is missing but we have windowId, look it up from window management service
      if (!appId && windowId && !isExtensionSession && !isElectronAutomationTarget) {
        try {
          const windowInfo = await getWindowById(windowId);
          if (windowInfo?.appId) {
            appId = windowInfo.appId;
            console.log(
              `[BaseBrowserTool] Looked up appId from windowId for annotation: ${windowId} -> ${appId}`
            );
          }
        } catch (lookupError) {
          console.warn(
            `[BaseBrowserTool] Failed to look up appId for windowId ${windowId}:`,
            lookupError
          );
        }
      }

      if (isExtensionSession) {
        appId = this.browserService.getExtensionAppId();
      }
      if (!appId && electronIdentity.appId) {
        appId = electronIdentity.appId;
      }
      if (!appId && !isElectronAutomationTarget) {
        const sessionInfo = this.browserService.getSessionInfo(sessionId);
        const browserTypeValue =
          (typeof sessionInfo?.browserType === 'string' ? sessionInfo.browserType : undefined) ??
          (typeof args?.browserType === 'string' ? args.browserType : undefined);
        const normalizedBrowserType =
          typeof browserTypeValue === 'string' ? browserTypeValue.trim().toLowerCase() : '';
        if (normalizedBrowserType === 'safari') {
          appId = this.browserService.getExtensionAppId('safari');
        } else if (normalizedBrowserType === 'edge') {
          appId = 'com.microsoft.edgemac';
        } else if (normalizedBrowserType === 'firefox') {
          appId = 'org.mozilla.firefox';
        } else {
          appId = this.browserService.getExtensionAppId('chrome');
        }
      }

      if (!annotatedResult.metadata || typeof annotatedResult.metadata !== 'object') {
        annotatedResult.metadata = {};
      }
      const metadataRecord = annotatedResult.metadata as Record<string, unknown>;
      const metaRecord = annotatedResult._meta as Record<string, unknown>;
      const sessionInfo =
        typeof this.browserService.getSessionInfo === 'function'
          ? this.browserService.getSessionInfo(sessionId)
          : undefined;
      const browserTypeFromSession =
        typeof sessionInfo?.browserType === 'string'
          ? (sessionInfo.browserType.trim().toLowerCase() as
              | 'chrome'
              | 'safari'
              | 'firefox'
              | 'edge')
          : null;
      const browserTypeFromAppId = resolveBrowserTypeFromAppId(appId);
      const browserTypeFromArgs =
        typeof args?.browserType === 'string'
          ? (args.browserType.trim().toLowerCase() as 'chrome' | 'safari' | 'firefox' | 'edge')
          : null;
      const resolvedBrowserType =
        browserTypeFromSession || browserTypeFromAppId || browserTypeFromArgs;
      const browserDisplayName = resolveBrowserDisplayName(resolvedBrowserType);
      const isTabTargetedAction = Boolean(metadataTabId);
      const useWebsiteIdentity =
        Boolean(websiteContext) &&
        (isTabTargetedAction ||
          BROWSER_TAB_TARGETED_ACTIONS.has(normalizedActionType) ||
          normalizedActionType === 'open_tab');
      const contextDisplayName =
        typeof context?.displayName === 'string' && context.displayName.trim().length > 0
          ? context.displayName.trim()
          : undefined;
      const fixedElectronDisplayName = contextDisplayName ?? electronIdentity.appName;
      const fixedElectronWindowName =
        electronIdentity.windowName ??
        (typeof metaRecord.windowName === 'string' && metaRecord.windowName.trim().length > 0
          ? metaRecord.windowName.trim()
          : undefined) ??
        (typeof metaRecord.windowTitle === 'string' && metaRecord.windowTitle.trim().length > 0
          ? metaRecord.windowTitle.trim()
          : undefined);
      if (isElectronAutomationTarget) {
        if (fixedElectronDisplayName) {
          metadataRecord.displayName = fixedElectronDisplayName;
          metaRecord.displayName = fixedElectronDisplayName;
          metadataRecord.appName = fixedElectronDisplayName;
          metaRecord.appName = fixedElectronDisplayName;
        }
        if (fixedElectronWindowName) {
          metadataRecord.windowName = fixedElectronWindowName;
          metadataRecord.windowTitle = fixedElectronWindowName;
          metaRecord.windowName = fixedElectronWindowName;
          metaRecord.windowTitle = fixedElectronWindowName;
        }
        metadataRecord.actionLabel = formatBrowserActionLabel(normalizedActionType);
        metaRecord.actionLabel = formatBrowserActionLabel(normalizedActionType);
      } else if (websiteContext && useWebsiteIdentity) {
        const websiteActionLabel = resolveWebsiteActionLabel(
          normalizedActionType,
          websiteContext.displayName
        );
        metadataRecord.displayName = websiteContext.displayName;
        metadataRecord.actionLabel = websiteActionLabel;
        metadataRecord.website = websiteContext.host;
        metaRecord.displayName = websiteContext.displayName;
        metaRecord.actionLabel = websiteActionLabel;
        metaRecord.website = websiteContext.host;
      } else {
        // Non-site actions (e.g. list_tabs/list_windows/list_history) keep browser identity.
        metadataRecord.displayName =
          normalizedActionType === 'list_windows' && browserDisplayName
            ? browserDisplayName
            : 'Browser';
        metadataRecord.actionLabel = formatBrowserActionLabel(normalizedActionType);
        metaRecord.displayName =
          normalizedActionType === 'list_windows' && browserDisplayName
            ? browserDisplayName
            : 'Browser';
        metaRecord.actionLabel = formatBrowserActionLabel(normalizedActionType);
      }
      if (
        !isElectronAutomationTarget &&
        BROWSER_WEBSITE_ACTIONS.has(normalizedActionType) &&
        !metadataTabId
      ) {
        console.log(
          '[BaseBrowserTool] Skipping stream annotation for browser action without tabId',
          {
            sessionId,
            windowId,
            actionType: normalizedActionType,
          }
        );
        return annotatedResult;
      }

      if (!appId) {
        console.warn(
          '[BaseBrowserTool] Skipping stream annotation - no appId in result metadata and could not look up from windowId'
        );
        return annotatedResult;
      }

      let appIcon =
        (meta && typeof meta.appIcon === 'string' && meta.appIcon.trim().length > 0
          ? meta.appIcon.trim()
          : undefined) ||
        (typeof context?.appIcon === 'string' && context.appIcon.trim().length > 0
          ? context.appIcon.trim()
          : undefined) ||
        (typeof electronIdentity.appIcon === 'string' && electronIdentity.appIcon.trim().length > 0
          ? electronIdentity.appIcon.trim()
          : undefined) ||
        ((annotatedResult.metadata as Record<string, unknown> | undefined)?.appIcon &&
        typeof (annotatedResult.metadata as Record<string, unknown>).appIcon === 'string'
          ? ((annotatedResult.metadata as Record<string, unknown>).appIcon as string).trim()
          : undefined);
      if (!appIcon) {
        try {
          appIcon = (await getAppIconBase64(appId)) ?? undefined;
        } catch (iconError) {
          console.warn(`[BaseBrowserTool] Failed to resolve app icon for ${appId}:`, iconError);
        }
      }
      if (!appIcon) {
        appIcon = resolveBrowserIconFallback(resolvedBrowserType);
      }
      appIcon = resolveCanonicalToolAppIcon(appId, appIcon) ?? undefined;

      const extensionStreamIdentity = metadataTabId ?? extensionStreamWindowId;
      const streamId = isExtensionSession
        ? extensionStreamIdentity
          ? this.browserService.getExtensionStreamId(extensionStreamIdentity)
          : undefined
        : windowId;

      console.log(`[BaseBrowserTool] Derived stream ID for annotation:`, {
        windowId,
        extensionStreamWindowId,
        streamId,
      });

      // Persist appId, windowId, streamId on metadata so all tools echo these for stream identification
      if (!annotatedResult.metadata || typeof annotatedResult.metadata !== 'object') {
        annotatedResult.metadata = {};
      }
      (annotatedResult.metadata as Record<string, unknown>).appId = appId;
      if (appIcon) {
        (annotatedResult.metadata as Record<string, unknown>).appIcon = appIcon;
      }
      (annotatedResult.metadata as Record<string, unknown>).windowId = metadataWindowId;
      (annotatedResult.metadata as Record<string, unknown>).streamWindowId = metadataWindowId;
      if (metadataTabId) {
        (annotatedResult.metadata as Record<string, unknown>).tabId = metadataTabId;
        (annotatedResult.metadata as Record<string, unknown>).targetTabId = metadataTabId;
      }
      if (metadataTabName) {
        (annotatedResult.metadata as Record<string, unknown>).tabName = metadataTabName;
      }
      const shouldPreferContextPresentation =
        typeof context?.toolId === 'string' && context.toolId.trim().startsWith('custom_');
      const annotatedAppName =
        shouldPreferContextPresentation && contextDisplayName
          ? contextDisplayName
          : electronIdentity.appName;
      if (annotatedAppName) {
        (annotatedResult.metadata as Record<string, unknown>).appName = annotatedAppName;
      }
      if (fixedElectronWindowName) {
        (annotatedResult.metadata as Record<string, unknown>).windowName = fixedElectronWindowName;
        (annotatedResult.metadata as Record<string, unknown>).windowTitle = fixedElectronWindowName;
      }
      if (streamId) {
        (annotatedResult.metadata as Record<string, unknown>).streamId = streamId;
      }
      (annotatedResult._meta as Record<string, unknown>).appId = appId;
      if (appIcon) {
        (annotatedResult._meta as Record<string, unknown>).appIcon = appIcon;
      }
      if (annotatedAppName) {
        (annotatedResult._meta as Record<string, unknown>).appName = annotatedAppName;
      }
      if (fixedElectronWindowName) {
        (annotatedResult._meta as Record<string, unknown>).windowName = fixedElectronWindowName;
        (annotatedResult._meta as Record<string, unknown>).windowTitle = fixedElectronWindowName;
      }
      (annotatedResult._meta as Record<string, unknown>).windowId = metadataWindowId;
      (annotatedResult._meta as Record<string, unknown>).streamWindowId = metadataWindowId;
      if (metadataTabId) {
        (annotatedResult._meta as Record<string, unknown>).tabId = metadataTabId;
        (annotatedResult._meta as Record<string, unknown>).targetTabId = metadataTabId;
      }
      if (metadataTabName) {
        (annotatedResult._meta as Record<string, unknown>).tabName = metadataTabName;
      }
      if (electronIdentity.appName) {
        (annotatedResult._meta as Record<string, unknown>).appName = electronIdentity.appName;
      }
      if (streamId) {
        (annotatedResult._meta as Record<string, unknown>).streamId = streamId;
      }

      if (isExtensionSession && normalizedExtensionWindowId && !extensionStreamWindowId) {
        console.warn(
          '[BaseBrowserTool] Skipping stream annotation for extension action without numeric tab id',
          {
            sessionId,
            windowId,
            normalizedExtensionWindowId,
          }
        );
        return annotatedResult;
      }

      if (!streamId) {
        return annotatedResult;
      }

      const streamControllerService = container.resolve(LiveStreamControllerService);
      await streamControllerService.annotateStreamAction({
        agentId,
        sessionId: effectiveSessionId,
        streamId,
        streamType: isElectronAutomationTarget ? 'app' : 'browser',
        toolResult: annotatedResult,
      });

      return annotatedResult;
    } catch (error) {
      console.warn('[BaseBrowserTool] Failed to annotate browser action:', error);
    }
    return result;
  }

  private resolveToolReason(
    actionType: string,
    _args: Record<string, any>,
    meta: Record<string, unknown>
  ): string {
    return buildDefaultToolReason(actionType, meta);
  }

  private attachToolReasonToMetadata(
    metadata: CallToolResult['metadata'],
    toolReason: string
  ): CallToolResult['metadata'] {
    if (!toolReason) {
      return metadata;
    }
    const baseMetadata =
      metadata && typeof metadata === 'object' ? { ...(metadata as Record<string, unknown>) } : {};
    baseMetadata.toolReason = toolReason;
    return baseMetadata;
  }

  private getUserDataPath(): string | null {
    const value =
      typeof process.env.AGLIT_USER_DATA_PATH === 'string'
        ? process.env.AGLIT_USER_DATA_PATH.trim()
        : '';
    return value.length > 0 ? value : null;
  }

  private toSessionAssetPathFromHostPath(
    hostPath: string,
    agentId: string,
    sessionId: string
  ): string | null {
    const userDataPath = this.getUserDataPath();
    if (!userDataPath) {
      return null;
    }
    const sessionRoot = path.resolve(userDataPath, 'agents', agentId, 'sessions', sessionId);
    const resolvedHostPath = path.resolve(hostPath);
    const relative = path.relative(sessionRoot, resolvedHostPath);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      return null;
    }
    const encodedSegments = relative
      .split(path.sep)
      .filter(Boolean)
      .map(segment => encodeURIComponent(segment))
      .join('/');
    if (!encodedSegments) {
      return null;
    }
    return `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(
      sessionId
    )}/${encodedSegments}`;
  }

  private humanizeElectronAppToken(value: string): string {
    const cleaned = value
      .trim()
      .replace(/^com\./i, '')
      .replace(/\./g, ' ')
      .replace(/[-_]+/g, ' ')
      .trim();
    if (!cleaned) {
      return 'Electron App';
    }
    return cleaned
      .split(/\s+/)
      .filter(Boolean)
      .map(part => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  private async resolveElectronAutomationIdentity(
    windowId: string | undefined,
    args: Record<string, any>,
    meta: Record<string, unknown>
  ): Promise<{ appId?: string; appName?: string; windowName?: string; appIcon?: string }> {
    const normalizedWindowId =
      typeof windowId === 'string' && windowId.trim().length > 0 ? windowId.trim() : null;
    if (normalizedWindowId) {
      try {
        const identity = await getWindowIdentity(normalizedWindowId, { includeOffScreen: true });
        if (identity) {
          const resolvedAppId =
            typeof identity.appId === 'string' && identity.appId.trim().length > 0
              ? identity.appId.trim()
              : undefined;
          const resolvedAppName =
            typeof identity.appName === 'string' && identity.appName.trim().length > 0
              ? identity.appName.trim()
              : undefined;
          const resolvedWindowName =
            typeof identity.windowName === 'string' && identity.windowName.trim().length > 0
              ? identity.windowName.trim()
              : undefined;
          let resolvedAppIcon =
            typeof identity.appIcon === 'string' && identity.appIcon.trim().length > 0
              ? identity.appIcon.trim()
              : undefined;
          if (!resolvedAppIcon && resolvedAppId) {
            resolvedAppIcon = (await getAppIconBase64(resolvedAppId)) ?? undefined;
          }
          if (resolvedAppId || resolvedAppName || resolvedWindowName || resolvedAppIcon) {
            return {
              ...(resolvedAppId ? { appId: resolvedAppId } : {}),
              ...(resolvedAppName ? { appName: resolvedAppName } : {}),
              ...(resolvedWindowName ? { windowName: resolvedWindowName } : {}),
              ...(resolvedAppIcon ? { appIcon: resolvedAppIcon } : {}),
            };
          }
        }
      } catch {
        // Best-effort only; fall back to bundle-id parsing below.
      }
    }

    const appIdCandidates: unknown[] = [
      meta.appId,
      meta.electronAutomationBundleId,
      args?.electronAutomationBundleId,
    ];

    for (const candidate of appIdCandidates) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        const appId = candidate.trim();
        return { appId, appName: this.humanizeElectronAppToken(appId) };
      }
    }

    if (!normalizedWindowId) {
      return {};
    }
    const normalized = normalizedWindowId;
    if (!isElectronAutomationWindowId(normalized)) {
      return {};
    }

    const afterPrefix = normalized.includes(':') ? normalized.split(':').slice(1).join(':') : '';
    const appToken = afterPrefix
      .split(':')
      .find(segment => segment.trim().length > 0)
      ?.trim();
    if (!appToken) {
      return {};
    }

    return {
      appId: appToken,
      appName: this.humanizeElectronAppToken(appToken),
    };
  }

  private collectFramePathCandidates(result: CallToolResult): string[] {
    const candidates: string[] = [];
    const push = (value: unknown) => {
      if (typeof value !== 'string') {
        return;
      }
      const trimmed = value.trim();
      if (!trimmed || candidates.includes(trimmed)) {
        return;
      }
      candidates.push(trimmed);
    };

    const meta = (result._meta as Record<string, unknown> | undefined) ?? {};
    push(meta.latestFramePath);
    push(meta.localScreenshotPath);
    push(meta.screenshotPath);

    const captureMeta = meta.capture as Record<string, unknown> | undefined;
    if (captureMeta) {
      push(captureMeta.capturePath);
      const captureEntries = Array.isArray(captureMeta.entries) ? captureMeta.entries : [];
      for (const entry of captureEntries) {
        if (!entry || typeof entry !== 'object') {
          continue;
        }
        push((entry as Record<string, unknown>).capturePath);
      }
    }

    if (Array.isArray(result.content)) {
      for (const entry of result.content) {
        if (!entry || typeof entry !== 'object') {
          continue;
        }
        const record = entry as Record<string, unknown>;
        if (record.type === 'resource_link') {
          push(record.uri);
        }
        const entryMeta =
          record._meta && typeof record._meta === 'object'
            ? (record._meta as Record<string, unknown>)
            : undefined;
        push(entryMeta?.localPath);
        push(entryMeta?.sessionAssetUri);
      }
    }

    return candidates;
  }

  private resolveFallbackFramePaths(
    result: CallToolResult,
    agentId: string,
    sessionId: string
  ): { framePath: string; hostPath: string } | null {
    const candidates = this.collectFramePathCandidates(result);
    for (const candidate of candidates) {
      const hostPath = this.resolveSessionAssetHostPath(candidate, agentId, sessionId);
      if (!hostPath || !existsSync(hostPath)) {
        continue;
      }
      const framePath = candidate.startsWith('/session-assets/')
        ? candidate
        : (this.toSessionAssetPathFromHostPath(hostPath, agentId, sessionId) ?? hostPath);
      return { framePath, hostPath };
    }
    return null;
  }

  private async isEffectivelyBlankFramePath(
    framePath: unknown,
    agentId: string,
    sessionId: string
  ): Promise<boolean> {
    if (typeof framePath !== 'string' || framePath.trim().length === 0) {
      return false;
    }
    const hostPath = this.resolveSessionAssetHostPath(framePath, agentId, sessionId);
    if (!hostPath || !existsSync(hostPath)) {
      return false;
    }
    try {
      return await isEffectivelyBlankProofImage(hostPath);
    } catch (error) {
      console.warn('[BaseBrowserTool] Failed to inspect browser preview frame quality:', error);
      return false;
    }
  }

  private async publishFallbackFrameFromToolResult(params: {
    result: CallToolResult;
    args: Record<string, any>;
    context?: ToolExecutionContext;
    browserSessionId?: string | string[];
    agentId: string;
    sessionId: string;
    streamId?: string;
    windowId?: string;
    appId?: string;
    preferExistingFrame?: boolean;
  }): Promise<{ framePath: string; hostPath: string } | null> {
    const {
      result,
      args,
      context,
      browserSessionId,
      agentId,
      sessionId,
      streamId,
      windowId,
      appId,
      preferExistingFrame,
    } = params;

    const targetWindowId = windowId?.trim() || streamId?.trim();
    const targetStreamId = streamId?.trim() || targetWindowId;
    if (!targetWindowId || !targetStreamId) {
      return null;
    }

    const meta = (result._meta as Record<string, unknown> | undefined) ?? {};
    const electronIdentity = await this.resolveElectronAutomationIdentity(
      targetWindowId,
      args,
      meta
    );
    const resolvedAppId = appId?.trim() || electronIdentity.appId || targetStreamId;
    const resolvedAppName =
      electronIdentity.appName ||
      (typeof meta.appName === 'string' && meta.appName.trim().length > 0
        ? meta.appName.trim()
        : this.humanizeElectronAppToken(resolvedAppId));
    const resolvedWindowName =
      (typeof meta.windowName === 'string' && meta.windowName.trim().length > 0
        ? meta.windowName.trim()
        : undefined) ||
      (typeof meta.title === 'string' && meta.title.trim().length > 0 ? meta.title.trim() : '') ||
      resolvedAppName;
    const resolvedTabId =
      (typeof meta.targetTabId === 'string'
        ? meta.targetTabId
        : typeof meta.targetTabId === 'number'
          ? String(meta.targetTabId)
          : undefined) ??
      (typeof meta.tabId === 'string'
        ? meta.tabId
        : typeof meta.tabId === 'number'
          ? String(meta.tabId)
          : undefined) ??
      (() => {
        const requestedTabId = this.getTabId(args, context, { includeWindowFallback: false });
        return requestedTabId !== undefined ? String(Math.trunc(requestedTabId)) : undefined;
      })();
    const resolvedTabName =
      (typeof meta.tabName === 'string' && meta.tabName.trim().length > 0
        ? meta.tabName.trim()
        : undefined) ||
      (typeof meta.tabTitle === 'string' && meta.tabTitle.trim().length > 0
        ? meta.tabTitle.trim()
        : undefined) ||
      (typeof meta.title === 'string' && meta.title.trim().length > 0
        ? meta.title.trim()
        : undefined);
    const resolvedUrl =
      (typeof meta.url === 'string' && meta.url.trim().length > 0 ? meta.url.trim() : undefined) ||
      (typeof meta.tabUrl === 'string' && meta.tabUrl.trim().length > 0
        ? meta.tabUrl.trim()
        : undefined) ||
      (typeof meta.pageUrl === 'string' && meta.pageUrl.trim().length > 0
        ? meta.pageUrl.trim()
        : undefined);

    let resolvedFramePaths =
      preferExistingFrame !== false
        ? this.resolveFallbackFramePaths(result, agentId, sessionId)
        : null;

    if (!resolvedFramePaths) {
      const normalizedBrowserSessionId = Array.isArray(browserSessionId)
        ? browserSessionId.find(Boolean)
        : browserSessionId;
      const userDataPath = this.getUserDataPath();
      if (normalizedBrowserSessionId && userDataPath) {
        try {
          const sanitizedStreamId = targetStreamId.replace(/[^a-zA-Z0-9._-]/g, '_');
          const screenshotsDir = path.join(
            userDataPath,
            'agents',
            agentId,
            'sessions',
            sessionId,
            'browsers',
            sanitizedStreamId,
            'screenshots'
          );
          await fs.mkdir(screenshotsDir, { recursive: true });
          const screenshotPath = path.join(screenshotsDir, `fallback-${Date.now()}.png`);
          const screenshot = await this.browserService.screenshot(
            normalizedBrowserSessionId,
            screenshotPath,
            {
              format: 'png',
              allowFocus: false,
              tabId: this.getTabId(args),
            }
          );
          if (screenshot.success && screenshot.screenshotPath) {
            const framePath =
              this.toSessionAssetPathFromHostPath(screenshot.screenshotPath, agentId, sessionId) ??
              screenshot.screenshotPath;
            resolvedFramePaths = {
              framePath,
              hostPath: screenshot.screenshotPath,
            };
          }
        } catch (error) {
          console.warn('[BaseBrowserTool] Failed to capture fallback browser frame:', error);
        }
      }
    }

    if (!resolvedFramePaths) {
      return null;
    }

    const timestamp = Date.now();
    const frameEntry = {
      type: 'visual' as const,
      path: resolvedFramePaths.framePath,
      timestamp,
    };
    const liveStreamController = container.resolve(LiveStreamControllerService);
    const fallbackStreamType = isElectronAutomationWindowId(targetWindowId) ? 'app' : 'browser';
    if (fallbackStreamType === 'browser' && !resolvedTabId) {
      return null;
    }

    try {
      await liveStreamController.publishEvent(agentId, sessionId, {
        streamId: targetStreamId,
        sessionId,
        agentId,
        appId: resolvedAppId,
        appName: resolvedAppName,
        tabId: resolvedTabId,
        tabName: resolvedTabName,
        ...(resolvedUrl ? { url: resolvedUrl, tabUrl: resolvedUrl } : {}),
        windowId: targetWindowId,
        windowName: resolvedWindowName,
        timestamp,
        type: fallbackStreamType,
        status: 'running',
        frames: [frameEntry],
      });

      await liveStreamController.persistStreamSnapshot({
        agentId,
        sessionId,
        streamId: targetStreamId,
        streamType: fallbackStreamType,
        snapshot: {
          streamId: targetStreamId,
          sessionId,
          agentId,
          appId: resolvedAppId,
          appName: resolvedAppName,
          tabId: resolvedTabId,
          tabName: resolvedTabName,
          ...(resolvedUrl ? { url: resolvedUrl, tabUrl: resolvedUrl } : {}),
          windowId: targetWindowId,
          windowName: resolvedWindowName,
          timestamp,
          createdAt: timestamp,
          updatedAt: timestamp,
          status: 'running',
          frames: [frameEntry],
        },
      });
    } catch (error) {
      console.warn('[BaseBrowserTool] Failed to publish fallback browser frame:', error);
      return null;
    }

    if (context?.sessionId) {
      await liveStreamController.annotateStreamAction({
        agentId,
        sessionId: context.sessionId,
        streamId: targetStreamId,
        streamType: fallbackStreamType,
        toolResult: result,
      });
    }

    return resolvedFramePaths;
  }

  private resolveSessionAssetHostPath(
    candidate: unknown,
    expectedAgentId?: string,
    expectedSessionId?: string
  ): string | null {
    if (typeof candidate !== 'string') {
      return null;
    }
    const trimmed = candidate.trim();
    if (!trimmed) {
      return null;
    }

    // Already a local path.
    if (path.isAbsolute(trimmed) && existsSync(trimmed)) {
      return trimmed;
    }

    const userDataPath = this.getUserDataPath();
    if (trimmed === '~/.aglit-ai' || trimmed.startsWith('~/.aglit-ai/')) {
      if (!userDataPath) {
        return null;
      }
      const relative = trimmed === '~/.aglit-ai' ? '' : trimmed.slice('~/.aglit-ai/'.length);
      const resolved = path.join(userDataPath, relative);
      return existsSync(resolved) ? resolved : null;
    }

    if (!userDataPath) {
      return null;
    }

    const normalizedAssetPath = trimmed.startsWith('aglit-ai://session/')
      ? `/session-assets/${trimmed.slice('aglit-ai://session/'.length)}`
      : trimmed;
    const scopedMatch = normalizedAssetPath.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
    if (scopedMatch && scopedMatch[1] !== 'sessions') {
      const decode = (value: string): string => {
        try {
          return decodeURIComponent(value);
        } catch {
          return value;
        }
      };
      const agentId = decode(scopedMatch[1]);
      const sessionId = decode(scopedMatch[2]);
      const rest = scopedMatch[3].split('/').filter(Boolean).map(decode);
      const resolved = path.join(userDataPath, 'agents', agentId, 'sessions', sessionId, ...rest);
      return existsSync(resolved) ? resolved : null;
    }

    // Legacy unscoped URIs omitted agentId. Resolve them only with the known
    // execution scope first; the global sessions directory remains read-only
    // compatibility for assets that truly live there.
    const legacyMatch = normalizedAssetPath.match(/^\/session-assets\/sessions\/([^/]+)\/(.+)$/);
    if (!legacyMatch) {
      return null;
    }

    const encodedSessionId = legacyMatch[1];
    const encodedRest = legacyMatch[2];
    const decode = (value: string): string => {
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    };
    const sessionId = decode(encodedSessionId);
    const rest = encodedRest
      .split('/')
      .filter(Boolean)
      .map(segment => decode(segment));
    if (expectedAgentId && expectedSessionId && expectedSessionId === sessionId) {
      const scoped = path.join(
        userDataPath,
        'agents',
        expectedAgentId,
        'sessions',
        sessionId,
        ...rest
      );
      if (existsSync(scoped)) {
        return scoped;
      }
    }
    const globalSessionAsset = path.join(userDataPath, 'sessions', sessionId, ...rest);
    return existsSync(globalSessionAsset) ? globalSessionAsset : null;
  }

  private async attachLatestFramePreview(
    result: CallToolResult,
    args: Record<string, any>,
    context?: ToolExecutionContext,
    browserSessionId?: string | string[],
    actionStartedAt?: number
  ): Promise<CallToolResult> {
    if (result.isError) {
      return result;
    }

    const agentId = (args?.agentId as string | undefined) ?? context?.agentId;
    const sessionId = context?.sessionId;
    if (!agentId || !sessionId) {
      return result;
    }

    const meta = (result._meta as Record<string, unknown> | undefined) ?? {};
    const rawWindowId = meta.windowId ?? args?.windowId;
    const rawTabId = meta.tabId ?? meta.targetTabId ?? args?.tabId;
    const rawTabName = meta.tabName ?? meta.tabTitle ?? meta.title;
    const windowId =
      typeof rawWindowId === 'string'
        ? rawWindowId
        : typeof rawWindowId === 'number'
          ? String(rawWindowId)
          : undefined;
    const tabId =
      typeof rawTabId === 'string'
        ? rawTabId
        : typeof rawTabId === 'number'
          ? String(rawTabId)
          : undefined;
    const tabName =
      typeof rawTabName === 'string' && rawTabName.trim().length > 0
        ? rawTabName.trim()
        : undefined;
    const electronIdentity = await this.resolveElectronAutomationIdentity(windowId, args, meta);
    const appId =
      (typeof meta.appId === 'string' && meta.appId.trim().length > 0 ? meta.appId.trim() : '') ||
      electronIdentity.appId;
    const streamId =
      (typeof meta.streamId === 'string' && meta.streamId.trim().length > 0
        ? meta.streamId.trim()
        : undefined) ?? windowId;
    const isElectronAutomationTarget = isElectronAutomationWindowId(windowId);
    const normalizedActionType =
      typeof meta.action === 'string' ? meta.action.trim().toLowerCase() : '';
    if (
      !isElectronAutomationTarget &&
      BROWSER_WEBSITE_ACTIONS.has(normalizedActionType) &&
      !tabId
    ) {
      return result;
    }
    const targetStreamType = isElectronAutomationTarget ? 'app' : 'browser';

    const streamControllerService = container.resolve(LiveStreamControllerService);
    const desktopService = container.resolve(DesktopService);
    const actionStartTs =
      typeof actionStartedAt === 'number' && Number.isFinite(actionStartedAt)
        ? actionStartedAt
        : Date.now();

    const fetchFrame = async () =>
      streamControllerService.getLatestVisualFrameForIdentity({
        agentId,
        sessionId,
        streamId,
        appId,
        windowId,
        tabId,
        tabName,
        streamType: targetStreamType,
      });

    const captureFreshFrame = async (): Promise<void> => {
      const normalizedBrowserSessionId = Array.isArray(browserSessionId)
        ? browserSessionId.find(Boolean)
        : browserSessionId;
      if (!normalizedBrowserSessionId) {
        return;
      }
      const isOsaSession =
        !!windowId &&
        typeof (this.browserService as { isOSASession?: unknown }).isOSASession === 'function' &&
        this.browserService.isOSASession(normalizedBrowserSessionId, agentId, windowId);
      if (isOsaSession && appId && windowId) {
        await desktopService.captureAppFrame({
          agentId,
          sessionId,
          streamId: windowId,
          appId,
          windowId,
          tabId,
          tabName,
          metadata: {
            ...(tabId ? { tabId } : {}),
            ...(tabName ? { tabName } : {}),
            captureSource: 'browser_tool_preview',
          },
        });
        return;
      }
      if (
        typeof (this.browserService as { captureBrowserLiveFrameNow?: unknown })
          .captureBrowserLiveFrameNow === 'function'
      ) {
        await this.browserService.captureBrowserLiveFrameNow(
          normalizedBrowserSessionId,
          agentId,
          windowId,
          this.id,
          tabId
        );
      } else {
        await this.browserService.captureExtensionLiveFrameNow(
          normalizedBrowserSessionId,
          agentId,
          windowId,
          this.id,
          tabId
        );
      }
    };

    const frameTimestampFromPath = (framePath: string): number | null => {
      const match = framePath.match(/(?:frame|fallback|view)-(\d+)(?:-|\.|$)/);
      if (!match) return null;
      const parsed = Number(match[1]);
      return Number.isFinite(parsed) ? parsed : null;
    };

    const resolveFrameTimestamp = (
      frame: { timestamp?: unknown; path?: unknown } | undefined
    ): number | null => {
      if (!frame) return null;
      if (typeof frame.timestamp === 'number' && Number.isFinite(frame.timestamp)) {
        return frame.timestamp;
      }
      if (typeof frame.path === 'string') {
        return frameTimestampFromPath(frame.path);
      }
      return null;
    };

    const freshResultFrameCandidate = this.resolveFallbackFramePaths(result, agentId, sessionId);
    const freshResultFrameTimestamp = freshResultFrameCandidate
      ? frameTimestampFromPath(freshResultFrameCandidate.framePath)
      : null;

    let frameResult =
      freshResultFrameCandidate &&
      typeof freshResultFrameTimestamp === 'number' &&
      freshResultFrameTimestamp >= actionStartTs
        ? {
            frame: {
              type: 'visual' as const,
              path: freshResultFrameCandidate.framePath,
              timestamp: freshResultFrameTimestamp,
            },
            stream: null,
            streamId: streamId ?? null,
          }
        : await fetchFrame();
    const frameTs = resolveFrameTimestamp(frameResult.frame as any);
    const frameLooksStale = typeof frameTs === 'number' ? frameTs < actionStartTs : true;
    const frameLooksBlank = await this.isEffectivelyBlankFramePath(
      frameResult.frame?.path,
      agentId,
      sessionId
    );

    if (!frameResult.frame?.path || frameLooksStale || frameLooksBlank) {
      await captureFreshFrame();
      await new Promise(resolve => setTimeout(resolve, 600));
      frameResult = await fetchFrame();
    }
    const recapturedTs = resolveFrameTimestamp(frameResult.frame as any);
    const recapturedStillStale =
      typeof recapturedTs === 'number' ? recapturedTs < actionStartTs : true;
    const recapturedStillBlank = await this.isEffectivelyBlankFramePath(
      frameResult.frame?.path,
      agentId,
      sessionId
    );
    if (!frameResult.frame?.path) {
      const publishedFallback = await this.publishFallbackFrameFromToolResult({
        result,
        args,
        context,
        browserSessionId,
        agentId,
        sessionId,
        streamId,
        windowId,
        appId,
        preferExistingFrame: false,
      });
      if (publishedFallback?.framePath) {
        frameResult = {
          frame: {
            type: 'visual',
            path: publishedFallback.framePath,
            timestamp: Date.now(),
          },
          stream: frameResult.stream ?? null,
          streamId: frameResult.streamId ?? streamId ?? null,
        };
      } else {
        await new Promise(resolve => setTimeout(resolve, 150));
        frameResult = await fetchFrame();
      }
    } else if (recapturedStillStale || recapturedStillBlank) {
      const publishedFallback = await this.publishFallbackFrameFromToolResult({
        result,
        args,
        context,
        browserSessionId,
        agentId,
        sessionId,
        streamId,
        windowId,
        appId,
        preferExistingFrame: false,
      });
      if (publishedFallback?.framePath) {
        frameResult = {
          frame: {
            type: 'visual',
            path: publishedFallback.framePath,
            timestamp: Date.now(),
          },
          stream: frameResult.stream ?? null,
          streamId: frameResult.streamId ?? streamId ?? null,
        };
      } else {
        await new Promise(resolve => setTimeout(resolve, 150));
        frameResult = await fetchFrame();
      }
    }
    const finalTs = resolveFrameTimestamp(frameResult.frame as any);
    const finalStillStale = typeof finalTs === 'number' ? finalTs < actionStartTs : true;
    const finalStillBlank = await this.isEffectivelyBlankFramePath(
      frameResult.frame?.path,
      agentId,
      sessionId
    );
    if (!frameResult.frame?.path || finalStillStale || finalStillBlank) {
      const content = Array.isArray(result.content) ? [...result.content] : [];
      content.push({
        type: 'text',
        text: finalStillBlank
          ? '⚠️ Browser frame was blank for this step; continuing without a preview frame.'
          : finalStillStale
          ? '⚠️ Browser frame did not update for this step; continuing with the latest available preview frame.'
          : '⚠️ Browser frame unavailable for this step; continuing without preview frame.',
      });
      return {
        ...result,
        content,
        _meta: {
          ...meta,
          ...(appId ? { appId } : {}),
          ...(windowId ? { windowId } : {}),
          ...(streamId ? { streamId } : {}),
          frameError: finalStillBlank
            ? 'blank_browser_frame'
            : finalStillStale
              ? 'stale_browser_frame'
              : 'missing_browser_frame',
        },
      };
    }

    const rawFramePath = frameResult.frame.path;
    const frameHostPath = this.resolveSessionAssetHostPath(rawFramePath, agentId, sessionId);
    const framePath = frameHostPath
      ? (this.toSessionAssetPathFromHostPath(frameHostPath, agentId, sessionId) ?? rawFramePath)
      : rawFramePath;
    const content = Array.isArray(result.content) ? [...result.content] : [];
    const alreadyIncluded = content.some(
      entry =>
        entry &&
        typeof entry === 'object' &&
        (entry as any).type === 'resource_link' &&
        (entry as any).uri === framePath
    );

    if (!alreadyIncluded) {
      content.push({
        type: 'resource_link',
        name: 'Browser frame',
        uri: framePath,
        description: 'Latest browser frame',
        _meta: {
          'x-type-subtype': 'image',
          sessionAssetUri: framePath,
          imageAssetUri: framePath,
          ...(frameHostPath ? { localPath: frameHostPath } : {}),
          appId,
          windowId,
          streamId,
        },
      });
    }

    if (frameHostPath) {
      content.push({
        type: 'text',
        text: `Proof imageAssetUri: ${framePath}\nLocal browser frame path: \`${frameHostPath}\`. Read this image file first for visual understanding before DOM/JS follow-up.`,
      });
    }

    return {
      ...result,
      content,
      _meta: {
        ...meta,
        ...(appId ? { appId } : {}),
        ...(windowId ? { windowId } : {}),
        ...(streamId ? { streamId } : {}),
        imageAssetUri: framePath,
        latestFramePath: framePath,
        ...(frameHostPath ? { latestFrameHostPath: frameHostPath } : {}),
      },
    };
  }
}
