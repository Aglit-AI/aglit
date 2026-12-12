import { readNativeTextPage } from '../native-text-page';
import { getCodexNativeIoService } from '../../../../provider/codex-native-io-service';
import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'node:crypto';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { prepareImageAttachment } from '../../common/capture-analysis-helper';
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
  resolveSessionRelativeFilePath,
  statFileForView,
  ensureSessionReadLink,
} from '../file-tool-service';
import { FileEditorUIService, SupportedIDE } from '../file-editor-ui-service';

interface ViewFileArgs {
  file_path: string;
  windowId?: string;
  start_line?: number;
  end_line?: number;
  max_lines?: number;
  open_in_ide?: boolean;
}

interface PdfExtractionResult {
  text: string;
  pageCount: number;
}

const MAX_VIEW_FILE_BYTES = 100 * 1024 * 1024; // 100MB hard limit for returned file content/metadata flows
const MAX_JSON_PRETTY_PRINT_BYTES = 5 * 1024 * 1024;
const DEFAULT_TEXT_VIEW_LINES = 400;
const MAX_TEXT_VIEW_LINES = 2_000;
const MAX_TEXT_VIEW_BYTES = 2 * 1024 * 1024;
// Providers that consume MCP tool-result image blocks. An explicit view returns the
// (downscaled) pixels for audited QA instead of a path needing a second view_image call.
const PROVIDERS_SUPPORTING_TOOL_RESULT_IMAGES = new Set(['codex', 'claude', 'qwen']);
const MAX_INSPECTION_IMAGE_BYTES = 256 * 1024;
const MODEL_MIME_HINTS = ['gltf', 'stl', 'fbx', 'obj', 'usdz'];

function is3DModelMimeType(mimeType: string): boolean {
  const normalized = (mimeType || '').toLowerCase();
  return MODEL_MIME_HINTS.some(hint => normalized.includes(hint));
}

function isSketchDerivedAttachmentPath(filePath: string, mimeType: string): boolean {
  const normalizedMime = (mimeType || '').toLowerCase();
  if (!normalizedMime.startsWith('image/')) {
    return false;
  }
  const fileName = path.basename(filePath).toLowerCase();
  return fileName.includes('sketch-canvas-');
}

function tryPrettyPrintJson(content: string): string | null {
  try {
    const parsed = JSON.parse(content);
    const pretty = JSON.stringify(parsed, null, 2);
    if (typeof pretty !== 'string') {
      return null;
    }
    return content.endsWith('\n') ? `${pretty}\n` : pretty;
  } catch {
    return null;
  }
}

export class ViewFileTool {
  get name(): string {
    return 'p1_file_view';
  }

  get id(): string {
    return 'p1_file_view';
  }

  private async extractPdfText(filePath: string): Promise<PdfExtractionResult> {
    const pdfParse: (dataBuffer: Buffer) => Promise<any> = require('pdf-parse');
    const fileBuffer = await getCodexNativeIoService().readFile(filePath);
    const parsed = await pdfParse(fileBuffer);
    const extractedText =
      typeof parsed?.text === 'string' ? parsed.text.replace(/\u0000/g, '').trim() : '';

    return {
      text: extractedText,
      pageCount: typeof parsed?.numpages === 'number' ? parsed.numpages : 0,
    };
  }

