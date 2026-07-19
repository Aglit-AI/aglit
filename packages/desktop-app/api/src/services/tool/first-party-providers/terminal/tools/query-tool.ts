import { CallToolResult } from '@aglit-ai/types';
import os from 'os';
import path from 'path';
import { container } from 'tsyringe';

import type { ContainerRuntime } from '../../../../core/container-service';
import { SessionManager } from '../../../../core/session-manager';
import {
  PortMapping,
  TerminalSecurityOptions,
  TerminalService,
  type CommandHistoryEntry,
  type TerminalSession,
} from '../../../../core/terminal/terminal-automation-service';
import { TerminalProfileService } from '../../../../profile/terminal-profile-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  augmentResultWithTerminalHistory,
  resolveTerminalIdSelection,
} from '../terminal-history-service';
import {
  cleanForComparison,
  sanitizeTerminalOutput,
  sanitizeTerminalPreview,
} from '../terminal-output-service';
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
  'sed',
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
  'jobs',
  'lsof',
  'pgrep',
  'ps',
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
  { pattern: /[\r\n]/, reason: 'Multiline commands are not allowed' },
  { pattern: /\$\(/, reason: 'Command substitution $() not allowed' },
  { pattern: /`[^`]*`/, reason: 'Command substitution with backticks not allowed' },
  // Allow stderr redirection to /dev/null (2>/dev/null, 2>&1>/dev/null)
  // but block stdout redirection (>, 1>) to files
  { pattern: /(?<![12&])\s*>\s*(?!\/dev\/null|&)/, reason: 'Output redirection (>) not allowed' },
  { pattern: /1\s*>\s*(?!\/dev\/null|&)/, reason: 'Output redirection (1>) not allowed' },
  { pattern: />>/, reason: 'Append redirection (>>) not allowed' },
  {
    pattern: /\|\|/,
    reason: 'Command chaining (||) not allowed. Use && only for read-only commands.',
  },
  { pattern: /\bsed\s+[^|]*-i/, reason: 'sed with -i (in-place edit) not allowed' },
  { pattern: /\bfind\s+[^|]*-exec/, reason: 'find with -exec not allowed' },
  { pattern: /\bfind\s+[^|]*-delete/, reason: 'find with -delete not allowed' },
  { pattern: /\bfind\s+[^|]*-ok/, reason: 'find with -ok not allowed' },
  { pattern: /\btee\b/, reason: 'tee not allowed (writes to files)' },
  { pattern: /\bawk\s+[^|]*>/, reason: 'awk with output redirection not allowed' },
];

const BACKLOG_FALLBACK_MAX_LINES = 180;
const BACKLOG_FALLBACK_MAX_CHARS = 8000;
const QUERY_RESPONSE_MAX_CHARS = 16_000;
const BACKLOG_FALLBACK_RETRY_ATTEMPTS = 12;
const BACKLOG_FALLBACK_RETRY_DELAY_MS = 250;
const SEND_INPUT_STALL_TIMEOUT_MS = 4000;
const MAX_CHAINED_READ_ONLY_COMMANDS = 4;
const QUERY_TERMINAL_ID_PREFIX = 'aglit-query';
const EXPENSIVE_SEARCH_REASON =
  'Expensive search rejected. Use p1_file search_paths/search_content for repo files, or use a bounded ripgrep command such as `rg -n -m 100 "pattern" <scoped-path>`. For large Aglit app logs, inspect a recent slice with `tail -n 20000 "<log-path>" | rg -n -m 100 "pattern"`.';
const INVALID_CHAINING_REASON =
  'Invalid command chaining syntax. Use non-empty segments: "<read-only> && <read-only>".';
const CHAIN_LIMIT_REASON = `Too many chained commands. Maximum allowed is ${MAX_CHAINED_READ_ONLY_COMMANDS}.`;
const SINGLE_AMPERSAND_REASON =
  'Single ampersand (&) is not allowed. Use && between read-only commands.';
const PROMPT_LIKE_LINE_PATTERNS: RegExp[] = [
  /^[➜❯]\s+.+$/,
  /^[^/\s]+@[^:\s]+:[^%$#>\s]+(?:\s+[^%$#>]+)?\s*[%$#>]\s*$/,
  /^[~/.\w\-]+(?:\s+git:\([^)]+\))?(?:\s+[✗✔!?])?\s*[%$#>]\s*$/,
];
const PAGER_NOISE_LINE_PATTERNS: RegExp[] = [
  /^\(END\)$/i,
  /^HELP -- Press RETURN for more, or q when done$/i,
  /^No next tag\s+\(press RETURN\)$/i,
  /^Use (new )?bottom of screen behavior\s+\(press RETURN\)$/i,
  /^Don't use line numbers\s+\(press RETURN\)$/i,
  /^Use line numbers\s+\(press RETURN\)$/i,
  /^~+$/,
  /^nvm is not compatible with .*npm_config_prefix/i,
  /^Run `unset npm_config_prefix` to unset it\.$/i,
];

interface QueryTrackingMarkers {
  startMarker: string;
  endMarker: string;
}

function normalizeNewlines(value: string): string {
  return value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function normalizeRecordedCommand(command: string): string {
  return normalizeNewlines(command).trim();
}

function extractCommandScopedOutput(rawOutput: string, command: string): string {
  if (!rawOutput) {
    return '';
  }

  const normalizedOutput = normalizeNewlines(rawOutput);
  const normalizedCommand = normalizeRecordedCommand(command);
  if (!normalizedCommand) {
    return normalizedOutput;
  }

  const commandIndex = normalizedOutput.lastIndexOf(normalizedCommand);
  if (commandIndex < 0) {
    return normalizedOutput;
  }

  let outputStart = commandIndex + normalizedCommand.length;
  while (outputStart < normalizedOutput.length) {
    const character = normalizedOutput[outputStart];
    if (character === '\n') {
      outputStart += 1;
      continue;
    }
    break;
  }

  return normalizedOutput.slice(outputStart);
}

function sanitizeQueryOutput(rawOutput: string, commandContext: string): string {
  if (!rawOutput) {
    return '';
  }

  const scopedOutput = extractCommandScopedOutput(rawOutput, commandContext);
  const candidateOutput = scopedOutput || rawOutput;
  const sanitized = stripTrailingPromptLikeLines(
    stripPagerNoiseLines(sanitizeTerminalOutput(candidateOutput, commandContext).trimEnd())
  );
  if (!sanitized) {
    return '';
  }

  const normalizedSanitized = cleanForComparison(sanitized);
  if (!normalizedSanitized) {
    return '';
  }

  const normalizedCommand = cleanForComparison(commandContext);
  if (normalizedCommand && normalizedSanitized === normalizedCommand) {
    return '';
  }

  const filteredLines = sanitized
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => {
      const normalizedLine = cleanForComparison(line);
      if (!normalizedLine) {
        return false;
      }
      if (!normalizedCommand) {
        return true;
      }
      return normalizedLine !== normalizedCommand;
    });

  return filteredLines.join('\n').trim();
}

function extractTrackedQueryOutput(
  rawOutput: string,
  commandContext: string,
  tracking?: QueryTrackingMarkers
): string {
  if (!rawOutput) {
    return '';
  }

  if (!tracking) {
    return sanitizeQueryOutput(rawOutput, commandContext);
  }

  const normalizedOutput = normalizeNewlines(rawOutput);
  const startIndex = normalizedOutput.lastIndexOf(tracking.startMarker);
  if (startIndex < 0) {
    // Headless PTY execution can occasionally return only the tail of the echoed wrapper while
    // the complete command result has already been persisted to command history. Treating that
    // shell fragment as real output prevents the reliable history fallback from running and
    // surfaces text such as `__aglit_query_status=$?` instead of the command result.
    if (
      normalizedOutput.includes('__aglit_query_status') ||
      normalizedOutput.includes(tracking.endMarker)
    ) {
      return '';
    }
    return sanitizeQueryOutput(rawOutput, commandContext);
  }

  let contentStart = startIndex + tracking.startMarker.length;
  while (contentStart < normalizedOutput.length && normalizedOutput[contentStart] === '\n') {
    contentStart += 1;
  }

  const endIndex = normalizedOutput.indexOf(tracking.endMarker, contentStart);
  const scopedOutput =
    endIndex >= 0
      ? normalizedOutput.slice(contentStart, endIndex)
      : normalizedOutput.slice(contentStart);

  return sanitizeQueryOutput(scopedOutput, commandContext);
}

function getLatestMatchingCommandEntry(
  history: CommandHistoryEntry[],
  commandForExecution: string | string[]
): CommandHistoryEntry | undefined {
  const normalizedTargets = (
    Array.isArray(commandForExecution) ? commandForExecution : [commandForExecution]
  )
    .map(candidate => normalizeRecordedCommand(candidate))
    .filter(Boolean);
  if (normalizedTargets.length === 0) {
    return undefined;
  }

  for (let index = history.length - 1; index >= 0; index -= 1) {
    const entry = history[index];
    if (!entry || typeof entry.command !== 'string') {
      continue;
    }

    if (normalizedTargets.includes(normalizeRecordedCommand(entry.command))) {
      return entry;
    }
  }

  return undefined;
}

function stripTrailingPromptLikeLines(output: string): string {
  if (!output) {
    return '';
  }

  const lines = output.replace(/\r\n/g, '\n').split('\n');
  while (lines.length > 0) {
    const candidate = lines[lines.length - 1]?.trim();
    if (!candidate) {
      lines.pop();
      continue;
    }
    if (PROMPT_LIKE_LINE_PATTERNS.some(pattern => pattern.test(candidate))) {
      lines.pop();
      continue;
    }
    break;
  }

  return lines.join('\n').trimEnd();
}

function stripPagerNoiseLines(output: string): string {
  if (!output) {
    return '';
  }

  const cleanedLines = output
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter(line => !PAGER_NOISE_LINE_PATTERNS.some(pattern => pattern.test(line.trim())));

  return cleanedLines.join('\n').trimEnd();
}

function trimBacklogForFallback(
  value: string,
  commandContext?: string,
  tracking?: QueryTrackingMarkers
): { output: string; truncated: boolean } {
  const normalizedValue = normalizeNewlines(value);
  const scopedOutput =
    typeof commandContext === 'string' && commandContext.trim().length > 0
      ? extractTrackedQueryOutput(value, commandContext, tracking)
      : '';
  const hasAnyTrackedQueryMarker = /__AGLIT_QUERY_[A-Za-z0-9_]+_(?:START|END)__(?::\d+)?/.test(
    normalizedValue
  );
  if (tracking && (normalizedValue.includes(tracking.startMarker) || hasAnyTrackedQueryMarker)) {
    const scopedOnly = scopedOutput.trimEnd();
    if (!scopedOnly) {
      return { output: '', truncated: false };
    }
    const lines = scopedOnly.split('\n');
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
  const genericOutput = stripTrailingPromptLikeLines(
    stripPagerNoiseLines(sanitizeTerminalPreview(value).replace(/\r\n/g, '\n').trimEnd())
  );
  const normalized = (
    scopedOutput ||
    (typeof commandContext === 'string' && commandContext.trim().length > 0
      ? sanitizeQueryOutput(genericOutput, commandContext)
      : genericOutput)
  ).trimEnd();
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

export function trimQueryOutputForResponse(value: string): {
  output: string;
  truncated: boolean;
  originalLength: number;
} {
  if (value.length <= QUERY_RESPONSE_MAX_CHARS) {
    return { output: value, truncated: false, originalLength: value.length };
  }

  // Preserve context at the beginning and summaries/errors at the end. The complete
  // output remains in terminal history/backlog instead of being duplicated into chat.
  const marker = `\n\n… [${(value.length - QUERY_RESPONSE_MAX_CHARS).toLocaleString()} characters omitted from chat; open terminal history for the complete output] …\n\n`;
  const available = Math.max(0, QUERY_RESPONSE_MAX_CHARS - marker.length);
  const headLength = Math.ceil(available * 0.6);
  const tailLength = available - headLength;
  return {
    output: `${value.slice(0, headLength)}${marker}${value.slice(-tailLength)}`,
    truncated: true,
    originalLength: value.length,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export interface QueryValidationResult {
  valid: boolean;
  reason?: string;
}

const ENV_ASSIGNMENT_PREFIX_REGEX = /^[A-Za-z_][A-Za-z0-9_]*=\S+$/;
const GIT_GLOBAL_FLAGS_WITH_VALUE = new Set([
  '-c',
  '-C',
  '--exec-path',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
  '--super-prefix',
]);
const UNSAFE_CD_PREFIX_REASON =
  'Unsafe cd prefix detected. Use a literal path form such as `cd ~/repo && git status`.';

function tokenizeCommand(command: string): string[] {
  return command
    .trim()
    .split(/\s+/)
    .map(token => token.trim())
    .filter(Boolean);
}

function stripEnvironmentPrefix(command: string): string {
  const tokens = tokenizeCommand(command);
  if (tokens.length === 0) {
    return '';
  }

  let index = 0;
  if (tokens[index].toLowerCase() === 'env') {
    index += 1;
  }

  while (index < tokens.length && ENV_ASSIGNMENT_PREFIX_REGEX.test(tokens[index])) {
    index += 1;
  }

  return tokens.slice(index).join(' ');
}

function parseSafeCdPrefix(command: string): {
  readOnlyCommand: string;
  cdPrefix: string | null;
  error?: string;
} {
  const trimmed = command.trim();
  if (!trimmed.includes('&&')) {
    return { readOnlyCommand: trimmed, cdPrefix: null };
  }

  const match = trimmed.match(/^cd\s+((?:--\s+)?(?:'[^']*'|"[^"]*"|[^\s;&|]+))\s*&&\s+(.+)$/i);
  if (!match) {
    return {
      readOnlyCommand: trimmed,
      cdPrefix: null,
    };
  }

  const cdPathExpression = match[1].trim();
  if (/[`$()|;]/.test(cdPathExpression)) {
    return {
      readOnlyCommand: trimmed,
      cdPrefix: null,
      error: UNSAFE_CD_PREFIX_REASON,
    };
  }

  const readOnlyCommand = match[2].trim();
  if (!readOnlyCommand) {
    return {
      readOnlyCommand: trimmed,
      cdPrefix: null,
      error: 'Command cannot be empty',
    };
  }

  return {
    readOnlyCommand,
    cdPrefix: `cd ${cdPathExpression}`,
  };
}

