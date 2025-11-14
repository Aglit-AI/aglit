import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TerminalService } from '../../../../core/terminal-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../terminal-history-utils';
import {
  ensureTerminalSessionForFileOps,
  formatFileSize,
  inferMimeTypeFromPath,
  isBinaryFilePath,
  normalizeInputPath,
  resolveAbsoluteFilePath,
} from './file-tool-utils';
import { sessionFileMirrorService } from '../../../../utils/session-file-mirror-service';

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
- Use this whenever you must inspect screenshots or other artifacts saved to disk. It mirrors the target into the session files workspace (\`~/.aglit-ai/agents/<agent>/sessions/<session>/files/...\`) so you can open/edit it from the sandbox using your provider's native file tools. In general, prefer JavaScript/Accessibility inspectors for structure and rely on mirrored captures only when pixels are required.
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

      const mirrorInfo = sessionFileMirrorService.mirrorFile(filePath, context);
      if (!mirrorInfo) {
        throw new Error('Failed to mirror file into session workspace.');
      }
      const mirrorUri = mirrorInfo.sessionUri ?? mirrorInfo.mirroredPath;

      const summaryLines = [
        `Read file: ${displayPath}${isBinary ? ' (binary)' : ''}`,
        `Size: ${fileSizeLabel}`,
        `Session mirror: ${mirrorInfo.sessionRelativePath}`,
        'Use your built-in file tool to open or edit the mirrored file inside the sandbox.',
      ];

      const content: CallToolResult['content'] = [
        {
          type: 'text',
          text: summaryLines.join('\n'),
        },
      ];

      content.push({
        type: 'resource_link',
        name: displayName,
        uri: mirrorUri,
        description: `Session mirror for ${displayName}`,
        _meta: {
          sessionRelativePath: mirrorInfo.sessionRelativePath,
          sessionUri: mirrorInfo.sessionUri,
        },
      });

      const assetMetadata = {
        fileSize: stats.size,
        operation: 'file_read',
        agentId,
        sessionId,
        sessionRelativePath: mirrorInfo.sessionRelativePath,
        sessionUri: mirrorInfo.sessionUri,
      };

      const assetEvent: Record<string, unknown> = {
        title: displayName,
        status: 'ended',
        message: `Mirror ready (${fileSizeLabel})`,
        media: {
          kind: 'file',
          path: mirrorUri,
          mimeType: inferMimeTypeFromPath(filePath),
          label: displayName,
          metadata: assetMetadata,
        },
      };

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
          assetEvent,
          mirror: {
            sessionRelativePath: mirrorInfo.sessionRelativePath,
            sessionUri: mirrorInfo.sessionUri,
            mirroredPath: mirrorInfo.mirroredPath,
          },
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
}
