import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';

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
  line_range_start?: number;
  line_range_end?: number;
  open_in_ide?: boolean;
}

interface PdfExtractionResult {
  text: string;
  pageCount: number;
}

const VISION_CAPABLE_PROVIDERS = new Set(['codex', 'claude', 'gemini', 'qwen']);
const MAX_VIEW_FILE_BYTES = 100 * 1024 * 1024; // 100MB hard limit for returned file content/metadata flows
const MAX_JSON_PRETTY_PRINT_BYTES = 5 * 1024 * 1024;
// Providers with a known built-in image viewer tool (view_image).
// For these, prefer view_image over inlining base64 into tool results.
const PROVIDERS_WITH_VIEW_IMAGE_TOOL = new Set(['codex']);
// Providers that can consume MCP tool result image content (type: "image").
// Note: We intentionally exclude Gemini here. Gemini should prefer its native read_file tool on the
// session-read link (no base64) rather than consuming large image blobs in tool results.
const PROVIDERS_SUPPORTING_TOOL_RESULT_IMAGES = new Set(['claude', 'qwen']);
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
      args.line_range_start !== undefined &&
      (typeof args.line_range_start !== 'number' || args.line_range_start < 0)
    ) {
      throw new Error('line_range_start must be a non-negative number when provided.');
    }
    if (
      args.line_range_end !== undefined &&
      (typeof args.line_range_end !== 'number' || args.line_range_end < 0)
    ) {
      throw new Error('line_range_end must be a non-negative number when provided.');
    }
    if (
      args.line_range_start !== undefined &&
      args.line_range_end !== undefined &&
      args.line_range_start > args.line_range_end
    ) {
      throw new Error('line_range_start must be less than or equal to line_range_end.');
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

      const defaultAbsolutePath = resolveAbsoluteFilePath(normalizedPath, terminalService, windowId);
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

      if (stats.size > MAX_VIEW_FILE_BYTES) {
        throw new Error(
          `File too large to return: ${formatFileSize(stats.size)}. Maximum supported size is ${formatFileSize(
            MAX_VIEW_FILE_BYTES
          )}.`
        );
      }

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

        if (shouldInlineImageForAssistant) {
          try {
            const prepared = await prepareImageAttachment(absolutePath);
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
              }, then answer from what you see. Do not call p1_file action="image_analyze".`;
            }
            if (provider === 'gemini') {
              return `Image file: ${absolutePath} (${fileSize}).${
                sessionReadPath ? ` Session read path: ${sessionReadPath}.` : ''
              } Gemini should NOT use base64 from tool results. Instead: call p1_file view first (already done), then call Gemini's built-in read_file tool on the session read path${
                sessionReadPath ? '' : ' (if present)'
              } and answer from what you see. Do not call p1_file action="image_analyze".`;
            }
            return `Image file: ${absolutePath} (${fileSize}).${
              sessionReadPath ? ` Session read path: ${sessionReadPath}.` : ''
            } If your provider supports a built-in view_image tool, use it${
              sessionReadPath ? ` (use the session read path above)` : ''
            }. Otherwise, use the attached image content in this tool result to answer directly. Do not call p1_file action="image_analyze".`;
          }

          // Text-only providers need the dedicated vision fallback.
          return `Image file: ${absolutePath} (${fileSize}).${
            sessionReadPath ? ` Session read path: ${sessionReadPath}.` : ''
          } To inspect this image, prefer the built-in view_image tool if available${
            sessionReadPath ? ` (use the session read path above)` : ''
          }. Otherwise, use p1_file with action: "image_analyze" and a query describing what you want to know.`;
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
                    type: 'file',
                    url: previewAssetUri || sessionReadPath || absolutePath,
                    name: path.basename(absolutePath) || absolutePath,
                    mimeType,
                    filePath: absolutePath,
                    sessionReadPath,
                    sessionReadLinkType,
                    sharedPath: previewSharedPath,
                    isImage,
                    is3DModel,
                    fileSize: stats.size,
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
            assetEvent,
          },
        };
      }

      // Read text file
      const fullContent = fs.readFileSync(absolutePath, 'utf8');
      const shouldAttemptPrettyPrintJson =
        stats.size <= MAX_JSON_PRETTY_PRINT_BYTES &&
        args.line_range_start === undefined &&
        args.line_range_end === undefined &&
        (mimeType.toLowerCase().includes('json') || absolutePath.toLowerCase().endsWith('.json'));
      const normalizedFullContent = shouldAttemptPrettyPrintJson
        ? (tryPrettyPrintJson(fullContent) ?? fullContent)
        : fullContent;

      // Process line range if specified
      let displayContent = normalizedFullContent;
      if (args.line_range_start !== undefined || args.line_range_end !== undefined) {
        const lines = normalizedFullContent.split('\n');
        const startLine = args.line_range_start !== undefined ? args.line_range_start : 0;
        const endLine =
          args.line_range_end !== undefined
            ? Math.min(args.line_range_end, lines.length - 1)
            : lines.length - 1;

        if (startLine >= lines.length) {
          throw new Error(
            `Start line (${startLine}) is beyond the end of the file (line count: ${lines.length}).`
          );
        }
        if (endLine >= lines.length) {
          throw new Error(
            `End line (${endLine}) is beyond the end of the file (line count: ${lines.length}).`
          );
        }

        const selectedLines = lines.slice(startLine, endLine + 1);
        displayContent = selectedLines.join('\n');
      }

      const contentLength = displayContent.length;
      const finalDisplayContent = displayContent;

      const formatHint = inferTextFormatFromPath(absolutePath);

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
          sessionReadPath,
          sessionReadLinkType,
          ...((args.line_range_start !== undefined || args.line_range_end !== undefined) && {
            lineRangeStart: args.line_range_start,
            lineRangeEnd: args.line_range_end,
          }),
          assetEvent: createTextAssetEventMetadata({
            filePath: absolutePath,
            message: `File: ${absolutePath}${
              args.line_range_start !== undefined || args.line_range_end !== undefined
                ? ` (lines ${args.line_range_start ?? 0}-${args.line_range_end ?? 'end'})`
                : ''
            }`,
            content: normalizedFullContent, // Full content goes to stream
            format: formatHint,
            metadata: {
              operation: 'file_view',
              suppressLiveStreamRender: true,
              contentLength,
              displayLength: contentLength,
              fileSize: stats.size,
              sessionReadPath,
              sessionReadLinkType,
              ...((args.line_range_start !== undefined || args.line_range_end !== undefined) && {
                lineRangeStart: args.line_range_start,
                lineRangeEnd: args.line_range_end,
              }),
            },
          }),
        },
      };

      console.log(
        `✅ [ViewFileTool:${executionId}] Viewed ${contentLength} characters from ${absolutePath}`
      );

      // Open file in IDE if requested
      if (args.open_in_ide) {
        // Use line_range_start if specified, converting from 0-indexed to 1-indexed for IDE
        const lineToOpen = args.line_range_start !== undefined ? args.line_range_start + 1 : 1;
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
