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
      properties: {
        terminal_id: {
          type: 'string',
          description:
            'Target terminal ID. Defaults to the most recently opened terminal for this conversation.',
        },
      },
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
    const conversationSessionId: string | undefined = context?.sessionId?.trim();
    let sessionId: string | undefined = conversationSessionId;
    let terminalId: string | undefined;

    try {
      this.validateArgs(args);

      if (typeof args?.terminal_id === 'string' && args.terminal_id.trim().length > 0) {
        terminalId = args.terminal_id.trim();
      }

      if (!terminalId && context?.terminalId) {
        const trimmed = context.terminalId.trim();
        if (trimmed.length > 0) {
          terminalId = trimmed;
        }
      }

      if (!terminalId && conversationSessionId) {
        terminalId = terminalService.getLatestTerminalId(conversationSessionId);
      }

      if (!terminalId) {
        return {
          content: [
            {
              type: 'text',
              text:
                'terminal_id is required. Call `open_terminal` first or pass the terminal id explicitly.',
            },
          ],
          isError: true,
        };
      }

      if (!sessionId) {
        sessionId = terminalId;
      }

      console.log(`🔄 [CloseTerminalTool] Closing terminal ${terminalId} (session ${sessionId})`);

      // Check if session exists
      const session = terminalService.getSession(terminalId);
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
            terminalId,
            alreadyClosed: true,
          },
        };
      }

      // Capture session info before closing
      const sessionInfo = {
        sessionId: session.sessionId,
        terminalId: session.terminalId,
        workingDirectory: session.workingDirectory,
        shell: session.shell,
        executionMode: session.executionMode,
        createdAt: session.createdAt.toISOString(),
        lastActivity: session.lastActivity.toISOString(),
        isActive: session.isActive,
      };

      // Close the session
      await terminalService.closeTerminal(terminalId);

      const baseResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `✅ **Terminal Session Closed**

**Session ID:** \`${sessionId}\`
**Terminal ID:** \`${terminalId}\`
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
          sessionId,
          terminalId,
          sessionClosed: true,
          sessionInfo,
          timestamp: new Date().toISOString(),
        },
      };

      return augmentResultWithTerminalHistory(
        baseResult,
        sessionId,
        terminalId,
        session.agentId
      );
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
**Terminal ID:** \`${terminalId}\`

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
          terminalId,
          pendingOperationsError: isPendingOperationsError,
        },
      };
    }
  }
}
