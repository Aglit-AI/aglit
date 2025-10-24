import { CallToolResult } from '@aglit-ai/types';
import { TerminalService } from '../../../../core/terminal-service';
import { augmentResultWithTerminalHistory } from '../terminal-history-utils';

export class CloseTerminalTool {
  get name(): string {
    return '1p_terminal_close_terminal';
  }

  get id(): string {
    return '1p_terminal_close_terminal';
  }

  get description(): string {
    return 'Close a terminal session and clean up its resources. This will terminate the PTY process and remove the session from memory.';
  }

  get shortDescription(): string {
    return 'Close terminal sessions';
  }

  get categories(): string[] {
    return ['Terminal', 'Command Line', 'System'];
  }

  get providerId(): string {
    return 'system';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {},
      required: [],
    };
  }

  validateArgs(args: any): void {
    // No arguments to validate
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: any
  ): Promise<CallToolResult> {
    let sessionId: string | undefined;

    try {
      this.validateArgs(args);

      sessionId = context?.sessionId;
      if (!sessionId) {
        return {
          content: [
            {
              type: 'text',
              text: 'sessionId is required in MCP context. This should be provided automatically by the MCP server.',
            },
          ],
          isError: true,
        };
      }

      console.log(`🔄 [CloseTerminalTool] Closing terminal session: ${sessionId}`);

      // Check if session exists
      const session = terminalService.getSession(sessionId);
      if (!session) {
        return {
          content: [
            {
              type: 'text',
              text: `**Session Not Found**

Session ID \`${sessionId}\` does not exist or has already been closed.

No action needed - the session is already unavailable.`,
            },
          ],
          isError: false,
          _meta: {
            sessionId,
            alreadyClosed: true,
          },
        };
      }

      // Capture session info before closing
      const sessionInfo = {
        sessionId: session.sessionId,
        workingDirectory: session.workingDirectory,
        shell: session.shell,
        executionMode: session.executionMode,
        createdAt: session.createdAt.toISOString(),
        lastActivity: session.lastActivity.toISOString(),
        isActive: session.isActive,
      };

      // Close the session
      await terminalService.closeSession(sessionId);

      const baseResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `✅ **Terminal Session Closed**

**Session ID:** \`${sessionId}\`
**Shell:** ${sessionInfo.shell}
**Working Directory:** ${sessionInfo.workingDirectory}
**Execution Mode:** ${sessionInfo.executionMode}
**Duration:** ${sessionInfo.createdAt} → ${sessionInfo.lastActivity}

The terminal session has been successfully closed and all resources have been cleaned up. Session data has been preserved for future analysis.

To start a new terminal session, use \`open_terminal\`.`,
          },
        ],
        isError: false,
        _meta: {
          sessionClosed: true,
          sessionInfo,
          timestamp: new Date().toISOString(),
        },
      };

      return augmentResultWithTerminalHistory(baseResult, sessionId, session.agentId);
    } catch (error: any) {
      console.error(`❌ [CloseTerminalTool] Error closing session:`, error);

      // Check if error is due to pending operations
      const isPendingOperationsError = error.message?.includes('operation(s) still in progress');

      return {
        content: [
          {
            type: 'text',
            text: isPendingOperationsError
              ? `**Cannot Close Terminal - Operations in Progress**

**Session ID:** \`${sessionId}\`

${error.message}

**What to do:**
- Wait for the running commands to complete
- Use \`view_terminal\` to check the status
- Try closing again after operations finish

Attempting to close while operations are running could cause data loss or incomplete command execution.`
              : `**Terminal Close Error**

**Error:** ${error.message}

**Session ID:** \`${sessionId}\`

The terminal session could not be closed properly. This may indicate:
- Session was already closed
- PTY process termination failed
- File system cleanup issues

The session may still be removed from active sessions despite the error.`,
          },
        ],
        isError: true,
        _meta: {
          error: error.message,
          toolName: 'close_terminal',
          sessionId,
          pendingOperationsError: isPendingOperationsError,
        },
      };
    }
  }
}
