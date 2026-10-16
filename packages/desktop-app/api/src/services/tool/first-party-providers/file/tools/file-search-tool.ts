import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { getCodexNativeIoService } from '../../../../provider/codex-native-io-service';

import { CallToolResult } from '@aglit-ai/types';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { assertPathAllowedForRead, ensureTerminalSessionForFileOps, normalizeInputPath, resolveAbsoluteFilePath } from '../file-tool-service';

interface FileSearchArgs {
  // For content search
  pattern?: string;
  // For file name search
  file_pattern?: string;
  // Common options
  path?: string;
  glob?: string;
  type?: string;
  case_sensitive?: boolean;
  max_results?: number;
  offset?: number;
  context_lines?: number;
  hidden?: boolean;
  windowId?: string;
}

interface RipgrepResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  command: string;
  outputTruncated: boolean;
  bytesCaptured: number;
}

const MAX_RESULTS_DEFAULT = 50;
const MAX_RESULTS_CAP = 200;
const CONTEXT_LINES_DEFAULT = 2;
const RIPGREP_TIMEOUT_MS = 8000;
const RIPGREP_STDOUT_MAX_CHARS = 1024 * 1024;
const RIPGREP_STDERR_MAX_CHARS = 128 * 1024;
const RIPGREP_CONTENT_MAX_FILE_SIZE = '2M';
const BROAD_SEARCH_MAX_DEPTH = 6;
const DEFAULT_SEARCH_IGNORE_GLOBS = [
  '!.git/',
  '!**/coverage-server/**',
  '!**/test-coverage-reports/**',
  '!**/dist/**',
  '!**/dist-dev/**',
  '!**/node_modules/**',
  '!**/.next/**',
  '!**/.turbo/**',
  '!**/Library/Application Support/Aglit AI/logs/**',
  '!**/mcp-stdio.log',
] as const;

export class FileSearchTool {
  get name(): string {
    return 'p1_file_search';
  }

  get id(): string {
    return 'p1_file_search';
  }

  private validateArgs(args: any): asserts args is FileSearchArgs {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }

    const allowedKeys = new Set([
      'action', 'pattern', 'file_pattern', 'path', 'glob', 'type', 'case_sensitive',
      'max_results', 'offset', 'context_lines', 'hidden', 'windowId',
      // The parent p1_file tool validates these execution-envelope fields before
      // delegating. Keep them on the call for audit attribution.
      '__userInitiated', 'x_aglit_ai_tool_reason', 'x_aglit_ai_risk_score',
      'x_aglit_ai_set_chat_title',
    ]);
    for (const key of Object.keys(args)) {
      if (!allowedKeys.has(key)) throw new Error(`Unknown search input: ${key}`);
    }

    if (args.action !== undefined && args.action !== 'search_paths' && args.action !== 'search_content') throw new Error('Invalid search action.');
    const hasPattern = typeof args.pattern === 'string' && args.pattern.trim();
    const hasFilePattern = typeof args.file_pattern === 'string' && args.file_pattern.trim();

    if (!hasPattern && !hasFilePattern) {
      throw new Error(
        'Either pattern (for content search) or file_pattern (for file search) is required.'
      );
    }

    if (args.action === 'search_paths' && !hasFilePattern) throw new Error('search_paths requires file_pattern.');
    if (args.action === 'search_content' && !hasPattern) throw new Error('search_content requires pattern.');
    if (hasPattern && hasFilePattern) {
      throw new Error(
        'Provide either pattern (content search) OR file_pattern (file search), not both.'
      );
    }

