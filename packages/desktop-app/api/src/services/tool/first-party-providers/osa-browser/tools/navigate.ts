import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { OSABrowserService } from '../osa-browser-service';
import {
  BaseOSABrowserTool,
  OSABrowserToolRunResult,
  extractReasonFromArgs,
} from '../base-osa-browser-tool';

/**
 * OSA Navigate Tool - Navigate to a URL using AppleScript
 */
export class OSANavigateTool extends BaseOSABrowserTool {
  constructor(osaBrowserService: OSABrowserService) {
    super(osaBrowserService);
  }

  get id(): string {
    return 'p1_osa_browser_navigate';
  }

  get name(): string {
    return 'p1_osa_browser_navigate';
  }

  get displayName(): string {
    return 'OSA Browser Navigate';
  }

  get description(): string {
    return [
      'Navigate to a URL using native macOS AppleScript browser automation.',
      '',
      "**No-Sandbox Browser Profile**: This tool uses the user's actual browser",
      'with their existing logins, cookies, and extensions. Unlike the sandboxed',
      'Playwright browser, this gives access to authenticated sessions.',
      '',
      "Supports Chrome, Safari, Firefox, and Edge. By default, uses the user's",
      'system default browser. Specify browserType to override.',
      '',
      'Note: For Chrome, you may need to enable "Allow JavaScript from Apple Events"',
      'in View > Developer menu for JavaScript execution to work.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Navigate to a URL using AppleScript';
  }

  get categories(): string[] {
    return ['OSA Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'osa-browser';
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        url: {
          type: 'string',
          description: 'The URL to navigate to',
        },
        browserType: {
          type: 'string',
          enum: ['chrome', 'safari', 'firefox', 'edge'],
          description: 'Which browser to use. If not specified, uses the system default browser.',
        },
        browserId: {
          type: 'string',
          description: 'Optional identifier for the browser session',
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
      new URL(args.url);
    } catch {
      throw new Error('url must be a valid URL');
    }
  }

  protected async executeWithOSABrowser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<OSABrowserToolRunResult> {
    const agentId = args.agentId || context?.agentId;
    if (!agentId) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: 'Agent ID is required for OSA browser session management',
            },
          ],
          isError: true,
        },
      };
    }

    const browserId = this.getBrowserId(args, context);
    const browserType = await this.resolveBrowserType(args);
    const sessionId = context?.sessionId || this.osaBrowserService.generateSessionId();

    try {
      // Get or create session
      const session = await this.osaBrowserService.getOrCreateSession(
        sessionId,
        browserId,
        agentId,
        browserType
      );

      // Navigate to URL
      const navigationResult = await this.osaBrowserService.navigateToUrl(
        session.sessionId,
        args.url,
        browserType
      );

      if (!navigationResult.success) {
        return {
          result: {
            content: [
              {
                type: 'text',
                text: `Navigation failed: ${navigationResult.error}`,
              },
            ],
            isError: true,
            _meta: {
              action: 'osa_navigate',
              sessionId: session.sessionId,
              browserId,
              browserType,
            },
          },
          sessionId: session.sessionId,
        };
      }

      const reasonText = extractReasonFromArgs(args, '');
      const summary = this.buildActionSummary({
        actionLabel: 'Navigate',
        browserId,
        browserType,
        url: navigationResult.url,
        title: navigationResult.title,
        reasonText,
      });

      const toolReason = reasonText || `Navigate: ${navigationResult.url}`;

      return {
        result: {
          content: [
            {
              type: 'text',
              text: `Navigated to ${navigationResult.url}`,
            },
            {
              type: 'text',
              text: summary,
            },
          ],
          isError: false,
          _meta: {
            action: 'osa_navigate',
            browserId,
            browserType,
            url: navigationResult.url,
            title: navigationResult.title,
            toolReason,
            sessionId: session.sessionId,
          },
          metadata: {
            browserId,
            browserType,
            url: navigationResult.url,
            title: navigationResult.title,
            toolReason,
          },
        },
        sessionId: session.sessionId,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        result: {
          content: [
            {
              type: 'text',
              text: `Navigation failed: ${errorMessage}`,
            },
          ],
          isError: true,
        },
      };
    }
  }
}
