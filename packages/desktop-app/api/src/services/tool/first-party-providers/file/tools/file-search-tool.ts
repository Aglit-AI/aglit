import type { Dirent } from 'fs';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';

import { CallToolResult } from '@aglit-ai/types';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { withWindowsHideSpawn } from '../../../../../utils/subprocess';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { cleanForComparison, sanitizeTerminalOutput } from '../../terminal/terminal-output-service';
import { TypeTool } from '../../terminal/tools/type-tool';
import { normalizeInputPath, resolveAbsoluteFilePath } from '../file-tool-service';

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
const RIPGREP_CONTENT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const BROAD_SEARCH_MAX_DEPTH = 6;
const FILESYSTEM_SEARCH_TIMEOUT_MS = 8000;
const FILESYSTEM_SEARCH_MAX_DIRECTORIES = 10_000;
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
const DEFAULT_SEARCH_IGNORE_DIR_NAMES = new Set<string>([
  '.git',
  'coverage-server',
  'test-coverage-reports',
  'dist',
  'dist-dev',
  'node_modules',
  '.next',
  '.turbo',
]);
const DEFAULT_SEARCH_IGNORE_PATH_FRAGMENTS = Array.from(
  DEFAULT_SEARCH_IGNORE_DIR_NAMES,
  name => `/${name}/`
).concat(['/Library/Application Support/Aglit AI/logs/']);
const FILE_SEARCH_PROMPT_LINE_PATTERNS: RegExp[] = [
  /^[➜❯]\s+.+$/,
  /^[^/\s]+@[^:\s]+:[^%$#>\s]+(?:\s+[^%$#>]+)?\s*[%$#>]\s*$/,
  /^[~/.\w\-]+(?:\s+git:\([^)]+\))?(?:\s+[✗✔!?])?\s*[%$#>]\s*$/,
  /^git:\([^)]+\)(?:\s+[✗✔!?])?$/,
];

export class FileSearchTool {
  private readonly typeTool = new TypeTool();
  private readonly isWindows = process.platform === 'win32';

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

    // Normalize glob if the caller supplied a non-string (defensive for callers that pass booleans/arrays)
    if (args.glob !== undefined && typeof args.glob !== 'string') {
      console.warn(
        '[FileSearchTool] Normalizing non-string glob value to string for compatibility:',
        args.glob
      );
      args.glob = String(args.glob);
    }

    const hasPattern = typeof args.pattern === 'string' && args.pattern.trim();
    const hasFilePattern = typeof args.file_pattern === 'string' && args.file_pattern.trim();

    if (!hasPattern && !hasFilePattern) {
      throw new Error(
        'Either pattern (for content search) or file_pattern (for file search) is required.'
      );
    }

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
      const sessionId =
        typeof context?.sessionId === 'string' && context.sessionId.trim().length > 0
          ? context.sessionId.trim()
          : executionId;
      const windowId =
        typeof args.windowId === 'string' && args.windowId.trim().length > 0
          ? args.windowId.trim()
          : typeof context?.windowId === 'string' && context.windowId.trim().length > 0
            ? context.windowId.trim()
            : 'file-search';

      const searchPath = this.resolveSearchPath(args, terminalService, windowId);
      const maxResults = Math.min(args.max_results || MAX_RESULTS_DEFAULT, MAX_RESULTS_CAP);

      if (args.pattern) {
        return await this.executeContentSearch(
          terminalService,
          args,
          searchPath,
          maxResults,
          sessionId,
          windowId,
          context
        );
      }

      return await this.executeFileSearch(
        terminalService,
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

  private async executeContentSearch(
    terminalService: TerminalService,
    args: FileSearchArgs,
    searchPath: string,
    maxResults: number,
    sessionId: string,
    windowId: string,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const directResult = await this.executeContentSearchWithRipgrep(
      args,
      searchPath,
      maxResults,
      sessionId,
      windowId,
      context
    );
    if (directResult) {
      return directResult;
    }

    const filesystemResult = await this.executeContentSearchWithFilesystem(
      args,
      searchPath,
      maxResults,
      sessionId,
      windowId
    );
    if (filesystemResult) {
      return filesystemResult;
    }

    const shellFlavor = this.getShellFlavor(terminalService, windowId);
    const { command, statusMarker } = this.buildContentSearchCommand(
      args,
      searchPath,
      maxResults,
      shellFlavor
    );
    console.log(`🔍 [FileSearchTool] Running via terminal: ${command}`);

    const typeResult = await this.runViaTerminalType(
      terminalService,
      command,
      windowId,
      context,
      'File search (ripgrep content)'
    );

    if (typeResult.isError) {
      const errorText = this.extractErrorText(typeResult);
      return this.buildErrorResult(
        `Search failed to run in terminal: ${errorText}`,
        sessionId,
        windowId,
        {
          searchMode: 'content',
          pattern: args.pattern,
          searchPath,
        }
      );
    }

    const { cleanedOutput, exitCode } = this.extractCommandOutput(typeResult, statusMarker);

    if (this.isRipgrepUnavailableFromTerminalOutput(exitCode, cleanedOutput)) {
      console.warn(
        '[FileSearchTool] ripgrep unavailable in terminal content search; falling back.',
        {
          searchPath,
          pattern: args.pattern,
          exitCode,
          sample: cleanedOutput.split('\n').slice(0, 3),
        }
      );
      const filesystemResult = await this.executeContentSearchWithFilesystem(
        args,
        searchPath,
        maxResults,
        sessionId,
        windowId
      );
      if (filesystemResult) {
        return filesystemResult;
      }
    }

    if (exitCode !== null && exitCode > 1) {
      return this.buildErrorResult(
        cleanedOutput || `ripgrep exited with status ${exitCode}`,
        sessionId,
        windowId,
        {
          searchMode: 'content',
          pattern: args.pattern,
          searchPath,
          exitCode,
        }
      );
    }

    const lines = this.stripTerminalCommandArtifacts(cleanedOutput.split('\n'), command);
    const trimmedLines = lines.slice(0, maxResults);
    const matchCount = trimmedLines.filter(line => !line.startsWith('--')).length;
    const truncated = lines.length > trimmedLines.length;

    const summaryParts = [];
    if ((exitCode === 1 || lines.length === 0) && cleanedOutput.trim().length === 0) {
      summaryParts.push(`No matches found for pattern "${args.pattern}" in ${searchPath}`);
    } else {
      summaryParts.push(
        `Found ${matchCount} match${matchCount !== 1 ? 'es' : ''} for "${args.pattern}"`
      );
      summaryParts.push(args.path ? `in ${searchPath}` : 'in working directory');
      if (args.glob) summaryParts.push(`(glob: ${args.glob})`);
      if (args.type) summaryParts.push(`(type: ${args.type})`);
      if (truncated) {
        summaryParts.push(`showing first ${trimmedLines.length} of ${lines.length} results`);
      }
    }

    const summary = summaryParts.filter(Boolean).join(' ');
    const outputText = trimmedLines.length > 0 ? `\n\n${trimmedLines.join('\n')}` : '';

    return {
      content: [
        {
          type: 'text',
          text: summary + outputText,
        },
      ],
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
        exitCode,
        command,
      },
      metadata: {
        matches: trimmedLines.join('\n'),
        matchCount,
        searchPath,
        searchMode: 'content',
        exitCode,
        command,
      },
    };
  }

