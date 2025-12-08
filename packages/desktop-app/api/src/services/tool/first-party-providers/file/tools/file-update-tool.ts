import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../../terminal/terminal-history-service';
import {
    buildSessionPath,
    createTextAssetEventMetadata,
    ensureTerminalSessionForFileOps,
    inferTextFormatFromPath,
    normalizeInputPath,
    resolveAbsoluteFilePath,
} from '../file-tool-service';

type FileUpdateMode = 'replace' | 'delete' | 'insert_after';

interface FileUpdateArgs {
  file_path: string;
  content?: string;
  line_numbers?: number[];
  start_line?: number;
  end_line?: number;
  windowId?: string;
  mode?: FileUpdateMode;
}

export class FileUpdateTool {
  get name(): string {
    return 'p1_file_update';
  }

  get id(): string {
    return 'p1_file_update';
  }

  get displayName(): string {
    return 'Update File';
  }

  get description(): string {
    return `Update, delete, or insert lines inside an existing file.

Usage:
- Provide \`file_path\` (absolute or relative to the terminal working directory).
- Identify the target span with either \`start_line\`/\`end_line\` or \`line_numbers: [start, end]\` (1-indexed, inclusive).
- **If no line numbers are specified, the entire file will be replaced** with the provided \`content\`.
- Control behavior via optional \`mode\`:
  - Omit or set to \`"replace"\` to overwrite the range (or entire file) with \`content\`.
  - Use \`"delete"\` to remove the selected range without providing \`content\`.
  - Use \`"insert_after"\` to insert \`content\` immediately after the selected range.
- The tool rewrites only the affected block and returns a unified diff for quick review.`;
  }

  get shortDescription(): string {
    return 'Update, delete, or insert lines in a file and show a diff';
  }

  get categories(): string[] {
    return ['File', 'File System', 'Edit'];
  }

