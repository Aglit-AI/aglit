import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { OSABrowserService } from '../osa-browser-service';
import {
  BaseOSABrowserTool,
  OSABrowserToolRunResult,
  extractReasonFromArgs,
} from '../base-osa-browser-tool';

/**
 * OSA Screenshot Tool - Capture browser window screenshot
 */
export class OSAScreenshotTool extends BaseOSABrowserTool {
  constructor(osaBrowserService: OSABrowserService) {
    super(osaBrowserService);
  }

  get id(): string {
    return 'p1_osa_browser_screenshot';
  }

  get name(): string {
    return 'p1_osa_browser_screenshot';
  }

  get displayName(): string {
    return 'OSA Browser Screenshot';
  }

  get description(): string {
    return [
      'Capture a screenshot of the browser window.',
      '',
      'Uses the native macOS screencapture command to capture',
      'the browser window.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Capture browser screenshot';
  }

  get categories(): string[] {
    return ['OSA Browser', 'Automation', 'Capture'];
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
          description: 'Which browser to capture (default: chrome)',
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

      const screenshotResult = await this.osaBrowserService.captureScreenshot(
        session.sessionId,
        browserType
      );

      if (!screenshotResult.success) {
        return {
          result: {
            content: [
              {
                type: 'text',
                text: `Screenshot failed: ${screenshotResult.error}`,
              },
            ],
            isError: true,
          },
          sessionId: session.sessionId,
        };
      }

      const reasonText = extractReasonFromArgs(args, '');

      return {
        result: {
          content: [
            {
              type: 'text',
              text: `Screenshot captured: ${screenshotResult.path}`,
            },
          ],
          isError: false,
          _meta: {
            action: 'osa_screenshot',
            browserId,
            browserType,
            sessionId: session.sessionId,
            screenshotPath: screenshotResult.path,
            toolReason: reasonText || 'Capture screenshot',
          },
          metadata: {
            screenshotPath: screenshotResult.path,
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
              text: `Screenshot failed: ${errorMessage}`,
            },
          ],
          isError: true,
        },
      };
    }
  }
}
