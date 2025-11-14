import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TerminalService } from '../../../../core/terminal-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../terminal-history-utils';
import {
  createTextAssetEventMetadata,
  ensureTerminalSessionForFileOps,
  formatFileSize,
  inferMimeTypeFromPath,
  inferTextFormatFromPath,
  isBinaryFilePath,
  normalizeInputPath,
  persistFilePreviewAsset,
  resolveAbsoluteFilePath,
} from './file-tool-utils';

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
- Provide the absolute or relative path to the file (resolves relative paths using the last terminal session).
- Use this whenever you must inspect screenshots or other artifacts saved to disk. In general though, prefer to use the execute javascript tool for browser or accessibility tree parsing for desktop/app. Binary files (PNG/JPEG/PDF, etc.) are automatically base64-encoded so you can quote the data even if you cannot open the image inline. You should generally brefer to use javascript to understand the browser or the accessibilty tree for apps and desktop as reading a screenshot uses a lot of tokens and isn't as reliable.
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

    let sessionId: string | undefined;
    let resolvedTerminalId: string | undefined;

    let lastResolvedPath: string | null = null;
    let lastDisplayPath: string | null = null;

    try {
      this.validateArgs(args);

      const rawArgs = args as ReadArgs & Record<string, unknown>;
      const requestedTerminalId =
        typeof rawArgs.terminal_id === 'string' && rawArgs.terminal_id.trim().length > 0
          ? rawArgs.terminal_id.trim()
          : undefined;

      const { sessionId: ensuredSessionId, terminalId } = await ensureTerminalSessionForFileOps(
        terminalService,
        context,
        requestedTerminalId
      );

      sessionId = ensuredSessionId;
      resolvedTerminalId = terminalId;

      const agentId = context?.agentId?.trim() || 'default';
      const normalizedInputPath = normalizeInputPath(args.file_path);
      if (!normalizedInputPath) {
        throw new Error('file_path cannot be empty after normalization.');
      }

      const resolvedFilePath = resolveAbsoluteFilePath(normalizedInputPath, terminalService, terminalId);
      const displayPath = this.toDisplayPath(resolvedFilePath);
      lastResolvedPath = resolvedFilePath;
      lastDisplayPath = displayPath;

      const filePath = resolvedFilePath;

      if (!fs.existsSync(filePath)) {
        return {
          content: [
            {
              type: 'text',
              text: `read: ${displayPath}: No such file or directory`,
            },
          ],
          isError: true,
          _meta: {
            sessionId,
            terminalId: resolvedTerminalId,
            filePath: displayPath,
            hostFilePath: filePath,
            command: `read ${displayPath}`,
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
              text: `read: ${displayPath}: Is a directory`,
            },
          ],
          isError: true,
          _meta: {
            sessionId,
            terminalId: resolvedTerminalId,
            filePath: displayPath,
            hostFilePath: filePath,
            command: `read ${displayPath}`,
          },
        };
      }

      // Detect if file is binary
      const isBinary = isBinaryFilePath(filePath);
      const fileSizeLabel = formatFileSize(stats.size);
      const displayName = path.basename(filePath) || displayPath;

      const summaryContent = {
        type: 'text' as const,
        text: `Read file: ${displayPath}${isBinary ? ' (binary preview attached)' : ''}`,
      };
      const content: CallToolResult['content'] = [summaryContent];

      let assetEvent: Record<string, unknown> | null = null;

      if (isBinary) {
        const buffer = fs.readFileSync(filePath);
        content.push(await this.buildBinaryContent(buffer, filePath));

        let previewLink: string | undefined;
        let sessionAssetUri: string | undefined;
        let sharedPath: string | undefined;

        try {
          const persisted = await persistFilePreviewAsset({
            sourcePath: filePath,
            agentId,
            sessionId,
          });
          sessionAssetUri = persisted.sessionAssetUri;
          sharedPath = persisted.sharedPath;
          previewLink = sessionAssetUri ?? sharedPath;
        } catch (copyError) {
          console.warn('⚠️ [ReadTool] Failed to persist file preview asset:', copyError);
        }

        const mimeType = inferMimeTypeFromPath(filePath);

        if (previewLink) {
          content.push({
            type: 'resource_link',
            name: displayName,
            uri: previewLink,
            description: `Open ${displayName}`,
            _meta: {
              sessionAssetUri,
              sharedPath,
              mimeType,
            },
          });
        }

        const previewMetadata: Record<string, unknown> = {
          filePath,
          fileSize: stats.size,
          sessionAssetUri,
          sharedPath,
          mimeType,
          agentId,
          sessionId,
          operation: 'file_read',
          previewUri: previewLink,
          preferPreviewEmbed: !mimeType.startsWith('image/') && !mimeType.startsWith('video/'),
          fileName: displayName,
        };

        if (previewLink && mimeType.startsWith('video/')) {
          assetEvent = {
            title: displayName,
            status: 'ended',
            message: `Read ${displayName} (${fileSizeLabel})`,
            media: {
              kind: 'video',
              path: previewLink,
              mimeType,
              label: displayName,
              metadata: previewMetadata,
            },
          };
        } else if (previewLink && mimeType.startsWith('image/')) {
          assetEvent = {
            title: displayName,
            status: 'ended',
            message: `Read ${displayName} (${fileSizeLabel})`,
            media: {
              kind: 'image',
              path: previewLink,
              mimeType,
              label: displayName,
              metadata: previewMetadata,
            },
          };
        } else if (previewLink) {
          assetEvent = {
            title: displayName,
            status: 'ended',
            message: `Preview ready (${fileSizeLabel})`,
            media: {
              kind: 'text',
              text: `Preview ready – ${displayName}`,
              metadata: previewMetadata,
            },
          };
        }
      } else {
        const fileContents = fs.readFileSync(filePath, 'utf-8');
        const formatHint = inferTextFormatFromPath(filePath);

        content.push({
          type: 'text',
          text: fileContents,
        });

        assetEvent = createTextAssetEventMetadata({
          filePath,
          message: `Preview ready (${fileSizeLabel})`,
          content: fileContents,
          format: formatHint,
          metadata: {
            fileSize: stats.size,
            operation: 'file_read',
            agentId,
            sessionId,
          },
          title: displayName,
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
          command: `read ${displayPath}`,
          isBinary,
          streamLabel: displayName,
          assetEvent: assetEvent ?? undefined,
        },
      };

      console.log(`✅ [ReadTool:${executionId}] Successfully read file: ${filePath}`);

      return augmentResultWithTerminalHistory(
        baseResult,
        sessionId || 'default',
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
            text: `read: ${fallbackPath}: ${error?.message ?? error}`,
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


  private async convertToWebP(buffer: Buffer): Promise<Buffer> {
    const sharp = require('sharp');
    return await sharp(buffer).webp({ quality: 100 }).toBuffer();
  }

  private async buildBinaryContent(buffer: Buffer, filePath: string): Promise<CallToolResult['content'][number]> {
    let mimeType = inferMimeTypeFromPath(filePath);
    let finalBuffer = buffer;

    // For images >4MB, convert to WebP (full quality)
    const SIZE_THRESHOLD = 4 * 1024 * 1024; // 4MB
    const isImage = mimeType?.startsWith('image/');

    if (isImage && buffer.length > SIZE_THRESHOLD) {
      try {
        console.log(`🔄 [ReadTool] Converting large image (${(buffer.length / 1024 / 1024).toFixed(2)}MB) to WebP`);
        finalBuffer = await this.convertToWebP(buffer);
        mimeType = 'image/webp';
        console.log(`✅ [ReadTool] Compressed to ${(finalBuffer.length / 1024 / 1024).toFixed(2)}MB`);
      } catch (error) {
        console.warn('⚠️ [ReadTool] WebP conversion failed, using original:', error);
      }
    }

    return {
      type: 'image',
      data: finalBuffer.toString('base64'),
      mimeType,
    };
  }
}
