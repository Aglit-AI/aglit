import { CallToolResult } from '@aglit-ai/types';
import type { LiveStreamMedia } from '@aglit-ai/types/dist/live-stream-types';
import * as fs from 'fs';
import * as path from 'path';

import { TerminalService } from '../../../../core/terminal-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../../terminal/terminal-history-service';
import {
  createTextAssetEventMetadata,
  ensureTerminalSessionForFileOps,
  inferTextFormatFromPath,
  inferMimeTypeFromPath,
  isBinaryFilePath,
  normalizeInputPath,
  persistFilePreviewAsset,
  resolveAbsoluteFilePath,
  formatFileSize,
} from '../file-tool-service';

interface ViewFileArgs {
  file_path: string;
  terminal_id?: string;
  line_range_start?: number;
  line_range_end?: number;
}

const MAX_CONTENT_LENGTH = 10000; // 10K characters max in response

export class ViewFileTool {
  get name(): string {
    return 'p1_file_view';
  }

  get id(): string {
    return 'p1_file_view';
  }

  get description(): string {
    return `View the contents of a file. Returns first ${MAX_CONTENT_LENGTH} characters in response, with full content in the file stream.

Usage:
- Provide \`file_path\` as an absolute path or a path relative to the active terminal's working directory.
- Returns first ${MAX_CONTENT_LENGTH} characters
- Sets isTruncated=true if file has more content
- Full content always available in the file stream
- If you need to target a specific terminal session for path resolution, include \`terminal_id\`.
- To read a specific line range, provide \`line_range_start\` and/or \`line_range_end\` (0-indexed).
  If only \`line_range_start\` is provided, reads from that line to the end of the file.
  If only \`line_range_end\` is provided, reads from the beginning to that line.
  If both are provided, reads the range between them inclusive.`;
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
        line_range_start: {
          type: 'number',
          description:
            'Optional starting line number (0-indexed) to read from the file. If omitted, starts from the beginning.',
        },
        line_range_end: {
          type: 'number',
          description:
            'Optional ending line number (0-indexed) to read to in the file. If omitted, reads to the end.',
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
    if (
      args.line_range_start !== undefined &&
      (typeof args.line_range_start !== 'number' || args.line_range_start < 0)
    ) {
      throw new Error('line_range_start must be a non-negative number when provided.');
    }
    if (
      args.line_range_end !== undefined &&
      (typeof args.line_range_end !== 'number' || args.line_range_end < 0)
    ) {
      throw new Error('line_range_end must be a non-negative number when provided.');
    }
    if (
      args.line_range_start !== undefined &&
      args.line_range_end !== undefined &&
      args.line_range_start > args.line_range_end
    ) {
      throw new Error('line_range_start must be less than or equal to line_range_end.');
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
      const mimeType = inferMimeTypeFromPath(absolutePath);
      const isImage = mimeType.startsWith('image/');
      if (isBinaryFilePath(absolutePath)) {
        const fileSize = formatFileSize(stats.size);
        let assetEvent:
          | ReturnType<typeof createTextAssetEventMetadata>
          | { title: string; status: 'ended'; message: string; media: LiveStreamMedia } =
          createTextAssetEventMetadata({
            filePath: absolutePath,
            message: `Binary file (${fileSize})`,
            content: `[Binary file: ${absolutePath}]`,
            format: 'plain',
            metadata: {
              operation: 'file_view',
              fileSize: stats.size,
              isBinary: true,
            },
          });

        // If we have session context and this is an image, attach an image preview to the stream
        if (isImage && context?.agentId && sessionId) {
          try {
            const { sessionAssetUri, sharedPath } = await persistFilePreviewAsset({
              sourcePath: absolutePath,
              agentId: context.agentId,
              sessionId,
              subdirectory: 'file-previews',
            });

            const fileName = path.basename(absolutePath);
            assetEvent = {
              title: fileName || absolutePath,
              status: 'ended',
              message: `Image file (${fileSize})`,
              media: {
                kind: 'image',
                path: sessionAssetUri,
                mimeType,
                metadata: {
                  filePath: absolutePath,
                  sharedPath,
                  fileSize: stats.size,
                  statusMessage: `Image file (${fileSize})`,
                },
              },
            };
          } catch (error) {
            console.warn(
              `⚠️ [ViewFileTool:${executionId}] Failed to attach image preview for ${absolutePath}:`,
              error
            );
          }
        }

        return {
          content: [
            {
              type: 'text',
              text: isImage
                ? `Image file: ${absolutePath} (${fileSize}). Preview attached to the file stream.`
                : `Binary file: ${absolutePath} (${fileSize})`,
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
            assetEvent,
          },
        };
      }

      // Read text file
      const fullContent = fs.readFileSync(absolutePath, 'utf8');

      // Process line range if specified
      let displayContent = fullContent;
      if (args.line_range_start !== undefined || args.line_range_end !== undefined) {
        const lines = fullContent.split('\n');
        const startLine = args.line_range_start !== undefined ? args.line_range_start : 0;
        const endLine =
          args.line_range_end !== undefined
            ? Math.min(args.line_range_end, lines.length - 1)
            : lines.length - 1;

        if (startLine >= lines.length) {
          throw new Error(
            `Start line (${startLine}) is beyond the end of the file (line count: ${lines.length}).`
          );
        }
        if (endLine >= lines.length) {
          throw new Error(
            `End line (${endLine}) is beyond the end of the file (line count: ${lines.length}).`
          );
        }

        const selectedLines = lines.slice(startLine, endLine + 1);
        displayContent = selectedLines.join('\n');
      }

      const contentLength = displayContent.length;
      const isTruncated = contentLength > MAX_CONTENT_LENGTH;
      const finalDisplayContent = isTruncated
        ? displayContent.substring(0, MAX_CONTENT_LENGTH)
        : displayContent;

      const formatHint = inferTextFormatFromPath(absolutePath);

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: finalDisplayContent,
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
          ...((args.line_range_start !== undefined || args.line_range_end !== undefined) && {
            lineRangeStart: args.line_range_start,
            lineRangeEnd: args.line_range_end,
          }),
          assetEvent: createTextAssetEventMetadata({
            filePath: absolutePath,
            message: `File: ${absolutePath}${
              args.line_range_start !== undefined || args.line_range_end !== undefined
                ? ` (lines ${args.line_range_start ?? 0}-${args.line_range_end ?? 'end'})`
                : ''
            }`,
            content: fullContent, // Full content goes to stream
            format: formatHint,
            metadata: {
              operation: 'file_view',
              contentLength,
              isTruncated,
              displayLength: finalDisplayContent.length,
              fileSize: stats.size,
              ...((args.line_range_start !== undefined || args.line_range_end !== undefined) && {
                lineRangeStart: args.line_range_start,
                lineRangeEnd: args.line_range_end,
              }),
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

      return augmentResultWithTerminalHistory(result, sessionId, terminalId, context?.agentId, {
        includeInstructions: false,
        metadataMode: 'minimal',
      });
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
