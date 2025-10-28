import { CallToolResult } from '@aglit-ai/types';

import { TerminalService } from '../../../../core/terminal-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../terminal-history-utils';
import {
  PTYTextProcessor,
  TYPING_TOOL_DESCRIPTION_TEMPLATE,
} from '../../../shared/text-input-processor';
import { DesktopService } from '../../desktop/desktop-service';

const textProcessor = new PTYTextProcessor();

export class TypeTool {
  // Accept DesktopService for backwards compatibility (unused today).
  constructor(_desktopService?: DesktopService) {}

  get name(): string {
    return '1p_terminal_terminal_type';
  }

  get id(): string {
    return '1p_terminal_terminal_type';
  }

  get description(): string {
    return `Send raw keystrokes to the active terminal session. ${TYPING_TOOL_DESCRIPTION_TEMPLATE}

Terminal-specific tips:
- Use this for interactive key presses (arrow navigation, tab completion, ANSI shortcuts).
- Commands execute when you include \\r (Enter) or \\n.
- For multi-step edits, send the exact keystrokes you would type manually.`;
  }

  get shortDescription(): string {
    return 'Send keystrokes to an existing terminal session';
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
          description:
            'Keystrokes to send. Use \\r for Enter. Supports angle-bracket chords like "<Ctrl+C>" and arrow keys (<Up>, <Down>).',
        },
      },
      required: ['text_to_be_typed'],
    };
  }

  private validateArgs(args: any): void {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.text_to_be_typed !== 'string' || args.text_to_be_typed.length === 0) {
      throw new Error('text_to_be_typed is required and must be a non-empty string.');
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    let sessionId: string | undefined;
    try {
      this.validateArgs(args);

      const rawArgs = args as Record<string, unknown>;
      sessionId = context?.sessionId;
      const explicitTerminalId =
        typeof rawArgs.terminal_id === 'string' && rawArgs.terminal_id.trim().length > 0
          ? rawArgs.terminal_id.trim()
          : undefined;
      const legacyTerminalSessionId =
        typeof rawArgs.terminal_session_id === 'string' && rawArgs.terminal_session_id.trim().length > 0
          ? rawArgs.terminal_session_id.trim()
          : undefined;
      const providedTerminalSessionId = explicitTerminalId ?? legacyTerminalSessionId;
      const userInitiated = rawArgs.__userInitiated === true;
      if (providedTerminalSessionId) {
        sessionId = providedTerminalSessionId;
      }

      if ('terminal_id' in rawArgs) {
        delete rawArgs.terminal_id;
      }
      if ('terminal_session_id' in rawArgs) {
        delete rawArgs.terminal_session_id;
      }
      if ('__userInitiated' in rawArgs) {
        delete rawArgs.__userInitiated;
      }

      if (!sessionId) {
        return {
          content: [
            {
              type: 'text',
              text: 'sessionId is required. It is normally populated automatically by the MCP server.',
            },
          ],
          isError: true,
        };
      }

      const rawText = args.text_to_be_typed as string;
      const processedInput = textProcessor.process(rawText);

      let session = terminalService.getSession(sessionId);
      if (!session || !session.isActive) {
        session = await terminalService.getOrCreateSession(sessionId, {}, context?.agentId);
      }

      if (!session) {
        throw new Error(`Unable to initialize terminal session ${sessionId}`);
      }

      const waitForOutput = processedInput.includes('\n') || processedInput.includes('\r');
      const result = await terminalService.sendInput(sessionId, processedInput, waitForOutput);
      const refreshedSession = terminalService.getSession(sessionId);
      const buffer = refreshedSession?.ptyBacklog ?? '';
      const MAX_BUFFER_PREVIEW = 2000;
      const preview =
        buffer.length > MAX_BUFFER_PREVIEW
          ? '...\n' + buffer.slice(-MAX_BUFFER_PREVIEW)
          : buffer;

      let message = `**Input Sent to Terminal**

Session: \`${sessionId}\`
Input: \`${rawText}\`
Duration: ${result.duration}ms`;

      if (result.output && result.output.trim()) {
        message += `\n\n**Output**
\`\`\`
${result.output.trimEnd()}
\`\`\``;
      } else if (waitForOutput) {
        message += `\n\n_No immediate output captured. The command may still be running — check back with \`view_terminal\` or wait for the next prompt._`;
      }

      message += `\n\n**Current Terminal Buffer (tail)**
\`\`\`
${preview.trimEnd() || '(buffer empty)'}
\`\`\``;

      const response: CallToolResult = {
        content: [
          {
            type: 'text',
            text: message,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          input: rawText,
          processedInput,
          executionTime: result.duration,
          hasOutput: Boolean(result.output),
          outputLength: result.output?.length ?? 0,
        },
      };

      if (userInitiated) {
        response._meta = {
          ...response._meta,
          source: 'user',
          initiatedBy: 'user',
        };
      }

      return augmentResultWithTerminalHistory(response, sessionId, session.agentId);
    } catch (error: any) {
      return {
        content: [
          {
            type: 'text',
            text: `**Terminal Type Error**

Failed to send input to the terminal.

**Error:** ${error?.message ?? error}

Confirm the session is active with \`view_terminal\`.`,
          },
        ],
        isError: true,
        _meta: {
          sessionId,
          toolName: 'type',
          error: error?.message ?? String(error),
        },
      };
    }
  }
}
