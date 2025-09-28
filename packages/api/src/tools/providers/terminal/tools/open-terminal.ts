import { CallToolResult } from '@aglit-ai/types';
import { TerminalService } from '../../../../services/core/terminal-service';

export class OpenTerminalTool {
  get name(): string {
    return 'Open Terminal';
  }

  get id(): string {
    return 'open_terminal';
  }

  get description(): string {
    return 'Create a new terminal session with unique ID for command execution. Supports terminal app selection and profile-based security controls.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description: 'Optional custom session ID. If not provided, a unique ID will be generated.'
        },
        terminalProfile: {
          type: 'string',
          description: 'Optional terminal profile ID for security controls and shell configuration.'
        },
        workingDirectory: {
          type: 'string',
          description: 'Optional starting working directory. Defaults to home directory or profile setting.'
        },
        shell: {
          type: 'string',
          description: 'Optional shell to use (bash, zsh, etc.). Defaults to profile setting or system shell.',
          enum: ['bash', 'zsh', 'sh']
        },
        terminalApp: {
          type: 'string',
          description: 'Optional terminal application preference.',
          enum: ['terminal', 'iterm2', 'system']
        },
        cols: {
          type: 'number',
          description: 'Optional terminal width in columns. Defaults to 80.'
        },
        rows: {
          type: 'number',
          description: 'Optional terminal height in rows. Defaults to 24.'
        },
        env: {
          type: 'object',
          description: 'Optional environment variables to set for the terminal session.',
          additionalProperties: {
            type: 'string'
          }
        }
      },
      required: []
    };
  }

  validateArgs(args: any): void {
    if (args.cols && (typeof args.cols !== 'number' || args.cols < 10 || args.cols > 500)) {
      throw new Error('cols must be a number between 10 and 500');
    }
    if (args.rows && (typeof args.rows !== 'number' || args.rows < 5 || args.rows > 200)) {
      throw new Error('rows must be a number between 5 and 200');
    }
    if (args.sessionId && typeof args.sessionId !== 'string') {
      throw new Error('sessionId must be a string');
    }
  }

  async execute(terminalService: TerminalService, args: any, context?: { agentId?: string }): Promise<CallToolResult> {
    try {
      this.validateArgs(args);

      console.log(`🚀 [OpenTerminalTool] Creating terminal session with args:`, args);

      const sessionId = args.sessionId || terminalService.generateUniqueSessionId();

      // Create security options from the provided arguments
      const securityOptions = {
        workingDirectory: args.workingDirectory,
        environmentVariables: args.env
      };

      const session = await terminalService.getOrCreateSession(sessionId, securityOptions, context?.agentId);

      const availableApps = ['terminal', 'iterm2', 'system'];

      return {
        content: [{
          type: 'text',
          text: `✅ Terminal session created successfully

**Session ID:** \`${session.sessionId}\`
**Shell:** ${session.shell}
**Working Directory:** ${session.workingDirectory}
**Terminal App:** ${args.terminalApp || 'terminal'}
**Created:** ${session.createdAt.toISOString()}
**Execution Mode:** ${session.executionMode}

Use this session ID with other terminal tools:
- \`execute_command\` - Run commands in this session
- \`view_terminal_history\` - View session history
- \`close_terminal\` - Close this session

Available terminal apps on this system: ${availableApps.join(', ')}`
        }],
        isError: false,
        _meta: {
          sessionId: session.sessionId,
          terminalApp: args.terminalApp || 'terminal',
          workingDirectory: session.workingDirectory,
          shell: session.shell,
          executionMode: session.executionMode
        }
      };
    } catch (error: any) {
      console.error(`❌ [OpenTerminalTool] Error creating terminal session:`, error);

      return {
        content: [{
          type: 'text',
          text: `**Terminal Session Creation Error**

**Error:** ${error.message}

**Common issues:**
- Invalid terminal profile ID
- Insufficient permissions for working directory
- Shell not available on system
- Terminal app not installed

Please check your configuration and try again.`
        }],
        isError: true,
        _meta: {
          error: error.message,
          toolName: 'open_terminal'
        }
      };
    }
  }
}