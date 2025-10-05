import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserSecurityOptions, BrowserService } from '../../../../../core/browser-service';

/**
 * Open browser tool - creates a new browser session
 */
@injectable()
export class OpenBrowserTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return '1p_browser_open_browser';
  }

  get name(): string {
    return '1p_browser_open_browser';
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
        // headless: {  // Commented out - always run in headed mode
        //   type: 'boolean',
        //   description: 'Run browser in headless mode',
        //   default: false
        // },
        url: {
          type: 'string',
          description: 'URL to navigate to immediately after opening browser'
        },
        startInFocus: {
          type: 'boolean',
          description: 'Launch the browser window in the foreground. Set to false for background automation to avoid distracting the user (recommended for AI agents). Defaults to true.',
          default: true
        },
        displayNumber: {
          type: 'number',
          description: 'Which display/screen to open the browser on (0 = primary, 1 = secondary, etc.)',
          default: 0
        }
      },
      required: ['url']
    };
  }

  validateArgs(args: any): void {
    // Basic validation - no specific requirements for opening browser
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const sessionId = args.sessionId || context?.sessionId || this.browserService.generateSessionId();

      const options: BrowserSecurityOptions = {
        // headless: args.headless ?? false,  // Commented out - always run in headed mode
        timeoutMs: 10000,
        browserProfileId: args.browserProfileId,
        runtime: 'chromium',
        startInFocus: args.startInFocus !== undefined ? Boolean(args.startInFocus) : true,
        displayNumber: args.displayNumber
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

      // Navigate to URL if provided (wait for navigation to capture data)
      let navigationText = '';
      if (args.url) {
        try {
          console.log(`🌐 [OpenBrowser] Navigating to: ${args.url}`);

          // Wait for navigation to complete before returning
          await session.page.goto(args.url, {
            waitUntil: 'commit', // Fast - just wait for navigation to commit
            timeout: options.timeoutMs
          });

          const title = await session.page.title();
          console.log(`✅ [OpenBrowser] Navigation completed: ${title}`);
          navigationText = `\n\nNavigated to: ${args.url}\nTitle: ${title}`;

          // Background capture is automatically triggered by browser provider after tool execution

        } catch (navError) {
          console.error(`❌ [OpenBrowser] Navigation error: ${navError}`);
          navigationText = `\n\n⚠️ Failed to navigate to ${args.url}: ${navError instanceof Error ? navError.message : navError}`;
        }
      }

      const { metadata, preview: metadataPreview } = await this.browserService.getMetadataWithPreview(session.sessionId);

      const baseText = `🎯 Browser session opened successfully!

**Session ID**: ${sessionId}${navigationText}`;

      let contentText = baseText;
      if (metadataPreview) {
        contentText = `${baseText}\n\n${metadataPreview}`;
      }

      return {
        content: [{
          type: 'text',
          text: contentText
        }],
        isError: false,
        metadata,
        _meta: {
          metadata,
          sessionId,
          agentId: session.agentId,
          wasExistingSession: !!existingSession,
          startInFocus: options.startInFocus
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
