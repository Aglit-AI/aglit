import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';

import { TerminalService } from '../../../../core/terminal-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../../terminal/terminal-history-utils';
import {
  createTextAssetEventMetadata,
  ensureTerminalSessionForFileOps,
  inferTextFormatFromPath,
  isBinaryFilePath,
  normalizeInputPath,
  resolveAbsoluteFilePath,
  formatFileSize,
} from './file-tool-utils';

interface ViewFileArgs {
  file_path: string;
  terminal_id?: string;
}

const MAX_CONTENT_LENGTH = 10000; // 10K characters max in response

export class ViewFileTool {
  get name(): string {
    return '1p_file_view';
  }

  get id(): string {
    return '1p_file_view';
  }

  get description(): string {
    return `View the contents of a file. Returns first ${MAX_CONTENT_LENGTH} characters in response, with full content in the file stream.

Usage:
- Provide \`file_path\` as an absolute path or a path relative to the active terminal's working directory.
- Returns first ${MAX_CONTENT_LENGTH} characters
- Sets isTruncated=true if file has more content
- Full content always available in the file stream
- If you need to target a specific terminal session for path resolution, include \`terminal_id\`.`;
  }

  get shortDescription(): string {
    return 'View file contents';
  }

  get categories(): string[] {
    return ['File', 'File System', 'Read'];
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
        file_path: {
          type: 'string',
          description: 'Absolute or relative path to the file to view.',
        },
        terminal_id: {
          type: 'string',
          description:
            'Optional terminal session ID for resolving relative paths. Defaults to the latest active terminal.',
        },
      },
      required: ['file_path'],
    };
  }

  private validateArgs(args: any): asserts args is ViewFileArgs {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.file_path !== 'string' || !args.file_path.trim()) {
      throw new Error('file_path is required and must be a non-empty string.');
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
    const executionId = `view-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    console.log(`👁️ [ViewFileTool:${executionId}] Starting file view for ${args?.file_path}`);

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

      if (!fs.existsSync(absolutePath)) {
        throw new Error(`File not found: ${absolutePath}`);
      }

      const stats = fs.statSync(absolutePath);
      if (stats.isDirectory()) {
        throw new Error(`Cannot view directory: ${absolutePath}. Use ls or similar tools.`);
      }

      // Check if binary file
      if (isBinaryFilePath(absolutePath)) {
        const fileSize = formatFileSize(stats.size);
        return {
          content: [
            {
              type: 'text',
              text: `Binary file: ${absolutePath} (${fileSize})`,
            },
          ],
          isError: false,
          _meta: {
            sessionId,
            terminalId,
            filePath: absolutePath,
            action: 'file_view',
            isBinary: true,
            fileSize: stats.size,
            streamLabel: absolutePath,
            assetEvent: createTextAssetEventMetadata({
              filePath: absolutePath,
              message: `Binary file (${fileSize})`,
              content: `[Binary file: ${absolutePath}]`,
              format: 'plain',
              metadata: {
                operation: 'file_view',
                fileSize: stats.size,
                isBinary: true,
              },
            }),
          },
        };
      }

      // Read text file
      const fullContent = fs.readFileSync(absolutePath, 'utf8');
      const contentLength = fullContent.length;
      const isTruncated = contentLength > MAX_CONTENT_LENGTH;
      const displayContent = isTruncated
        ? fullContent.substring(0, MAX_CONTENT_LENGTH)
        : fullContent;

      const formatHint = inferTextFormatFromPath(absolutePath);

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: displayContent,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          terminalId,
          filePath: absolutePath,
          action: 'file_view',
          isTruncated,
          contentLength,
          streamLabel: absolutePath,
          assetEvent: createTextAssetEventMetadata({
            filePath: absolutePath,
            message: `File: ${absolutePath}`,
            content: fullContent, // Full content goes to stream
            format: formatHint,
            metadata: {
              operation: 'file_view',
              contentLength,
              isTruncated,
              displayLength: displayContent.length,
              fileSize: stats.size,
            },
          }),
        },
      };

      console.log(
        `✅ [ViewFileTool:${executionId}] Viewed ${contentLength} characters from ${absolutePath}${isTruncated ? ' (truncated)' : ''}`
      );

      // Flush terminal session backlog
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
      console.error(`❌ [ViewFileTool:${executionId}] Failed`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Failed to view file: ${error?.message ?? String(error)}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'file_view',
          error: error?.message ?? String(error),
        },
      };
    }
  }
}
