import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  createTextAssetEventMetadata,
  ensureParentDirectoryExists,
  ensureTerminalSessionForFileOps,
  inferTextFormatFromPath,
  normalizeInputPath,
  resolveAbsoluteFilePath,
  createSessionFileBackup,
  assertPathAllowedForWrite,
} from '../file-tool-service';
import { FileEditorUIService } from '../file-editor-ui-service';

interface FileWriteArgs {
  file_path: string;
  content: string;
  windowId?: string;
  overwrite?: boolean;
  open_in_ide?: boolean;
}

export class FileWriteTool {
  get name(): string {
    return 'p1_file_write';
  }

  get id(): string {
    return 'p1_file_write';
  }

  get autoExecute(): boolean {
    return false;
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
    if (args.windowId && typeof args.windowId !== 'string') {
      throw new Error('windowId must be a string when provided.');
    }
    if (args.overwrite !== undefined && typeof args.overwrite !== 'boolean') {
      throw new Error('overwrite must be a boolean when provided.');
    }
    if (args.open_in_ide !== undefined && typeof args.open_in_ide !== 'boolean') {
      throw new Error('open_in_ide must be a boolean when provided.');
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

      const overwrite = args.overwrite === true;
      const existing = fs.existsSync(absolutePath);
      if (existing) {
        const stats = fs.statSync(absolutePath);
        if (stats.isDirectory()) {
          throw new Error(`Cannot write to directory: ${absolutePath}`);
        }

        if (!overwrite) {
          const cwdHint =
            terminalService.getSession(windowId)?.workingDirectory ??
            '(session working directory unknown)';
          throw new Error(
            `File already exists: ${absolutePath}\n\n` +
              `Pass \`overwrite: true\` to replace it (a backup will be saved automatically), or use \`p1_file_update\` for targeted edits.\n` +
              `Paths are resolved relative to the terminal working directory: ${cwdHint}`
          );
        }
      }

      ensureParentDirectoryExists(absolutePath);

      const content = args.content;
      let backupPath: string | null = null;
      if (existing) {
        const agentId = context?.agentId ?? 'default';
        backupPath = createSessionFileBackup({
          sourcePath: absolutePath,
          agentId,
          sessionId,
        });
      }

      fs.writeFileSync(absolutePath, content, 'utf8');
      const bytesWritten = Buffer.byteLength(content, 'utf8');
      const formatHint = inferTextFormatFromPath(absolutePath);
      const statusLine = existing
        ? `Overwrote file (${bytesWritten} bytes)`
        : `Created new file (${bytesWritten} bytes)`;

      const changeId = `write-${Date.now()}`;

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `✅ ${statusLine} at \`${absolutePath}\`${backupPath ? `\n📦 Backup saved at \`${backupPath}\`` : ''}\n\nUse the \`p1_file_view\` tool to see the file contents. Full content is available in the file stream.`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId,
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
              existedBefore: existing,
              backupPath: backupPath ?? undefined,
              eventId: changeId,
            },
          }),
        },
      };

      console.log(
        `✅ [FileWriteTool:${executionId}] Wrote ${bytesWritten} bytes to ${absolutePath}`
      );

      // Open file in IDE if requested
      if (args.open_in_ide) {
        const ideResult = await FileEditorUIService.openInEditor({
          filePath: absolutePath,
          line: 1, // Open at the beginning for new files
        });
        if (ideResult.success && ideResult.ide) {
          (result._meta as any).openedInIDE = ideResult.ide;
          console.log(`🖥️ [FileWriteTool:${executionId}] Opened in ${ideResult.displayName}`);
        } else if (ideResult.error) {
          console.warn(
            `⚠️ [FileWriteTool:${executionId}] Failed to open in IDE: ${ideResult.error}`
          );
        }
      }

      return result;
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
