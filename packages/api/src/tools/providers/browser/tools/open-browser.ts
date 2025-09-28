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
        timeoutMs: args.timeoutMs || this.suggestedTimeout,
        browserProfileId: args.browserProfileId
      };

      console.log(`🚀 [OpenBrowser] Creating browser session: ${sessionId}`);

      // Validate that agent ID is provided
      const agentId = args.agentId || context?.agentId;
      if (!agentId) {
        throw new Error('Agent ID is required for browser session management');
      }

      const session = await this.browserService.getOrCreateSession(
        sessionId,
        options,
        agentId
      );

      // Navigate to URL if provided (async, don't wait)
      let navigationText = 'The browser window is now open and ready for navigation. Use the `navigate` tool to go to a website.';
      if (args.url) {
        try {
          console.log(`🌐 [OpenBrowser] Starting navigation to: ${args.url}`);
          // Start navigation but don't wait for completion - return immediately
          session.page.goto(args.url, {
            waitUntil: 'domcontentloaded',
            timeout: options.timeoutMs
          }).then(() => {
            console.log(`✅ [OpenBrowser] Navigation completed to: ${args.url}`);
          }).catch((navError) => {
            console.error(`❌ [OpenBrowser] Navigation error: ${navError}`);
          });

          navigationText = `Navigation started to **${args.url}**\n\n**Next Steps**:\n- Use \`navigate\` tool for full page capture and analysis\n- Use \`browser_analyze\` tool to analyze page content\n- Page will continue loading in the background`;
        } catch (navError) {
          console.error(`❌ [OpenBrowser] Navigation start error: ${navError}`);
          navigationText = `⚠️ Failed to start navigation to ${args.url}: ${navError instanceof Error ? navError.message : navError}\n\nThe browser window is open but navigation failed to start. Use the \`navigate\` tool to try again.`;
        }
      }

      const sessionStats = this.browserService.getSessionStats(sessionId);

      return {
        content: [{
          type: 'text',
          text: `🎯 Browser session opened successfully!

**Session ID**: ${sessionId}
**Headless**: ${options.headless ? 'Yes' : 'No'}
**Agent**: ${session.agentId}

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
