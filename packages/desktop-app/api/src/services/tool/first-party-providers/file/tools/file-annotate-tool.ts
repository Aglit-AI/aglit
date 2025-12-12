import {
  ImageHighlightingAnnotation,
  CallToolResult,
  FileFrame,
  LiveStream,
  ToolAnnotation,
  VisualFrame,
  WELL_KNOWN_APP_IDS,
  FileSpanTaggingAnnotation,
} from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { container } from 'tsyringe';

import { BoundingBox, ImageAnnotator } from '../../../../../utils/image-annotator';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';

/** Sanitize a string for use in file paths/stream IDs */
const sanitizeForPath = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/g, '_');
import { ToolExecutionContext } from '../../../tool-provider-types';

interface BoundingBoxCorners {
  topLeft: { x: number; y: number };
  topRight: { x: number; y: number };
  bottomRight: { x: number; y: number };
  bottomLeft: { x: number; y: number };
  normalized?: boolean;
}

interface ImageAnnotationArgs {
  label: string;
  color?: string;
  boundingBox: BoundingBoxCorners;
}

interface TextSpanArgs {
  label: string;
  snippet?: string;
  startLine?: number;
  endLine?: number;
  startChar?: number;
  endChar?: number;
  color?: string;
}

interface AnnotateArgs {
  assetPath: string;
  boundingBox?: BoundingBoxCorners;
  label?: string;
  imageAnnotations?: ImageAnnotationArgs[];
  textSpans?: TextSpanArgs[];
}

type ProcessedImageAnnotation = {
  id: string;
  label: string;
  color?: string;
  absoluteBoundingBox: BoundingBoxCorners;
  boxForAnnotator: BoundingBox;
};

type ResolvedTextSpan = TextSpanArgs & {
  id: string;
  snippet: string;
  displayLines: string[];
  startLine?: number;
  endLine?: number;
  startColumn?: number;
  endColumn?: number;
};

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);
const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.log',
  '.json',
  '.csv',
  '.tsv',
  '.xml',
  '.yaml',
  '.yml',
]);
const TEXT_PREVIEW_CONTEXT_LINES = 1;

/**
 * File Annotate Tool - Annotate images/assets with bounding boxes and labels
 */
export class FileAnnotateTool {
  private storageManager?: FileStorageManager;
  private liveStreamControllerService?: LiveStreamControllerService;

  get id(): string {
    return 'p1_file_annotate';
  }

  get name(): string {
    return 'p1_file_annotate';
  }

  get displayName(): string {
    return 'Annotate Image';
  }

  get description(): string {
    return 'Highlight evidence on session assets by drawing one or more bounding boxes on images or tagging spans of text (line ranges + snippets). Produces a live annotation preview stream for reviewers.';
  }

  get shortDescription(): string {
    return 'Highlight image regions or text spans on an asset';
  }

  get categories(): string[] {
    return ['File', 'Asset', 'Annotation'];
  }

