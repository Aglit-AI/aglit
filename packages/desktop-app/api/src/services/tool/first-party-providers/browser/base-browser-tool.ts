import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';

import type { BrowserToolMetadata } from '../../../core/browser/browser-automation-service';
import { BrowserService } from '../../../core/browser/browser-automation-service';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import { deriveBrowserStreamId } from '../../../provider/support/tool-event-service';
import { ToolExecutionContext } from '../../tool-provider-types';
import { BaseTool } from '../base-tool';
import { buildDefaultToolReason } from '../../tool-reason';

type ToolContentArray = NonNullable<CallToolResult['content']>;
type ToolContentItem = ToolContentArray extends Array<infer T> ? T : never;

/**
 * Extract reason from tool args, checking both `reason` and `x_aglit_ai_tool_reason`
 */
export function extractReasonFromArgs(args: Record<string, unknown>, defaultReason = ''): string {
  const candidates = [args?.reason, args?.x_aglit_ai_tool_reason];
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
      'Browser ID is required. Run the navigate tool first to create a browser session.'
    );
  }

  protected getBrowserId(args?: Record<string, any>, context?: ToolExecutionContext): string {
    if (args && typeof args.browserId === 'string' && args.browserId.trim().length > 0) {
      return args.browserId.trim();
    }
    if (context && typeof context.browserId === 'string' && context.browserId.trim().length > 0) {
      return context.browserId.trim();
    }
    throw new Error(
      'Browser ID is required. Run the navigate tool first to create a browser session.'
    );
  }

  protected getSessionForAgent(
    agentId: string,
    browserId: string,
    context?: ToolExecutionContext,
    requestedSessionId?: string
  ) {
    const preferredSessionId = requestedSessionId ?? context?.sessionId;

    if (preferredSessionId) {
      const session = this.browserService.getSessionForAgent(
        agentId,
        preferredSessionId,
        browserId
      );
      if (session) {
        return session;
      }
      console.warn(
        `⚠️ [BaseBrowserTool] Preferred session "${preferredSessionId}" not found for agent ${agentId} (${browserId}); falling back to latest active session.`
      );
    }

    return this.browserService.getSessionForAgent(agentId, undefined, browserId);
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
  protected isOSASession(agentId: string, sessionId: string, browserId?: string): boolean {
    return this.browserService.isOSASession(sessionId, agentId, browserId);
  }

  /**
   * Check if the OSA browser provider has a session for this agent.
   * This is useful when we need to check if there's an active OSA session even
   * without knowing the exact session ID.
   */
  protected hasOSASession(
    agentId: string,
    browserId: string,
    context?: ToolExecutionContext
  ): boolean {
    const sessionId = context?.sessionId;
    if (!sessionId) {
      return false;
    }
    return this.browserService.isOSASession(sessionId, agentId, browserId);
  }

  protected resolveSession(
    args: Record<string, any>,
    context?: ToolExecutionContext,
    options: { required?: boolean } = {}
  ): {
    agentId: string;
    browserId: string;
    session?: ReturnType<BrowserService['getSessionForAgent']>;
  } {
    const { required = true } = options;
    const agentId = this.resolveAgentId(args, context);
    const browserId = this.getBrowserId(args, context);
    let session = this.getSessionForAgent(agentId, browserId, context);

    // Recovery: if we have a window-scoped browserId but no session, try resolving by windowId
    if (!session) {
      const mappedSessionId = this.browserService.resolveSessionIdForAgent(
        agentId,
        undefined,
        browserId
      );
      if (mappedSessionId) {
        const recovered = this.browserService.getSessionForAgent(
          agentId,
          mappedSessionId,
          browserId
        );
        if (recovered) {
          session = recovered;
        }
      }
    }

    // Fallback: try any active session for the agent (browserId-agnostic) if preferred not found
    if (!session) {
      session = this.browserService.getSessionForAgent(agentId);
    }

    if (required && !session) {
      const contextSessionId = context?.sessionId;

      // For desktop/OSA sessions, allow a window-scoped browserId to proceed even if Playwright
      // session objects are not present (desktop automation is tracked separately).
      if (
        contextSessionId &&
        this.browserService.isOSASession(contextSessionId, agentId, browserId)
      ) {
        return { agentId, browserId, session: undefined };
      }

      const message = contextSessionId
        ? `Browser session not found: ${contextSessionId} (browserId: ${browserId}).`
        : `No active browser session found for this agent. Run the navigate tool first to create a session.`;
      throw new Error(message);
    }
    return { agentId, browserId: session?.browserId ?? browserId, session };
  }

  protected buildBrowserActionSummary(params: {
    actionLabel: string;
    browserId: string;
    metadata?: BrowserToolMetadata | null;
    url?: string;
    title?: string;
    metadataPreview?: string;
    detailLines?: string[];
    reasonText?: string | null;
  }): { message: string; resources: BrowserResourceSummary } {
    const { actionLabel, browserId, metadata, url, title, detailLines, reasonText } = params;
    const resources = this.collectResourceSummary(metadata);

    const lines: string[] = [
      `**Browser Action: ${actionLabel}**`,
      `• URL: ${url ?? metadata?.url ?? 'Unknown'}`,
      `• Title: ${title ?? metadata?.title ?? 'Untitled'}`,
      `• Browser: ${browserId}`,
    ];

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

    await this.annotateBrowserAction(resultWithCapture, runResult.sessionId, args, context);

    return this.stripScreenshotMetadata(resultWithCapture);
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
    const shouldCapture =
      !runResult.skipAutomaticCapture && hasSession && !runResult.result.isError;

    if (!shouldCapture) {
      return entriesMap.size > 0
        ? { entries: Array.from(entriesMap.values()) }
        : runResult.captureData;
    }

    const sessionIds = Array.isArray(sessionIdentifier) ? sessionIdentifier : [sessionIdentifier];
    const captureUrls = Array.isArray(runResult.captureUrl)
      ? runResult.captureUrl
      : sessionIds.map(() => runResult.captureUrl ?? args?.url);

    // Extract agentId and browserId from args or result metadata
    const agentId = args?.agentId || (runResult.result._meta as any)?.agentId;
    const browserId = args?.browserId || (runResult.result._meta as any)?.browserId;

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
          browserId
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
        _meta: this.removeScreenshotPaths(result._meta as Record<string, unknown>, false),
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
          ...updatedResult._meta,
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

  private async annotateBrowserAction(
    result: CallToolResult,
    sessionIdentifier: string | string[] | undefined,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<void> {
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

      if (!sessionId || !agentId || !actionType) {
        return;
      }

      const browserId =
        (result._meta && typeof (result._meta as any).browserId === 'string'
          ? ((result._meta as any).browserId as string)
          : undefined) ??
        (typeof args?.browserId === 'string' ? args.browserId : undefined) ??
        (typeof (context as any)?.browserId === 'string'
          ? ((context as any).browserId as string)
          : undefined);

      if (!browserId) {
        console.warn('⚠️ [BaseBrowserTool] Skipping stream annotation due to missing browserId');
        return;
      }

      const activeSession = browserSessionId
        ? this.browserService.getSessionForAgent(agentId, browserSessionId, browserId)
        : undefined;
      const hasDesktopSession =
        !activeSession &&
        typeof browserSessionId === 'string' &&
        this.browserService.isOSASession(browserSessionId, agentId, browserId);

      if (!activeSession && !hasDesktopSession) {
        console.warn(
          `⚠️ [BaseBrowserTool] Skipping stream annotation; no active session for browserId "${browserId}"`
        );
        return;
      }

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
          browserId,
          toolReason,
          toolDisplayName: context?.toolDisplayName,
          toolId: context?.toolId || this.id,
        },
      };

      // Use chatSessionId for stream operations to stay consistent with OSA stream persistence
      const chatSessionId = context?.sessionId;
      const effectiveSessionId = chatSessionId || sessionId;
      if (!effectiveSessionId) {
        console.warn('⚠️ [BaseBrowserTool] Skipping stream annotation due to missing session id');
        return;
      }

      const streamId = deriveBrowserStreamId(effectiveSessionId, {
        browserId,
        metadata: annotatedResult._meta as Record<string, unknown>,
      });

      // Persist streamId on metadata so frontends can pick the correct stream without fallback
      if (!annotatedResult.metadata || typeof annotatedResult.metadata !== 'object') {
        annotatedResult.metadata = {};
      }
      (annotatedResult.metadata as Record<string, unknown>).streamId = streamId;
      (annotatedResult._meta as Record<string, unknown>).streamId = streamId;

      const streamControllerService = container.resolve(LiveStreamControllerService);
      await streamControllerService.annotateStreamAction({
        agentId,
        sessionId: effectiveSessionId,
        streamId,
        streamType: 'browser',
        toolResult: annotatedResult,
      });
    } catch (error) {
      console.warn('⚠️ [BaseBrowserTool] Failed to annotate browser action:', error);
    }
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
      this.normalizeToolReason(args?.x_aglit_ai_tool_reason),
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
}
