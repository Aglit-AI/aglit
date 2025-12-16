import { CallToolResult } from '@aglit-ai/types';
import os from 'os';
import { container } from 'tsyringe';

import { DesktopService } from '../../../../core/desktop-automation-service';
import { SessionManager } from '../../../../core/session-manager';
import type { DesktopAutomationTerminalProvider } from '../../../../core/terminal/desktop-automation-terminal-provider';
import {
  TerminalSecurityOptions,
  TerminalService,
  type TerminalSession,
} from '../../../../core/terminal/terminal-automation-service';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import {
  PTYTextProcessor,
  TYPING_TOOL_DESCRIPTION_TEMPLATE,
} from '../../../shared/text-input-processor';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  augmentResultWithTerminalHistory,
  resolveTerminalIdSelection,
} from '../terminal-history-service';
import { extractReasonFromArgs } from './terminal-tool-utils';

/**
 * Extended context that includes OSA terminal provider
 */
interface ExtendedToolContext extends ToolExecutionContext {
  osaTerminalProvider?: DesktopAutomationTerminalProvider;
  isOsaTerminal?: boolean;
}

const textProcessor = new PTYTextProcessor();
const ANSI_ESCAPE_REGEX =
  /[\u001B\u009B][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;
const stripAnsi = (value: string): string => value.replace(ANSI_ESCAPE_REGEX, '');

export class TypeTool {
  // Accept DesktopService for backwards compatibility (unused today).
  constructor(_desktopService?: DesktopService) {}

  get name(): string {
    return 'p1_terminal_type';
  }

  get id(): string {
    return 'p1_terminal_type';
  }

  get displayName(): string {
    return 'Execute Command in Terminal';
  }

  get description(): string {
    return `Send raw keystrokes to the active terminal session. ${TYPING_TOOL_DESCRIPTION_TEMPLATE}

Terminal-specific tips:
- Set submit_command=true to execute the command (automatically presses Enter after typing).
- Set submit_command=false when you want to type text without executing (e.g., partial input, tab completion).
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

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        text: {
          type: 'string',
          description:
            'The command or keystrokes to send. Supports angle-bracket chords like "<Ctrl+C>" and arrow keys (<Up>, <Down>).',
        },
        submit_command: {
          type: 'boolean',
          description:
            'Set to true to execute the command (presses Enter after typing). Set to false for partial input or when using tab completion.',
        },
        reason: {
          type: 'string',
          description:
            'Brief explanation for why this command is being sent (e.g., "install dependencies", "list repo"). Displayed in the live stream footer.',
        },
        windowId: {
          type: 'string',
          description:
            'Target terminal ID. Provide the windowId returned by `open_terminal`. If omitted, the most recently opened terminal for this conversation is used.',
        },
      },
      required: ['text', 'submit_command'],
    };
  }

  private validateArgs(args: any): void {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.text !== 'string' || args.text.length === 0) {
      throw new Error('text is required and must be a non-empty string.');
    }
    if (typeof args.submit_command !== 'boolean') {
      throw new Error(
        'submit_command is required and must be a boolean (true to execute, false for partial input).'
      );
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const conversationSessionId = context?.sessionId?.trim();
    let sessionId: string | undefined = conversationSessionId;
    let windowId: string | undefined;
    let resolvedTerminalId: string | undefined;
    let requestedTerminalId: string | undefined;
    let contextTerminalId: string | undefined;
    try {
      this.validateArgs(args);

      const rawArgs = args as Record<string, unknown>;
      const reason = extractReasonFromArgs(rawArgs, 'Send keystrokes');
      if (typeof rawArgs.windowId === 'string' && rawArgs.windowId.trim().length > 0) {
        requestedTerminalId = rawArgs.windowId.trim();
        windowId = requestedTerminalId;
      } else if (typeof rawArgs.windowId === 'number') {
        requestedTerminalId = String(rawArgs.windowId);
        windowId = requestedTerminalId;
      }

      const userInitiated = rawArgs.__userInitiated === true;

      if ('__userInitiated' in rawArgs) {
        delete rawArgs.__userInitiated;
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

      // Check if this is an OSA (external) terminal session
      const extContext = context as ExtendedToolContext | undefined;
      const candidateId = requestedTerminalId || contextTerminalId;
      const isOsaTerminal =
        extContext?.isOsaTerminal ||
        (candidateId &&
          (candidateId.startsWith('osa-terminal-') || candidateId.startsWith('external-')));

      if (isOsaTerminal && extContext?.osaTerminalProvider && candidateId) {
        return this.typeOsaTerminal(extContext.osaTerminalProvider, candidateId, rawArgs, context);
      }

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

      const rawTextInput = typeof args.text === 'string' ? args.text : '';
      const rawText = this.normalizeHostHomePaths(rawTextInput);
      const submitCommand = args.submit_command === true;
      // Append \r to execute the command when submit_command is true
      const textToProcess = submitCommand ? `${rawText}\r` : rawText;
      const processedInput = textProcessor.process(textToProcess);

      let session = terminalService.getSession(resolvedTerminalId);
      if (!session || !session.isActive) {
        session = await this.initializeTerminalSession(
          terminalService,
          resolvedSessionId,
          resolvedTerminalId,
          args,
          context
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
      const normalizedOutput =
        waitForOutput && typeof sendResult.output === 'string'
          ? stripAnsi(sendResult.output).trimEnd()
          : '';

      // Re-fetch session to get updated state after command execution
      const updatedSession = terminalService.getSession(resolvedTerminalId);
      const isProcessRunning = !!(updatedSession?.activeCommandEntryId);
      const processStatus = isProcessRunning ? 'running' : 'idle';

      let outputSection = '';
      if (waitForOutput) {
        if (normalizedOutput.length > 0) {
          outputSection = `\n\n**Command Output**\n\`\`\`\n${normalizedOutput}\n\`\`\``;
        } else {
          outputSection =
            '\n\n_No output captured yet—check the terminal live stream or run `p1_terminal_view_terminal` for the latest buffer._';
        }
      }

      // Add process status warning if still running
      let processStatusSection = '';
      if (isProcessRunning && waitForOutput) {
        processStatusSection = `\n\n⚠️ **Process Status: RUNNING** - A command is still executing (e.g., dev server, watcher, long-running task). Do NOT send additional commands to this terminal until the process completes or you intentionally stop it with Ctrl+C.`;
      }

      const message = `**Input Sent to Terminal**

Session: \`${resolvedSessionId}\`
Terminal: \`${resolvedTerminalId}\`
Input: \`${rawText}\`
Reason: ${reason}
Duration: ${sendResult.duration}ms${outputSection}${processStatusSection}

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
          windowId: resolvedTerminalId,
          appId: 'terminal',
          input: rawText,
          processedInput,
          executionTime: sendResult.duration,
          waitForOutput,
          inputLength: processedInput.length,
          reason,
          toolReason: reason,
          processStatus,
          isProcessRunning,
        },
      };
      response.metadata = { toolReason: reason, appId: 'terminal', windowId: resolvedTerminalId, processStatus };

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
        processStatus,
        isProcessRunning,
      };
      if (!targetMeta.action) {
        targetMeta.action = 'type';
      }
      augmented._meta = targetMeta;

      if (context?.agentId && sessionId && resolvedTerminalId) {
        try {
          const streamController = container.resolve(LiveStreamControllerService);
          const streamId = resolvedTerminalId; // Terminal IDs are already safe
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
          windowId: resolvedTerminalId ?? requestedTerminalId ?? contextTerminalId ?? 'default',
          toolName: 'type',
          error: error?.message ?? String(error),
        },
      };
    }
  }

  /**
   * Type text into an OSA (external) terminal session
   */
  private async typeOsaTerminal(
    osaProvider: DesktopAutomationTerminalProvider,
    terminalIdOrSessionId: string,
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const reason = extractReasonFromArgs(args, 'Send keystrokes');
    const rawTextInput = typeof args.text === 'string' ? args.text : '';
    const rawText = this.normalizeHostHomePaths(rawTextInput);

    // Find the session - could be sessionId or windowId
    let sessionInfo = osaProvider.getSessionInfo(terminalIdOrSessionId);

    // If not found by sessionId, try to find by windowId
    if (!sessionInfo) {
      const sessions = osaProvider.listSessions();
      sessionInfo = sessions.find(s => s.windowId === terminalIdOrSessionId) || null;
    }

    if (!sessionInfo) {
      const osaSessions = osaProvider.listSessions();

      let availableText = '';
      if (osaSessions.length > 0) {
        availableText = `\n\n**Attached OSA Sessions:**\n${osaSessions
          .map(s => `- \`${s.sessionId}\` (${s.terminalApp}: ${s.title || 'Untitled'})`)
          .join('\n')}`;
      }

      return {
        content: [
          {
            type: 'text',
            text: `**OSA Terminal Not Found**

Terminal \`${terminalIdOrSessionId}\` is not an active OSA terminal session.

Use \`list_open_terminals\` to find available terminals, then attach with the appropriate tool.${availableText}`,
          },
        ],
        isError: true,
        _meta: {
          toolName: 'type',
          windowId: terminalIdOrSessionId,
          action: 'type',
          reason,
          toolReason: reason,
          providerType: 'osa',
        },
      };
    }

    // Process the text for OSA
    const submitCommand = args.submit_command === true;
    // Append \r to execute the command when submit_command is true
    const textToProcess = submitCommand ? `${rawText}\r` : rawText;
    const processedText = textProcessor.process(textToProcess);

    // Type into the terminal
    const typeResult = await osaProvider.type(sessionInfo.sessionId, processedText, {
      pressEnter: false, // The text already includes enter keys if needed
    });

    if (!typeResult.success) {
      return {
        content: [
          {
            type: 'text',
            text: `**OSA Terminal Type Error**

Failed to send keystrokes to ${sessionInfo.terminalApp || 'terminal'} window.

**Error:** ${typeResult.error}

**Possible causes:**
- Terminal window may have been closed
- Accessibility permissions may be required
- System Events may have timed out`,
          },
        ],
        isError: true,
        _meta: {
          toolName: 'type',
          sessionId: sessionInfo.sessionId,
          windowId: sessionInfo.windowId,
          action: 'type',
          reason,
          toolReason: reason,
          providerType: 'osa',
        },
      };
    }

    const message = `**Input Sent to External Terminal**

**App:** ${sessionInfo.terminalApp || 'Terminal'} | **Window:** ${sessionInfo.title || 'Untitled'}
**Session ID:** \`${sessionInfo.sessionId}\` | **Terminal ID:** \`${sessionInfo.windowId}\`
**Input:** \`${rawText}\`
**Reason:** ${reason}

Keystrokes have been sent via AppleScript. Use \`view_terminal\` to see the terminal output.`;

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: message,
        },
      ],
      isError: false,
      _meta: {
        toolName: 'type',
        sessionId: sessionInfo.sessionId,
        windowId: sessionInfo.windowId,
        appId: 'terminal',
        terminalApp: sessionInfo.terminalApp,
        windowTitle: sessionInfo.title,
        input: rawText,
        processedInput: processedText,
        action: 'type',
        reason,
        toolReason: reason,
        providerType: 'osa',
      },
    };
    return result;
  }

  private normalizeHostHomePaths(input: string): string {
    if (typeof input !== 'string' || input.length === 0) {
      return input;
    }

    const homeDir = os.homedir();
    if (!homeDir) {
      return input;
    }

    const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const normalizedHome = homeDir.replace(/\\/g, '/');
    const homeRegex = new RegExp(escapeRegExp(normalizedHome), 'g');

    // Preserve the original slash style by applying replacement on a normalized copy,
    // then reusing the original string for non-home segments.
    const inputForwardSlashes = input.replace(/\\/g, '/');
    const replaced = inputForwardSlashes.replace(homeRegex, '~');
    return replaced;
  }

  private async initializeTerminalSession(
    terminalService: TerminalService,
    sessionId: string,
    windowId: string,
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<TerminalSession> {
    const agentId = context?.agentId;
    let resolvedWorkingDirectory: string | undefined;

    if (agentId) {
      try {
        const sessionManager = container.resolve<SessionManager>(SessionManager);
        resolvedWorkingDirectory = sessionManager.getSessionPath(agentId, sessionId);
      } catch (error) {
        console.warn('⚠️ [TypeTool] Failed to resolve session path for auto-created terminal:', error);
      }
    }

    const securityOptions: TerminalSecurityOptions = {
      windowId,
      workingDirectory: resolvedWorkingDirectory,
      environmentVariables: {},
      profileId:
        typeof args.terminalProfileId === 'string' && args.terminalProfileId.trim().length > 0
          ? args.terminalProfileId.trim()
          : undefined,
    };

    const profileSettings = (context as any)?.terminalProfileSettings;
    const securitySettings = profileSettings?.securitySettings;
    if (securitySettings) {
      if (securitySettings.executionMode) {
        securityOptions.executionMode = securitySettings.executionMode;
      }
      if (securitySettings.containerRuntime) {
        securityOptions.containerRuntime = securitySettings.containerRuntime;
      }
      if (securitySettings.allowedCommands) {
        securityOptions.allowedCommands = [...securitySettings.allowedCommands];
      }
      if (securitySettings.allowedReadDirectories) {
        securityOptions.allowedReadDirectories = [...securitySettings.allowedReadDirectories];
      }
      if (securitySettings.allowedWriteDirectories) {
        securityOptions.allowedWriteDirectories = [...securitySettings.allowedWriteDirectories];
      }
      if (securitySettings.environmentVariables) {
        securityOptions.environmentVariables = {
          ...securitySettings.environmentVariables,
          ...securityOptions.environmentVariables,
        };
      }
      if (securitySettings.portMappings) {
        securityOptions.portMappings = [...securitySettings.portMappings];
      }
      if (securitySettings.networkAccess) {
        securityOptions.networkAccess = securitySettings.networkAccess;
      }
      if (!securityOptions.workingDirectory && securitySettings.workingDirectory) {
        securityOptions.workingDirectory = securitySettings.workingDirectory;
      }
    }

    return terminalService.getOrCreateSession(sessionId, securityOptions, agentId);
  }
}
