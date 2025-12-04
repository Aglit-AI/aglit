import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { type BrowserSecurityOptions, BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';

/**
 * Navigate with Debugger tool - enables JavaScript debugging via CDP
 *
 * This tool uses Playwright to navigate and automatically enables the
 * CDP Debugger domain, allowing breakpoints, stepping, and inspection.
 */
@singleton()
export class NavigateWithDebuggerTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_navigate_with_debugger';
  }

  get name(): string {
    return 'p1_browser_navigate_with_debugger';
  }

  get description(): string {
    return [
      'Navigate to a URL with JavaScript debugging enabled via Chrome DevTools Protocol.',
      '',
      '⚠️ **SANDBOXED ENVIRONMENT**: This opens a fresh browser profile without your',
      'cookies or logged-in sessions. This is required for debugging - Chrome blocks',
      'remote debugging on profiles with user data for security reasons.',
      '',
      'Features enabled after navigation:',
      '- Set breakpoints on any JavaScript file',
      '- Step through code (step over, step into, step out)',
      '- Inspect call stack when paused',
      '- Evaluate expressions in current scope',
      '- View and modify variables',
      '- List all loaded scripts',
      '',
      'After navigating, use these debugger tools:',
      '- p1_browser_debugger_list_scripts - See all loaded JS files',
      '- p1_browser_debugger_add_breakpoint - Set breakpoints',
      '- p1_browser_debugger_resume - Resume execution when paused',
      '- p1_browser_debugger_step_over/into/out - Step through code',
      '- p1_browser_debugger_get_call_stack - View call stack when paused',
      '- p1_browser_debugger_evaluate - Evaluate expressions',
      '',
      'Note: The debugger session persists for the browser session. Scripts are tracked',
      'as they load, and breakpoints can be set before the code executes.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Navigate with JS debugging enabled (sandboxed profile)';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web', 'Debug'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    // Requires approval because it opens a sandboxed browser
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. When omitted, a new browserId is generated automatically. Reuse to keep working with the same debugging session.',
        },
        url: {
          type: 'string',
          description: 'The URL to navigate to',
        },
        displayNumber: {
          type: 'number',
          description:
            'Which display/screen to open the browser on (0 = primary, 1 = secondary, etc.)',
          default: 0,
        },
        pauseOnStart: {
          type: 'boolean',
          description:
            'When true, pauses execution at the first statement of the page. Useful for debugging page initialization.',
          default: false,
        },
        pauseOnExceptions: {
          type: 'string',
          enum: ['none', 'uncaught', 'all'],
          description:
            'Configure when to pause on exceptions: none (default), uncaught (pause on unhandled exceptions), or all (pause on any exception)',
          default: 'none',
        },
      },
      required: ['url'],
    };
  }

  /**
   * Custom approval UI note for this tool
   */
  get approvalWarning(): string {
    return '🐛 This opens a sandboxed browser for debugging. Your cookies and login sessions will NOT be available.';
  }

  validateArgs(args: any): void {
    if (!args.url) {
      throw new Error('url parameter is required');
    }

    try {
      void new URL(args.url);
    } catch {
      throw new Error('url must be a valid URL');
    }

    if (args.pauseOnExceptions && !['none', 'uncaught', 'all'].includes(args.pauseOnExceptions)) {
      throw new Error('pauseOnExceptions must be "none", "uncaught", or "all"');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const agentId = args.agentId || context?.agentId;
    if (!agentId) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'Agent ID is required for browser session management',
          },
        ],
        isError: true,
      };
      return { result, skipAutomaticCapture: true };
    }

    const browserId =
      typeof args?.browserId === 'string' && args.browserId.trim().length > 0
        ? args.browserId.trim()
        : context?.browserId && context.browserId.trim().length > 0
          ? context.browserId.trim()
          : undefined;
    const contextSessionId = context?.sessionId;
    let sessionId = this.browserService.resolveSessionIdForAgent(
      agentId,
      contextSessionId,
      browserId
    );
    if (!sessionId) {
      sessionId = this.browserService.generateSessionId();
    }

    const timeoutCap = BrowserService.DEFAULT_NAVIGATION_TIMEOUT_MS;
    const timeoutMs =
      typeof args.timeout_ms === 'number'
        ? Math.max(1000, Math.min(args.timeout_ms, timeoutCap))
        : timeoutCap;

    // Always use Playwright (chrome runtime) for debugging - never OSA.
    // Chrome refuses to expose CDP on real user profiles for security, so we
    // need the isolated sandbox Playwright launches in order to attach.
    const navigationOptions: BrowserSecurityOptions = {
      browserProfileId: args.browserProfileId,
      displayNumber: args.displayNumber,
      timeoutMs,
      runtime: 'chrome', // Force Playwright, not OSA
      forkProfile: false, // Don't fork - use fresh sandboxed profile
      startInFocus: true, // Bring to front for debugging
    };

    try {
      // Navigate using Playwright
      const navigationResult = await this.browserService.navigateToUrl(
        sessionId,
        browserId,
        args.url,
        navigationOptions,
        agentId
      );

      if (!navigationResult.success) {
        const failureMessage =
          navigationResult.error ?? 'Navigation failed. Please verify the URL or try again.';
        console.error(`❌ [NavigateWithDebugger] Navigation error: ${failureMessage}`);
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `Navigation with debugger failed: ${failureMessage}`,
            },
          ],
          isError: true,
          _meta: {
            action: 'navigate_with_debugger',
            sessionId,
            browserId,
            agentId,
          },
        };
        return { result, sessionId, captureUrl: args.url, skipAutomaticCapture: true };
      }

      const resolvedSessionId = navigationResult.sessionId || sessionId;

      // Get the internal session ID for debugger management
      const internalSessionId = this.browserService.getInternalSessionId(
        resolvedSessionId,
        browserId
      );

      if (!internalSessionId) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: 'Navigation succeeded but could not find internal session for debugging. Try navigating again.',
            },
          ],
          isError: true,
        };
        return { result, sessionId: resolvedSessionId, skipAutomaticCapture: true };
      }

      // Get the stream ID if available
      const streamId = this.browserService.getStreamIdForSession(internalSessionId);

      // Initialize the debugger session
      const debuggerSession = await this.browserService.getDebuggerSession(internalSessionId, {
        agentId,
        sessionId: resolvedSessionId,
        browserId,
        streamId,
      });

      if (!debuggerSession) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `Navigation succeeded to ${navigationResult.url} but debugger could not be initialized. The page may have loaded before debugging was ready.`,
            },
          ],
          isError: false,
          _meta: {
            action: 'navigate_with_debugger',
            browserId,
            url: navigationResult.url,
            title: navigationResult.title,
            debuggerEnabled: false,
          },
        };
        return { result, sessionId: resolvedSessionId, captureUrl: navigationResult.url };
      }

      // Configure pause on exceptions if requested
      const pauseOnExceptions = args.pauseOnExceptions || 'none';
      if (pauseOnExceptions !== 'none') {
        await this.browserService.setDebuggerPauseOnExceptions(
          internalSessionId,
          pauseOnExceptions
        );
      }

      // Get script count for summary
      const scripts = this.browserService.getDebuggerScripts(internalSessionId);
      const scriptCount = scripts.length;
      const jsScripts = scripts.filter(s => s.url.endsWith('.js') || s.url.includes('.js?'));

      const reasonText = extractReasonFromArgs(args, '') || null;
      const toolReason = reasonText
        ? reasonText
        : navigationResult.url
          ? `Debug: ${navigationResult.url}`
          : 'Navigate with debugger';

      const summaryLines = [
        `✅ Navigated to ${navigationResult.url || args.url}`,
        '',
        `Title: ${navigationResult.title || '(loading...)'}`,
        `Browser ID: ${browserId}`,
        `Session: ${resolvedSessionId}`,
        '',
        '🐛 **JavaScript Debugging ENABLED**',
        '',
        `Scripts loaded: ${scriptCount} total (${jsScripts.length} .js files)`,
        `Pause on exceptions: ${pauseOnExceptions}`,
        '',
        'Available debugger commands:',
        '• p1_browser_debugger_list_scripts - List all loaded scripts',
        '• p1_browser_debugger_add_breakpoint - Set a breakpoint',
        '• p1_browser_debugger_get_call_stack - View call stack (when paused)',
        '• p1_browser_debugger_evaluate - Evaluate expression',
        '',
        '⚠️ Note: This is a sandboxed profile without your cookies/logins.',
      ];

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: summaryLines.join('\n'),
          },
        ],
        isError: false,
        _meta: {
          action: 'navigate_with_debugger',
          browserId,
          url: navigationResult.url,
          title: navigationResult.title,
          toolReason,
          debuggerEnabled: true,
          scriptCount,
          pauseOnExceptions,
          internalSessionId,
        },
        metadata: {
          browserId,
          url: navigationResult.url,
          title: navigationResult.title,
          toolReason,
          debuggerEnabled: true,
          scriptCount,
          pauseOnExceptions,
        },
      };

      return {
        result,
        sessionId: resolvedSessionId,
        captureUrl: navigationResult.url,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`❌ [NavigateWithDebugger] Error: ${errorMessage}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Navigation with debugger failed: ${errorMessage}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'navigate_with_debugger',
          sessionId,
          browserId,
          agentId,
        },
      };
      return { result, sessionId, captureUrl: args.url, skipAutomaticCapture: true };
    }
  }
}
