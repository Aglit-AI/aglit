import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';

import { PathManager } from '../../../../../utils/path-manager';
import { TerminalSecurityOptions, TerminalService } from '../../../../core/terminal-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  augmentResultWithTerminalHistory,
  resolveTerminalIdSelection,
} from '../terminal-history-utils';

interface ReadArgs {
  file_path: string;
  terminal_id?: string;
}

export class ReadTool {
  get name(): string {
    return '1p_terminal_read';
  }

  get id(): string {
    return '1p_terminal_read';
  }

  get description(): string {
    return `Read a file completely without truncation. This MUST be used for reading screenshots before deciding where to click, scoll, type, or etc.

Usage:
- Provide the absolute or relative path to the file (resolves relative paths using the last terminal session).
- Use this whenever you need to inspect screenshots or other artifacts saved to disk. Binary files (PNG/JPEG/PDF, etc.) are automatically base64-encoded so you can quote the data even if you cannot open the image inline.
- Supports aglit-session paths—pass the resolved on-disk path (e.g., from ~/.aglit-ai/session-assets/...).`;
  }

  get shortDescription(): string {
    return 'Read file contents completely (terminal output truncated)';
  }

  get categories(): string[] {
    return ['Terminal', 'File System', 'Read'];
  }

  get providerId(): string {
    return 'system';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        file_path: {
          type: 'string',
          description: 'Absolute or relative path to the file to read.',
        },
        terminal_id: {
          type: 'string',
          description:
            'Target a specific terminal session for working directory resolution. If omitted, uses the most recently opened terminal.',
        },
      },
      required: ['file_path'],
    };
  }

  private validateArgs(args: any): asserts args is ReadArgs {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.file_path !== 'string' || !args.file_path.trim()) {
      throw new Error('file_path is required and must be a non-empty string.');
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const executionId = `read-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    console.log(`📖 [ReadTool:${executionId}] Starting read for file: ${args.file_path}`);

    const conversationSessionId = context?.sessionId?.trim();
    let sessionId: string | undefined = conversationSessionId;
    let requestedTerminalId: string | undefined;
    let contextTerminalId: string | undefined;
    let resolvedTerminalId: string | undefined;

    let lastResolvedPath: string | null = null;
    let lastDisplayPath: string | null = null;

    try {
      this.validateArgs(args);

      const rawArgs = args as ReadArgs & Record<string, unknown>;

      if (typeof rawArgs.terminal_id === 'string' && rawArgs.terminal_id.trim().length > 0) {
        requestedTerminalId = rawArgs.terminal_id.trim();
      }

      if (!requestedTerminalId && context?.terminalId) {
        const trimmed = context.terminalId.trim();
        if (trimmed.length > 0) {
          contextTerminalId = trimmed;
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
        console.log('🔧 [ReadTool] No terminal found, auto-creating one');
        const autoTerminalId = terminalService.generateTerminalId();
        const autoSessionId = sessionId ?? conversationSessionId ?? autoTerminalId;

        try {
          const securityOptions: TerminalSecurityOptions = {
            headless: true,
            terminalId: autoTerminalId,
            sessionId: autoSessionId,
          };

          await terminalService.getOrCreateSession(
            autoSessionId,
            securityOptions,
            context?.agentId
          );

          resolvedTerminalId = autoTerminalId;
          console.log(`✅ [ReadTool] Auto-created terminal: ${autoTerminalId}`);
        } catch (createError) {
          console.error('❌ [ReadTool] Failed to auto-create terminal:', createError);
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

      const originalInput =
        typeof args.file_path === 'string' ? args.file_path.trim() : String(args.file_path ?? '');

      let normalizedInputPath = this.normalizeInputPath(originalInput || args.file_path);

      let terminalSession = terminalService.getSession(resolvedTerminalId);
      if (!terminalSession) {
        const securityOptions: TerminalSecurityOptions = {
          headless: true,
          terminalId: resolvedTerminalId,
          sessionId: resolvedSessionId,
        };
        await terminalService.getOrCreateSession(
          resolvedSessionId,
          securityOptions,
          context?.agentId || 'default'
        );
        terminalSession = terminalService.getSession(resolvedTerminalId);
      }

      const workingDir = terminalSession?.workingDirectory || process.cwd();
      const resolvedFilePath = path.isAbsolute(normalizedInputPath)
        ? normalizedInputPath
        : path.resolve(workingDir, normalizedInputPath);

      const catCommand = `head -c 200 ${this.escapeShellArg(resolvedFilePath)} && echo "... [truncated]"`;

      const commandWithEnter = `${catCommand}\r`;
      await terminalService.sendInput(
        resolvedTerminalId,
        commandWithEnter,
        true,
        resolvedSessionId
      );

      const filePath = resolvedFilePath;
      const displayPath = this.toDisplayPath(filePath);
      lastResolvedPath = filePath;
      lastDisplayPath = displayPath;

      if (!fs.existsSync(filePath)) {
        return {
          content: [
            {
              type: 'text',
              text: `cat: ${displayPath}: No such file or directory`,
            },
          ],
          isError: true,
          _meta: {
            sessionId,
            terminalId: resolvedTerminalId,
            filePath: displayPath,
            hostFilePath: filePath,
            command: catCommand,
          },
        };
      }

      // Get file stats
      const stats = fs.statSync(filePath);

      if (stats.isDirectory()) {
        return {
          content: [
            {
              type: 'text',
              text: `cat: ${displayPath}: Is a directory`,
            },
          ],
          isError: true,
          _meta: {
            sessionId,
            terminalId: resolvedTerminalId,
            filePath: displayPath,
            hostFilePath: filePath,
            command: catCommand,
          },
        };
      }

      // Detect if file is binary
      const isBinary = this.isBinaryFile(filePath);

      const summaryContent = {
        type: 'text' as const,
        text: `Read file: ${displayPath}${isBinary ? ' (binary content returned below)' : ''}`,
      };
      const content: CallToolResult['content'] = [summaryContent];

      if (isBinary) {
        const buffer = fs.readFileSync(filePath);
        content.push(this.buildBinaryContent(buffer, filePath));
      } else {
        // Read as text - return full content to the agent
        // (terminal output is truncated but tool result is complete)
        const fileContents = fs.readFileSync(filePath, 'utf-8');

        content.push({
          type: 'text',
          text: fileContents,
        });
      }

      const baseResult: CallToolResult = {
        content,
        isError: false,
        _meta: {
          sessionId,
          terminalId: resolvedTerminalId,
          filePath: displayPath,
          hostFilePath: filePath,
          command: catCommand,
          isBinary,
        },
      };

      console.log(`✅ [ReadTool:${executionId}] Successfully read file: ${filePath}`);

      return augmentResultWithTerminalHistory(
        baseResult,
        sessionId || conversationSessionId || 'default',
        resolvedTerminalId || 'default',
        context?.agentId,
        { includeInstructions: false, metadataMode: 'minimal' }
      );
    } catch (error: any) {
      console.error(`❌ [ReadTool:${executionId}] Error reading file:`, error);
      const fallbackPath = lastDisplayPath ?? (typeof args.file_path === 'string' ? args.file_path : String(args.file_path ?? ''));

      return {
        content: [
          {
            type: 'text',
            text: `cat: ${fallbackPath}: ${error?.message ?? error}`,
          },
        ],
        isError: true,
        _meta: {
          sessionId,
          terminalId: resolvedTerminalId,
          filePath: fallbackPath,
          hostFilePath: lastResolvedPath ?? undefined,
          error: error?.message ?? String(error),
        },
      };
    }
  }

  private normalizeInputPath(filePath: string): string {
    if (typeof filePath !== 'string') {
      return String(filePath ?? '');
    }

    let candidate = filePath.trim();
    if (!candidate) {
      return candidate;
    }

    if (candidate.startsWith('aglit-session://')) {
      return this.resolveSessionUri(candidate);
    }

    if (candidate.startsWith('file://')) {
      try {
        return fileURLToPath(candidate);
      } catch {
        return candidate.replace(/^file:\/\//, '');
      }
    }

    if (candidate.startsWith('~/')) {
      return path.join(os.homedir(), candidate.slice(2));
    }

    if (candidate.startsWith('/session-assets/')) {
      const parts = candidate.split('/').filter(Boolean);
      if (parts.length >= 3) {
        const [, agentSegment, sessionSegment, ...rest] = parts;
        if (agentSegment && sessionSegment && rest.length > 0) {
          const basePath = PathManager.getUserDataPath();
          const decodedAgent = decodeURIComponent(agentSegment);
          const decodedSession = decodeURIComponent(sessionSegment);
          const decodedRest = rest.map(segment => decodeURIComponent(segment));
          return path.join(
            basePath,
            'agents',
            decodedAgent,
            'sessions',
            decodedSession,
            ...decodedRest
          );
        }
      }
    }

    return candidate;
  }

  private toDisplayPath(filePath: string): string {
    if (!filePath) {
      return filePath;
    }
    const home = os.homedir();
    if (filePath.startsWith(home)) {
      const suffix = filePath.slice(home.length);
      return suffix ? `~${suffix}` : '~';
    }
    return filePath;
  }

  private resolveSessionUri(uri: string): string {
    // Resolve aglit-session:// URIs to actual file system paths
    const uriWithoutScheme = uri.replace('aglit-session://', '');
    const segments = uriWithoutScheme
      .split('/')
      .filter(Boolean)
      .map(segment => decodeURIComponent(segment));

    if (segments.length < 4) {
      throw new Error(`Invalid aglit-session URI: ${uri}`);
    }

    const basePath = PathManager.getUserDataPath();
    return path.join(basePath, ...segments);
  }

  private escapeShellArg(arg: string): string {
    // Escape shell argument for safe use in commands
    // If arg contains spaces or special chars, wrap in single quotes and escape single quotes
    if (/[\s'"$`\\!*?<>|&(){}[\];]/.test(arg)) {
      return `'${arg.replace(/'/g, "'\\''")}'`;
    }
    return arg;
  }

  private formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${(bytes / Math.pow(k, i)).toFixed(2)} ${sizes[i]}`;
  }

  private isBinaryFile(filePath: string): boolean {
    const ext = path.extname(filePath).toLowerCase();
    const binaryExtensions = [
      '.jpg', '.jpeg', '.png', '.gif', '.bmp', '.ico', '.svg', '.webp',
      '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
      '.zip', '.tar', '.gz', '.rar', '.7z',
      '.mp3', '.mp4', '.avi', '.mov', '.wav',
      '.exe', '.dll', '.so', '.dylib',
      '.bin', '.dat', '.db', '.sqlite',
    ];
    return binaryExtensions.includes(ext);
  }

  private getMimeType(ext: string): string {
    const mimeTypes: Record<string, string> = {
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.gif': 'image/gif',
      '.bmp': 'image/bmp',
      '.webp': 'image/webp',
      '.svg': 'image/svg+xml',
      '.pdf': 'application/pdf',
      '.zip': 'application/zip',
      '.tar': 'application/x-tar',
      '.gz': 'application/gzip',
    };
    return mimeTypes[ext] || 'application/octet-stream';
  }

  private buildBinaryContent(buffer: Buffer, filePath: string): CallToolResult['content'][number] {
    const ext = path.extname(filePath).toLowerCase();
    const mimeType = this.getMimeType(ext);
    return {
      type: 'image',
      data: buffer.toString('base64'),
      mimeType,
    };
  }
}
