import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { type BrowserSecurityOptions, BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';
/**
 * Navigate tool - navigates to a URL and captures page data
 */
@singleton()
export class NavigateTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_navigate';
  }

  get name(): string {
    return 'p1_browser_navigate';
  }

  get displayName(): string {
    return 'Navigate to URL';
  }

  get description(): string {
    return [
      "Navigate to a URL and capture page data. Creates a new browser session if one doesn't exist. This forks the browser profile and storage it has. If the user needs to persist a login, hint to the user to open the browser profile under the security tab and have the user login.",
      '',
      'This tool automatically captures:',
      '- Complete Playwright trace (network traffic, console logs, DOM snapshots, user actions)',
      '- Page HTML and metadata',
      '',
      'The response includes paths to captured data:',
      '- capturePath: Directory containing all capture files',
      '- consoleLogsPath: Browser console output (JSON file)',
      '- traceZipPath: Complete Playwright trace ZIP (when available)',
      'IMPORTANT: To extract network requests or other data from the page:',
      '1. Look for `trace-*.zip` files in the capturePath directory',
      '2. Use terminal commands to extract data: `unzip -p trace-*.zip trace.network | jq \' .events[] | select(.method == \\"GET\\") \'`',
      '3. The trace ZIP contains: network requests/responses, console logs, DOM snapshots, screenshots, and user action timeline',
      '4. This is more reliable than using execute_javascript to scrape the rendered page.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Navigate to websites and collect traces';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    return false; // Requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. When omitted, a new browserId is generated automatically. Reuse the returned browserId to keep working with the same browser session.',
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
        start_capture: {
          type: 'boolean',
          description:
            'When true, automatically begin a manual capture after navigation. Call p1_browser_stop_capture later to collect artifacts.',
        },
        initialCookies: {
          type: 'array',
          description:
            'Optional cookies to pre-load before navigation (useful for bypassing MFA or CAPTCHA challenges). Each cookie must include at least a name, value, and either a domain or URL.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              value: { type: 'string' },
              domain: { type: 'string' },
              path: { type: 'string' },
              url: { type: 'string' },
              expires: { type: 'number' },
              httpOnly: { type: 'boolean' },
              secure: { type: 'boolean' },
              sameSite: {
                type: 'string',
                enum: ['Strict', 'Lax', 'None'],
              },
            },
            required: ['name', 'value'],
          },
        },
      },
      required: ['url'],
    };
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

    const browserId =
      typeof args.browserId === 'string' && args.browserId.trim().length > 0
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

    const navigationOptions: BrowserSecurityOptions = {
      browserProfileId: args.browserProfileId,
      displayNumber: args.displayNumber,
      timeoutMs,
      runtime: 'chrome',
      forkProfile: true,
      initialCookies: Array.isArray(args.initialCookies) ? args.initialCookies : undefined,
    };

    try {
      const navigationResult = await this.browserService.navigateToUrl(
        sessionId,
        browserId,
        args.url,
        navigationOptions,
        agentId
      );

      if (!navigationResult.success) {
        const failureMessage =
          navigationResult.error ??
          'Navigation failed. Please verify the URL or try again with a new session.';
        console.error(`❌ [Navigate] Navigation error: ${failureMessage}`);
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `Navigation failed: ${failureMessage}`,
            },
          ],
          isError: true,
          _meta: {
            action: 'navigate',
            sessionId,
            browserId,
            agentId,
          },
        };
        return { result, sessionId, captureUrl: args.url, skipAutomaticCapture: true };
      }

      const resolvedSessionId = navigationResult.sessionId || sessionId;
      const resolvedBrowserId =
        typeof navigationResult.windowId === 'string' && navigationResult.windowId.trim().length > 0
          ? navigationResult.windowId.trim()
          : browserId;
      if (context && resolvedBrowserId) {
        (context as ToolExecutionContext).browserId = resolvedBrowserId;
      }
      const { metadata, preview: metadataPreview } =
        await this.browserService.getLightweightMetadata(resolvedSessionId, {
          url: navigationResult.url,
          title: navigationResult.title,
          agentId,
          browserId: resolvedBrowserId,
        });

      const metadataRecord = metadata as unknown as Record<string, unknown>;
      if (resolvedBrowserId) {
        metadataRecord.browserId = resolvedBrowserId;
      }

      const stats = metadata.sessionStats;
      const consoleErrorCount =
        metadata.pageOverview?.activity?.consoleLogs?.filter((log: any) => log.type === 'error')
          .length || 0;

      const initiatedByUser = args?.initiatedBy === 'user';
      if (initiatedByUser) {
        metadata.source = 'user';
      } else if (!metadata.source) {
        metadata.source = 'automation';
      }

      const startCaptureRequested = args?.start_capture === true;
      if (startCaptureRequested) {
        await this.browserService.startManualCaptureSession(resolvedSessionId);
      }

      const reasonText = extractReasonFromArgs(args, '') || null;

      const summary = this.buildBrowserActionSummary({
        actionLabel: 'Navigate',
        browserId: resolvedBrowserId,
        metadata,
        url: navigationResult.url,
        title: navigationResult.title,
        metadataPreview,
        reasonText,
        detailLines: [
          `Console logs captured: ${stats.consoleLogs}`,
          `Console errors observed: ${consoleErrorCount}`,
        ],
      });

      let summaryMessage = summary.message;
      if (startCaptureRequested) {
        summaryMessage +=
          '\n\n📸 Manual capture activated. Run p1_browser_stop_capture when you want to collect the artifacts.';
      }

      const navigationSummary =
        navigationResult.url && navigationResult.url.trim().length > 0
          ? `Navigated to ${navigationResult.url}`
          : 'Navigation completed.';

      // Build toolReason: prefer explicit reason, otherwise show URL
      const toolReason = reasonText
        ? reasonText
        : navigationResult.url
          ? `Navigate: ${navigationResult.url}`
          : 'Navigate';

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: navigationSummary,
          },
          {
            type: 'text',
            text: summaryMessage,
          },
        ],
        isError: false,
        _meta: {
          action: 'navigate',
          browserId: resolvedBrowserId,
          url: navigationResult.url,
          title: navigationResult.title,
          toolReason,
          manualCaptureActive: startCaptureRequested || undefined,
          resources: summary.resources,
        },
        metadata: {
          browserId: resolvedBrowserId,
          url: navigationResult.url,
          title: navigationResult.title,
          toolReason,
          resources: summary.resources,
        },
      };

      return {
        result,
        sessionId: resolvedSessionId,
        captureUrl: navigationResult.url,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Navigation failed: ${errorMessage}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'navigate',
          sessionId,
          browserId,
          agentId,
        },
      };
      return { result, sessionId, captureUrl: args.url, skipAutomaticCapture: true };
    }
  }
}
