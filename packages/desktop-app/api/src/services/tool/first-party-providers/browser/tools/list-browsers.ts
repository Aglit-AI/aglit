import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser/browser-automation-service';

/**
 * List Browsers tool - displays all open browser sessions across all browser types
 */
@singleton()
export class ListBrowsersTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_list_browsers';
  }

  get name(): string {
    return 'p1_browser_list_browsers';
  }

  get description(): string {
    return [
      'List all open browser sessions for the current agent, showing their browser IDs, URLs, and status.',
      'This helps you identify which browsers are available for interaction and their unique browser IDs.',
      '',
      'Each browser session has:',
      '- Browser ID: Unique identifier to target specific browser instances',
      '- Current URL: The page currently loaded in the browser',
      '- Title: The page title',
      "- Browser Type: Whether it's Playwright (sandboxed) or OSA (native macOS browser)",
      '',
      'Use the browser ID from this list when calling other browser tools to target a specific browser instance.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'List all open browser sessions';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    return true; // Safe read-only operation
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {},
      required: [],
    };
  }

  validateArgs(_args: any): void {
    // No arguments to validate
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    try {
      const agentId = this.resolveAgentId(args, context);

      // Get all browser sessions for this agent
      const browsers = await this.browserService.listBrowsersForAgent(agentId);

      if (browsers.length === 0) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `🌐 **No Browser Sessions Found**

Agent: ${agentId}

No browser sessions are currently open. Use the \`navigate\` tool to create a new browser session.`,
            },
          ],
          isError: false,
          _meta: {
            windowId: 'system',
            action: 'list_browsers',
            agentId,
            browsers: [],
            totalBrowsers: 0,
          },
        };
        return { result, skipAutomaticCapture: true };
      }

      // Format browser list
      const browsersList = browsers
        .map((browser, index) => {
          const browserType =
            browser.runtime === 'osa' ? '🍎 OSA (Native macOS)' : '🎭 Playwright (Sandboxed)';
          const url = browser.currentUrl || 'about:blank';
          const title = browser.title || 'Untitled';

          // Truncate long titles and URLs
          const truncatedTitle = title.length > 60 ? title.substring(0, 57) + '...' : title;
          const truncatedUrl = url.length > 80 ? url.substring(0, 77) + '...' : url;

          return `**${index + 1}. Browser ID**: \`${browser.windowId}\`
   ${browserType}
   📄 **Title**: ${truncatedTitle}
   🔗 **URL**: ${truncatedUrl}
   🆔 **Session**: ${browser.sessionId}`;
        })
        .join('\n\n');

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `🌐 **Open Browser Sessions**

Agent: ${agentId}
**Total Browsers**: ${browsers.length}

${browsersList}

**Next Steps**:
- Use any browser tool with the \`windowId\` parameter to target a specific browser
- Example: \`navigate\` with \`windowId: "${browsers[0].windowId}"\` to navigate in browser #1
- Use \`close_browser\` to close a specific browser session`,
          },
        ],
        isError: false,
        _meta: {
          windowId: 'system',
          action: 'list_browsers',
          agentId,
          browsers: browsers.map(b => ({
            windowId: b.windowId,
            sessionId: b.sessionId,
            url: b.currentUrl,
            title: b.title,
            runtime: b.runtime,
          })),
          totalBrowsers: browsers.length,
        },
      };
      return { result, skipAutomaticCapture: true };
    } catch (error) {
      const agentId = args.agentId || context?.agentId || 'unknown';
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Failed to list browsers: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          windowId: 'system',
          action: 'list_browsers',
          agentId,
        },
      };
      return {
        result,
        skipAutomaticCapture: true,
      };
    }
  }
}