function splitReadOnlyChain(command: string): {
  segments: string[];
  separators: string[];
  error?: string;
} {
  const segments: string[] = [];
  const separators: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escaped = false;

  for (let index = 0; index < command.length; index += 1) {
    const character = command[index];
    const next = command[index + 1];

    if (escaped) {
      current += character;
      escaped = false;
      continue;
    }

    if (character === '\\' && !inSingleQuote) {
      current += character;
      escaped = true;
      continue;
    }

    if (character === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      current += character;
      continue;
    }

    if (character === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      current += character;
      continue;
    }

    if (!inSingleQuote && !inDoubleQuote && character === '&') {
      if (next === '&') {
        const segment = current.trim();
        if (!segment) {
          return { segments: [], separators: [], error: INVALID_CHAINING_REASON };
        }
        segments.push(segment);
        separators.push('&&');
        current = '';
        index += 1;
        continue;
      }
      return { segments: [], separators: [], error: SINGLE_AMPERSAND_REASON };
    }

    if (!inSingleQuote && !inDoubleQuote && character === ';') {
      const segment = current.trim();
      if (!segment) {
        return { segments: [], separators: [], error: INVALID_CHAINING_REASON };
      }
      segments.push(segment);
      separators.push(';');
      current = '';
      continue;
    }

    current += character;
  }

  if (inSingleQuote || inDoubleQuote) {
    return { segments: [], separators: [], error: 'Unterminated quote in command.' };
  }

  const lastSegment = current.trim();
  if (!lastSegment) {
    return { segments: [], separators: [], error: INVALID_CHAINING_REASON };
  }
  segments.push(lastSegment);

  if (segments.length > MAX_CHAINED_READ_ONLY_COMMANDS) {
    return { segments: [], separators: [], error: CHAIN_LIMIT_REASON };
  }

  return { segments, separators };
}

