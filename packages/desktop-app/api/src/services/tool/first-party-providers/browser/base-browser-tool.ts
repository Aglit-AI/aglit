import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { ToolExecutionContext } from '../../tool-provider-types';
import { BaseTool } from '../base-tool';
import { BrowserService } from '../../../core/browser-service';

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

    return this.attachCaptureData(runResult.result, captureData);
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
    captureData?: BrowserToolCaptureData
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

    const imageContents = await this.buildScreenshotContents(captureData);
    if (imageContents.length > 0) {
      const existingContent = Array.isArray(updatedResult.content) ? updatedResult.content : [];
      updatedResult = {
        ...updatedResult,
        content: [...existingContent, ...imageContents],
      };
    }

    return updatedResult;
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
  ): Promise<
    Array<{ type: 'image'; data: string; mimeType: string; _meta?: Record<string, unknown> }>
  > {
    if (!captureData || captureData.entries.length === 0) {
      return [];
    }

    const seenPaths = new Set<string>();
    const contents: Array<{
      type: 'image';
      data: string;
      mimeType: string;
      _meta?: Record<string, unknown>;
    }> = [];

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
        });
        seenPaths.add(screenshotPath);
      } catch (error) {
        console.warn('⚠️ [BaseBrowserTool] Failed to attach screenshot content:', error);
      }
    }

    return contents;
  }
}
