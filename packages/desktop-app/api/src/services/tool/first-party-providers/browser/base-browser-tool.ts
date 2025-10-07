import { CallToolResult } from '@aglit-ai/types';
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

  async execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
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
    const shouldCapture = !runResult.skipAutomaticCapture && hasSession && !runResult.result.isError;

    if (!shouldCapture) {
      return entriesMap.size > 0 ? { entries: Array.from(entriesMap.values()) } : runResult.captureData;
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

  private attachCaptureData(
    result: CallToolResult,
    captureData?: BrowserToolCaptureData
  ): CallToolResult {
    if (!captureData || captureData.entries.length === 0) {
      return result;
    }

    const updatedResult: CallToolResult = {
      ...result,
      _meta: {
        ...result._meta,
        capture: this.formatCaptureMeta(captureData)
      }
    };

    return updatedResult;
  }

  private formatCaptureMeta(captureData: BrowserToolCaptureData) {
    const captureMeta: Record<string, unknown> = {
      entries: captureData.entries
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
}
