import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../../terminal/terminal-history-service';
import {
    ensureTerminalSessionForFileOps,
    formatFileSize,
    normalizeInputPath,
    resolveAbsoluteFilePath,
} from '../file-tool-service';

interface FileDeleteArgs {
  file_path: string;
  windowId?: string;
}

export class FileDeleteTool {
  get name(): string {
    return 'p1_file_delete';
  }

  get id(): string {
    return 'p1_file_delete';
  }

  get displayName(): string {
    return 'Delete File';
  }

  get description(): string {
    return `Delete a file from the filesystem.

Usage:
- Provide \`file_path\` as an absolute path or a path relative to the active terminal's working directory.
- The file is permanently deleted.
- If you need to target a specific terminal session for path resolution, include \`windowId\`.`;
  }

  get shortDescription(): string {
    return 'Delete a file';
  }

  get categories(): string[] {
    return ['File', 'File System', 'Delete'];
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
          description: 'Absolute or relative path to the file to delete.',
        },
        windowId: {
          type: 'string',
          description:
            'Optional terminal session ID for resolving relative paths. Defaults to the latest active terminal.',
        },
      },
      required: ['file_path'],
    };
  }

  private validateArgs(args: any): asserts args is FileDeleteArgs {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.file_path !== 'string' || !args.file_path.trim()) {
      throw new Error('file_path is required and must be a non-empty string.');
    }
    if (args.windowId && typeof args.windowId !== 'string') {
      throw new Error('windowId must be a string when provided.');
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const executionId = `delete-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    console.log(`🗑️ [FileDeleteTool:${executionId}] Starting file delete for ${args?.file_path}`);

    try {
      this.validateArgs(args);

      const { sessionId, windowId } = await ensureTerminalSessionForFileOps(
        terminalService,
        context,
        args.windowId
      );

      const normalizedPath = normalizeInputPath(args.file_path);
      if (!normalizedPath) {
        throw new Error('file_path cannot be empty after normalization.');
      }

      const absolutePath = resolveAbsoluteFilePath(normalizedPath, terminalService, windowId);

      if (!fs.existsSync(absolutePath)) {
        throw new Error(`File not found: ${absolutePath}`);
      }

      const stats = fs.statSync(absolutePath);
      if (stats.isDirectory()) {
        throw new Error(
          `Cannot delete directory: ${absolutePath}. Use a directory deletion tool instead.`
        );
      }

      const fileSize = formatFileSize(stats.size);

      // Delete the file
      fs.unlinkSync(absolutePath);

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `✅ Deleted file (${fileSize}): \`${absolutePath}\``,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId,
          filePath: absolutePath,
          action: 'file_delete',
          fileSize: stats.size,
        },
      };

      console.log(`✅ [FileDeleteTool:${executionId}] Deleted ${absolutePath}`);

      // Flush terminal session backlog
      const session = terminalService.getSession(windowId);
      if (session) {
        await terminalService.flushSessionBacklog(session);
      }

      return augmentResultWithTerminalHistory(result, sessionId, windowId, context?.agentId, {
        includeInstructions: false,
        metadataMode: 'minimal',
      });
    } catch (error: any) {
      console.error(`❌ [FileDeleteTool:${executionId}] Failed`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Failed to delete file: ${error?.message ?? String(error)}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'file_delete',
          error: error?.message ?? String(error),
        },
      };
    }
  }
}
