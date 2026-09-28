import { CallToolResult } from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';

import * as fs from 'fs';
import * as path from 'path';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { ensureFinalExpressionReturns } from '../../../../core/browser/javascript-expression-utils';
import { getWindowById } from '../../../../core/window/window-management-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';
import { BrowserDownloadManager } from '../browser-download-manager';

const DATA_URL_REGEX = /^data:([^;,]+)?(;base64)?,(.*)$/i;
const MIME_EXTENSION_MAP: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'application/json': 'json',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/pdf': 'pdf',
};

function buildFileNameFromMime(mimeType?: string | null): string {
  const normalized = (mimeType || '').toLowerCase();
  const ext = MIME_EXTENSION_MAP[normalized] || 'bin';
  return `download.${ext}`;
}

function parseDataUrl(url: string): { mimeType: string | null; buffer: Buffer } | null {
  const match = DATA_URL_REGEX.exec(url);
  if (!match) {
    return null;
  }
  const mimeType = match[1] || null;
  const isBase64 = Boolean(match[2]);
  const dataPart = match[3] || '';
  try {
    const buffer = isBase64
      ? Buffer.from(dataPart, 'base64')
      : Buffer.from(decodeURIComponent(dataPart), 'utf8');
    return { mimeType, buffer };
  } catch {
    return null;
  }
}

// ============================================================================
// Script Transformer: Convert async/await scripts to state-based polling
// ============================================================================

interface TransformedScript {
  initScript: string;
  pollScript: string;
  needsPolling: boolean;
  duration?: number;
}

/**
 * Detect if a script uses async/await or top-level await
 */
