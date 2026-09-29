import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';

import type { ContainerRuntime } from '../../../../core/container-service';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { SessionManager } from '../../../../core/session-manager';
import type { DesktopAutomationTerminalProvider } from '../../../../core/terminal/desktop-automation-terminal-provider';
import {
  PortMapping,
  TerminalSecurityOptions,
  TerminalService,
  type TerminalSession,
} from '../../../../core/terminal/terminal-automation-service';
import { TerminalProfileService } from '../../../../profile/terminal-profile-service';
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
import { sanitizeTerminalOutput, sanitizeTerminalPreview } from '../terminal-output-service';
import { extractReasonFromArgs, TERMINAL_SESSION_TOOL_ID } from './terminal-tool-utils';

/**
 * Extended context that includes OSA terminal provider
 */
interface ExtendedToolContext extends ToolExecutionContext {
  osaTerminalProvider?: DesktopAutomationTerminalProvider;
  isOsaTerminal?: boolean;
}

const textProcessor = new PTYTextProcessor();

const TYPE_PREVIEW_MAX_LINES = 40;
const TYPE_PREVIEW_MAX_CHARS = 4000;

const previewFromTerminalBacklog = (backlog: string, command?: string): string => {
  const sanitized =
    sanitizeTerminalOutput(backlog, command).trim() || sanitizeTerminalPreview(backlog).trim();
  if (!sanitized) {
    return '';
  }
  const lines = sanitized.replace(/\r\n/g, '\n').split('\n');
  let tail =
    lines.length > TYPE_PREVIEW_MAX_LINES
      ? lines.slice(-TYPE_PREVIEW_MAX_LINES).join('\n')
      : lines.join('\n');
  if (tail.length > TYPE_PREVIEW_MAX_CHARS) {
    tail = tail.slice(-TYPE_PREVIEW_MAX_CHARS);
  }
  return tail.trimEnd();
};

const isUiStreamStartupTerminalInput = (params: {
  reason: string;
  terminalId?: string;
  rawText: string;
}): boolean => {
  const reason = params.reason.trim().toLowerCase();
  const terminalId = params.terminalId?.trim().toLowerCase() ?? '';
  const rawText = params.rawText.trim();

  if (!reason.startsWith('ui:')) {
    return false;
  }

  if (
    reason.includes('start workspace stream') ||
    reason.includes('start live stream') ||
    reason.includes('workspace stream')
  ) {
    return true;
  }

  if (
    terminalId.includes('iphone-launch') &&
    rawText.includes('packages/desktop-app/scripts/iphone/launch-host-iphone-app.js')
  ) {
    return true;
  }

  return false;
};

export class TypeTool {
  // Accept DesktopService for backwards compatibility (unused today).
  constructor(_desktopService?: DesktopService) {}

  get name(): string {
    return TERMINAL_SESSION_TOOL_ID;
  }

  get id(): string {
    return TERMINAL_SESSION_TOOL_ID;
  }

