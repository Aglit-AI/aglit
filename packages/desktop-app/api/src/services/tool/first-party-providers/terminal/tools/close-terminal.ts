import { CallToolResult } from '@aglit-ai/types';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import {
    augmentResultWithTerminalHistory,
    resolveTerminalIdSelection,
} from '../terminal-history-service';
import {
    annotateTerminalToolResult,
    applyTerminalReasonMetadata,
    buildWorkingDirectoryMetadata,
    extractReasonFromArgs,
    formatWorkingDirectoryForDisplay,
} from './terminal-tool-utils';

export class CloseTerminalTool {
  get name(): string {
    return 'p1_terminal_close_terminal';
  }

  get id(): string {
    return 'p1_terminal_close_terminal';
  }

  get displayName(): string {
    return 'Close Terminal';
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

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        reason: {
          type: 'string',
          description:
            'Brief explanation for why this terminal is being closed. Displayed in the live stream footer.',
        },
        windowId: {
          type: 'string',
          description:
            'Target terminal ID. Provide the windowId returned by `open_terminal`. If omitted, the most recently opened terminal for this conversation is used.',
        },
        close_all_for_session: {
          type: 'boolean',
          description: 'If true, close all terminals associated with the provided session_id.',
          default: false,
        },
        session_id: {
          type: 'string',
          description:
            'Session ID whose terminals should be closed when close_all_for_session is true.',
        },
      },
      required: [],
    };
  }

  validateArgs(args: any): void {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (args.windowId !== undefined && typeof args.windowId !== 'string') {
      throw new Error('windowId must be a string when provided.');
    }
    if (typeof args.windowId === 'string' && !args.windowId.trim()) {
      throw new Error('windowId cannot be an empty string.');
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: any
  ): Promise<CallToolResult> {
    const conversationSessionId: string | undefined = context?.sessionId?.trim();
    let sessionId: string | undefined = conversationSessionId;
    let windowId: string | undefined;
    let resolvedTerminalId: string | undefined;
    let requestedTerminalId: string | undefined;
    let contextTerminalId: string | undefined;

    try {
      this.validateArgs(args);

      const reason = extractReasonFromArgs(args);

      if (args?.close_all_for_session === true) {
        const targetSessionId =
          (typeof args.session_id === 'string' && args.session_id.trim()) || conversationSessionId;
        if (targetSessionId) {
          await terminalService.closeSession(targetSessionId);
          const sessionResult: CallToolResult = {
            content: [
              {
                type: 'text',
                text: `Closed all terminals for session ${targetSessionId}.`,
              },
            ],
            isError: false,
            _meta: {
              action: 'close_terminal',
              toolName: 'close_terminal',
              sessionId: targetSessionId,
            },
          };
          applyTerminalReasonMetadata(sessionResult, reason, 'close_terminal');
          await annotateTerminalToolResult({
            agentId: context?.agentId ?? args?.agentId,
            sessionId: targetSessionId,
            windowId: undefined,
            toolResult: sessionResult,
            loggerPrefix: 'CloseTerminalTool',
          });
          return sessionResult;
        }
      }

      if (typeof args?.windowId === 'string' && args.windowId.trim().length > 0) {
        requestedTerminalId = args.windowId.trim();
        windowId = requestedTerminalId;
      } else if (typeof args?.windowId === 'number') {
        requestedTerminalId = String(args.windowId);
        windowId = requestedTerminalId;
      }

      if (!windowId && context?.windowId) {
        const trimmed = context.windowId.trim();
        if (trimmed.length > 0) {
          windowId = trimmed;
        }
      }

      contextTerminalId =
        typeof context?.windowId === 'string' && context.windowId.trim().length > 0
          ? context.windowId.trim()
          : undefined;

      resolvedTerminalId = resolveTerminalIdSelection(terminalService, {
        requestedId: requestedTerminalId,
        contextTerminalId,
        conversationSessionId,
      });

      if (!resolvedTerminalId) {
        const missingResult: CallToolResult = {
          content: [
            {
              type: 'text',
              text: 'No active terminal found. Call `open_terminal` first or pass the terminal id explicitly.',
            },
          ],
          isError: true,
          _meta: {
            reason,
            toolReason: reason,
            action: 'close_terminal',
            toolName: 'close_terminal',
          },
        };
        applyTerminalReasonMetadata(missingResult, reason, 'close_terminal');
        return missingResult;
      }

      if (!sessionId) {
        sessionId = resolvedTerminalId;
      }

      console.log(
        `🔄 [CloseTerminalTool] Closing terminal ${resolvedTerminalId} (session ${sessionId})`
      );

      // Check if session exists
      const session = terminalService.getSession(resolvedTerminalId);
      if (!session) {
        const alreadyClosedResult: CallToolResult = {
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
            windowId: resolvedTerminalId,
            alreadyClosed: true,
            action: 'close_terminal',
            reason,
            toolReason: reason,
          },
        };
        applyTerminalReasonMetadata(alreadyClosedResult, reason, 'close_terminal');
        return alreadyClosedResult;
      }

      // Capture session info before closing
      const sessionInfo = {
        sessionId: session.sessionId,
        windowId: session.windowId,
        workingDirectory: session.workingDirectory,
        shell: session.shell,
        executionMode: session.executionMode,
        createdAt: session.createdAt.toISOString(),
        lastActivity: session.lastActivity.toISOString(),
        isActive: session.isActive,
      };

      // Close the session
      await terminalService.closeTerminal(resolvedTerminalId);

      const baseResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `✅ **Terminal Session Closed**

**Session ID:** \`${sessionId}\`
**Terminal ID:** \`${resolvedTerminalId}\`
**Shell:** ${sessionInfo.shell}
**Working Directory:** ${formatWorkingDirectoryForDisplay(sessionInfo.workingDirectory)}
**Execution Mode:** ${sessionInfo.executionMode}
**Duration:** ${sessionInfo.createdAt} → ${sessionInfo.lastActivity}

**Reason:** ${reason}

The terminal session has been successfully closed and all resources have been cleaned up. Session data has been preserved for future analysis.

To start a new terminal session, use \`open_terminal\`.`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId: resolvedTerminalId,
          sessionClosed: true,
          sessionInfo,
          timestamp: new Date().toISOString(),
          action: 'close_terminal',
          reason,
          toolReason: reason,
          ...buildWorkingDirectoryMetadata(sessionInfo.workingDirectory),
        },
      };

      applyTerminalReasonMetadata(baseResult, reason, 'close_terminal');

      const augmentedResult = augmentResultWithTerminalHistory(
        baseResult,
        sessionId,
        resolvedTerminalId,
        session.agentId
      );

      await annotateTerminalToolResult({
        agentId: context?.agentId ?? session.agentId,
        sessionId,
        windowId: resolvedTerminalId,
        toolResult: augmentedResult,
        loggerPrefix: 'CloseTerminalTool',
      });

      return augmentedResult;
    } catch (error: any) {
      console.error(`❌ [CloseTerminalTool] Error closing session:`, error);

      // Check if error is due to pending operations
      const isPendingOperationsError = error.message?.includes('operation(s) still in progress');

      const reason = extractReasonFromArgs(args);

      const errorResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: isPendingOperationsError
              ? `**Cannot Close Terminal - Operations in Progress**

**Session ID:** \`${sessionId}\`
**Terminal ID:** \`${resolvedTerminalId ?? requestedTerminalId ?? contextTerminalId ?? 'default'}\`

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
          windowId: resolvedTerminalId ?? requestedTerminalId ?? contextTerminalId ?? 'default',
          pendingOperationsError: isPendingOperationsError,
          action: 'close_terminal',
          reason,
          toolReason: reason,
        },
      };

      applyTerminalReasonMetadata(errorResult, reason, 'close_terminal');
      return errorResult;
    }
  }
}
