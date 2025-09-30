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

  get shortDescription(): string {
    return 'Open new browser sessions';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }


  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description: 'Optional session ID. If not provided, generates unique session ID.'
        },
        // headless: {  // Commented out - always run in headed mode
        //   type: 'boolean',
        //   description: 'Run browser in headless mode',
        //   default: false
        // },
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
        // headless: args.headless ?? false,  // Commented out - always run in headed mode
        timeoutMs: 10000,
        browserProfileId: args.browserProfileId
      };

      console.log(`🚀 [OpenBrowser] Creating browser session: ${sessionId}`);

      // Validate that agent ID is provided
      const agentId = args.agentId || context?.agentId;
      if (!agentId) {
        throw new Error('Agent ID is required for browser session management');
      }

      // Check if session already exists and clear its data for a fresh start
      const existingSession = this.browserService.getSession(sessionId);
      if (existingSession) {
        console.log(`🧹 [OpenBrowser] Session ${sessionId} already exists, clearing old data for fresh start`);
        try {
          await this.browserService.clearSessionData(sessionId, agentId);
        } catch (clearError) {
          console.warn(`⚠️ [OpenBrowser] Failed to clear session data, continuing anyway:`, clearError);
        }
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

      const sessionCleanupText = existingSession ? '\n**Session Data**: Previous session data cleared for fresh start' : '';

      return {
        content: [{
          type: 'text',
          text: `🎯 Browser session opened successfully!

**Session ID**: ${sessionId}
**Mode**: Headed (visible browser)
**Agent**: ${session.agentId}${sessionCleanupText}

${navigationText}`
        }],
        isError: false,
        _meta: {
          sessionId,
          sessionStats,
          agentId: session.agentId,
          wasExistingSession: !!existingSession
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
