import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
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

interface ShowFileArgs {
  file_path: string;
  terminal_id?: string;
}

export class ShowFileTool {
  get name(): string {
    return '1p_terminal_show_file';
  }

  get id(): string {
    return '1p_terminal_show_file';
  }

  get description(): string {
    return `Preview a file inside a dedicated live stream.

Use this when you want the UI to surface a file preview (text or image) alongside other live streams. Supports text files (renders inline) and common image formats (PNG/JPG/WebP/GIF). Images are automatically converted to WebP format to reduce file size.`;
  }

  get shortDescription(): string {
    return 'Show a file preview as a live stream';
  }

  get categories(): string[] {
    return ['Terminal', 'File System', 'Preview'];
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
          description: 'Absolute or relative path to the file you want to preview.',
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

  private validateArgs(args: any): asserts args is ShowFileArgs {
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
      throw new Error(`Cannot preview directory: ${absolutePath}`);
    }

    const displayName = path.basename(absolutePath);
    const fileSizeLabel = formatFileSize(stats.size);
    const agentId = context?.agentId?.trim() || 'default';

    const content: CallToolResult['content'] = [
      {
        type: 'text',
        text: `📁 Showing \`${absolutePath}\` (${fileSizeLabel}).`,
      },
    ];

    const metadataBase = {
      filePath: absolutePath,
      fileSize: stats.size,
      agentId,
      sessionId,
    };

    let assetEvent: Record<string, unknown> | null = null;
    let screenshotPath: string | undefined;

    if (isBinaryFilePath(absolutePath)) {
      const { sessionAssetUri, sharedPath } = await persistFilePreviewAsset({
        sourcePath: absolutePath,
        agentId,
        sessionId,
      });
      const mimeType = inferMimeTypeFromPath(absolutePath);
      const mediaKind = mimeType.startsWith('video') ? 'video' : 'image';

      const linkUri = sessionAssetUri ?? sharedPath;
      if (linkUri) {
        content.push({
          type: 'resource_link',
          name: displayName,
          uri: linkUri,
          description: displayName,
          _meta: {
            sessionAssetUri,
            screenshotPath: linkUri,
            sharedPath,
          },
        });
      }

      screenshotPath = linkUri;
      assetEvent = {
        title: displayName,
        status: 'ended',
        message: `Preview ready (${fileSizeLabel})`,
          media: {
            kind: mediaKind,
            path: linkUri ?? undefined,
            mimeType,
            label: displayName,
            metadata: {
              ...metadataBase,
              sessionAssetUri,
              sharedPath,
              mimeType,
              operation: 'file_show',
            },
          },
      };
    } else {
      const fileContents = fs.readFileSync(absolutePath, 'utf8');
      const formatHint = inferTextFormatFromPath(absolutePath);
      const codeBlock =
        formatHint === 'plain' ? fileContents : `\`\`\`${formatHint}\n${fileContents}\n\`\`\``;

      content.push({
        type: 'text',
        text: codeBlock,
      });

      assetEvent = createTextAssetEventMetadata({
        filePath: absolutePath,
        message: `Preview ready (${fileSizeLabel})`,
        content: fileContents,
        format: formatHint,
        title: displayName,
        metadata: {
          ...metadataBase,
          operation: 'file_show',
        },
      });
    }

    const result: CallToolResult = {
      content,
      isError: false,
      _meta: {
        sessionId,
        terminalId,
        filePath: absolutePath,
        action: 'file_show',
        streamLabel: displayName,
        assetEvent: assetEvent ?? undefined,
        screenshotPath,
      },
    };

    return augmentResultWithTerminalHistory(result, sessionId, terminalId, context?.agentId, {
      includeInstructions: false,
      metadataMode: 'minimal',
    });
  }

}
