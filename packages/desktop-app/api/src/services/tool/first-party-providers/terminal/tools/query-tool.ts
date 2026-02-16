import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';

import type { ContainerRuntime } from '../../../../core/container-service';
import { SessionManager } from '../../../../core/session-manager';
import {
  PortMapping,
  TerminalSecurityOptions,
  TerminalService,
  type TerminalSession,
} from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  augmentResultWithTerminalHistory,
  resolveTerminalIdSelection,
} from '../terminal-history-service';
import {
  annotateTerminalToolResult,
  extractReasonFromArgs,
  TERMINAL_SESSION_TOOL_ID,
} from './terminal-tool-utils';

/**
 * Read-only base commands that are safe to auto-execute
 */
const READ_ONLY_BASE_COMMANDS = new Set([
  // File viewing
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'bat',
  // File/directory listing
  'ls',
  'll',
  'la',
  'dir',
  'tree',
  'exa',
  'eza',
  // File search
  'find',
  'fd',
  'locate',
  'mdfind',
  // Content search
  'grep',
  'egrep',
  'fgrep',
  'findstr',
  'select-string',
  'rg',
  'ripgrep',
  'ag',
  'ack',
  // File info
  'file',
  'stat',
  'wc',
  'du',
  'df',
  'which',
  'where',
  'whereis',
  'type',
  'command',
  'readlink',
  'realpath',
  // Path utilities
  'pwd',
  'dirname',
  'basename',
  // Text processing (read-only in pipes)
  'sort',
  'uniq',
  'cut',
  'tr',
  'column',
  'nl',
  'tac',
  'rev',
  'paste',
  'join',
  'comm',
  'diff',
  'cmp',
  'strings',
  'hexdump',
  'od',
  'base64',
  // JSON/YAML processing
  'jq',
  'yq',
  // Misc read-only
  'echo',
  'printf',
  'date',
  'cal',
  'env',
  'printenv',
  'uname',
  'whoami',
  'id',
  'hostname',
  // Git (validated separately for subcommands)
  'git',
]);

/**
 * Git subcommands that are read-only
 */
const GIT_READ_ONLY_SUBCOMMANDS = new Set([
  'status',
  'log',
  'diff',
  'show',
  'blame',
  'ls-files',
  'ls-tree',
  'branch',
  'remote',
  'tag',
  'stash',
  'describe',
  'rev-parse',
  'config',
  'shortlog',
  'reflog',
  'name-rev',
  'cat-file',
  'ls-remote',
  'count-objects',
  'for-each-ref',
  'show-ref',
  'verify-commit',
  'verify-tag',
]);

/**
 * Git subcommand arguments that make read-only commands dangerous
 */
const GIT_DANGEROUS_FLAGS: Record<string, RegExp[]> = {
  branch: [/-[dDmM]/], // delete or rename
  remote: [/\b(add|remove|set-url|rename|prune)\b/],
  tag: [/-[dafs]/], // delete, annotate, force, sign
  stash: [/\b(drop|pop|clear|apply)\b/], // only 'list' and 'show' are safe
  config: [/--unset|--remove/], // config reads are OK, writes are not
};

/**
 * Patterns that make any command dangerous
 */
