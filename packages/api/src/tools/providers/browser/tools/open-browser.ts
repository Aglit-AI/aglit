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

      // Save session logs if navigation occurred
      if (args.url) {
        await this.saveBrowserLogs(session, agentId);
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

  /**
   * Save browser session logs to disk for analysis
   */
  private async saveBrowserLogs(session: any, agentId: string): Promise<void> {
    try {
      if (!agentId) {
        console.warn(`⚠️ [OpenBrowser] No agentId provided, skipping log save`);
        return;
      }

      // Get session folder path
      const { container } = require('tsyringe');
      const storageManager = container.resolve('StorageManager');
      const sessionPath = await storageManager.getBrowserSessionPath(session.sessionId, agentId);

      // Ensure directory exists
      await require('fs').promises.mkdir(sessionPath, { recursive: true });

      // Prepare all file operations
      const networkLogsPath = require('path').join(sessionPath, 'network-logs.json');
      const consoleLogsPath = require('path').join(sessionPath, 'console-logs.json');
      const metadataPath = require('path').join(sessionPath, 'page-metadata.json');

      // Get page metadata (need to await these first)
      const title = await session.page.title();
      const currentUrl = session.page.url();
      const metadata = {
        sessionId: session.sessionId,
        agentId: agentId,
        title,
        url: currentUrl,
        timestamp: new Date().toISOString(),
        networkRequestsCount: session.networkLogs.length,
        consoleLogsCount: session.consoleLogs.length
      };

      // Write all files in parallel
      await Promise.all([
        require('fs').promises.writeFile(
          networkLogsPath,
          JSON.stringify(session.networkLogs, null, 2),
          'utf-8'
        ),
        require('fs').promises.writeFile(
          consoleLogsPath,
          JSON.stringify(session.consoleLogs, null, 2),
          'utf-8'
        ),
        require('fs').promises.writeFile(
          metadataPath,
          JSON.stringify(metadata, null, 2),
          'utf-8'
        )
      ]);

      console.log(`📝 [OpenBrowser] Saved session logs: ${session.networkLogs.length} network logs, ${session.consoleLogs.length} console logs to ${sessionPath}`);
    } catch (error) {
      console.warn(`⚠️ [OpenBrowser] Failed to save session logs:`, error);
    }
  }
}
