import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { OSABrowserService } from '../osa-browser-service';
import {
  BaseOSABrowserTool,
  OSABrowserToolRunResult,
  extractReasonFromArgs,
} from '../base-osa-browser-tool';

/**
 * OSA Type Tool - Type text using System Events
 */
export class OSATypeTool extends BaseOSABrowserTool {
  constructor(osaBrowserService: OSABrowserService) {
    super(osaBrowserService);
  }

  get id(): string {
    return 'p1_osa_browser_type';
  }

  get name(): string {
    return 'p1_osa_browser_type';
  }

  get displayName(): string {
    return 'OSA Browser Type';
  }

  get description(): string {
    return [
      'Type text into the currently focused element in the browser.',
      '',
      'Click on an input field first to focus it, then use this tool to type.',
      '',
      'Special characters:',
      '- Use \\n for Enter/Return',
      '- Use \\t for Tab',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Type text in browser';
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
        text: {
          type: 'string',
          description: 'Text to type. Use \\n for Enter, \\t for Tab.',
        },
        pressEnter: {
          type: 'boolean',
          description: 'Press Enter after typing (default: false)',
          default: false,
        },
        browserId: {
          type: 'string',
          description: 'Browser session identifier',
        },
      },
      required: ['text'],
    };
  }

  validateArgs(args: any): void {
    if (typeof args.text !== 'string') {
      throw new Error('text parameter is required and must be a string');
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

      // Process escape sequences
      const textToType = args.text;
      const parts: string[] = [];
      let i = 0;

      while (i < textToType.length) {
        if (textToType[i] === '\\' && i + 1 < textToType.length) {
          const nextChar = textToType[i + 1];
          if (nextChar === 'n') {
            // Type accumulated text first
            if (parts.length > 0) {
              await this.osaBrowserService.typeText(session.sessionId, parts.join(''));
              parts.length = 0;
            }
            // Press Enter
            await this.osaBrowserService.pressKey(session.sessionId, 'enter');
            i += 2;
            continue;
          } else if (nextChar === 't') {
            if (parts.length > 0) {
              await this.osaBrowserService.typeText(session.sessionId, parts.join(''));
              parts.length = 0;
            }
            await this.osaBrowserService.pressKey(session.sessionId, 'tab');
            i += 2;
            continue;
          } else if (nextChar === 'r') {
            if (parts.length > 0) {
              await this.osaBrowserService.typeText(session.sessionId, parts.join(''));
              parts.length = 0;
            }
            await this.osaBrowserService.pressKey(session.sessionId, 'enter');
            i += 2;
            continue;
          }
        }
        parts.push(textToType[i]);
        i++;
      }

      // Type remaining text
      if (parts.length > 0) {
        await this.osaBrowserService.typeText(session.sessionId, parts.join(''));
      }

      // Press Enter if requested
      if (args.pressEnter) {
        await this.osaBrowserService.pressKey(session.sessionId, 'enter');
      }

      const reasonText = extractReasonFromArgs(args, '');
      const displayText = args.text.length > 50 ? args.text.substring(0, 50) + '...' : args.text;

      return {
        result: {
          content: [
            {
              type: 'text',
              text: `Typed: "${displayText}"${args.pressEnter ? ' (+ Enter)' : ''}`,
            },
          ],
          isError: false,
          _meta: {
            action: 'osa_type',
            browserId,
            browserType,
            sessionId: session.sessionId,
            toolReason: reasonText || `Type text`,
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
              text: `Type failed: ${errorMessage}`,
            },
          ],
          isError: true,
        },
      };
    }
  }
}
