import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { OSABrowserService } from '../osa-browser-service';
import {
  BaseOSABrowserTool,
  OSABrowserToolRunResult,
  extractReasonFromArgs,
} from '../base-osa-browser-tool';

/**
 * OSA Execute JavaScript Tool - Execute JS in browser via AppleScript
 */
export class OSAExecuteJavaScriptTool extends BaseOSABrowserTool {
  constructor(osaBrowserService: OSABrowserService) {
    super(osaBrowserService);
  }

  get id(): string {
    return 'p1_osa_browser_execute_javascript';
  }

  get name(): string {
    return 'p1_osa_browser_execute_javascript';
  }

  get displayName(): string {
    return 'OSA Browser Execute JavaScript';
  }

  get description(): string {
    return [
      'Execute JavaScript code in the browser using AppleScript.',
      '',
      'For Chrome: Requires "Allow JavaScript from Apple Events" to be enabled.',
      'Go to View > Developer > Allow JavaScript from Apple Events.',
      '',
      'For Safari: JavaScript execution works natively.',
      '',
      'Common use cases:',
      '- Find element coordinates: document.querySelector("button").getBoundingClientRect()',
      '- Extract data: document.title, document.body.innerText',
      '- Interact with page: document.querySelector("input").value = "test"',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Execute JavaScript in the browser';
  }

  get categories(): string[] {
    return ['OSA Browser', 'Automation', 'JavaScript'];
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
        code: {
          type: 'string',
          description: 'JavaScript code to execute in the browser context',
        },
        browserId: {
          type: 'string',
          description: 'Browser session identifier',
        },
        browserType: {
          type: 'string',
          enum: ['chrome', 'safari', 'firefox', 'edge'],
          description: 'Which browser to use (default: chrome)',
          default: 'chrome',
        },
      },
      required: ['code'],
    };
  }

  validateArgs(args: any): void {
    if (!args.code || typeof args.code !== 'string') {
      throw new Error('code parameter is required and must be a string');
    }
  }

  protected async executeWithOSABrowser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<OSABrowserToolRunResult> {
    try {
      const { agentId, browserId, browserType, session } = await this.resolveSession(
        args,
        context,
        {
          required: true,
        }
      );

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

      const jsResult = await this.osaBrowserService.executeJavaScript(
        session.sessionId,
        args.code,
        browserType
      );

      if (!jsResult.success) {
        // Check if it's a Chrome JS access error
        if (jsResult.error?.includes('JavaScript from Apple Events')) {
          return {
            result: {
              content: [
                {
                  type: 'text',
                  text: `❌ JavaScript execution failed: ${jsResult.error}\n\nTo enable JavaScript execution in Chrome:\n1. Open Chrome\n2. Go to View > Developer > Allow JavaScript from Apple Events\n3. Check the option to enable it\n\nAlternatively, use Safari which supports JavaScript execution natively.`,
                },
              ],
              isError: true,
              _meta: {
                action: 'osa_execute_javascript',
                sessionId: session.sessionId,
                browserId,
                browserType,
                requiresSetup: true,
              },
            },
            sessionId: session.sessionId,
          };
        }

        return {
          result: {
            content: [
              {
                type: 'text',
                text: `JavaScript execution failed: ${jsResult.error}`,
              },
            ],
            isError: true,
            _meta: {
              action: 'osa_execute_javascript',
              sessionId: session.sessionId,
              browserId,
              browserType,
            },
          },
          sessionId: session.sessionId,
        };
      }

      const reasonText = extractReasonFromArgs(args, '');
      const resultPreview =
        typeof jsResult.result === 'string'
          ? jsResult.result.substring(0, 500)
          : JSON.stringify(jsResult.result)?.substring(0, 500) || 'undefined';

      return {
        result: {
          content: [
            {
              type: 'text',
              text: `JavaScript executed successfully.\n\nResult:\n${resultPreview}`,
            },
          ],
          isError: false,
          _meta: {
            action: 'osa_execute_javascript',
            browserId,
            browserType,
            sessionId: session.sessionId,
            toolReason: reasonText || 'Execute JavaScript',
          },
          metadata: {
            result: jsResult.result,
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
              text: `JavaScript execution failed: ${errorMessage}`,
            },
          ],
          isError: true,
        },
      };
    }
  }
}
