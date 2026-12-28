import { reserveFileWrites, commitText } from '../file-write-reservation';
import { getCodexNativeIoService } from '../../../../provider/codex-native-io-service';
import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  assertPathAllowedForRead,
  assertPathAllowedForWrite,
  createSessionFileBackup,
  createTextAssetEventMetadata,
  ensureTerminalSessionForFileOps,
  normalizeInputPath,
  resolveAbsoluteFilePath,
} from '../file-tool-service';
import { FileEditorUIService } from '../file-editor-ui-service';
import {
  assertExpectedCurrentText,
  assertTargetTextHash,
  createBoundedMutationPreview,
  isDestructiveTextReduction,
  textSha256,
} from '../file-mutation-safety';

interface FileRevertArgs {
  file_path: string;
  target_content: string;
  target_event_id?: string;
  target_timestamp?: number;
  windowId?: string;
  open_in_ide?: boolean;
  allow_destructive_revert?: boolean;
  allowDestructiveRevert?: boolean;
  expected_current_sha256?: string;
  expectedCurrentSha256?: string;
  target_sha256?: string;
  targetSha256?: string;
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
    for (const key of ['allow_destructive_revert', 'allowDestructiveRevert']) {
      if (args[key] !== undefined && typeof args[key] !== 'boolean') {
        throw new Error(`${key} must be a boolean when provided.`);
      }
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const executionId = `revert-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    console.log(`[FileRevertTool:${executionId}] Starting revert for ${args?.file_path}`);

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
      if (!fs.existsSync(absolutePath)) {
        throw new Error(`Cannot revert missing file: ${absolutePath}`);
      }

      const stats = fs.statSync(absolutePath);
      if (stats.isDirectory()) {
        throw new Error(`Cannot revert a directory: ${absolutePath}`);
      }

      assertPathAllowedForRead(terminalService, windowId, absolutePath);
      assertPathAllowedForWrite(terminalService, windowId, absolutePath);

      release = await reserveFileWrites([absolutePath]);
      const currentContent = (await getCodexNativeIoService().readFile(absolutePath)).toString('utf8');
      const expected = this.resolveAliasValue(args, 'expected_current_sha256', 'expectedCurrentSha256');
      if (expected !== undefined) {
        assertExpectedCurrentText({ currentContent: currentContent, expectedSha256: expected, operation: 'File edit' });
      }
      const targetContent = args.target_content;
      const hasChanges = currentContent !== targetContent;
      const destructiveReduction = isDestructiveTextReduction(currentContent, targetContent);
      if (destructiveReduction) {
        const destructiveAllowed = this.resolveAliasValue(
          args,
          'allow_destructive_revert',
          'allowDestructiveRevert'
        );
        if (destructiveAllowed !== true) {
          throw new Error(
            'Refusing revert because the selected content would remove at least half of a non-trivial file. Re-open the complete historical version, or pass allow_destructive_revert=true with target_event_id, expected_current_sha256, and target_sha256.'
          );
        }
        if (!args.target_event_id && args.target_timestamp === undefined) {
          throw new Error(
            'Destructive revert requires target_event_id or target_timestamp identifying the selected complete version.'
          );
        }
        assertExpectedCurrentText({
          currentContent,
          expectedSha256: this.resolveAliasValue(
            args,
            'expected_current_sha256',
            'expectedCurrentSha256'
          ),
          operation: 'Destructive revert',
        });
        assertTargetTextHash(
          targetContent,
          this.resolveAliasValue(args, 'target_sha256', 'targetSha256')
        );
      }

      const employeeId = context?.employeeId ?? 'default';
      const backupPath = hasChanges
        ? await createSessionFileBackup({
            sourcePath: absolutePath,
            employeeId,
            sessionId,
          })
        : null;

      if (hasChanges && !backupPath) throw new Error('Cannot preserve a backup before revert.');
      if (hasChanges) {
        await commitText(getCodexNativeIoService(), absolutePath, currentContent, targetContent);
      }

      const diff = this.buildUnifiedDiff(absolutePath, currentContent, targetContent);
      const diffPreview = createBoundedMutationPreview(diff);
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
            content: diffPreview.content,
            format: 'diff',
            metadata: {
              operation: 'file_revert',
              backupPath: backupPath ?? undefined,
              beforeSha256: textSha256(currentContent),
              afterSha256: textSha256(targetContent),
              diffText: diffPreview.content,
              diffIsPartial: diffPreview.isPartial,
              diffTotalBytes: diffPreview.totalBytes,
              diffReturnedBytes: diffPreview.returnedBytes,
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
    } finally {
      release?.();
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

  private resolveAliasValue(
    args: FileRevertArgs,
    snakeCaseKey: keyof FileRevertArgs,
    camelCaseKey: keyof FileRevertArgs
  ): unknown {
    const snakeValue = args[snakeCaseKey];
    const camelValue = args[camelCaseKey];
    if (snakeValue !== undefined && camelValue !== undefined && snakeValue !== camelValue) {
      throw new Error(`${String(snakeCaseKey)} and ${String(camelCaseKey)} conflict.`);
    }
    return snakeValue ?? camelValue;
  }
}