  private validateArgs(args: any): void {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.text !== 'string' || args.text.length === 0) {
      throw new Error('text is required and must be a non-empty string.');
    }
    if (args.submit_command !== undefined && typeof args.submit_command !== 'boolean') {
      throw new Error(
        'submit_command must be a boolean when provided (true to execute, false for partial input).'
      );
    }
  }

  private resolveSubmitCommand(rawArgs: Record<string, unknown>, rawText: string): boolean {
    if (typeof rawArgs.submit_command === 'boolean') {
      return rawArgs.submit_command;
    }
    // Default to execution for command-like input to avoid stalled terminal loops.
    if (rawText.includes('\n') || rawText.includes('\r')) {
      return false;
    }
    return true;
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
      const interpretEscapeSequences = rawArgs.interpret_escape_sequences === true;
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
      // NOTE: Do NOT normalize paths to tildes here - when paths are single-quoted
      // (e.g., in ripgrep commands), the shell won't expand ~ and the command fails.
      // Keep absolute paths as-is so shell commands work correctly.
      const rawText = rawTextInput;
      const submitCommand = this.resolveSubmitCommand(rawArgs, rawText);
      const submitCommandExplicitlyDisabled = rawArgs.submit_command === false;
      // Append \r to execute the command when submit_command is true
      const textToProcess = submitCommand ? `${rawText}\r` : rawText;
      const processedInput = interpretEscapeSequences
        ? textProcessor.process(textToProcess)
        : textToProcess;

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

      // Check if a command is already running BEFORE sending input
      const commandAlreadyRunning = !!session.activeCommandEntryId;
      const commandHistoryIdsBeforeSend = new Set(
        (session.commandHistory ?? []).map(entry => entry.id)
      );

      if (commandAlreadyRunning && submitCommand && !userInitiated) {
        const message = `**Terminal Command Blocked**

Session: \`${resolvedSessionId}\`
Terminal: \`${resolvedTerminalId}\`
Input: \`${rawText}\`
Reason: ${reason}

A previous command is still running in this terminal. The input was not sent, because submitting another command now would queue or corrupt terminal input.

Use \`p1_terminal\` with \`{"action":"view","windowId":"${resolvedTerminalId}"}\` to check progress. Wait for the command to finish, or intentionally stop it with Ctrl+C before sending another command.`;

        const blockedResult: CallToolResult = {
          content: [
            {
              type: 'text',
              text: message,
            },
          ],
          isError: true,
          _meta: {
            sessionId: resolvedSessionId,
            windowId: resolvedTerminalId,
            appId: 'terminal',
            input: rawText,
            processedInput,
            waitForOutput: false,
            inputLength: processedInput.length,
            interpretEscapeSequences,
            reason,
            toolReason: reason,
            toolId: TERMINAL_SESSION_TOOL_ID,
            processStatus: 'running',
            isProcessRunning: true,
            submitCommand,
            submitCommandExplicitlyDisabled,
            commandAlreadyRunning,
            inputBlockedDueToRunningCommand: true,
            inputAppendedNotExecuted: false,
          },
          metadata: {
            toolReason: reason,
            appId: 'terminal',
            windowId: resolvedTerminalId,
            processStatus: 'running',
            toolId: TERMINAL_SESSION_TOOL_ID,
          },
        };

        return augmentResultWithTerminalHistory(
          blockedResult,
          resolvedSessionId,
          resolvedTerminalId,
          session.agentId
        );
      }

      // A previous partial-input action or interrupted write can leave characters at the shell
      // prompt even though no command is active. Submitting the next command without clearing that
      // line corrupts the command (for example `pnpm` becomes `ppnpm`). Ctrl+U is the canonical
      // readline/zsh clear-line sequence. Dispatch the clear and command in one PTY write so the
      // scheduler cannot interleave a stream refresh or another input between them. Partial input
      // remains append-only via submit_command=false.
      const clearedPendingInput = submitCommand && !commandAlreadyRunning;

      const waitForOutput = processedInput.includes('\n') || processedInput.includes('\r');
      const backlogBeforeSend =
        typeof terminalService.getTerminalBacklog === 'function'
          ? terminalService.getTerminalBacklog(resolvedTerminalId)
          : (session.ptyBacklog ?? '');
      const sendResult = await terminalService.sendInput(
        resolvedTerminalId,
        processedInput,
        waitForOutput,
        resolvedSessionId,
        { clearPendingLine: clearedPendingInput }
      );
      let normalizedOutput =
        waitForOutput && typeof sendResult.output === 'string'
          ? sanitizeTerminalOutput(sendResult.output, rawText)
          : '';

      // Re-fetch session to get updated state after command execution
      const updatedSession = terminalService.getSession(resolvedTerminalId);
      const submittedCommandEntry = [...(updatedSession?.commandHistory ?? [])]
        .reverse()
        .find(entry => !commandHistoryIdsBeforeSend.has(entry.id));
      const commandCompletionObserved =
        !updatedSession?.activeCommandEntryId &&
        typeof submittedCommandEntry?.exitCode === 'number';
      // Shell hooks can arrive after sendInput returns. An idle snapshot alone
      // cannot prove the newly submitted command has completed.
      const isProcessRunning =
        !!updatedSession?.activeCommandEntryId ||
        (submitCommand && !commandAlreadyRunning && !commandCompletionObserved);
      const processStatus = isProcessRunning ? 'running' : 'idle';
      if (submitCommand) {
        // Clear-line redraws can echo the previous command before the shell's
        // new-command hook arrives. Only command-correlated output belongs in
        // the new preview; raw PTY deltas include prompt redraws and old text.
        const currentOutput = submittedCommandEntry?.rawOutput ?? submittedCommandEntry?.output;
        normalizedOutput =
          typeof currentOutput === 'string' ? sanitizeTerminalOutput(currentOutput, rawText) : '';
      }
      let commandExitCode: number | null = null;

      const uiStreamStartup = isUiStreamStartupTerminalInput({
        reason,
        terminalId: resolvedTerminalId,
        rawText,
      });

      // `type` owns input dispatch, not the lifetime of the spawned shell command. Keeping this
      // promise open until a prompt returned made watchers and dev servers permanent active tool
      // executions. Report an already-observed fast completion when available; otherwise return
      // the exact terminal/command state immediately and let callers inspect it with `view`.
      const submittedCommandEntryId =
        updatedSession?.activeCommandEntryId ?? submittedCommandEntry?.id;
      if (submitCommand && submittedCommandEntryId && !isProcessRunning && submittedCommandEntry) {
        const completedOutput = submittedCommandEntry.rawOutput ?? submittedCommandEntry.output;
        if (typeof completedOutput === 'string' && completedOutput.trim().length > 0) {
          normalizedOutput = sanitizeTerminalOutput(completedOutput, rawText);
        }
        commandExitCode =
          typeof submittedCommandEntry.exitCode === 'number'
            ? submittedCommandEntry.exitCode
            : null;
      }

      // `sendInput` only waits ~1s, so fast commands often return with an empty delta even
      // though the PTY backlog already has the typed output. Fill the preview from that
      // backlog so chat type previews are not a blank terminal card.
      if (!normalizedOutput.trim() && !submitCommand) {
        const backlog =
          typeof terminalService.getTerminalBacklog === 'function'
            ? terminalService.getTerminalBacklog(resolvedTerminalId)
            : (updatedSession?.ptyBacklog ?? '');
        // Never fill a new command's preview with a previous command's output.
        // If the bounded backlog rotated, wait for correlated output via view.
        if (
          typeof backlog === 'string' &&
          typeof backlogBeforeSend === 'string' &&
          backlog.startsWith(backlogBeforeSend)
        ) {
          normalizedOutput = previewFromTerminalBacklog(
            backlog.slice(backlogBeforeSend.length),
            rawText
          );
        }
      }

      let outputSection = '';
      if (waitForOutput) {
        if (normalizedOutput.length > 0) {
          outputSection = `\n\n**Command Output**\n\`\`\`\n${normalizedOutput}\n\`\`\``;
        } else {
          outputSection =
            '\n\n_No output captured yet—check the terminal live stream or run `p1_terminal` with `{"action":"list"}` for the latest buffer._';
        }
      }

      // Add clear warning if a command was already running when we sent input
      let processStatusSection = '';
      if (commandAlreadyRunning && submitCommand) {
        // This is the critical case: user tried to run a NEW command while one was already running
        // The text was just appended to stdin, NOT executed as a new shell command
        processStatusSection = `\n\n🚨 **WARNING: COMMAND NOT EXECUTED** - A previous command was still running when this input was sent. Your text "${rawText}" was appended to the terminal's input buffer but was NOT executed as a new shell command. The text is just sitting at the prompt or was consumed by the running process.

**What to do:**
1. Wait for the current command to finish, OR
2. Send \`Ctrl+C\` to stop the running command first, THEN re-send your command
3. Use \`p1_terminal {"action":"view"}\` to see the terminal state`;
      } else if (isProcessRunning && waitForOutput) {
        processStatusSection = `\n\n⚠️ **Process Status: RUNNING** - A command is still executing (e.g., dev server, watcher, long-running task). Do NOT send additional commands to this terminal until the process completes or you intentionally stop it with Ctrl+C.`;
      }

      if (submitCommandExplicitlyDisabled) {
        processStatusSection +=
          '\n\n**Execution Hint**: `submit_command` is set to `false`, so this input was typed without an explicit Enter key. For normal command execution, set `submit_command` to `true`.';
      }

      if (uiStreamStartup) {
        return {
          content: [
            {
              type: 'text',
              text: 'Started stream terminal command.',
            },
          ],
          isError: false,
          _meta: {
            hidden: true,
            suppressTimelineDisplay: true,
            sessionId: resolvedSessionId,
            windowId: resolvedTerminalId,
            appId: 'terminal',
            input: rawText,
            processedInput,
            inputLength: processedInput.length,
            interpretEscapeSequences,
            reason,
            toolReason: reason,
            toolId: TERMINAL_SESSION_TOOL_ID,
            processStatus,
            isProcessRunning,
            submitCommand,
            submitCommandExplicitlyDisabled,
            commandAlreadyRunning,
            inputBlockedDueToRunningCommand: false,
            inputAppendedNotExecuted: false,
            uiStreamStartup: true,
          },
          metadata: {
            hidden: true,
            suppressTimelineDisplay: true,
            toolReason: reason,
            appId: 'terminal',
            windowId: resolvedTerminalId,
            processStatus,
            toolId: TERMINAL_SESSION_TOOL_ID,
            uiStreamStartup: true,
          },
        };
      }

      const commandCompletionSection =
        !isProcessRunning && submitCommand
          ? `\nCommand Status: completed${commandExitCode !== null ? ` (exit ${commandExitCode})` : ''}`
          : '';
      const outputHint = isProcessRunning
        ? 'Live output continues in the terminal stream. Use `p1_terminal` with `{"action":"list"}` if you need the latest buffer.'
        : 'The submitted command has returned to the terminal prompt.';
      const message = `**Input Sent to Terminal**

Session: \`${resolvedSessionId}\`
Terminal: \`${resolvedTerminalId}\`
Input: \`${rawText}\`
Reason: ${reason}
Duration: ${sendResult.duration}ms${commandCompletionSection}${outputSection}${processStatusSection}

${outputHint}`;

      const response: CallToolResult = {
        content: [
          {
            type: 'text',
            text: message,
          },
        ],
        isError: commandExitCode !== null && commandExitCode !== 0,
        _meta: {
          sessionId: resolvedSessionId,
          windowId: resolvedTerminalId,
          appId: 'terminal',
          input: rawText,
          processedInput,
          executionTime: sendResult.duration,
          waitForOutput,
          inputLength: processedInput.length,
          interpretEscapeSequences,
          reason,
          toolReason: reason,
          toolId: TERMINAL_SESSION_TOOL_ID,
          processStatus,
          isProcessRunning,
          commandExitCode,
          submitCommand,
          submitCommandExplicitlyDisabled,
          // Flag when input was sent while another command was already running
          // This means the input was NOT executed as a new command
          commandAlreadyRunning,
          inputAppendedNotExecuted: commandAlreadyRunning && submitCommand,
          clearedPendingInput,
        },
      };
      response.metadata = {
        toolReason: reason,
        appId: 'terminal',
        windowId: resolvedTerminalId,
        processStatus,
        commandExitCode,
        toolId: TERMINAL_SESSION_TOOL_ID,
      };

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
        interpretEscapeSequences,
        processStatus,
        isProcessRunning,
        commandExitCode,
        submitCommand,
        submitCommandExplicitlyDisabled,
        commandAlreadyRunning,
        inputAppendedNotExecuted: commandAlreadyRunning && submitCommand,
        clearedPendingInput,
      };
      if (!targetMeta.action) {
        targetMeta.action = 'type';
      }
      if (!targetMeta.toolId) {
        targetMeta.toolId = TERMINAL_SESSION_TOOL_ID;
      }
      augmented._meta = targetMeta;

      // Add structured result for UI rendering (matches P1TerminalSessionOutput schema)
      targetMeta.result = {
        windowId: resolvedTerminalId,
        output: normalizedOutput || undefined,
        processStatus,
        isProcessRunning,
        commandExitCode,
        submitCommand,
        submitCommandExplicitlyDisabled,
        commandAlreadyRunning,
        inputAppendedNotExecuted: commandAlreadyRunning && submitCommand,
      };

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

