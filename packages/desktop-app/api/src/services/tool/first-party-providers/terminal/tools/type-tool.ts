import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';

import { TerminalService } from '../../../../core/terminal-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  augmentResultWithTerminalHistory,
  resolveTerminalIdSelection,
} from '../terminal-history-service';
import {
  PTYTextProcessor,
  TYPING_TOOL_DESCRIPTION_TEMPLATE,
} from '../../../shared/text-input-processor';
import { DesktopService } from '../../../../core/desktop-service';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import { StreamSnapshotService } from '../../../../live-stream/stream-snapshot-service';

const textProcessor = new PTYTextProcessor();
const ANSI_ESCAPE_REGEX =
  /[\u001B\u009B][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;
const stripAnsi = (value: string): string => value.replace(ANSI_ESCAPE_REGEX, '');

export class TypeTool {
  // Accept DesktopService for backwards compatibility (unused today).
  constructor(_desktopService?: DesktopService) {}

  get name(): string {
    return 'p1_terminal_terminal_type';
  }

  get id(): string {
    return 'p1_terminal_terminal_type';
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
        reason: {
          type: 'string',
          description:
            'Brief explanation for why this command is being sent (e.g., "install dependencies", "list repo"). Displayed in the live stream footer.',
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
      const reason =
        typeof rawArgs.reason === 'string' && rawArgs.reason.trim().length > 0
          ? rawArgs.reason.trim()
          : typeof rawArgs.x_aglit_ai_tool_reason === 'string' &&
              (rawArgs.x_aglit_ai_tool_reason as string).trim().length > 0
            ? (rawArgs.x_aglit_ai_tool_reason as string).trim()
            : '';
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
      const sendResult = await terminalService.sendInput(
        resolvedTerminalId,
        processedInput,
        waitForOutput,
        resolvedSessionId
      );
      const refreshedSession = terminalService.getSession(resolvedTerminalId);
      const normalizedOutput =
        waitForOutput && typeof sendResult.output === 'string'
          ? stripAnsi(sendResult.output).trimEnd()
          : '';

      let outputSection = '';
      if (waitForOutput) {
        if (normalizedOutput.length > 0) {
          outputSection = `\n\n**Command Output**\n\`\`\`\n${normalizedOutput}\n\`\`\``;
        } else {
          outputSection =
            '\n\n_No output captured yet—check the terminal live stream or run `p1_terminal_view_terminal` for the latest buffer._';
        }
      }

      const message = `**Input Sent to Terminal**

Session: \`${resolvedSessionId}\`
Terminal: \`${resolvedTerminalId}\`
Input: \`${rawText}\`
Reason: ${reason}
Duration: ${sendResult.duration}ms${outputSection}

Live output continues in the terminal stream. Use \`view_terminal\` if you need the latest buffer.`;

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
          executionTime: sendResult.duration,
          waitForOutput,
          inputLength: processedInput.length,
          reason,
          toolReason: reason,
        },
      };
      response.metadata = { toolReason: reason };

      if (userInitiated) {
        response._meta = {
          ...response._meta,
          source: 'user',
          initiatedBy: 'user',
        };
      }

      const augmented = augmentResultWithTerminalHistory(
        response,
        resolvedSessionId,
        resolvedTerminalId,
        session.agentId
      );

      const targetMeta = augmented._meta ?? {};
      targetMeta.terminal = {
        ...(targetMeta.terminal ?? {}),
        lastOutputPreview: normalizedOutput || null,
        lastOutputLength: normalizedOutput.length,
      };
      if (!targetMeta.action) {
        targetMeta.action = 'type';
      }
      augmented._meta = targetMeta;

      if (context?.agentId && sessionId && resolvedTerminalId) {
        try {
          const streamController = container.resolve(LiveStreamControllerService);
          const streamId = StreamSnapshotService.sanitizeStreamId(resolvedTerminalId);
          await streamController.annotateStreamAction({
            agentId: context.agentId,
            sessionId,
            streamId,
            streamType: 'terminal',
            toolResult: augmented,
          });
        } catch (annotationError) {
          console.warn('⚠️  [TerminalType] Failed to annotate terminal stream:', annotationError);
        }
      }

      return augmented;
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
