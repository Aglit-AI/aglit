import { getCodexNativeIoService } from '../../../../provider/codex-native-io-service';
import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  buildSessionPath,
  createTextAssetEventMetadata,
  ensureTerminalSessionForFileOps,
  normalizeInputPath,
  resolveAbsoluteFilePath,
  assertPathAllowedForRead,
  assertPathAllowedForWrite,
  createSessionFileBackup,
} from '../file-tool-service';
import { FileEditorUIService } from '../file-editor-ui-service';
import {
  assertExpectedCurrentText,
  assertWrittenTextMatches,
  createBoundedMutationPreview,
  isDestructiveTextReduction,
  textSha256,
} from '../file-mutation-safety';

type FileUpdateMode = 'replace' | 'delete' | 'insert_after';

interface FileUpdateArgs {
  file_path?: string;
  path?: string;
  content?: string;
  old_string?: string;
  oldString?: string;
  new_string?: string;
  newString?: string;
  replace_all?: boolean;
  replaceAll?: boolean;
  expected_replacements?: number;
  expectedReplacements?: number;
  line_numbers?: number[];
  start_line?: number;
  end_line?: number;
  windowId?: string;
  mode?: FileUpdateMode;
  open_in_ide?: boolean;
  allow_full_file_replacement?: boolean;
  allowFullFileReplacement?: boolean;
  allow_destructive_change?: boolean;
  allowDestructiveChange?: boolean;
  expected_current_sha256?: string;
  expectedCurrentSha256?: string;
  expected_current_line_count?: number;
  expectedCurrentLineCount?: number;
}

export class FileUpdateTool {
  get name(): string {
    return 'p1_file_update';
  }

  get id(): string {
    return 'p1_file_update';
  }

