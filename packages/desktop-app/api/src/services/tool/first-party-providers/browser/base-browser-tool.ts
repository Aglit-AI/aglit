import { existsSync } from 'node:fs';
import * as path from 'node:path';

import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';

import type { BrowserToolMetadata } from '../../../core/browser/browser-automation-service';
import { BrowserService } from '../../../core/browser/browser-automation-service';
import { DesktopService } from '../../../core/desktop-automation-service';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import { getWindowById } from '../../../core/window/window-management-service';
import { ToolExecutionContext } from '../../tool-provider-types';
import { BaseTool } from '../base-tool';
import { buildDefaultToolReason } from '../../tool-reason';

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
  return normalized.startsWith('electron-automation:') || normalized.startsWith('aglit-self:');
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
    if (args && typeof args.windowId === 'string' && args.windowId.trim().length > 0) {
      return args.windowId.trim();
    }
    // Coerce number to string
    if (args && typeof args.windowId === 'number') {
      return String(args.windowId);
    }
    // Allow tabId to stand in for windowId (Chrome extension / legacy window abstraction)
    const tabId = this.getTabId(args);
    if (typeof tabId === 'number') {
      return String(tabId);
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
    throw new Error(
      'Browser ID is required. Run p1_browser with action "navigate" to create a browser session.'
    );
  }

  protected getTabId(args?: Record<string, any>): number | undefined {
    if (!args) {
      return undefined;
    }
    const raw = args.tabId;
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
    const agentId = args?.agentId ?? context?.agentId;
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
      const hasExplicitTabArg = this.getTabId(args) !== undefined;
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

    // Start browser stream BEFORE annotation so the stream exists when we try to annotate
    await this.ensureBrowserStreamStarted(resultWithCapture, args, context);

    const annotatedResult = await this.annotateBrowserAction(
      resultWithCapture,
      runResult.sessionId,
      args,
      context
    );

    const resultWithFrame = await this.attachLatestFramePreview(
      annotatedResult,
      args,
      context,
      runResult.sessionId
    );

    return this.stripScreenshotMetadata(resultWithFrame);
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
    const isExtensionSession =
      !!agentId &&
      sessionIds.some(id => id && this.browserService.isExtensionSession(id, agentId, windowId));
    const shouldCapture =
      hasSession &&
      !runResult.result.isError &&
      (!runResult.skipAutomaticCapture || isExtensionSession);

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
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<void> {
    try {
      const agentId = (args?.agentId as string | undefined) ?? context?.agentId;
      const sessionId = context?.sessionId;

      if (!agentId || !sessionId) {
        return;
      }

      // Get appId and windowId from result _meta only (not metadata)
      const meta = result._meta as Record<string, unknown> | undefined;
      let appId = meta && typeof meta.appId === 'string' ? meta.appId : undefined;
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

      if (!windowId) {
        console.log(`[BaseBrowserTool] Cannot start stream - missing windowId`);
        return;
      }
      if (isElectronAutomationWindowId(windowId)) {
        // Logical CDP targets (electron-automation:*) are not OS window IDs and cannot
        // produce desktop app streams directly.
        return;
      }

      if (this.browserService.isExtensionSession(sessionId, agentId)) {
        return;
      }

      // If appId is missing but we have windowId, look it up from window management service
      if (!appId) {
        try {
          const windowInfo = await getWindowById(windowId);
          if (windowInfo?.appId) {
            appId = windowInfo.appId;
            console.log(`[BaseBrowserTool] Looked up appId from windowId: ${windowId} -> ${appId}`);
          }
        } catch (lookupError) {
          console.warn(
            `[BaseBrowserTool] Failed to look up appId for windowId ${windowId}:`,
            lookupError
          );
        }
      }

      if (!appId) {
        console.log(
          `[BaseBrowserTool] Cannot start stream - missing appId and could not look it up from windowId (${windowId})`
        );
        return;
      }

      const streamId = windowId;

      console.log(`[BaseBrowserTool] Ensuring browser stream started:`, {
        agentId,
        sessionId,
        appId,
        windowId,
        streamId,
      });

      // Start the stream via DesktopService
      const desktopService = container.resolve(DesktopService);
      await desktopService.ensureDesktopStreamStarted({
        agentId,
        sessionId,
        streamId,
        streamType: 'app',
        label: appId,
        // Browser sessions can sit on long waits (generation/download polling) and should
        // not be auto-stopped by short inactivity timers.
        alwaysOn: true,
        captureTarget: {
          type: 'app',
          appId,
          windowId,
        },
      });

      console.log(`[BaseBrowserTool] Browser stream started: ${streamId}`);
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

      if (!windowId) {
        console.warn(
          '[BaseBrowserTool] Skipping stream annotation due to missing windowId in result._meta'
        );
        return result;
      }
      if (isElectronAutomationWindowId(windowId)) {
        return result;
      }

      // Note: We no longer gate on activeSession/hasDesktopSession - always annotate
      // The session check was too strict and prevented valid stream annotations
      // when the browser session wasn't yet registered in browserService

      const baseMeta = (result._meta as Record<string, unknown> | undefined) ?? {};

      // Use existing toolReason if tool already set one, otherwise resolve it
      const existingToolReason = (baseMeta as any).toolReason;
      const toolReason =
        existingToolReason || this.resolveToolReason(actionType, args, { ...args, ...baseMeta });

      const annotatedResult: CallToolResult = {
        ...result,
        metadata: this.attachToolReasonToMetadata(result.metadata, toolReason),
        _meta: {
          ...baseMeta,
          action: actionType,
          windowId,
          toolReason,
          displayName: context?.displayName,
          toolId: context?.toolId || this.id,
        },
      };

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
      const normalizedExtensionWindowId = isExtensionSession
        ? windowId.replace(/^browser-tab:/i, '').trim()
        : windowId;
      const extensionStreamWindowId = isExtensionSession
        ? this.browserService.resolveExtensionStreamWindowId(sessionId, normalizedExtensionWindowId)
        : undefined;
      const metadataWindowId = extensionStreamWindowId ?? normalizedExtensionWindowId;

      // If appId is missing but we have windowId, look it up from window management service
      if (!appId && windowId && !isExtensionSession) {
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

      if (!appId) {
        console.warn(
          '[BaseBrowserTool] Skipping stream annotation - no appId in result metadata and could not look up from windowId'
        );
        return annotatedResult;
      }

      const streamId = isExtensionSession
        ? extensionStreamWindowId
          ? this.browserService.getExtensionStreamId(extensionStreamWindowId)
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
      (annotatedResult.metadata as Record<string, unknown>).windowId = metadataWindowId;
      if (streamId) {
        (annotatedResult.metadata as Record<string, unknown>).streamId = streamId;
      }
      (annotatedResult._meta as Record<string, unknown>).appId = appId;
      (annotatedResult._meta as Record<string, unknown>).windowId = metadataWindowId;
      if (streamId) {
        (annotatedResult._meta as Record<string, unknown>).streamId = streamId;
      }

      if (isExtensionSession && !extensionStreamWindowId) {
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
        streamType: 'browser',
        toolResult: annotatedResult,
      });

      return annotatedResult;
    } catch (error) {
      console.warn('[BaseBrowserTool] Failed to annotate browser action:', error);
    }
    return result;
  }

  private normalizeToolReason(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private resolveToolReason(
    actionType: string,
    args: Record<string, any>,
    meta: Record<string, unknown>
  ): string {
    const candidates: Array<string | null> = [
      this.normalizeToolReason((meta as any).toolReason),
      this.normalizeToolReason((meta as any).reason),
      this.normalizeToolReason(args?.reason),
      this.normalizeToolReason(args?.reason),
    ];
    for (const candidate of candidates) {
      if (candidate) {
        return candidate;
      }
    }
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

  private resolveSessionAssetHostPath(candidate: unknown): string | null {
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

    // Convert /session-assets/{agentId}/{sessionId}/{...} to local session file path.
    const match = trimmed.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
    if (!match) {
      return null;
    }
    const userDataPath =
      typeof process.env.AGLIT_USER_DATA_PATH === 'string'
        ? process.env.AGLIT_USER_DATA_PATH.trim()
        : '';
    if (!userDataPath) {
      return null;
    }

    const encodedAgentId = match[1];
    const encodedSessionId = match[2];
    const encodedRest = match[3];
    const decode = (value: string): string => {
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    };
    const agentId = decode(encodedAgentId);
    const sessionId = decode(encodedSessionId);
    const rest = encodedRest
      .split('/')
      .filter(Boolean)
      .map(segment => decode(segment));
    const resolved = path.join(userDataPath, 'agents', agentId, 'sessions', sessionId, ...rest);
    return existsSync(resolved) ? resolved : null;
  }

  private async attachLatestFramePreview(
    result: CallToolResult,
    args: Record<string, any>,
    context?: ToolExecutionContext,
    browserSessionId?: string | string[]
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
    const rawWindowId = meta.windowId ?? args?.windowId ?? args?.tabId;
    const windowId =
      typeof rawWindowId === 'string'
        ? rawWindowId
        : typeof rawWindowId === 'number'
          ? String(rawWindowId)
          : undefined;
    const appId = typeof meta.appId === 'string' ? meta.appId : undefined;
    const streamId = typeof meta.streamId === 'string' ? meta.streamId : undefined;

    const streamControllerService = container.resolve(LiveStreamControllerService);
    const desktopService = container.resolve(DesktopService);
    const actionStartTs = Date.now();

    const fetchFrame = async () =>
      streamControllerService.getLatestVisualFrameForIdentity({
        agentId,
        sessionId,
        streamId,
        appId,
        windowId,
        streamType: 'browser',
      });

    const captureFreshFrame = async (): Promise<void> => {
      const normalizedBrowserSessionId = Array.isArray(browserSessionId)
        ? browserSessionId.find(Boolean)
        : browserSessionId;
      if (!normalizedBrowserSessionId) {
        return;
      }

      const isExtensionSession = this.browserService.isExtensionSession(
        normalizedBrowserSessionId,
        agentId,
        windowId
      );
      if (isExtensionSession) {
        await this.browserService.captureExtensionLiveFrameNow(
          normalizedBrowserSessionId,
          agentId,
          windowId,
          this.id
        );
      } else if (appId && windowId) {
        await desktopService.captureAppFrame({
          agentId,
          sessionId,
          streamId: windowId,
          appId,
          windowId,
        });
      }
    };

    const frameTimestampFromPath = (framePath: string): number | null => {
      const match = framePath.match(/frame-(\d+)-/);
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

    let frameResult = await fetchFrame();
    const frameTs = resolveFrameTimestamp(frameResult.frame as any);
    const frameLooksStale = typeof frameTs === 'number' && frameTs + 1000 < actionStartTs;

    if (!frameResult.frame?.path || frameLooksStale) {
      await captureFreshFrame();
      await new Promise(resolve => setTimeout(resolve, 600));
      frameResult = await fetchFrame();
    }
    if (!frameResult.frame?.path) {
      const content = Array.isArray(result.content) ? [...result.content] : [];
      content.push({
        type: 'text',
        text: '⚠️ Browser frame unavailable for this step; continuing without preview frame.',
      });
      return {
        ...result,
        content,
        _meta: {
          ...meta,
          frameError: 'missing_browser_frame',
        },
      };
    }

    const framePath = frameResult.frame.path;
    const frameHostPath = this.resolveSessionAssetHostPath(framePath);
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
        text: `Local browser frame path: \`${frameHostPath}\`. Read this image file first for visual understanding before DOM/JS follow-up.`,
      });
    }

    return {
      ...result,
      content,
      _meta: {
        ...meta,
        latestFramePath: framePath,
        ...(frameHostPath ? { latestFrameHostPath: frameHostPath } : {}),
      },
    };
  }
}