function splitPipelineSegments(command: string): { segments: string[]; error?: string } {
  const segments: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escaped = false;

  for (let index = 0; index < command.length; index += 1) {
    const character = command[index];
    const next = command[index + 1];

    if (escaped) {
      current += character;
      escaped = false;
      continue;
    }

    if (character === '\\' && !inSingleQuote) {
      current += character;
      escaped = true;
      continue;
    }

    if (character === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      current += character;
      continue;
    }

    if (character === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      current += character;
      continue;
    }

    if (!inSingleQuote && !inDoubleQuote && character === '|') {
      if (next === '|') {
        current += character;
        continue;
      }

      const segment = current.trim();
      if (!segment) {
        return { segments: [], error: 'Invalid pipeline syntax. Use non-empty segments around |.' };
      }
      segments.push(segment);
      current = '';
      continue;
    }

    current += character;
  }

  if (inSingleQuote || inDoubleQuote) {
    return { segments: [], error: 'Unterminated quote in command.' };
  }

  const lastSegment = current.trim();
  if (!lastSegment) {
    return { segments: [], error: 'Invalid pipeline syntax. Use non-empty segments around |.' };
  }
  segments.push(lastSegment);

  return { segments };
}

function ensureGitNoPager(command: string): string {
  const trimmed = command.trim();
  if (!trimmed) {
    return trimmed;
  }

  const startsWithGitLikeCommand = /^((env\s+)?([A-Za-z_][A-Za-z0-9_]*=\S+\s+)*)?git\b/i.test(
    trimmed
  );
  if (!startsWithGitLikeCommand) {
    return trimmed;
  }

  if (/\bgit\s+--no-pager\b/i.test(trimmed)) {
    return trimmed;
  }

  return trimmed.replace(/\bgit\b/i, 'git --no-pager');
}

