import { CallToolResult } from '@aglit-ai/types';
import { TerminalService } from '../../../../core/terminal-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../terminal-history-utils';

export class TypeTool {
  get name(): string {
    return '1p_terminal_terminal_type';
  }

  get id(): string {
    return '1p_terminal_terminal_type';
  }

  get description(): string {
    return 'Type text into a terminal session. Use literal characters like \\n for newlines, \\t for tabs, \\x03 for Ctrl+C, etc. Text is sent directly to the terminal process. Create files using simple echo commands line-by-line. Use a proper file writing tool instead of heredocs. Keep scripts simple and avoid nested quoting';
  }

  get shortDescription(): string {
    return 'Send input to terminal sessions';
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
        text_to_be_typed: {
          type: 'string',
          description: 'Required! Text to type into the terminal. If the previous command was invoked with Enter, assume that you need to type something again. Use literal characters: \\n for Enter, \\t for Tab, \\x03 for Ctrl+C, \\x04 for Ctrl+D, etc.'
        }
      },
      required: ['text_to_be_typed']
    };
  }

  validateArgs(args: any): void {
    if (!args.text_to_be_typed || typeof args.text_to_be_typed !== 'string') {
      throw new Error('text_to_be_typed is required and must be a string');
    }
  }

  async execute(terminalService: TerminalService, args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    let sessionId: string | undefined;

    try {
      this.validateArgs(args);

      sessionId = context?.sessionId;
      if (!sessionId) {
        return {
          content: [{
            type: 'text',
            text: 'sessionId is required in MCP context. This should be provided automatically by the MCP server.'
          }],
          isError: true
        };
      }

      const { text_to_be_typed: text } = args;

      // Get or create the terminal session
      let session = terminalService.getSession(sessionId);
      if (!session) {
        console.log(`📝 [TypeTool] Session ${sessionId} not found, creating new session automatically`);

        // Auto-create session using terminal profile settings from context
        // Default to headless: false so typing goes to PTY-controlled terminal (tmux)
        const securityOptions: any = {
          headless: false,
        };

        // Use terminal profile settings if available (loaded by terminal-provider)
        const terminalProfileSettings = (context as any)?.terminalProfileSettings;
        if (terminalProfileSettings?.securitySettings) {
          console.log(`🔒 [TypeTool] Using terminal profile settings for auto-created session`);
          const profileSecurity = terminalProfileSettings.securitySettings;

          if (profileSecurity.executionMode) {
            securityOptions.executionMode = profileSecurity.executionMode;
          }
          if (profileSecurity.containerRuntime) {
            securityOptions.containerRuntime = profileSecurity.containerRuntime;
          }
          if (Array.isArray(profileSecurity.allowedCommands)) {
            securityOptions.allowedCommands = [...profileSecurity.allowedCommands];
          }
          if (Array.isArray(profileSecurity.allowedReadDirectories)) {
            securityOptions.allowedReadDirectories = [...profileSecurity.allowedReadDirectories];
          }
          if (Array.isArray(profileSecurity.allowedWriteDirectories)) {
            securityOptions.allowedWriteDirectories = [...profileSecurity.allowedWriteDirectories];
          }
          if (profileSecurity.environmentVariables) {
            securityOptions.environmentVariables = {...profileSecurity.environmentVariables};
          }
        }

        // Also inherit any security settings from tool context (may override profile)
        if (context?.toolContext?.securitySettings) {
          const securitySettings = context.toolContext.securitySettings;
          if (Array.isArray(securitySettings.allowedCommands)) {
            securityOptions.allowedCommands = [...securitySettings.allowedCommands];
          }
          if (Array.isArray(securitySettings.allowedReadDirectories)) {
            securityOptions.allowedReadDirectories = [...securitySettings.allowedReadDirectories];
          }
          if (Array.isArray(securitySettings.allowedWriteDirectories)) {
            securityOptions.allowedWriteDirectories = [...securitySettings.allowedWriteDirectories];
          }
        }

        session = await terminalService.getOrCreateSession(sessionId, securityOptions, context?.agentId);
        console.log(`✅ [TypeTool] Auto-created session ${sessionId} with executionMode: ${securityOptions.executionMode || 'unrestricted'}`);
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

      // Process escape sequences and special characters
      const inputToSend = text
        .replace(/\\n/g, '\n')
        .replace(/\\t/g, '\t')
        .replace(/\\r/g, '\r')
        .replace(/\\x([0-9a-fA-F]{2})/g, (_: string, hex: string) => String.fromCharCode(parseInt(hex, 16)));

      console.log(`⌨️ [TypeTool] Typing into session ${sessionId}: "${text}"`);

      // Determine if we should wait for output (if text includes newline, it's likely a command)
      const hasNewline = inputToSend.includes('\n');

      // Send the input to the terminal and wait for output if it's a command
      const result = await terminalService.sendInput(sessionId, inputToSend, hasNewline);

      // Build response with output if available
      let resultText = `**Input Sent to Terminal**

Session: \`${sessionId}\`
Input: \`${text}\`
Duration: ${result.duration}ms

**Terminal State Captured**:
- Command/input logged to session history
- Output captured and saved
- Terminal buffer updated

Terminal history is automatically saved to disk for session analysis and replay.`;

      if (result.output && result.output.trim()) {
        resultText += `

**Output:**
\`\`\`
${result.output}
\`\`\``;
      } else if (hasNewline) {
        resultText += `

**Note:** Command executed but no output captured yet. Use \`view_terminal\` with sessionId \`${sessionId}\` to see current terminal state.`;
      } else {
        resultText += `

**Tip:** Use \`view_terminal\` with sessionId \`${sessionId}\` to see current terminal state or \`snapshot\` to capture complete terminal state.`;
      }

      const baseResult: CallToolResult = {
        content: [{
          type: 'text',
          text: resultText
        }],
        isError: false,
        _meta: {
          sessionId,
          input: text,
          executionTime: result.duration,
          isHeadless: session.headless,
          hasOutput: !!result.output,
          outputLength: result.output?.length || 0,
          terminal: {
            sessionId,
            agentId: session.agentId,
            rawInput: inputToSend,
            rawInputDisplay: text,
            rawOutput: result.output ?? '',
            durationMs: result.duration,
          }
        }
      };

      return augmentResultWithTerminalHistory(baseResult, sessionId, session.agentId);

    } catch (error: any) {
      console.error(`❌ [TypeTool] Error:`, error);

      return {
        content: [{
          type: 'text',
          text: `**Type Error**

**Error:** ${error.message}

**Common issues:**
- Session does not exist or is inactive
- Terminal process has ended
- Invalid escape sequences in text

Check session status with \`view_terminal\`.`
        }],
        isError: true,
        _meta: {
          error: error.message,
          sessionId,
          toolName: 'type'
        }
      };
    }
  }
}
