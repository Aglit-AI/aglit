import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { OSABrowserService } from '../osa-browser-service';
import { BaseOSABrowserTool, OSABrowserToolRunResult } from '../base-osa-browser-tool';

/**
 * OSA Enable JS Access Tool - Enable JavaScript from Apple Events in Chrome
 */
export class OSAEnableJSAccessTool extends BaseOSABrowserTool {
  constructor(osaBrowserService: OSABrowserService) {
    super(osaBrowserService);
  }

  get id(): string {
    return 'p1_osa_browser_enable_js_access';
  }

  get name(): string {
    return 'p1_osa_browser_enable_js_access';
  }

  get displayName(): string {
    return 'OSA Browser Enable JS Access';
  }

  get description(): string {
    return [
      'Enable "Allow JavaScript from Apple Events" in Chrome.',
      '',
      'This uses System Events to navigate the Chrome menu and toggle the setting.',
      'Required for JavaScript execution via AppleScript in Chrome.',
      '',
      'Note: This requires Accessibility permissions for Aglit AI.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Enable Chrome JS access via menu';
  }

  get categories(): string[] {
    return ['OSA Browser', 'Automation', 'Setup'];
  }

  get providerId(): string {
    return 'osa-browser';
  }

  get autoExecute(): boolean {
    return false; // Requires user approval as it changes browser settings
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {},
      required: [],
    };
  }

  protected async executeWithOSABrowser(
    _args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<OSABrowserToolRunResult> {
    try {
      const success = await this.osaBrowserService.enableChromeJavaScriptAccess();

      if (success) {
        return {
          result: {
            content: [
              {
                type: 'text',
                text: '✅ Successfully toggled "Allow JavaScript from Apple Events" in Chrome.\n\nYou can now use the execute_javascript tool.',
              },
            ],
            isError: false,
            _meta: {
              action: 'osa_enable_js_access',
              success: true,
            },
          },
        };
      } else {
        return {
          result: {
            content: [
              {
                type: 'text',
                text: '❌ Failed to toggle Chrome JavaScript access. Please enable it manually:\n\n1. Open Chrome\n2. Go to View > Developer > Allow JavaScript from Apple Events',
              },
            ],
            isError: true,
          },
        };
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        result: {
          content: [
            {
              type: 'text',
              text: `Enable JS access failed: ${errorMessage}\n\nPlease enable it manually:\n1. Open Chrome\n2. Go to View > Developer > Allow JavaScript from Apple Events`,
            },
          ],
          isError: true,
        },
      };
    }
  }
}
