import { CallToolResult } from '@aglit-ai/types';

import { TerminalSecurityOptions, TerminalService } from '../../../../core/terminal-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../terminal-history-utils';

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
- Ideal for non-interactive commands. Use \`terminal_type\` for interactive keystrokes.`;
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
            'Target a specific terminal session. Defaults to the most recently opened session for this conversation.',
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
    let sessionId: string | undefined;

    try {
      this.validateArgs(args);

      const rawArgs = args as Record<string, unknown>;
      const explicitSessionId =
        typeof rawArgs.terminal_id === 'string' && rawArgs.terminal_id.trim().length > 0
          ? rawArgs.terminal_id.trim()
          : undefined;
      if ('terminal_id' in rawArgs) {
        delete rawArgs.terminal_id;
      }

      sessionId = explicitSessionId ?? context?.sessionId;
      if (!sessionId) {
        return {
          content: [
            {
              type: 'text',
              text: 'sessionId is required. It should be supplied automatically by the MCP server.',
            },
          ],
          isError: true,
        };
      }

      const command = String(args.command ?? '').replace(/\r/g, '\n');
      const securityOptions = this.buildSecurityOptions(args, context);
      const shouldTypeViaPty = securityOptions.executionMode !== 'container';

      const execPlan = shouldTypeViaPty && command.trim().length > 0;

      // Only manually append command for non-PTY modes (PTY will echo it naturally)
      if (!execPlan && command.length > 0) {
        const commandDisplayChunk = `${command}\n`;
        terminalService.appendVirtualTerminalChunk(sessionId!, commandDisplayChunk);
      }

      const displayedCommand = command;
      let executedCommand = command;
      const hasHeredoc = /<<|EOF/.test(command);

      const execResult = execPlan
        ? await (async () => {
            if (hasHeredoc) {
              const fallback = await terminalService.executeCommandInSession(
                sessionId,
                command,
                securityOptions
              );

              const stdoutChunk = fallback.output ? `${fallback.output}\n` : '';
              const stderrChunk = fallback.error ? `${fallback.error}\n` : '';
              const exitInfo =
                typeof fallback.exitCode === 'number' && fallback.exitCode !== 0
                  ? `\n[exit code ${fallback.exitCode}]\n`
                  : '';
              terminalService.appendVirtualTerminalChunk(
                sessionId!,
                stdoutChunk + stderrChunk + exitInfo
              );
              return fallback;
            }

            const sanitized = /\n/.test(command)
              ? command
                  .split(/\n+/)
                  .map(part => part.trim())
                  .filter(Boolean)
                  .join(' && ')
              : command.trim();

            if (!sanitized) {
              return await terminalService.executeCommandInSession(
                sessionId,
                command,
                securityOptions
              );
            }

            executedCommand = sanitized;

            await terminalService.sendInput(sessionId!, sanitized, false);
            const enterResult = await terminalService.sendInput(sessionId!, '\r', true);
            return {
              output: enterResult.output ?? '',
              error: '',
              exitCode: 0,
              duration: enterResult.duration,
              workingDirectory: securityOptions.workingDirectory,
              sessionPath: undefined,
              timedOut: false,
            };
          })()
        : await terminalService.executeCommandInSession(sessionId, command, securityOptions);

      if (!execPlan) {
        const stdoutChunk = execResult.output ? `${execResult.output}\n` : '';
        const stderrChunk = execResult.error ? `${execResult.error}\n` : '';
        const exitInfo =
          typeof execResult.exitCode === 'number' && execResult.exitCode !== 0
            ? `\n[exit code ${execResult.exitCode}]\n`
            : '';
        terminalService.appendVirtualTerminalChunk(
          sessionId!,
          stdoutChunk + stderrChunk + exitInfo
        );
      }

      const stdout = execResult.output ?? '';
      const stderr = execResult.error ?? '';
      const exitCode = execResult.exitCode;
      const timedOut = execResult.timedOut === true || exitCode === 124;
      const workingDirectory = execResult.workingDirectory ?? securityOptions.workingDirectory;

      const truncate = (value: string, limit = 4000) => {
        if (value.length <= limit) return value;
        return `${value.slice(0, limit)}\n… (truncated ${value.length - limit} characters)`;
      };

      const block = (label: string, body: string) =>
        `**${label}**\n\`\`\`\n${truncate(body)}\n\`\`\``;

      let message = `**Terminal Command Executed**

Session: \`${sessionId}\`
Command: \`${displayedCommand}\`
Working directory: \`${workingDirectory ?? 'default'}\`
Exit code: ${exitCode}
Duration: ${execResult.duration}ms`;

      if (timedOut) {
        message +=
          '\n\n⚠️ Command exceeded the 10s limit. Showing partial output; use `1p_terminal_view_terminal` shortly to review the full results.';
      }

      if (stdout.trim()) {
        message += `\n\n${block('Stdout', stdout.trimEnd())}`;
      }
      if (stderr.trim()) {
        message += `\n\n${block('Stderr', stderr.trimEnd())}`;
      }
      if (!stdout.trim() && !stderr.trim()) {
        message += `\n\n_No output produced._`;
      }

      const baseResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: message,
          },
        ],
        isError: exitCode !== 0,
        _meta: {
          sessionId,
          command: executedCommand,
          exitCode,
          executionTime: execResult.duration,
          workingDirectory,
          terminal: {
            sessionId,
            agentId: context?.agentId,
            command,
            stdout,
            stderr,
            durationMs: execResult.duration,
          },
          timedOut,
        },
      };

      return augmentResultWithTerminalHistory(baseResult, sessionId, context?.agentId);
    } catch (error: any) {
      return {
        content: [
          {
            type: 'text',
            text: `**Terminal Execute Command Error**

Unable to run the requested command.

**Error:** ${error?.message ?? error}

Verify the session is active with \`view_terminal\` and try again.`,
          },
        ],
        isError: true,
        _meta: {
          sessionId,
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
