import { CallToolResult } from '@aglit-ai/types';

import { TerminalSecurityOptions, TerminalService } from '../../../../core/terminal-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  augmentResultWithTerminalHistory,
  resolveTerminalIdSelection,
} from '../terminal-history-utils';
import { sanitizeTerminalOutput } from '../terminal-output-utils';

type ExecutionMode = 'unrestricted' | 'container';

interface ExecuteCommandArgs {
  command: string;
  working_directory?: string;
  environment?: Record<string, unknown>;
  execution_mode?: ExecutionMode;
  terminal_id?: string;
}

export class ExecuteCommandTool {
  get name(): string {
    return '1p_terminal_execute_command';
  }

  get id(): string {
    return '1p_terminal_execute_command';
  }

  get description(): string {
    return `Execute a shell command inside the active terminal session.

Usage:
- Provide a plain command string; the tool runs it headlessly and captures stdout/stderr.
- Optional fields let you override working directory, environment, or execution mode.
- Ideal for non-interactive commands. Use \`terminal_type\` for interactive keystrokes.
- Commands timeout after 5s but continue running in background. Use \`view_terminal\` to see ongoing output.
- For multiple concurrent terminals, use different \`terminal_id\` values (e.g., "dev-server", "tests").`;
  }

  get shortDescription(): string {
    return 'Run a full shell command in the terminal session';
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
        command: {
          type: 'string',
          description: 'Shell command to execute.',
        },
        working_directory: {
          type: 'string',
          description: 'Optional working directory override.',
        },
        environment: {
          type: 'object',
          description: 'Optional environment variable overrides (string values).',
          additionalProperties: true,
        },
        execution_mode: {
          type: 'string',
          enum: ['unrestricted', 'container'],
          description: 'Override execution mode if supported by this agent.',
        },
        terminal_id: {
          type: 'string',
          description:
            'Target a specific terminal session. Provide the terminalId returned by `open_terminal`. If omitted, the most recently opened terminal for this conversation is used.',
        },
      },
      required: ['command'],
    };
  }

  private validateArgs(args: any): asserts args is ExecuteCommandArgs {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.command !== 'string' || !args.command.trim()) {
      throw new Error('command is required and must be a non-empty string.');
    }
    if (
      args.execution_mode &&
      args.execution_mode !== 'unrestricted' &&
      args.execution_mode !== 'container'
    ) {
      throw new Error('execution_mode must be "unrestricted" or "container".');
    }
    if (
      args.environment &&
      (typeof args.environment !== 'object' || Array.isArray(args.environment))
    ) {
      throw new Error('environment must be an object if provided.');
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const executionId = `exec-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    console.log(`🎯 [ExecuteCommandTool:${executionId}] Starting execution with command: ${args.command}`);

    const conversationSessionId = context?.sessionId?.trim();
    let sessionId: string | undefined = conversationSessionId;
    let terminalId: string | undefined;
    let resolvedTerminalId: string | undefined;
    let requestedTerminalId: string | undefined;
    let contextTerminalId: string | undefined;

    try {
      this.validateArgs(args);

      const rawArgs = args as ExecuteCommandArgs & Record<string, unknown>;

      if (typeof rawArgs.terminal_id === 'string' && rawArgs.terminal_id.trim().length > 0) {
        requestedTerminalId = rawArgs.terminal_id.trim();
        terminalId = requestedTerminalId;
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
        console.log('🔧 [ExecuteCommandTool] No terminal found, auto-creating one');
        const autoTerminalId = terminalService.generateTerminalId();
        const autoSessionId = sessionId ?? conversationSessionId ?? autoTerminalId;

        try {
          const securityOptions = this.buildSecurityOptions(args, context);
          securityOptions.terminalId = autoTerminalId;

          await terminalService.getOrCreateSession(
            autoSessionId,
            securityOptions,
            context?.agentId
          );

          resolvedTerminalId = autoTerminalId;
          console.log(`✅ [ExecuteCommandTool] Auto-created terminal: ${autoTerminalId}`);
        } catch (createError) {
          console.error('❌ [ExecuteCommandTool] Failed to auto-create terminal:', createError);
          return {
            content: [
              {
                type: 'text',
                text: `Failed to auto-create terminal: ${createError instanceof Error ? createError.message : String(createError)}`,
              },
            ],
            isError: true,
          };
        }
      }

      const resolvedSessionId = sessionId ?? conversationSessionId ?? resolvedTerminalId;
      sessionId = resolvedSessionId;

      const command = String(args.command ?? '').replace(/\r/g, '\n');
      const trimmedCommand = command.trim();
      const containsNewline = command.includes('\n');
      const startsWithComment = trimmedCommand.startsWith('#');
      const securityOptions = this.buildSecurityOptions(args, context);
      securityOptions.terminalId = resolvedTerminalId;
      securityOptions.sessionId = resolvedSessionId;
      const shouldTypeViaPty = securityOptions.executionMode !== 'container';

      const execPlan =
        shouldTypeViaPty && trimmedCommand.length > 0 && !containsNewline && !startsWithComment;

      if (!execPlan && command.length > 0) {
        const commandDisplayChunk = `${command}\n`;
        terminalService.appendVirtualTerminalChunk(resolvedTerminalId, commandDisplayChunk);
      }

      const displayedCommand = command;
      let executedCommand = command;
      const hasHeredoc = /<<|EOF/.test(command);

      const execResult = execPlan
        ? await (async () => {
            if (hasHeredoc) {
              const fallback = await terminalService.executeCommandInTerminal(
                resolvedTerminalId,
                command,
                securityOptions,
                resolvedSessionId
              );

              const stdoutChunk = fallback.output ? `${fallback.output}\n` : '';
              const stderrChunk = fallback.error ? `${fallback.error}\n` : '';
              const exitInfo =
                typeof fallback.exitCode === 'number' && fallback.exitCode !== 0
                  ? `\n[exit code ${fallback.exitCode}]\n`
                  : '';
              terminalService.appendVirtualTerminalChunk(
                resolvedTerminalId,
                stdoutChunk + stderrChunk + exitInfo
              );
              return fallback;
            }

            if (!trimmedCommand) {
              return await terminalService.executeCommandInTerminal(
                resolvedTerminalId,
                command,
                securityOptions,
                resolvedSessionId
              );
            }

            executedCommand = trimmedCommand;

            // Ensure session exists before sendInput
            if (!terminalService.getSession(resolvedTerminalId)) {
              await terminalService.getOrCreateSession(
                resolvedSessionId,
                securityOptions,
                context?.agentId || 'default'
              );
            }

            // Send command and \r together to avoid duplicate echo
            // When sent separately, the PTY echoes the command, then the shell
            // may re-echo or re-display it when processing \r, causing duplicates
            const commandWithEnter = `${trimmedCommand}\r`;
            const enterResult = await terminalService.sendInput(
              resolvedTerminalId,
              commandWithEnter,
              true,
              resolvedSessionId
            );
            const sanitizedOutput = sanitizeTerminalOutput(enterResult.output, trimmedCommand);
            return {
              output: sanitizedOutput,
              error: '',
              exitCode: 0,
              duration: enterResult.duration,
              workingDirectory: securityOptions.workingDirectory,
              sessionPath: undefined,
              timedOut: false,
            };
          })()
        : await terminalService.executeCommandInTerminal(
            resolvedTerminalId,
            command,
            securityOptions,
            resolvedSessionId
          );

      if (!execPlan) {
        const stdoutChunk = execResult.output ? `${execResult.output}\n` : '';
        const stderrChunk = execResult.error ? `${execResult.error}\n` : '';
        const exitInfo =
          typeof execResult.exitCode === 'number' && execResult.exitCode !== 0
            ? `\n[exit code ${execResult.exitCode}]\n`
            : '';
        terminalService.appendVirtualTerminalChunk(
          resolvedTerminalId,
          stdoutChunk + stderrChunk + exitInfo
        );
      }

      const rawStdout = execResult.output ?? '';
      const rawStderr = execResult.error ?? '';
      const stdout = sanitizeTerminalOutput(rawStdout, executedCommand);
      const stderr = sanitizeTerminalOutput(rawStderr);
      const exitCode = execResult.exitCode;
      const timedOut = execResult.timedOut === true || exitCode === 124;
      const workingDirectory = execResult.workingDirectory ?? securityOptions.workingDirectory;

      const PREVIEW_LIMIT = 5000;
      const buildPreview = (out: string, err: string) => {
        const segments: string[] = [];
        if (out) {
          segments.push(out);
        }
        if (err) {
          segments.push(`\n[stderr]\n${err}`);
        }
        const combined = segments.join('\n').trimEnd();
        if (!combined) {
          return '—';
        }
        if (combined.length <= PREVIEW_LIMIT) {
          return combined;
        }
        const remaining = combined.length - PREVIEW_LIMIT;
        return `${combined.slice(0, PREVIEW_LIMIT)}\n… (truncated ${remaining.toLocaleString()} characters)`;
      };

      const preview = buildPreview(stdout, stderr);
      const messageLines = [
        '**Terminal Command Executed**',
        `• Command: \`${displayedCommand}\``,
        `• Terminal: \`${resolvedTerminalId}\``,
        `• Working directory: \`${workingDirectory ?? 'default'}\``,
        `• Exit code: ${exitCode}`,
        `• Duration: ${execResult.duration}ms`,
      ];

      if (timedOut) {
        messageLines.push(
          '⚠️ Command timed out after 5 s and may still be running. Use `1p_terminal_view_terminal` to follow live output.'
        );
        const longRunningHint =
          this.buildLongRunningHint(executedCommand) ??
          '⏳ Give the shell 5–10 s before calling `1p_terminal_view_terminal` so background commands have time to stream output. Send `<Ctrl+C>` via `1p_terminal_terminal_type` if you need to stop it, and avoid launching new commands until you capture the result.';
        messageLines.push(longRunningHint);
      }

      // Only include output preview if NOT using PTY mode (execPlan=false)
      // When using PTY (execPlan=true), output is already visible in the live stream
      // This prevents duplicate rendering of terminal output
      if (!execPlan) {
        messageLines.push('\n**Output preview (first 5 000 chars)**');
        messageLines.push('```');
        messageLines.push(preview);
        messageLines.push('```');
      } else {
        messageLines.push('\n💡 **Output appears in the live stream below**');
      }

      const baseResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: messageLines.join('\n'),
          },
        ],
        isError: exitCode !== 0,
        _meta: {
          sessionId: resolvedSessionId,
          terminalId: resolvedTerminalId,
          command: executedCommand,
          exitCode,
          executionTime: execResult.duration,
          workingDirectory,
          stdoutLength: stdout.length,
          stderrLength: stderr.length,
          timedOut,
        },
      };

      console.log(`✅ [ExecuteCommandTool:${executionId}] Completed: exitCode=${exitCode}, duration=${execResult.duration}ms`);

      return augmentResultWithTerminalHistory(
        baseResult,
        resolvedSessionId,
        resolvedTerminalId,
        context?.agentId,
        { includeInstructions: false, metadataMode: 'minimal' }
      );
    } catch (error: any) {
      return {
        content: [
          {
            type: 'text',
            text: `**Terminal Execute Command Error**

Unable to run the requested command.

**Error:** ${error?.message ?? error}

Verify the terminal is active with \`view_terminal\` and try again.`,
          },
        ],
        isError: true,
        _meta: {
          sessionId: sessionId,
          terminalId:
            resolvedTerminalId ??
            requestedTerminalId ??
            contextTerminalId ??
            conversationSessionId ??
            'default',
          toolName: 'execute_command',
          error: error?.message ?? String(error),
        },
      };
    }
  }

  private buildSecurityOptions(
    args: ExecuteCommandArgs,
    context?: ToolExecutionContext
  ): TerminalSecurityOptions {
    const options: TerminalSecurityOptions = {
      headless: true,
    };

    const apply = (settings: any) => {
      if (!settings || typeof settings !== 'object') {
        return;
      }

      if (settings.executionMode) {
        options.executionMode = settings.executionMode;
      }
      if (settings.containerRuntime) {
        options.containerRuntime = settings.containerRuntime;
      }
      if (Array.isArray(settings.allowedCommands)) {
        options.allowedCommands = this.mergeUnique(
          options.allowedCommands,
          settings.allowedCommands
        );
      }
      if (Array.isArray(settings.allowedReadDirectories)) {
        options.allowedReadDirectories = this.mergeUnique(
          options.allowedReadDirectories,
          settings.allowedReadDirectories
        );
      }
      if (Array.isArray(settings.allowedWriteDirectories)) {
        options.allowedWriteDirectories = this.mergeUnique(
          options.allowedWriteDirectories,
          settings.allowedWriteDirectories
        );
      }
      if (settings.environmentVariables && typeof settings.environmentVariables === 'object') {
        options.environmentVariables = {
          ...(options.environmentVariables ?? {}),
          ...settings.environmentVariables,
        };
      }
      if (typeof settings.workingDirectory === 'string' && settings.workingDirectory.trim()) {
        options.workingDirectory = settings.workingDirectory.trim();
      }
    };

    const profileSettings = (context as any)?.terminalProfileSettings?.securitySettings;
    apply(profileSettings);

    if (context?.toolContext?.securitySettings) {
      apply(context.toolContext.securitySettings);
    }

    if (args.execution_mode) {
      options.executionMode = args.execution_mode;
    }

    if (typeof args.working_directory === 'string' && args.working_directory.trim()) {
      options.workingDirectory = args.working_directory.trim();
    }

    if (args.environment) {
      const processed = Object.entries(args.environment).filter(
        ([key, value]) => typeof key === 'string' && value !== undefined && value !== null
      );

      if (processed.length > 0) {
        options.environmentVariables = {
          ...(options.environmentVariables ?? {}),
          ...Object.fromEntries(processed.map(([k, v]) => [k, String(v)])),
        };
      }
    }

    return options;
  }

  private buildLongRunningHint(command?: string): string | undefined {
    const normalized = command?.trim().toLowerCase() ?? '';
    if (!normalized) {
      return undefined;
    }

    const heuristics: Array<{ pattern: RegExp; label: string }> = [
      { pattern: /(^|\s)find\b/, label: 'filesystem scan (`find`)' },
      { pattern: /\brg\b|\bripgrep\b/, label: 'ripgrep search (`rg`)' },
      { pattern: /(^|\s)grep\b/, label: 'grep search' },
      { pattern: /\bpnpm\s+install\b|\bnpm\s+install\b|\byarn\s+install\b/, label: 'package install' },
      { pattern: /\bbrew\s+install\b/, label: 'brew install' },
      { pattern: /\bbundle\s+install\b/, label: 'bundle install' },
    ];

    const match = heuristics.find(entry => entry.pattern.test(normalized));
    if (!match) {
      return undefined;
    }

    return `💡 This looks like a ${match.label}. Those commands often exceed the 5 s limit—wait ~5–10 s, then call \`1p_terminal_view_terminal\` for progress or send \`1p_terminal_terminal_type\` with \`<Ctrl+C>\` to cancel. Avoid running new commands until it finishes.`;
  }

  private mergeUnique(current: string[] | undefined, additions: string[]): string[] {
    const next = new Set(current ?? []);
    for (const entry of additions) {
      if (typeof entry === 'string' && entry.trim()) {
        next.add(entry);
      }
    }
    return Array.from(next);
  }
}
