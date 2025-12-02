import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { OSABrowserService } from '../osa-browser-service';
import {
  BaseOSABrowserTool,
  OSABrowserToolRunResult,
  extractReasonFromArgs,
} from '../base-osa-browser-tool';

/**
 * OSA Click Tool - Click at coordinates using CoreGraphics
 */
export class OSAClickTool extends BaseOSABrowserTool {
  constructor(osaBrowserService: OSABrowserService) {
    super(osaBrowserService);
  }

  get id(): string {
    return 'p1_osa_browser_click';
  }

  get name(): string {
    return 'p1_osa_browser_click';
  }

  get displayName(): string {
    return 'OSA Browser Click';
  }

  get description(): string {
    return [
      'Click at specific screen coordinates in the browser.',
      '',
      'Use execute_javascript first to find element coordinates:',
      'document.querySelector("button").getBoundingClientRect()',
      '',
      'Supports left click, right click, and double click.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Click at coordinates in browser';
  }

  get categories(): string[] {
    return ['OSA Browser', 'Automation', 'Input'];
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
        x: {
          type: 'number',
          description: 'X coordinate (pixels from left edge)',
        },
        y: {
          type: 'number',
          description: 'Y coordinate (pixels from top edge)',
        },
        clickType: {
          type: 'string',
          enum: ['left', 'right', 'double'],
          description: 'Type of click (default: left)',
          default: 'left',
        },
        browserId: {
          type: 'string',
          description: 'Browser session identifier',
        },
      },
      required: ['x', 'y'],
    };
  }

  validateArgs(args: any): void {
    if (typeof args.x !== 'number' || typeof args.y !== 'number') {
      throw new Error('x and y coordinates are required and must be numbers');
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

      const clickType = args.clickType || 'left';
      await this.osaBrowserService.clickAtCoordinates(session.sessionId, args.x, args.y, clickType);

      const reasonText = extractReasonFromArgs(args, '');

      return {
        result: {
          content: [
            {
              type: 'text',
              text: `Clicked at (${args.x}, ${args.y}) with ${clickType} click`,
            },
          ],
          isError: false,
          _meta: {
            action: 'osa_click',
            browserId,
            browserType,
            sessionId: session.sessionId,
            x: args.x,
            y: args.y,
            clickType,
            toolReason: reasonText || `Click at (${args.x}, ${args.y})`,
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
              text: `Click failed: ${errorMessage}`,
            },
          ],
          isError: true,
        },
      };
    }
  }
}
