import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';

/**
 * Navigate with Network Logs tool - specifically for OSA browser sessions
 *
 * This tool quits Chrome and relaunches it with --log-net-log to capture
 * full network traffic. It requires explicit user approval because it
 * will close any existing Chrome windows.
 */
@singleton()
export class NavigateWithNetworkLogsTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_navigate_with_network_logs';
  }

  get name(): string {
    return 'p1_browser_navigate_with_network_logs';
  }

  get description(): string {
    return [
      'Navigate to a URL using your native Chrome browser with full network traffic logging enabled.',
      '',
      '⚠️ **WARNING: This will close ALL existing Chrome windows and tabs! Avoid using this if the user has any windows open.**',
      '',
      'This tool is designed for OSA (AppleScript) browser sessions on macOS where you need',
      'complete network request/response data. It works by:',
      '1. Quitting Chrome completely (closing all windows)',
      '2. Relaunching Chrome with --log-net-log to capture all network traffic',
      '3. Navigating to your requested URL',
      '',
      'Use this when you need to:',
      '- Debug API requests and responses',
      '- Capture authentication flows',
      '- Analyze network performance',
      '- See full request/response headers and bodies',
      '',
      'Network logs are saved to the session directory and can be retrieved via getNetworkLogs().',
      '',
      'For regular browsing without network capture, use the standard navigate tool instead.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Navigate with full network logging (closes Chrome!)';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web', 'Network', 'Debug'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    // NEVER auto-execute - this closes all Chrome windows!
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        windowId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. When omitted, a new windowId is generated automatically.',
        },
        url: {
          type: 'string',
          description: 'The URL to navigate to',
        },
      },
      required: ['url'],
    };
  }

  /**
   * Custom approval UI warning for this tool
   */
  get approvalWarning(): string {
    return '⚠️ This will CLOSE all Chrome windows and tabs to enable network logging. Save your work first!';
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

    // This tool only works on macOS with OSA browser
    if (process.platform !== 'darwin') {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'This tool is only available on macOS. Use the standard navigate tool on other platforms.',
          },
        ],
        isError: true,
      };
      return { result, skipAutomaticCapture: true };
    }

    const windowId =
      typeof args?.windowId === 'string' && args.windowId.trim().length > 0
        ? args.windowId.trim()
        : typeof args?.windowId === 'number'
          ? String(args.windowId)
          : context?.windowId && context.windowId.trim().length > 0
            ? context.windowId.trim()
            : undefined;
    const contextSessionId = context?.sessionId;
    let sessionId = this.browserService.resolveSessionIdForAgent(
      agentId,
      contextSessionId,
      windowId
    );
    if (!sessionId) {
      sessionId = this.browserService.generateSessionId();
    }

    try {
      // Use the OSA browser with network logging enabled
      const navigationResult = await this.browserService.navigateWithDesktopAutomationNetworkLogs(
        sessionId,
        windowId,
        args.url,
        agentId
      );

      if (!navigationResult.success) {
        const failureMessage =
          navigationResult.error ??
          'Navigation with network logging failed. Chrome may not have restarted properly.';
        console.error(`❌ [NavigateWithNetworkLogs] Error: ${failureMessage}`);
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `Navigation with network logging failed: ${failureMessage}`,
            },
          ],
          isError: true,
          _meta: {
            action: 'navigate_with_network_logs',
            sessionId,
            windowId,
            agentId,
          },
        };
        return { result, sessionId, captureUrl: args.url, skipAutomaticCapture: true };
      }

      const resolvedBrowserId =
        typeof navigationResult.windowId === 'string' && navigationResult.windowId.trim().length > 0
          ? navigationResult.windowId.trim()
          : windowId;
      if (context && resolvedBrowserId) {
        (context as ToolExecutionContext).windowId = resolvedBrowserId;
      }

      const reasonText = extractReasonFromArgs(args, '') || null;
      const toolReason = reasonText
        ? reasonText
        : navigationResult.url
          ? `Navigate with network logs: ${navigationResult.url}`
          : 'Navigate with network logs';

      const summaryLines = [
        `✅ Navigated to ${navigationResult.url || args.url}`,
        '',
        `Title: ${navigationResult.title || '(loading...)'}`,
        `Browser ID: ${resolvedBrowserId ?? '(pending)'}`,
        `Session: ${sessionId}`,
        '',
        '📡 Network logging is ACTIVE for this session.',
        `Network log path: ${navigationResult.netLogPath || '(pending)'}`,
        '',
        'All network requests will be captured. When you close this session,',
        'the network logs will be available via getNetworkLogs().',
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
          action: 'navigate_with_network_logs',
          windowId: resolvedBrowserId,
          url: navigationResult.url,
          title: navigationResult.title,
          toolReason,
          netLogPath: navigationResult.netLogPath,
          networkLoggingActive: true,
        },
        metadata: {
          windowId: resolvedBrowserId,
          url: navigationResult.url,
          title: navigationResult.title,
          toolReason,
          netLogPath: navigationResult.netLogPath,
          networkLoggingActive: true,
        },
      };

      return {
        result,
        sessionId,
        captureUrl: navigationResult.url,
        skipAutomaticCapture: true, // OSA doesn't use Playwright capture
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Navigation with network logging failed: ${errorMessage}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'navigate_with_network_logs',
          sessionId,
          windowId,
          agentId,
        },
      };
      return { result, sessionId, captureUrl: args.url, skipAutomaticCapture: true };
    }
  }
}
