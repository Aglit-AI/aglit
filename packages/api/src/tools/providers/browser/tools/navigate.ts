import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import * as path from 'path';
import { BrowserService } from '../../../../services/core/browser-service';

/**
 * Navigate tool - navigates to a URL and captures page data
 */
@injectable()
export class NavigateTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return 'navigate';
  }

  get name(): string {
    return 'Navigate';
  }

  get description(): string {
    return 'Navigate to a URL. Creates a new browser session if one doesn\'t exist. Always captures full page data including HTML, network requests, console logs, asset references, and a screenshot for visual analysis.';
  }

  get shortDescription(): string {
    return 'Navigate to websites and capture screenshots';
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
          description: 'Browser session ID to use for navigation (will create if doesn\'t exist)',
          default: 'default'
        },
        url: {
          type: 'string',
          description: 'The URL to navigate to'
        }
      },
      required: ['url']
    };
  }

  validateArgs(args: any): void {
    if (!args.url) {
      throw new Error('url parameter is required');
    }

    try {
      new URL(args.url);
    } catch {
      throw new Error('url must be a valid URL');
    }
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      // Get agent ID from context for proper session management
      const agentId = args.agentId || context?.agentId;
      if (!agentId) {
        throw new Error('Agent ID is required for browser session management');
      }

      const requestedSessionId = args.sessionId || context?.sessionId;
      let sessionId = this.browserService.resolveSessionIdForAgent(agentId, requestedSessionId);
      if (!sessionId) {
        sessionId = this.browserService.generateSessionId();
      }

      // Get or create session (always use getOrCreateSession to handle agent ID updates)
      const session = await this.browserService.getOrCreateSession(sessionId, {
        // headless: false,  // Commented out - always run in headed mode
        browserProfileId: args.browserProfileId
      }, agentId);

      console.log(`🌐 [Navigate] Navigating to: ${args.url} (session: ${session.sessionId})`);

      const timeoutMs = 15000;

      // Navigate to the URL using fastest wait condition
      await session.page.goto(args.url, {
        waitUntil: 'commit', // Fastest - just wait for navigation to commit, not for DOM/resources
        timeout: timeoutMs
      });

      const title = await session.page.title();
      const currentUrl = session.page.url();

      console.log(`✅ [Navigate] Navigation completed: ${title}`);

      // Trigger background capture (fire-and-forget - don't wait for it)
      // This allows navigation to return quickly while still capturing all data
      (async () => {
        try {
          console.log(`📄 [Navigate] Starting background capture for: ${currentUrl}`);
          const capturePath = await this.browserService.saveFullPageCapture(sessionId, args.url);
          await this.browserService.takeTraceSnapshot(sessionId);
          console.log(`✅ [Navigate] Background capture completed for: ${currentUrl}`);
        } catch (error) {
          console.warn(`⚠️ [Navigate] Background capture failed for ${currentUrl}:`, error);
        }
      })();

      // Generate minimal metadata without waiting for full capture
      const { metadata, preview: metadataPreview } = await this.browserService.getMetadataWithPreview(session.sessionId);

      // Create clean, concise summary for LLM (full data in _meta)
      const stats = metadata.sessionStats;
      const consoleErrorCount = metadata.pageOverview?.activity?.consoleLogs?.filter((log: any) => log.type === 'error').length || 0;

      const baseText = `Navigation completed

Title: ${title}
URL: ${currentUrl}

Data captured:
- Screenshot: ${metadata.screenshotPath ? path.basename(metadata.screenshotPath) : 'screenshot.png'}
- Console logs: ${stats.consoleLogs} entries${consoleErrorCount > 0 ? ` (${consoleErrorCount} errors)` : ''}
- Network requests: captured via tracing
- Page metadata: page-metadata.json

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
          action: 'navigate',
          sessionId: metadata.sessionId,
          agentId: metadata.agentId,
          url: currentUrl,
          title,
          timestamp: metadata.timestamp,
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
      const errorMessage = error instanceof Error ? error.message : String(error);

      // Check if browser was closed - if so, reopen and retry
      if (errorMessage.includes('Target page, context or browser has been closed')) {
        console.log(`🔄 [Navigate] Browser was closed, reopening session and retrying...`);

        try {
          // Get agent ID and session ID from context
          const agentId = args.agentId || context?.agentId;
          const requestedSessionId = args.sessionId || context?.sessionId;
          let sessionId = this.browserService.resolveSessionIdForAgent(agentId, requestedSessionId);
          if (!sessionId) {
            sessionId = this.browserService.generateSessionId();
          }

          // Close the old session if it exists
          await this.browserService.closeSession(sessionId).catch(() => {
            // Ignore errors if session already closed
          });

          // Create a new session (will restore last URL automatically)
          const newSession = await this.browserService.getOrCreateSession(sessionId, {
            browserProfileId: args.browserProfileId
          }, agentId);

          // Navigate to the requested URL
          await newSession.page.goto(args.url, {
            waitUntil: 'commit',
            timeout: 15000
          });

          const title = await newSession.page.title();
          const currentUrl = newSession.page.url();

          console.log(`✅ [Navigate] Navigation completed after reopening: ${title}`);

          // Trigger background capture
          (async () => {
            try {
              await this.browserService.saveFullPageCapture(sessionId, args.url);
              await this.browserService.takeTraceSnapshot(sessionId);
            } catch (captureError) {
              console.warn(`⚠️ [Navigate] Background capture failed:`, captureError);
            }
          })();

          const { metadata, preview: metadataPreview } = await this.browserService.getMetadataWithPreview(newSession.sessionId);
          const stats = metadata.sessionStats;
          const consoleErrorCount = metadata.pageOverview?.activity?.consoleLogs?.filter((log: any) => log.type === 'error').length || 0;

          const baseText = `Navigation completed (reopened session)

Title: ${title}
URL: ${currentUrl}

Data captured:
- Screenshot: ${metadata.screenshotPath ? path.basename(metadata.screenshotPath) : 'screenshot.png'}
- Console logs: ${stats.consoleLogs} entries${consoleErrorCount > 0 ? ` (${consoleErrorCount} errors)` : ''}
- Network requests: captured via tracing
- Page metadata: page-metadata.json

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
              action: 'navigate',
              sessionId: metadata.sessionId,
              agentId: metadata.agentId,
              url: currentUrl,
              title,
              timestamp: metadata.timestamp,
              humanReadableContent: metadata.humanReadableContent,
              pageText: metadata.pageOverview?.pageText,
              stats: {
                consoleLogs: stats.consoleLogs,
                consoleErrors: consoleErrorCount,
                networkRequests: 'captured_via_tracing',
                viewport: metadata.pageOverview?.page?.viewport
              },
              paths: {
                sessionPath: metadata.paths.session.sessionPath,
                screenshotPath: metadata.screenshotPath,
                consoleLogsPath: metadata.consoleLogsPath,
                networkRequestsPath: metadata.networkRequestsPath,
                pageMetadataPath: metadata.paths.session.pageMetadataPath
              }
            }
          };
        } catch (retryError) {
          console.error(`❌ [Navigate] Error after reopening session: ${retryError}`);
          return {
            content: [{
              type: 'text',
              text: `Error during navigation (retry failed): ${retryError instanceof Error ? retryError.message : retryError}`
            }],
            isError: true
          };
        }
      }

      // For other errors, return error as before
      console.error(`❌ [Navigate] Error: ${error}`);
      return {
        content: [{
          type: 'text',
          text: `Error during navigation: ${errorMessage}`
        }],
        isError: true
      };
    }
  }
}
