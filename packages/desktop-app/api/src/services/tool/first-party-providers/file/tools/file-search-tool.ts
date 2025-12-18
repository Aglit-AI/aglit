import { CallToolResult } from '@aglit-ai/types';
import { spawn } from 'child_process';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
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

export class FileSearchTool {
  get name(): string {
    return 'p1_file_search';
  }

  get id(): string {
    return 'p1_file_search';
  }

  get displayName(): string {
    return 'Search Files';
  }

  get description(): string {
    return `Search files using ripgrep/fd. Use \`pattern\` for content search (regex in files) or \`file_pattern\` for file name search (glob). Options: path, glob, type, case_sensitive, max_results (default ${MAX_RESULTS_DEFAULT}).`;
  }

  get shortDescription(): string {
    return 'Search files and content with ripgrep/fd';
  }

  get categories(): string[] {
    return ['File', 'Search', 'Code'];
  }

  get providerId(): string {
    return 'file';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        pattern: {
          type: 'string',
          description: 'Regex pattern to search for in file contents. Use this for content search.',
        },
        file_pattern: {
          type: 'string',
          description:
            'Glob pattern to find files by name (e.g., "*.ts", "package.json"). Use this for file search.',
        },
        path: {
          type: 'string',
          description:
            'Directory to search in. Defaults to current working directory if not specified.',
        },
        glob: {
          type: 'string',
          description:
            'Glob pattern to filter files when doing content search (e.g., "*.ts"). Maps to rg --glob.',
        },
        type: {
          type: 'string',
          description:
            'File type filter for content search (e.g., "ts", "py", "js"). Maps to rg --type.',
        },
        case_sensitive: {
          type: 'boolean',
          description: 'Whether search is case-sensitive. Default: true.',
        },
        max_results: {
          type: 'number',
          description: `Maximum number of results. Default: ${MAX_RESULTS_DEFAULT}, max: ${MAX_RESULTS_CAP}.`,
        },
        context_lines: {
          type: 'number',
          description: `Context lines before/after matches (content search only). Default: ${CONTEXT_LINES_DEFAULT}.`,
        },
        hidden: {
          type: 'boolean',
          description: 'Include hidden files. Default: false.',
        },
        windowId: {
          type: 'string',
          description:
            'Optional terminal session ID for resolving relative paths. Defaults to the latest active terminal.',
        },
      },
      required: [],
    };
  }

  private validateArgs(args: any): asserts args is FileSearchArgs {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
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

      // Resolve search path
      let searchPath = '.';
      if (args.path) {
        const normalizedPath = normalizeInputPath(args.path);
        if (normalizedPath) {
          searchPath = resolveAbsoluteFilePath(normalizedPath, terminalService, windowId);
        }
      } else {
        const session = terminalService.getSession(windowId);
        if (session?.workingDirectory) {
          searchPath = session.workingDirectory;
        }
      }

      const maxResults = Math.min(args.max_results || MAX_RESULTS_DEFAULT, MAX_RESULTS_CAP);

      // Determine search mode and execute
      if (args.pattern) {
        return await this.executeContentSearch(args, searchPath, maxResults, sessionId, windowId);
      } else {
        return await this.executeFileSearch(args, searchPath, maxResults, sessionId, windowId);
      }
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

  private async executeContentSearch(
    args: FileSearchArgs,
    searchPath: string,
    maxResults: number,
    sessionId: string,
    windowId: string
  ): Promise<CallToolResult> {
    // Build ripgrep command
    const rgArgs: string[] = [];

    // Output format
    rgArgs.push('--line-number');
    rgArgs.push('--with-filename');
    rgArgs.push('--color=never');

    // Case sensitivity
    if (args.case_sensitive === false) {
      rgArgs.push('--ignore-case');
    }

    // Max results per file
    rgArgs.push(`--max-count=${maxResults}`);

    // Context lines
    const contextLines = args.context_lines ?? CONTEXT_LINES_DEFAULT;
    if (contextLines > 0) {
      rgArgs.push(`--context=${contextLines}`);
    }

    // File type filter
    if (args.type) {
      rgArgs.push(`--type=${args.type}`);
    }

    // Glob filter
    if (args.glob) {
      rgArgs.push(`--glob=${args.glob}`);
    }

    // Hidden files
    if (args.hidden) {
      rgArgs.push('--hidden');
    }
    rgArgs.push('--glob=!.git/');

    // Pattern and path
    rgArgs.push('--');
    rgArgs.push(args.pattern!);
    rgArgs.push(searchPath);

    console.log(`🔍 [FileSearchTool] Running: rg ${rgArgs.join(' ')}`);

    const result = await this.executeRipgrep(rgArgs);

    if (result.error) {
      // Exit code 1 means no matches found
      if (result.exitCode === 1) {
        return {
          content: [
            {
              type: 'text',
              text: `No matches found for pattern "${args.pattern}" in ${searchPath}`,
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
            matchCount: 0,
          },
        };
      }
      throw new Error(result.error);
    }

    const lines = result.output.split('\n').filter(line => line.trim());
    const matchCount = lines.filter(line => !line.startsWith('--')).length;

    const summary = [
      `Found ${matchCount} match${matchCount !== 1 ? 'es' : ''} for "${args.pattern}"`,
      args.path ? `in ${searchPath}` : `in working directory`,
      args.glob ? `(glob: ${args.glob})` : '',
      args.type ? `(type: ${args.type})` : '',
    ]
      .filter(Boolean)
      .join(' ');

    const outputText = result.output.length > 0 ? `\n\n${result.output}` : '';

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
      },
    };
  }

  private async executeFileSearch(
    args: FileSearchArgs,
    searchPath: string,
    maxResults: number,
    sessionId: string,
    windowId: string
  ): Promise<CallToolResult> {
    // Try fd first, fall back to find
    let result = await this.executeFd(args, searchPath, maxResults);
    if (result.error?.includes('Failed to execute fd')) {
      console.log(`📂 [FileSearchTool] fd not found, falling back to find`);
      result = await this.executeFind(args, searchPath, maxResults);
    }

    if (result.error && result.exitCode !== 0 && result.exitCode !== 1) {
      throw new Error(result.error);
    }

    const files = result.output
      .split('\n')
      .filter(line => line.trim())
      .slice(0, maxResults);

    const fileCount = files.length;
    const summary = [
      `Found ${fileCount} file${fileCount !== 1 ? 's' : ''} matching "${args.file_pattern}"`,
      args.path ? `in ${searchPath}` : `in working directory`,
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
      },
    };
  }

  private executeRipgrep(
    args: string[]
  ): Promise<{ output: string; error: string | null; exitCode: number }> {
    return new Promise(resolve => {
      const rg = spawn('rg', args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, RIPGREP_CONFIG_PATH: '' },
      });

      let stdout = '';
      let stderr = '';

      rg.stdout.on('data', data => {
        stdout += data.toString();
      });

      rg.stderr.on('data', data => {
        stderr += data.toString();
      });

      rg.on('close', code => {
        resolve({
          output: stdout.trim(),
          error: stderr.trim() || null,
          exitCode: code ?? 0,
        });
      });

      rg.on('error', err => {
        resolve({
          output: '',
          error: `Failed to execute ripgrep: ${err.message}. Make sure ripgrep (rg) is installed.`,
          exitCode: -1,
        });
      });
    });
  }

  private executeFd(
    args: FileSearchArgs,
    searchPath: string,
    maxResults: number
  ): Promise<{ output: string; error: string | null; exitCode: number }> {
    return new Promise(resolve => {
      const fdArgs: string[] = [];

      fdArgs.push('--glob');
      fdArgs.push(args.file_pattern!);

      if (args.hidden) {
        fdArgs.push('--hidden');
      }

      if (args.case_sensitive === false) {
        fdArgs.push('--ignore-case');
      }

      fdArgs.push('--exclude=.git');
      fdArgs.push(`--max-results=${maxResults}`);
      fdArgs.push(searchPath);

      const fd = spawn('fd', fdArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';

      fd.stdout.on('data', data => {
        stdout += data.toString();
      });

      fd.stderr.on('data', data => {
        stderr += data.toString();
      });

      fd.on('close', code => {
        resolve({
          output: stdout.trim(),
          error: stderr.trim() || null,
          exitCode: code ?? 0,
        });
      });

      fd.on('error', err => {
        resolve({
          output: '',
          error: `Failed to execute fd: ${err.message}`,
          exitCode: -1,
        });
      });
    });
  }

  private executeFind(
    args: FileSearchArgs,
    searchPath: string,
    maxResults: number
  ): Promise<{ output: string; error: string | null; exitCode: number }> {
    return new Promise(resolve => {
      const findArgs: string[] = [searchPath];

      findArgs.push('-name', args.file_pattern!);
      findArgs.push('!', '-path', '*/.git/*');

      if (!args.hidden) {
        findArgs.push('!', '-name', '.*');
      }

      const find = spawn('find', findArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';

      find.stdout.on('data', data => {
        stdout += data.toString();
      });

      find.stderr.on('data', data => {
        stderr += data.toString();
      });

      find.on('close', code => {
        const lines = stdout
          .trim()
          .split('\n')
          .filter(l => l.trim())
          .slice(0, maxResults);

        resolve({
          output: lines.join('\n'),
          error: stderr.trim() || null,
          exitCode: code ?? 0,
        });
      });

      find.on('error', err => {
        resolve({
          output: '',
          error: `Failed to execute find: ${err.message}`,
          exitCode: -1,
        });
      });
    });
  }
}