  private validateArgs(args: any): asserts args is FileUpdateArgs {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    const filePath = typeof args.file_path === 'string' ? args.file_path : args.path;
    if (typeof filePath !== 'string' || !filePath.trim()) {
      throw new Error('file_path (or path) is required and must be a non-empty string.');
    }

    const mode: FileUpdateMode =
      args.mode === 'delete' || args.mode === 'insert_after' || args.mode === 'replace'
        ? args.mode
        : 'replace';

    if (args.mode && mode !== args.mode) {
      throw new Error('mode must be one of "replace", "delete", or "insert_after" when provided.');
    }

    const oldStringCandidate =
      typeof args.old_string === 'string'
        ? args.old_string
        : typeof args.oldString === 'string'
          ? args.oldString
          : undefined;

    const usesStringReplace = typeof oldStringCandidate === 'string';
    if (usesStringReplace && mode !== 'replace') {
      throw new Error('old_string/new_string replacement only supports mode="replace".');
    }

    if (usesStringReplace) {
      if (args.new_string !== undefined && typeof args.new_string !== 'string') {
        throw new Error('new_string must be a string when provided.');
      }
      if (args.newString !== undefined && typeof args.newString !== 'string') {
        throw new Error('newString must be a string when provided.');
      }
      if (args.replace_all !== undefined && typeof args.replace_all !== 'boolean') {
        throw new Error('replace_all must be a boolean when provided.');
      }
      if (args.replaceAll !== undefined && typeof args.replaceAll !== 'boolean') {
        throw new Error('replaceAll must be a boolean when provided.');
      }
      if (args.expected_replacements !== undefined) {
        if (
          typeof args.expected_replacements !== 'number' ||
          !Number.isFinite(args.expected_replacements) ||
          args.expected_replacements < 1
        ) {
          throw new Error('expected_replacements must be a positive number when provided.');
        }
      }
      if (args.expectedReplacements !== undefined) {
        if (
          typeof args.expectedReplacements !== 'number' ||
          !Number.isFinite(args.expectedReplacements) ||
          args.expectedReplacements < 1
        ) {
          throw new Error('expectedReplacements must be a positive number when provided.');
        }
      }
    }

    if (!usesStringReplace && mode !== 'delete' && typeof args.content !== 'string') {
      throw new Error('content is required and must be a string unless mode is "delete".');
    }

    if (mode === 'delete' && args.content !== undefined && typeof args.content !== 'string') {
      throw new Error('content must be a string when provided.');
    }

    if (args.line_numbers && !Array.isArray(args.line_numbers)) {
      throw new Error('line_numbers must be an array when provided.');
    }
    if (args.open_in_ide !== undefined && typeof args.open_in_ide !== 'boolean') {
      throw new Error('open_in_ide must be a boolean when provided.');
    }
    for (const key of [
      'allow_full_file_replacement',
      'allowFullFileReplacement',
      'allow_destructive_change',
      'allowDestructiveChange',
    ]) {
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
    const executionId = `update-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    console.log(
      `📝 [FileUpdateTool:${executionId}] Starting update for ${args?.file_path ?? args?.path}`
    );

    try {
      this.validateArgs(args);

      const mode: FileUpdateMode =
        args.mode === 'delete' || args.mode === 'insert_after' || args.mode === 'replace'
          ? args.mode
          : 'replace';

      const { sessionId, windowId } = await ensureTerminalSessionForFileOps(
        terminalService,
        context,
        args.windowId
      );

      const inputPath = typeof args.file_path === 'string' ? args.file_path : args.path;
      if (typeof inputPath !== 'string') {
        throw new Error('file_path (or path) is required and must be a non-empty string.');
      }
      const normalizedPath = normalizeInputPath(inputPath);
      if (!normalizedPath) {
        throw new Error('file_path (or path) cannot be empty after normalization.');
      }

      const absolutePath = resolveAbsoluteFilePath(normalizedPath, terminalService, windowId);
      if (!fs.existsSync(absolutePath)) {
        throw new Error(`Cannot update missing file: ${absolutePath}`);
      }
      assertPathAllowedForRead(terminalService, windowId, absolutePath);
      assertPathAllowedForWrite(terminalService, windowId, absolutePath);

      const stats = fs.statSync(absolutePath);
      if (stats.isDirectory()) {
        throw new Error(`Cannot update a directory: ${absolutePath}`);
      }

      const originalRaw = (await getCodexNativeIoService().readFile(absolutePath)).toString('utf8');
      const newlineKind = originalRaw.includes('\r\n') ? '\r\n' : '\n';
      const normalizedOriginal = originalRaw.replace(/\r\n/g, '\n');
      let updatedNormalized = normalizedOriginal;
      let startLine = 1;
      let endLine = 1;
      let removedForDiff: string[] = [];
      let addedForDiff: string[] = [];
      let summary: string;
      let originalLineCountForMeta = 0;
      let replacementLineCountForMeta = 0;
      let replacementMode: 'line_range' | 'string_match' = 'line_range';
      let replacementMatchCount: number | undefined;

      const stringReplace = this.resolveStringReplaceArgs(args);
      const hasExplicitLineSelector =
        (Array.isArray(args.line_numbers) && args.line_numbers.length > 0) ||
        typeof args.start_line === 'number' ||
        typeof args.end_line === 'number';
      const isFullFileReplacement = !stringReplace && !hasExplicitLineSelector;
      if (isFullFileReplacement) {
        if (
          mode !== 'replace' ||
          !this.resolveBooleanAlias(args, 'allow_full_file_replacement', 'allowFullFileReplacement')
        ) {
          throw new Error(
            'Refusing selector-free update because it replaces the complete file. Use old_string/new_string or an explicit line range. For an intentional full replacement, pass allow_full_file_replacement=true with expected_current_sha256 and expected_current_line_count.'
          );
        }
        assertExpectedCurrentText({
          currentContent: originalRaw,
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
          operation: 'Full-file update',
        });
      }
      if (stringReplace) {
        replacementMode = 'string_match';

        const matchCount = this.countOccurrences(normalizedOriginal, stringReplace.oldString);
        replacementMatchCount = matchCount;
        if (matchCount === 0) {
          throw new Error(
            'old_string was not found in the file. Use p1_file action="search" first to confirm the exact text.'
          );
        }

        if (
          typeof stringReplace.expectedReplacements === 'number' &&
          matchCount !== stringReplace.expectedReplacements
        ) {
          throw new Error(
            `old_string matched ${matchCount} occurrence(s), expected ${stringReplace.expectedReplacements}.`
          );
        }

        if (!stringReplace.replaceAll && matchCount !== 1) {
          throw new Error(
            `old_string matched ${matchCount} occurrence(s). Set replace_all=true or provide a more specific old_string.`
          );
        }

        const firstMatchIndex = normalizedOriginal.indexOf(stringReplace.oldString);
        startLine = this.lineNumberForIndex(normalizedOriginal, firstMatchIndex);
        endLine = startLine + this.splitLines(stringReplace.oldString).length - 1;
        removedForDiff = this.splitLines(stringReplace.oldString);
        addedForDiff = this.splitLines(stringReplace.newString);
        originalLineCountForMeta = removedForDiff.length;
        replacementLineCountForMeta = addedForDiff.length;

        updatedNormalized = stringReplace.replaceAll
          ? normalizedOriginal.split(stringReplace.oldString).join(stringReplace.newString)
          : normalizedOriginal.replace(stringReplace.oldString, stringReplace.newString);

        const baseSummaryPath = `\`${absolutePath}\``;
        summary = stringReplace.replaceAll
          ? `Replaced ${matchCount} occurrence(s) of old_string in ${baseSummaryPath}`
          : `Replaced old_string in ${baseSummaryPath}`;
      } else {
        const originalLines = normalizedOriginal.length === 0 ? [] : normalizedOriginal.split('\n');
        const totalLines = originalLines.length || (normalizedOriginal.length === 0 ? 0 : 1);

        const resolvedRange = this.resolveLineRange(args, totalLines);
        startLine = resolvedRange.startLine;
        endLine = resolvedRange.endLine;

        const startIndex = startLine - 1;
        const endIndex = endLine - 1;

        const workingLines = [...originalLines];
        if (workingLines.length === 0 && normalizedOriginal.length === 0) {
          // Allow updates on empty files by padding to requested range
          workingLines.push('');
        }
        if (startLine - 1 > workingLines.length) {
          const gap = startLine - 1 - workingLines.length;
          if (gap > 0) {
            workingLines.push(...new Array(gap).fill(''));
          }
        }
        if (endLine > workingLines.length) {
          workingLines.push(...new Array(endLine - workingLines.length).fill(''));
        }

        const before = workingLines.slice(0, startIndex);
        const replaced = workingLines.slice(startIndex, endIndex + 1);
        const after = workingLines.slice(endIndex + 1);

        let replacementLines: string[] = [];
        if (mode !== 'delete') {
          const replacementNormalized = (args.content ?? '').replace(/\r\n/g, '\n');
          replacementLines =
            replacementNormalized.length === 0 ? [] : replacementNormalized.split('\n');
        }

        let updatedLines: string[];
        if (mode === 'delete') {
          // Remove the selected range entirely
          updatedLines = [...before, ...after];
          removedForDiff = replaced;
          addedForDiff = [];
        } else if (mode === 'insert_after') {
          // Keep the selected range and insert new content after it
          updatedLines = [...before, ...replaced, ...replacementLines, ...after];
          removedForDiff = [];
          addedForDiff = replacementLines;
        } else {
          // Default: replace the range with new content
          updatedLines = [...before, ...replacementLines, ...after];
          removedForDiff = replaced;
          addedForDiff = replacementLines;
        }

        updatedNormalized = updatedLines.join('\n');
        const originalEndedWithNewline = normalizedOriginal.endsWith('\n');
        if (
          originalEndedWithNewline &&
          !updatedNormalized.endsWith('\n') &&
          updatedNormalized.length > 0
        ) {
          updatedNormalized += '\n';
        }

        const baseSummaryPath = `\`${absolutePath}\``;
        if (mode === 'delete') {
          summary = `Deleted lines ${startLine}-${endLine} in ${baseSummaryPath}`;
        } else if (mode === 'insert_after') {
          const insertedCount = addedForDiff.length;
          const linesLabel = insertedCount === 1 ? 'line' : 'lines';
          summary = `Inserted ${insertedCount} ${linesLabel} after line ${endLine} in ${baseSummaryPath}`;
        } else {
          summary = `Updated lines ${startLine}-${endLine} in ${baseSummaryPath}`;
        }
        originalLineCountForMeta = replaced.length;
        replacementLineCountForMeta = mode === 'delete' ? 0 : addedForDiff.length;
      }

      const finalOutput =
        newlineKind === '\n' ? updatedNormalized : updatedNormalized.replace(/\n/g, newlineKind);

      const destructiveReduction = isDestructiveTextReduction(originalRaw, finalOutput);
      if (destructiveReduction) {
        if (!this.resolveBooleanAlias(args, 'allow_destructive_change', 'allowDestructiveChange')) {
          throw new Error(
            'Refusing update because it would remove at least half of a non-trivial file. Use a smaller targeted patch, or pass allow_destructive_change=true with expected_current_sha256 after re-reading the complete file.'
          );
        }
        assertExpectedCurrentText({
          currentContent: originalRaw,
          expectedSha256: this.resolveAliasValue(
            args,
            'expected_current_sha256',
            'expectedCurrentSha256'
          ),
          operation: 'Destructive update',
        });
      }

      const agentId = context?.agentId ?? 'default';
      const backupPath = await createSessionFileBackup({
        sourcePath: absolutePath,
        agentId,
        sessionId,
      });
      if (!backupPath) throw new Error('Cannot preserve a backup before update.');
      try {
        await getCodexNativeIoService().writeFile(absolutePath, Buffer.from(finalOutput, 'utf8'));
        assertWrittenTextMatches((await getCodexNativeIoService().readFile(absolutePath)).toString('utf8'), finalOutput);
      } catch (error: any) {
        if (error?.indeterminate === true) throw error;
        if (backupPath) await getCodexNativeIoService().writeFile(absolutePath, await getCodexNativeIoService().readFile(backupPath));
        throw error;
      }

      const bytesBefore = Buffer.byteLength(originalRaw, 'utf8');
      const bytesAfter = Buffer.byteLength(finalOutput, 'utf8');
      const diff = this.buildUnifiedDiff(
        absolutePath,
        mode === 'insert_after' ? endLine + 1 : startLine,
        removedForDiff,
        addedForDiff
      );
      const diffPreview = createBoundedMutationPreview(diff);
      const fence = 'diff';

      const changeId = `update-${Date.now()}`;

      const backupNote = backupPath ? `\n📦 Backup saved at \`${backupPath}\`` : '';
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `✅ ${summary}${backupNote}`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId,
          filePath: absolutePath,
          action: 'file_update',
          lineStart: startLine,
          lineEnd: endLine,
          backupPath: backupPath ?? undefined,
          assetEvent: createTextAssetEventMetadata({
            filePath: absolutePath,
            message: summary,
            content: diffPreview.content,
            format: 'diff',
            metadata: {
              operation: 'file_update',
              mode,
              replacementMode,
              replacementMatchCount,
              lineStart: startLine,
              lineEnd: endLine,
              originalLineCount: originalLineCountForMeta,
              replacementLineCount: replacementLineCountForMeta,
              bytesBefore,
              bytesAfter,
              backupPath: backupPath ?? undefined,
              beforeSha256: textSha256(originalRaw),
              afterSha256: textSha256(finalOutput),
              diffText: diffPreview.content,
              diffIsPartial: diffPreview.isPartial,
              diffTotalBytes: diffPreview.totalBytes,
              diffReturnedBytes: diffPreview.returnedBytes,
              diffFormat: fence,
              eventId: changeId,
            },
          }),
        },
      };

      console.log(`✅ [FileUpdateTool:${executionId}] ${summary.replace(/`/g, '')}`);

      // Open file in IDE if requested
      if (args.open_in_ide) {
        const ideResult = await FileEditorUIService.openInEditor({
          filePath: absolutePath,
          line: startLine,
        });
        if (ideResult.success && ideResult.ide) {
          (result._meta as any).openedInIDE = ideResult.ide;
          console.log(
            `🖥️ [FileUpdateTool:${executionId}] Opened in ${ideResult.displayName} at line ${startLine}`
          );
        } else if (ideResult.error) {
          console.warn(
            `⚠️ [FileUpdateTool:${executionId}] Failed to open in IDE: ${ideResult.error}`
          );
        }
      }

      return result;
    } catch (error: any) {
      console.error(`❌ [FileUpdateTool:${executionId}] Failed`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Failed to update file: ${error?.message ?? String(error)}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'file_update',
          error: error?.message ?? String(error),
        },
      };
    }
  }

  private resolveStringReplaceArgs(args: FileUpdateArgs): {
    oldString: string;
    newString: string;
    replaceAll: boolean;
    expectedReplacements?: number;
  } | null {
    const oldString =
      typeof args.old_string === 'string'
        ? args.old_string
        : typeof args.oldString === 'string'
          ? args.oldString
          : undefined;
    if (typeof oldString !== 'string') {
      return null;
    }
    if (oldString.length === 0) {
      throw new Error('old_string must be non-empty when provided.');
    }
    if (
      typeof args.old_string === 'string' &&
      typeof args.oldString === 'string' &&
      args.old_string !== args.oldString
    ) {
      throw new Error('old_string and oldString both provided with different values.');
    }
    if (
      typeof args.new_string === 'string' &&
      typeof args.newString === 'string' &&
      args.new_string !== args.newString
    ) {
      throw new Error('new_string and newString both provided with different values.');
    }
    if (
      typeof args.replace_all === 'boolean' &&
      typeof args.replaceAll === 'boolean' &&
      args.replace_all !== args.replaceAll
    ) {
      throw new Error('replace_all and replaceAll both provided with different values.');
    }
    if (
      typeof args.expected_replacements === 'number' &&
      typeof args.expectedReplacements === 'number' &&
      Math.trunc(args.expected_replacements) !== Math.trunc(args.expectedReplacements)
    ) {
      throw new Error(
        'expected_replacements and expectedReplacements both provided with different values.'
      );
    }
    const newString =
      typeof args.new_string === 'string'
        ? args.new_string
        : typeof args.newString === 'string'
          ? args.newString
          : typeof args.content === 'string'
            ? args.content
            : '';
    const expectedReplacements =
      typeof args.expected_replacements === 'number'
        ? Math.trunc(args.expected_replacements)
        : typeof args.expectedReplacements === 'number'
          ? Math.trunc(args.expectedReplacements)
          : undefined;
    return {
      oldString,
      newString,
      replaceAll: args.replace_all === true || args.replaceAll === true,
      expectedReplacements,
    };
  }

  private resolveAliasValue(
    args: FileUpdateArgs,
    snakeCaseKey: keyof FileUpdateArgs,
    camelCaseKey: keyof FileUpdateArgs
  ): unknown {
    const snakeValue = args[snakeCaseKey];
    const camelValue = args[camelCaseKey];
    if (snakeValue !== undefined && camelValue !== undefined && snakeValue !== camelValue) {
      throw new Error(`${String(snakeCaseKey)} and ${String(camelCaseKey)} conflict.`);
    }
    return snakeValue ?? camelValue;
  }

  private resolveBooleanAlias(
    args: FileUpdateArgs,
    snakeCaseKey: keyof FileUpdateArgs,
    camelCaseKey: keyof FileUpdateArgs
  ): boolean {
    return this.resolveAliasValue(args, snakeCaseKey, camelCaseKey) === true;
  }

  private splitLines(text: string): string[] {
    if (text.length === 0) return [];
    return text.replace(/\r\n/g, '\n').split('\n');
  }

  private lineNumberForIndex(text: string, index: number): number {
    if (index <= 0) return 1;
    let line = 1;
    for (let i = 0; i < index && i < text.length; i += 1) {
      if (text[i] === '\n') {
        line += 1;
      }
    }
    return line;
  }

  private countOccurrences(source: string, needle: string): number {
    if (needle.length === 0) return 0;
    let count = 0;
    let cursor = 0;
    while (true) {
      const idx = source.indexOf(needle, cursor);
      if (idx === -1) break;
      count += 1;
      cursor = idx + needle.length;
    }
    return count;
  }

  private resolveLineRange(
    args: FileUpdateArgs,
    totalLines: number
  ): {
    startLine: number;
    endLine: number;
  } {
    let startLine: number | undefined;
    let endLine: number | undefined;

    if (Array.isArray(args.line_numbers) && args.line_numbers.length > 0) {
      startLine = Math.trunc(args.line_numbers[0]);
      if (args.line_numbers.length > 1) {
        endLine = Math.trunc(args.line_numbers[1]);
      }
    }

    if (typeof args.start_line === 'number') {
      startLine = Math.trunc(args.start_line);
    }
    if (typeof args.end_line === 'number') {
      endLine = Math.trunc(args.end_line);
    }

    // If no line numbers specified, default to entire file (1 to totalLines)
    if (startLine === undefined || Number.isNaN(startLine)) {
      startLine = 1;
      endLine = Math.max(1, totalLines);
    }
    if (startLine < 1) {
      throw new Error('line numbers must be 1-indexed and positive.');
    }

    if (endLine === undefined || Number.isNaN(endLine)) {
      endLine = startLine;
    }
    if (endLine < startLine) {
      throw new Error('end_line must be greater than or equal to start_line.');
    }
    return { startLine, endLine };
  }

  private buildUnifiedDiff(
    filePath: string,
    startLine: number,
    removed: string[],
    added: string[]
  ): string {
    const removedCount = removed.length;
    const addedCount = added.length;
    const removedHeaderCount = removedCount === 0 ? 0 : removedCount;
    const addedHeaderCount = addedCount === 0 ? 0 : addedCount;
    const header = `--- ${filePath}\n+++ ${filePath}\n@@ -${startLine},${removedHeaderCount} +${startLine},${addedHeaderCount}\n`;
    const removedLines = removed.map(line => `-${line}`);
    const addedLines = added.map(line => `+${line}`);
    const body = [...removedLines, ...addedLines].join('\n');
    return body ? `${header}${body}` : `${header}(no changes)`;
  }

  /**
   * Compute preview diff before execution for approval UI.
   */
  getToolPreview(
    terminalService: TerminalService,
    args: any,
    sessionId?: string
  ): { previewDiff: string } | null {
    try {
      const inputPath = typeof args?.file_path === 'string' ? args.file_path : args?.path;
      if (!inputPath) {
        return null;
      }

      const mode = args.mode === 'delete' || args.mode === 'insert_after' ? args.mode : 'replace';
      const stringReplace = this.resolveStringReplaceArgs(args);
      // Content is required for replace and insert_after modes, unless using old_string/new_string mode.
      if (!stringReplace && mode !== 'delete' && !args?.content) {
        return null;
      }

      const normalizedPath = normalizeInputPath(inputPath);
      if (!normalizedPath) return null;

      // Build session path as fallback for relative path resolution
      const sessionPath = sessionId ? buildSessionPath('root-agent', sessionId) : undefined;
      const absolutePath = resolveAbsoluteFilePath(
        normalizedPath,
        terminalService,
        args.windowId,
        sessionPath
      );
      if (!fs.existsSync(absolutePath)) return null;

      const stats = fs.statSync(absolutePath);
      if (stats.isDirectory()) return null;

      const originalRaw = fs.readFileSync(absolutePath, 'utf8');
      const normalizedOriginal = originalRaw.replace(/\r\n/g, '\n');
      let previewDiff: string;
      if (stringReplace) {
        const matchIndex = normalizedOriginal.indexOf(stringReplace.oldString);
        if (matchIndex === -1) return null;
        const startLine = this.lineNumberForIndex(normalizedOriginal, matchIndex);
        const removedForDiff = this.splitLines(stringReplace.oldString);
        const addedForDiff = this.splitLines(stringReplace.newString);
        previewDiff = this.buildUnifiedDiff(absolutePath, startLine, removedForDiff, addedForDiff);
      } else {
        const originalLines = normalizedOriginal.length === 0 ? [] : normalizedOriginal.split('\n');
        const totalLines = originalLines.length || 1;

        const { startLine, endLine } = this.resolveLineRange(args, totalLines);
        const startIndex = startLine - 1;
        const endIndex = endLine - 1;

        const workingLines = [...originalLines];
        if (workingLines.length === 0) workingLines.push('');
        if (endLine > workingLines.length) {
          workingLines.push(...new Array(endLine - workingLines.length).fill(''));
        }

        const replaced = workingLines.slice(startIndex, endIndex + 1);

        let removedForDiff: string[] = [];
        let addedForDiff: string[] = [];

        const replacementNormalized = (args.content ?? '').replace(/\r\n/g, '\n');
        const replacementLines =
          replacementNormalized.length === 0 ? [] : replacementNormalized.split('\n');

        if (mode === 'delete') {
          removedForDiff = replaced;
          addedForDiff = [];
        } else if (mode === 'insert_after') {
          removedForDiff = [];
          addedForDiff = replacementLines;
        } else {
          removedForDiff = replaced;
          addedForDiff = replacementLines;
        }

        previewDiff = this.buildUnifiedDiff(
          absolutePath,
          mode === 'insert_after' ? endLine + 1 : startLine,
          removedForDiff,
          addedForDiff
        );
      }

      return { previewDiff };
    } catch (error) {
      console.warn('[FileUpdateTool] Failed to compute preview diff:', error);
      return null;
    }
  }
}