  get providerId(): string {
    return 'file';
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        file_path: {
          type: 'string',
          description: 'Absolute or relative path to the file to update.',
        },
        content: {
          type: 'string',
          description:
            'Text to apply to the selected range. Required for "replace" and "insert_after" modes; optional for "delete".',
        },
        mode: {
          type: 'string',
          description:
            'How to apply content to the selected range: "replace" (default), "delete", or "insert_after".',
          enum: ['replace', 'delete', 'insert_after'],
        },
        line_numbers: {
          type: 'array',
          description:
            'Two-element array: [startLine, endLine]. If a single value is provided, endLine defaults to startLine.',
          items: {
            type: 'number',
          },
          minItems: 1,
          maxItems: 2,
        },
        start_line: {
          type: 'number',
          description:
            '1-indexed start line. Use along with end_line when you prefer named fields.',
        },
        end_line: {
          type: 'number',
          description: '1-indexed end line (inclusive). Defaults to start_line when omitted.',
        },
        windowId: {
          type: 'string',
          description:
            'Optional terminal session ID for resolving relative paths. Defaults to the latest active terminal.',
        },
      },
      required: ['file_path'],
    };
  }

  private validateArgs(args: any): asserts args is FileUpdateArgs {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.file_path !== 'string' || !args.file_path.trim()) {
      throw new Error('file_path is required and must be a non-empty string.');
    }

    const mode: FileUpdateMode =
      args.mode === 'delete' || args.mode === 'insert_after' || args.mode === 'replace'
        ? args.mode
        : 'replace';

    if (args.mode && mode !== args.mode) {
      throw new Error('mode must be one of "replace", "delete", or "insert_after" when provided.');
    }

    if (mode !== 'delete' && typeof args.content !== 'string') {
      throw new Error('content is required and must be a string unless mode is "delete".');
    }

    if (mode === 'delete' && args.content !== undefined && typeof args.content !== 'string') {
      throw new Error('content must be a string when provided.');
    }

    if (args.line_numbers && !Array.isArray(args.line_numbers)) {
      throw new Error('line_numbers must be an array when provided.');
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const executionId = `update-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    console.log(`📝 [FileUpdateTool:${executionId}] Starting update for ${args?.file_path}`);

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

      const normalizedPath = normalizeInputPath(args.file_path);
      if (!normalizedPath) {
        throw new Error('file_path cannot be empty after normalization.');
      }

      const absolutePath = resolveAbsoluteFilePath(normalizedPath, terminalService, windowId);
      if (!fs.existsSync(absolutePath)) {
        throw new Error(`Cannot update missing file: ${absolutePath}`);
      }

      const stats = fs.statSync(absolutePath);
      if (stats.isDirectory()) {
        throw new Error(`Cannot update a directory: ${absolutePath}`);
      }

      const originalRaw = fs.readFileSync(absolutePath, 'utf8');
      const newlineKind = originalRaw.includes('\r\n') ? '\r\n' : '\n';
      const normalizedOriginal = originalRaw.replace(/\r\n/g, '\n');
      const originalLines = normalizedOriginal.length === 0 ? [] : normalizedOriginal.split('\n');
      const totalLines = originalLines.length || (normalizedOriginal.length === 0 ? 0 : 1);

      const { startLine, endLine } = this.resolveLineRange(args, totalLines);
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
      let removedForDiff: string[];
      let addedForDiff: string[];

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

      let updatedNormalized = updatedLines.join('\n');
      const originalEndedWithNewline = normalizedOriginal.endsWith('\n');
      if (
        originalEndedWithNewline &&
        !updatedNormalized.endsWith('\n') &&
        updatedNormalized.length > 0
      ) {
        updatedNormalized += '\n';
      }

      const finalOutput =
        newlineKind === '\n' ? updatedNormalized : updatedNormalized.replace(/\n/g, newlineKind);

      fs.writeFileSync(absolutePath, finalOutput, 'utf8');

      const bytesBefore = Buffer.byteLength(originalRaw, 'utf8');
      const bytesAfter = Buffer.byteLength(finalOutput, 'utf8');
      const diff = this.buildUnifiedDiff(
        absolutePath,
        mode === 'insert_after' ? endLine + 1 : startLine,
        removedForDiff,
        addedForDiff
      );
      const fence = 'diff';

      const baseSummaryPath = `\`${absolutePath}\``;
      let summary: string;
      if (mode === 'delete') {
        summary = `Deleted lines ${startLine}-${endLine} in ${baseSummaryPath}`;
      } else if (mode === 'insert_after') {
        const insertedCount = addedForDiff.length;
        const linesLabel = insertedCount === 1 ? 'line' : 'lines';
        summary = `Inserted ${insertedCount} ${linesLabel} after line ${endLine} in ${baseSummaryPath}`;
      } else {
        summary = `Updated lines ${startLine}-${endLine} in ${baseSummaryPath}`;
      }

      const formatHint = inferTextFormatFromPath(absolutePath);
      const changeId = `update-${Date.now()}`;

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `✅ ${summary}\n\nUse the \`p1_file_view\` tool to see the updated file contents. Full content is available in the file stream.`,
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
          assetEvent: createTextAssetEventMetadata({
            filePath: absolutePath,
            message: summary,
            content: finalOutput, // Full updated content goes to stream
            format: formatHint,
            metadata: {
              operation: 'file_update',
              mode,
              lineStart: startLine,
              lineEnd: endLine,
              originalLineCount: replaced.length,
              replacementLineCount: replacementLines.length,
              bytesBefore,
              bytesAfter,
              beforeSnapshot: originalRaw,
              diffText: diff,
              diffFormat: fence,
              eventId: changeId,
            },
          }),
        },
      };

      console.log(`✅ [FileUpdateTool:${executionId}] ${summary.replace(/`/g, '')}`);

      // Flush terminal session backlog to ensure persistence after file update
      const session = terminalService.getSession(windowId);
      if (session) {
        await terminalService.flushSessionBacklog(session);
      }

      return augmentResultWithTerminalHistory(result, sessionId, windowId, context?.agentId, {
        includeInstructions: false,
        metadataMode: 'minimal',
      });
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
      if (!args?.file_path) {
        return null;
      }

      const mode = args.mode === 'delete' || args.mode === 'insert_after' ? args.mode : 'replace';
      // Content is required for replace and insert_after modes, but not for delete
      if (mode !== 'delete' && !args?.content) {
        return null;
      }

      const normalizedPath = normalizeInputPath(args.file_path);
      if (!normalizedPath) return null;

      // Build session path as fallback for relative path resolution
      const sessionPath = sessionId ? buildSessionPath('root-agent', sessionId) : undefined;
      const absolutePath = resolveAbsoluteFilePath(normalizedPath, terminalService, args.windowId, sessionPath);
      if (!fs.existsSync(absolutePath)) return null;

      const stats = fs.statSync(absolutePath);
      if (stats.isDirectory()) return null;

      const originalRaw = fs.readFileSync(absolutePath, 'utf8');
      const normalizedOriginal = originalRaw.replace(/\r\n/g, '\n');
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
      const replacementLines = replacementNormalized.length === 0 ? [] : replacementNormalized.split('\n');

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

      const previewDiff = this.buildUnifiedDiff(
        absolutePath,
        mode === 'insert_after' ? endLine + 1 : startLine,
        removedForDiff,
        addedForDiff
      );

      return { previewDiff };
    } catch (error) {
      console.warn('[FileUpdateTool] Failed to compute preview diff:', error);
      return null;
    }
  }
}