function ensureGitNoPagerAcrossChain(command: string): string {
  const split = splitReadOnlyChain(command);
  if (split.error || split.segments.length <= 1) {
    return ensureGitNoPager(command);
  }

  return split.segments
    .map((segment, index) => {
      const separator = index === 0 ? '' : ` ${split.separators[index - 1] ?? '&&'} `;
      return `${separator}${ensureGitNoPager(segment)}`;
    })
    .join('');
}

function quoteShellPathForCd(targetPath: string): string {
  if (process.platform === 'win32') {
    return `"${targetPath.replace(/"/g, '\\"')}"`;
  }
  return `'${targetPath.replace(/'/g, `'\\''`)}'`;
}

function buildSessionQueryTerminalId(sessionId: string): string {
  const safeSessionId = sessionId
    .trim()
    .replace(/[^a-zA-Z0-9_.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
  return `${QUERY_TERMINAL_ID_PREFIX}-${safeSessionId || 'session'}`;
}

function buildTrackedExecutionCommand(command: string): {
  command: string;
  tracking?: QueryTrackingMarkers;
} {
  if (process.platform === 'win32') {
    return { command };
  }

  const token = `AGLIT_QUERY_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const tracking = {
    startMarker: `__${token}_START__`,
    endMarker: `__${token}_END__`,
  };

  return {
    command: [
      `printf '%s\\n' '${tracking.startMarker}'`,
      `{ ${command}; }`,
      '__aglit_query_status=$?',
      `printf '\\n%s:%s\\n' '${tracking.endMarker}' "$__aglit_query_status"`,
    ].join('; '),
    tracking,
  };
}

