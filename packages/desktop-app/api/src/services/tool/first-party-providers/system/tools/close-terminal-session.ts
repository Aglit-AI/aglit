import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTerminalProfileBuilderTool } from '../base-terminal-profile-builder-tool';

/**
 * Close a terminal session by its session ID or window ID.
 */
export class CloseTerminalSessionTool extends BaseTerminalProfileBuilderTool {
  get id(): string {
    return 'p1_system_close_terminal_session';
  }

  get name(): string {
    return 'p1_close_terminal_session';
  }

  get displayName(): string {
    return 'Close Terminal Session';
  }

  get description(): string {
    return 'Close a specific terminal session by session ID or window ID. This will terminate the shell process and clean up associated resources.';
  }

  get shortDescription(): string {
    return 'Close a terminal session';
  }

  get categories(): string[] {
    return ['Sessions', 'Terminal'];
  }

  get providerId(): string {
    return 'terminal-profile-builder';
  }

  get inputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          description: 'Session ID to close',
        },
        windowId: {
          type: 'string',
          description: 'Window ID to close (alternative to sessionId)',
        },
      },
    };
    return schema;
  }

  get outputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        sessionId: { type: 'string' },
        windowId: { type: 'string' },
      },
      required: ['success'],
    };
    return schema;
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { sessionId, windowId } = args;

    if (!sessionId && !windowId) {
      return this.createErrorResult(
        'Either sessionId or windowId is required to close a terminal session.'
      );
    }

    try {
      this.logExecution('Closing terminal session', { sessionId, windowId });

      const terminalService = this.ensureTerminalService();
      const sessions = terminalService.listSessions();

      // Find the session by sessionId or windowId
      let session = null;
      if (sessionId && typeof sessionId === 'string') {
        session = sessions.find(s => s.sessionId === sessionId);
      } else if (windowId && typeof windowId === 'string') {
        session = sessions.find(s => s.windowId === windowId);
      }

      if (!session) {
        const identifier = sessionId || windowId;
        return this.createErrorResult(
          `No active terminal session found with identifier: ${identifier}`
        );
      }

      // Close the session - TerminalService uses windowId as the key
      await terminalService.closeSession(session.windowId);

      return this.createSuccessResult(
        { success: true, sessionId: session.sessionId, windowId: session.windowId },
        `Successfully closed terminal session: ${session.sessionId}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to close terminal session: ${message}`);
    }
  }
}
