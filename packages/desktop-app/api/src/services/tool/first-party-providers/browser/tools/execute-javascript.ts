import { CallToolResult } from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { getWindowById } from '../../../../core/window/jxa-window-management-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';

@singleton()
export class ExecuteJavaScriptTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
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

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  validateArgs(args: any): void {
    if (!args?.code || typeof args.code !== 'string') {
      throw new Error('code is required and must be a string');
    }
  }

  /**
   * Capture a live stream frame after JavaScript execution.
   * This ensures the UI shows the updated state after the action.
   * Awaits the capture to ensure we get a non-black frame via the stream's black frame detection.
   */
  private async captureFrameAfterAction(
    windowId: string,
    agentId: string,
    sessionId?: string
  ): Promise<void> {
    if (!sessionId) {
      return;
    }

    try {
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
        streamType: 'app',
        captureTarget: {
          type: 'app',
          appId,
          windowId,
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
        appName: windowInfo.appName,
        windowName: windowInfo.title,
      });

      if (captureResult?.hostPath) {
        console.log(
          `✅ [ExecuteJavaScript] Live stream frame captured after action (windowId: ${windowId}) at ${captureResult.hostPath}`
        );
      } else {
        console.log(
          `[ExecuteJavaScript] No post-action frame captured for windowId ${windowId}`
        );
      }
    } catch (error) {
      console.warn(`⚠️ [ExecuteJavaScript] Failed to capture live stream frame:`, error);
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const windowId = this.getBrowserId(args, context);
    const agentId = this.resolveAgentId(args, context);
    const sessionId = context?.sessionId;
    const code = args.code;
    const startTime = Date.now();

    console.log(
      `🍎 [ExecuteJavaScript] Executing JavaScript via DevTools console (windowId: ${windowId})`
    );

    // Execute JavaScript via DevTools console
    const jsResult = await this.browserService.executeJavaScript(windowId, code);

    const executionTime = Date.now() - startTime;

    if (!jsResult.success) {
      // Capture frame even on error - the page state may have changed
      // Await to ensure we get a non-black frame via stream's black frame detection
      await this.captureFrameAfterAction(windowId, agentId, sessionId);

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `JavaScript execution failed: ${jsResult.error || 'Unknown error'}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'execute_javascript',
          windowId,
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

    let responseText = JSON.stringify(structuredResponse, null, 2);

    // Truncate if too large
    const MAX_RESPONSE_LENGTH = 10000;
    if (responseText.length > MAX_RESPONSE_LENGTH) {
      const truncated = responseText.slice(0, MAX_RESPONSE_LENGTH);
      responseText = `${truncated}\n... [Output truncated due to size.]`;
    }

    // Capture frame after successful JavaScript execution
    // Await to ensure we get a non-black frame via stream's black frame detection
    await this.captureFrameAfterAction(windowId, agentId, sessionId);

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
