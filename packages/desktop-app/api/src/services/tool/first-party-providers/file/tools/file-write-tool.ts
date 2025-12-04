import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../../terminal/terminal-history-service';
import {
  createTextAssetEventMetadata,
  ensureParentDirectoryExists,
  ensureTerminalSessionForFileOps,
  inferTextFormatFromPath,
  normalizeInputPath,
  resolveAbsoluteFilePath,
} from '../file-tool-service';

interface FileWriteArgs {
  file_path: string;
  content: string;
  terminal_id?: string;
}

export class FileWriteTool {
  get name(): string {
    return 'p1_file_write';
  }

  get id(): string {
    return 'p1_file_write';
  }

  get displayName(): string {
    return 'Write File';
  }

  get description(): string {
    return `Create a new file with the provided content. Errors if file already exists.

Usage:
- Provide \`file_path\` as an absolute path or a path relative to the active terminal's working directory.
- Pass the full file body via \`content\`. The file is created atomically using UTF-8 encoding.
- If the file already exists, use \`p1_file_update\` to modify it or \`p1_file_delete\` to remove it first.
- If you need to target a specific terminal session for path resolution, include \`terminal_id\`.`;
  }

  get shortDescription(): string {
    return 'Create a new file (errors if exists)';
  }

  get categories(): string[] {
    return ['File', 'File System', 'Write'];
  }

  get providerId(): string {
    return 'file';
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        file_path: {
          type: 'string',
          description:
            'Absolute or relative path to the file to write. Creates intermediate directories as needed.',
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

      // Check if file already exists
      if (fs.existsSync(absolutePath)) {
        const stats = fs.statSync(absolutePath);
        if (stats.isDirectory()) {
          throw new Error(`Cannot write to directory: ${absolutePath}`);
        }

        // File exists - error and hint to use update or delete
        throw new Error(
          `File already exists: ${absolutePath}\n\n` +
            `To modify the file, use:\n` +
            `- \`p1_file_update\` to update specific lines\n` +
            `- \`p1_file_delete\` to delete it first, then write\n\n` +
            `The \`p1_file_write\` tool only creates new files.`
        );
      }

      ensureParentDirectoryExists(absolutePath);

      const content = args.content;
      fs.writeFileSync(absolutePath, content, 'utf8');
      const bytesWritten = Buffer.byteLength(content, 'utf8');
      const formatHint = inferTextFormatFromPath(absolutePath);
      const statusLine = `Created new file (${bytesWritten} bytes)`;

      const changeId = `write-${Date.now()}`;

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `✅ ${statusLine} at \`${absolutePath}\`\n\nUse the \`p1_file_view\` tool to see the file contents. Full content is available in the file stream.`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          terminalId,
          filePath: absolutePath,
          action: 'file_write',
          assetEvent: createTextAssetEventMetadata({
            filePath: absolutePath,
            message: statusLine,
            content, // Full content goes to stream
            format: formatHint,
            metadata: {
              operation: 'file_write',
              bytesWritten,
              existedBefore: false,
              eventId: changeId,
            },
          }),
        },
      };

      console.log(
        `✅ [FileWriteTool:${executionId}] Wrote ${bytesWritten} bytes to ${absolutePath}`
      );

      // Flush terminal session backlog to ensure persistence after file write
      const session = terminalService.getSession(terminalId);
      if (session) {
        await terminalService.flushSessionBacklog(session);
      }

      return augmentResultWithTerminalHistory(result, sessionId, terminalId, context?.agentId, {
        includeInstructions: false,
        metadataMode: 'minimal',
      });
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
