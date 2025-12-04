import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser/browser-automation-service';

/**
 * Close browser tool - closes browser sessions
 */
@singleton()
export class CloseBrowserTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_close_browser';
  }

  get name(): string {
    return 'p1_browser_close_browser';
  }

  get displayName(): string {
    return 'Close Browser';
  }

  get description(): string {
    return 'Close a browser session or all browser sessions. Cleans up resources and saves final session data.';
  }

  get shortDescription(): string {
    return 'Close browser sessions and cleanup resources';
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
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. Provide a unique value to control multiple browsers concurrently.',
          default: 'default',
        },
        closeAll: {
          type: 'boolean',
          description: 'Whether to close all browser sessions',
          default: false,
        },
        sessionId: {
          type: 'string',
          description:
            'Optional session ID filter. When closeAll is true, only closes browsers for this session.',
        },
        saveFinalCapture: {
          type: 'boolean',
          description: 'Whether to save a final page capture before closing',
          default: false,
        },
      },
      required: [],
    };
  }

  validateArgs(_args: any): void {
    // sessionId derived from MCP context
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    try {
      const browserId = this.getBrowserId(args, context);

      if (args.closeAll) {
        console.log(`🔄 [CloseBrowser] Closing all browser sessions`);

        const activeSessions = this.browserService.listSessions().filter(session => {
          if (!args.sessionId || typeof args.sessionId !== 'string') {
            return true;
          }
          const trimmed = args.sessionId.trim();
          return !trimmed || session.sessionId === trimmed;
        });
        const sessionIds = activeSessions.map(session => session.sessionId);
        const browserIds = activeSessions.map(session => session.browserId);
        const captureUrls = activeSessions.map(session => {
          try {
            return session.page.url();
          } catch {
            return 'about:blank';
          }
        });

        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `🎯 All browser sessions closed successfully!

**Sessions Closed**: ${activeSessions.length}
${activeSessions
  .map(session => `- ${session.sessionId} (browserId: ${session.browserId})`)
  .join('\n')}

All browser windows have been closed, final captures saved, and resources cleaned up.`,
            },
          ],
          isError: false,
          _meta: {
            closedSessions: activeSessions.length,
            sessionIds,
            browserIds,
            finalCapturesSaved: activeSessions.length > 0,
          },
        };

        return {
          result,
          sessionId: sessionIds,
          captureUrl: captureUrls,
          afterCapture: async () => {
            await this.browserService.closeAllSessions();
          },
        };
      } else {
        const agentId = this.resolveAgentId(args, context);
        const session = this.getSessionForAgent(agentId, browserId, context);

        if (!session) {
          const missingIdText = `No active browser session found for browserId \"${browserId}\". It may have already been closed.`;
          const errorResult: CallToolResult = {
            content: [
              {
                type: 'text',
                text: `❌ ${missingIdText}`,
              },
            ],
            isError: true,
            _meta: {
              action: 'close_browser',
              browserId,
              agentId,
            },
          };
          return {
            result: errorResult,
            skipAutomaticCapture: true,
          };
        }

        const sessionId = session.sessionId;
        console.log(`🔄 [CloseBrowser] Closing browser session: ${sessionId}`);

        const sessionStats = this.browserService.getSessionStats(sessionId);
        let currentUrl = 'about:blank';
        try {
          currentUrl = session.page.url();
        } catch {
          // ignore url read errors
        }

        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `🎯 Browser session closed successfully!

**Session ID**: ${sessionId}
**Agent**: ${sessionStats?.agentId}
**Browser ID**: ${browserId}
**Total Network Requests**: ${sessionStats?.networkRequests || 0}
**Total Console Logs**: ${sessionStats?.consoleLogs || 0}

The browser window has been closed and resources cleaned up.`,
            },
          ],
          isError: false,
          _meta: {
            sessionId,
            browserId,
            sessionStats,
            finalCapturesSaved: true,
          },
        };

        return {
          result,
          sessionId,
          captureUrl: currentUrl,
          afterCapture: async () => {
            if (!session) {
              return;
            }
            const closeResult = await this.browserService.closeSession(sessionId, session.agentId);
            // Add recording path and thumbnail to result metadata for live stream updates
            if (closeResult.recordingPath && result._meta) {
              result._meta.recordingPath = closeResult.recordingPath;
            }
            if (closeResult.thumbnailPath && result._meta) {
              result._meta.thumbnailPath = closeResult.thumbnailPath;
            }
          },
        };
      }
    } catch (error) {
      console.error(`❌ [CloseBrowser] Error: ${error}`);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Error closing browser: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'close_browser',
          browserId: this.getBrowserId(args, context),
          agentId: args.agentId || context?.agentId,
        },
      };
      return {
        result,
        skipAutomaticCapture: true,
      };
    }
  }
}