  private validateArgs(args: any): asserts args is ViewFileArgs {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.file_path !== 'string' || !args.file_path.trim()) {
      throw new Error('file_path is required and must be a non-empty string.');
    }
    if (args.windowId && typeof args.windowId !== 'string') {
      throw new Error('windowId must be a string when provided.');
    }
    if (
      args.start_line !== undefined &&
      (!Number.isInteger(args.start_line) || args.start_line < 1)
    ) {
      throw new Error('start_line must be a positive integer when provided.');
    }
    if (args.end_line !== undefined && (!Number.isInteger(args.end_line) || args.end_line < 1)) {
      throw new Error('end_line must be a positive integer when provided.');
    }
    if (
      args.start_line !== undefined &&
      args.end_line !== undefined &&
      args.start_line > args.end_line
    ) {
      throw new Error('start_line must be less than or equal to end_line.');
    }
    if (args.end_line !== undefined && args.max_lines !== undefined) {
      throw new Error('Provide either end_line or max_lines, not both.');
    }
    if (
      args.max_lines !== undefined &&
      (!Number.isInteger(args.max_lines) ||
        args.max_lines < 1 ||
        args.max_lines > MAX_TEXT_VIEW_LINES)
    ) {
      throw new Error(`max_lines must be an integer between 1 and ${MAX_TEXT_VIEW_LINES}.`);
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
    const executionId = `view-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    console.log(`👁️ [ViewFileTool:${executionId}] Starting file view for ${args?.file_path}`);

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

      const defaultAbsolutePath = resolveAbsoluteFilePath(
        normalizedPath,
        terminalService,
        windowId
      );
      const sessionRelativePath = resolveSessionRelativeFilePath(normalizedPath, sessionId);
      let absolutePath = defaultAbsolutePath;
      let stats: fs.Stats;
      try {
        stats = await statFileForView(terminalService, windowId, absolutePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        if (!sessionRelativePath) throw new Error(`File not found: ${absolutePath}`);
        absolutePath = sessionRelativePath;
        stats = await statFileForView(terminalService, windowId, absolutePath);
      }

      if (stats.isDirectory()) {
        throw new Error(`Cannot view directory: ${absolutePath}. Use ls or similar tools.`);
      }

      const inspectionReceipt = async (originalBytes: Buffer, deliveredBytes: Buffer,
        contentType: string, delivery: 'inline-image' | 'text') => {
        if (!context?.id || !sessionId) return undefined;
        const after = await fs.promises.stat(absolutePath);
        if (after.size !== stats.size || after.mtimeMs !== stats.mtimeMs ||
          after.ctimeMs !== stats.ctimeMs || after.ino !== stats.ino || after.dev !== stats.dev ||
          originalBytes.length !== stats.size) throw new Error('File changed during inspection');
        return {
          version: 1 as const, toolExecutionId: context.id, sessionId,
          originalFilePath: absolutePath,
          originalSha256: createHash('sha256').update(originalBytes).digest('hex'),
          deliveredSha256: createHash('sha256').update(deliveredBytes).digest('hex'),
          contentType, delivery, inspectedAt: new Date().toISOString(),
          originalBytes: originalBytes.length, deliveredBytes: deliveredBytes.length,
        };
      };
      const readInspectionOriginal = async () => {
        // Hashing must obey the same size bound if another process grows the
        // file after the original stat; never add an unbounded receipt reread.
        if (stats.size > MAX_VIEW_FILE_BYTES) throw new Error('Inspection file exceeds byte bound');
        const fd = await fs.promises.open(absolutePath, 'r');
        try {
          const buffer = Buffer.allocUnsafe(stats.size + 1);
          let offset = 0;
          while (offset < buffer.length) {
            const { bytesRead: count } = await fd.read(buffer, offset, buffer.length - offset, offset);
            if (!count) break;
            offset += count;
          }
          if (offset !== stats.size) throw new Error('File changed during inspection');
          return buffer.subarray(0, offset);
        } finally { await fd.close(); }
      };

      let sessionReadPath: string | undefined;
      let sessionReadLinkType: string | undefined;
      const publishSessionRead = async (originalBytes?: Buffer) => {
        if (!context?.employeeId || !sessionId) return;
        try {
          const sessionRead = await ensureSessionReadLink({
            originalBytes,
            sourcePath: absolutePath,
            employeeId: context.employeeId,
            sessionId,
          });
          sessionReadPath = sessionRead.sessionReadPath;
          sessionReadLinkType = sessionRead.linkType;
        } catch (error) {
          console.warn(
            `⚠️ [ViewFileTool:${executionId}] Failed to create session read link for ${absolutePath}:`,
            error
          );
        }
      };

      // Check if binary file
      const mimeType = inferMimeTypeFromPath(absolutePath);
      const isImage = mimeType.startsWith('image/');
      const isSketchDerivedImage = isSketchDerivedAttachmentPath(absolutePath, mimeType);
      const is3DModel = is3DModelMimeType(mimeType);
      const isPdf = mimeType === 'application/pdf' || absolutePath.toLowerCase().endsWith('.pdf');

      if (isPdf) {
        await publishSessionRead();
        if (stats.size > MAX_VIEW_FILE_BYTES) {
          throw new Error(
            `PDF is too large to extract safely (${formatFileSize(stats.size)}); maximum is ${formatFileSize(MAX_VIEW_FILE_BYTES)}.`
          );
        }
        const extraction = await this.extractPdfText(absolutePath);
        const extractedText = extraction.text;

        if (!extractedText) {
          return {
            content: [
              {
                type: 'text',
                text:
                  `PDF file: ${absolutePath} (${formatFileSize(stats.size)}). ` +
                  'No embedded text was extracted (likely a scanned/image-only PDF). ' +
                  'Use OCR on rendered pages if you need text from this document.',
              },
            ],
            isError: false,
            _meta: {
              sessionId,
              windowId,
              filePath: absolutePath,
              action: 'file_view',
              isBinary: true,
              mimeType,
              fileSize: stats.size,
              isPdf: true,
              pageCount: extraction.pageCount,
              sessionReadPath,
              sessionReadLinkType,
              assetEvent: createTextAssetEventMetadata({
                filePath: absolutePath,
                message: `PDF file (${formatFileSize(stats.size)})`,
                content: `[PDF file without embedded text: ${absolutePath}]`,
                format: 'plain',
                metadata: {
                  operation: 'file_view',
                  suppressLiveStreamRender: true,
                  isPdf: true,
                  pageCount: extraction.pageCount,
                  fileSize: stats.size,
                  sessionReadPath,
                  sessionReadLinkType,
                },
              }),
            },
          };
        }

        const contentLength = extractedText.length;
        const finalDisplayContent = extractedText;

        return {
          content: [
            {
              type: 'text',
              text: finalDisplayContent,
            },
          ],
          isError: false,
          _meta: {
            sessionId,
            windowId,
            filePath: absolutePath,
            action: 'file_view',
            isPdf: true,
            pageCount: extraction.pageCount,
            contentLength,
            mimeType,
            sessionReadPath,
            sessionReadLinkType,
            assetEvent: createTextAssetEventMetadata({
              filePath: absolutePath,
              message: `PDF: ${absolutePath}`,
              content: extractedText,
              format: 'plain',
              metadata: {
                operation: 'file_view',
                suppressLiveStreamRender: true,
                isPdf: true,
                pageCount: extraction.pageCount,
                fileSize: stats.size,
                contentLength,
                displayLength: contentLength,
                sessionReadPath,
                sessionReadLinkType,
              },
            }),
          },
        };
      }

      if (isBinaryFilePath(absolutePath)) {
        await publishSessionRead();
        const fileSize = formatFileSize(stats.size);
        const isUserInitiated = (args as any)?.__userInitiated === true;
        const provider = context?.provider ?? null;
        const shouldInlineImageForAssistant =
          isImage &&
          !isUserInitiated &&
          Boolean(provider) &&
          PROVIDERS_SUPPORTING_TOOL_RESULT_IMAGES.has(provider as any);

        let inlineImageContent: {
          type: 'image';
          data: string;
          mimeType: string;
          _meta?: Record<string, unknown>;
        } | null = null;

        let imageInspectionReceipt: Awaited<ReturnType<typeof inspectionReceipt>> = undefined;
        if (shouldInlineImageForAssistant) {
          try {
            if (stats.size > MAX_VIEW_FILE_BYTES) throw new Error('Image exceeds inspection byte bound');
            const originalBytes = await readInspectionOriginal();
            const prepared = await prepareImageAttachment(originalBytes, { targetBytes: MAX_INSPECTION_IMAGE_BYTES });
            const deliveredBytes = Buffer.from(prepared.base64, 'base64');
            if (!prepared.mimeType.startsWith('image/') || !deliveredBytes.length ||
              deliveredBytes.length > MAX_INSPECTION_IMAGE_BYTES)
              throw new Error('Prepared image exceeds valid delivery bound');
            imageInspectionReceipt = await inspectionReceipt(originalBytes, deliveredBytes, prepared.mimeType, 'inline-image');
            inlineImageContent = {
              type: 'image',
              data: prepared.base64,
              mimeType: prepared.mimeType,
              _meta: {
                audience: ['assistant'],
                source: 'p1_file_view',
                originalPath: absolutePath,
              },
            };
          } catch (error) {
            console.warn(
              `⚠️ [ViewFileTool:${executionId}] Failed to inline image content for ${absolutePath}:`,
              error
            );
          }
        }

        const readPathNote = sessionReadPath ? ` Session read path: ${sessionReadPath}.` : '';
        const imageGuidanceText = !isImage
          ? `Binary file: ${absolutePath} (${fileSize}).${readPathNote}`
          : `Image file: ${absolutePath} (${fileSize}).${readPathNote} ${inlineImageContent
            ? 'The image is attached; answer from what you see.'
            : 'Open it with view_image if available; otherwise report that no image reader is available instead of guessing.'}`;

        let previewAssetUri: string | undefined;
        let previewSharedPath: string | undefined;
        let assetEvent: ReturnType<typeof createTextAssetEventMetadata> =
          createTextAssetEventMetadata({
            filePath: absolutePath,
            message: `Binary file (${fileSize})`,
            content: `[Binary file: ${absolutePath}]`,
            format: 'plain',
            metadata: {
              operation: 'file_view',
              suppressLiveStreamRender: true,
              fileSize: stats.size,
              isBinary: true,
              is3DModel,
              mimeType,
              sessionReadPath,
              sessionReadLinkType,
            },
          });

        // If we have session context and this is previewable, attach a renderable session asset.
        if ((isImage || is3DModel) && context?.employeeId && sessionId) {
          try {
            const { sessionAssetUri, sharedPath } = await persistFilePreviewAsset({
              sourcePath: absolutePath,
              employeeId: context.employeeId,
              sessionId,
              subdirectory: 'file-previews',
            });
            previewAssetUri = sessionAssetUri;
            previewSharedPath = sharedPath;

            const fileName = path.basename(absolutePath);
            assetEvent = createTextAssetEventMetadata({
              filePath: absolutePath,
              message: `${isImage ? 'Image' : '3D model'} file (${fileSize})`,
              content: `[${isImage ? 'Image' : '3D model'} file: ${absolutePath}]`,
              format: 'plain',
              title: fileName || absolutePath,
              metadata: {
                operation: 'file_view',
                sharedPath,
                fileSize: stats.size,
                // Keep sketch views in the sketch stream; avoid duplicate file stream cards.
                ...(isSketchDerivedImage ? { suppressLiveStreamRender: true } : {}),
                // Preview-specific fields for file-provider and chat renderer.
                isImage,
                is3DModel,
                ...(isImage ? { imagePath: sessionAssetUri } : {}),
                previewPath: sessionAssetUri,
                mimeType,
                sessionReadPath,
                sessionReadLinkType,
              },
            });
          } catch (error) {
            console.warn(
              `⚠️ [ViewFileTool:${executionId}] Failed to attach image preview for ${absolutePath}:`,
              error
            );
          }
        }

        return {
          content: [
            {
              type: 'text',
              text: imageGuidanceText,
            },
            ...((isImage || is3DModel) && (previewAssetUri || sessionReadPath || absolutePath)
              ? [
                  {
                    type: 'resource_link' as const,
                    uri: previewAssetUri || sessionReadPath || absolutePath,
                    name: path.basename(absolutePath) || absolutePath,
                    description: `${isImage ? 'Image' : '3D model'} file preview`,
                    mimeType,
                    _meta: {
                      filePath: absolutePath,
                      sessionReadPath,
                      sessionReadLinkType,
                      sharedPath: previewSharedPath,
                      isImage,
                      is3DModel,
                      fileSize: stats.size,
                      ...(isImage ? { 'x-type-subtype': 'image' } : {}),
                    },
                  },
                ]
              : []),
            ...(inlineImageContent ? [inlineImageContent] : []),
          ],
          isError: false,
          _meta: {
            sessionId,
            windowId,
            filePath: absolutePath,
            action: 'file_view',
            isBinary: true,
            is3DModel,
            mimeType,
            fileSize: stats.size,
            sessionReadPath,
            sessionReadLinkType,
            ...(imageInspectionReceipt ? { inspectionReceipt: imageInspectionReceipt } : {}),
            assetEvent,
          },
        };
      }

      // Stream only the requested line page. Never materialize the full text file.
      const startLine = args.start_line ?? 1;
      const requestedLineCount =
        args.end_line !== undefined ? args.end_line - startLine + 1 : args.max_lines;
      const maxLines = requestedLineCount ?? DEFAULT_TEXT_VIEW_LINES;
      if (maxLines > MAX_TEXT_VIEW_LINES) {
        throw new Error(
          `Requested range contains ${maxLines} lines; maximum is ${MAX_TEXT_VIEW_LINES}. Continue from the returned nextStartLine.`
        );
      }
      const page = await readNativeTextPage(absolutePath, startLine, maxLines, MAX_TEXT_VIEW_BYTES);
      const selectedLines = page.lines;
      const { observedLine, hasMore, returnedBytes } = page;
      if (selectedLines.length === 0 && startLine > observedLine) {
        throw new Error(
          `start_line (${startLine}) is beyond the end of the file (observed ${observedLine} lines).`
        );
      }
      let displayContent = selectedLines.join('\n');
      const viewedEntireFile = startLine === 1 && !hasMore;
      if (
        viewedEntireFile &&
        stats.size <= MAX_JSON_PRETTY_PRINT_BYTES &&
        (mimeType.toLowerCase().includes('json') || absolutePath.toLowerCase().endsWith('.json'))
      ) {
        displayContent = tryPrettyPrintJson(displayContent) ?? displayContent;
      }
      const actualEndLine =
        selectedLines.length > 0 ? startLine + selectedLines.length - 1 : startLine - 1;
      const continuation = {
        isPartial: startLine > 1 || hasMore,
        hasMore,
        startLine,
        endLine: actualEndLine,
        nextStartLine: hasMore ? actualEndLine + 1 : null,
        maxLines,
        maxBytes: MAX_TEXT_VIEW_BYTES,
        bytesReturned: returnedBytes,
        bytesRead: page.bytesRead,
        fileSize: stats.size,
        totalLines: hasMore ? null : observedLine,
      };
      const contentLength = displayContent.length;
      const finalDisplayContent = displayContent;

      const formatHint = inferTextFormatFromPath(absolutePath);

      // Only full bounded text reads can attest the complete original artifact.
      // Partial pages still return normally, without a misleading full-file receipt.
      const textInspectionReceipt = viewedEntireFile && stats.size <= MAX_TEXT_VIEW_BYTES
        ? await inspectionReceipt(page.originalBytes ?? (await readInspectionOriginal()), Buffer.from(finalDisplayContent, 'utf8'), 'text/plain', 'text')
        : undefined;
      // Keep the session copy byte-for-byte identical to the bounded read, even on partial pages.
      await publishSessionRead(page.originalBytes);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: finalDisplayContent,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId,
          filePath: absolutePath,
          action: 'file_view',
          contentLength,
          continuation,
          ...(textInspectionReceipt ? { inspectionReceipt: textInspectionReceipt } : {}),
          sessionReadPath,
          sessionReadLinkType,
          assetEvent: createTextAssetEventMetadata({
            filePath: absolutePath,
            message: `File: ${absolutePath} (lines ${startLine}-${actualEndLine}${
              hasMore ? ', more available' : ''
            })`,
            content: displayContent,
            format: formatHint,
            metadata: {
              operation: 'file_view',
              suppressLiveStreamRender: true,
              contentLength,
              displayLength: contentLength,
              fileSize: stats.size,
              continuation,
              sessionReadPath,
              sessionReadLinkType,
            },
          }),
        },
      };

      console.log(
        `✅ [ViewFileTool:${executionId}] Viewed ${contentLength} characters from ${absolutePath}`
      );

      // Open file in IDE if requested
      if (args.open_in_ide) {
        const lineToOpen = startLine;
        const ideResult = await FileEditorUIService.openInEditor({
          filePath: absolutePath,
          line: lineToOpen,
        });
        if (ideResult.success && ideResult.ide) {
          (result._meta as any).openedInIDE = ideResult.ide;
          console.log(
            `🖥️ [ViewFileTool:${executionId}] Opened in ${ideResult.displayName} at line ${lineToOpen}`
          );
        } else if (ideResult.error) {
          console.warn(
            `⚠️ [ViewFileTool:${executionId}] Failed to open in IDE: ${ideResult.error}`
          );
        }
      }

      return result;
    } catch (error: any) {
      console.error(`❌ [ViewFileTool:${executionId}] Failed`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Failed to view file: ${error?.message ?? String(error)}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'file_view',
          error: error?.message ?? String(error),
        },
      };
    }
  }
}
