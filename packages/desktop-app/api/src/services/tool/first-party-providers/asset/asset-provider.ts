/**
 * Asset Tools Provider
 * Provides tools for working with agent assets (PDFs, documents, etc.)
 */

import {
  CallToolResult,
  LiveStream,
  ToolAnnotation,
  VisualFrame,
  WELL_KNOWN_APP_IDS,
} from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';

import { BoundingBox, ImageAnnotator } from '../../../../utils/image-annotator';
import { AgentManagementService } from '../../../agent/agent-management-service';
import {
  findAssetInAgent,
  getAssetCacheDirectory,
  resolveAssetUri,
} from '../../../agent/agent-system-prompt-service';
import { PdfConversionService } from '../../../asset/pdf-conversion-service';
import { FileStorageManager } from '../../../core/file-storage-manager';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import { sanitizeStreamId } from '../../../live-stream/stream-snapshot-service';
import { ProviderTool, ToolExecutionContext } from '../../tool-provider-types';

@singleton()
export class AssetProvider {
  name = 'Asset';
  requiresAuth = false;

  constructor(
    @inject('AgentManagementService') private agentService: AgentManagementService,
    @inject('PdfConversionService') private pdfConversionService: PdfConversionService,
    @inject('StorageManager') private storageManager: FileStorageManager,
    @inject(LiveStreamControllerService)
    private liveStreamControllerService: LiveStreamControllerService
  ) {}