function resolveRequestedWorkingDirectory(
  requestedPath: unknown,
  baseDirectory?: string
): string | undefined {
  if (typeof requestedPath !== 'string') {
    return undefined;
  }
  const trimmed = requestedPath.trim();
  if (!trimmed) {
    return undefined;
  }

  const expanded =
    trimmed === '~'
      ? os.homedir()
      : trimmed.startsWith('~/')
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed;

  if (path.isAbsolute(expanded)) {
    return path.resolve(expanded);
  }

  return path.resolve(baseDirectory ?? process.cwd(), expanded);
}

function buildNonInteractiveReadOnlyCommand(command: string, cdPrefix?: string | null): string {
  const commandWithGitPagerDisabled = ensureGitNoPagerAcrossChain(command);
  const baseCommand =
    process.platform === 'win32'
      ? commandWithGitPagerDisabled
      : // Force non-interactive pager behavior to avoid `less` lock-ups in query mode.
        `env PAGER=cat GIT_PAGER=cat LESS=FRX ${commandWithGitPagerDisabled}`;

  if (cdPrefix) {
    return `${cdPrefix} && ${baseCommand}`;
  }
  return baseCommand;
}

/**
 * Extract the base command from a command string
 * e.g., "ls -la /path" -> "ls"
 * e.g., "git status" -> "git"
 */
function extractBaseCommand(cmd: string): string {
  const command = stripEnvironmentPrefix(cmd);
  const match = command.match(/^(\S+)/);
  return match ? match[1].toLowerCase() : '';
}

function validateXargsReadOnlyCommand(command: string): QueryValidationResult {
  const tokens = tokenizeCommand(stripEnvironmentPrefix(command));
  const xargsIndex = tokens.findIndex(token => token.toLowerCase() === 'xargs');
  if (xargsIndex < 0) {
    return { valid: true };
  }

  let index = xargsIndex + 1;
  while (index < tokens.length && tokens[index].startsWith('-')) {
    index += 1;
  }

  const childCommand = tokens[index]?.toLowerCase();
  const allowedChildren = new Set([
    'cat',
    'cut',
    'du',
    'file',
    'head',
    'jq',
    'sed',
    'sort',
    'stat',
    'tail',
    'wc',
  ]);
  if (!childCommand || !allowedChildren.has(childCommand)) {
    return {
      valid: false,
      reason:
        'xargs is only allowed when it dispatches a constrained read-only command such as stat, wc, du, file, jq, sed, head, or tail.',
    };
  }

  return { valid: true };
}

function validateResourceEfficientReadOnlyCommand(command: string): QueryValidationResult {
  const normalizedCommand = command.trim();
  if (!normalizedCommand) {
    return { valid: true };
  }

  const parsed = parseSafeCdPrefix(normalizedCommand);
  const commandForValidation = parsed.readOnlyCommand;
  const chain = splitReadOnlyChain(commandForValidation);
  if (chain.error) {
    return { valid: true };
  }

  for (const chainSegment of chain.segments) {
    const pipeline = splitPipelineSegments(chainSegment);
    if (pipeline.error) {
      continue;
    }

    const isBoundedByTailOrHead =
      pipeline.segments.length > 1 &&
      /^(?:env\s+)?(?:tail|head)\b/i.test(stripEnvironmentPrefix(pipeline.segments[0] ?? ''));

    for (const segment of pipeline.segments) {
      const segmentTrimmed = segment.trim();
      if (!segmentTrimmed) {
        continue;
      }

      const baseCommand = extractBaseCommand(segmentTrimmed);
      const isLegacyGrep =
        baseCommand === 'grep' || baseCommand === 'egrep' || baseCommand === 'fgrep';
      if (!isLegacyGrep) {
        continue;
      }

      const lowerSegment = segmentTrimmed.toLowerCase();
      const hasRecursiveFlag =
        /(?:^|\s)-[A-Za-z]*[rR][A-Za-z]*(?:\s|$)/.test(segmentTrimmed) ||
        /\s--recursive(?:\s|$)/i.test(segmentTrimmed);
      const targetsAglitAppLogs =
        /mcp-stdio\.log/i.test(segmentTrimmed) ||
        /application support\/aglit ai\/logs/i.test(lowerSegment) ||
        /application\\ support\\\/aglit\\ ai\\\/logs/i.test(lowerSegment);
      const hasMatchLimit =
        /(?:^|\s)-m\s*\d+\b/.test(segmentTrimmed) ||
        /(?:^|\s)--max-count(?:=|\s+)\d+\b/i.test(segmentTrimmed);

      if (hasRecursiveFlag) {
        return {
          valid: false,
          reason: `${EXPENSIVE_SEARCH_REASON} Recursive grep is not allowed in query mode because it can saturate CPU.`,
        };
      }

      if (targetsAglitAppLogs && !isBoundedByTailOrHead && !hasMatchLimit) {
        return {
          valid: false,
          reason: `${EXPENSIVE_SEARCH_REASON} Direct grep over Aglit app logs must be bounded.`,
        };
      }
    }
  }

  return { valid: true };
}

