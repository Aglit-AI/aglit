import { deliverProjectEdit, waitForDelivery } from '../project-writeback';
import { reserveFileWrites, commitText } from '../file-write-reservation';
import { getCodexNativeIoService } from '../../../../provider/codex-native-io-service';
import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  supervisedWrite,
  createTextAssetEventMetadata,
  ensureParentDirectoryExists,
  ensureTerminalSessionForFileOps,
  inferTextFormatFromPath,
  normalizeInputPath,
  resolveAbsoluteFilePath,
  createSessionFileBackup,
  assertPathAllowedForWrite,
  assertPathAllowedForRead,
} from '../file-tool-service';
import { FileEditorUIService } from '../file-editor-ui-service';
import {
  assertExpectedCurrentText,
  createBoundedMutationPreview,
} from '../file-mutation-safety';

interface FileWriteArgs {
  file_path: string;
  content: string;
  windowId?: string;
  overwrite?: boolean;
  allow_destructive_overwrite?: boolean;
  allowDestructiveOverwrite?: boolean;
  expected_current_sha256?: string;
  expectedCurrentSha256?: string;
  expected_current_line_count?: number;
  expectedCurrentLineCount?: number;
  open_in_ide?: boolean;
}

const LARGE_FILE_TRUNCATION_GUARD_BYTES = 8 * 1024;
const LARGE_FILE_TRUNCATION_RATIO = 0.25;

export class FileWriteTool {
  get name(): string {
    return 'p1_file_write';
  }

  get id(): string {
    return 'p1_file_write';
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
    if (
      args.allow_destructive_overwrite !== undefined &&
      typeof args.allow_destructive_overwrite !== 'boolean'
    ) {
      throw new Error('allow_destructive_overwrite must be a boolean when provided.');
    }
    if (
      args.allowDestructiveOverwrite !== undefined &&
      typeof args.allowDestructiveOverwrite !== 'boolean'
    ) {
      throw new Error('allowDestructiveOverwrite must be a boolean when provided.');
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

      release = await reserveFileWrites([absolutePath]);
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
              `Use \`p1_file\` with \`action="update"\` (old_string/new_string) or \`action="patch"\` for targeted edits. ` +
              `To replace the whole file, use \`action="update"\` with \`allow_full_file_replacement: true\`, \`expected_current_sha256\` and \`expected_current_line_count\` (a backup is saved automatically).\n` +
              `Paths are resolved relative to the terminal working directory: ${cwdHint}`
          );
        }
      }

      const employeeId = context?.employeeId ?? 'default';
      const target = await supervisedWrite(absolutePath, employeeId, sessionId);
      if (!target) await ensureParentDirectoryExists(absolutePath);
      if (target && !existing && this.resolveAliasValue(args, 'expected_current_sha256', 'expectedCurrentSha256') !== undefined)
        throw Error('Cannot confirm the expected project file version.');

      const content = args.content;
      const bytesWritten = Buffer.byteLength(content, 'utf8');
      let backupPath: string | null = null;
      let existingContent: string | undefined;
      if (existing) {
        assertPathAllowedForRead(terminalService, windowId, absolutePath);
        existingContent = (await getCodexNativeIoService().readFile(absolutePath)).toString('utf8');
        const expected = this.resolveAliasValue(args, 'expected_current_sha256', 'expectedCurrentSha256');
        if (expected !== undefined) {
          assertExpectedCurrentText({ currentContent: existingContent, expectedSha256: expected, operation: 'File edit' });
        }
        const existingBytes = Buffer.byteLength(existingContent, 'utf8');
        const allowDestructiveOverwrite =
          this.resolveAliasValue(
            args,
            'allow_destructive_overwrite',
            'allowDestructiveOverwrite'
          ) === true;
        if (
          existingBytes >= LARGE_FILE_TRUNCATION_GUARD_BYTES &&
          bytesWritten < existingBytes * LARGE_FILE_TRUNCATION_RATIO
        ) {
          if (!allowDestructiveOverwrite) {
            throw new Error(
              `Refusing to overwrite large existing file with much smaller content: ${absolutePath} ` +
                `(${existingBytes} bytes -> ${bytesWritten} bytes). ` +
                'Use patch or update for targeted edits. If you truly intend to replace the entire file, pass allow_destructive_overwrite=true with expected_current_sha256 and expected_current_line_count.'
            );
          }
          assertExpectedCurrentText({
            currentContent: existingContent,
            expectedSha256: this.resolveAliasValue(
              args,
              'expected_current_sha256',
              'expectedCurrentSha256'
            ),
            expectedLineCount: this.resolveAliasValue(
              args,
              'expected_current_line_count',
              'expectedCurrentLineCount'
            ),
            requireLineCount: true,
            operation: 'Destructive overwrite',
          });
        }
      }
      const backup = () => createSessionFileBackup({ sourcePath: absolutePath, employeeId, sessionId });
      if (target) {
        const session = terminalService.getSession(windowId);
        const queued = await deliverProjectEdit(target, {
          signal: context?.abortSignal, file: absolutePath, before: existingContent, after: content, backup,
          authorize: () => {
            if (!session?.isActive || session !== terminalService.getSession(windowId)) throw Error('File session changed.');
            assertPathAllowedForWrite(terminalService, windowId, absolutePath);
            assertPathAllowedForRead(terminalService, windowId, absolutePath);
          },
        });
        const delivery = waitForDelivery(queued, release);
        release = undefined;
        const outcome = await delivery;
        if ('pending' in outcome) return outcome.pending;
        backupPath = outcome.backup;
      } else {
        if (existing) {
          backupPath = await backup();
          if (!backupPath) throw new Error('Cannot preserve a backup before overwrite.');
        }
        await commitText(getCodexNativeIoService(), absolutePath, existingContent, content);
      }
      const formatHint = inferTextFormatFromPath(absolutePath);
      const statusLine = existing
        ? `Overwrote file (${bytesWritten} bytes)`
        : `Created new file (${bytesWritten} bytes)`;

      const changeId = `write-${Date.now()}`;
      const contentPreview = createBoundedMutationPreview(content);

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `✅ ${statusLine} at \`${absolutePath}\`${backupPath ? `\n📦 Backup saved at \`${backupPath}\`` : ''}`,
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
            content: contentPreview.content,
            format: formatHint,
            metadata: {
              operation: 'file_write',
              bytesWritten,
              existedBefore: existing,
              backupPath: backupPath ?? undefined,
              contentIsPartial: contentPreview.isPartial,
              contentTotalBytes: contentPreview.totalBytes,
              contentReturnedBytes: contentPreview.returnedBytes,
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
    } finally {
      release?.();
    }
  }

  private resolveAliasValue(
    args: FileWriteArgs,
    snakeCaseKey: keyof FileWriteArgs,
    camelCaseKey: keyof FileWriteArgs
  ): unknown {
    const snakeValue = args[snakeCaseKey];
    const camelValue = args[camelCaseKey];
    if (snakeValue !== undefined && camelValue !== undefined && snakeValue !== camelValue) {
      throw new Error(`${String(snakeCaseKey)} and ${String(camelCaseKey)} conflict.`);
    }
    return snakeValue ?? camelValue;
  }
}