const DANGEROUS_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\$\(/, reason: 'Command substitution $() not allowed' },
  { pattern: /`[^`]*`/, reason: 'Command substitution with backticks not allowed' },
  // Allow stderr redirection to /dev/null (2>/dev/null, 2>&1>/dev/null)
  // but block stdout redirection (>, 1>) to files
  { pattern: /(?<![12&])\s*>\s*(?!\/dev\/null|&)/, reason: 'Output redirection (>) not allowed' },
  { pattern: /1\s*>\s*(?!\/dev\/null|&)/, reason: 'Output redirection (1>) not allowed' },
  { pattern: />>/, reason: 'Append redirection (>>) not allowed' },
  { pattern: /&&/, reason: 'Command chaining (&&) not allowed. Use separate query calls.' },
  { pattern: /\|\|/, reason: 'Command chaining (||) not allowed. Use separate query calls.' },
  { pattern: /(?:^|[^|]);/, reason: 'Command chaining (;) not allowed. Use separate query calls.' },
  { pattern: /\bsed\s+[^|]*-i/, reason: 'sed with -i (in-place edit) not allowed' },
  { pattern: /\bfind\s+[^|]*-exec/, reason: 'find with -exec not allowed' },
  { pattern: /\bfind\s+[^|]*-delete/, reason: 'find with -delete not allowed' },
  { pattern: /\bfind\s+[^|]*-ok/, reason: 'find with -ok not allowed' },
  { pattern: /\bxargs\b/, reason: 'xargs not allowed (can execute arbitrary commands)' },
  { pattern: /\btee\b/, reason: 'tee not allowed (writes to files)' },
  { pattern: /\bawk\s+[^|]*>/, reason: 'awk with output redirection not allowed' },
];

const ANSI_ESCAPE_REGEX =
  // eslint-disable-next-line no-control-regex
  /[\u001B\u009B][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;
const stripAnsi = (value: string): string => value.replace(ANSI_ESCAPE_REGEX, '');
const BACKLOG_FALLBACK_MAX_LINES = 180;
const BACKLOG_FALLBACK_MAX_CHARS = 8000;

function trimBacklogForFallback(value: string): { output: string; truncated: boolean } {
  const normalized = stripAnsi(value).replace(/\r\n/g, '\n').trimEnd();
  if (!normalized) {
    return { output: '', truncated: false };
  }

  const lines = normalized.split('\n');
  const usedLineTrim = lines.length > BACKLOG_FALLBACK_MAX_LINES;
  let tail = (usedLineTrim ? lines.slice(-BACKLOG_FALLBACK_MAX_LINES) : lines).join('\n');
  let truncated = usedLineTrim;

  if (tail.length > BACKLOG_FALLBACK_MAX_CHARS) {
    tail = tail.slice(-BACKLOG_FALLBACK_MAX_CHARS);
    truncated = true;
  }

  return {
    output: tail,
    truncated,
  };
}

export interface QueryValidationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Extract the base command from a command string
 * e.g., "ls -la /path" -> "ls"
 * e.g., "git status" -> "git"
 */
function extractBaseCommand(cmd: string): string {
  const trimmed = cmd.trim();
  // Handle env prefix like "env VAR=value command"
  const withoutEnv = trimmed.replace(/^env\s+\S+=\S+\s+/, '');
  // Get first word
  const match = withoutEnv.match(/^(\S+)/);
  return match ? match[1].toLowerCase() : '';
}

/**
 * Extract git subcommand from a git command
 * e.g., "git status --short" -> "status"
 * e.g., "git log --oneline" -> "log"
 */
function extractGitSubcommand(cmd: string): string | null {
  const match = cmd.match(/\bgit\s+([a-z][-a-z]*)/i);
  return match ? match[1].toLowerCase() : null;
}

/**
 * Validate that a command is read-only
 */
export function validateReadOnlyCommand(command: string): QueryValidationResult {
  if (!command || typeof command !== 'string') {
    return { valid: false, reason: 'Command is required' };
  }

  const trimmed = command.trim();
  if (trimmed.length === 0) {
    return { valid: false, reason: 'Command cannot be empty' };
  }

  // Check for dangerous patterns first
  for (const { pattern, reason } of DANGEROUS_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { valid: false, reason };
    }
  }

  // Split on pipes and validate each command in the pipeline
  const pipeSegments = trimmed.split(/\s*\|\s*/);

  for (const segment of pipeSegments) {
    const segmentTrimmed = segment.trim();
    if (!segmentTrimmed) continue;

    const baseCommand = extractBaseCommand(segmentTrimmed);

    if (!baseCommand) {
      return { valid: false, reason: 'Could not parse command' };
    }

    // Special handling for git
    if (baseCommand === 'git') {
      const subcommand = extractGitSubcommand(segmentTrimmed);
      if (!subcommand) {
        return { valid: false, reason: 'git command requires a subcommand' };
      }

      if (!GIT_READ_ONLY_SUBCOMMANDS.has(subcommand)) {
        return { valid: false, reason: `git ${subcommand} is not a read-only command` };
      }

      // Check for dangerous flags on this subcommand
      const dangerousFlags = GIT_DANGEROUS_FLAGS[subcommand];
      if (dangerousFlags) {
        for (const flagPattern of dangerousFlags) {
          if (flagPattern.test(segmentTrimmed)) {
            return {
              valid: false,
              reason: `git ${subcommand} with dangerous flags not allowed`,
            };
          }
        }
      }

      continue;
    }

    // Check if base command is in the whitelist
    if (!READ_ONLY_BASE_COMMANDS.has(baseCommand)) {
      return { valid: false, reason: `'${baseCommand}' is not a read-only command` };
    }
  }

  return { valid: true };
}

/**
 * QueryTool - Execute read-only shell commands without approval
 *
 * This tool validates that commands are read-only before execution,
 * allowing agents to use familiar shell commands (ls, cat, grep, rg, git status, etc.)
 * without requiring user approval.
 */
export class QueryTool {
  get name(): string {
    return TERMINAL_SESSION_TOOL_ID;
  }

  get id(): string {
    return TERMINAL_SESSION_TOOL_ID;
  }

  private validateArgs(args: Record<string, unknown>): void {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.command !== 'string' || args.command.trim().length === 0) {
      throw new Error('command is required and must be a non-empty string.');
    }
  }

  async execute(
    terminalService: TerminalService,
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const conversationSessionId = context?.sessionId?.trim();
    let sessionId: string | undefined = conversationSessionId;
    let resolvedTerminalId: string | undefined;
    let requestedTerminalId: string | undefined;
    let contextTerminalId: string | undefined;

    try {
      this.validateArgs(args);

      const command = (args.command as string).trim();
      const reason = extractReasonFromArgs(args, `Query: ${command.slice(0, 50)}`);

      // Validate the command is read-only
      const validation = validateReadOnlyCommand(command);
      if (!validation.valid) {
        return {
          content: [
            {
              type: 'text',
              text: `**Read-Only Command Validation Failed**