  getTools(): ProviderTool[] {
    const tools: ProviderTool[] = [
      {
        id: 'p1_asset_cite_from_asset',
        name: 'p1_asset_cite_from_asset',
        displayName: 'Cite from Asset',
        description:
          'Create a visual citation from a PDF or document asset. Highlights specific regions on a page with bounding boxes. The annotated image will be displayed to the user, showing exactly where the cited content appears in the source document. Use this tool when you need to reference specific passages or sections and want to provide visual proof of the citation.',
        shortDescription: 'Create visual citation with highlights from asset',
        categories: ['Asset', 'Citation'],
        providerId: 'p1',
        providerType: 'p1',
        providerName: 'asset',
        requiresAuth: false,
        autoExecute: true,
        inputSchema: {
          type: 'object',
          properties: {
            assetId: {
              type: 'string',
              description:
                'The label or URI of the asset to cite from (e.g., "Bible" or "bible.pdf"). This should match an asset defined in the agent configuration.',
            },
            pageNumber: {
              type: 'number',
              description:
                'The page number containing the citation (1-indexed). For PDFs, this is the actual page number in the document.',
            },
            boundingBoxes: {
              type: 'array',
              description:
                'Array of bounding boxes to highlight on the page. Each box marks a specific region of interest (like a verse or paragraph). Coordinates should be normalized (0-1) where 0,0 is top-left and 1,1 is bottom-right.',
              items: {
                type: 'object',
                properties: {
                  x: {
                    type: 'number',
                    description: 'X coordinate (0-1, normalized from left edge)',
                  },
                  y: {
                    type: 'number',
                    description: 'Y coordinate (0-1, normalized from top edge)',
                  },
                  width: {
                    type: 'number',
                    description: 'Width of the box (0-1, normalized)',
                  },
                  height: {
                    type: 'number',
                    description: 'Height of the box (0-1, normalized)',
                  },
                  label: {
                    type: 'string',
                    description:
                      'Optional label to display above the box (e.g., "Luke 21:2" or "Verse 3")',
                  },
                  color: {
                    type: 'string',
                    description:
                      'Optional color for the box (hex code like "#FF0000" or named color)',
                  },
                },
                required: ['x', 'y', 'width', 'height'],
              },
              minItems: 1,
            },
            citationContext: {
              type: 'string',
              description:
                'Text explanation of what is being cited. This provides context for the user about why this citation is relevant to their query.',
            },
          },
          required: ['assetId', 'pageNumber', 'boundingBoxes', 'citationContext'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' },
            imagePath: { type: 'string', description: 'Path to the annotated image' },
            imageDataUrl: {
              type: 'string',
              description: 'Base64 data URL of the annotated image',
            },
            metadata: {
              type: 'object',
              description: 'Additional citation metadata',
            },
          },
        },
      },
      {
        id: 'p1_asset_annotate_asset',
        name: 'p1_asset_annotate_asset',
        displayName: 'Annotate Session Asset',
        description:
          'Highlight a region on a session asset using bounding box coordinates and attach explanatory text. Produces a live annotation stream card for reviewers.',
        shortDescription: 'Highlight evidence on a session asset',
        categories: ['Asset', 'Annotation'],
        providerId: 'p1',
        providerType: 'p1',
        providerName: 'asset',
        requiresAuth: false,
        autoExecute: true,
        inputSchema: {
          type: 'object',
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
        },
        outputSchema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' },
            annotationId: { type: 'string' },
            assetPath: { type: 'string' },
            annotatedAssetPath: { type: 'string' },
            metadata: { type: 'object' },
          },
        },
      },
    ];

    return tools;
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    switch (toolName) {
      case 'p1_asset_cite_from_asset':
        return this.citeFromAsset(args, context);
      case 'p1_asset_annotate_asset':
        return this.annotateSessionAsset(args, context);

      default:
        throw new Error(`Unknown asset tool: ${toolName}`);
    }
  }

  private async citeFromAsset(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { assetId, pageNumber, boundingBoxes, citationContext } = args;

      if (!context?.agentId) {
        return {
          content: [
            {
              type: 'text',
              text: 'Error: No agent context available. Cannot access assets without agent information.',
            },
          ],
          isError: true,
        };
      }

      // Fetch agent configuration to get asset info
      const agent = await this.agentService.getAgent(context.agentId);
      if (!agent) {
        return {
          content: [
            {
              type: 'text',
              text: `Error: Agent ${context.agentId} not found.`,
            },
          ],
          isError: true,
        };
      }

      // Find the asset in the agent's configuration
      const asset = findAssetInAgent(agent, assetId);
      if (!asset) {
        return {
          content: [
            {
              type: 'text',
              text: `Error: Asset "${assetId}" not found in agent configuration. Available assets: ${agent.assets?.map(a => a.label).join(', ') || 'none'}`,
            },
          ],
          isError: true,
        };
      }

      // Resolve asset path
      const assetPath = resolveAssetUri(context.agentId, asset.uri);
      if (!fs.existsSync(assetPath)) {
        return {
          content: [
            {
              type: 'text',
              text: `Error: Asset file not found at ${assetPath}`,
            },
          ],
          isError: true,
        };
      }

      // Check if it's a PDF
      const isPdf = assetPath.toLowerCase().endsWith('.pdf');
      let sourceImagePath: string;

      if (isPdf) {
        // Convert PDF page to image
        const cacheDir = getAssetCacheDirectory(context.agentId, path.basename(assetPath));
        const pageInfo = await this.pdfConversionService.getOrCreatePageCache(
          assetPath,
          pageNumber,
          cacheDir,
          { format: 'png', dpi: 200 }
        );
        sourceImagePath = pageInfo.imagePath;
      } else {
        // For image files, use directly
        sourceImagePath = assetPath;
      }

      // Annotate the image with bounding boxes
      const annotator = new ImageAnnotator();
      const annotatedImagePath = await annotator.annotateImage(sourceImagePath, boundingBoxes, {
        boxColor: '#FF4444',
        boxThickness: 4,
        labelFontSize: 18,
      });

      // Convert to base64 data URL for streaming
      const imageDataUrl = await annotator.imageToBase64DataUrl(annotatedImagePath);

      // Stream the image to the frontend if streamUpdate is available
      if (context?.streamUpdate) {
        context.streamUpdate('asset_image_stream', {
          type: 'citation',
          assetId,
          assetLabel: asset.label,
          pageNumber,
          imagePath: annotatedImagePath,
          imageDataUrl,
          citationContext,
          boundingBoxes,
          timestamp: new Date().toISOString(),
        });
      }

      return {
        content: [
          {
            type: 'text',
            text: `✅ Citation created successfully!\n\n**Source:** ${asset.label} (Page ${pageNumber})\n\n**Context:** ${citationContext}\n\n**Highlights:** ${boundingBoxes.length} region(s) marked\n\nThe annotated image has been displayed above with the cited regions highlighted.`,
          },
          {
            type: 'image',
            data: imageDataUrl,
            mimeType: 'image/png',
          },
        ],
        isError: false,
        _meta: {
          toolName: 'cite_from_asset',
          asset: {
            id: assetId,
            label: asset.label,
            type: asset.type,
            uri: asset.uri,
          },
          citation: {
            pageNumber,
            boundingBoxes,
            context: citationContext,
            imagePath: annotatedImagePath,
          },
          timestamp: new Date().toISOString(),
        },
      };
    } catch (error) {
      console.error('[AssetProvider] Error in citeFromAsset:', error);
      return {
        content: [
          {
            type: 'text',
            text: `Error creating citation: ${error instanceof Error ? error.message : String(error)}`,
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
    // Pattern: /path/to/.aglit-ai/agents/{agentId}/sessions/{sessionId}/...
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

        // Use the original absolute path directly since it's already absolute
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

    const absolutePath = this.storageManager.getFullFilePath(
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

  private validateBoundingBox(boundingBox: any): asserts boundingBox is {
    topLeft: { x: number; y: number };
    topRight: { x: number; y: number };
    bottomRight: { x: number; y: number };
    bottomLeft: { x: number; y: number };
  } {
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

  private async annotateSessionAsset(
    args: Record<string, any>,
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

      const annotationAbsolutePath = this.storageManager.getFullFilePath(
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
          '[AssetProvider] Unable to convert annotated asset to base64 data URL:',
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

      const resultContent: CallToolResult['content'] = [
        {
          type: 'text',
          text: `✅ Highlighted evidence on asset ${originalFileName}. The annotation is now available in the live streams panel.`,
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
      console.error('[AssetProvider] Error in annotateSessionAsset:', error);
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
    const sanitizedId = sanitizeStreamId(`${params.annotationId}-${params.annotatedAssetPath}`);
    const streamId = `${sessionId}:asset:${sanitizedId}`;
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
      toolId: 'p1_asset_annotate_asset',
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
      await this.liveStreamControllerService.publishEvent(agentId, sessionId, snapshot);
      await this.liveStreamControllerService.persistStreamSnapshot({
        agentId,
        sessionId,
        streamId,
        streamType: 'file',
        snapshot,
      });
    } catch (error) {
      console.warn(
        '[AssetProvider] Failed to publish annotation live stream:',
        error instanceof Error ? error.message : error
      );
    }
  }
}
