import { requireAbsent, reserveFileWrites } from '../file-write-reservation';
import { getCodexNativeIoService } from '../../../../provider/codex-native-io-service';
import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  ensureTerminalSessionForFileOps,
  formatFileSize,
  normalizeInputPath,
  resolveAbsoluteFilePath,
  assertPathAllowedForWrite,
  assertPathAllowedForRead,
  createSessionFileBackup,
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

    let release: (() => void) | undefined;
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
      assertPathAllowedForWrite(terminalService, windowId, absolutePath);

      if (!fs.existsSync(absolutePath)) {
        throw new Error(`File not found: ${absolutePath}`);
      }

      const stats = fs.statSync(absolutePath);
      if (stats.isDirectory()) {
        throw new Error(
          `Cannot delete directory: ${absolutePath}. Use a directory deletion tool instead.`
        );
      }

      assertPathAllowedForRead(terminalService, windowId, absolutePath);
      release = await reserveFileWrites([absolutePath]);
      const fileSize = formatFileSize(stats.size);
      const employeeId = context?.employeeId ?? 'default';
      const backupPath = await createSessionFileBackup({
        sourcePath: absolutePath,
        employeeId,
        sessionId,
      });

      if (!backupPath) throw new Error('Cannot preserve a backup before deletion.');

      const latest = fs.statSync(absolutePath);
      if (latest.dev !== stats.dev || latest.ino !== stats.ino || latest.size !== stats.size ||
          latest.mtimeMs !== stats.mtimeMs || latest.ctimeMs !== stats.ctimeMs) {
        throw Error('File changed before deletion. Reopen and review it first.');
      }
      await getCodexNativeIoService().removeFile(absolutePath);
      await requireAbsent(absolutePath);

      const backupNote = backupPath ? `\n📦 Backup saved at \`${backupPath}\`` : '';
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `✅ Deleted file (${fileSize}): \`${absolutePath}\`${backupNote}`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId,
          filePath: absolutePath,
          action: 'file_delete',
          fileSize: stats.size,
          backupPath: backupPath ?? undefined,
        },
      };

      console.log(`✅ [FileDeleteTool:${executionId}] Deleted ${absolutePath}`);

      return result;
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
    } finally {
      release?.();
    }
  }
}
