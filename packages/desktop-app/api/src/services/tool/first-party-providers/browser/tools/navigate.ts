import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';

import { type BrowserSecurityOptions, BrowserService } from '../../../../core/browser-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { DEFAULT_BROWSER_TOOL_TIMEOUT_MS } from '../browser-provider';

/**
 * Navigate tool - navigates to a URL and captures page data
 */
@injectable()
export class NavigateTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_navigate';
  }

  get name(): string {
    return '1p_browser_navigate';
  }

  get description(): string {
    return "Navigate to a URL and capture page data. Creates a new browser session if one doesn't exist. This forks the browser profile and storage it has. If the user needs to persist a login, hint to the user to open the browser profile under the security tab and have the user login. This tool automatically captures:\n- Screenshot for visual analysis\n- Complete Playwright trace (network traffic, console logs, DOM snapshots, user actions)\n- Page HTML and metadata\n\nThe response includes paths to captured data:\n- `capturePath`: Directory containing all capture files\n- `screenshotPath`: Screenshot showing current page state  \n- `consoleLogsPath`: Browser console output (JSON file)\n- `traceZipPath`: Complete Playwright trace ZIP (when available)\n\nIMPORTANT: To extract network requests or other data from the page:\n1. Look for `trace-*.zip` files in the `capturePath` directory\n2. Use terminal commands to extract data: `unzip -p trace-*.zip trace.network | jq '.events[] | select(.method == \"GET\")'`\n3. The trace ZIP contains: network requests/responses, console logs, DOM snapshots, screenshots, and user action timeline\n4. This is more reliable than using execute_javascript to scrape the rendered page.";
  }

  get shortDescription(): string {
    return 'Navigate to websites and capture screenshots';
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

    const browserId = this.normalizeBrowserId(args.browserId ?? context?.browserId);
    const contextSessionId = context?.sessionId;
    let sessionId = this.browserService.resolveSessionIdForAgent(
      agentId,
      contextSessionId,
      browserId
    );
    if (!sessionId) {
      sessionId = this.browserService.generateSessionId();
    }

    const timeoutMs =
      typeof args.timeout_ms === 'number'
        ? Math.max(1000, Math.min(args.timeout_ms, 60000))
        : DEFAULT_BROWSER_TOOL_TIMEOUT_MS;

    const navigationOptions: BrowserSecurityOptions = {
      browserProfileId: args.browserProfileId,
      displayNumber: args.displayNumber,
      timeoutMs,
      runtime: 'chrome',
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
      const { metadata, preview: metadataPreview } =
        await this.browserService.getLightweightMetadata(resolvedSessionId, {
          url: navigationResult.url,
          title: navigationResult.title,
        });

      const metadataRecord = metadata as unknown as Record<string, unknown>;
      metadataRecord.browserId = browserId;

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

      const responsePayload = {
        summary: {
          success: true,
          sessionId: metadata.sessionId,
          browserId,
          title: navigationResult.title,
          url: navigationResult.url,
        },
        capture: {
          capturePath: metadata.capturePath,
          screenshotPath: metadata.screenshotPath,
          consoleLogsPath: metadata.consoleLogsPath,
          traceZipPath: metadata.traceZipPath,
          pageMetadataPath: metadata.paths.session.pageMetadataPath,
          hint: 'Use terminal commands to extract data from trace-*.zip files in capturePath',
        },
        stats: {
          consoleLogs: stats.consoleLogs,
          consoleErrors: consoleErrorCount,
          networkRequests: 'captured_via_tracing',
          viewport: metadata.pageOverview?.page?.viewport,
        },
        metadataPreview: metadataPreview || undefined,
        metadata,
      };

      const contentText = [
        'Navigation completed',
        '',
        `Title: ${navigationResult.title}`,
        `URL: ${navigationResult.url}`,
        `Browser ID: ${browserId}`,
        '',
        `Session: ${metadata.sessionId}`,
        '',
        '```json',
        JSON.stringify(responsePayload, null, 2),
        '```',
        metadataPreview ? `\n${metadataPreview}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const defaultBrowserHint =
        typeof args.browserId === 'string' && args.browserId.trim().length > 0
          ? ''
          : '\n\nTip: Save the `browserId` above and include it when calling other browser tools to continue using this browser session.';

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `${contentText}${defaultBrowserHint}`,
          },
        ],
        isError: false,
        metadata,
        _meta: {
          metadata,
          action: 'navigate',
          sessionId: metadata.sessionId,
          browserId,
          agentId: metadata.agentId,
          url: navigationResult.url,
          title: navigationResult.title,
          timestamp: metadata.timestamp,
          humanReadableContent: metadata.humanReadableContent,
          pageText: metadata.pageOverview?.pageText,
          stats: {
            consoleLogs: stats.consoleLogs,
            consoleErrors: consoleErrorCount,
            networkRequests: 'captured_via_tracing',
            viewport: metadata.pageOverview?.page?.viewport,
          },
          paths: {
            sessionPath: metadata.paths.session.sessionPath,
            capturePath: metadata.capturePath,
            screenshotPath: metadata.screenshotPath,
            consoleLogsPath: metadata.consoleLogsPath,
            traceZipPath: metadata.traceZipPath,
            pageMetadataPath: metadata.paths.session.pageMetadataPath,
          },
          responseText: contentText,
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