/**
 * Extract git subcommand from a git command
 * e.g., "git status --short" -> "status"
 * e.g., "git log --oneline" -> "log"
 */
function extractGitSubcommand(cmd: string): string | null {
  const tokens = tokenizeCommand(stripEnvironmentPrefix(cmd));
  if (tokens.length === 0 || tokens[0].toLowerCase() !== 'git') {
    return null;
  }

  let index = 1;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === '--') {
      index += 1;
      break;
    }
    if (token.startsWith('-')) {
      if (GIT_GLOBAL_FLAGS_WITH_VALUE.has(token)) {
        index += 1;
      }
      index += 1;
      continue;
    }
    return token.toLowerCase();
  }

  return index < tokens.length ? tokens[index].toLowerCase() : null;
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

  const parsed = parseSafeCdPrefix(trimmed);
  if (parsed.error) {
    return { valid: false, reason: parsed.error };
  }
  const commandForValidation = parsed.readOnlyCommand;

  // Check for dangerous patterns first
  for (const { pattern, reason } of DANGEROUS_PATTERNS) {
    if (pattern.test(commandForValidation)) {
      return { valid: false, reason };
    }
  }

  const chain = splitReadOnlyChain(commandForValidation);
  if (chain.error) {
    return { valid: false, reason: chain.error };
  }

  const resourceValidation = validateResourceEfficientReadOnlyCommand(commandForValidation);
  if (!resourceValidation.valid) {
    return resourceValidation;
  }

  for (const chainSegment of chain.segments) {
    // Split on unquoted pipes and validate each command in the pipeline
    const pipeline = splitPipelineSegments(chainSegment);
    if (pipeline.error) {
      return { valid: false, reason: pipeline.error };
    }

    for (const segment of pipeline.segments) {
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

      if (baseCommand === 'xargs') {
        const xargsValidation = validateXargsReadOnlyCommand(segmentTrimmed);
        if (!xargsValidation.valid) {
          return xargsValidation;
        }
        continue;
      }

      // Check if base command is in the whitelist
      if (!READ_ONLY_BASE_COMMANDS.has(baseCommand)) {
        return { valid: false, reason: `'${baseCommand}' is not a read-only command` };
      }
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
- Text processing: sort, uniq, cut, sed, tr, jq, yq
- Pipes between read-only commands are allowed

**Not allowed:**
- Output redirection to files (>, 1>, >>)
- Command chaining with \`||\` or \`;\`
- \`&&\` chains containing non-read-only commands
- Command substitution ($(), \`\`)
- Commands that modify files (rm, mv, cp, mkdir, touch, etc.)
- git commands that modify state (push, commit, add, checkout, etc.)

**Allowed redirections:**
- Stderr to /dev/null: \`2>/dev/null\`
- Stderr to stdout: \`2>&1\`

For file edits, prefer \`p1_file\` with \`action: "write"\` or \`action: "update"\`.
Use \`p1_terminal\` with \`action: "type"\` only for non-file mutating commands that require approval (for example git/worktree/npm).`,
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

      const baseSessionId = sessionId ?? conversationSessionId;
      const implicitSessionQueryTerminalId = baseSessionId
        ? buildSessionQueryTerminalId(baseSessionId)
        : undefined;

      // Keep query output auditable without creating a new live stream for every read-only command.
      // Explicit/context terminals still win; otherwise all session queries share one dedicated PTY.
      resolvedTerminalId = resolveTerminalIdSelection(terminalService, {
        requestedId: requestedTerminalId,
        contextTerminalId,
        conversationSessionId:
          requestedTerminalId || contextTerminalId ? conversationSessionId : undefined,
      });
      const terminalSelectionMode: 'reuse' | 'session-query' | 'isolated' = resolvedTerminalId
        ? 'reuse'
        : implicitSessionQueryTerminalId
          ? 'session-query'
          : 'isolated';
      let shouldReuseExistingTerminal = Boolean(resolvedTerminalId);

      if (!resolvedTerminalId) {
        resolvedTerminalId = implicitSessionQueryTerminalId ?? terminalService.generateTerminalId();
        shouldReuseExistingTerminal = Boolean(implicitSessionQueryTerminalId);
      }

      const resolvedSessionId = sessionId ?? conversationSessionId ?? resolvedTerminalId;
      sessionId = resolvedSessionId;

      const agentId = context?.agentId;
      let requestedWorkingDirectory: string | undefined;
      if (agentId) {
        try {
          const sessionManager = container.resolve<SessionManager>(SessionManager);
          requestedWorkingDirectory = resolveRequestedWorkingDirectory(
            args.path,
            sessionManager.getSessionPath(agentId, resolvedSessionId)
          );
        } catch {
          requestedWorkingDirectory = resolveRequestedWorkingDirectory(args.path);
        }
      } else {
        requestedWorkingDirectory = resolveRequestedWorkingDirectory(args.path);
      }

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

      const preexistingActiveCommandId =
        shouldReuseExistingTerminal && typeof session.activeCommandEntryId === 'string'
          ? session.activeCommandEntryId.trim()
          : '';
      if (preexistingActiveCommandId.length > 0) {
        return {
          content: [
            {
              type: 'text',
              text: `**Terminal Busy**\n\nTerminal \`${resolvedTerminalId}\` already has a running command. Use \`p1_terminal\` with \`action: "view"\` to inspect it, or wait for it to finish before running another read-only query.`,
            },
          ],
          isError: true,
          _meta: {
            sessionId: resolvedSessionId,
            windowId: resolvedTerminalId,
            appId: 'terminal',
            command,
            reason,
            toolReason: reason,
            toolId: TERMINAL_SESSION_TOOL_ID,
            action: 'query',
            terminalSelectionMode,
            processStatus: 'running',
            isProcessRunning: true,
            activeCommandEntryId: preexistingActiveCommandId,
          },
        };
      }

      // Enforce session-level folder/command restrictions for query mode before PTY input.
      terminalService.assertSessionCommandAllowed(resolvedTerminalId, command);

      // Execute the command and rely on the higher-level soft-timeout manager instead of
      // imposing a separate tool-local deadline here.
      const parsedCommand = parseSafeCdPrefix(command);
      const implicitCdPrefix =
        !parsedCommand.cdPrefix &&
        requestedWorkingDirectory &&
        process.platform !== 'win32' &&
        quoteShellPathForCd(requestedWorkingDirectory)
          ? `cd ${quoteShellPathForCd(requestedWorkingDirectory)}`
          : null;
      const commandForExecution = buildNonInteractiveReadOnlyCommand(
        parsedCommand.readOnlyCommand,
        parsedCommand.cdPrefix ?? implicitCdPrefix
      );
      const trackedExecution = buildTrackedExecutionCommand(commandForExecution);
      const startTime = Date.now();
      const useDirectExecution =
        (terminalSelectionMode === 'isolated' || terminalSelectionMode === 'session-query') &&
        session.headless === true;
      let sendInputTimedOut = false;
      let executionResult: { output?: string; duration: number } | null = null;

      if (useDirectExecution) {
        const directExecution = await terminalService.executeCommandInTerminal(
          resolvedTerminalId,
          trackedExecution.command,
          {
            sessionId: resolvedSessionId,
          } as TerminalSecurityOptions,
          resolvedSessionId
        );
        executionResult = {
          output: directExecution.output,
          duration:
            typeof directExecution.duration === 'number'
              ? directExecution.duration
              : Date.now() - startTime,
        };
      } else {
        const commandWithNewline = `${trackedExecution.command}\r`;
        const sendInputPromise = terminalService
          .sendInput(
            resolvedTerminalId,
            commandWithNewline,
            true, // wait for output
            resolvedSessionId
          )
          .catch(error => {
            throw error;
          });

        const sendInputOutcome = await Promise.race<
          { type: 'result'; value: { output?: string; duration: number } } | { type: 'timeout' }
        >([
          sendInputPromise.then(value => ({ type: 'result' as const, value })),
          sleep(SEND_INPUT_STALL_TIMEOUT_MS).then(() => ({ type: 'timeout' as const })),
        ]);

        if (sendInputOutcome.type === 'result') {
          executionResult = sendInputOutcome.value;
        } else {
          sendInputTimedOut = true;
        }
      }

      const duration =
        executionResult && typeof executionResult.duration === 'number'
          ? executionResult.duration
          : Date.now() - startTime;

      const outputFromExecutionResult =
        executionResult && typeof executionResult.output === 'string'
          ? extractTrackedQueryOutput(
              executionResult.output,
              commandForExecution || command,
              trackedExecution.tracking
            )
          : '';
      let historyFallbackOutput = '';
      if (!outputFromExecutionResult) {
        try {
          const sessionHistory = terminalService.getSessionHistory(resolvedTerminalId);
          const latestEntry = getLatestMatchingCommandEntry(
            sessionHistory,
            useDirectExecution
              ? [trackedExecution.command, commandForExecution]
              : [`${trackedExecution.command}\r`, `${commandForExecution}\r`]
          );
          if (latestEntry) {
            const rawHistoryOutput =
              typeof latestEntry.rawOutput === 'string' && latestEntry.rawOutput.length > 0
                ? latestEntry.rawOutput
                : latestEntry.output || '';
            if (rawHistoryOutput) {
              historyFallbackOutput = extractTrackedQueryOutput(
                rawHistoryOutput,
                commandForExecution || command,
                trackedExecution.tracking
              );
            }
          }
        } catch (historyError) {
          console.warn(
            `⚠️ [QueryTool] Failed to load command-history fallback for ${resolvedTerminalId}:`,
            historyError
          );
        }
      }

      let backlogFallbackOutput = '';
      let backlogFallbackTrimmed = false;
      if (!outputFromExecutionResult && !historyFallbackOutput) {
        try {
          for (let attempt = 0; attempt < BACKLOG_FALLBACK_RETRY_ATTEMPTS; attempt += 1) {
            const backlogSnapshot = await terminalService.getTerminalBacklogSnapshot(
              resolvedTerminalId,
              resolvedSessionId,
              session.agentId
            );
            if (typeof backlogSnapshot === 'string' && backlogSnapshot.trim().length > 0) {
              const trimmedBacklog = trimBacklogForFallback(
                backlogSnapshot,
                commandForExecution || command,
                trackedExecution.tracking
              );
              backlogFallbackOutput = trimmedBacklog.output;
              backlogFallbackTrimmed = trimmedBacklog.truncated;
              if (backlogFallbackOutput) {
                break;
              }
            }
            if (attempt < BACKLOG_FALLBACK_RETRY_ATTEMPTS - 1) {
              await sleep(BACKLOG_FALLBACK_RETRY_DELAY_MS);
            }
          }
        } catch (backlogError) {
          console.warn(
            `⚠️ [QueryTool] Failed to load backlog fallback for ${resolvedTerminalId}:`,
            backlogError
          );
        }
      }
      const outputFromCommandHistoryFallback =
        !outputFromExecutionResult && historyFallbackOutput.length > 0;
      const outputFromBacklogFallback =
        !outputFromExecutionResult &&
        !outputFromCommandHistoryFallback &&
        backlogFallbackOutput.length > 0;
      const completeResolvedOutput =
        outputFromExecutionResult || historyFallbackOutput || backlogFallbackOutput;
      const responseOutput = trimQueryOutputForResponse(completeResolvedOutput);
      const resolvedOutput = responseOutput.output;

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

      const message = `**Query Executed (Read-Only)**

**Command:** \`${command}\`
**Terminal:** \`${resolvedTerminalId}\`
**Duration:** ${duration}ms
**Reason:** ${reason}${sendInputTimedOut ? `\n\n_Note: Terminal output stalled after dispatch, so this response used the latest available history/backlog._` : ''}${outputSection}${slowQueryHint}`;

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
          commandForExecution,
          executionTime: duration,
          reason,
          toolReason: reason,
          toolId: TERMINAL_SESSION_TOOL_ID,
          action: 'query',
          terminalSelectionMode,
          timedOutWaitingForTerminal: sendInputTimedOut,
          outputFromCommandHistoryFallback,
          outputFromBacklogFallback,
          backlogFallbackTrimmed,
          outputTruncatedForChat: responseOutput.truncated,
          originalOutputLength: responseOutput.originalLength,
          processStatus,
          isProcessRunning,
          result: {
            windowId: resolvedTerminalId,
            output: resolvedOutput || undefined,
            outputTruncatedForChat: responseOutput.truncated,
            originalOutputLength: responseOutput.originalLength,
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

      if (shouldReuseExistingTerminal) {
        await annotateTerminalToolResult({
          agentId: context?.agentId,
          sessionId,
          windowId: resolvedTerminalId,
          toolResult: augmented,
          loggerPrefix: 'QueryTool',
        });
      }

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
    let sessionPath: string | undefined;

    if (agentId) {
      try {
        const sessionManager = container.resolve<SessionManager>(SessionManager);
        sessionPath = sessionManager.getSessionPath(agentId, sessionId);
        resolvedWorkingDirectory = sessionPath;
      } catch (error) {
        console.warn(
          '⚠️ [QueryTool] Failed to resolve session path for auto-created terminal:',
          error
        );
      }
    }

    const requestedWorkingDirectory = resolveRequestedWorkingDirectory(args.path, sessionPath);
    if (requestedWorkingDirectory) {
      resolvedWorkingDirectory = requestedWorkingDirectory;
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

    const profileSettings = (context as Record<string, unknown>)?.terminalProfileSettings as
      | Record<string, unknown>
      | undefined;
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
          `⚠️ [QueryTool] Failed to load terminal profile ${securityOptions.profileId}:`,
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

    return terminalService.getOrCreateSession(sessionId, securityOptions, agentId);
  }
}