  private async executeFileSearch(
    terminalService: TerminalService,
    args: FileSearchArgs,
    searchPath: string,
    maxResults: number,
    sessionId: string,
    windowId: string,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const directResult = await this.executeFileSearchWithRipgrep(
      args,
      searchPath,
      maxResults,
      sessionId,
      windowId,
      context
    );
    if (directResult) {
      return directResult;
    }

    // A direct bounded filesystem walk is the deterministic fallback when the rg executable is
    // unavailable. Do not route through terminal preview text: preview buffers can be truncated
    // independently and cannot provide trustworthy continuation metadata.
    const filesystemResult = await this.executeFileSearchWithFilesystem(
      args,
      searchPath,
      maxResults,
      sessionId,
      windowId
    );
    if (filesystemResult) {
      return filesystemResult;
    }

    const shellFlavor = this.getShellFlavor(terminalService, windowId);
    const { command, statusMarker } = this.buildFileSearchCommand(
      args,
      searchPath,
      maxResults,
      shellFlavor
    );
    console.log(`🔍 [FileSearchTool] Running via terminal: ${command}`);

    const typeResult = await this.runViaTerminalType(
      terminalService,
      command,
      windowId,
      context,
      'File search (ripgrep files)'
    );

    if (typeResult.isError) {
      const errorText = this.extractErrorText(typeResult);
      return this.buildErrorResult(
        `File search failed to run in terminal: ${errorText}`,
        sessionId,
        windowId,
        {
          searchMode: 'file',
          file_pattern: args.file_pattern,
          searchPath,
        }
      );
    }

    const { cleanedOutput, exitCode } = this.extractCommandOutput(typeResult, statusMarker);

    if (this.isRipgrepUnavailableFromTerminalOutput(exitCode, cleanedOutput)) {
      console.warn('[FileSearchTool] ripgrep unavailable in terminal file search; falling back.', {
        searchPath,
        pattern: args.file_pattern,
        exitCode,
        sample: cleanedOutput.split('\n').slice(0, 3),
      });
      return this.executeFileSearchWithFilesystem(
        args,
        searchPath,
        maxResults,
        sessionId,
        windowId
      );
    }

    // Terminal preview output can intermittently be empty/corrupted for high-volume scans.
    // In that case, avoid a false "0 files" result by falling back to direct filesystem walk.
    if (exitCode === null && cleanedOutput.trim().length === 0) {
      console.warn(
        '[FileSearchTool] Missing ripgrep status marker/output from terminal preview; falling back to filesystem search.',
        {
          searchPath,
          pattern: args.file_pattern,
        }
      );
      return this.executeFileSearchWithFilesystem(
        args,
        searchPath,
        maxResults,
        sessionId,
        windowId
      );
    }

    if (exitCode !== null && exitCode > 1) {
      return this.buildErrorResult(
        cleanedOutput || `ripgrep exited with status ${exitCode}`,
        sessionId,
        windowId,
        {
          searchMode: 'file',
          file_pattern: args.file_pattern,
          searchPath,
          exitCode,
        }
      );
    }

    const files = this.stripTerminalCommandArtifacts(cleanedOutput.split('\n'), command);

    if (files.length === 0 && cleanedOutput.trim().length > 0 && exitCode !== 1) {
      console.warn(
        '[FileSearchTool] Parsed no usable file-search matches from terminal preview; falling back to filesystem search.',
        {
          searchPath,
          pattern: args.file_pattern,
          exitCode,
          sample: cleanedOutput.split('\n').slice(0, 3),
        }
      );
      return this.executeFileSearchWithFilesystem(
        args,
        searchPath,
        maxResults,
        sessionId,
        windowId
      );
    }

    if (exitCode === 1 && files.length > 0) {
      console.warn(
        '[FileSearchTool] Ignoring polluted terminal file-search output after ripgrep reported no matches; falling back to filesystem search.',
        {
          searchPath,
          pattern: args.file_pattern,
          sample: files.slice(0, 3),
        }
      );
      return this.executeFileSearchWithFilesystem(
        args,
        searchPath,
        maxResults,
        sessionId,
        windowId
      );
    }

    const trimmedFiles = files.slice(0, maxResults);

    const fileCount = trimmedFiles.length;
    const summary = [
      `Found ${fileCount} file${fileCount !== 1 ? 's' : ''} matching "${args.file_pattern}"`,
      args.path ? `in ${searchPath}` : `in working directory`,
      exitCode && exitCode > 0 ? `(exit ${exitCode})` : '',
    ]
      .filter(Boolean)
      .join(' ');

    const outputText =
      trimmedFiles.length > 0 ? `\n\n${trimmedFiles.map(f => `  ${f}`).join('\n')}` : '';

    return {
      content: [
        {
          type: 'text',
          text: summary + outputText,
        },
      ],
      isError: false,
      _meta: {
        sessionId,
        windowId,
        action: 'file_search',
        searchMode: 'file',
        file_pattern: args.file_pattern,
        searchPath,
        resultCount: fileCount,
        files: trimmedFiles.slice(0, 50),
        exitCode,
        command,
      },
      metadata: {
        matches: trimmedFiles.join('\n'),
        matchCount: fileCount,
        searchPath,
        searchMode: 'file',
        exitCode,
        command,
      },
    };
  }

