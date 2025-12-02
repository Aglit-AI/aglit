import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { OSABrowserService } from '../osa-browser-service';
import { BaseOSABrowserTool, OSABrowserToolRunResult } from '../base-osa-browser-tool';

/**
 * OSA Close Browser Tool - Close browser session
 */
export class OSACloseBrowserTool extends BaseOSABrowserTool {
  constructor(osaBrowserService: OSABrowserService) {
    super(osaBrowserService);
  }

  get id(): string {
    return 'p1_osa_browser_close';
  }

  get name(): string {
    return 'p1_osa_browser_close';
  }

  get displayName(): string {
    return 'OSA Browser Close';
  }

  get description(): string {
    return 'Close an OSA browser session. Does not close the actual browser application.';
  }

  get shortDescription(): string {
    return 'Close browser session';
  }

  get categories(): string[] {
    return ['OSA Browser', 'Automation', 'Session'];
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
        browserId: {
          type: 'string',
          description: 'Browser session identifier',
        },
        closeAll: {
          type: 'boolean',
          description: 'Close all sessions (default: false)',
          default: false,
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
      if (args.closeAll) {
        await this.osaBrowserService.closeAllSessions();
        return {
          result: {
            content: [
              {
                type: 'text',
                text: 'All OSA browser sessions closed.',
              },
            ],
            isError: false,
            _meta: {
              action: 'osa_close_browser',
              closeAll: true,
            },
          },
        };
      }

      const { session } = await this.resolveSession(args, context, { required: false });

      if (!session) {
        return {
          result: {
            content: [
              {
                type: 'text',
                text: 'No active OSA browser session to close.',
              },
            ],
            isError: false,
          },
        };
      }

      await this.osaBrowserService.closeSession(session.sessionId);

      return {
        result: {
          content: [
            {
              type: 'text',
              text: `OSA browser session ${session.sessionId} closed.`,
            },
          ],
          isError: false,
          _meta: {
            action: 'osa_close_browser',
            sessionId: session.sessionId,
          },
        },
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        result: {
          content: [
            {
              type: 'text',
              text: `Close browser failed: ${errorMessage}`,
            },
          ],
          isError: true,
        },
      };
    }
  }
}
