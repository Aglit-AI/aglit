import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { ToolExecutionContext } from '../../tool-provider-types';
import { BaseTool } from '../base-tool';
import { BrowserService } from '../../../core/browser-service';
import type { BrowserToolMetadata } from '../../../core/browser-service';

const SYNC_SCREENSHOT_TIMEOUT_MS = 3500;
const SCREENSHOT_TIMEOUT_TOKEN = Symbol('browser-screenshot-timeout');

type ToolContentArray = NonNullable<CallToolResult['content']>;
type ToolContentItem = ToolContentArray extends Array<infer T> ? T : never;
type ResourceLinkContent = Extract<ToolContentItem, { type: 'resource_link' }>;

interface BrowserResourceEntry {
  displayPath: string;
  sharedPath?: string;
  hostPath?: string;
}

interface BrowserResourceSummary {
  capture?: BrowserResourceEntry;
  screenshot?: BrowserResourceEntry;
  pageMetadata?: BrowserResourceEntry;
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
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed.length > 0 ? trimmed : 'default';
  }

  protected getBrowserId(args?: Record<string, any>, context?: ToolExecutionContext): string {
    if (args && typeof args.browserId === 'string' && args.browserId.trim().length > 0) {
      return args.browserId.trim();
    }
    if (context && typeof context.browserId === 'string' && context.browserId.trim().length > 0) {
      return context.browserId.trim();
    }
    return 'default';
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

  protected resolveSession(
    args: Record<string, any>,
    context?: ToolExecutionContext,
    options: { required?: boolean } = {}
  ): { agentId: string; browserId: string; session?: ReturnType<BrowserService['getSessionForAgent']> } {
    const { required = true } = options;
    const agentId = this.resolveAgentId(args, context);
    const browserId = this.getBrowserId(args, context);
    const session = this.getSessionForAgent(agentId, browserId, context);
    if (required && !session) {
      const contextSessionId = context?.sessionId;
      const message = contextSessionId
        ? `Browser session not found: ${contextSessionId} (browserId: ${browserId}).`
        : `No active browser session found for this agent with browserId "${browserId}". Run the navigate tool first.`;
      throw new Error(message);
    }
    return { agentId, browserId, session };
  }

  protected buildBrowserActionSummary(params: {
    actionLabel: string;
    browserId: string;
    metadata?: BrowserToolMetadata | null;
    url?: string;
    title?: string;
    metadataPreview?: string;
    detailLines?: string[];
  }): { message: string; resources: BrowserResourceSummary } {
    const { actionLabel, browserId, metadata, url, title, metadataPreview, detailLines } = params;
    const resources = this.collectResourceSummary(metadata);

    const lines: string[] = [
      `**Browser Action: ${actionLabel}**`,
      `• URL: ${url ?? metadata?.url ?? 'Unknown'}`,
      `• Title: ${title ?? metadata?.title ?? 'Untitled'}`,
      `• Browser: ${browserId}`,
    ];

    if (Array.isArray(detailLines) && detailLines.length > 0) {
      for (const detail of detailLines) {
        if (detail && detail.trim().length > 0) {
          lines.push(`• ${detail.trim()}`);
        }
      }
    }

    const describe = (label: string, entry?: BrowserResourceEntry) => {
      if (!entry) {
        return;
      }
      lines.push(`• ${label}: \`${entry.displayPath}\``);
    };

    describe('Capture folder', resources.capture);
    describe('Screenshot', resources.screenshot);
    describe('Page snapshot', resources.pageMetadata);
    describe('Console logs', resources.consoleLogs);
    describe('User actions', resources.userActions);
    describe('Network requests', resources.networkRequests);
    describe('Trace ZIP', resources.trace);

    lines.push('');

    const preview = metadataPreview?.trim();
    if (preview && preview.length > 0) {
      const MAX_PREVIEW = 2000;
      const truncatedPreview =
        preview.length > MAX_PREVIEW
          ? `${preview.slice(0, MAX_PREVIEW)}\n… (truncated ${(
              preview.length - MAX_PREVIEW
            ).toLocaleString()} characters)`
          : preview;
      lines.push('**HTML Preview**', '```html', truncatedPreview, '```');
    } else {
      lines.push('_No HTML preview available._');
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

    const sessionHost = (sessionPaths.hostPaths ?? {}) as Record<string, string | undefined>;
    const capturePaths = meta.paths?.capture;
    const captureHost = (capturePaths?.hostPaths ?? {}) as Record<string, string | undefined>;

    const summary: BrowserResourceSummary = {};

    const assign = (
      key: keyof BrowserResourceSummary,
      entry: BrowserResourceEntry | undefined
    ) => {
      if (entry) {
        summary[key] = entry;
      }
    };

    assign(
      'capture',
      this.resolveResourcePath(
        captureHost?.capturePath,
        capturePaths?.capturePath,
        meta.capturePath,
        sessionHost?.sessionPath,
        sessionPaths.sessionPath
      )
    );
    assign(
      'screenshot',
      this.resolveResourcePath(
        captureHost?.screenshotPath,
        capturePaths?.screenshotPath,
        meta.screenshotPath,
        sessionHost?.screenshotPath,
        sessionPaths.screenshotPath
      )
    );
    assign(
      'pageMetadata',
      this.resolveResourcePath(
        captureHost?.pageMetadataPath,
        capturePaths?.pageMetadataPath,
        sessionHost?.pageMetadataPath,
        sessionPaths.pageMetadataPath
      )
    );
    assign(
      'consoleLogs',
      this.resolveResourcePath(
        captureHost?.consoleLogsPath,
        capturePaths?.consoleLogsPath,
        meta.consoleLogsPath,
        sessionHost?.consoleLogsPath,
        sessionPaths.consoleLogsPath
      )
    );
    assign(
      'userActions',
      this.resolveResourcePath(
        sessionHost?.userActionsPath,
        sessionPaths.userActionsPath
      )
    );
    assign(
      'networkRequests',
      this.resolveResourcePath(
        captureHost?.networkRequestsPath,
        capturePaths?.networkRequestsPath,
        meta.networkRequestsPath,
        sessionHost?.networkRequestsPath,
        sessionPaths.networkRequestsPath
      )
    );
    assign(
      'trace',
      this.resolveResourcePath(
        captureHost?.traceZipPath,
        capturePaths?.traceZipPath,
        meta.traceZipPath
      )
    );

    return summary;
  }

  private resolveResourcePath(
    ...candidates: (string | null | undefined)[]
  ): BrowserResourceEntry | undefined {
    const hostPath = candidates.find(
      candidate => typeof candidate === 'string' && candidate.trim().length > 0
    );
    if (!hostPath) {
      return undefined;
    }

    const sharedPath = this.browserService.toSharedPath(hostPath) ?? undefined;
    const displayPath = sharedPath ?? hostPath;

    return {
      displayPath,
      sharedPath,
      hostPath,
    };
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

    return this.attachCaptureData(
      runResult.result,
      captureData,
      originalContent,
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

    const browserId = this.getBrowserId(args, context);
    const sessionIds = Array.isArray(sessionIdentifier)
      ? sessionIdentifier.filter(Boolean)
      : sessionIdentifier
        ? [sessionIdentifier]
        : [];

    if (sessionIds.length === 0) {
      return;
    }

    await Promise.all(
      sessionIds.map(async sessionId => {
        try {
          await this.browserService.ensureDeveloperConsoleVisible(sessionId, {
            agentId,
            force: true,
            waitMs: 300,
          });
        } catch (error) {
          console.warn(
            `⚠️ [BaseBrowserTool] Failed to open developer console for session ${sessionId}:`,
            error
          );
        }

        if (typeof context?.streamUpdate === 'function') {
          try {
            context.streamUpdate('browser_console_stream_enable', {
              sessionId,
              streamId: `${sessionId}:browser_console`,
              toolName: 'Browser Console',
              includeHistory: true,
              metadata: {
                requestedBy: this.id,
                requestedAt: new Date().toISOString(),
                agentId,
                browserId,
              },
            });
          } catch (error) {
            console.warn(
              `⚠️ [BaseBrowserTool] Failed to request console stream for session ${sessionId}:`,
              error
            );
          }
        }
      })
    );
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

    for (let index = 0; index < sessionIds.length; index++) {
      const id = sessionIds[index];
      if (!id) {
        continue;
      }

      const entry = entriesMap.get(id) ?? { sessionId: id };
      const captureUrl = captureUrls[index];

      // Capture a lightweight screenshot synchronously so the response can include an image immediately.
      if (!entry.capturePath) {
        try {
          const screenshotPromise = this.browserService.captureScreenshot(id);
          const screenshotResult = await Promise.race([
            screenshotPromise,
            new Promise<symbol>(resolve =>
              setTimeout(() => resolve(SCREENSHOT_TIMEOUT_TOKEN), SYNC_SCREENSHOT_TIMEOUT_MS)
            ),
          ]);

          if (screenshotResult === SCREENSHOT_TIMEOUT_TOKEN) {
            entry.captureError = entry.captureError ?? 'Screenshot capture timed out.';
            void screenshotPromise.catch(() => undefined);
          } else {
            const screenshotPath = screenshotResult as string | null;
            if (screenshotPath) {
              entry.capturePath = path.dirname(screenshotPath);
              entry.captureError = undefined;
            }
          }
        } catch (error) {
          entry.captureError = error instanceof Error ? error.message : String(error);
        }
      }

      // Kick off full capture + trace snapshot in the background to avoid blocking tool completion.
      try {
        this.browserService.triggerBackgroundCapture(id, captureUrl, this.constructor.name);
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

  private async attachCaptureData(
    result: CallToolResult,
    captureData: BrowserToolCaptureData | undefined,
    originalContent: ToolContentItem[],
    sessionIdentifier?: string | string[]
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

    const metaFlags = (updatedResult._meta as Record<string, unknown>) || {};
    const includeScreenshot = metaFlags.suppressScreenshot !== true;

    let screenshotContent: ResourceLinkContent | null = null;

    if (includeScreenshot) {
      const capturedLinks = await this.buildScreenshotContents(captureData);
      if (capturedLinks.length > 0) {
        screenshotContent = capturedLinks[0];
      } else {
        screenshotContent = await this.loadScreenshotFromMetadata(updatedResult);
        if (!screenshotContent) {
          screenshotContent = await this.captureFreshScreenshot(sessionIdentifier);
        }
      }
    }

    const finalContent: ToolContentItem[] = originalContent.length > 0 ? [...originalContent] : [];

    if (screenshotContent) {
      const screenshotItem = screenshotContent;
      const hasEquivalentScreenshot = finalContent.some(item => {
        if (!item || typeof item !== 'object' || item.type !== 'resource_link') {
          return false;
        }
        const existingLink = item as ResourceLinkContent;
        const existingMeta = existingLink._meta as Record<string, unknown> | undefined;
        const candidateMeta = screenshotItem._meta as Record<string, unknown> | undefined;
        const existingHost =
          (existingMeta?.hostScreenshotPath as string) ??
          (typeof existingMeta?.screenshotPath === 'string'
            ? (existingMeta.screenshotPath as string)
            : null);
        const candidateHost =
          (candidateMeta?.hostScreenshotPath as string) ??
          (typeof candidateMeta?.screenshotPath === 'string'
            ? (candidateMeta.screenshotPath as string)
            : null);
        if (existingHost && candidateHost && existingHost === candidateHost) {
          return true;
        }
        return existingLink.uri === screenshotItem.uri;
      });

      if (!hasEquivalentScreenshot) {
        finalContent.push(screenshotItem);
      }
    }

    if (finalContent.length === 0) {
      return updatedResult;
    }

    return {
      ...updatedResult,
      content: finalContent,
    };
  }

  private normalizeSessionIdentifiers(sessionIdentifier?: string | string[] | null): string[] {
    if (!sessionIdentifier) {
      return [];
    }

    if (Array.isArray(sessionIdentifier)) {
      return sessionIdentifier.filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0
      );
    }

    if (typeof sessionIdentifier === 'string' && sessionIdentifier.trim().length > 0) {
      return [sessionIdentifier];
    }

    return [];
  }

  private async captureFreshScreenshot(
    sessionIdentifier?: string | string[] | null
  ): Promise<ResourceLinkContent | null> {
    const sessionIds = this.normalizeSessionIdentifiers(sessionIdentifier);
    for (const sessionId of sessionIds) {
      try {
        const screenshotPath = await this.browserService.captureScreenshot(sessionId);
        if (!screenshotPath) {
          continue;
        }
        const content = await this.buildScreenshotContentFromPath(screenshotPath, sessionId);
        if (content) {
          return content;
        }
      } catch (error) {
        console.warn('⚠️ [BaseBrowserTool] Failed to capture fresh screenshot:', error);
      }
    }
    return null;
  }

  private async loadScreenshotFromMetadata(
    result: CallToolResult
  ): Promise<ResourceLinkContent | null> {
    const candidates = this.collectScreenshotCandidatePaths(result);
    if (candidates.length === 0) {
      return null;
    }

    const sessionId = this.resolveSessionId(result);

    for (const candidate of candidates) {
      const content = await this.buildScreenshotContentFromPath(candidate, sessionId);
      if (content) {
        return content;
      }
    }

    return null;
  }

  private collectScreenshotCandidatePaths(result: CallToolResult): string[] {
    const candidates = new Set<string>();
    const metadata = (result.metadata as any) || {};
    const metaPaths = (metadata.paths as any) || {};
    const metaCapture = (metadata.capture as any) || {};

    this.addScreenshotCandidate(candidates, metadata.screenshotPath);
    this.addScreenshotCandidate(candidates, metaPaths.screenshotPath);
    this.addScreenshotCandidate(candidates, metaPaths.session?.screenshotPath);
    this.addScreenshotCandidate(candidates, metaPaths.session?.sessionPath, true);
    this.addScreenshotCandidate(candidates, metaCapture.capturePath, true);
    if (Array.isArray(metaCapture.entries)) {
      for (const entry of metaCapture.entries) {
        this.addScreenshotCandidate(candidates, entry?.capturePath, true);
      }
    }

    const meta = (result._meta as any) || {};
    const metaPaths2 = (meta.paths as any) || {};
    const metaCapture2 = (meta.capture as any) || {};

    this.addScreenshotCandidate(candidates, meta.screenshotPath);
    this.addScreenshotCandidate(candidates, metaPaths2.screenshotPath);
    this.addScreenshotCandidate(candidates, metaPaths2.session?.screenshotPath);
    this.addScreenshotCandidate(candidates, metaPaths2.session?.sessionPath, true);
    this.addScreenshotCandidate(candidates, metaCapture2.capturePath, true);
    if (Array.isArray(metaCapture2.entries)) {
      for (const entry of metaCapture2.entries) {
        this.addScreenshotCandidate(candidates, entry?.capturePath, true);
      }
    }

    return Array.from(candidates);
  }

  private addScreenshotCandidate(
    candidates: Set<string>,
    value: unknown,
    treatAsDirectory = false
  ): void {
    if (typeof value !== 'string') {
      return;
    }

    const trimmed = value.trim();
    if (!trimmed) {
      return;
    }

    const normalized = trimmed.replace(/\\/g, '/');
    candidates.add(normalized);

    if (treatAsDirectory || !/\.(png|jpe?g|webp)$/i.test(normalized)) {
      candidates.add(path.join(normalized, 'screenshot.png'));
    }
  }

  private async buildScreenshotContentFromPath(
    candidatePath: string,
    sessionId?: string
  ): Promise<ResourceLinkContent | null> {
    const hostPath = this.resolveScreenshotCandidatePath(candidatePath);
    if (!hostPath) {
      return null;
    }

    try {
      const stats = await fs.promises.stat(hostPath);
      if (!stats.isFile()) {
        return null;
      }
      await fs.promises.access(hostPath, fs.constants.R_OK);
    } catch {
      return null;
    }

    const fileUrl = pathToFileURL(hostPath).toString();
    const sessionAssetUri = this.browserService.toSessionAssetUri(hostPath);
    const sharedPath = this.browserService.toSharedPath(hostPath);
    const label = sharedPath ?? path.basename(hostPath);

    return {
      type: 'resource_link',
      name: 'Screenshot',
      uri: sessionAssetUri ?? fileUrl,
      mimeType: 'image/png',
      description: label,
      _meta: {
        sessionId,
        screenshotPath: sharedPath ?? hostPath,
        hostScreenshotPath: hostPath,
        source: 'browser_auto_capture',
        'x-type': 'image',
        'x-type-subtype': 'image',
      },
    } as ResourceLinkContent;
  }

  private resolveScreenshotCandidatePath(candidatePath: string): string | null {
    if (typeof candidatePath !== 'string') {
      return null;
    }

    const trimmed = candidatePath.trim();
    if (!trimmed) {
      return null;
    }

    if (trimmed.startsWith('file://')) {
      try {
        return fileURLToPath(trimmed);
      } catch {
        return null;
      }
    }

    if (trimmed === '~') {
      return os.homedir();
    }

    if (/^~[\\/]/.test(trimmed)) {
      return path.join(os.homedir(), trimmed.slice(2));
    }

    return trimmed;
  }

  private resolveSessionId(result: CallToolResult): string | undefined {
    const meta = (result._meta as any) || {};
    if (typeof meta.sessionId === 'string') {
      return meta.sessionId;
    }
    const metadata = (result.metadata as any) || {};
    if (typeof metadata.sessionId === 'string') {
      return metadata.sessionId;
    }
    return undefined;
  }

  private formatCaptureMeta(captureData: BrowserToolCaptureData) {
    const formattedEntries = captureData.entries.map(entry => {
      const sharedCapture =
        this.browserService.toSharedPath(entry.capturePath) ?? entry.capturePath;
      const sharedTrace =
        this.browserService.toSharedPath(entry.traceSnapshotPath ?? undefined) ??
        entry.traceSnapshotPath ??
        null;

      const hostPaths =
        entry.capturePath || entry.traceSnapshotPath
          ? {
              capturePath: entry.capturePath,
              traceSnapshotPath: entry.traceSnapshotPath ?? undefined,
            }
          : undefined;

      return {
        sessionId: entry.sessionId,
        capturePath: sharedCapture,
        traceSnapshotPath: sharedTrace,
        captureError: entry.captureError,
        traceError: entry.traceError,
        hostPaths,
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
      if (entry.hostPaths?.capturePath) {
        captureMeta.hostCapturePath = entry.hostPaths.capturePath;
      }
      if (entry.hostPaths?.traceSnapshotPath) {
        captureMeta.hostTraceSnapshotPath = entry.hostPaths.traceSnapshotPath;
      }
    }

    return captureMeta;
  }

  private async buildScreenshotContents(
    captureData?: BrowserToolCaptureData
  ): Promise<ResourceLinkContent[]> {
    if (!captureData || captureData.entries.length === 0) {
      return [];
    }

    const seenPaths = new Set<string>();
    const contents: ResourceLinkContent[] = [];

    for (const entry of captureData.entries) {
      if (!entry.capturePath) {
        continue;
      }

      const screenshotPath = path.join(entry.capturePath, 'screenshot.png');
      if (seenPaths.has(screenshotPath)) {
        continue;
      }

      const link = await this.buildScreenshotContentFromPath(screenshotPath, entry.sessionId);
      if (!link) {
        continue;
      }

      contents.push(link);
      seenPaths.add(screenshotPath);
    }

    return contents;
  }
}
