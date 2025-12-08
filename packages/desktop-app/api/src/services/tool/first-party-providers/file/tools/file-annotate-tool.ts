import {
  CallToolResult,
  LiveStream,
  ToolAnnotation,
  VisualFrame,
  WELL_KNOWN_APP_IDS,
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

interface AnnotateArgs {
  assetPath: string;
  boundingBox: {
    topLeft: { x: number; y: number };
    topRight: { x: number; y: number };
    bottomRight: { x: number; y: number };
    bottomLeft: { x: number; y: number };
  };
  label: string;
}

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
    return 'Highlight a region on an image or session asset using bounding box coordinates and attach explanatory text. Produces a live annotation stream card for reviewers.';
  }

  get shortDescription(): string {
    return 'Highlight evidence on an image asset';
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
    return {
      type: 'object' as const,
      properties: {
        assetPath: {
          type: 'string',
          description:
            'Session asset path (e.g., session-assets://agent/session/path.png or /session-assets/agent/session/path.png).',
        },
        boundingBox: {
          type: 'object',
          description:
            'Bounding box polygon defined by four corners in pixel coordinates relative to the original asset.',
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
          },
          required: ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'],
        },
        label: {
          type: 'string',
          description:
            'Caption describing the highlighted region (displayed beneath the annotation).',
        },
      },
      required: ['assetPath', 'boundingBox', 'label'],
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

      const { assetPath, boundingBox, label } = args;
      if (typeof label !== 'string' || !label.trim()) {
        throw new Error('Annotation label is required.');
      }

      this.validateBoundingBox(boundingBox);

      const { agentId, sessionId, relativeSegments, normalizedPath, absolutePath } =
        this.normalizeSessionAssetPath(assetPath, context);

      const stat = await fs.promises.stat(absolutePath).catch(() => null);
      if (!stat || !stat.isFile()) {
        throw new Error('Asset not found or is not a file.');
      }

      const sharp = require('sharp');
      const image = sharp(absolutePath);
      const metadata = await image.metadata();
      const imageWidth = metadata.width ?? 0;
      const imageHeight = metadata.height ?? 0;

      if (!imageWidth || !imageHeight) {
        throw new Error('Unable to determine image dimensions for asset.');
      }

      const corners = {
        topLeft: boundingBox.topLeft,
        topRight: boundingBox.topRight,
        bottomRight: boundingBox.bottomRight,
        bottomLeft: boundingBox.bottomLeft,
      };

      const minX = Math.min(corners.topLeft.x, corners.bottomLeft.x);
      const maxX = Math.max(corners.topRight.x, corners.bottomRight.x);
      const minY = Math.min(corners.topLeft.y, corners.topRight.y);
      const maxY = Math.max(corners.bottomLeft.y, corners.bottomRight.y);

      if (maxX <= minX || maxY <= minY) {
        throw new Error('Bounding box coordinates must define a positive area.');
      }

      if (maxX > imageWidth || maxY > imageHeight) {
        throw new Error('Bounding box coordinates exceed image dimensions.');
      }

      const normalizedPolygon = {
        topLeft: {
          x: corners.topLeft.x / imageWidth,
          y: corners.topLeft.y / imageHeight,
        },
        topRight: {
          x: corners.topRight.x / imageWidth,
          y: corners.topRight.y / imageHeight,
        },
        bottomRight: {
          x: corners.bottomRight.x / imageWidth,
          y: corners.bottomRight.y / imageHeight,
        },
        bottomLeft: {
          x: corners.bottomLeft.x / imageWidth,
          y: corners.bottomLeft.y / imageHeight,
        },
      };

      const boundingBoxForAnnotator: BoundingBox = {
        x: minX,
        y: minY,
        width: maxX - minX,
        height: maxY - minY,
        label,
        color: '#f5b342',
        normalized: false,
      };

      const baseSegments = relativeSegments.slice(0, -1);
      const originalFileName = relativeSegments[relativeSegments.length - 1];
      const { name: baseName } = path.parse(originalFileName);
      const annotationFileName = `${baseName}-annotation-${Date.now()}.png`;
      const annotationSegments = [...baseSegments, 'annotations', annotationFileName];

      const annotationAbsolutePath = this.getStorageManager().getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, ...annotationSegments],
        { ensureParent: true }
      );

      const annotator = new ImageAnnotator();
      await annotator.annotateImage(absolutePath, [boundingBoxForAnnotator], {
        outputPath: annotationAbsolutePath,
        boxColor: '#f5b342',
        boxThickness: 5,
        labelFontSize: 24,
      });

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

      const annotationId = `annotation-${Date.now().toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 8)}`;

      const annotationPayload = {
        annotationId,
        assetPath: normalizedPath,
        annotatedAssetPath: annotatedNormalizedPath,
        boundingBox: corners,
        normalizedBoundingBox: normalizedPolygon,
        label,
        text: label,
        imageWidth,
        imageHeight,
        timestamp: new Date().toISOString(),
        imageDataUrl: imageDataUrl ?? undefined,
      };

      if (context?.streamUpdate) {
        context.streamUpdate('image', annotationPayload);
      }

      await this.publishAnnotationLiveStream({
        agentId,
        sessionId,
        annotationId,
        annotatedAssetPath: annotatedNormalizedPath,
        originalFileName,
        label,
        imageWidth,
        imageHeight,
      });

      const resultContent: Array<{ type: string; text?: string; data?: string; mimeType?: string }> = [
        {
          type: 'text',
          text: `Highlighted evidence on asset ${originalFileName}. The annotation is now available in the live streams panel.`,
        },
      ];

      if (imageDataUrl) {
        resultContent.push({
          type: 'image',
          data: imageDataUrl,
          mimeType: 'image/png',
        });
      }

      return {
        content: resultContent,
        isError: false,
        _meta: {
          annotationId,
          assetPath: normalizedPath,
          annotatedAssetPath: annotatedNormalizedPath,
          imageDataUrl: imageDataUrl ?? undefined,
          imageWidth,
          imageHeight,
          boundingBox: corners,
          normalizedBoundingBox: normalizedPolygon,
        },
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

  private async publishAnnotationLiveStream(params: {
    agentId?: string;
    sessionId?: string;
    annotationId: string;
    annotatedAssetPath: string;
    originalFileName: string;
    label?: string | null;
    imageWidth: number;
    imageHeight: number;
  }) {
    const { agentId, sessionId } = params;
    if (!agentId || !sessionId) {
      return;
    }

    const timestamp = Date.now();
    const sanitizedId = sanitizeForPath(`${params.annotationId}-${params.annotatedAssetPath}`);
    const streamId = sanitizedId;
    const frame: VisualFrame = {
      type: 'visual',
      path: params.annotatedAssetPath,
      timestamp,
      captureWidth: params.imageWidth,
      captureHeight: params.imageHeight,
    };
    const annotation: ToolAnnotation = {
      timestamp,
      toolReason:
        params.label || params.originalFileName
          ? `Annotated ${(params.label || params.originalFileName) ?? 'asset'}`
          : 'Annotated asset region',
      action: 'annotate',
      toolId: 'p1_file_annotate',
    };

    const snapshot: LiveStream = {
      streamId,
      sessionId,
      agentId,
      appId: WELL_KNOWN_APP_IDS.FILE,
      appName: 'Asset Annotation',
      windowId: params.annotatedAssetPath,
      windowName: params.label || params.originalFileName || 'Annotation',
      timestamp,
      updatedAt: timestamp,
      status: 'ended',
      frames: [frame],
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
    } catch (error) {
      console.warn(
        '[FileAnnotateTool] Failed to publish annotation live stream:',
        error instanceof Error ? error.message : error
      );
    }
  }
}
