import { CallToolResult } from '@aglit-ai/types';
import { TerminalService } from '../../../../services/core/terminal-service';

export class ExecuteCommandTool {
  get name(): string {
    return 'Execute Command';
  }

  get id(): string {
    return 'execute_command';
  }

  get description(): string {
    return 'Execute a command in an existing terminal session. Requires a session ID from open_terminal. Returns command output with a 30-second default timeout.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description: 'Terminal session ID from open_terminal tool (required).'
        },
        command: {
          type: 'string',
          description: 'Command to execute in the terminal session (required).'
        },
        timeout: {
          type: 'number',
          description: 'Optional timeout in milliseconds. Defaults to 30000 (30 seconds).',
          minimum: 1000,
          maximum: 300000
        }
      },
      required: ['sessionId', 'command']
    };
  }

  validateArgs(args: any): void {
    if (!args.sessionId || typeof args.sessionId !== 'string') {
      throw new Error('sessionId is required and must be a string');
    }
    if (!args.command || typeof args.command !== 'string') {
      throw new Error('command is required and must be a string');
    }
    if (args.timeout && (typeof args.timeout !== 'number' || args.timeout < 1000 || args.timeout > 300000)) {
      throw new Error('timeout must be a number between 1000 and 300000 (1-300 seconds)');
    }
  }

  async execute(terminalService: TerminalService, args: any): Promise<CallToolResult> {
    try {
      this.validateArgs(args);

      const { sessionId, command, timeout = 30000 } = args;

      console.log(`📝 [ExecuteCommandTool] Executing command in session ${sessionId}: ${command}`);

      // Check if session exists
      const session = terminalService.getSession(sessionId);
      if (!session) {
        return {
          content: [{
            type: 'text',
            text: `**Session Not Found**

Session ID \`${sessionId}\` does not exist or has been closed.

Use \`open_terminal\` to create a new session first.`
          }],
          isError: true,
          _meta: {
            error: 'Session not found',
            sessionId
          }
        };
      }

      if (!session.isActive) {
        return {
          content: [{
            type: 'text',
            text: `**Session Inactive**

Session ID \`${sessionId}\` is no longer active.

Use \`open_terminal\` to create a new session.`
          }],
          isError: true,
          _meta: {
            error: 'Session inactive',
            sessionId
          }
        };
      }

      const startTime = Date.now();
      const result = await terminalService.executeCommandInSession(sessionId, command, { timeoutMs: timeout });
      const duration = Date.now() - startTime;

      // Format output for display
      const outputText = result.output || '(no output)';
      const exitCodeText = result.exitCode !== undefined ? `Exit Code: ${result.exitCode}` : 'Exit Code: unknown';
      const durationText = `Duration: ${duration}ms`;

      return {
        content: [{
          type: 'text',
          text: `**Command Executed**

\`\`\`bash
$ ${command}
\`\`\`

**Output:**
\`\`\`
${outputText}
\`\`\`

**${exitCodeText}** | **${durationText}**

${result.error ? `⚠️ Error: ${result.error}` : '✅ Command completed successfully'}`
        }],
        isError: !!result.error,
        _meta: {
          sessionId,
          command,
          output: result.output,
          exitCode: result.exitCode,
          duration: result.duration,
          error: result.error,
          timestamp: new Date().toISOString()
        }
      };
    } catch (error: any) {
      console.error(`❌ [ExecuteCommandTool] Error executing command:`, error);

      return {
        content: [{
          type: 'text',
          text: `**Command Execution Error**

**Error:** ${error.message}

**Common issues:**
- Session ID does not exist (use \`open_terminal\` first)
- Command blocked by security policy
- Command timed out (increase timeout parameter)
- Terminal session became inactive

Use \`view_terminal_history\` to see session state or \`open_terminal\` to create a new session.`
        }],
        isError: true,
        _meta: {
          error: error.message,
          toolName: 'execute_command',
          command: args.command,
          sessionId: args.sessionId
        }
      };
    }
  }
}