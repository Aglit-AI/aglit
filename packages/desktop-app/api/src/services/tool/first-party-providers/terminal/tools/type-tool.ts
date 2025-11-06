import { CallToolResult } from '@aglit-ai/types';

import { TerminalService } from '../../../../core/terminal-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  augmentResultWithTerminalHistory,
  resolveTerminalIdSelection,
} from '../terminal-history-utils';
import {
  sanitizeTerminalOutput,
  sanitizeTerminalPreview,
} from '../terminal-output-utils';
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
        terminal_id: {
          type: 'string',
          description:
            'Target terminal ID. Provide the terminalId returned by `open_terminal`. If omitted, the most recently opened terminal for this conversation is used.',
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
    const conversationSessionId = context?.sessionId?.trim();
    let sessionId: string | undefined = conversationSessionId;
    let terminalId: string | undefined;
    let resolvedTerminalId: string | undefined;
    let requestedTerminalId: string | undefined;
    let contextTerminalId: string | undefined;
    try {
      this.validateArgs(args);

      const rawArgs = args as Record<string, unknown>;
      if (typeof rawArgs.terminal_id === 'string' && rawArgs.terminal_id.trim().length > 0) {
        requestedTerminalId = rawArgs.terminal_id.trim();
        terminalId = requestedTerminalId;
      }

      const userInitiated = rawArgs.__userInitiated === true;

      if ('__userInitiated' in rawArgs) {
        delete rawArgs.__userInitiated;
      }

      if (!terminalId && context?.terminalId) {
        const trimmed = context.terminalId.trim();
        if (trimmed.length > 0) {
          terminalId = trimmed;
        }
      }

      contextTerminalId =
        typeof context?.terminalId === 'string' && context.terminalId.trim().length > 0
          ? context.terminalId.trim()
          : undefined;

      resolvedTerminalId = resolveTerminalIdSelection(terminalService, {
        requestedId: requestedTerminalId,
        contextTerminalId,
        conversationSessionId,
      });

      // Auto-create terminal if none exists
      if (!resolvedTerminalId) {
        console.log('🔧 [TypeTool] No terminal found, auto-creating one');
        resolvedTerminalId = terminalService.generateTerminalId();
        console.log(`✅ [TypeTool] Auto-generated terminal ID: ${resolvedTerminalId}`);
      }

      const resolvedSessionId = sessionId ?? conversationSessionId ?? resolvedTerminalId;
      sessionId = resolvedSessionId;

      const rawText = args.text_to_be_typed as string;
      const processedInput = textProcessor.process(rawText);

      let session = terminalService.getSession(resolvedTerminalId);
      if (!session || !session.isActive) {
        session = await terminalService.getOrCreateSession(
          resolvedSessionId,
          { terminalId: resolvedTerminalId },
          context?.agentId
        );
      }

      if (!session) {
        throw new Error(`Unable to initialize terminal ${resolvedTerminalId}`);
      }

      const waitForOutput = processedInput.includes('\n') || processedInput.includes('\r');
      const result = await terminalService.sendInput(
        resolvedTerminalId,
        processedInput,
        waitForOutput,
        resolvedSessionId
      );
      const refreshedSession = terminalService.getSession(resolvedTerminalId);
      const buffer = refreshedSession?.ptyBacklog ?? '';
      const MAX_BUFFER_PREVIEW = 2000;
      const bufferTail =
        buffer.length > MAX_BUFFER_PREVIEW ? buffer.slice(-MAX_BUFFER_PREVIEW) : buffer;
      const sanitizedPreview = sanitizeTerminalPreview(bufferTail);
      const preview =
        buffer.length > MAX_BUFFER_PREVIEW && sanitizedPreview
          ? `...\n${sanitizedPreview}`
          : sanitizedPreview || '(buffer empty)';

      const sanitizedOutput = sanitizeTerminalOutput(result.output, processedInput);

      let message = `**Input Sent to Terminal**

Session: \`${resolvedSessionId}\`
Terminal: \`${resolvedTerminalId}\`
Input: \`${rawText}\`
Duration: ${result.duration}ms`;

      if (sanitizedOutput) {
        message += `\n\n**Output**
\`\`\`
${sanitizedOutput}
\`\`\``;
      } else if (waitForOutput) {
        message += `\n\n_No immediate output captured. The command may still be running — check back with \`view_terminal\` or wait for the next prompt._`;
      }

      message += `\n\n**Current Terminal Buffer (tail)**
\`\`\`
${preview.trimEnd()}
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
          sessionId: resolvedSessionId,
          terminalId: resolvedTerminalId,
          input: rawText,
          processedInput,
          executionTime: result.duration,
          hasOutput: Boolean(sanitizedOutput),
          outputLength: sanitizedOutput.length,
        },
      };

      if (userInitiated) {
        response._meta = {
          ...response._meta,
          source: 'user',
          initiatedBy: 'user',
        };
      }

      return augmentResultWithTerminalHistory(
        response,
        resolvedSessionId,
        resolvedTerminalId,
        session.agentId
      );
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
          sessionId: sessionId,
          terminalId: resolvedTerminalId ?? requestedTerminalId ?? contextTerminalId ?? 'default',
          toolName: 'type',
          error: error?.message ?? String(error),
        },
      };
    }
  }
}
