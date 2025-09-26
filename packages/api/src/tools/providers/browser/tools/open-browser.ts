import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserSecurityOptions, BrowserService } from '../../../../services/core/browser-service';

/**
 * Open browser tool - creates a new browser session
 */
@injectable()
export class OpenBrowserTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return 'open_browser';
  }

  get name(): string {
    return 'Open Browser';
  }

  get description(): string {
    return 'Open a new browser session. Creates a visible browser window ready for navigation and interaction.';
  }

  get suggestedTimeout(): number {
    return 10000; // 10 seconds
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description: 'Optional session ID. If not provided, generates unique session ID.'
        },
        headless: {
          type: 'boolean',
          description: 'Run browser in headless mode',
          default: false
        },
        timeoutMs: {
          type: 'number',
          description: 'Timeout in milliseconds (defaults to 10 seconds)',
          default: 10000
        },
        url: {
          type: 'string',
          description: 'Optional URL to navigate to immediately after opening browser'
        }
      },
      required: []
    };
  }

  validateArgs(args: any): void {
    // Basic validation - no specific requirements for opening browser
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const sessionId = args.sessionId || this.browserService.generateSessionId();

      const options: BrowserSecurityOptions = {
        headless: args.headless ?? false,
        timeoutMs: args.timeoutMs || this.suggestedTimeout
      };

      console.log(`🚀 [OpenBrowser] Creating browser session: ${sessionId}`);

      const session = await this.browserService.getOrCreateSession(
        sessionId,
        options,
        args.agentId || context?.agentId
      );

      // Navigate to URL if provided
      let navigationText = 'The browser window is now open and ready for navigation. Use the `navigate` tool to go to a website.';
      if (args.url) {
        try {
          console.log(`🌐 [OpenBrowser] Navigating to: ${args.url}`);
          await session.page.goto(args.url, {
            waitUntil: 'domcontentloaded',
            timeout: options.timeoutMs
          });
          const title = await session.page.title();
          navigationText = `Automatically navigated to **${args.url}**\n**Page Title**: ${title}`;
        } catch (navError) {
          console.error(`❌ [OpenBrowser] Navigation error: ${navError}`);
          navigationText = `⚠️ Failed to navigate to ${args.url}: ${navError instanceof Error ? navError.message : navError}\n\nThe browser window is open but navigation failed. Use the \`navigate\` tool to try again.`;
        }
      }

      const sessionStats = this.browserService.getSessionStats(sessionId);

      return {
        content: [{
          type: 'text',
          text: `🎯 Browser session opened successfully!

**Session ID**: ${sessionId}
**Headless**: ${options.headless ? 'Yes' : 'No'}
**Agent**: ${session.agentId || 'default'}

${navigationText}`
        }],
        isError: false,
        _meta: {
          sessionId,
          sessionStats,
          agentId: session.agentId
        }
      };

    } catch (error) {
      console.error(`❌ [OpenBrowser] Error: ${error}`);
      return {
        content: [{
          type: 'text',
          text: `Error opening browser: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }
}