    if (args.path !== undefined && typeof args.path !== 'string') {
      throw new Error('path must be a string when provided.');
    }
    if (args.glob !== undefined && typeof args.glob !== 'string') {
      throw new Error('glob must be a string when provided.');
    }
    if (args.type !== undefined && typeof args.type !== 'string') {
      throw new Error('type must be a string when provided.');
    }
    if (args.case_sensitive !== undefined && typeof args.case_sensitive !== 'boolean') {
      throw new Error('case_sensitive must be a boolean when provided.');
    }
    if (args.max_results !== undefined) {
      if (
        !Number.isInteger(args.max_results) ||
        args.max_results < 1 ||
        args.max_results > MAX_RESULTS_CAP
      ) {
        throw new Error(`max_results must be an integer between 1 and ${MAX_RESULTS_CAP}.`);
      }
    }
    if (
      args.offset !== undefined &&
      (!Number.isInteger(args.offset) || args.offset < 0 || args.offset > 10_000)
    ) {
      throw new Error('offset must be an integer between 0 and 10000 when provided.');
    }
    if (args.context_lines !== undefined) {
      if (
        !Number.isInteger(args.context_lines) ||
        args.context_lines < 0 ||
        args.context_lines > 100
      ) {
        throw new Error('context_lines must be an integer between 0 and 100 when provided.');
      }
    }
    if (args.hidden !== undefined && typeof args.hidden !== 'boolean') {
      throw new Error('hidden must be a boolean when provided.');
    }
    if (args.windowId !== undefined && typeof args.windowId !== 'string') {
      throw new Error('windowId must be a string when provided.');
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const executionId = `search-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const searchType = args?.pattern ? 'content' : 'file';
    console.log(
      `🔍 [FileSearchTool:${executionId}] Starting ${searchType} search: ${args?.pattern || args?.file_pattern}`
    );

    try {
      this.validateArgs(args);
      const { sessionId, windowId } = await ensureTerminalSessionForFileOps(terminalService, context, args.windowId);
      const searchPath = await fs.realpath(this.resolveSearchPath(args, terminalService, windowId));
      assertPathAllowedForRead(terminalService, windowId, searchPath);
      const maxResults = Math.min(args.max_results || MAX_RESULTS_DEFAULT, MAX_RESULTS_CAP);

      if (args.pattern) {
        return await this.executeContentSearchWithRipgrep(
          args,
          searchPath,
          maxResults,
          sessionId,
          windowId,
          context
        );
      }

      return await this.executeFileSearchWithRipgrep(
        args,
        searchPath,
        maxResults,
        sessionId,
        windowId,
        context
      );
    } catch (error: any) {
      console.error(`❌ [FileSearchTool] Failed`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Search failed: ${error?.message ?? String(error)}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'file_search',
          error: error?.message ?? String(error),
        },
      };
    }
  }

  private resolveSearchPath(
    args: FileSearchArgs,
    terminalService: TerminalService,
    windowId: string
  ): string {
    if (args.path) {
      const normalizedPath = normalizeInputPath(args.path);
      if (normalizedPath) {
        return resolveAbsoluteFilePath(normalizedPath, terminalService, windowId);
      }
    } else {
      const session = terminalService.getSession(windowId);
      if (session?.workingDirectory) {
        return session.workingDirectory;
      }
    }
    return '.';
  }

  private async executeContentSearchWithRipgrep(
    args: FileSearchArgs,
    searchPath: string,
    maxResults: number,
    sessionId: string,
    windowId: string,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const offset = args.offset ?? 0;
      const fetchLimit = offset + maxResults + 1;
      const rgArgs = this.buildContentSearchArgs(args, searchPath, fetchLimit);
      const result = await this.runRipgrep(rgArgs, context);
      const lines = result.stdout
        .split('\n')
        .map(line => line.trimEnd())
        .filter(Boolean);
      const trimmedLines = lines.slice(offset, offset + maxResults);
      const matchCount = trimmedLines.filter(line => !line.startsWith('--')).length;
      const hasMore = result.outputTruncated || lines.length > offset + maxResults;
      const continuation = {
        offset,
        limit: maxResults,
        returned: trimmedLines.length,
        hasMore,
        nextOffset: hasMore && trimmedLines.length > 0 ? offset + trimmedLines.length : null,
        outputTruncated: result.outputTruncated,
        bytesCaptured: result.bytesCaptured,
      };

      const summaryParts = [];
      if (result.outputTruncated && trimmedLines.length === 0) {
        summaryParts.push(`Search output reached its byte cap before a complete match was captured; narrow the path or pattern`);
      } else if (result.exitCode === 1 || trimmedLines.length === 0) {
        summaryParts.push(`No matches found for pattern "${args.pattern}" in ${searchPath}`);
      } else {
        summaryParts.push(
          `Found ${matchCount} match${matchCount !== 1 ? 'es' : ''} for "${args.pattern}"`
        );
        summaryParts.push(args.path ? `in ${searchPath}` : 'in working directory');
        if (args.glob) summaryParts.push(`(glob: ${args.glob})`);
        if (args.type) summaryParts.push(`(type: ${args.type})`);
        if (hasMore || offset > 0) {
          summaryParts.push(
            `showing results ${offset + 1}-${offset + trimmedLines.length}${
              hasMore ? '; more available' : ''
            }`
          );
        }
      }

      const summary = summaryParts.filter(Boolean).join(' ');
      const outputText = trimmedLines.length > 0 ? `\n\n${trimmedLines.join('\n')}` : '';

      return {
        content: [{ type: 'text', text: summary + outputText }],
        isError: false,
        _meta: {
          sessionId,
          windowId,
          action: 'file_search',
          searchMode: 'content',
          pattern: args.pattern,
          searchPath,
          matchCount,
          glob: args.glob,
          type: args.type,
          exitCode: result.exitCode,
          command: result.command,
          executionMode: 'codex-native',
          continuation,
        },
        metadata: {
          matches: trimmedLines.join('\n'),
          matchCount,
          searchPath,
          searchMode: 'content',
          exitCode: result.exitCode,
          command: result.command,
          executionMode: 'codex-native',
          continuation,
        },
      };
    } catch (error) {
      throw error;
    }
  }

  private async executeFileSearchWithRipgrep(
    args: FileSearchArgs,
    searchPath: string,
    maxResults: number,
    sessionId: string,
    windowId: string,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const rgArgs = this.buildFileSearchArgs(args, searchPath);
      const result = await this.runRipgrep(rgArgs, context);
      const offset = args.offset ?? 0;
      const discoveredFiles = result.stdout
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);
      const files = discoveredFiles.slice(offset, offset + maxResults);
      const hasMore = result.outputTruncated || discoveredFiles.length > offset + maxResults;
      const continuation = {
        offset,
        limit: maxResults,
        returned: files.length,
        hasMore,
        nextOffset: hasMore && files.length > 0 ? offset + files.length : null,
        outputTruncated: result.outputTruncated,
        bytesCaptured: result.bytesCaptured,
      };

      const summary = [
        `Found ${files.length} file${files.length !== 1 ? 's' : ''} matching "${args.file_pattern}"`,
        args.path ? `in ${searchPath}` : 'in working directory',
      ]
        .filter(Boolean)
        .join(' ');
      const outputText = files.length > 0 ? `\n\n${files.map(f => `  ${f}`).join('\n')}` : '';

      return {
        content: [{ type: 'text', text: summary + outputText }],
        isError: false,
        _meta: {
          sessionId,
          windowId,
          action: 'file_search',
          searchMode: 'file',
          file_pattern: args.file_pattern,
          searchPath,
          resultCount: files.length,
          files: files.slice(0, 50),
          exitCode: result.exitCode,
          command: result.command,
          executionMode: 'codex-native',
          continuation,
        },
        metadata: {
          matches: files.join('\n'),
          matchCount: files.length,
          searchPath,
          searchMode: 'file',
          exitCode: result.exitCode,
          command: result.command,
          executionMode: 'codex-native',
          continuation,
        },
      };
    } catch (error) {
      throw error;
    }
  }

  private buildContentSearchArgs(
    args: FileSearchArgs,
    searchPath: string,
    maxResults: number
  ): string[] {
    const rgArgs: string[] = [
      '--line-number',
      '--with-filename',
      '--color=never',
      `--max-filesize=${RIPGREP_CONTENT_MAX_FILE_SIZE}`,
    ];

    if (args.case_sensitive === false) {
      rgArgs.push('--ignore-case');
    }

    rgArgs.push(`--max-count=${maxResults}`);

    const contextLines = args.context_lines ?? CONTEXT_LINES_DEFAULT;
    if (contextLines > 0) {
      rgArgs.push(`--context=${contextLines}`);
    }

    if (args.type) {
      rgArgs.push('--type', args.type);
    }

    if (args.glob) {
      rgArgs.push('--glob', args.glob);
    }

    if (args.hidden) {
      rgArgs.push('--hidden');
    }

    for (const glob of DEFAULT_SEARCH_IGNORE_GLOBS) {
      rgArgs.push('--glob', glob);
    }

    this.appendBroadSearchDepthLimit(rgArgs, searchPath);

    rgArgs.push('--', args.pattern!, searchPath);
    return rgArgs;
  }

  private buildFileSearchArgs(args: FileSearchArgs, searchPath: string): string[] {
    const rgArgs: string[] = ['--files'];

    if (args.hidden) {
      rgArgs.push('--hidden');
    }

    if (args.case_sensitive === true) {
      rgArgs.push('--glob', args.file_pattern!);
    } else {
      rgArgs.push('--iglob', args.file_pattern!);
    }

    for (const glob of DEFAULT_SEARCH_IGNORE_GLOBS) {
      rgArgs.push('--glob', glob);
    }

    this.appendBroadSearchDepthLimit(rgArgs, searchPath);

    rgArgs.push(searchPath);
    return rgArgs;
  }

  private async runRipgrep(args: string[], context?: ToolExecutionContext): Promise<RipgrepResult> {
    const command = this.formatCommandForDisplay('rg', args);
    const result = await getCodexNativeIoService().execRipgrep(args, {
      cwd: process.cwd(),
      env: { RIPGREP_CONFIG_PATH: '' },
      timeoutMs: RIPGREP_TIMEOUT_MS,
      outputBytesCap: RIPGREP_STDOUT_MAX_CHARS + RIPGREP_STDERR_MAX_CHARS,
      abortSignal: context?.abortSignal,
    });
    if (result.exitCode > 1) throw new Error(result.stderr.trim() || `ripgrep exited with status ${result.exitCode}`);
    const normalized = result.stdout.replace(/\r\n/g, '\n');
    // A capped final line is incomplete evidence and must not count as a match.
    const stdout = (result.outputTruncated && !normalized.endsWith('\n')
      ? normalized.slice(0, Math.max(0, normalized.lastIndexOf('\n')))
      : normalized).trimEnd();
    return {
      stdout, stderr: result.stderr, exitCode: result.exitCode, command,
      outputTruncated: result.outputTruncated === true,
      bytesCaptured: Buffer.byteLength(stdout, 'utf8'),
    };
  }

  private formatCommandForDisplay(command: string, args: string[]): string {
    const quote = (value: string): string => {
      if (/^[A-Za-z0-9_./:-]+$/.test(value)) {
        return value;
      }
      return `'${value.replace(/'/g, `'\"'\"'`)}'`;
    };
    return [command, ...args.map(quote)].join(' ');
  }

  private appendBroadSearchDepthLimit(rgArgs: string[], searchPath: string): void {
    if (this.getSearchMaxDepth(searchPath) !== undefined) {
      rgArgs.push(`--max-depth=${BROAD_SEARCH_MAX_DEPTH}`);
    }
  }

  private getSearchMaxDepth(searchPath: string): number | undefined {
    const rootPath = path.resolve(searchPath);
    const homePath = path.resolve(os.homedir());
    const relativeHome = path.relative(rootPath, homePath);
    const rootContainsHome =
      relativeHome === '' || (!relativeHome.startsWith('..') && !path.isAbsolute(relativeHome));
    return rootContainsHome ? BROAD_SEARCH_MAX_DEPTH : undefined;
  }

}
