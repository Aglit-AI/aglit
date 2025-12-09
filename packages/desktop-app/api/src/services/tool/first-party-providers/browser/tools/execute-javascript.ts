import { CallToolResult } from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import { deriveBrowserStreamId } from '../../../../provider/support/tool-event-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';

const EXECUTE_JAVASCRIPT_MAX_TIMEOUT_MS = 10000;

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
            'Optional identifier for the browser instance. Provide a unique value to control multiple browsers concurrently.',
          default: 'default',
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
      required: ['code'],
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
    const params = {
      code: args.code,
      context: args.context,
      timeout: args.timeout,
    };
    let sessionId: string | undefined;
    const windowId = this.getBrowserId(args, context);
    let agentId: string;

    try {
      agentId = this.resolveAgentId(args, context);
      const contextSessionId = context?.sessionId || 'default';

      // Check if this is an OSA session (no-sandbox on macOS)
      if (this.isOSASession(agentId, contextSessionId, windowId)) {
        return this.executeDesktopAutomationJavaScript(
          args,
          context,
          agentId,
          windowId,
          contextSessionId
        );
      }

      const session = this.getSessionForAgent(agentId, windowId, context);
      if (!session) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `No active browser session found for windowId "${windowId}". Run the navigate tool first to create one before executing JavaScript.`,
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

      // Update last activity timestamp to prevent idle suspension
      session.lastActivity = Date.now();

      sessionId = session.sessionId;

      const { code, context: userContext = {}, timeout = 10000 } = params;
      const serializedUserCode = JSON.stringify(code);
      const functionWrapperBody = ['return (async () => {', code, '})();'].join('\n');
      const serializedWrapperBody = JSON.stringify(functionWrapperBody);

      if (!code || typeof code !== 'string') {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: 'Code parameter is required and must be a string',
            },
          ],
          isError: true,
        };
        return { result, skipAutomaticCapture: true };
      }

      // Validate timeout
      const executionTimeout = Math.min(Math.max(timeout, 1000), EXECUTE_JAVASCRIPT_MAX_TIMEOUT_MS);
      const startTime = Date.now();
      let result: any = null;
      let success = false;
      let error: string | undefined;
      let logs: string[] = [];

      let timedOut = false;
      let timeoutHandle: NodeJS.Timeout | undefined;

      try {
        console.log(
          `🔧 [EXECUTE-JAVASCRIPT] Executing JavaScript code in windowId ${windowId} (session: ${sessionId})`
        );

        // Create the JavaScript wrapper function that sets up execution environment and captures results
        const wrappedCode = `
          (function executeUserCode() {
            // Set up console capture
            const logs = [];
            const originalConsole = {
              log: console.log,
              error: console.error,
              warn: console.warn,
              info: console.info
            };

            console.log = (...args) => {
              logs.push('[LOG] ' + args.map(arg =>
                typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
              ).join(' '));
              originalConsole.log(...args);
            };

            console.error = (...args) => {
              logs.push('[ERROR] ' + args.map(arg =>
                typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
              ).join(' '));
              originalConsole.error(...args);
            };

            console.warn = (...args) => {
              logs.push('[WARN] ' + args.map(arg =>
                typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
              ).join(' '));
              originalConsole.warn(...args);
            };

            console.info = (...args) => {
              logs.push('[INFO] ' + args.map(arg =>
                typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
              ).join(' '));
              originalConsole.info(...args);
            };

            // Make user context available
            const context = ${JSON.stringify(userContext)};

            // Provide utility functions for browser and network analysis
            const utils = {
              // Network log analysis helpers (using Performance API)
              filterByStatus: (logs, status) => logs.filter(log => log.status === status),
              filterByUrl: (logs, pattern) => logs.filter(log => log.url && log.url.includes(pattern)),
              extractHeaders: (logs, headerName) => logs.map(log => log.headers && log.headers[headerName]).filter(Boolean),
              // Data processing helpers
              groupBy: (array, key) => {
                return array.reduce((groups, item) => {
                  const group = item[key] || 'undefined';
                  groups[group] = groups[group] || [];
                  groups[group].push(item);
                  return groups;
                }, {});
              },
              unique: (array) => [...new Set(array)],
              flatten: (array) => array.flat(),
              // Time helpers
              formatTime: (timestamp) => new Date(timestamp).toISOString(),
              timeDiff: (start, end) => end - start
            };

            // Execute user code with error handling
            let result;
            let success = true;
            let error;

            try {
              const userCode = ${serializedUserCode};
              try {
                result = eval(userCode);
              } catch (expressionError) {
                const isSyntaxError = expressionError && expressionError.name === 'SyntaxError';
                if (!isSyntaxError) {
                  throw expressionError;
                }

                const wrappedBody = ${serializedWrapperBody};
                const userFunction = new Function('context', 'utils', wrappedBody);
                result = userFunction(context, utils);
              }

              // Handle promises
              if (result && typeof result.then === 'function') {
                return result.then(resolved => ({
                  result: resolved,
                  success: true,
                  logs,
                  pageInfo: {
                    url: window.location.href,
                    title: document.title
                  }
                })).catch(promiseError => ({
                  result: null,
                  success: false,
                  error: promiseError.message || promiseError,
                  logs,
                  pageInfo: {
                    url: window.location.href,
                    title: document.title
                  }
                }));
              }
            } catch (executionError) {
              success = false;
              error = executionError && executionError.message ? executionError.message : executionError;
              result = null;
            } finally {
              // Restore original console
              console.log = originalConsole.log;
              console.error = originalConsole.error;
              console.warn = originalConsole.warn;
              console.info = originalConsole.info;
            }

            return {
              result,
              success,
              error,
              logs,
              pageInfo: {
                url: window.location.href,
                title: document.title
              }
            };
          })();
        `;

        const evaluationPromise = session.page.evaluate(wrappedCode) as Promise<{
          result: any;
          success: boolean;
          error?: string;
          logs?: string[];
        }>;

        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            timedOut = true;
            reject(
              new Error(
                'JavaScript execution timed out after 10 seconds. Use the `view_logs` tool to inspect browser console output for streaming results.'
              )
            );
          }, executionTimeout);
        });

        const executionResult = (await Promise.race([evaluationPromise, timeoutPromise])) as {
          result: any;
          success: boolean;
          error?: string;
          logs?: string[];
        };

        if (executionResult && typeof executionResult === 'object' && 'result' in executionResult) {
          result = executionResult.result;
        } else if (executionResult !== undefined) {
          result = executionResult;
        } else {
          result = null;
        }
        success = executionResult.success;
        error = executionResult.error;
        logs = executionResult.logs || [];
      } catch (executionError: any) {
        error =
          executionError?.message ||
          (timedOut
            ? 'JavaScript execution timed out after 10 seconds. Inspect the browser console via the `view_logs` tool for incremental output.'
            : 'JavaScript execution failed');
        success = false;
        if (timedOut) {
          logs.push(
            '⏱️ Execution timed out after 10 seconds. Use the `view_logs` tool to review browser console output for streaming results.'
          );
        }
        console.error('🔧 [EXECUTE-JAVASCRIPT] Execution error:', executionError);
      } finally {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
        }
      }

      const executionTime = Date.now() - startTime;

      console.log('🔧 [EXECUTE-JAVASCRIPT] Browser execution completed:', {
        success,
        executionTime,
        logCount: logs.length,
      });

      let metadataPreview = '';
      let metadata;
      try {
        const metadataResult = await this.browserService.getLightweightMetadata(sessionId, {
          url: session.page.url(),
          title: await session.page.title(),
        });
        metadata = metadataResult.metadata;
        if (metadata && typeof metadata === 'object') {
          const metadataRecord = metadata as unknown as Record<string, unknown>;
          metadataRecord.windowId = windowId;
        }
        metadataPreview = metadataResult.preview;
      } catch (metadataError) {
        console.warn('⚠️ [EXECUTE-JAVASCRIPT] Failed to obtain metadata preview:', metadataError);
      }

      let fallbackTitle: string | undefined;
      let fallbackUrl: string | undefined;
      if (!metadata?.title || !metadata?.url) {
        try {
          fallbackTitle = await session.page.title();
          fallbackUrl = session.page.url();
        } catch (pageInfoError) {
          console.warn(
            '⚠️ [EXECUTE-JAVASCRIPT] Failed to read page info for metadata fallback:',
            pageInfoError
          );
        }
      }

      const rawReasonText = extractReasonFromArgs(args, '');
      // Only use reason if it's not the default fallback
      const hasExplicitReason = rawReasonText && rawReasonText !== 'Browser action';
      const reasonForDisplay = hasExplicitReason ? rawReasonText : '';

      const summary = this.buildBrowserActionSummary({
        actionLabel: 'Execute JavaScript',
        windowId,
        metadata,
        url: metadata?.url ?? fallbackUrl,
        title: metadata?.title ?? fallbackTitle,
        metadataPreview,
        reasonText: reasonForDisplay ? `JavaScript: ${reasonForDisplay}` : '',
        detailLines: [
          `Execution time: ${executionTime}ms`,
          `Console logs captured: ${logs.length}`,
          `Result status: ${success ? 'success' : 'error'}`,
          error ? `Error: ${error}` : undefined,
        ].filter(Boolean) as string[],
      });

      const consoleHint = timedOut
        ? 'Execution hit the timeout window. Use `p1_browser_view_logs` to inspect the complete console output and diagnose long-running scripts.'
        : executionTime >= EXECUTE_JAVASCRIPT_MAX_TIMEOUT_MS * 0.8
          ? 'Execution neared the timeout. Use `p1_browser_view_logs` to inspect the complete console output and diagnose long-running scripts.'
          : undefined;

      // Build structured JSON response
      const structuredResponse: Record<string, unknown> = {
        stdout: logs.filter(l => !l.startsWith('[ERROR]')).join('\n') || null,
        stderr: logs.filter(l => l.startsWith('[ERROR]')).join('\n') || null,
        result: result,
        success,
      };

      if (error) {
        structuredResponse.error = error;
      }

      if (consoleHint) {
        structuredResponse.hint = consoleHint;
      }

      let responseText = JSON.stringify(structuredResponse, null, 2);

      // Truncate if too large
      const MAX_RESPONSE_LENGTH = 10000;
      if (responseText.length > MAX_RESPONSE_LENGTH) {
        const truncated = responseText.slice(0, MAX_RESPONSE_LENGTH);
        responseText = `${truncated}\n... [Output truncated due to size. Use p1_browser_view_logs to see full console output.]`;
      }

      const scriptPreviewLine = (() => {
        if (typeof code !== 'string' || code.trim().length === 0) {
          return '';
        }
        const firstLine = code.split('\n').find(line => line.trim().length > 0) ?? code;
        const trimmed = firstLine.trim();
        const maxLength = 80;
        return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength)}…` : trimmed;
      })();

      // Build annotation text: prefer explicit reason, then script preview, then just "JavaScript"
      const annotationText = reasonForDisplay
        ? `JavaScript: ${reasonForDisplay}`
        : scriptPreviewLine
          ? `JavaScript: ${scriptPreviewLine}`
          : 'JavaScript';

      const toolResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: responseText,
          },
        ],
        isError: !success,
        _meta: {
          action: 'execute_javascript',
          script: code,
          reason: reasonForDisplay,
          toolReason: annotationText,
          windowId,
          url: metadata?.url ?? fallbackUrl,
          title: metadata?.title ?? fallbackTitle,
          resources: summary.resources,
          executionTime,
          success,
          annotation: {
            type: 'execute_javascript',
            label: 'JavaScript',
            text: annotationText,
            preview: scriptPreviewLine || undefined,
          },
        },
        metadata: {
          windowId,
          url: metadata?.url ?? fallbackUrl,
          title: metadata?.title ?? fallbackTitle,
          resources: summary.resources,
          executionTime,
          success,
          toolReason: annotationText,
        },
      };

      const captureUrl =
        metadata?.url ??
        fallbackUrl ??
        (() => {
          try {
            return session.page.url();
          } catch {
            return undefined;
          }
        })();

      // Annotate the browser live stream with the execute_javascript action
      const annotationAgentId = agentId ?? context?.agentId;
      const annotationSessionId = sessionId ?? context?.sessionId;
      if (annotationAgentId && annotationSessionId && windowId) {
        try {
          const streamControllerService = container.resolve(LiveStreamControllerService);
          const streamId = deriveBrowserStreamId(annotationSessionId, { windowId });
          await streamControllerService.annotateStreamAction({
            agentId: annotationAgentId,
            sessionId: annotationSessionId,
            streamId,
            streamType: 'browser',
            toolResult,
          });
        } catch (error) {
          console.warn('⚠️  [ExecuteJavaScript] Failed to annotate live stream:', error);
        }
      }

      return {
        result: toolResult,
        sessionId,
        captureUrl,
      };
    } catch (error: any) {
      console.error('🔧 [EXECUTE-JAVASCRIPT] Tool error:', error);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `JavaScript execution tool error for windowId "${windowId}": ${error.message || error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'execute_javascript',
          windowId,
          agentId: args.agentId || context?.agentId,
        },
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true,
      };
    }
  }

  /**
   * Execute JavaScript using desktop automation browser for no-sandbox sessions on macOS
   */
  private async executeDesktopAutomationJavaScript(
    args: any,
    context: ToolExecutionContext | undefined,
    agentId: string,
    windowId: string,
    sessionId: string
  ): Promise<BrowserToolRunResult> {
    const code = args.code;
    const startTime = Date.now();

    console.log(
      `🍎 [ExecuteJavaScript] Using desktop automation browser for JavaScript execution (session: ${sessionId})`
    );

    const jsResult = await this.browserService.executeJavaScript(sessionId, code);

    const executionTime = Date.now() - startTime;

    if (!jsResult.success) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Desktop automation JavaScript execution failed: ${jsResult.error || 'Unknown error'}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'execute_javascript',
          windowId,
          agentId,
          mode: 'desktop_automation',
        },
      };
      return { result, skipAutomaticCapture: true };
    }

    // Get page info after execution
    const pageInfo = await this.browserService.getPageInfo(sessionId);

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

    // Build structured JSON response - same structure as Playwright mode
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
      responseText = `${truncated}\n... [Output truncated due to size. Note: Console logs are not available in desktop automation mode.]`;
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
        url: pageInfo.url,
        title: pageInfo.title,
        executionTime,
        success: true,
        mode: 'osa',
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
      sessionId,
      skipAutomaticCapture: true, // OSA doesn't have automatic capture
    };
  }
}