Confirm the session is active with \`p1_terminal\` \`{"action":"list"}\`.`,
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
    // Keep absolute paths as-is for OSA terminals too
    const rawText = rawTextInput;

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

Use \`p1_terminal\` \`{"action":"list"}\` to find available terminals, then attach with the appropriate tool.${availableText}`,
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
    const submitCommand = this.resolveSubmitCommand(args, rawText);
    const submitCommandExplicitlyDisabled = args.submit_command === false;
    const interpretEscapeSequences = args.interpret_escape_sequences === true;
    // Append \r to execute the command when submit_command is true
    const textToProcess = submitCommand ? `${rawText}\r` : rawText;
    const processedText = interpretEscapeSequences
      ? textProcessor.process(textToProcess)
      : textToProcess;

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

    const executionHint = submitCommandExplicitlyDisabled
      ? '\n\n**Execution Hint**: `submit_command` is set to `false`, so this input was typed without an explicit Enter key. For normal command execution, set `submit_command` to `true`.'
      : '';
    const message = `**Input Sent to External Terminal**

**App:** ${sessionInfo.terminalApp || 'Terminal'} | **Window:** ${sessionInfo.title || 'Untitled'}
**Session ID:** \`${sessionInfo.sessionId}\` | **Terminal ID:** \`${sessionInfo.windowId}\`
**Input:** \`${rawText}\`
**Reason:** ${reason}

Keystrokes have been sent via AppleScript. Use \`p1_terminal\` \`{"action":"view","windowId":"${sessionInfo.windowId}"}\` to see the terminal output.${executionHint}`;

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
        interpretEscapeSequences,
        submitCommand,
        submitCommandExplicitlyDisabled,
        providerType: 'osa',
      },
    };
    return result;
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
        console.warn(
          '⚠️ [TypeTool] Failed to resolve session path for auto-created terminal:',
          error
        );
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

    const applySecuritySettings = (securitySettings?: Record<string, unknown>) => {
      if (!securitySettings) {
        return;
      }
      if (securitySettings.executionMode) {
        securityOptions.executionMode = securitySettings.executionMode as
          | 'container'
          | 'unrestricted'
          | undefined;
      }
      if (securitySettings.containerRuntime) {
        securityOptions.containerRuntime = securitySettings.containerRuntime as
          | ContainerRuntime
          | undefined;
      }
      if (securitySettings.allowedCommands) {
        securityOptions.allowedCommands = [...(securitySettings.allowedCommands as string[])];
      }
      if (securitySettings.allowedReadDirectories) {
        securityOptions.allowedReadDirectories = [
          ...(securitySettings.allowedReadDirectories as string[]),
        ];
      }
      if (securitySettings.allowedWriteDirectories) {
        securityOptions.allowedWriteDirectories = [
          ...(securitySettings.allowedWriteDirectories as string[]),
        ];
      }
      if (securitySettings.environmentVariables) {
        securityOptions.environmentVariables = {
          ...(securitySettings.environmentVariables as Record<string, string>),
          ...securityOptions.environmentVariables,
        };
      }
      if (securitySettings.portMappings) {
        securityOptions.portMappings = [...(securitySettings.portMappings as PortMapping[])];
      }
      if (securitySettings.networkAccess) {
        securityOptions.networkAccess = securitySettings.networkAccess as
          | 'proxy'
          | 'host'
          | 'none'
          | undefined;
      }
      if (!securityOptions.workingDirectory && securitySettings.workingDirectory) {
        securityOptions.workingDirectory = securitySettings.workingDirectory as string;
      }
    };

    const profileSettings = (context as any)?.terminalProfileSettings;
    let securitySettings = profileSettings?.securitySettings as Record<string, unknown> | undefined;
    if (!securitySettings && securityOptions.profileId) {
      try {
        const terminalProfileService =
          container.resolve<TerminalProfileService>(TerminalProfileService);
        const profile = await terminalProfileService.getProfile(securityOptions.profileId);
        securitySettings =
          (profile?.settings?.securitySettings as Record<string, unknown>) || undefined;
      } catch (error) {
        console.warn(
          `⚠️ [TypeTool] Failed to load terminal profile ${securityOptions.profileId}:`,
          error
        );
      }
    }
    if (securityOptions.profileId && !securitySettings) {
      throw new Error(
        `Unable to resolve terminal profile security settings for profile ${securityOptions.profileId}`
      );
    }
    applySecuritySettings(securitySettings);

    securityOptions.environmentVariables = {
      ...securityOptions.environmentVariables,
      AGLIT_AGENT_ID: agentId ?? '',
      AGLIT_SESSION_ID: sessionId,
    };

    return terminalService.getOrCreateSession(sessionId, securityOptions, agentId);
  }
}
