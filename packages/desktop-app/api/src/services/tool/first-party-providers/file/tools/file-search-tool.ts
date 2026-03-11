import type { Dirent } from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';

import { CallToolResult } from '@aglit-ai/types';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { TypeTool } from '../../terminal/tools/type-tool';
import {
  ensureTerminalSessionForFileOps,
  normalizeInputPath,
  resolveAbsoluteFilePath,
} from '../file-tool-service';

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
  context_lines?: number;
  hidden?: boolean;
  windowId?: string;
}

const MAX_RESULTS_DEFAULT = 50;
const MAX_RESULTS_CAP = 200;
const CONTEXT_LINES_DEFAULT = 2;
const SEARCH_TIMEOUT_SECONDS = 30;
const SEARCH_TIMEOUT_EXIT_CODE = 124;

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
      if (typeof args.max_results !== 'number' || args.max_results < 1) {
        throw new Error('max_results must be a positive number when provided.');
      }
    }
    if (args.context_lines !== undefined) {
      if (typeof args.context_lines !== 'number' || args.context_lines < 0) {
        throw new Error('context_lines must be a non-negative number when provided.');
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

      const { sessionId, windowId } = await ensureTerminalSessionForFileOps(
        terminalService,
        context,
        args.windowId
      );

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

    if (exitCode !== null && exitCode > 1) {
      const timeoutHint =
        exitCode === SEARCH_TIMEOUT_EXIT_CODE
          ? 'Search timed out after 30s. Check the terminal output for partial results and consider narrowing the path.'
          : undefined;
      return this.buildErrorResult(
        cleanedOutput || `ripgrep exited with status ${exitCode}`,
        sessionId,
        windowId,
        {
          searchMode: 'content',
          pattern: args.pattern,
          searchPath,
          exitCode,
          ...(timeoutHint ? { hint: timeoutHint } : {}),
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

    if (exitCode === SEARCH_TIMEOUT_EXIT_CODE) {
      summaryParts.push(
        'Search timed out after 30s. Check the terminal output for partial results and consider narrowing the path.'
      );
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
    if (this.isWindows) {
      return this.executeFileSearchWithFilesystem(
        args,
        searchPath,
        maxResults,
        sessionId,
        windowId
      );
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
      const timeoutHint =
        exitCode === SEARCH_TIMEOUT_EXIT_CODE
          ? 'Search timed out after 30s. Check the terminal output for partial results and consider narrowing the path.'
          : undefined;
      return this.buildErrorResult(
        cleanedOutput || `ripgrep exited with status ${exitCode}`,
        sessionId,
        windowId,
        {
          searchMode: 'file',
          file_pattern: args.file_pattern,
          searchPath,
          exitCode,
          ...(timeoutHint ? { hint: timeoutHint } : {}),
        }
      );
    }

    const files = this.stripTerminalCommandArtifacts(cleanedOutput.split('\n'), command).slice(
      0,
      maxResults
    );

    const fileCount = files.length;
    const summary = [
      `Found ${fileCount} file${fileCount !== 1 ? 's' : ''} matching "${args.file_pattern}"`,
      args.path ? `in ${searchPath}` : `in working directory`,
      exitCode && exitCode > 0 ? `(exit ${exitCode})` : '',
      exitCode === SEARCH_TIMEOUT_EXIT_CODE
        ? 'Search timed out after 30s. Check the terminal output for partial results and consider narrowing the path.'
        : '',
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
        searchPath,
        resultCount: fileCount,
        files: files.slice(0, 50),
        exitCode,
        command,
      },
      metadata: {
        matches: files.join('\n'),
        matchCount: fileCount,
        searchPath,
        searchMode: 'file',
        exitCode,
        command,
      },
    };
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
    const files = await this.walkFiles(rootPath, matcher, maxResults, includeHidden);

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
      },
      metadata: {
        matches: files.join('\n'),
        matchCount: files.length,
        searchPath: rootPath,
        searchMode: 'file',
        executionMode: 'filesystem',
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
      const scriptBlock = [
        `param($path,$pattern,[bool]$caseSensitive,[int]$contextLines,[int]$maxResults,[bool]$force,[string]$statusMarker)`,
        `  $gciArgs = @{ Path = $path; Recurse = $true; File = $true; ErrorAction = 'SilentlyContinue' }`,
        `  if ($force) { $gciArgs.Force = $true }`,
        `  $selectArgs = @{ Pattern = $pattern }`,
        `  if ($caseSensitive) { $selectArgs.CaseSensitive = $true }`,
        `  if ($contextLines -gt 0) { $selectArgs.Context = @($contextLines, $contextLines) }`,
        `  $all = @(Get-ChildItem @gciArgs | Select-String @selectArgs)`,
        `  $output = $all | Select-Object -First $maxResults`,
        `  $output | ForEach-Object { $_.ToString() }`,
        `  $rg_exit_code = if ($all.Count -eq 0) { 1 } else { 0 }`,
        `  Write-Output \"\`n${statusMarker}=$rg_exit_code\`n\"`,
      ].join('; ');
      const script = [
        `$ErrorActionPreference = 'Stop'`,
        `$job = Start-Job -ScriptBlock { ${scriptBlock} } -ArgumentList ${pathArg}, ${patternArg}, ${args.case_sensitive === true ? '$true' : '$false'}, ${contextLines}, ${maxResults}, ${args.hidden === true ? '$true' : '$false'}, '${statusMarker}'`,
        `$completed = Wait-Job -Job $job -Timeout ${SEARCH_TIMEOUT_SECONDS}`,
        `if (-not $completed) {`,
        `  Stop-Job -Job $job -Force | Out-Null`,
        `  Remove-Job -Job $job -Force | Out-Null`,
        `  Write-Output \"\`n${statusMarker}=${SEARCH_TIMEOUT_EXIT_CODE}\`n\"`,
        `} else {`,
        `  Receive-Job -Job $job | ForEach-Object { $_ }`,
        `  Remove-Job -Job $job -Force | Out-Null`,
        `}`,
      ].join('; ');

      return { command: this.wrapPowerShell(script, shellFlavor), statusMarker };
    }

    const rgArgs: string[] = ['--line-number', '--with-filename', '--color=never'];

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
    rgArgs.push('--glob', this.escapeArg('!.git/', shellFlavor));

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
      const scriptBlock = [
        `param($path,$pattern,[bool]$caseSensitive,[int]$maxResults,[bool]$force,[string]$statusMarker)`,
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
        `$completed = Wait-Job -Job $job -Timeout ${SEARCH_TIMEOUT_SECONDS}`,
        `if (-not $completed) {`,
        `  Stop-Job -Job $job -Force | Out-Null`,
        `  Remove-Job -Job $job -Force | Out-Null`,
        `  Write-Output \"\`n${statusMarker}=${SEARCH_TIMEOUT_EXIT_CODE}\`n\"`,
        `} else {`,
        `  Receive-Job -Job $job | ForEach-Object { $_ }`,
        `  Remove-Job -Job $job -Force | Out-Null`,
        `}`,
      ].join('; ');

      return { command: this.wrapPowerShell(script, shellFlavor), statusMarker };
    }

    const rgArgs: string[] = ['--files'];

    if (args.hidden) {
      rgArgs.push('--hidden');
    }

    if (args.case_sensitive === false) {
      rgArgs.push('--iglob', this.escapeArg(args.file_pattern!, shellFlavor));
    } else {
      rgArgs.push('--glob', this.escapeArg(args.file_pattern!, shellFlavor));
    }

    rgArgs.push('--glob', this.escapeArg('!.git/', shellFlavor));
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
    const queue: string[] = [rootPath];
    const visitedDirectories = new Set<string>();

    while (queue.length > 0 && matches.length < maxResults) {
      const currentDir = queue.shift();
      if (!currentDir) {
        continue;
      }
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
          if (entry.name === '.git') {
            continue;
          }
          queue.push(fullPath);
          continue;
        }

        if (entry.isSymbolicLink()) {
          try {
            const targetStats = await fs.stat(fullPath);
            if (targetStats.isDirectory()) {
              if (entry.name === '.git') {
                continue;
              }
              queue.push(fullPath);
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

  private stripTerminalCommandArtifacts(lines: string[], command: string): string[] {
    const normalizedCommand = this.normalizeWhitespace(command);
    const artifactPrefixes = [
      'RIPGREP_CONFIG_PATH=',
      '$ErrorActionPreference',
      '$job = Start-Job',
      'powershell -NoProfile -Command',
    ];

    return lines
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

        if (!normalizedCommand) {
          return true;
        }

        const normalizedLine = this.normalizeWhitespace(line);
        if (!normalizedLine) {
          return false;
        }

        if (normalizedLine.includes(normalizedCommand)) {
          return false;
        }

        return true;
      });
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
        `$env:RIPGREP_CONFIG_PATH=''`,
        rgCommand,
        '$rg_exit_code=$LASTEXITCODE',
        `Write-Output \"\`n${statusMarker}=$rg_exit_code\`n\"`,
      ].join('; ');
    }
    if (shellFlavor === 'cmd') {
      const psCommand = [
        `$env:RIPGREP_CONFIG_PATH=''`,
        rgCommand,
        '$rg_exit_code=$LASTEXITCODE',
        `Write-Output \"\`n${statusMarker}=$rg_exit_code\`n\"`,
      ].join('; ');
      const escapedPs = psCommand.replace(/\"/g, '\\"');
      return `powershell -NoProfile -Command \"${escapedPs}\"`;
    }
    return `RIPGREP_CONFIG_PATH= ${rgCommand}; rg_exit_code=$?; printf \"\\n${statusMarker}=%s\\n\" \"$rg_exit_code\"`;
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
