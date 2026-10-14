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
  assertPathAllowedForRead,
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

const VISION_CAPABLE_PROVIDERS = new Set(['codex', 'claude', 'gemini', 'grok', 'qwen']);
const MAX_VIEW_FILE_BYTES = 100 * 1024 * 1024; // 100MB hard limit for returned file content/metadata flows
const MAX_JSON_PRETTY_PRINT_BYTES = 5 * 1024 * 1024;
const DEFAULT_TEXT_VIEW_LINES = 400;
const MAX_TEXT_VIEW_LINES = 2_000;
const MAX_TEXT_VIEW_BYTES = 2 * 1024 * 1024;
// Providers with a known built-in image viewer tool (view_image).
// Codex also consumes normal MCP image blocks: return pixels for audited QA,
// rather than only a path requiring a separate unbound native image-view event.
const PROVIDERS_WITH_VIEW_IMAGE_TOOL = new Set<string>();
// Providers that can consume MCP tool result image content (type: "image").
// Exclude Gemini and Grok: both should prefer native read_file on the session-read link
// rather than consuming large image blobs in tool results.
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
    const fileBuffer = fs.readFileSync(filePath);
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
      const absolutePath =
        !fs.existsSync(defaultAbsolutePath) &&
        sessionRelativePath &&
        fs.existsSync(sessionRelativePath)
          ? sessionRelativePath
          : defaultAbsolutePath;
      assertPathAllowedForRead(terminalService, windowId, absolutePath);

      if (!fs.existsSync(absolutePath)) {
        throw new Error(`File not found: ${absolutePath}`);
      }

      const stats = fs.statSync(absolutePath);
      if (stats.isDirectory()) {
        throw new Error(`Cannot view directory: ${absolutePath}. Use ls or similar tools.`);
      }

      const inspectionReceipt = (originalBytes: Buffer, deliveredBytes: Buffer,
        contentType: string, delivery: 'inline-image' | 'text') => {
        if (!context?.id || !sessionId) return undefined;
        const after = fs.statSync(absolutePath);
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
      const readInspectionOriginal = () => {
        // Hashing must obey the same size bound if another process grows the
        // file after the original stat; never add an unbounded receipt reread.
        if (stats.size > MAX_VIEW_FILE_BYTES) throw new Error('Inspection file exceeds byte bound');
        const fd = fs.openSync(absolutePath, 'r');
        try {
          const buffer = Buffer.allocUnsafe(stats.size + 1);
          let offset = 0;
          while (offset < buffer.length) {
            const count = fs.readSync(fd, buffer, offset, buffer.length - offset, offset);
            if (!count) break;
            offset += count;
          }
          if (offset !== stats.size) throw new Error('File changed during inspection');
          return buffer.subarray(0, offset);
        } finally { fs.closeSync(fd); }
      };

      let sessionReadPath: string | undefined;
      let sessionReadLinkType: string | undefined;
      if (context?.agentId && sessionId) {
        try {
          const sessionRead = await ensureSessionReadLink({
            sourcePath: absolutePath,
            agentId: context.agentId,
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
      }

      // Check if binary file
      const mimeType = inferMimeTypeFromPath(absolutePath);
      const isImage = mimeType.startsWith('image/');
      const isSketchDerivedImage = isSketchDerivedAttachmentPath(absolutePath, mimeType);
      const is3DModel = is3DModelMimeType(mimeType);
      const isPdf = mimeType === 'application/pdf' || absolutePath.toLowerCase().endsWith('.pdf');

      if (isPdf) {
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
        const fileSize = formatFileSize(stats.size);
        const isUserInitiated = (args as any)?.__userInitiated === true;
        const provider = context?.provider ?? null;
        const providerSupportsVision = provider ? VISION_CAPABLE_PROVIDERS.has(provider) : false;
        const providerHasViewImageTool = provider
          ? PROVIDERS_WITH_VIEW_IMAGE_TOOL.has(provider)
          : false;
        const shouldInlineImageForAssistant =
          isImage &&
          !isUserInitiated &&
          Boolean(provider) &&
          !providerHasViewImageTool &&
          PROVIDERS_SUPPORTING_TOOL_RESULT_IMAGES.has(provider as any);

        let inlineImageContent: {
          type: 'image';
          data: string;
          mimeType: string;
          _meta?: Record<string, unknown>;
        } | null = null;

        let imageInspectionReceipt: ReturnType<typeof inspectionReceipt> = undefined;
        if (shouldInlineImageForAssistant) {
          try {
            if (stats.size > MAX_VIEW_FILE_BYTES) throw new Error('Image exceeds inspection byte bound');
            const originalBytes = readInspectionOriginal();
            const prepared = await prepareImageAttachment(originalBytes, { targetBytes: MAX_INSPECTION_IMAGE_BYTES });
            const deliveredBytes = Buffer.from(prepared.base64, 'base64');
            if (!prepared.mimeType.startsWith('image/') || !deliveredBytes.length ||
              deliveredBytes.length > MAX_INSPECTION_IMAGE_BYTES)
              throw new Error('Prepared image exceeds valid delivery bound');
            imageInspectionReceipt = inspectionReceipt(originalBytes, deliveredBytes, prepared.mimeType, 'inline-image');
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

        const imageGuidanceText = (() => {
          if (!isImage) {
            return `Binary file: ${absolutePath} (${fileSize}).${
              sessionReadPath ? ` Session read path: ${sessionReadPath}.` : ''
            }`;
          }

          // Vision-capable providers should not need the fallback vision sub-invocation tool.
          if (providerSupportsVision) {
            if (providerHasViewImageTool) {
              return `Image file: ${absolutePath} (${fileSize}).${
                sessionReadPath ? ` Session read path: ${sessionReadPath}.` : ''
              } Use the built-in view_image tool to inspect this image${
                sessionReadPath ? ` (use the session read path above)` : ''
              }, then answer from what you see.`;
            }
            if (provider === 'gemini' || provider === 'grok') {
              const readerName = provider === 'gemini' ? 'Gemini' : 'Grok';
              return `Image file: ${absolutePath} (${fileSize}).${
                sessionReadPath ? ` Session read path: ${sessionReadPath}.` : ''
              } ${readerName} should NOT use base64 from tool results. Instead: call p1_file view first (already done), then call ${readerName}'s built-in read_file tool on the session read path${
                sessionReadPath ? '' : ' (if present)'
              } and answer from what you see.`;
            }
            return `Image file: ${absolutePath} (${fileSize}).${
              sessionReadPath ? ` Session read path: ${sessionReadPath}.` : ''
            } If your provider supports a built-in view_image tool, use it${
              sessionReadPath ? ` (use the session read path above)` : ''
            }. Otherwise, use the attached image content in this tool result to answer directly.`;
          }

          // Text-only providers need the dedicated vision fallback.
          return `Image file: ${absolutePath} (${fileSize}).${
            sessionReadPath ? ` Session read path: ${sessionReadPath}.` : ''
          } To inspect this image, prefer the built-in view_image tool if available${
            sessionReadPath ? ` (use the session read path above)` : ''
          }. Otherwise, inspect the attached image content. If no image-capable reader is available, report that limitation instead of guessing.`;
        })();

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
        if ((isImage || is3DModel) && context?.agentId && sessionId) {
          try {
            const { sessionAssetUri, sharedPath } = await persistFilePreviewAsset({
              sourcePath: absolutePath,
              agentId: context.agentId,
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
      const endLine = startLine + maxLines - 1;
      const input = fs.createReadStream(absolutePath, { encoding: 'utf8' });
      const selectedLines: string[] = [];
      let observedLine = 0;
      let hasMore = false;
      let currentLineParts: string[] = [];
      let currentLineBytes = 0;
      let currentLineHasData = false;
      let returnedBytes = 0;

      const appendSelectedSegment = (segment: string) => {
        const segmentBytes = Buffer.byteLength(segment, 'utf8');
        const separatorBytes = selectedLines.length > 0 ? 1 : 0;
        if (
          returnedBytes + separatorBytes + currentLineBytes + segmentBytes >
          MAX_TEXT_VIEW_BYTES
        ) {
          throw new Error(
            `Requested page exceeds the ${formatFileSize(MAX_TEXT_VIEW_BYTES)} text view byte limit. ` +
              'Use a smaller line range; a single oversized line cannot be returned safely.'
          );
        }
        currentLineParts.push(segment);
        currentLineBytes += segmentBytes;
      };

      const finishSelectedLine = () => {
        let line = currentLineParts.join('');
        if (line.endsWith('\r')) {
          line = line.slice(0, -1);
          currentLineBytes -= 1;
        }
        if (selectedLines.length > 0) {
          returnedBytes += 1;
        }
        returnedBytes += currentLineBytes;
        selectedLines.push(line);
        currentLineParts = [];
        currentLineBytes = 0;
      };

      outer: for await (const chunk of input) {
        const textChunk = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        let cursor = 0;
        while (cursor < textChunk.length) {
          const newlineIndex = textChunk.indexOf('\n', cursor);
          const segmentEnd = newlineIndex === -1 ? textChunk.length : newlineIndex;
          const segment = textChunk.slice(cursor, segmentEnd);
          const currentLine = observedLine + 1;

          if (currentLine > endLine && (segment.length > 0 || newlineIndex !== -1)) {
            hasMore = true;
            break outer;
          }

          if (segment.length > 0) {
            currentLineHasData = true;
          }
          if (currentLine >= startLine && currentLine <= endLine) {
            appendSelectedSegment(segment);
          }

          if (newlineIndex === -1) {
            break;
          }

          if (currentLine >= startLine && currentLine <= endLine) {
            finishSelectedLine();
          }
          observedLine += 1;
          currentLineHasData = false;
          cursor = newlineIndex + 1;
        }
      }

      if (!hasMore && currentLineHasData) {
        const currentLine = observedLine + 1;
        if (currentLine >= startLine && currentLine <= endLine) {
          finishSelectedLine();
        }
        observedLine += 1;
      }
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
        bytesRead: input.bytesRead,
        fileSize: stats.size,
        totalLines: hasMore ? null : observedLine,
      };
      const contentLength = displayContent.length;
      const finalDisplayContent = displayContent;

      const formatHint = inferTextFormatFromPath(absolutePath);

      // Only full bounded text reads can attest the complete original artifact.
      // Partial pages still return normally, without a misleading full-file receipt.
      const textInspectionReceipt = viewedEntireFile && stats.size <= MAX_TEXT_VIEW_BYTES
        ? inspectionReceipt(readInspectionOriginal(), Buffer.from(finalDisplayContent, 'utf8'), 'text/plain', 'text')
        : undefined;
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
