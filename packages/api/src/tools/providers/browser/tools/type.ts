import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../services/core/browser-service';

/**
 * Type tool - types text into input elements and provides page overview
 */
@injectable()
export class TypeTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return 'type';
  }

  get name(): string {
    return 'Type';
  }

  get description(): string {
    return 'Type text into the currently focused element (click first to focus). Supports escape sequences like \\n for Enter and individual character typing. Use after clicking on an input field.';
  }

  get shortDescription(): string {
    return 'Type text into page input fields';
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
          description: 'Browser session ID to use for typing'
        },
        text: {
          type: 'string',
          description: 'Text to type into the currently focused element. Supports escape sequences like \\n for Enter, \\t for Tab'
        },
        pressEnter: {
          type: 'boolean',
          description: 'Whether to press Enter after typing',
          default: false
        },
        specialKeys: {
          type: 'array',
          description: 'Additional special keys to press after typing (e.g., ["Tab", "Escape"])',
          items: { type: 'string' },
          default: []
        },
        waitAfter: {
          type: 'number',
          description: 'Milliseconds to wait after typing (for form validation)',
          default: 1000
        },
      },
      required: ['sessionId', 'text']
    };
  }

  validateArgs(args: any): void {
    if (!args.sessionId) {
      throw new Error('sessionId parameter is required');
    }

    if (!args.text && args.text !== '') {
      throw new Error('text parameter is required');
    }

    if (args.specialKeys && !Array.isArray(args.specialKeys)) {
      throw new Error('specialKeys must be an array');
    }
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const session = this.browserService.getSession(args.sessionId);
      if (!session) {
        return {
          content: [{
            type: 'text',
            text: `❌ Browser session not found: ${args.sessionId}. Use \`navigate\` first to create a session.`
          }],
          isError: true
        };
      }

      console.log(`⌨️ [Type] Typing text: "${args.text}" (session: ${args.sessionId})`);

      // Perform the typing using enhanced method
      const typeResult = await this.browserService.typeWithSpecialKeys(
        args.sessionId,
        args.text,
        {
          pressEnter: args.pressEnter || false,
          specialKeys: args.specialKeys || []
        }
      );

      // Wait for any form validation or page changes
      const waitTime = args.waitAfter || 1000;
      await session.page.waitForTimeout(waitTime);

      // Extract updated page overview
      console.log(`🔍 [Type] Extracting page overview after typing`);
      const pageOverview = await this.browserService.extractPageOverview(args.sessionId);

      // Always capture full page data after typing
      console.log(`📄 [Type] Capturing page data after typing`);
      const capturePath = await this.browserService.saveFullPageCapture(args.sessionId);

      const sessionStats = this.browserService.getSessionStats(args.sessionId);

      console.log(`✅ [Type] Typing completed: "${args.text}"`);

      // Save session logs to disk for analysis
      await this.saveSessionLogs(session, args.agentId);

      // Take trace snapshot after typing
      await this.browserService.takeTraceSnapshot(args.sessionId);

      // Format special keys if any were pressed
      const specialKeysText = typeResult.specialKeys && typeResult.specialKeys.length > 0
        ? ` + ${typeResult.specialKeys.join(' + ')}`
        : '';

      const overviewText = pageOverview ? `
**Current Page Overview**:
- **Title**: ${pageOverview.page.title}
- **URL**: ${pageOverview.page.url}
- **Forms**: ${pageOverview.structure.forms.length} found
- **Buttons**: ${pageOverview.structure.buttons.length} found (${pageOverview.structure.buttons.slice(0, 3).map((b: any) => `"${b.text}"`).join(', ')})

**Recent Activity**:
- Network requests: ${pageOverview.activity.networkRequests.length} recent
- Console logs: ${pageOverview.activity.consoleLogs.length} recent` : '';

      return {
        content: [{
          type: 'text',
          text: `🎯 Type action completed successfully!

**Text Entered**: "${args.text}"${specialKeysText}
**Session**: ${args.sessionId}
**Current URL**: ${typeResult.currentUrl}
${overviewText}

**Page Data Captured**:
- HTML content saved
- Network requests: ${sessionStats?.networkRequests || 0}
- Console logs: ${sessionStats?.consoleLogs || 0}

**Capture Location**: \`${capturePath}\`

The text has been entered. Use \`click\` to submit forms or interact with buttons, or continue with more \`type\` actions.`
        }],
        isError: false,
        _meta: {
          sessionId: args.sessionId,
          typeResult,
          pageOverview,
          capturePath,
          sessionStats
        }
      };

    } catch (error) {
      console.error(`❌ [Type] Error: ${error}`);
      return {
        content: [{
          type: 'text',
          text: `Error typing into element: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }

  /**
   * Save session logs to disk for analysis
   */
  private async saveSessionLogs(session: any, agentId: string): Promise<void> {
    try {
      if (!agentId) {
        console.warn(`⚠️ [Type] No agentId provided, skipping log save`);
        return;
      }

      // Get session folder path
      const { container } = require('tsyringe');
      const storageManager = container.resolve('StorageManager');
      const sessionPath = await storageManager.getBrowserSessionPath(session.sessionId, agentId);

      // Ensure directory exists
      await require('fs').promises.mkdir(sessionPath, { recursive: true });

      // Prepare file paths
      const networkLogsPath = require('path').join(sessionPath, 'network-logs.json');
      const consoleLogsPath = require('path').join(sessionPath, 'console-logs.json');
      const metadataPath = require('path').join(sessionPath, 'page-metadata.json');

      // Get page metadata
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

      console.log(`📝 [Type] Saved session logs: ${session.networkLogs.length} network logs, ${session.consoleLogs.length} console logs to ${sessionPath}`);
    } catch (error) {
      console.warn(`⚠️ [Type] Failed to save session logs:`, error);
    }
  }
}
