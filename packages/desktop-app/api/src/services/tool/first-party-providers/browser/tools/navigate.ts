import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';

/**
 * Navigate tool - navigates to a URL and captures page data
 */
@injectable()
export class NavigateTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_navigate';
  }

  get name(): string {
    return '1p_browser_navigate';
  }

  get description(): string {
    return "Navigate to a URL. Creates a new browser session if one doesn't exist. Always captures full page data including HTML, network requests, console logs, asset references, and a screenshot for visual analysis.";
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

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description: "Browser session ID to use for navigation (will create if doesn't exist)",
          default: 'default',
        },
        url: {
          type: 'string',
          description: 'The URL to navigate to',
        },
        displayNumber: {
          type: 'number',
          description:
            'Which display/screen to open the browser on (0 = primary, 1 = secondary, etc.)',
          default: 0,
        },
      },
      required: ['url'],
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

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const agentId = args.agentId || context?.agentId;
    if (!agentId) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'Agent ID is required for browser session management',
          },
        ],
        isError: true,
      };
      return { result, skipAutomaticCapture: true };
    }

    const requestedSessionId = args.sessionId || context?.sessionId;
    let sessionId = this.browserService.resolveSessionIdForAgent(agentId, requestedSessionId);
    if (!sessionId) {
      sessionId = this.browserService.generateSessionId();
    }

    try {
      const session = await this.browserService.getOrCreateSession(
        sessionId,
        {
          browserProfileId: args.browserProfileId,
          displayNumber: args.displayNumber,
        },
        agentId
      );

      console.log(`🌐 [Navigate] Navigating to: ${args.url} (session: ${session.sessionId})`);

      const timeoutMs = 15000;

      await session.page.goto(args.url, {
        waitUntil: 'commit',
        timeout: timeoutMs,
      });

      try {
        await session.page.waitForLoadState('domcontentloaded', { timeout: 5000 });
      } catch (loadError) {
        console.warn('⚠️ [Navigate] domcontentloaded wait skipped:', loadError);
      }

      let title = 'Unknown page';
      let currentUrl = args.url;
      try {
        title = await session.page.title();
      } catch (titleError) {
        console.warn('⚠️ [Navigate] title not available yet:', titleError);
      }
      try {
        currentUrl = session.page.url();
      } catch (urlError) {
        console.warn('⚠️ [Navigate] current URL unavailable:', urlError);
      }

      console.log(`✅ [Navigate] Navigation completed: ${title}`);

      const { metadata, preview: metadataPreview } =
        await this.browserService.getLightweightMetadata(session.sessionId, {
          url: currentUrl,
          title,
        });
      const stats = metadata.sessionStats;
      const consoleErrorCount =
        metadata.pageOverview?.activity?.consoleLogs?.filter((log: any) => log.type === 'error')
          .length || 0;

      const responsePayload = {
        summary: {
          success: true,
          sessionId: metadata.sessionId,
          title,
          url: currentUrl,
        },
        capture: {
          screenshotPath: metadata.screenshotPath,
          consoleLogsPath: metadata.consoleLogsPath,
          networkRequestsPath: metadata.networkRequestsPath,
          pageMetadataPath: metadata.paths.session.pageMetadataPath,
        },
        stats: {
          consoleLogs: stats.consoleLogs,
          consoleErrors: consoleErrorCount,
          networkRequests: 'captured_via_tracing',
          viewport: metadata.pageOverview?.page?.viewport,
        },
        metadataPreview: metadataPreview || undefined,
        metadata,
      };

      const contentText = [
        `Navigation completed`,
        ``,
        `Title: ${title}`,
        `URL: ${currentUrl}`,
        ``,
        `Session: ${metadata.sessionId}`,
        ``,
        `\`\`\`json`,
        JSON.stringify(responsePayload, null, 2),
        `\`\`\``,
        metadataPreview ? `\n${metadataPreview}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: contentText,
          },
        ],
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
            viewport: metadata.pageOverview?.page?.viewport,
          },
          paths: {
            sessionPath: metadata.paths.session.sessionPath,
            screenshotPath: metadata.screenshotPath,
            consoleLogsPath: metadata.consoleLogsPath,
            networkRequestsPath: metadata.networkRequestsPath,
            pageMetadataPath: metadata.paths.session.pageMetadataPath,
          },
          responseText: contentText,
        },
      };

      return {
        result,
        sessionId,
        captureUrl: currentUrl,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      if (errorMessage.includes('Target page, context or browser has been closed')) {
        console.log(`🔄 [Navigate] Browser was closed, reopening session and retrying...`);

        try {
          await this.browserService.closeSession(sessionId).catch(() => {
            // Ignore errors if session already closed
          });

          const newSession = await this.browserService.getOrCreateSession(
            sessionId,
            {
              browserProfileId: args.browserProfileId,
            },
            agentId
          );

          await newSession.page.goto(args.url, {
            waitUntil: 'commit',
            timeout: 15000,
          });

          try {
            await newSession.page.waitForLoadState('domcontentloaded', { timeout: 5000 });
          } catch (loadError) {
            console.warn('⚠️ [Navigate] domcontentloaded wait skipped (retry):', loadError);
          }

          let title = 'Unknown page';
          let currentUrl = args.url;
          try {
            title = await newSession.page.title();
          } catch (titleError) {
            console.warn('⚠️ [Navigate] title not available yet (retry):', titleError);
          }
          try {
            currentUrl = newSession.page.url();
          } catch (urlError) {
            console.warn('⚠️ [Navigate] current URL unavailable (retry):', urlError);
          }

          console.log(`✅ [Navigate] Navigation completed after reopening: ${title}`);

          const { metadata, preview: metadataPreview } =
            await this.browserService.getLightweightMetadata(newSession.sessionId, {
              url: currentUrl,
              title,
            });
          const stats = metadata.sessionStats;
          const consoleErrorCount =
            metadata.pageOverview?.activity?.consoleLogs?.filter((log: any) => log.type === 'error')
              .length || 0;

          const retryPayload = {
            summary: {
              success: true,
              retried: true,
              sessionId: metadata.sessionId,
              title,
              url: currentUrl,
            },
            capture: {
              screenshotPath: metadata.screenshotPath,
              consoleLogsPath: metadata.consoleLogsPath,
              networkRequestsPath: metadata.networkRequestsPath,
              pageMetadataPath: metadata.paths.session.pageMetadataPath,
            },
            stats: {
              consoleLogs: stats.consoleLogs,
              consoleErrors: consoleErrorCount,
              networkRequests: 'captured_via_tracing',
              viewport: metadata.pageOverview?.page?.viewport,
            },
            metadataPreview: metadataPreview || undefined,
            metadata,
          };

          const retryContentText = [
            `Navigation completed (reopened session)`,
            ``,
            `Title: ${title}`,
            `URL: ${currentUrl}`,
            ``,
            `Session: ${metadata.sessionId}`,
            ``,
            `\`\`\`json`,
            JSON.stringify(retryPayload, null, 2),
            `\`\`\``,
            metadataPreview ? `\n${metadataPreview}` : '',
          ]
            .filter(Boolean)
            .join('\n');

          const result: CallToolResult = {
            content: [
              {
                type: 'text',
                text: retryContentText,
              },
            ],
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
                viewport: metadata.pageOverview?.page?.viewport,
              },
              paths: {
                sessionPath: metadata.paths.session.sessionPath,
                screenshotPath: metadata.screenshotPath,
                consoleLogsPath: metadata.consoleLogsPath,
                networkRequestsPath: metadata.networkRequestsPath,
                pageMetadataPath: metadata.paths.session.pageMetadataPath,
              },
              responseText: retryContentText,
            },
          };

          return {
            result,
            sessionId,
            captureUrl: currentUrl,
          };
        } catch (retryError) {
          console.error(`❌ [Navigate] Error after reopening session: ${retryError}`);
          const result: CallToolResult = {
            content: [
              {
                type: 'text',
                text: `Error during navigation (retry failed): ${retryError instanceof Error ? retryError.message : retryError}`,
              },
            ],
            isError: true,
          };
          return {
            result,
            sessionId,
            skipAutomaticCapture: true,
          };
        }
      }

      console.error(`❌ [Navigate] Error: ${error}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Error during navigation: ${errorMessage}`,
          },
        ],
        isError: true,
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true,
      };
    }
  }
}