The command was rejected because it is not a safe read-only operation.

**Reason:** ${validation.reason}

**Command:** \`${command}\`

**Allowed operations:**
- File viewing: cat, head, tail, less, more, bat
- Listing: ls, dir, tree, find, fd, locate
- Search: grep, findstr, rg, ag, ack
- File info: file, stat, wc, du, df, which, where
- Git read-only: git status, git log, git diff, git show, git blame, git branch, git ls-files
- Text processing: sort, uniq, cut, tr, jq, yq
- Pipes between read-only commands are allowed

**Not allowed:**
- Output redirection to files (>, 1>, >>)
- Command chaining (&&, ||, ;)
- Command substitution ($(), \`\`)
- Commands that modify files (rm, mv, cp, mkdir, touch, etc.)
- git commands that modify state (push, commit, add, checkout, etc.)

**Allowed redirections:**
- Stderr to /dev/null: \`2>/dev/null\`
- Stderr to stdout: \`2>&1\`

Use \`p1_terminal\` with \`action: "type"\` for commands that require approval.`,
            },
          ],
          isError: true,
          _meta: {
            action: 'query',
            command,
            validationError: validation.reason,
            toolId: TERMINAL_SESSION_TOOL_ID,
          },
        };
      }

      // Resolve terminal ID
      if (typeof args.windowId === 'string' && args.windowId.trim().length > 0) {
        requestedTerminalId = args.windowId.trim();
      } else if (typeof args.windowId === 'number') {
        requestedTerminalId = String(args.windowId);
      }

      if (context?.windowId) {
        const trimmed = context.windowId.trim();
        if (trimmed.length > 0) {
          contextTerminalId = trimmed;
        }
      }

      resolvedTerminalId = resolveTerminalIdSelection(terminalService, {
        requestedId: requestedTerminalId,
        contextTerminalId,
        conversationSessionId,
      });

      // Auto-create terminal if none exists
      if (!resolvedTerminalId) {
        resolvedTerminalId = terminalService.generateTerminalId();
      }

      const resolvedSessionId = sessionId ?? conversationSessionId ?? resolvedTerminalId;
      sessionId = resolvedSessionId;

      // Get or create terminal session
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

      // Execute the command (append newline to submit) with a synchronous timeout
      const commandWithNewline = `${command}\r`;
      const startTime = Date.now();
      const defaultTimeoutMs = 30000;
      const requestedTimeout =
        typeof args.timeout_ms === 'number'
          ? args.timeout_ms
          : typeof args.timeoutMs === 'number'
            ? args.timeoutMs
            : typeof args.timeout === 'number'
              ? args.timeout
              : undefined;
      const timeoutMs =
        typeof requestedTimeout === 'number' && Number.isFinite(requestedTimeout)
          ? Math.max(1000, Math.min(requestedTimeout, 120000))
          : defaultTimeoutMs;

      let timedOut = false;
      let timeoutHandle: NodeJS.Timeout | null = null;
      const sendInputPromise = terminalService
        .sendInput(
          resolvedTerminalId,
          commandWithNewline,
          true, // wait for output
          resolvedSessionId
        )
        .catch(error => {
          if (!timedOut) {
            throw error;
          }
          console.warn(
            `⏱️ [QueryTool] Terminal query continued after timeout for ${resolvedTerminalId}:`,
            error instanceof Error ? error.message : error
          );
          return { output: '', duration: Date.now() - startTime };
        });

      const timeoutPromise = new Promise<null>(resolve => {
        timeoutHandle = setTimeout(() => {
          timedOut = true;
          resolve(null);
        }, timeoutMs);
        timeoutHandle.unref?.();
      });

      const sendResult = await Promise.race([sendInputPromise, timeoutPromise]);
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
      const duration = Date.now() - startTime;

      const normalizedOutput =
        sendResult && typeof sendResult.output === 'string'
          ? stripAnsi(sendResult.output).trimEnd()
          : '';
      let backlogFallbackOutput = '';
      let backlogFallbackTrimmed = false;
      if (!normalizedOutput) {
        try {
          const backlogSnapshot = await terminalService.getTerminalBacklogSnapshot(
            resolvedTerminalId,
            resolvedSessionId,
            session.agentId
          );
          if (typeof backlogSnapshot === 'string' && backlogSnapshot.trim().length > 0) {
            const trimmedBacklog = trimBacklogForFallback(backlogSnapshot);
            backlogFallbackOutput = trimmedBacklog.output;
            backlogFallbackTrimmed = trimmedBacklog.truncated;
          }
        } catch (backlogError) {
          console.warn(
            `⚠️ [QueryTool] Failed to load backlog fallback for ${resolvedTerminalId}:`,
            backlogError
          );
        }
      }
      const outputFromBacklogFallback = !normalizedOutput && backlogFallbackOutput.length > 0;
      const resolvedOutput = normalizedOutput || backlogFallbackOutput;

      // Re-fetch session to get updated state
      const updatedSession = terminalService.getSession(resolvedTerminalId);
      const isProcessRunning = !!updatedSession?.activeCommandEntryId;
      const processStatus = isProcessRunning ? 'running' : 'idle';

      const buildSlowQueryHint = (): string => {
        const trimmedCommand = command.trim();
        if (!trimmedCommand) {
          return '';
        }
        const isRecursiveSearch =
          /\bgrep\b/i.test(trimmedCommand) && /\s-r\b|\s-R\b|--recursive/i.test(trimmedCommand);
        const isWideSearch =
          /\bC:\\\\Users\\b/i.test(trimmedCommand) ||
          /\bC:\\\\\b/i.test(trimmedCommand) ||
          /\s\/\b/.test(trimmedCommand);
        const isLikelySlow = duration >= 5000 && resolvedOutput.length === 0;
        if (!isLikelySlow && !(isRecursiveSearch && isWideSearch)) {
          return '';
        }
        return [
          '',
          '**Tip:** This query looks expensive. Consider narrowing the path or using ripgrep for faster searches, e.g. `rg -g \"*.json\" \"pattern\" <path>`.',
          '**Tip:** Check progress with `p1_terminal` action `view` (terminal history shows partial output).',
        ].join('\n');
      };

      const buildTimeoutHint = (): string => {
        if (!timedOut) {
          return '';
        }
        return [
          '',
          `**Timeout:** This read-only query exceeded ${Math.round(timeoutMs / 1000)}s, so the response returned early.`,
          '**Tip:** Check progress with `p1_terminal` action `view` (terminal history shows partial output).',
          '**Tip:** Consider narrowing the query or running it in a different terminal if it remains slow.',
        ].join('\n');
      };

      let outputSection = '';
      if (resolvedOutput.length > 0) {
        const heading = outputFromBacklogFallback
          ? '**Output (from terminal backlog)**'
          : '**Output**';
        const trimmedNote =
          outputFromBacklogFallback && backlogFallbackTrimmed
            ? '\n\n_Backlog output trimmed to recent content._'
            : '';
        outputSection = `\n\n${heading}\n\`\`\`\n${resolvedOutput}\n\`\`\`${trimmedNote}`;
      } else {
        outputSection = '\n\n_No output captured._';
      }
      const slowQueryHint = buildSlowQueryHint();
      const timeoutHint = buildTimeoutHint();

      const message = `**Query Executed (Read-Only)**

**Command:** \`${command}\`
**Terminal:** \`${resolvedTerminalId}\`
**Duration:** ${duration}ms
**Reason:** ${reason}${outputSection}${slowQueryHint}${timeoutHint}`;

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
          command,
          executionTime: duration,
          reason,
          toolReason: reason,
          toolId: TERMINAL_SESSION_TOOL_ID,
          action: 'query',
          timedOut,
          timeoutMs,
          outputFromBacklogFallback,
          backlogFallbackTrimmed,
          processStatus,
          isProcessRunning,
          result: {
            windowId: resolvedTerminalId,
            output: resolvedOutput || undefined,
            processStatus,
            isProcessRunning,
          },
        },
      };

      response.metadata = {
        toolReason: reason,
        appId: 'terminal',
        windowId: resolvedTerminalId,
        processStatus,
        toolId: TERMINAL_SESSION_TOOL_ID,
      };

      const augmented = augmentResultWithTerminalHistory(
        response,
        resolvedSessionId,
        resolvedTerminalId,
        session.agentId
      );

      // Annotate terminal stream
      await annotateTerminalToolResult({
        agentId: context?.agentId,
        sessionId,
        windowId: resolvedTerminalId,
        toolResult: augmented,
        loggerPrefix: 'QueryTool',
      });

      return augmented;
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        content: [
          {
            type: 'text',
            text: `**Query Error**

Failed to execute read-only command.

**Error:** ${errorMessage}

Confirm the session is active with \`p1_terminal\` \`{"action":"list"}\`.`,
          },
        ],
        isError: true,
        _meta: {
          sessionId,
          windowId: resolvedTerminalId ?? requestedTerminalId ?? contextTerminalId ?? 'default',
          action: 'query',
          error: errorMessage,
          toolId: TERMINAL_SESSION_TOOL_ID,
        },
      };
    }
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
          '⚠️ [QueryTool] Failed to resolve session path for auto-created terminal:',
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

    const profileSettings = (context as Record<string, unknown>)?.terminalProfileSettings as
      | Record<string, unknown>
      | undefined;
    const securitySettings = profileSettings?.securitySettings as
      | Record<string, unknown>
      | undefined;
    if (securitySettings) {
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
    }

    return terminalService.getOrCreateSession(sessionId, securityOptions, agentId);
  }
}
