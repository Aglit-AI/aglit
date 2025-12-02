import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { OSABrowserService } from '../osa-browser-service';
import { BaseOSABrowserTool, OSABrowserToolRunResult } from '../base-osa-browser-tool';

/**
 * OSA Get Page Info Tool - Get current URL and title
 */
export class OSAGetPageInfoTool extends BaseOSABrowserTool {
  constructor(osaBrowserService: OSABrowserService) {
    super(osaBrowserService);
  }

  get id(): string {
    return 'p1_osa_browser_get_page_info';
  }

  get name(): string {
    return 'p1_osa_browser_get_page_info';
  }

  get displayName(): string {
    return 'OSA Browser Get Page Info';
  }

  get description(): string {
    return 'Get the current URL and title of the browser page.';
  }

  get shortDescription(): string {
    return 'Get current page URL and title';
  }

  get categories(): string[] {
    return ['OSA Browser', 'Automation', 'Info'];
  }

  get providerId(): string {
    return 'osa-browser';
  }

  get autoExecute(): boolean {
    return true; // Safe read operation
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        browserId: {
          type: 'string',
          description: 'Browser session identifier',
        },
        browserType: {
          type: 'string',
          enum: ['chrome', 'safari', 'firefox', 'edge'],
          description: 'Which browser to query (default: chrome)',
          default: 'chrome',
        },
      },
      required: [],
    };
  }

  protected async executeWithOSABrowser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<OSABrowserToolRunResult> {
    try {
      const { browserId, browserType, session } = await this.resolveSession(args, context, {
        required: true,
      });

      if (!session) {
        return {
          result: {
            content: [
              {
                type: 'text',
                text: 'No active OSA browser session. Run osa_browser_navigate first.',
              },
            ],
            isError: true,
          },
        };
      }

      const url = await this.osaBrowserService.getCurrentUrl(session.sessionId, browserType);
      const title = await this.osaBrowserService.getCurrentTitle(session.sessionId, browserType);

      return {
        result: {
          content: [
            {
              type: 'text',
              text: `**Current Page**\n• URL: ${url || 'Unknown'}\n• Title: ${title || 'Untitled'}`,
            },
          ],
          isError: false,
          _meta: {
            action: 'osa_get_page_info',
            browserId,
            browserType,
            sessionId: session.sessionId,
            url,
            title,
          },
          metadata: {
            url,
            title,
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
              text: `Get page info failed: ${errorMessage}`,
            },
          ],
          isError: true,
        },
      };
    }
  }
}
