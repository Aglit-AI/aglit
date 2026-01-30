import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { container } from 'tsyringe';

import { ScreenVisionService } from '../../../../vision/screen-vision-service';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  assertPathAllowedForRead,
  ensureTerminalSessionForFileOps,
  normalizeInputPath,
  resolveAbsoluteFilePath,
} from '../file-tool-service';

interface ImageToTextArgs {
  file_path: string;
  windowId?: string;
  downscaleWidth?: number | null;
}

export class ImageToTextTool {
  private storageManager = new FileStorageManager();
  private screenVisionService?: ScreenVisionService;

  get name(): string {
    return 'p1_file_image_to_text';
  }

  get id(): string {
    return 'p1_file_image_to_text';
  }

  private validateArgs(args: any): asserts args is ImageToTextArgs {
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
      args.downscaleWidth !== undefined &&
      args.downscaleWidth !== null &&
      typeof args.downscaleWidth !== 'number'
    ) {
      throw new Error('downscaleWidth must be a number or null when provided.');
    }

    const validImageExtensions = [
      '.jpg',
      '.jpeg',
      '.png',
      '.gif',
      '.bmp',
      '.webp',
      '.svg',
      '.tiff',
      '.ico',
    ];
    const fileExt = path.extname(args.file_path).toLowerCase();
    if (!validImageExtensions.includes(fileExt)) {
      throw new Error(
        `file_path must be an image file with one of these extensions: ${validImageExtensions.join(', ')}`
      );
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const executionId = `image-to-text-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    console.log(`🔤 [ImageToTextTool:${executionId}] Starting OCR for image: ${args?.file_path}`);

    let sessionId: string | undefined;
    let resolvedTerminalId: string | undefined;

    try {
      this.validateArgs(args);

      const { sessionId: ensuredSessionId, windowId } = await ensureTerminalSessionForFileOps(
        terminalService,
        context,
        args.windowId
      );
      const agentId = context?.agentId?.trim();
      if (!agentId) {
        throw new Error('Agent context is required to extract text from images.');
      }

      sessionId = ensuredSessionId;
      resolvedTerminalId = windowId;

      const normalizedPath = normalizeInputPath(args.file_path);
      if (!normalizedPath) {
        throw new Error('file_path cannot be empty after normalization.');
      }

      const absolutePath = resolveAbsoluteFilePath(normalizedPath, terminalService, windowId);
      assertPathAllowedForRead(terminalService, windowId, absolutePath);

      if (!fs.existsSync(absolutePath)) {
        throw new Error(`File not found: ${absolutePath}`);
      }

      const stats = fs.statSync(absolutePath);
      if (stats.isDirectory()) {
        throw new Error(`Cannot analyze directory: ${absolutePath}. Provide an image file.`);
      }

      const { outputDir, indexUri } = this.prepareOutputDirectory(agentId, sessionId, absolutePath);

      const service = this.getVisionService();
      const result = await service.analyzeScreenshot({
        imagePath: absolutePath,
        outputDir,
        downscaleWidth:
          args.downscaleWidth === null
            ? null
            : typeof args.downscaleWidth === 'number'
              ? args.downscaleWidth
              : undefined,
      });

      const payload = result.payload ?? { s: [0, 0], e: [] };
      const elements = Array.isArray(payload.e) ? payload.e : [];
      const text = elements
        .map(element => element?.t)
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        .join('\n')
        .trim();

      const responsePayload = {
        success: true,
        action: 'image_to_text',
        filePath: absolutePath,
        text,
        elements,
        elementCount: elements.length,
        size: payload.s,
        indexPath: result.indexPath,
        indexUri,
      };

      return {
        content: [{ type: 'text', text: JSON.stringify(responsePayload) }],
        isError: false,
        _meta: {
          ...responsePayload,
          sessionId,
          windowId: resolvedTerminalId,
        },
      };
    } catch (error: any) {
      console.error(`❌ [ImageToTextTool:${executionId}] Error extracting text:`, error);
      return {
        content: [
          {
            type: 'text',
            text: `image_to_text: ${args?.file_path}: ${error?.message ?? error}`,
          },
        ],
        isError: true,
        _meta: {
          sessionId,
          windowId: resolvedTerminalId,
          filePath: typeof args?.file_path === 'string' ? args.file_path : undefined,
          error: error?.message ?? String(error),
        },
      };
    }
  }

  private getVisionService(): ScreenVisionService {
    if (this.screenVisionService) {
      return this.screenVisionService;
    }
    try {
      this.screenVisionService = container.resolve(ScreenVisionService);
      return this.screenVisionService;
    } catch (error) {
      console.warn(
        '⚠️ [ImageToTextTool] ScreenVisionService unavailable via DI, falling back:',
        error
      );
      this.screenVisionService = new ScreenVisionService();
      return this.screenVisionService;
    }
  }

  private prepareOutputDirectory(
    agentId: string,
    sessionId: string,
    filePath: string
  ): {
    outputDir: string;
    indexUri: string;
  } {
    const baseName = path.basename(filePath, path.extname(filePath)) || 'image';
    const sanitizedBase = baseName.replace(/[^a-zA-Z0-9_-]+/g, '_') || 'image';
    const folderName = `${sanitizedBase}-${Date.now()}`;
    const relativeSegments = ['image-to-text', folderName];

    const outputDir = this.storageManager.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, ...relativeSegments],
      { ensureDirectory: true }
    );

    const indexUri = `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(
      sessionId
    )}/${relativeSegments.map(segment => encodeURIComponent(segment)).join('/')}/index.json`;

    return { outputDir, indexUri };
  }
}
