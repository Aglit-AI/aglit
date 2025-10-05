import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../../core/browser-service';

/**
 * Close browser tool - closes browser sessions
 */
@injectable()
export class CloseBrowserTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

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
          default: false
        },
        saveFinalCapture: {
          type: 'boolean',
          description: 'Whether to save a final page capture before closing',
          default: false
        }
      },
      required: []
    };
  }

  validateArgs(args: any): void {
    // sessionId derived from MCP context
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      if (args.closeAll) {
        console.log(`🔄 [CloseBrowser] Closing all browser sessions`);

        // Get list of active sessions before closing
        const activeSessions = this.browserService.listSessions();

        // Save final captures if requested
        if (args.saveFinalCapture && activeSessions.length > 0) {
          console.log(`📄 [CloseBrowser] Saving final captures for ${activeSessions.length} sessions`);

          const captures = await Promise.allSettled(
            activeSessions.map(async (session) => {
              try {
                const capturePath = await this.browserService.saveFullPageCapture(session.sessionId);
                return { sessionId: session.sessionId, capturePath };
              } catch (error) {
                console.warn(`⚠️ [CloseBrowser] Failed to capture session ${session.sessionId}: ${error}`);
                return { sessionId: session.sessionId, error: error instanceof Error ? error.message : String(error) };
              }
            })
          );

          const successfulCaptures = captures
            .filter((result): result is PromiseFulfilledResult<any> => result.status === 'fulfilled')
            .map(result => result.value);

          console.log(`✅ [CloseBrowser] Saved ${successfulCaptures.length} final captures`);
        }

        // Close all sessions
        await this.browserService.closeAllSessions();

        return {
          content: [{
            type: 'text',
            text: `🎯 All browser sessions closed successfully!

**Sessions Closed**: ${activeSessions.length}
${args.saveFinalCapture ? `**Final Captures**: ${activeSessions.length} page captures saved` : ''}

All browser windows have been closed and resources cleaned up.`
          }],
          isError: false,
          _meta: {
            closedSessions: activeSessions.length,
            sessionIds: activeSessions.map(s => s.sessionId),
            finalCapturesSaved: args.saveFinalCapture
          }
        };

      } else {
        // Close specific session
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
          return {
            content: [{
              type: 'text',
              text: `❌ ${missingIdText} It may have already been closed.`
            }],
            isError: true
          };
        }

        const sessionId = session.sessionId;
        console.log(`🔄 [CloseBrowser] Closing browser session: ${sessionId}`);

        // Get session info before closing
        const sessionStats = this.browserService.getSessionStats(sessionId);

        let capturePath: string | undefined;

        // Save final capture if requested
        if (args.saveFinalCapture) {
          console.log(`📄 [CloseBrowser] Saving final capture for session: ${sessionId}`);
          try {
            capturePath = await this.browserService.saveFullPageCapture(sessionId);
          } catch (error) {
            console.warn(`⚠️ [CloseBrowser] Failed to save final capture: ${error}`);
          }
        }

        // Close the session
        await this.browserService.closeSession(sessionId);

        return {
          content: [{
            type: 'text',
            text: `🎯 Browser session closed successfully!

**Session ID**: ${sessionId}
**Agent**: ${sessionStats?.agentId}
**Total Network Requests**: ${sessionStats?.networkRequests || 0}
**Total Console Logs**: ${sessionStats?.consoleLogs || 0}
${args.saveFinalCapture && capturePath ? `**Final Capture**: \`${capturePath}\`` : ''}

The browser window has been closed and resources cleaned up.`
          }],
          isError: false,
          _meta: {
            sessionId,
            sessionStats,
            capturePath,
            finalCapturesSaved: !!capturePath
          }
        };
      }

    } catch (error) {
      console.error(`❌ [CloseBrowser] Error: ${error}`);
      return {
        content: [{
          type: 'text',
          text: `Error closing browser: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }
}
