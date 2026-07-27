import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  assertPathAllowedForRead,
  assertPathAllowedForWrite,
  createSessionFileBackup,
  createTextAssetEventMetadata,
  ensureParentDirectoryExists,
  ensureTerminalSessionForFileOps,
  inferTextFormatFromPath,
  normalizeInputPath,
  resolveAbsoluteFilePath,
} from '../file-tool-service';
import { FileEditorUIService } from '../file-editor-ui-service';
import { createBoundedMutationPreview, textSha256 } from '../file-mutation-safety';

interface FilePatchArgs {
  patch: string;
  windowId?: string;
  open_in_ide?: boolean;
}

type PatchLineKind = ' ' | '+' | '-';

interface PatchLine {
  kind: PatchLineKind;
  text: string;
}

interface PatchHunk {
  header: string;
  lines: PatchLine[];
}

interface AddFileOperation {
  type: 'add';
  filePath: string;
  content: string;
  blockText: string;
}

interface DeleteFileOperation {
  type: 'delete';
  filePath: string;
  blockText: string;
}

interface UpdateFileOperation {
  type: 'update';
  filePath: string;
  moveTo?: string;
  hunks: PatchHunk[];
  blockText: string;
}

type PatchOperation = AddFileOperation | DeleteFileOperation | UpdateFileOperation;

interface VirtualFileState {
  exists: boolean;
  content: string;
  existedOnDisk: boolean;
  newlineKind: '\n' | '\r\n';
}

interface PatchAssetEntry {
  filePath: string;
  assetEvent: ReturnType<typeof createTextAssetEventMetadata>;
}

const BEGIN_PATCH = '*** Begin Patch';
const END_PATCH = '*** End Patch';
const ADD_FILE_PREFIX = '*** Add File: ';
const DELETE_FILE_PREFIX = '*** Delete File: ';
const UPDATE_FILE_PREFIX = '*** Update File: ';
const MOVE_TO_PREFIX = '*** Move to: ';
const END_OF_FILE_SENTINEL = '*** End of File';

export class FilePatchTool {
  get name(): string {
    return 'p1_file';
  }

  get id(): string {
    return 'p1_file';
  }

