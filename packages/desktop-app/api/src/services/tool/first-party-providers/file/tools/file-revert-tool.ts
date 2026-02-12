import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';

import { TerminalService } from '@api/services/core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '@api/services/tool/tool-provider-types';
import {
  assertPathAllowedForRead,
  assertPathAllowedForWrite,
  createSessionFileBackup,
  createTextAssetEventMetadata,
  ensureTerminalSessionForFileOps,
  inferTextFormatFromPath,
  normalizeInputPath,
  resolveAbsoluteFilePath,
} from '../file-tool-service';
import { FileEditorUIService } from '../file-editor-ui-service';

interface FileRevertArgs {
  file_path: string;
  target_content: string;
  target_event_id?: string;
  target_timestamp?: number;
  windowId?: string;
  open_in_ide?: boolean;
}

export class FileRevertTool {
  get name(): string {
    return 'p1_file_revert';
  }

  get id(): string {
    return 'p1_file_revert';
  }

  private validateArgs(args: any): asserts args is FileRevertArgs {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.file_path !== 'string' || !args.file_path.trim()) {
      throw new Error('file_path is required and must be a non-empty string.');
    }
    if (typeof args.target_content !== 'string') {
      throw new Error('target_content is required and must be a string.');
    }
    if (args.target_event_id !== undefined && typeof args.target_event_id !== 'string') {
      throw new Error('target_event_id must be a string when provided.');
    }
    if (
      args.target_timestamp !== undefined &&
      (typeof args.target_timestamp !== 'number' || !Number.isFinite(args.target_timestamp))
    ) {
      throw new Error('target_timestamp must be a finite number when provided.');
    }
    if (args.windowId !== undefined && typeof args.windowId !== 'string') {
      throw new Error('windowId must be a string when provided.');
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
    const executionId = `revert-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    console.log(`[FileRevertTool:${executionId}] Starting revert for ${args?.file_path}`);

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
        throw new Error(`Cannot revert missing file: ${absolutePath}`);
      }

      const stats = fs.statSync(absolutePath);
      if (stats.isDirectory()) {
        throw new Error(`Cannot revert a directory: ${absolutePath}`);
      }

      assertPathAllowedForRead(terminalService, windowId, absolutePath);
      assertPathAllowedForWrite(terminalService, windowId, absolutePath);

      const currentContent = fs.readFileSync(absolutePath, 'utf8');
      const targetContent = args.target_content;
      const hasChanges = currentContent !== targetContent;

      const agentId = context?.agentId ?? 'default';
      const backupPath = hasChanges
        ? createSessionFileBackup({
            sourcePath: absolutePath,
            agentId,
            sessionId,
          })
        : null;

      if (hasChanges) {
        fs.writeFileSync(absolutePath, targetContent, 'utf8');
      }

      const diff = this.buildUnifiedDiff(absolutePath, currentContent, targetContent);
      const formatHint = inferTextFormatFromPath(absolutePath);
      const statusLine = hasChanges
        ? `Reverted file to selected version at \`${absolutePath}\``
        : `Selected version already matches current file at \`${absolutePath}\``;
      const backupNote = backupPath ? `\nBackup saved at \`${backupPath}\`` : '';
      const changeId = `revert-${Date.now()}`;

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `${statusLine}${backupNote}`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId,
          filePath: absolutePath,
          action: 'file_revert',
          backupPath: backupPath ?? undefined,
          assetEvent: createTextAssetEventMetadata({
            filePath: absolutePath,
            message: statusLine,
            content: targetContent,
            format: formatHint,
            metadata: {
              operation: 'file_revert',
              backupPath: backupPath ?? undefined,
              beforeSnapshot: currentContent,
              diffText: diff,
              diffFormat: 'diff',
              eventId: changeId,
              revertedToEventId: args.target_event_id ?? undefined,
              revertedToTimestamp: args.target_timestamp ?? undefined,
              hasChanges,
            },
          }),
        },
      };

      if (args.open_in_ide) {
        const ideResult = await FileEditorUIService.openInEditor({
          filePath: absolutePath,
          line: 1,
        });
        if (ideResult.success && ideResult.ide) {
          (result._meta as any).openedInIDE = ideResult.ide;
        }
      }

      console.log(`[FileRevertTool:${executionId}] Revert completed for ${absolutePath}`);
      return result;
    } catch (error: any) {
      console.error(`[FileRevertTool:${executionId}] Failed`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Failed to revert file: ${error?.message ?? String(error)}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'file_revert',
          error: error?.message ?? String(error),
        },
      };
    }
  }

  private buildUnifiedDiff(filePath: string, before: string, after: string): string {
    if (before === after) {
      return `--- ${filePath}\n+++ ${filePath}\n@@ -1,0 +1,0 @@\n(no changes)`;
    }

    const beforeLines = before.replace(/\r\n/g, '\n').split('\n');
    const afterLines = after.replace(/\r\n/g, '\n').split('\n');
    const removed = beforeLines.map(line => `-${line}`);
    const added = afterLines.map(line => `+${line}`);
    return [`--- ${filePath}`, `+++ ${filePath}`, '@@ -1,0 +1,0 @@', ...removed, ...added].join(
      '\n'
    );
  }
}