  get providerId(): string {
    return 'file';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    const boundingBoxSchema = {
      type: 'object',
      description:
        'Bounding box polygon defined by four corners relative to the original asset. Coordinates can be pixels or normalized 0-1 when normalized=true.',
      properties: {
        topLeft: {
          type: 'object',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
          },
          required: ['x', 'y'],
        },
        topRight: {
          type: 'object',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
          },
          required: ['x', 'y'],
        },
        bottomRight: {
          type: 'object',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
          },
          required: ['x', 'y'],
        },
        bottomLeft: {
          type: 'object',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
          },
          required: ['x', 'y'],
        },
        normalized: {
          type: 'boolean',
          description:
            'Set to true when the provided coordinates are normalized (0-1) instead of raw pixels.',
        },
      },
      required: ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'],
    } as const;

    return {
      type: 'object' as const,
      properties: {
        assetPath: {
          type: 'string',
          description:
            'Session asset path (e.g., session-assets://agent/session/path.png or /session-assets/agent/session/path.png).',
        },
        boundingBox: boundingBoxSchema,
        imageAnnotations: {
          type: 'array',
          description:
            'List of image regions to highlight. Each entry accepts the same boundingBox schema plus an optional color.',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              color: { type: 'string' },
              boundingBox: boundingBoxSchema,
            },
            required: ['label', 'boundingBox'],
          },
        },
        label: {
          type: 'string',
          description:
            'Caption describing the highlighted region (displayed beneath the annotation).',
        },
        textSpans: {
          type: 'array',
          description:
            'Highlight snippets within text files by specifying line ranges or raw snippets.',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              snippet: { type: 'string' },
              startLine: { type: 'number' },
              endLine: { type: 'number' },
              startChar: { type: 'number' },
              endChar: { type: 'number' },
              color: { type: 'string' },
            },
            required: ['label'],
          },
        },
      },
      required: ['assetPath'],
    };
  }

  private getStorageManager(): FileStorageManager {
    if (!this.storageManager) {
      this.storageManager = container.resolve('StorageManager') as FileStorageManager;
    }
    return this.storageManager;
  }

  private getLiveStreamControllerService(): LiveStreamControllerService {
    if (!this.liveStreamControllerService) {
      this.liveStreamControllerService = container.resolve(LiveStreamControllerService);
    }
    return this.liveStreamControllerService;
  }

  private isSupportedImageExtension(extension: string): boolean {
    return IMAGE_EXTENSIONS.has(extension);
  }

  private isSupportedTextExtension(extension: string): boolean {
    return TEXT_EXTENSIONS.has(extension);
  }

  private collectImageAnnotations(args: AnnotateArgs): ImageAnnotationArgs[] {
    const annotations: ImageAnnotationArgs[] = [];

    if (args.boundingBox) {
      const boundingBox = args.boundingBox;
      if (typeof args.label !== 'string' || !args.label.trim()) {
        throw new Error('boundingBox requires a label to describe the region.');
      }
      this.validateBoundingBox(boundingBox);
      annotations.push({
        label: args.label.trim(),
        boundingBox,
      });
    }

    if (Array.isArray(args.imageAnnotations)) {
      args.imageAnnotations.forEach((entry, index) => {
        if (!entry || typeof entry !== 'object') {
          throw new Error(`imageAnnotations[${index}] must be an object.`);
        }
        if (typeof entry.label !== 'string' || !entry.label.trim()) {
          throw new Error(`imageAnnotations[${index}] requires a label.`);
        }
        const entryBoundingBox = entry.boundingBox;
        if (!entryBoundingBox) {
          throw new Error(`imageAnnotations[${index}] requires a boundingBox.`);
        }
        this.validateBoundingBox(entryBoundingBox);
        annotations.push({
          label: entry.label.trim(),
          color: entry.color,
          boundingBox: entryBoundingBox,
        });
      });
    }

    return annotations;
  }

  private async processImageAnnotations(options: {
    agentId: string;
    sessionId: string;
    absolutePath: string;
    relativeSegments: string[];
    originalFileName: string;
    annotationId: string;
    annotations: ImageAnnotationArgs[];
  }): Promise<{
    processedAnnotations: ProcessedImageAnnotation[];
    annotatedNormalizedPath: string;
    imageWidth: number;
    imageHeight: number;
    imageDataUrl: string | null;
    streamId: string | null;
  }> {
    const { agentId, sessionId, absolutePath, relativeSegments, originalFileName, annotationId } =
      options;
    const sharp = require('sharp');
    const image = sharp(absolutePath);
    const metadata = await image.metadata();
    const imageWidth = metadata.width ?? 0;
    const imageHeight = metadata.height ?? 0;

    if (!imageWidth || !imageHeight) {
      throw new Error('Unable to determine image dimensions for asset.');
    }

    const processedAnnotations = options.annotations.map((annotation, index) =>
      this.prepareImageAnnotation(annotation, imageWidth, imageHeight, index)
    );

    const baseSegments = relativeSegments.slice(0, -1);
    const { name: baseName } = path.parse(originalFileName);
    const annotationFileName = `${baseName}-annotation-${Date.now()}.png`;
    const annotationSegments = [...baseSegments, 'annotations', annotationFileName];

    const annotationAbsolutePath = this.getStorageManager().getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, ...annotationSegments],
      { ensureParent: true }
    );

    const annotator = new ImageAnnotator();
    await annotator.annotateImage(
      absolutePath,
      processedAnnotations.map(annotation => annotation.boxForAnnotator),
      {
        outputPath: annotationAbsolutePath,
        boxColor: '#f5b342',
        boxThickness: 5,
        labelFontSize: 24,
      }
    );

    let imageDataUrl: string | null = null;
    try {
      imageDataUrl = await annotator.imageToBase64DataUrl(annotationAbsolutePath);
    } catch (conversionError) {
      console.warn(
        '[FileAnnotateTool] Unable to convert annotated asset to base64 data URL:',
        conversionError
      );
    }

    const annotatedNormalizedPath = this.buildNormalizedSessionAssetPath(
      agentId,
      sessionId,
      annotationSegments
    );

    const streamId = await this.publishAnnotationLiveStream({
      agentId,
      sessionId,
      annotationId,
      windowId: annotatedNormalizedPath,
      windowName: `${originalFileName} (image annotations)`,
      label: this.buildImageAnnotationReason(processedAnnotations),
      streamKey: annotatedNormalizedPath,
      frames: [
        {
          type: 'visual',
          path: annotatedNormalizedPath,
          timestamp: Date.now(),
          captureWidth: imageWidth,
          captureHeight: imageHeight,
        } as VisualFrame,
      ],
      imageAnnotations: processedAnnotations,
    });

    return {
      processedAnnotations,
      annotatedNormalizedPath,
      imageWidth,
      imageHeight,
      imageDataUrl,
      streamId,
    };
  }

  private async processTextSpanAnnotations(options: {
    agentId: string;
    sessionId: string;
    absolutePath: string;
    normalizedPath: string;
    originalFileName: string;
    annotationId: string;
    textSpans: TextSpanArgs[];
  }): Promise<{ spans: ResolvedTextSpan[]; streamId: string | null }> {
    const { content: textContent, spans } = await this.resolveTextSpanAnnotations(
      options.textSpans,
      options.absolutePath
    );

    if (!spans.length) {
      throw new Error('textSpans did not match any content in the file.');
    }

    const frames = this.buildTextFrames(spans, textContent);
    const streamId = await this.publishAnnotationLiveStream({
      agentId: options.agentId,
      sessionId: options.sessionId,
      annotationId: options.annotationId,
      windowId: options.normalizedPath,
      windowName: `${options.originalFileName} (text spans)`,
      label: this.buildTextAnnotationReason(spans),
      streamKey: `${options.normalizedPath}-text`,
      frames,
      textSpans: spans,
    });

    return { spans, streamId };
  }

  async execute(
    _terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      if (!context?.agentId || !context.sessionId) {
        return {
          content: [
            {
              type: 'text',
              text: 'Error: Annotation requires an active agent and session context.',
            },
          ],
          isError: true,
        };
      }
      const annotateArgs: AnnotateArgs = args ?? {};
      if (!annotateArgs.assetPath || typeof annotateArgs.assetPath !== 'string') {
        throw new Error('assetPath is required.');
      }

      const imageAnnotationRequests = this.collectImageAnnotations(annotateArgs);
      const textSpanRequests: TextSpanArgs[] = Array.isArray(annotateArgs.textSpans)
        ? (annotateArgs.textSpans.filter(
            (span): span is TextSpanArgs => Boolean(span && typeof span === 'object')
          ) as TextSpanArgs[])
        : [];

      const wantsImageAnnotations = imageAnnotationRequests.length > 0;
      const wantsTextSpans = textSpanRequests.length > 0;

      if (!wantsImageAnnotations && !wantsTextSpans) {
        throw new Error(
          'Provide at least one boundingBox/imageAnnotations entry or textSpans to annotate.'
        );
      }

      const { agentId, sessionId, relativeSegments, normalizedPath, absolutePath } =
        this.normalizeSessionAssetPath(annotateArgs.assetPath, context);

      const stat = await fs.promises.stat(absolutePath).catch(() => null);
      if (!stat || !stat.isFile()) {
        throw new Error('Asset not found or is not a file.');
      }

      const originalFileName = relativeSegments[relativeSegments.length - 1] || 'asset';
      const extension = path.extname(originalFileName).toLowerCase();
      const isImageAsset = this.isSupportedImageExtension(extension);
      const isTextAsset = this.isSupportedTextExtension(extension);

      if (wantsImageAnnotations && !isImageAsset) {
        throw new Error(
          'Image annotations require an image asset (png, jpg, jpeg, gif, webp, bmp).'
        );
      }

      if (wantsTextSpans && !isTextAsset) {
        throw new Error(
          'Text span annotations currently support plain-text assets (txt, md, csv, json, yaml, log).'
        );
      }

      const annotationId = `annotation-${Date.now().toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 8)}`;

      let imageResult: Awaited<ReturnType<FileAnnotateTool['processImageAnnotations']>> | null =
        null;
      if (wantsImageAnnotations) {
        imageResult = await this.processImageAnnotations({
          agentId,
          sessionId,
          absolutePath,
          relativeSegments,
          originalFileName,
          annotationId,
          annotations: imageAnnotationRequests,
        });
      }

      let textResult: Awaited<ReturnType<FileAnnotateTool['processTextSpanAnnotations']>> | null =
        null;
      if (wantsTextSpans) {
        textResult = await this.processTextSpanAnnotations({
          agentId,
          sessionId,
          absolutePath,
          normalizedPath,
          originalFileName,
          annotationId,
          textSpans: textSpanRequests,
        });
      }

      if (!imageResult && !textResult) {
        throw new Error('Failed to generate annotations from the provided input.');
      }

      const summaryParts: string[] = [];
      if (imageResult?.processedAnnotations?.length) {
        const count = imageResult.processedAnnotations.length;
        summaryParts.push(`${count} image region${count === 1 ? '' : 's'}`);
      }
      if (textResult?.spans?.length) {
        const count = textResult.spans.length;
        summaryParts.push(`${count} text span${count === 1 ? '' : 's'}`);
      }

      const summaryText = summaryParts.length
        ? `Highlighted ${summaryParts.join(' and ')} on ${originalFileName}. The annotation is now available in the live streams panel.`
        : `Highlighted evidence on asset ${originalFileName}.`;

      const resultContent: Array<{ type: string; text?: string; data?: string; mimeType?: string }> = [
        {
          type: 'text',
          text: summaryText,
        },
      ];
      const providerId = context?.provider;
      // Gemini's MCP schema rejects non-text content; keep inline images for other providers only.
      const canStreamInlineImage = providerId !== 'gemini';

      if (imageResult?.imageDataUrl && canStreamInlineImage) {
        resultContent.push({
          type: 'image',
          data: imageResult.imageDataUrl,
          mimeType: 'image/png',
        });
      }

      if (textResult?.spans?.length) {
        resultContent.push({
          type: 'text',
          text: this.buildTextSpanMarkdown(textResult.spans),
        });
      }

      const annotationPayload = {
        annotationId,
        assetPath: normalizedPath,
        annotatedAssetPath: imageResult?.annotatedNormalizedPath,
        imageAnnotations: imageResult?.processedAnnotations,
        textSpans: textResult?.spans,
        imageWidth: imageResult?.imageWidth,
        imageHeight: imageResult?.imageHeight,
        timestamp: new Date().toISOString(),
        imageDataUrl: imageResult?.imageDataUrl ?? undefined,
        streams: {
          image: imageResult?.streamId ?? undefined,
          text: textResult?.streamId ?? undefined,
        },
      };

      if (context?.streamUpdate) {
        context.streamUpdate('annotation_stream', annotationPayload);
      }

      const metaPayload: Record<string, unknown> = {
        annotationId,
        assetPath: normalizedPath,
        annotatedAssetPath: imageResult?.annotatedNormalizedPath,
        imageDataUrl: imageResult?.imageDataUrl ?? undefined,
        imageWidth: imageResult?.imageWidth,
        imageHeight: imageResult?.imageHeight,
        imageAnnotations: imageResult?.processedAnnotations,
        textSpans: textResult?.spans,
        streams: annotationPayload.streams,
      };

      if (imageResult?.processedAnnotations?.length) {
        metaPayload.boundingBox = imageResult.processedAnnotations[0].absoluteBoundingBox;
      }

      return {
        content: resultContent,
        isError: false,
        _meta: metaPayload,
      };
    } catch (error) {
      console.error('[FileAnnotateTool] Error in annotateSessionAsset:', error);
      return {
        content: [
          {
            type: 'text',
            text: `Error annotating asset: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
        isError: true,
      };
    }
  }

  private normalizeSessionAssetPath(
    assetPath: string,
    context?: ToolExecutionContext
  ): {
    agentId: string;
    sessionId: string;
    relativeSegments: string[];
    normalizedPath: string;
    absolutePath: string;
  } {
    const raw = (assetPath || '').trim();
    if (!raw) {
      throw new Error('assetPath is required');
    }

    // Handle absolute paths that point directly to session assets
    const absoluteSessionPathMatch = raw.match(
      /[\/\\]agents[\/\\]([^\/\\]+)[\/\\]sessions[\/\\]([^\/\\]+)[\/\\](.+)$/
    );
    if (absoluteSessionPathMatch) {
      const [, agentId, sessionId, relativePath] = absoluteSessionPathMatch;
      const relativeSegments = relativePath
        .split(/[\/\\]/)
        .map(seg => decodeURIComponent(seg))
        .filter(Boolean);

      if (agentId && sessionId && relativeSegments.length > 0) {
        const normalizedPath = `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}/${relativeSegments
          .map(part => encodeURIComponent(part))
          .join('/')}`;

        return {
          agentId,
          sessionId,
          relativeSegments,
          normalizedPath,
          absolutePath: raw,
        };
      }
    }

    const stripPrefix = (value: string): string => {
      let working = value;
      if (working.startsWith('session-assets://')) {
        working = working.substring('session-assets://'.length);
      }
      if (working.startsWith('/')) {
        working = working.replace(/^\/+/, '');
      }
      if (working.startsWith('session-assets/')) {
        working = working.substring('session-assets/'.length);
      }
      return working;
    };

    const withoutPrefix = stripPrefix(raw);
    const segments = withoutPrefix
      .split('/')
      .map(seg => decodeURIComponent(seg))
      .filter(Boolean);

    const agentId = segments.shift() || context?.agentId || '';
    const sessionId = segments.shift() || context?.sessionId || '';

    if (!agentId || !sessionId || segments.length === 0) {
      throw new Error(
        'assetPath must include agent ID, session ID, and asset file path (e.g., session-assets://agent/session/file.png)'
      );
    }

    const normalizedPath = `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}/${segments
      .map(part => encodeURIComponent(part))
      .join('/')}`;

    const absolutePath = this.getStorageManager().getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, ...segments],
      { ensureParent: false }
    );

    return {
      agentId,
      sessionId,
      relativeSegments: segments,
      normalizedPath,
      absolutePath,
    };
  }

  private buildNormalizedSessionAssetPath(
    agentId: string,
    sessionId: string,
    segments: string[]
  ): string {
    return `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}/${segments
      .map(segment => encodeURIComponent(segment))
      .join('/')}`;
  }

  private validateBoundingBox(
    boundingBox: any
  ): asserts boundingBox is AnnotateArgs['boundingBox'] {
    const requiredKeys = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'];
    for (const key of requiredKeys) {
      const corner = boundingBox?.[key];
      if (!corner || typeof corner.x !== 'number' || typeof corner.y !== 'number') {
        throw new Error(`boundingBox.${key} requires numeric x and y`);
      }
      if (corner.x < 0 || corner.y < 0) {
        throw new Error(`boundingBox.${key} coordinates must be non-negative`);
      }
    }
  }

  private prepareImageAnnotation(
    annotation: ImageAnnotationArgs,
    imageWidth: number,
    imageHeight: number,
    index: number
  ): ProcessedImageAnnotation {
    const { absolute, minX, minY, maxX, maxY } = this.measureBoundingBoxCoordinates(
      annotation.boundingBox,
      imageWidth,
      imageHeight
    );
    const color = annotation.color || '#f5b342';

    return {
      id: `image-${index}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      label: annotation.label,
      color,
      absoluteBoundingBox: absolute,
      boxForAnnotator: {
        x: minX,
        y: minY,
        width: maxX - minX,
        height: maxY - minY,
        label: annotation.label,
        color,
        normalized: false,
      },
    };
  }

  private measureBoundingBoxCoordinates(
    boundingBox: BoundingBoxCorners,
    imageWidth: number,
    imageHeight: number
  ): {
    absolute: BoundingBoxCorners;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  } {
    const convertCorner = (corner: { x: number; y: number }): { x: number; y: number } => {
      if (corner.x < 0 || corner.y < 0) {
        throw new Error('Bounding box coordinates must be non-negative.');
      }
      return corner;
    };

    const absolute: BoundingBoxCorners = {
      topLeft: convertCorner(boundingBox.topLeft),
      topRight: convertCorner(boundingBox.topRight),
      bottomRight: convertCorner(boundingBox.bottomRight),
      bottomLeft: convertCorner(boundingBox.bottomLeft),
    };

    const minX = Math.min(absolute.topLeft.x, absolute.bottomLeft.x);
    const maxX = Math.max(absolute.topRight.x, absolute.bottomRight.x);
    const minY = Math.min(absolute.topLeft.y, absolute.topRight.y);
    const maxY = Math.max(absolute.bottomLeft.y, absolute.bottomRight.y);

    if (maxX <= minX || maxY <= minY) {
      throw new Error('Bounding box coordinates must define a positive area.');
    }

    if (maxX > imageWidth || maxY > imageHeight) {
      throw new Error('Bounding box coordinates exceed image dimensions.');
    }

    return { absolute: { ...absolute, normalized: false }, minX, minY, maxX, maxY };
  }

  private buildTextFrames(spans: ResolvedTextSpan[], fileContent: string): FileFrame[] {
    const baseTimestamp = Date.now();
    return spans.map((span, index) => ({
      type: 'file',
      operation: 'read',
      summary: this.buildTextFrameSummary(span),
      before: null,
      after: fileContent,
      diff: null,
      metadata: {
        textSpan: {
          id: span.id,
          label: span.label,
          color: span.color,
          startLine: span.startLine,
          endLine: span.endLine,
          startColumn: span.startColumn,
          endColumn: span.endColumn,
          displayLines: span.displayLines,
          snippet: span.snippet,
        },
      },
      timestamp: baseTimestamp + index,
    }));
  }

  private buildTextFrameSummary(span: ResolvedTextSpan): string {
    const range = this.formatLineRange(span);
    return range ? `Highlighted ${span.label}${range}` : `Highlighted ${span.label}`;
  }

  private buildImageAnnotationReason(annotations: ProcessedImageAnnotation[]): string {
    if (!annotations.length) {
      return 'Annotated asset region';
    }
    if (annotations.length === 1) {
      return `Annotated ${annotations[0].label}`;
    }
    return `Annotated ${annotations.length} regions`;
  }

  private buildTextAnnotationReason(spans: ResolvedTextSpan[]): string {
    if (!spans.length) {
      return 'Annotated text span';
    }
    if (spans.length === 1) {
      return `Annotated ${spans[0].label}`;
    }
    return `Annotated ${spans.length} text spans`;
  }

  private buildTextSpanMarkdown(spans: ResolvedTextSpan[]): string {
    return spans
      .map(span => {
        const range = this.formatLineRange(span) ?? '';
        const codeBlock = ['```', span.snippet, '```'].join('\n');
        return `**${span.label}${range}**\n\n${codeBlock}`;
      })
      .join('\n\n');
  }

  private formatLineRange(span: { startLine?: number; endLine?: number }): string | null {
    if (typeof span.startLine !== 'number' && typeof span.endLine !== 'number') {
      return null;
    }
    const start = span.startLine ?? span.endLine;
    const end = span.endLine ?? span.startLine ?? start;
    if (!start) {
      return null;
    }
    if (end && end !== start) {
      return ` (lines ${start}-${end})`;
    }
    return ` (line ${start})`;
  }

  private normalizeTextSpanArgs(span: TextSpanArgs, index: number): TextSpanArgs {
    if (!span || typeof span !== 'object') {
      throw new Error(`textSpans[${index}] must be an object.`);
    }

    const label = typeof span.label === 'string' ? span.label.trim() : '';
    if (!label) {
      throw new Error(`textSpans[${index}] requires a label.`);
    }

    const startLine = this.normalizeLineNumber(span.startLine);
    const endLine = this.normalizeLineNumber(span.endLine);
    const startChar = this.normalizeCharIndex(span.startChar);
    const endChar = this.normalizeCharIndex(span.endChar);

    if ((startChar !== undefined && endChar === undefined) || (endChar !== undefined && startChar === undefined)) {
      throw new Error(
        `textSpans[${index}] must include both startChar and endChar when providing character offsets.`
      );
    }

    const normalized: TextSpanArgs = {
      label,
      snippet:
        typeof span.snippet === 'string' && span.snippet.length > 0 ? span.snippet : undefined,
      startLine,
      endLine,
      startChar,
      endChar,
      color: span.color,
    };

    if (
      normalized.snippet === undefined &&
      normalized.startLine === undefined &&
      normalized.endLine === undefined &&
      normalized.startChar === undefined &&
      normalized.endChar === undefined
    ) {
      throw new Error(
        `textSpans[${index}] must include snippet text, line numbers, or character offsets.`
      );
    }

    return normalized;
  }

  private normalizeLineNumber(value?: number): number | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return undefined;
    }
    return Math.max(1, Math.floor(value));
  }

  private normalizeCharIndex(value?: number): number | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return undefined;
    }
    return Math.max(0, Math.floor(value));
  }

  private async resolveTextSpanAnnotations(
    spans: TextSpanArgs[] | undefined,
    absolutePath: string
  ): Promise<{ content: string; spans: ResolvedTextSpan[] }> {
    if (!spans || spans.length === 0) {
      return { content: '', spans: [] };
    }

    const fileContent = await fs.promises.readFile(absolutePath, 'utf8');
    const lines = fileContent.split(/\r?\n/);
    const lineStartOffsets = this.computeLineStartOffsets(fileContent);

    const resolvedSpans = spans.map((rawSpan, index) => {
      const span = this.normalizeTextSpanArgs(rawSpan, index);
      const snippetInfo = this.extractSnippetFromContent(
        fileContent,
        lines,
        lineStartOffsets,
        span,
        index
      );
      return {
        ...span,
        id: `text-${index}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        snippet: snippetInfo.snippet,
        displayLines: snippetInfo.displayLines,
        startLine: snippetInfo.startLine,
        endLine: snippetInfo.endLine,
        startColumn: snippetInfo.startColumn,
        endColumn: snippetInfo.endColumn,
      };
    });

    return { content: fileContent, spans: resolvedSpans };
  }

  private extractSnippetFromContent(
    content: string,
    lines: string[],
    lineStartOffsets: number[],
    span: TextSpanArgs,
    index: number
  ): {
    snippet: string;
    displayLines: string[];
    startLine?: number;
    endLine?: number;
    startColumn?: number;
    endColumn?: number;
  } {
    const totalLines = Math.max(1, lines.length);
    const buildDisplayLines = (
      startLine?: number,
      endLine?: number,
      fallback?: string[]
    ): string[] => {
      if (typeof startLine === 'number' && typeof endLine === 'number') {
        const previewStart = Math.max(1, startLine - TEXT_PREVIEW_CONTEXT_LINES);
        const previewEnd = Math.min(totalLines, endLine + TEXT_PREVIEW_CONTEXT_LINES);
        return lines.slice(previewStart - 1, previewEnd);
      }
      return fallback ?? [];
    };

    const hasLineRelativeOffsets =
      typeof span.startLine === 'number' &&
      typeof span.startChar === 'number' &&
      typeof span.endChar === 'number';

    if (hasLineRelativeOffsets) {
      const startLine = Math.max(
        1,
        Math.min(span.startLine as number, totalLines)
      );
      const endLine = Math.max(
        startLine,
        Math.min((span.endLine ?? span.startLine ?? startLine) as number, totalLines)
      );

      const startLineIndex = startLine - 1;
      const endLineIndex = endLine - 1;
      const startLineText = lines[startLineIndex] ?? '';
      const endLineText = lines[endLineIndex] ?? '';
      const startChar = Math.max(
        0,
        Math.min(span.startChar as number, startLineText.length)
      );
      const endChar = Math.max(0, Math.min(span.endChar as number, endLineText.length));
      const absoluteStart = (lineStartOffsets[startLineIndex] ?? 0) + startChar;
      const absoluteEnd = (lineStartOffsets[endLineIndex] ?? content.length) + endChar;
      if (absoluteEnd <= absoluteStart) {
        throw new Error(`textSpans[${index}] character offsets produced an empty snippet.`);
      }
      const snippet = content.slice(absoluteStart, absoluteEnd);
      if (!snippet.trim()) {
        throw new Error(`textSpans[${index}] character offsets produced an empty snippet.`);
      }
      return {
        snippet,
        displayLines: buildDisplayLines(startLine, endLine, snippet.split(/\r?\n/)),
        startLine,
        endLine,
        startColumn: startChar + 1,
        endColumn: endChar + 1,
      };
    }

    if (
      typeof span.startChar === 'number' &&
      typeof span.endChar === 'number' &&
      span.endChar > span.startChar
    ) {
      const clampedEnd = Math.min(span.endChar, content.length);
      const clampedStart = Math.min(span.startChar, clampedEnd);
      const snippet = content.slice(clampedStart, clampedEnd);
      if (!snippet) {
        throw new Error(`textSpans[${index}] character offsets produced an empty snippet.`);
      }
      const startLine = this.computeLineNumberAtIndex(content, clampedStart);
      const endLine = this.computeLineNumberAtIndex(content, clampedEnd);
      const startColumn = this.computeColumnNumber(lineStartOffsets, startLine - 1, clampedStart);
      const endColumn = this.computeColumnNumber(lineStartOffsets, endLine - 1, clampedEnd);
      return {
        snippet,
        displayLines: buildDisplayLines(startLine, endLine, snippet.split(/\r?\n/)),
        startLine,
        endLine,
        startColumn,
        endColumn,
      };
    }

    if (typeof span.startLine === 'number' || typeof span.endLine === 'number') {
      const startLine = Math.max(
        1,
        Math.min(span.startLine ?? span.endLine ?? 1, totalLines)
      );
      const endLine = Math.max(
        startLine,
        Math.min(span.endLine ?? span.startLine ?? startLine, totalLines)
      );
      const snippetLines = lines.slice(startLine - 1, endLine);
      const snippet = snippetLines.join('\n');
      if (!snippet.trim()) {
        throw new Error(`textSpans[${index}] line range produced an empty snippet.`);
      }
      return {
        snippet,
        displayLines: buildDisplayLines(startLine, endLine, snippetLines),
        startLine,
        endLine,
      };
    }

    if (span.snippet && span.snippet.trim()) {
      const snippet = span.snippet;
      const trimmedSnippet = snippet.trim();
      const normalizedSnippet = trimmedSnippet.length ? trimmedSnippet : snippet;
      const matchIndex = content.indexOf(snippet);
      const fallbackIndex = matchIndex === -1 ? content.indexOf(normalizedSnippet) : matchIndex;
      const startLine =
        fallbackIndex >= 0 ? this.computeLineNumberAtIndex(content, fallbackIndex) : undefined;
      const endLine =
        fallbackIndex >= 0
          ? this.computeLineNumberAtIndex(content, fallbackIndex + normalizedSnippet.length)
          : undefined;
      const startColumn =
        fallbackIndex >= 0 && startLine
          ? this.computeColumnNumber(lineStartOffsets, startLine - 1, fallbackIndex)
          : undefined;
      const endColumn =
        fallbackIndex >= 0 && endLine
          ? this.computeColumnNumber(
              lineStartOffsets,
              endLine - 1,
              fallbackIndex + normalizedSnippet.length
            )
          : undefined;
      return {
        snippet,
        displayLines: buildDisplayLines(startLine, endLine, snippet.split(/\r?\n/)),
        startLine,
        endLine,
        startColumn,
        endColumn,
      };
    }

    throw new Error(
      `textSpans[${index}] must include snippet text, line numbers, or character offsets.`
    );
  }

  private computeLineStartOffsets(content: string): number[] {
    const offsets: number[] = [0];
    if (!content) {
      return offsets;
    }
    const newlineRegex = /\r?\n/g;
    let match: RegExpExecArray | null;
    while ((match = newlineRegex.exec(content)) !== null) {
      offsets.push(match.index + match[0].length);
    }
    return offsets;
  }

  private computeLineNumberAtIndex(content: string, index: number): number {
    if (index <= 0) {
      return 1;
    }
    const clampedIndex = Math.min(index, content.length);
    const prefix = content.slice(0, clampedIndex);
    if (!prefix) {
      return 1;
    }
    return prefix.split(/\r?\n/).length;
  }

  private computeColumnNumber(
    lineStartOffsets: number[],
    lineIndex: number,
    absoluteIndex: number
  ): number {
    const clampedLineIndex = Math.max(0, Math.min(lineIndex, lineStartOffsets.length - 1));
    const lineStart = lineStartOffsets[clampedLineIndex] ?? 0;
    const column = absoluteIndex - lineStart + 1;
    return column > 0 ? column : 1;
  }

  private async publishAnnotationLiveStream(params: {
    agentId?: string;
    sessionId?: string;
    annotationId: string;
    windowId: string;
    windowName: string;
    label?: string | null;
    streamKey?: string;
    frames: Array<VisualFrame | FileFrame>;
    imageAnnotations?: ProcessedImageAnnotation[];
    textSpans?: ResolvedTextSpan[];
  }): Promise<string | null> {
    const { agentId, sessionId } = params;
    if (!agentId || !sessionId) {
      return null;
    }

    const timestamp = Date.now();
    const streamKey = params.streamKey ?? params.windowId;
    const streamId = sanitizeForPath(`${params.annotationId}-${streamKey}`);
    const annotation: ToolAnnotation = {
      timestamp,
      toolReason:
        params.label || params.windowName
          ? `Annotated ${(params.label || params.windowName) ?? 'asset'}`
          : 'Annotated asset region',
      action: 'annotate',
      toolId: 'p1_file_annotate',
    };

    if (params.imageAnnotations?.length) {
      (annotation as ImageHighlightingAnnotation).imageAnnotations = params.imageAnnotations.map(
        annotation => ({
          id: annotation.id,
          label: annotation.label,
          color: annotation.color,
          absoluteBoundingBox: annotation.absoluteBoundingBox,
        })
      );
    }

    if (params.textSpans?.length) {
      (annotation as FileSpanTaggingAnnotation).textSpans = params.textSpans.map(span => ({
        id: span.id,
        label: span.label,
        color: span.color,
        startLine: span.startLine,
        endLine: span.endLine,
        startColumn: span.startColumn,
        endColumn: span.endColumn,
        snippet: span.snippet,
        displayLines: span.displayLines,
      }));
    }

    const snapshot: LiveStream = {
      streamId,
      sessionId,
      agentId,
      appId: WELL_KNOWN_APP_IDS.FILE,
      appName: 'Asset Annotation',
      windowId: params.windowId,
      windowName: params.windowName,
      timestamp,
      updatedAt: timestamp,
      status: 'ended',
      frames: params.frames,
      annotations: [annotation],
    };

    try {
      const liveStreamService = this.getLiveStreamControllerService();
      await liveStreamService.publishEvent(agentId, sessionId, snapshot);
      await liveStreamService.persistStreamSnapshot({
        agentId,
        sessionId,
        streamId,
        streamType: 'file',
        snapshot,
      });
      return streamId;
    } catch (error) {
      console.warn(
        '[FileAnnotateTool] Failed to publish annotation live stream:',
        error instanceof Error ? error.message : error
      );
      return null;
    }
  }
}