function usesAsync(script: string): boolean {
  return /\basync\s+\(|\basync\s+function|\bawait\s+/.test(script);
}

/**
 * Transform a script that uses async/await to use state-based storage
 *
 * This allows developers to write natural async code that gets automatically
 * converted to work reliably with the browser tool's script execution model.
 *
 * Input example:
 * ```
 * const response = await fetch(url);
 * const data = await response.json();
 * return { result: data };
 * ```
 *
 * Gets transformed into:
 * - initScript: Runs immediately, executes async work and stores state in window
 * - pollScript: Retrieves result from window state
 */
function transformAsyncScript(script: string, timeoutMs: number = 30000): TransformedScript {
  const hasAsync = usesAsync(script);

  if (!hasAsync) {
    return {
      initScript: script,
      // Keep this as an expression (works for extension eval, Playwright, and AppleScript wrappers).
      // NOTE: pollScript is not used when `needsPolling` is false, so keep it minimal.
      pollScript: `(() => window.__scriptState)()`,
      needsPolling: false,
    };
  }

  // Most of our injected scripts are IIFEs like `(() => { ... })()`.
  // Do NOT attempt to strip wrappers with regex (it is fragile and can corrupt the script).
  // Instead, normalize the script so the final expression returns a value when executed inside
  // a function body.
  const normalizedInner = ensureFinalExpressionReturns(script);
  const innerBody = normalizedInner.code;

  // IMPORTANT: This code must be a valid JS *expression*.
  // The Chrome extension path evaluates code via `eval(...)` (no top-level `return` allowed),
  // while the AppleScript provider wraps code in a function (where `return` would be allowed).
  // Using an IIFE expression works in both environments.
  const initScript = `
  (() => {
    (async () => {
      window.__scriptState = { status: 'pending', startTime: Date.now() };

      try {
        const result = await (async () => {
          ${innerBody}
        })();

        window.__scriptState = {
          status: 'complete',
          data: result,
          error: null,
          completionTime: Date.now(),
          duration: Date.now() - window.__scriptState.startTime
        };
      } catch (error) {
        window.__scriptState = {
          status: 'error',
          data: null,
          error: error instanceof Error ? error.message : String(error),
          errorType: error instanceof Error ? error.constructor.name : 'unknown',
          completionTime: Date.now(),
          duration: Date.now() - window.__scriptState.startTime
        };
      }
    })();

    return { status: 'async_pending' };
  })()
  `.trim();

  const pollScript = `
  (() => {
    const state = window.__scriptState;
    if (!state) {
      return { status: 'not-started' };
    }
    if (state.status === 'pending') {
      const elapsed = Date.now() - state.startTime;
      return { status: 'pending', elapsed, timeout: elapsed > ${timeoutMs} };
    }
    return state;
  })()
	  `.trim();

  return {
    initScript,
    pollScript,
    needsPolling: true,
    duration: timeoutMs,
  };
}

@singleton()
export class ExecuteJavaScriptTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService,
    @inject(BrowserDownloadManager) private downloadManager: BrowserDownloadManager
  ) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_execute_javascript';
  }

  get name(): string {
    return 'p1_browser_execute_javascript';
  }

  get shortDescription(): string {
    return 'Execute JavaScript code in browser pages';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(args: any): void {
    if (!args?.code || typeof args.code !== 'string') {
      throw new Error('code is required and must be a string');
    }
    if (args.tabId !== undefined && this.getTabId(args) === undefined) {
      throw new Error('tabId must be a number');
    }
  }

  /**
   * Handle async scripts by transforming them and polling for results
   * If the script doesn't use async/await, execute it directly.
   * If it does, transform it to state-based polling and poll for completion.
   */
  private async executeScriptWithAsyncSupport(
    windowId: string,
    code: string,
    maxWaitMs: number = 30000,
    tabId?: number,
    frameUrlIncludes?: string
  ): Promise<any> {
    const transformed = transformAsyncScript(code, maxWaitMs);

    if (!transformed.needsPolling) {
      // No async, execute directly. Cap the native roundtrip well below the 30s
      // poll budget so a hung eval cannot make every execute tool take 10s+.
      return await this.browserService.executeJavaScript(windowId, transformed.initScript, {
        tabId,
        frameUrlIncludes,
        timeoutMs: Math.min(maxWaitMs, 8_000),
      });
    }

    // Execute the init script (starts async work)
    const initResult = await this.browserService.executeJavaScript(
      windowId,
      transformed.initScript,
      {
        tabId,
        frameUrlIncludes,
        timeoutMs: Math.min(maxWaitMs, 8_000),
      }
    );
    if (!initResult.success) {
      return initResult;
    }

    const startTime = Date.now();
    const pollIntervalMs = 250;

    while (Date.now() - startTime < maxWaitMs) {
      const pollResult = await this.browserService.executeJavaScript(
        windowId,
        transformed.pollScript,
        { tabId, frameUrlIncludes, timeoutMs: 2_000 }
      );

      if (pollResult.success && pollResult.returnValue) {
        const state = pollResult.returnValue;

        // Check if script has timed out
        if (state.timeout) {
          return {
            success: false,
            error: `Script execution timed out after ${maxWaitMs}ms`,
            returnValue: null,
          };
        }

        // If complete or error, return result
        if (state.status === 'complete') {
          return {
            success: true,
            error: null,
            returnValue: state.data,
          };
        }

        if (state.status === 'error') {
          return {
            success: false,
            error: state.error,
            returnValue: null,
          };
        }
      }

      // Still pending, wait a bit before next poll
      await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
    }

    return {
      success: false,
      error: `Polling timed out after ${maxWaitMs}ms - script may still be executing`,
      returnValue: null,
    };
  }

  /**
   * Capture a live stream frame after JavaScript execution.
   * This ensures the UI shows the updated state after the action.
   * Awaits the capture to ensure we get a non-black frame via the stream's black frame detection.
   */
  private async captureFrameAfterAction(
    windowId: string,
    agentId: string,
    sessionId?: string,
    tabId?: number
  ): Promise<void> {
    if (!sessionId) {
      return;
    }

    try {
      if (this.browserService.isExtensionSession(sessionId, agentId, windowId)) {
        await this.browserService.captureBrowserLiveFrameNow(
          sessionId,
          agentId,
          windowId,
          'BrowserExecuteJavaScript',
          tabId
        );
        return;
      }

      // Look up window info to get appId
      const windowInfo = await getWindowById(windowId);
      if (!windowInfo?.appId) {
        console.log(
          `[ExecuteJavaScript] Skipping frame capture - could not resolve appId for windowId ${windowId}`
        );
        return;
      }

      const desktopService = container.resolve(DesktopService);
      const streamId = windowId;
      const appId = windowInfo.appId;

      // Ensure stream is started first - this sets up the keepAlive session
      // which enables black frame detection via nextFrame()
      await desktopService.ensureDesktopStreamStarted({
        agentId,
        sessionId,
        streamId,
        label: windowInfo.appName ?? appId,
        streamType: 'browser',
        captureTarget: {
          type: 'app',
          appId,
          windowId,
          ...(typeof tabId === 'number' && Number.isFinite(tabId)
            ? { tabId: String(Math.trunc(tabId)) }
            : {}),
          ...(typeof windowInfo.title === 'string' && windowInfo.title.trim().length > 0
            ? { tabName: windowInfo.title.trim() }
            : {}),
          appName: windowInfo.appName,
          windowName: windowInfo.title,
        },
      });

      // Capture the frame - this will wait for a non-black frame via the stream
      const captureResult = await desktopService.captureAppFrame({
        agentId,
        sessionId,
        streamId,
        appId,
        windowId,
        ...(typeof tabId === 'number' && Number.isFinite(tabId)
          ? { tabId: String(Math.trunc(tabId)) }
          : {}),
        ...(typeof windowInfo.title === 'string' && windowInfo.title.trim().length > 0
          ? { tabName: windowInfo.title.trim() }
          : {}),
        appName: windowInfo.appName,
        windowName: windowInfo.title,
        metadata: {
          ...(typeof tabId === 'number' && Number.isFinite(tabId)
            ? { tabId: String(Math.trunc(tabId)) }
            : {}),
          ...(typeof windowInfo.title === 'string' && windowInfo.title.trim().length > 0
            ? { tabName: windowInfo.title.trim() }
            : {}),
          captureSource: 'browser_execute_javascript',
        },
      });

      if (captureResult?.hostPath) {
        console.log(
          `✅ [ExecuteJavaScript] Live stream frame captured after action (windowId: ${windowId}) at ${captureResult.hostPath}`
        );
      } else {
        console.log(`[ExecuteJavaScript] No post-action frame captured for windowId ${windowId}`);
      }
    } catch (error) {
      console.warn(`⚠️ [ExecuteJavaScript] Failed to capture live stream frame:`, error);
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const windowId = this.getBrowserTabOrWindowId(args, context);
    const tabId = this.getTabId(args);
    const agentId = this.resolveAgentId(args, context);
    const sessionId = context?.sessionId;
    const code = args.code;
    const frameUrlIncludes =
      typeof args?.frameUrlIncludes === 'string' && args.frameUrlIncludes.trim().length > 0
        ? args.frameUrlIncludes.trim()
        : undefined;
    const startTime = Date.now();

    console.log(
      `🍎 [ExecuteJavaScript] Executing JavaScript via DevTools console (windowId: ${windowId})`
    );

    // Execute JavaScript with automatic async/await support
    // If script uses async/await, it gets transformed to state-based polling
    const maxWaitMs =
      typeof args?.timeout === 'number' && Number.isFinite(args.timeout)
        ? Math.min(Math.max(args.timeout, 1000), 60000)
        : undefined;
    const jsResult = await this.executeScriptWithAsyncSupport(
      windowId,
      code,
      maxWaitMs ?? 30000,
      tabId,
      frameUrlIncludes
    );

    const executionTime = Date.now() - startTime;

    if (!jsResult.success) {
      const errorText = jsResult.error || 'Unknown error';
      const nativeBridgeTimedOut =
        typeof errorText === 'string' && /Native message .*timed out/i.test(errorText);
      // A timed-out native bridge cannot reliably provide a follow-up frame.
      // Avoid sending another request through it before returning the error.
      if (!nativeBridgeTimedOut) {
        await this.captureFrameAfterAction(windowId, agentId, sessionId, tabId);
      }
      const timeoutHint =
        nativeBridgeTimedOut
          ? ' The browser bridge did not respond. The script may have run; inspect the tab before retrying. args.timeout does not change the native bridge timeout.'
          : typeof errorText === 'string' && /timed out/i.test(errorText)
          ? ' Tip: For long-running scripts, pass args.timeout (ms, max 60000) or split the work into smaller steps. If you generate a data: URL for a file, use p1_browser action=download_file with that URL to avoid user-gesture download blocks.'
          : '';
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `JavaScript execution failed: ${errorText}${timeoutHint}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'execute_javascript',
          windowId,
          tabId,
          ...(frameUrlIncludes ? { frameUrlIncludes } : {}),
          agentId,
        },
      };
      return { result, skipAutomaticCapture: true };
    }

    const scriptPreviewLine = (() => {
      if (typeof code !== 'string' || code.trim().length === 0) {
        return '';
      }
      const firstLine = code.split('\n').find((line: string) => line.trim().length > 0) ?? code;
      const trimmed = firstLine.trim();
      const maxLength = 80;
      return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength)}…` : trimmed;
    })();

    const rawReasonText = extractReasonFromArgs(args, '');
    const hasExplicitReason = rawReasonText && rawReasonText !== 'Browser action';
    const reasonForDisplay = hasExplicitReason ? rawReasonText : '';

    const annotationText = reasonForDisplay
      ? `JavaScript: ${reasonForDisplay}`
      : scriptPreviewLine
        ? `JavaScript: ${scriptPreviewLine}`
        : 'JavaScript';

    // Build structured JSON response
    const structuredResponse: Record<string, unknown> = {
      stdout:
        jsResult.returnValue != null
          ? typeof jsResult.returnValue === 'string'
            ? jsResult.returnValue
            : JSON.stringify(jsResult.returnValue)
          : null,
      stderr: null,
      result: jsResult.returnValue,
      success: true,
    };

    const shouldAutoDownload =
      typeof args?.auto_download_data_url === 'boolean' ? args.auto_download_data_url : true;

    if (
      shouldAutoDownload &&
      typeof jsResult.returnValue === 'string' &&
      jsResult.returnValue.trim().toLowerCase().startsWith('data:')
    ) {
      const parsed = parseDataUrl(jsResult.returnValue.trim());
      if (parsed && sessionId) {
        const requestedFileNameRaw =
          typeof args?.download_file_name === 'string'
            ? args.download_file_name
            : typeof args?.file_name === 'string'
              ? args.file_name
              : typeof args?.downloadFileName === 'string'
                ? args.downloadFileName
                : '';
        const requestedFileName = requestedFileNameRaw?.trim();
        const fallbackFileName = buildFileNameFromMime(parsed.mimeType);
        const fileName =
          requestedFileName && requestedFileName.length > 0 ? requestedFileName : fallbackFileName;

        const sessionInfo = this.browserService.getSessionInfo(sessionId);
        const browserType =
          (sessionInfo?.browserType as 'chrome' | 'safari' | 'edge' | 'firefox') || 'chrome';

        const { streamId } = this.downloadManager.registerDownload({
          url: jsResult.returnValue.trim(),
          fileName,
          agentId,
          sessionId,
          browserType,
          windowId,
        });

        const targetPath = this.downloadManager.prepareSessionFilePath(streamId, fileName);
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.writeFileSync(targetPath, parsed.buffer);
        const finalized = this.downloadManager.finalizeSessionDownload(
          streamId,
          targetPath,
          parsed.buffer.length,
          fileName
        );

        structuredResponse.download = {
          filePath: finalized.filePath,
          fileName: finalized.fileName,
          streamId,
          bytes: finalized.totalBytesDownloaded,
        };
      }
    }

    const responseText = JSON.stringify(structuredResponse, null, 2);

    // Capture frame after successful JavaScript execution
    // Await to ensure we get a non-black frame via stream's black frame detection
    await this.captureFrameAfterAction(windowId, agentId, sessionId, tabId);

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: responseText,
        },
      ],
      isError: false,
      _meta: {
        action: 'execute_javascript',
        script: code,
        reason: reasonForDisplay,
        toolReason: annotationText,
        windowId,
        tabId,
        ...(frameUrlIncludes ? { frameUrlIncludes } : {}),
        agentId,
        executionTime,
        success: true,
        structuredResponse,
        returnValue: jsResult.returnValue,
        annotation: {
          type: 'execute_javascript',
          label: 'JavaScript',
          text: annotationText,
          preview: scriptPreviewLine || undefined,
        },
      },
    };

    return {
      result,
      skipAutomaticCapture: true,
    };
  }
}
