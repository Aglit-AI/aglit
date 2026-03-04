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

  get shortDescription(): string {
    return 'List all open browser sessions';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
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
      const currentSessionId =
        (typeof args?.sessionId === 'string' && args.sessionId.trim().length > 0
          ? args.sessionId.trim()
          : undefined) ?? context?.sessionId;

      // Get all browser sessions for this agent
      const browsers = await this.browserService.listBrowsersForAgent(agentId);
      const sameSessionBrowsers = currentSessionId
        ? browsers.filter(browser => browser.sessionId === currentSessionId)
        : browsers;
      const hasCrossSessionBrowsers =
        Boolean(currentSessionId) && sameSessionBrowsers.length !== browsers.length;

      if (browsers.length === 0) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `🌐 **No Browser Sessions Found**

Agent: ${agentId}

No browser sessions are currently open. Use \`p1_browser\` with \`action: "navigate"\` to create a new browser session.`,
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
            browser.runtime === 'osa'
              ? '🍎 OSA (Native macOS)'
              : browser.runtime === 'chrome'
                ? '🧩 Chrome Extension'
                : '🎭 Playwright (Sandboxed)';
          const url = browser.currentUrl || 'about:blank';
          const title = browser.title || 'Untitled';

          // Truncate long titles and URLs
          const truncatedTitle = title.length > 60 ? title.substring(0, 57) + '...' : title;
          const truncatedUrl = url.length > 80 ? url.substring(0, 77) + '...' : url;

          return `**${index + 1}. Browser ID**: \`${browser.windowId}\`
   ${browserType}
   📄 **Title**: ${truncatedTitle}
   🔗 **URL**: ${truncatedUrl}
   🆔 **Session**: ${browser.sessionId}${
     currentSessionId && browser.sessionId === currentSessionId ? ' (current)' : ''
   }`;
        })
        .join('\n\n');

      const nextStepsLines: string[] = ['**Next Steps**:'];
      if (sameSessionBrowsers.length > 0) {
        nextStepsLines.push(
          '- Use a `windowId` from this list that matches your current session when continuing actions.'
        );
        nextStepsLines.push(
          `- Example: \`p1_browser\` with \`action: "navigate"\` and \`windowId: "${sameSessionBrowsers[0].windowId}"\``
        );
      } else if (currentSessionId) {
        nextStepsLines.push('- No browser session is attached for the current chat session yet.');
        nextStepsLines.push(
          '- Start a fresh session with `p1_browser` `action: "navigate"` (include runtime/windowId as needed) before running view/click/type actions.'
        );
      } else {
        nextStepsLines.push(
          '- Use any browser tool with the `windowId` parameter to target a specific browser.'
        );
        nextStepsLines.push(
          `- Example: \`p1_browser\` with \`action: "navigate"\` and \`windowId: "${browsers[0].windowId}"\``
        );
      }
      if (hasCrossSessionBrowsers) {
        nextStepsLines.push(
          '- ⚠️ Some entries belong to other chat sessions. Do not reuse cross-session `windowId` values for strict task runs.'
        );
      }

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `🌐 **Open Browser Sessions**

Agent: ${agentId}
**Total Browsers**: ${browsers.length}

${browsersList}

${nextStepsLines.join('\n')}`,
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
