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

  get displayName(): string {
    return 'Execute JavaScript in Browser';
  }

  get description(): string {
    return 'Execute JavaScript in browser to inspect page state, find element coordinates (getBoundingClientRect), or extract data. Returns console output and return values. Some sites block automation - use click/type with coordinates instead.';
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

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        windowId: {
          type: 'string',
          description: 'Required identifier for the browser instance to run javascript on.',
        },
        reason: {
          type: 'string',
          description:
            'Brief explanation of why you are executing this JavaScript (e.g., "extract product data", "find button coordinates", "check page state")',
        },
        code: { type: 'string', description: 'JavaScript code to execute in the browser context' },
        context: {
          type: 'object',
          description: 'Optional context variables to make available in the execution environment',
        },
        timeout: {
          type: 'number',
          description: 'Execution timeout in milliseconds (1000-60000)',
          default: 10000,
          minimum: 1000,
          maximum: 60000,
        },
      },
      required: ['code', 'windowId'],
    };
  }

  validateArgs(args: any): void {
    if (!args?.code || typeof args.code !== 'string') {
      throw new Error('code is required and must be a string');
    }
  }

  /**
   * Trigger a live stream frame capture after JavaScript execution.
   * This ensures the UI shows the updated state after the action.
   */
  private triggerLiveStreamFrameCapture(
    windowId: string,
    agentId: string,
    sessionId?: string
  ): void {
    if (!sessionId) {
      return;
    }

    // Fire-and-forget frame capture - run in background
    (async () => {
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

        await desktopService.captureAppFrame({
          agentId,
          sessionId,
          streamId,
          appId: windowInfo.appId,
          windowId,
        });

        console.log(
          `✅ [ExecuteJavaScript] Live stream frame captured after action (windowId: ${windowId})`
        );
      } catch (error) {
        console.warn(`⚠️ [ExecuteJavaScript] Failed to capture live stream frame:`, error);
      }
    })();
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
      // Trigger frame capture even on error - the page state may have changed
      this.triggerLiveStreamFrameCapture(windowId, agentId, sessionId);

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

    // Trigger frame capture after successful JavaScript execution
    this.triggerLiveStreamFrameCapture(windowId, agentId, sessionId);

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
