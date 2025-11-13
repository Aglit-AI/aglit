import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';

import { TerminalService } from '../../../../core/terminal-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../terminal-history-utils';
import {
  createTextAssetEventMetadata,
  ensureParentDirectoryExists,
  ensureTerminalSessionForFileOps,
  inferTextFormatFromPath,
  normalizeInputPath,
  resolveAbsoluteFilePath,
} from './file-tool-utils';

interface FileWriteArgs {
  file_path: string;
  content: string;
  terminal_id?: string;
}

export class FileWriteTool {
  get name(): string {
    return '1p_terminal_file_write';
  }

  get id(): string {
    return '1p_terminal_file_write';
  }

  get description(): string {
    return `Write (or overwrite) an entire file with new contents directly from the agent. You MUST use this tool to write files. Do NOT try to write it in the terminal with the type tool.

Usage:
- Provide \`file_path\` as an absolute path or a path relative to the active terminal's working directory.
- Pass the full file body via \`content\`. The file is rewritten atomically using UTF-8 encoding.
- If you need to target a specific terminal session for path resolution, include \`terminal_id\`.`;
  }

  get shortDescription(): string {
    return 'Overwrite a file with the provided content';
  }

  get categories(): string[] {
    return ['Terminal', 'File System', 'Write'];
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
          description: 'Absolute or relative path to the file to write. Creates intermediate directories as needed.',
        },
        content: {
          type: 'string',
          description: 'Complete file contents to write using UTF-8 encoding.',
        },
        terminal_id: {
          type: 'string',
          description:
            'Optional terminal session ID for resolving relative paths. Defaults to the latest active terminal.',
        },
      },
      required: ['file_path', 'content'],
    };
  }

  private validateArgs(args: any): asserts args is FileWriteArgs {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.file_path !== 'string' || !args.file_path.trim()) {
      throw new Error('file_path is required and must be a non-empty string.');
    }
    if (typeof args.content !== 'string') {
      throw new Error('content is required and must be a string.');
    }
    if (args.terminal_id && typeof args.terminal_id !== 'string') {
      throw new Error('terminal_id must be a string when provided.');
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const executionId = `write-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    console.log(`✍️ [FileWriteTool:${executionId}] Starting file write for ${args?.file_path}`);

    try {
      this.validateArgs(args);

      const { sessionId, terminalId } = await ensureTerminalSessionForFileOps(
        terminalService,
        context,
        args.terminal_id
      );

      const normalizedPath = normalizeInputPath(args.file_path);
      if (!normalizedPath) {
        throw new Error('file_path cannot be empty after normalization.');
      }

      const absolutePath = resolveAbsoluteFilePath(normalizedPath, terminalService, terminalId);
      const existedBefore = fs.existsSync(absolutePath);
      let beforeSnapshot: string | null = null;

      if (existedBefore) {
        const stats = fs.statSync(absolutePath);
        if (stats.isDirectory()) {
          throw new Error(`Cannot write to directory: ${absolutePath}`);
        }
        // Store snapshot of file before overwriting
        beforeSnapshot = fs.readFileSync(absolutePath, 'utf8');
      }

      ensureParentDirectoryExists(absolutePath);

      const content = args.content;
      fs.writeFileSync(absolutePath, content, 'utf8');
      const bytesWritten = Buffer.byteLength(content, 'utf8');
      const formatHint = inferTextFormatFromPath(absolutePath);
      const fenceLang = formatHint === 'plain' ? '' : formatHint;
      const codeBlock = `\`\`\`${fenceLang}\n${content}\n\`\`\``;
      const statusLine = existedBefore
        ? `Overwrote existing file (${bytesWritten} bytes)`
        : `Created new file (${bytesWritten} bytes)`;

      const changeId = `write-${Date.now()}`;

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `✅ ${statusLine} at \`${absolutePath}\``,
          },
          {
            type: 'text',
            text: codeBlock,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          terminalId,
          filePath: absolutePath,
          action: 'file_write',
          streamLabel: absolutePath,
          assetEvent: createTextAssetEventMetadata({
            filePath: absolutePath,
            message: statusLine,
            content,
            format: formatHint,
            metadata: {
              operation: 'file_write',
              bytesWritten,
              existedBefore,
              beforeSnapshot: beforeSnapshot,
              eventId: changeId,
            },
          }),
        },
      };

      console.log(`✅ [FileWriteTool:${executionId}] Wrote ${bytesWritten} bytes to ${absolutePath}`);

      // Flush terminal session backlog to ensure persistence after file write
      const session = terminalService.getSession(terminalId);
      if (session) {
        await terminalService.flushSessionBacklog(session);
      }

      return augmentResultWithTerminalHistory(
        result,
        sessionId,
        terminalId,
        context?.agentId,
        { includeInstructions: false, metadataMode: 'minimal' }
      );
    } catch (error: any) {
      console.error(`❌ [FileWriteTool:${executionId}] Failed`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Failed to write file: ${error?.message ?? String(error)}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'file_write',
          error: error?.message ?? String(error),
        },
      };
    }
  }
}
