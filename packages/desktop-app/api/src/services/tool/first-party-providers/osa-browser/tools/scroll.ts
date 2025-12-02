import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { OSABrowserService } from '../osa-browser-service';
import {
  BaseOSABrowserTool,
  OSABrowserToolRunResult,
  extractReasonFromArgs,
} from '../base-osa-browser-tool';

/**
 * OSA Scroll Tool - Scroll the browser page
 */
export class OSAScrollTool extends BaseOSABrowserTool {
  constructor(osaBrowserService: OSABrowserService) {
    super(osaBrowserService);
  }

  get id(): string {
    return 'p1_osa_browser_scroll';
  }

  get name(): string {
    return 'p1_osa_browser_scroll';
  }

  get displayName(): string {
    return 'OSA Browser Scroll';
  }

  get description(): string {
    return [
      'Scroll the browser page vertically or horizontally.',
      '',
      'Use deltaY for vertical scrolling:',
      '- Positive values scroll down',
      '- Negative values scroll up',
      '',
      'Use deltaX for horizontal scrolling:',
      '- Positive values scroll right',
      '- Negative values scroll left',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Scroll the browser page';
  }

  get categories(): string[] {
    return ['OSA Browser', 'Automation', 'Navigation'];
  }

  get providerId(): string {
    return 'osa-browser';
  }

  get autoExecute(): boolean {
    return true; // Safe read-like operation
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        deltaX: {
          type: 'number',
          description: 'Horizontal scroll amount (positive = right, negative = left)',
          default: 0,
        },
        deltaY: {
          type: 'number',
          description: 'Vertical scroll amount (positive = down, negative = up)',
          default: 0,
        },
        browserId: {
          type: 'string',
          description: 'Browser session identifier',
        },
      },
      required: [],
    };
  }

  validateArgs(args: any): void {
    if (args.deltaX === undefined && args.deltaY === undefined) {
      throw new Error('At least one of deltaX or deltaY is required');
    }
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

      const deltaX = args.deltaX || 0;
      const deltaY = args.deltaY || 0;

      await this.osaBrowserService.scroll(session.sessionId, deltaX, deltaY);

      const reasonText = extractReasonFromArgs(args, '');
      const scrollDescription = [];
      if (deltaY !== 0) {
        scrollDescription.push(`${deltaY > 0 ? 'down' : 'up'} ${Math.abs(deltaY)}px`);
      }
      if (deltaX !== 0) {
        scrollDescription.push(`${deltaX > 0 ? 'right' : 'left'} ${Math.abs(deltaX)}px`);
      }

      return {
        result: {
          content: [
            {
              type: 'text',
              text: `Scrolled ${scrollDescription.join(' and ')}`,
            },
          ],
          isError: false,
          _meta: {
            action: 'osa_scroll',
            browserId,
            browserType,
            sessionId: session.sessionId,
            deltaX,
            deltaY,
            toolReason: reasonText || `Scroll page`,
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
              text: `Scroll failed: ${errorMessage}`,
            },
          ],
          isError: true,
        },
      };
    }
  }
}