  private validateArgs(args: any): asserts args is FilePatchArgs {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.patch !== 'string' || !args.patch.trim()) {
      throw new Error('patch is required and must be a non-empty string.');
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
    const executionId = `patch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    console.log(`🩹 [FilePatchTool:${executionId}] Starting patch apply`);

    try {
      this.validateArgs(args);

      const { sessionId, windowId } = await ensureTerminalSessionForFileOps(
        terminalService,
        context,
        args.windowId
      );

      const parsed = this.parsePatch(args.patch);
      const resolved = parsed.map(operation =>
        this.resolveOperationPaths(operation, terminalService, windowId)
      );
      const patchPreview = this.buildPatchPreview(parsed);
      const patchSizeBytes = Buffer.byteLength(args.patch, 'utf8');
      const patchLineCount = args.patch.replace(/\r\n/g, '\n').split('\n').length;

      const state = new Map<string, VirtualFileState>();
      const touchedExistingPaths = new Set<string>();
      const operationSummaries: string[] = [];
      const assetEvents: PatchAssetEntry[] = [];

      for (const operation of resolved) {
        const outcome = this.applyOperation(state, operation);
        if (outcome.backupSourcePath) {
          touchedExistingPaths.add(outcome.backupSourcePath);
        }
        operationSummaries.push(outcome.summary);
        assetEvents.push(outcome.assetEntry);
      }

      const agentId = context?.agentId ?? 'default';
      const backupByPath = new Map<string, string>();
      for (const sourcePath of touchedExistingPaths) {
        const backupPath = createSessionFileBackup({
          sourcePath,
          agentId,
          sessionId,
        });
        if (backupPath) {
          backupByPath.set(sourcePath, backupPath);
        }
      }

      const primaryChangedPath = resolved[0]?.primaryPath;
      const finalPaths = new Set<string>();

      for (const operation of resolved) {
        switch (operation.type) {
          case 'add': {
            const fileState = state.get(operation.absolutePath);
            if (!fileState?.exists) {
              throw new Error(`Patch add lost file state for ${operation.absolutePath}`);
            }
            ensureParentDirectoryExists(operation.absolutePath);
            fs.writeFileSync(operation.absolutePath, fileState.content, 'utf8');
            finalPaths.add(operation.absolutePath);
            break;
          }
          case 'delete': {
            if (fs.existsSync(operation.absolutePath)) {
              fs.unlinkSync(operation.absolutePath);
            }
            break;
          }
          case 'update': {
            const finalPath = operation.moveToAbsolutePath ?? operation.absolutePath;
            const fileState = state.get(finalPath);
            if (!fileState?.exists) {
              throw new Error(`Patch update lost file state for ${finalPath}`);
            }
            ensureParentDirectoryExists(finalPath);
            fs.writeFileSync(finalPath, fileState.content, 'utf8');
            if (
              operation.moveToAbsolutePath &&
              operation.moveToAbsolutePath !== operation.absolutePath &&
              fs.existsSync(operation.absolutePath)
            ) {
              fs.unlinkSync(operation.absolutePath);
            }
            finalPaths.add(finalPath);
            break;
          }
        }
      }

      const backupNotes = Array.from(backupByPath.values())
        .slice(0, 6)
        .map(backupPath => `📦 Backup saved at \`${backupPath}\``);
      const moreBackups =
        backupByPath.size > backupNotes.length
          ? `\n📦 ${backupByPath.size - backupNotes.length} additional backups saved`
          : '';
      const changedFileCount = new Set(assetEvents.map(entry => entry.filePath)).size;
      const summaryText = `✅ Applied patch with ${parsed.length} operation${parsed.length === 1 ? '' : 's'} across ${changedFileCount} file${changedFileCount === 1 ? '' : 's'}.`;
      const detailText = operationSummaries.map(line => `- ${line}`).join('\n');

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: [summaryText, detailText, ...backupNotes, moreBackups]
              .filter(Boolean)
              .join('\n\n'),
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId,
          filePath: primaryChangedPath,
          action: 'file_patch',
          assetEvent: assetEvents[0]?.assetEvent,
          assetEvents,
          patchPreview,
          patchSizeBytes,
          patchLineCount,
          changedFileCount,
          operationCount: parsed.length,
          backupPaths: Object.fromEntries(backupByPath.entries()),
        },
      };

      if (args.open_in_ide && primaryChangedPath && finalPaths.has(primaryChangedPath)) {
        const ideResult = await FileEditorUIService.openInEditor({
          filePath: primaryChangedPath,
          line: 1,
        });
        if (ideResult.success && ideResult.ide) {
          (result._meta as any).openedInIDE = ideResult.ide;
        }
      }

      console.log(`✅ [FilePatchTool:${executionId}] Applied patch to ${changedFileCount} files`);
      return result;
    } catch (error: any) {
      console.error(`❌ [FilePatchTool:${executionId}] Failed`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Failed to apply patch: ${error?.message ?? String(error)}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'file_patch',
          error: error?.message ?? String(error),
        },
      };
    }
  }

  getToolPreview(
    terminalService: TerminalService,
    args: any,
    _sessionId?: string
  ): { previewDiff: string } | null {
    try {
      if (typeof args?.patch !== 'string' || !args.patch.trim()) {
        return null;
      }

      const parsed = this.parsePatch(args.patch);
      const resolved = parsed.map(operation =>
        this.resolveOperationPaths(operation, terminalService, args.windowId)
      );
      const state = new Map<string, VirtualFileState>();
      resolved.forEach(operation => {
        this.applyOperation(state, operation);
      });
      return { previewDiff: this.buildPatchPreview(parsed) };
    } catch (error) {
      console.warn('[FilePatchTool] Failed to compute preview diff:', error);
      return null;
    }
  }

  private parsePatch(rawPatch: string): PatchOperation[] {
    const patch = rawPatch.replace(/\r\n/g, '\n');
    const lines = patch.endsWith('\n') ? patch.slice(0, -1).split('\n') : patch.split('\n');
    if (lines[0] !== BEGIN_PATCH) {
      throw new Error(`Patch must start with "${BEGIN_PATCH}".`);
    }
    if (lines[lines.length - 1] !== END_PATCH) {
      throw new Error(`Patch must end with "${END_PATCH}".`);
    }

    const operations: PatchOperation[] = [];
    let index = 1;

    while (index < lines.length - 1) {
      if (!lines[index]) {
        index += 1;
        continue;
      }

      const blockStart = index;
      const line = lines[index];

      if (line.startsWith(ADD_FILE_PREFIX)) {
        const filePath = this.parseHeaderPath(line, ADD_FILE_PREFIX);
        index += 1;
        const contentLines: string[] = [];
        while (index < lines.length - 1 && !this.isPatchHeader(lines[index])) {
          const contentLine = lines[index];
          if (!contentLine.startsWith('+')) {
            throw new Error(`Add File entries only support "+" lines. Got: ${contentLine}`);
          }
          contentLines.push(contentLine.slice(1));
          index += 1;
        }
        if (contentLines.length === 0) {
          throw new Error(`Add File patch for ${filePath} must include at least one line.`);
        }
        operations.push({
          type: 'add',
          filePath,
          content: contentLines.join('\n'),
          blockText: lines.slice(blockStart, index).join('\n'),
        });
        continue;
      }

      if (line.startsWith(DELETE_FILE_PREFIX)) {
        operations.push({
          type: 'delete',
          filePath: this.parseHeaderPath(line, DELETE_FILE_PREFIX),
          blockText: line,
        });
        index += 1;
        continue;
      }

      if (line.startsWith(UPDATE_FILE_PREFIX)) {
        const filePath = this.parseHeaderPath(line, UPDATE_FILE_PREFIX);
        index += 1;
        let moveTo: string | undefined;
        if (index < lines.length - 1 && lines[index].startsWith(MOVE_TO_PREFIX)) {
          moveTo = this.parseHeaderPath(lines[index], MOVE_TO_PREFIX);
          index += 1;
        }

        const hunks: PatchHunk[] = [];
        while (index < lines.length - 1 && !this.isPatchHeader(lines[index])) {
          const hunkHeader = lines[index];
          if (!hunkHeader.startsWith('@@')) {
            throw new Error(
              `Expected hunk header after Update File ${filePath}, got: ${hunkHeader}`
            );
          }
          index += 1;
          const hunkLines: PatchLine[] = [];
          while (
            index < lines.length - 1 &&
            !lines[index].startsWith('@@') &&
            !this.isPatchHeader(lines[index])
          ) {
            const hunkLine = lines[index];
            if (hunkLine === END_OF_FILE_SENTINEL) {
              index += 1;
              continue;
            }
            const kind = hunkLine.charAt(0) as PatchLineKind;
            if (kind !== ' ' && kind !== '+' && kind !== '-') {
              throw new Error(`Invalid patch line "${hunkLine}" in ${filePath}`);
            }
            hunkLines.push({ kind, text: hunkLine.slice(1) });
            index += 1;
          }
          if (hunkLines.length === 0) {
            throw new Error(`Patch hunk ${hunkHeader} in ${filePath} is empty.`);
          }
          hunks.push({ header: hunkHeader, lines: hunkLines });
        }

        if (hunks.length === 0 && !moveTo) {
          throw new Error(`Update File patch for ${filePath} must include at least one hunk.`);
        }

        operations.push({
          type: 'update',
          filePath,
          moveTo,
          hunks,
          blockText: lines.slice(blockStart, index).join('\n'),
        });
        continue;
      }

      throw new Error(`Unsupported patch header: ${line}`);
    }

    if (operations.length === 0) {
      throw new Error('Patch does not contain any operations.');
    }

    return operations;
  }

  private buildPatchPreview(operations: PatchOperation[]): string {
    const lines = operations.map(operation => {
      if (operation.type === 'add') {
        const addedLines = operation.content.split('\n').length;
        return `+ add ${operation.filePath} (${addedLines} line${addedLines === 1 ? '' : 's'})`;
      }
      if (operation.type === 'delete') {
        return `- delete ${operation.filePath}`;
      }
      const additions = operation.hunks.reduce(
        (count, hunk) => count + hunk.lines.filter(line => line.kind === '+').length,
        0
      );
      const deletions = operation.hunks.reduce(
        (count, hunk) => count + hunk.lines.filter(line => line.kind === '-').length,
        0
      );
      const target = operation.moveTo
        ? `${operation.filePath} -> ${operation.moveTo}`
        : operation.filePath;
      return `~ update ${target} (${operation.hunks.length} hunk${operation.hunks.length === 1 ? '' : 's'}, +${additions}/-${deletions})`;
    });
    return ['Patch operations:', ...lines].join('\n');
  }

  private resolveOperationPaths(
    operation: PatchOperation,
    terminalService: TerminalService,
    windowId?: string,
    fallbackWorkingDirectory?: string
  ) {
    const resolveFilePath = (filePath: string) => {
      const normalizedPath = normalizeInputPath(filePath);
      if (!normalizedPath) {
        throw new Error('Patch file path cannot be empty after normalization.');
      }
      return resolveAbsoluteFilePath(
        normalizedPath,
        terminalService,
        windowId,
        fallbackWorkingDirectory
      );
    };

    if (operation.type === 'add') {
      const absolutePath = resolveFilePath(operation.filePath);
      assertPathAllowedForWrite(terminalService, windowId, absolutePath);
      return {
        ...operation,
        absolutePath,
        primaryPath: absolutePath,
      };
    }

    if (operation.type === 'delete') {
      const absolutePath = resolveFilePath(operation.filePath);
      assertPathAllowedForRead(terminalService, windowId, absolutePath);
      assertPathAllowedForWrite(terminalService, windowId, absolutePath);
      return {
        ...operation,
        absolutePath,
        primaryPath: absolutePath,
      };
    }

    const absolutePath = resolveFilePath(operation.filePath);
    assertPathAllowedForRead(terminalService, windowId, absolutePath);
    assertPathAllowedForWrite(terminalService, windowId, absolutePath);

    const moveToAbsolutePath =
      operation.moveTo && operation.moveTo.trim() ? resolveFilePath(operation.moveTo) : undefined;

    if (moveToAbsolutePath) {
      assertPathAllowedForWrite(terminalService, windowId, moveToAbsolutePath);
    }

    return {
      ...operation,
      absolutePath,
      moveToAbsolutePath,
      primaryPath: moveToAbsolutePath ?? absolutePath,
    };
  }

  private applyOperation(
    state: Map<string, VirtualFileState>,
    operation:
      | (AddFileOperation & { absolutePath: string; primaryPath: string })
      | (DeleteFileOperation & { absolutePath: string; primaryPath: string })
      | (UpdateFileOperation & {
          absolutePath: string;
          moveToAbsolutePath?: string;
          primaryPath: string;
        })
  ): {
    summary: string;
    assetEntry: PatchAssetEntry;
    backupSourcePath?: string;
  } {
    const readState = (absolutePath: string): VirtualFileState => {
      const cached = state.get(absolutePath);
      if (cached) {
        return cached;
      }
      if (!fs.existsSync(absolutePath)) {
        const missingState: VirtualFileState = {
          exists: false,
          content: '',
          existedOnDisk: false,
          newlineKind: '\n',
        };
        state.set(absolutePath, missingState);
        return missingState;
      }
      const stats = fs.statSync(absolutePath);
      if (stats.isDirectory()) {
        throw new Error(`Patch cannot modify a directory: ${absolutePath}`);
      }
      const content = fs.readFileSync(absolutePath, 'utf8');
      const fileState: VirtualFileState = {
        exists: true,
        content,
        existedOnDisk: true,
        newlineKind: content.includes('\r\n') ? '\r\n' : '\n',
      };
      state.set(absolutePath, fileState);
      return fileState;
    };

    if (operation.type === 'add') {
      const eventId = `patch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const existing = readState(operation.absolutePath);
      if (existing.exists) {
        throw new Error(`Cannot add file that already exists: ${operation.absolutePath}`);
      }
      const nextState: VirtualFileState = {
        exists: true,
        content: operation.content,
        existedOnDisk: false,
        newlineKind: '\n',
      };
      state.set(operation.absolutePath, nextState);
      const contentPreview = createBoundedMutationPreview(operation.content);
      const diffPreview = createBoundedMutationPreview(operation.blockText);
      return {
        summary: `Added \`${operation.absolutePath}\``,
        assetEntry: {
          filePath: operation.absolutePath,
          assetEvent: createTextAssetEventMetadata({
            filePath: operation.absolutePath,
            message: `Added file ${path.basename(operation.absolutePath)}`,
            content: contentPreview.content,
            format: inferTextFormatFromPath(operation.absolutePath),
            metadata: {
              operation: 'file_patch',
              patchOperation: 'add',
              eventId,
              diffText: diffPreview.content,
              diffFormat: 'patch',
              contentIsPartial: contentPreview.isPartial,
              contentTotalBytes: contentPreview.totalBytes,
              contentReturnedBytes: contentPreview.returnedBytes,
              diffIsPartial: diffPreview.isPartial,
              diffTotalBytes: diffPreview.totalBytes,
              diffReturnedBytes: diffPreview.returnedBytes,
            },
          }),
        },
      };
    }

    if (operation.type === 'delete') {
      const eventId = `patch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const current = readState(operation.absolutePath);
      if (!current.exists) {
        throw new Error(`Cannot delete missing file: ${operation.absolutePath}`);
      }
      const diffPreview = createBoundedMutationPreview(operation.blockText);
      state.set(operation.absolutePath, { ...current, exists: false, content: '' });
      return {
        summary: `Deleted \`${operation.absolutePath}\``,
        backupSourcePath: current.existedOnDisk ? operation.absolutePath : undefined,
        assetEntry: {
          filePath: operation.absolutePath,
          assetEvent: createTextAssetEventMetadata({
            filePath: operation.absolutePath,
            message: `Deleted file ${path.basename(operation.absolutePath)}`,
            content: '',
            format: inferTextFormatFromPath(operation.absolutePath),
            metadata: {
              operation: 'file_patch',
              patchOperation: 'delete',
              eventId,
              diffText: diffPreview.content,
              diffFormat: 'patch',
              beforeSha256: textSha256(current.content),
              diffIsPartial: diffPreview.isPartial,
              diffTotalBytes: diffPreview.totalBytes,
              diffReturnedBytes: diffPreview.returnedBytes,
            },
          }),
        },
      };
    }

    const current = readState(operation.absolutePath);
    const eventId = `patch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (!current.exists) {
      throw new Error(`Cannot update missing file: ${operation.absolutePath}`);
    }
    const updatedContent = this.applyHunks(
      current.content,
      operation.hunks,
      operation.absolutePath
    );
    const contentPreview = createBoundedMutationPreview(updatedContent);
    const diffPreview = createBoundedMutationPreview(operation.blockText);
    const targetPath = operation.moveToAbsolutePath ?? operation.absolutePath;
    if (operation.moveToAbsolutePath && operation.moveToAbsolutePath !== operation.absolutePath) {
      const targetState = readState(operation.moveToAbsolutePath);
      if (targetState.exists) {
        throw new Error(
          `Cannot move patch output onto existing file: ${operation.moveToAbsolutePath}`
        );
      }
      state.set(operation.absolutePath, { ...current, exists: false, content: '' });
      state.set(operation.moveToAbsolutePath, {
        exists: true,
        content: updatedContent,
        existedOnDisk: false,
        newlineKind: current.newlineKind,
      });
    } else {
      state.set(operation.absolutePath, {
        ...current,
        exists: true,
        content: updatedContent,
      });
    }

    const verb =
      operation.moveToAbsolutePath && operation.moveToAbsolutePath !== operation.absolutePath
        ? `Updated and moved \`${operation.absolutePath}\` -> \`${operation.moveToAbsolutePath}\``
        : `Updated \`${operation.absolutePath}\``;
    return {
      summary: verb,
      backupSourcePath: current.existedOnDisk ? operation.absolutePath : undefined,
      assetEntry: {
        filePath: targetPath,
        assetEvent: createTextAssetEventMetadata({
          filePath: targetPath,
          message:
            operation.moveToAbsolutePath && operation.moveToAbsolutePath !== operation.absolutePath
              ? `Moved file to ${path.basename(targetPath)}`
              : `Patched file ${path.basename(targetPath)}`,
          content: contentPreview.content,
          format: inferTextFormatFromPath(targetPath),
          metadata: {
            operation: 'file_patch',
            patchOperation:
              operation.moveToAbsolutePath &&
              operation.moveToAbsolutePath !== operation.absolutePath
                ? 'move'
                : 'update',
            eventId,
            diffText: diffPreview.content,
            diffFormat: 'patch',
            beforeSha256: textSha256(current.content),
            afterSha256: textSha256(updatedContent),
            contentIsPartial: contentPreview.isPartial,
            contentTotalBytes: contentPreview.totalBytes,
            contentReturnedBytes: contentPreview.returnedBytes,
            diffIsPartial: diffPreview.isPartial,
            diffTotalBytes: diffPreview.totalBytes,
            diffReturnedBytes: diffPreview.returnedBytes,
            sourcePath:
              operation.moveToAbsolutePath &&
              operation.moveToAbsolutePath !== operation.absolutePath
                ? operation.absolutePath
                : undefined,
          },
        }),
      },
    };
  }

  private applyHunks(originalRaw: string, hunks: PatchHunk[], filePath: string): string {
    if (hunks.length === 0) {
      return originalRaw;
    }

    const newlineKind: '\n' | '\r\n' = originalRaw.includes('\r\n') ? '\r\n' : '\n';
    const normalizedOriginal = originalRaw.replace(/\r\n/g, '\n');
    const endedWithNewline = normalizedOriginal.endsWith('\n');
    const contentBody = endedWithNewline ? normalizedOriginal.slice(0, -1) : normalizedOriginal;
    const lines = contentBody.length === 0 ? [] : contentBody.split('\n');

    let cursor = 0;

    for (const hunk of hunks) {
      const expectedLines = hunk.lines.filter(line => line.kind !== '+').map(line => line.text);
      const replacementLines = hunk.lines.filter(line => line.kind !== '-').map(line => line.text);
      if (expectedLines.length === 0) {
        throw new Error(
          `Patch hunk ${hunk.header} in ${filePath} has no anchor/context lines to match.`
        );
      }

      let matchIndex = this.findSubsequence(lines, expectedLines, cursor);
      if (matchIndex === -1 && cursor > 0) {
        matchIndex = this.findSubsequence(lines, expectedLines, 0);
      }
      if (matchIndex === -1) {
        throw new Error(
          `Patch hunk ${hunk.header} did not match the current contents of ${filePath}.`
        );
      }

      lines.splice(matchIndex, expectedLines.length, ...replacementLines);
      cursor = matchIndex + replacementLines.length;
    }

    let updatedNormalized = lines.join('\n');
    if (endedWithNewline && updatedNormalized.length > 0) {
      updatedNormalized += '\n';
    }
    return newlineKind === '\n' ? updatedNormalized : updatedNormalized.replace(/\n/g, newlineKind);
  }

  private findSubsequence(haystack: string[], needle: string[], startIndex: number): number {
    if (needle.length === 0) {
      return -1;
    }
    for (let index = startIndex; index <= haystack.length - needle.length; index += 1) {
      let matched = true;
      for (let offset = 0; offset < needle.length; offset += 1) {
        if (haystack[index + offset] !== needle[offset]) {
          matched = false;
          break;
        }
      }
      if (matched) {
        return index;
      }
    }
    return -1;
  }

  private isPatchHeader(line: string): boolean {
    return (
      line === END_PATCH ||
      line.startsWith(ADD_FILE_PREFIX) ||
      line.startsWith(DELETE_FILE_PREFIX) ||
      line.startsWith(UPDATE_FILE_PREFIX)
    );
  }

  private parseHeaderPath(line: string, prefix: string): string {
    const value = line.slice(prefix.length).trim();
    if (!value) {
      throw new Error(`Missing file path in patch header: ${line}`);
    }
    return value;
  }
}
