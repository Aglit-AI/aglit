import { CallToolResult } from '@aglit-ai/types';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../../core/browser-service';

/**
 * Type tool - types text into input elements and provides page overview
 */
@injectable()
export class TypeTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return 'browser_type';
  }

  get name(): string {
    return 'Browser Type';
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
      required: ['text']
    };
  }

  validateArgs(args: any): void {
    if (!args.text && args.text !== '') {
      throw new Error('text parameter is required');
    }

    if (args.specialKeys && !Array.isArray(args.specialKeys)) {
      throw new Error('specialKeys must be an array');
    }
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const agentId = args.agentId || context?.agentId;
      if (!agentId) {
        throw new Error('Agent ID is required to type into the browser session.');
      }

      const requestedSessionId = args.sessionId || context?.sessionId;
      const session = this.browserService.getSessionForAgent(agentId, requestedSessionId);
      if (!session) {
        const missingIdText = requestedSessionId
          ? `Browser session not found: ${requestedSessionId}.`
          : 'No active browser session found for this agent.';
        return {
          content: [{
            type: 'text',
            text: `❌ ${missingIdText} Use \`navigate\` or \`open_browser\` to create a session before typing.`
          }],
          isError: true
        };
      }

      const sessionId = session.sessionId;

      console.log(`⌨️ [Type] Typing text: "${args.text}" (session: ${sessionId})`);

      // Perform the typing using enhanced method
      const typeResult = await this.browserService.typeWithSpecialKeys(
        sessionId,
        args.text,
        {
          pressEnter: args.pressEnter || false,
          specialKeys: args.specialKeys || []
        }
      );

      // Wait for any form validation or page changes
      const waitTime = args.waitAfter || 1000;
      await session.page.waitForTimeout(waitTime);

      // Get page state after typing
      const title = await session.page.title();
      const currentUrl = session.page.url();

      console.log(`✅ [Type] Typing completed: "${args.text}". Triggering background capture...`);

      // Trigger background capture (fire-and-forget - don't wait for it)
      (async () => {
        try {
          console.log(`📄 [Type] Starting background capture after typing`);
          const capturePath = await this.browserService.saveFullPageCapture(sessionId, currentUrl);
          await this.browserService.takeTraceSnapshot(sessionId);
          console.log(`✅ [Type] Background capture completed`);
        } catch (error) {
          console.warn(`⚠️ [Type] Background capture failed:`, error);
        }
      })();

      // Generate minimal metadata without waiting for full capture
      const { metadata, preview: metadataPreview } = await this.browserService.getMetadataWithPreview(sessionId);
      const stats = metadata.sessionStats;
      const consoleErrorCount = metadata.pageOverview?.activity?.consoleLogs?.filter((log: any) => log.type === 'error').length || 0;

      const baseText = `Typing completed: "${args.text}"

Title: ${title}
URL: ${currentUrl}

Data captured:
- Screenshot: ${metadata.screenshotPath ? path.basename(metadata.screenshotPath) : 'screenshot.png'}
- Console logs: ${stats.consoleLogs} entries${consoleErrorCount > 0 ? ` (${consoleErrorCount} errors)` : ''}
- Network requests: captured via tracing

Session: ${metadata.sessionId}`;

      const contentText = metadataPreview ? `${baseText}\n\n${metadataPreview}` : baseText;

      return {
        content: [{
          type: 'text',
          text: contentText
        }],
        isError: false,
        metadata,
        _meta: {
          metadata,
          action: 'type',
          sessionId: metadata.sessionId,
          agentId: metadata.agentId,
          url: currentUrl,
          title,
          timestamp: metadata.timestamp,
          typedText: args.text,
          typeResult,
          humanReadableContent: metadata.humanReadableContent,
          // Full page text for analysis tools
          pageText: metadata.pageOverview?.pageText,
          // Summary stats
          stats: {
            consoleLogs: stats.consoleLogs,
            consoleErrors: consoleErrorCount,
            networkRequests: 'captured_via_tracing',
            viewport: metadata.pageOverview?.page?.viewport
          },
          // Essential paths only
          paths: {
            sessionPath: metadata.paths.session.sessionPath,
            screenshotPath: metadata.screenshotPath,
            consoleLogsPath: metadata.consoleLogsPath,
            networkRequestsPath: metadata.networkRequestsPath,
            pageMetadataPath: metadata.paths.session.pageMetadataPath
          }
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
}
