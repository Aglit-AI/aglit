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
  TERMINAL_SESSION_TOOL_ID,
} from './terminal-tool-utils';

export class CloseTerminalTool {
  get name(): string {
    return TERMINAL_SESSION_TOOL_ID;
  }

  get id(): string {
    return TERMINAL_SESSION_TOOL_ID;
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
              action: 'close',
              toolName: 'terminal_session',
              sessionId: targetSessionId,
              toolId: TERMINAL_SESSION_TOOL_ID,
            },
          };
          applyTerminalReasonMetadata(sessionResult, reason, 'close', {
            toolId: TERMINAL_SESSION_TOOL_ID,
          });
          await annotateTerminalToolResult({
            employeeId: context?.employeeId ?? args?.employeeId,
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
              text: 'No active terminal found. Call `p1_terminal` with `{"action":"open"}` first or pass the terminal id explicitly.',
            },
          ],
          isError: true,
          _meta: {
            reason,
            toolReason: reason,
            action: 'close',
            toolName: 'terminal_session',
            toolId: TERMINAL_SESSION_TOOL_ID,
          },
        };
        applyTerminalReasonMetadata(missingResult, reason, 'close', {
          toolId: TERMINAL_SESSION_TOOL_ID,
        });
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
              text: `**Terminal Close Could Not Be Verified**

Terminal ID \`${resolvedTerminalId}\` is unavailable in this runtime.

No close was performed. This does not prove that a terminal owned by another runtime has stopped.`,
            },
          ],
          isError: true,
          _meta: {
            sessionId,
            windowId: resolvedTerminalId,
            closeVerified: false,
            action: 'close',
            reason,
            toolReason: reason,
            toolId: TERMINAL_SESSION_TOOL_ID,
          },
        };
        applyTerminalReasonMetadata(alreadyClosedResult, reason, 'close', {
          toolId: TERMINAL_SESSION_TOOL_ID,
        });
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

To start a new terminal session, use \`p1_terminal\` with \`{"action":"open"}\`.`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId: resolvedTerminalId,
          sessionClosed: true,
          sessionInfo,
          timestamp: new Date().toISOString(),
          action: 'close',
          reason,
          toolReason: reason,
          toolId: TERMINAL_SESSION_TOOL_ID,
          ...buildWorkingDirectoryMetadata(sessionInfo.workingDirectory),
        },
      };

      applyTerminalReasonMetadata(baseResult, reason, 'close', {
        toolId: TERMINAL_SESSION_TOOL_ID,
      });

      const augmentedResult = augmentResultWithTerminalHistory(
        baseResult,
        sessionId,
        resolvedTerminalId,
        session.employeeId
      );

      await annotateTerminalToolResult({
        employeeId: context?.employeeId ?? session.employeeId,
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
- Use \`p1_terminal\` with \`{"action":"list"}\` to check the status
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
          toolName: 'terminal_session',
          sessionId,
          windowId: resolvedTerminalId ?? requestedTerminalId ?? contextTerminalId ?? 'default',
          pendingOperationsError: isPendingOperationsError,
          action: 'close',
          reason,
          toolReason: reason,
          toolId: TERMINAL_SESSION_TOOL_ID,
        },
      };

      applyTerminalReasonMetadata(errorResult, reason, 'close', {
        toolId: TERMINAL_SESSION_TOOL_ID,
      });
      return errorResult;
    }
  }
}
