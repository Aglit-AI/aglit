import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';

/**
 * Close browser tool - closes browser sessions
 */
@injectable()
export class CloseBrowserTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_close_browser';
  }

  get name(): string {
    return '1p_browser_close_browser';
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
        closeAll: {
          type: 'boolean',
          description: 'Whether to close all browser sessions',
          default: false,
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

  validateArgs(args: any): void {
    // sessionId derived from MCP context
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    try {
      if (args.closeAll) {
        console.log(`🔄 [CloseBrowser] Closing all browser sessions`);

        const activeSessions = this.browserService.listSessions();
        const sessionIds = activeSessions.map(session => session.sessionId);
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

All browser windows have been closed, final captures saved, and resources cleaned up.`,
            },
          ],
          isError: false,
          _meta: {
            closedSessions: activeSessions.length,
            sessionIds,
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
        const agentId = args.agentId || context?.agentId;
        const requestedSessionId = args.sessionId || context?.sessionId;

        let session = agentId
          ? this.browserService.getSessionForAgent(agentId, requestedSessionId)
          : requestedSessionId
            ? this.browserService.getSession(requestedSessionId)
            : undefined;

        if (!session && requestedSessionId) {
          session = this.browserService.getSession(requestedSessionId);
        }

        if (!session) {
          const missingIdText = requestedSessionId
            ? `Browser session not found: ${requestedSessionId}.`
            : 'No active browser session found for this agent.';
          const errorResult: CallToolResult = {
            content: [
              {
                type: 'text',
                text: `❌ ${missingIdText} It may have already been closed.`,
              },
            ],
            isError: true,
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
**Total Network Requests**: ${sessionStats?.networkRequests || 0}
**Total Console Logs**: ${sessionStats?.consoleLogs || 0}

The browser window has been closed and resources cleaned up.`,
            },
          ],
          isError: false,
          _meta: {
            sessionId,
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
      };
      return {
        result,
        skipAutomaticCapture: true,
      };
    }
  }
}
