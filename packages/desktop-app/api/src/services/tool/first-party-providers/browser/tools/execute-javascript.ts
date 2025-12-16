import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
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
    return 'This is the recommended way to explore a browser. Prefer this tool over the terminal read file tool to parse screenshots. Execute JavaScript code in the browser context to inspect page state, find element coordinates, or extract data. Returns console output and return values.\n\nCommon use cases:\n1. Find element coordinates for clicking: document.querySelector("button").getBoundingClientRect() returns {x, y, width, height}\n2. Extract page data: document.querySelectorAll(".item").map(el => ({text: el.textContent, href: el.href}))\n3. Check page state: window.location.href, document.title, etc.\n4. Find data in page variables: window.dataLayer, window.__INITIAL_STATE__, etc.\n\nNOTE: Some websites block automated JavaScript execution. If you encounter "You can\'t perform that action" errors, the site is blocking automation - use click and type tools with coordinates from screenshots instead.\n\nIMPORTANT: For data extraction, prefer extracting network requests from Playwright trace ZIPs over scraping HTML. Use terminal commands to extract from `trace-*.zip` files in the capture directory - they contain raw API responses that are more reliable. Use JavaScript when:\n- Finding element coordinates for clicking/typing\n- Data is embedded in the page HTML/JS (not from API)\n- No trace ZIP files available';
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
          description:
            'Required identifier for the browser instance to run javascript on.',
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

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const windowId = this.getBrowserId(args, context);
    const agentId = this.resolveAgentId(args, context);
    const code = args.code;
    const startTime = Date.now();

    console.log(
      `🍎 [ExecuteJavaScript] Executing JavaScript via DevTools console (windowId: ${windowId})`
    );

    // Execute JavaScript via DevTools console
    const jsResult = await this.browserService.executeJavaScript(windowId, code);

    const executionTime = Date.now() - startTime;

    if (!jsResult.success) {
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
