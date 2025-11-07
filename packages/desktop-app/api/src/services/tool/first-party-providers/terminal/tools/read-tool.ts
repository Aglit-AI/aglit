import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';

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
    return `Read a file completely without truncation.

Usage:
- Provide the absolute or relative path to the file.
- Executes 'cat' command in the terminal (visible in live stream).
- Returns the entire file contents verbatim with no truncation.
- No character limits - can read entire files of any size.
- Ideal for reading images, configuration files, logs, code files, and other files that may be truncated by other tools.
- For binary files (images, PDFs, etc.), content is returned as base64 in a separate content block.`;
  }

  get shortDescription(): string {
    return 'Read a file completely without truncation';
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

      // Get the file path to use for the cat command
      const filePathArg = args.file_path.trim();

      // Execute cat command in terminal (visible in live stream)
      const catCommand = `cat ${this.escapeShellArg(filePathArg)}`;

      // Ensure session exists before sendInput
      if (!terminalService.getSession(resolvedTerminalId)) {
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
      }

      // Send cat command to terminal
      const commandWithEnter = `${catCommand}\r`;
      await terminalService.sendInput(
        resolvedTerminalId,
        commandWithEnter,
        true,
        resolvedSessionId
      );

      // Now read the file directly for the tool response
      // Resolve file path (handle relative paths using terminal's working directory)
      let filePath = filePathArg;

      // If not absolute, try to resolve relative to terminal's working directory
      if (!path.isAbsolute(filePath) && resolvedTerminalId) {
        const session = terminalService.getSession(resolvedTerminalId);
        const workingDir = session?.workingDirectory || process.cwd();
        filePath = path.resolve(workingDir, filePath);
      } else if (!path.isAbsolute(filePath)) {
        filePath = path.resolve(process.cwd(), filePath);
      }

      // Check if file exists
      if (!fs.existsSync(filePath)) {
        return {
          content: [
            {
              type: 'text',
              text: `cat: ${filePathArg}: No such file or directory`,
            },
          ],
          isError: true,
          _meta: {
            sessionId,
            terminalId: resolvedTerminalId,
            filePath,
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
              text: `cat: ${filePathArg}: Is a directory`,
            },
          ],
          isError: true,
          _meta: {
            sessionId,
            terminalId: resolvedTerminalId,
            filePath,
            command: catCommand,
          },
        };
      }

      // Detect if file is binary
      const isBinary = this.isBinaryFile(filePath);

      let content: CallToolResult['content'] = [];

      if (isBinary) {
        // Read as base64 for binary files (images, PDFs, etc.)
        const buffer = fs.readFileSync(filePath);
        const base64 = buffer.toString('base64');

        // Determine MIME type
        const ext = path.extname(filePath).toLowerCase();
        const mimeType = this.getMimeType(ext);

        content = [
          {
            type: 'image' as const,
            data: base64,
            mimeType: mimeType,
          },
        ];
      } else {
        // Read as text - return verbatim with no formatting
        const fileContents = fs.readFileSync(filePath, 'utf-8');

        content = [
          {
            type: 'text',
            text: fileContents,
          },
        ];
      }

      const baseResult: CallToolResult = {
        content,
        isError: false,
        _meta: {
          sessionId,
          terminalId: resolvedTerminalId,
          filePath,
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

      return {
        content: [
          {
            type: 'text',
            text: `cat: ${args.file_path}: ${error?.message ?? error}`,
          },
        ],
        isError: true,
        _meta: {
          sessionId,
          terminalId: resolvedTerminalId,
          filePath: args.file_path,
          error: error?.message ?? String(error),
        },
      };
    }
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
}
