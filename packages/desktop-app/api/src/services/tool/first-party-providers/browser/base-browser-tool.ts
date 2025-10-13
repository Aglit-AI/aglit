import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { ToolExecutionContext } from '../../tool-provider-types';
import { BaseTool } from '../base-tool';
import { BrowserService } from '../../../core/browser-service';

type ToolContentArray = NonNullable<CallToolResult['content']>;
type ToolContentItem = ToolContentArray extends Array<infer T> ? T : never;
type ImageContent = Extract<ToolContentItem, { type: 'image' }>;
type TextContent = Extract<ToolContentItem, { type: 'text' }>;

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

  protected abstract executeWithBrowser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult>;

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const runResult = await this.executeWithBrowser(args, context);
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

    return this.attachCaptureData(runResult.result, captureData, originalContent);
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

      const url = captureUrls[index];
      const entry = entriesMap.get(id) ?? { sessionId: id };

      if (!entry.capturePath) {
        try {
          entry.capturePath = await this.browserService.saveFullPageCapture(id, url);
        } catch (error) {
          entry.captureError = error instanceof Error ? error.message : String(error);
        }
      }

      if (!entry.traceSnapshotPath) {
        try {
          entry.traceSnapshotPath = await this.browserService.takeTraceSnapshot(id);
        } catch (error) {
          entry.traceError = error instanceof Error ? error.message : String(error);
        }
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
    originalContent: ToolContentItem[]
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
    const includeSummary = metaFlags.suppressSummary !== true;
    const includeScreenshot = metaFlags.suppressScreenshot !== true;

    let screenshotContent: ImageContent | null = null;

    if (includeScreenshot) {
      const capturedImages = await this.buildScreenshotContents(captureData);
      if (capturedImages.length > 0) {
        screenshotContent = capturedImages[0];
      } else {
        screenshotContent = await this.loadScreenshotFromMetadata(updatedResult);
      }
    }

    const summaryText = includeSummary
      ? this.buildSummaryText(updatedResult, originalContent)
      : null;

    const finalContent: ToolContentItem[] = [];

    if (summaryText) {
      finalContent.push({
        type: 'text',
        text: summaryText,
      } as TextContent);
    }

    if (screenshotContent) {
      finalContent.push(screenshotContent);
    }

    if (finalContent.length === 0) {
      return {
        ...updatedResult,
        content: originalContent,
      };
    }

    return {
      ...updatedResult,
      content: finalContent,
    };
  }

  private buildSummaryText(
    result: CallToolResult,
    originalContent: ToolContentItem[]
  ): string | null {
    const meta = (result._meta as any) || {};
    if (typeof meta.responseText === 'string' && meta.responseText.trim().length > 0) {
      return meta.responseText;
    }

    const firstText = originalContent.find(
      (item): item is TextContent =>
        item && typeof item === 'object' && item.type === 'text' && typeof item.text === 'string'
    );
    if (firstText) {
      return firstText.text;
    }

    const metadata = (result.metadata as any) || {};
    const sessionId = meta.sessionId || metadata.sessionId;
    const title = meta.title || metadata.title;
    const url = meta.url || metadata.url;

    const lines = [
      sessionId ? `Session: ${sessionId}` : null,
      url ? `URL: ${url}` : null,
      title ? `Title: ${title}` : null,
    ].filter(Boolean);

    if (lines.length === 0) {
      return null;
    }

    return lines.join('\n');
  }

  private async loadScreenshotFromMetadata(result: CallToolResult): Promise<ImageContent | null> {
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
  ): Promise<ImageContent | null> {
    try {
      const buffer = await fs.promises.readFile(candidatePath);
      const base64 = buffer.toString('base64');
      return {
        type: 'image',
        data: base64,
        mimeType: 'image/png',
        _meta: {
          sessionId,
          screenshotPath: candidatePath,
          source: 'browser_auto_capture',
        },
      };
    } catch {
      return null;
    }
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
    const captureMeta: Record<string, unknown> = {
      entries: captureData.entries,
    };

    if (captureData.entries.length === 1) {
      const [entry] = captureData.entries;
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

  private async buildScreenshotContents(
    captureData?: BrowserToolCaptureData
  ): Promise<ImageContent[]> {
    if (!captureData || captureData.entries.length === 0) {
      return [];
    }

    const seenPaths = new Set<string>();
    const contents: ImageContent[] = [];

    for (const entry of captureData.entries) {
      if (!entry.capturePath) {
        continue;
      }

      const screenshotPath = path.join(entry.capturePath, 'screenshot.png');
      if (seenPaths.has(screenshotPath)) {
        continue;
      }

      try {
        await fs.promises.access(screenshotPath, fs.constants.R_OK);
      } catch {
        continue;
      }

      try {
        const buffer = await fs.promises.readFile(screenshotPath);
        const base64 = buffer.toString('base64');
        contents.push({
          type: 'image',
          data: base64,
          mimeType: 'image/png',
          _meta: {
            sessionId: entry.sessionId,
            source: 'browser_auto_capture',
            screenshotPath,
          },
        } as ImageContent);
        seenPaths.add(screenshotPath);
      } catch (error) {
        console.warn('⚠️ [BaseBrowserTool] Failed to attach screenshot content:', error);
      }
    }

    return contents;
  }
}