  private async executeContentSearchWithRipgrep(
    args: FileSearchArgs,
    searchPath: string,
    maxResults: number,
    sessionId: string,
    windowId: string,
    context?: ToolExecutionContext
  ): Promise<CallToolResult | null> {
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
        nextOffset: hasMore ? offset + trimmedLines.length : null,
        outputTruncated: result.outputTruncated,
        bytesCaptured: result.bytesCaptured,
      };

      const summaryParts = [];
      if (result.exitCode === 1 || trimmedLines.length === 0) {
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
          executionMode: 'subprocess',
          continuation,
        },
        metadata: {
          matches: trimmedLines.join('\n'),
          matchCount,
          searchPath,
          searchMode: 'content',
          exitCode: result.exitCode,
          command: result.command,
          executionMode: 'subprocess',
          continuation,
        },
      };
    } catch (error) {
      if (this.isRipgrepUnavailable(error)) {
        console.warn('[FileSearchTool] ripgrep unavailable for content search; falling back.', {
          searchPath,
          pattern: args.pattern,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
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
  ): Promise<CallToolResult | null> {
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
        nextOffset: hasMore ? offset + files.length : null,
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
          executionMode: 'subprocess',
          continuation,
        },
        metadata: {
          matches: files.join('\n'),
          matchCount: files.length,
          searchPath,
          searchMode: 'file',
          exitCode: result.exitCode,
          command: result.command,
          executionMode: 'subprocess',
          continuation,
        },
      };
    } catch (error) {
      if (this.isRipgrepUnavailable(error)) {
        console.warn('[FileSearchTool] ripgrep unavailable for file search; falling back.', {
          searchPath,
          pattern: args.file_pattern,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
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

    return await new Promise((resolve, reject) => {
      const controller = new AbortController();
      const externalSignal = context?.abortSignal;
      let timedOut = false;
      let settled = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, RIPGREP_TIMEOUT_MS);
      const abortFromExternalSignal = () => controller.abort();
      if (externalSignal?.aborted) {
        controller.abort();
      } else {
        externalSignal?.addEventListener('abort', abortFromExternalSignal, { once: true });
      }
      const cleanup = () => {
        clearTimeout(timeout);
        externalSignal?.removeEventListener('abort', abortFromExternalSignal);
      };

      const child = spawn(
        'rg',
        args,
        withWindowsHideSpawn({
          cwd: process.cwd(),
          env: {
            ...process.env,
            RIPGREP_CONFIG_PATH: '',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          signal: controller.signal,
        })
      );

      let stdout = '';
      let stderr = '';
      let outputTruncated = false;

      child.stdout?.on('data', chunk => {
        if (stdout.length >= RIPGREP_STDOUT_MAX_CHARS) {
          outputTruncated = true;
          return;
        }
        const next = chunk.toString();
        const remaining = RIPGREP_STDOUT_MAX_CHARS - stdout.length;
        stdout += next.slice(0, remaining);
        if (next.length > remaining) {
          outputTruncated = true;
          child.kill();
        }
      });
      child.stderr?.on('data', chunk => {
        if (stderr.length >= RIPGREP_STDERR_MAX_CHARS) {
          return;
        }
        const next = chunk.toString();
        stderr += next.slice(0, RIPGREP_STDERR_MAX_CHARS - stderr.length);
      });

      child.on('error', error => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        if (timedOut) {
          const timeoutError = new Error(
            `ripgrep timed out after ${RIPGREP_TIMEOUT_MS}ms; narrow the path or use a more specific pattern`
          );
          Object.assign(timeoutError, { exitCode: null, stdout, stderr, command, timedOut: true });
          reject(timeoutError);
          return;
        }
        reject(error);
      });
      child.on('close', code => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        if (timedOut) {
          const error = new Error(
            `ripgrep timed out after ${RIPGREP_TIMEOUT_MS}ms; narrow the path or use a more specific pattern`
          );
          Object.assign(error, { exitCode: null, stdout, stderr, command, timedOut: true });
          reject(error);
          return;
        }
        const exitCode = typeof code === 'number' ? code : 0;
        if (exitCode > 1) {
          const error = new Error(stderr.trim() || `ripgrep exited with status ${exitCode}`);
          Object.assign(error, { exitCode, stdout, stderr, command });
          reject(error);
          return;
        }
        const normalizedStdout = stdout.replace(/\r\n/g, '\n').trimEnd();
        resolve({
          stdout: normalizedStdout,
          stderr: stderr.replace(/\r\n/g, '\n').trimEnd(),
          exitCode,
          command,
          outputTruncated,
          bytesCaptured: Buffer.byteLength(normalizedStdout, 'utf8'),
        });
      });
    });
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

  private isRipgrepUnavailable(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }
    const candidate = error as Error & { code?: string; timedOut?: boolean };
    if (candidate.timedOut) {
      return false;
    }
    return (
      candidate.code === 'ENOENT' ||
      /(?:ripgrep|\brg\b).*(?:not found|not recognized|is not installed)/i.test(error.message)
    );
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

  private async executeFileSearchWithFilesystem(
    args: FileSearchArgs,
    searchPath: string,
    maxResults: number,
    sessionId: string,
    windowId: string
  ): Promise<CallToolResult> {
    const rootPath = path.resolve(searchPath);
    const matcher = this.createFileNameMatcher(args.file_pattern!, args.case_sensitive === true);
    const includeHidden = args.hidden === true;
    const offset = args.offset ?? 0;
    const discoveredFiles = await this.walkFiles(
      rootPath,
      matcher,
      offset + maxResults + 1,
      includeHidden
    );
    const files = discoveredFiles.slice(offset, offset + maxResults);
    const hasMore = discoveredFiles.length > offset + maxResults;
    const continuation = {
      offset,
      limit: maxResults,
      returned: files.length,
      hasMore,
      nextOffset: hasMore ? offset + files.length : null,
      outputTruncated: false,
    };

    const summary = [
      `Found ${files.length} file${files.length !== 1 ? 's' : ''} matching "${args.file_pattern}"`,
      args.path ? `in ${rootPath}` : 'in working directory',
    ]
      .filter(Boolean)
      .join(' ');

    const outputText = files.length > 0 ? `\n\n${files.map(f => `  ${f}`).join('\n')}` : '';

    return {
      content: [
        {
          type: 'text',
          text: summary + outputText,
        },
      ],
      isError: false,
      _meta: {
        sessionId,
        windowId,
        action: 'file_search',
        searchMode: 'file',
        file_pattern: args.file_pattern,
        searchPath: rootPath,
        resultCount: files.length,
        files: files.slice(0, 50),
        executionMode: 'filesystem',
        continuation,
      },
      metadata: {
        matches: files.join('\n'),
        matchCount: files.length,
        searchPath: rootPath,
        searchMode: 'file',
        executionMode: 'filesystem',
        continuation,
      },
    };
  }

  private async executeContentSearchWithFilesystem(
    args: FileSearchArgs,
    searchPath: string,
    maxResults: number,
    sessionId: string,
    windowId: string
  ): Promise<CallToolResult | null> {
    if (!args.pattern) {
      return null;
    }

    const rootPath = path.resolve(searchPath);
    const includeHidden = args.hidden === true;
    const contextLines = args.context_lines ?? CONTEXT_LINES_DEFAULT;
    const caseSensitive = args.case_sensitive === true;
    const normalizedPattern = caseSensitive ? args.pattern : args.pattern.toLowerCase();
    const offset = args.offset ?? 0;
    const fetchLimit = offset + maxResults + 1;
    const discoveredLines: string[] = [];
    let hitCount = 0;
    const fileMatcher = this.createFileNameMatcher(args.glob ?? '*', caseSensitive);
    const files = await this.walkFiles(
      rootPath,
      fileName => fileMatcher(fileName),
      FILESYSTEM_SEARCH_MAX_DIRECTORIES,
      includeHidden
    );

    for (const filePath of files) {
      if (discoveredLines.length >= fetchLimit) {
        break;
      }
      if (args.type && !this.fileMatchesType(filePath, args.type)) {
        continue;
      }

      let content: string;
      try {
        const stats = await fs.stat(filePath);
        if (!stats.isFile() || stats.size > RIPGREP_CONTENT_MAX_FILE_BYTES) {
          continue;
        }
        content = await fs.readFile(filePath, 'utf8');
      } catch {
        continue;
      }

      const lines = content.replace(/\r\n/g, '\n').split('\n');
      for (let index = 0; index < lines.length && discoveredLines.length < fetchLimit; index += 1) {
        const line = lines[index] ?? '';
        const haystack = caseSensitive ? line : line.toLowerCase();
        if (!haystack.includes(normalizedPattern)) {
          continue;
        }

        hitCount += 1;
        const start = Math.max(0, index - contextLines);
        const end = Math.min(lines.length - 1, index + contextLines);
        for (
          let contextIndex = start;
          contextIndex <= end && discoveredLines.length < fetchLimit;
          contextIndex += 1
        ) {
          const prefix = contextIndex === index ? ':' : '-';
          discoveredLines.push(
            `${filePath}${prefix}${contextIndex + 1}:${lines[contextIndex] ?? ''}`
          );
        }
      }
    }

    const matches = discoveredLines.slice(offset, offset + maxResults);
    const hasMore = discoveredLines.length > offset + maxResults;
    const continuation = {
      offset,
      limit: maxResults,
      returned: matches.length,
      hasMore,
      nextOffset: hasMore ? offset + matches.length : null,
      outputTruncated: false,
    };

    const summaryParts = [];
    if (matches.length === 0) {
      summaryParts.push(`No matches found for pattern "${args.pattern}" in ${rootPath}`);
    } else {
      summaryParts.push(
        `Found ${hitCount} match${hitCount !== 1 ? 'es' : ''} for "${args.pattern}"`
      );
      summaryParts.push(args.path ? `in ${rootPath}` : 'in working directory');
      if (args.glob) summaryParts.push(`(glob: ${args.glob})`);
      if (args.type) summaryParts.push(`(type: ${args.type})`);
    }

    const summary = summaryParts.filter(Boolean).join(' ');
    const outputText = matches.length > 0 ? `\n\n${matches.join('\n')}` : '';

    return {
      content: [{ type: 'text', text: summary + outputText }],
      isError: false,
      _meta: {
        sessionId,
        windowId,
        action: 'file_search',
        searchMode: 'content',
        pattern: args.pattern,
        searchPath: rootPath,
        matchCount: hitCount,
        glob: args.glob,
        type: args.type,
        executionMode: 'filesystem',
        continuation,
      },
      metadata: {
        matches: matches.join('\n'),
        matchCount: hitCount,
        searchPath: rootPath,
        searchMode: 'content',
        executionMode: 'filesystem',
        continuation,
      },
    };
  }

  private buildContentSearchCommand(
    args: FileSearchArgs,
    searchPath: string,
    maxResults: number,
    shellFlavor: 'sh' | 'powershell' | 'cmd'
  ): { command: string; statusMarker: string } {
    const statusMarker = '__AGLIT_RG_STATUS__';

    if (shellFlavor === 'powershell' || shellFlavor === 'cmd') {
      const contextLines = args.context_lines ?? CONTEXT_LINES_DEFAULT;
      const patternArg = this.escapeArg(args.pattern!, 'powershell');
      const pathArg = this.escapeArg(searchPath, 'powershell');
      const excludeFragmentsArg = this.buildPowerShellArrayLiteral(
        DEFAULT_SEARCH_IGNORE_PATH_FRAGMENTS
      );
      const scriptBlock = [
        `param($path,$pattern,[bool]$caseSensitive,[int]$contextLines,[int]$maxResults,[bool]$force,[string]$statusMarker)`,
        `  $excludeFragments = ${excludeFragmentsArg}`,
        `  $gciArgs = @{ Path = $path; Recurse = $true; File = $true; ErrorAction = 'SilentlyContinue' }`,
        `  if ($force) { $gciArgs.Force = $true }`,
        `  $files = Get-ChildItem @gciArgs | Where-Object {`,
        `    $normalized = $_.FullName.Replace('\\','/')`,
        `    -not ($excludeFragments | Where-Object { $normalized -like "*$_*" })`,
        `  }`,
        `  $selectArgs = @{ Pattern = $pattern }`,
        `  if ($caseSensitive) { $selectArgs.CaseSensitive = $true }`,
        `  if ($contextLines -gt 0) { $selectArgs.Context = @($contextLines, $contextLines) }`,
        `  $all = @($files | Select-String @selectArgs)`,
        `  $output = $all | Select-Object -First $maxResults`,
        `  $output | ForEach-Object { $_.ToString() }`,
        `  $rg_exit_code = if ($all.Count -eq 0) { 1 } else { 0 }`,
        `  Write-Output \"\`n${statusMarker}=$rg_exit_code\`n\"`,
      ].join('; ');
      const script = [
        `$ErrorActionPreference = 'Stop'`,
        `$job = Start-Job -ScriptBlock { ${scriptBlock} } -ArgumentList ${pathArg}, ${patternArg}, ${args.case_sensitive === true ? '$true' : '$false'}, ${contextLines}, ${maxResults}, ${args.hidden === true ? '$true' : '$false'}, '${statusMarker}'`,
        `Wait-Job -Job $job | Out-Null`,
        `Receive-Job -Job $job | ForEach-Object { $_ }`,
        `Remove-Job -Job $job -Force | Out-Null`,
      ].join('; ');

      return { command: this.wrapPowerShell(script, shellFlavor), statusMarker };
    }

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
      rgArgs.push('--type', this.escapeArg(args.type, shellFlavor));
    }

    if (args.glob) {
      rgArgs.push('--glob', this.escapeArg(args.glob, shellFlavor));
    }

    if (args.hidden) {
      rgArgs.push('--hidden');
    }
    this.appendDefaultIgnoreGlobs(rgArgs, shellFlavor);
    if (this.getSearchMaxDepth(searchPath) !== undefined) {
      rgArgs.push(`--max-depth=${BROAD_SEARCH_MAX_DEPTH}`);
    }

    rgArgs.push(
      '--',
      this.escapeArg(args.pattern!, shellFlavor),
      this.escapeArg(searchPath, shellFlavor)
    );

    const command = this.wrapRipgrepCommand(`rg ${rgArgs.join(' ')}`, statusMarker, shellFlavor);
    return { command, statusMarker };
  }

  private buildFileSearchCommand(
    args: FileSearchArgs,
    searchPath: string,
    maxResults: number,
    shellFlavor: 'sh' | 'powershell' | 'cmd'
  ): { command: string; statusMarker: string } {
    const statusMarker = '__AGLIT_RG_STATUS__';

    if (shellFlavor === 'powershell' || shellFlavor === 'cmd') {
      const patternArg = this.escapeArg(args.file_pattern!, 'powershell');
      const pathArg = this.escapeArg(searchPath, 'powershell');
      const excludeFragmentsArg = this.buildPowerShellArrayLiteral(
        DEFAULT_SEARCH_IGNORE_PATH_FRAGMENTS
      );
      const scriptBlock = [
        `param($path,$pattern,[bool]$caseSensitive,[int]$maxResults,[bool]$force,[string]$statusMarker)`,
        `  $excludeFragments = ${excludeFragmentsArg}`,
        `  $gciArgs = @{ Path = $path; Recurse = $true; File = $true; ErrorAction = 'SilentlyContinue' }`,
        `  if ($force) { $gciArgs.Force = $true }`,
        `  $patterns = @()`,
        `  if ($pattern -match '^(.*)\\{(.+)\\}(.*)$') {`,
        `    $prefix = $Matches[1]`,
        `    $inner = $Matches[2]`,
        `    $suffix = $Matches[3]`,
        `    foreach ($token in ($inner -split ',')) {`,
        `      $candidate = "$prefix$($token.Trim())$suffix"`,
        `      if ($candidate) { $patterns += $candidate }`,
        `    }`,
        `  } else {`,
        `    $patterns = @($pattern)`,
        `  }`,
        `  $base = Get-ChildItem @gciArgs | Where-Object {`,
        `    $normalized = $_.FullName.Replace('\\','/')`,
        `    if ($excludeFragments | Where-Object { $normalized -like "*$_*" }) { return $false }`,
        `    $matched = $false`,
        `    foreach ($candidatePattern in $patterns) {`,
        `      if ($caseSensitive) {`,
        `        if ($_.Name -clike $candidatePattern) { $matched = $true; break }`,
        `      } else {`,
        `        if ($_.Name -like $candidatePattern) { $matched = $true; break }`,
        `      }`,
        `    }`,
        `    $matched`,
        `  }`,
        `  $all = @($base | Select-Object -First $maxResults -ExpandProperty FullName)`,
        `  $all | ForEach-Object { $_ }`,
        `  $rg_exit_code = if ($all.Count -eq 0) { 1 } else { 0 }`,
        `  Write-Output \"\`n${statusMarker}=$rg_exit_code\`n\"`,
      ].join('; ');
      const script = [
        `$ErrorActionPreference = 'Stop'`,
        `$job = Start-Job -ScriptBlock { ${scriptBlock} } -ArgumentList ${pathArg}, ${patternArg}, ${args.case_sensitive === true ? '$true' : '$false'}, ${maxResults}, ${args.hidden === true ? '$true' : '$false'}, '${statusMarker}'`,
        `Wait-Job -Job $job | Out-Null`,
        `Receive-Job -Job $job | ForEach-Object { $_ }`,
        `Remove-Job -Job $job -Force | Out-Null`,
      ].join('; ');

      return { command: this.wrapPowerShell(script, shellFlavor), statusMarker };
    }

    const rgArgs: string[] = ['--files'];

    if (args.hidden) {
      rgArgs.push('--hidden');
    }

    if (args.case_sensitive === true) {
      rgArgs.push('--glob', this.escapeArg(args.file_pattern!, shellFlavor));
    } else {
      rgArgs.push('--iglob', this.escapeArg(args.file_pattern!, shellFlavor));
    }

    this.appendDefaultIgnoreGlobs(rgArgs, shellFlavor);
    if (this.getSearchMaxDepth(searchPath) !== undefined) {
      rgArgs.push(`--max-depth=${BROAD_SEARCH_MAX_DEPTH}`);
    }
    rgArgs.push(this.escapeArg(searchPath, shellFlavor));

    const command = this.wrapRipgrepCommand(`rg ${rgArgs.join(' ')}`, statusMarker, shellFlavor);
    return { command, statusMarker };
  }

  private async walkFiles(
    rootPath: string,
    matcher: (fileName: string) => boolean,
    maxResults: number,
    includeHidden: boolean
  ): Promise<string[]> {
    const matches: string[] = [];
    const maxDepth = this.getSearchMaxDepth(rootPath);
    const queue: Array<{ directory: string; depth: number }> = [{ directory: rootPath, depth: 0 }];
    const visitedDirectories = new Set<string>();
    const deadline = Date.now() + FILESYSTEM_SEARCH_TIMEOUT_MS;

    while (queue.length > 0 && matches.length < maxResults) {
      if (Date.now() >= deadline || visitedDirectories.size >= FILESYSTEM_SEARCH_MAX_DIRECTORIES) {
        throw new Error(
          'Filesystem fallback search exceeded its bounded scan budget; narrow the path or install ripgrep.'
        );
      }
      const current = queue.shift();
      if (!current) {
        continue;
      }
      const { directory: currentDir, depth } = current;
      const normalizedDir = path.normalize(currentDir).toLowerCase();
      if (visitedDirectories.has(normalizedDir)) {
        continue;
      }
      visitedDirectories.add(normalizedDir);

      let entries: Dirent[];
      try {
        entries = await fs.readdir(currentDir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (!includeHidden && this.isHiddenEntry(entry.name)) {
          continue;
        }

        const fullPath = path.join(currentDir, entry.name);
        if (entry.isDirectory()) {
          if (this.shouldSkipDirectoryEntry(entry.name, fullPath)) {
            continue;
          }
          if (maxDepth === undefined || depth < maxDepth) {
            queue.push({ directory: fullPath, depth: depth + 1 });
          }
          continue;
        }

        if (entry.isSymbolicLink()) {
          try {
            const targetStats = await fs.stat(fullPath);
            if (targetStats.isDirectory()) {
              if (this.shouldSkipDirectoryEntry(entry.name, fullPath)) {
                continue;
              }
              if (maxDepth === undefined || depth < maxDepth) {
                queue.push({ directory: fullPath, depth: depth + 1 });
              }
              continue;
            }
            if (!targetStats.isFile()) {
              continue;
            }
          } catch {
            continue;
          }
        }

        if (!entry.isFile()) {
          continue;
        }

        if (this.shouldSkipFilePath(fullPath)) {
          continue;
        }

        if (matcher(entry.name)) {
          matches.push(fullPath);
          if (matches.length >= maxResults) {
            break;
          }
        }
      }
    }

    return matches;
  }

  private createFileNameMatcher(
    rawPattern: string,
    caseSensitive: boolean
  ): (fileName: string) => boolean {
    const expandedPatterns = this.expandBracePatterns(rawPattern);
    const regexes = expandedPatterns.map(pattern => this.globToRegex(pattern, caseSensitive));

    return (fileName: string) => regexes.some(regex => regex.test(fileName));
  }

  private fileMatchesType(filePath: string, type: string): boolean {
    const normalizedType = type.trim().toLowerCase();
    if (!normalizedType) {
      return true;
    }

    const ext = path.extname(filePath).replace(/^\./, '').toLowerCase();
    switch (normalizedType) {
      case 'ts':
      case 'tsx':
      case 'js':
      case 'jsx':
      case 'json':
      case 'md':
      case 'py':
      case 'html':
      case 'css':
      case 'yaml':
      case 'yml':
      case 'txt':
      case 'xml':
      case 'sh':
        return ext === normalizedType;
      default:
        return true;
    }
  }

  private expandBracePatterns(pattern: string): string[] {
    const match = pattern.match(/^(.*)\{([^{}]+)\}(.*)$/);
    if (!match) {
      return [pattern];
    }

    const [, prefix, inner, suffix] = match;
    const variants = inner
      .split(',')
      .map(token => token.trim())
      .filter(Boolean);

    if (variants.length === 0) {
      return [pattern];
    }

    return variants.flatMap(variant => this.expandBracePatterns(`${prefix}${variant}${suffix}`));
  }

  private globToRegex(pattern: string, caseSensitive: boolean): RegExp {
    let source = '^';
    for (let index = 0; index < pattern.length; index += 1) {
      const char = pattern[index];
      if (char === '*') {
        source += '.*';
      } else if (char === '?') {
        source += '.';
      } else {
        source += this.escapeRegex(char);
      }
    }
    source += '$';
    return new RegExp(source, caseSensitive ? '' : 'i');
  }

  private isHiddenEntry(name: string): boolean {
    return name.startsWith('.');
  }

  private shouldSkipDirectoryEntry(name: string, fullPath: string): boolean {
    if (DEFAULT_SEARCH_IGNORE_DIR_NAMES.has(name)) {
      return true;
    }
    return this.shouldSkipFilePath(fullPath);
  }

  private shouldSkipFilePath(fullPath: string): boolean {
    const normalized = fullPath.replace(/\\/g, '/');
    if (DEFAULT_SEARCH_IGNORE_PATH_FRAGMENTS.some(fragment => normalized.includes(fragment))) {
      return true;
    }
    return /\/mcp-stdio\.log$/i.test(normalized);
  }

  private appendDefaultIgnoreGlobs(
    rgArgs: string[],
    shellFlavor: 'sh' | 'powershell' | 'cmd'
  ): void {
    for (const glob of DEFAULT_SEARCH_IGNORE_GLOBS) {
      rgArgs.push('--glob', this.escapeArg(glob, shellFlavor));
    }
  }

  private buildPowerShellArrayLiteral(values: readonly string[]): string {
    const entries = values.map(value => this.escapeArg(value, 'powershell'));
    return `@(${entries.join(', ')})`;
  }

  private async runViaTerminalType(
    terminalService: TerminalService,
    command: string,
    windowId: string,
    context?: ToolExecutionContext,
    reason?: string
  ): Promise<CallToolResult> {
    return this.typeTool.execute(
      terminalService,
      {
        text: command,
        submit_command: true,
        interpret_escape_sequences: false,
        windowId,
        reason: reason ?? 'File search',
      },
      context
    );
  }

  private extractCommandOutput(
    result: CallToolResult,
    statusMarker: string
  ): { cleanedOutput: string; exitCode: number | null } {
    const terminalMeta = (result._meta as any)?.terminal;
    const rawOutput =
      typeof terminalMeta?.lastOutputPreview === 'string' ? terminalMeta.lastOutputPreview : '';

    const markerRegex = new RegExp(`${this.escapeRegex(statusMarker)}=(\\-?\\d+)`);
    const match = rawOutput.match(markerRegex);

    const exitCode = match ? Number.parseInt(match[1], 10) : null;
    const cleanedOutput = match ? rawOutput.replace(match[0], '').trim() : rawOutput.trim();

    return { cleanedOutput, exitCode };
  }

  private isRipgrepUnavailableFromTerminalOutput(
    exitCode: number | null,
    cleanedOutput: string
  ): boolean {
    if (exitCode !== 127 && exitCode !== 126) {
      return false;
    }

    const normalized = cleanedOutput.toLowerCase();
    return (
      normalized.includes('command not found: rg') ||
      normalized.includes('rg: command not found') ||
      normalized.includes("'rg' is not recognized")
    );
  }

  private stripTerminalCommandArtifacts(lines: string[], command: string): string[] {
    const sanitizedOutput = sanitizeTerminalOutput(lines.join('\n'), command);
    const normalizedCommand = this.normalizeWhitespace(command);
    const artifactPrefixes = [
      'RIPGREP_CONFIG=',
      'RIPGREP_CONFIG_PATH=',
      'env -u RIPGREP_CONFIG -u RIPGREP_CONFIG_PATH',
      '$ErrorActionPreference',
      '$job = Start-Job',
      'powershell -NoProfile -Command',
    ];

    return sanitizedOutput
      .split('\n')
      .map(line => line.trim())
      .filter(line => {
        if (!line) {
          return false;
        }

        if (line.includes('__AGLIT_RG_STATUS__=')) {
          return false;
        }

        if (artifactPrefixes.some(prefix => line.startsWith(prefix))) {
          return false;
        }

        const normalizedLine = cleanForComparison(line);
        if (!normalizedLine) {
          return false;
        }

        if (
          FILE_SEARCH_PROMPT_LINE_PATTERNS.some(pattern => pattern.test(normalizedLine)) ||
          normalizedLine === '>' ||
          normalizedLine === '%'
        ) {
          return false;
        }

        if (!normalizedCommand) {
          return true;
        }

        const compactLine = this.normalizeWhitespace(normalizedLine);

        if (compactLine.includes(normalizedCommand)) {
          return false;
        }

        return this.isLikelyFileMatchLine(normalizedLine);
      });
  }

  private isLikelyFileMatchLine(line: string): boolean {
    if (!line) {
      return false;
    }

    if (line.includes('git:(')) {
      return false;
    }

    if (
      path.isAbsolute(line) ||
      /^[A-Za-z]:[\\/]/.test(line) ||
      line.includes('/') ||
      line.includes('\\')
    ) {
      return true;
    }

    if (/\s/.test(line)) {
      return false;
    }

    if (/[<>:"|?*\u2717\u2714]/u.test(line)) {
      return false;
    }

    return /^[^%$#>]+(?:\.[A-Za-z0-9._-]+)?$/.test(line);
  }

  private normalizeWhitespace(value: string): string {
    return value.replace(/\s+/g, ' ').trim();
  }

  private buildErrorResult(
    message: string,
    sessionId: string,
    windowId: string,
    meta: Record<string, unknown>
  ): CallToolResult {
    return {
      content: [
        {
          type: 'text',
          text: `Search failed: ${message}`,
        },
      ],
      isError: true,
      _meta: {
        sessionId,
        windowId,
        action: 'file_search',
        ...meta,
      },
    };
  }

  private getShellFlavor(
    terminalService: TerminalService,
    windowId: string
  ): 'sh' | 'powershell' | 'cmd' {
    if (!this.isWindows) {
      return 'sh';
    }
    const shell = terminalService.getSession(windowId)?.shell?.toLowerCase() || '';
    if (shell.includes('powershell') || shell.includes('pwsh')) {
      return 'powershell';
    }
    return 'cmd';
  }

  private wrapRipgrepCommand(
    rgCommand: string,
    statusMarker: string,
    shellFlavor: 'sh' | 'powershell' | 'cmd'
  ): string {
    if (shellFlavor === 'powershell') {
      return [
        `$env:RIPGREP_CONFIG=''`,
        `$env:RIPGREP_CONFIG_PATH=''`,
        rgCommand,
        '$rg_exit_code=$LASTEXITCODE',
        `Write-Output \"\`n${statusMarker}=$rg_exit_code\`n\"`,
      ].join('; ');
    }
    if (shellFlavor === 'cmd') {
      const psCommand = [
        `$env:RIPGREP_CONFIG=''`,
        `$env:RIPGREP_CONFIG_PATH=''`,
        rgCommand,
        '$rg_exit_code=$LASTEXITCODE',
        `Write-Output \"\`n${statusMarker}=$rg_exit_code\`n\"`,
      ].join('; ');
      const escapedPs = psCommand.replace(/\"/g, '\\"');
      return `powershell -NoProfile -Command \"${escapedPs}\"`;
    }
    return `env -u RIPGREP_CONFIG -u RIPGREP_CONFIG_PATH ${rgCommand}; rg_exit_code=$?; printf \"\\n${statusMarker}=%s\\n\" \"$rg_exit_code\"`;
  }

  private wrapPowerShell(script: string, shellFlavor: 'powershell' | 'cmd'): string {
    if (shellFlavor === 'powershell') {
      return script;
    }
    const escaped = script.replace(/\"/g, '\\"');
    return `powershell -NoProfile -Command \"${escaped}\"`;
  }

  private escapeArg(value: string, shellFlavor: 'sh' | 'powershell' | 'cmd'): string {
    const raw = String(value);
    if (shellFlavor === 'powershell' || shellFlavor === 'cmd') {
      return `'${raw.replace(/'/g, "''")}'`;
    }
    return `'${raw.replace(/'/g, "'\\\\''")}'`;
  }

  private escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  private extractErrorText(result: CallToolResult): string {
    if (Array.isArray(result.content) && result.content.length > 0) {
      const first = result.content[0];
      if (first && typeof first === 'object' && 'text' in first) {
        const text = (first as any).text;
        if (typeof text === 'string') {
          return text;
        }
      }
    }
    return 'unknown error';
  }
}
