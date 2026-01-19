import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';

import type { FileStorageManager } from '../services/core/file-storage-manager';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

/**
 * Detect MIME type from file magic bytes when extension is missing/unknown.
 * Returns undefined if type cannot be determined.
 */
async function detectMimeTypeFromContent(filePath: string): Promise<string | undefined> {
  try {
    const fd = await fs.promises.open(filePath, 'r');
    try {
      const buffer = Buffer.alloc(12);
      await fd.read(buffer, 0, 12, 0);

      // JPEG: FF D8 FF
      if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        return 'image/jpeg';
      }

      // PNG: 89 50 4E 47 0D 0A 1A 0A
      if (
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
      ) {
        return 'image/png';
      }

      // GIF: GIF87a or GIF89a
      if (
        buffer[0] === 0x47 &&
        buffer[1] === 0x49 &&
        buffer[2] === 0x46 &&
        buffer[3] === 0x38 &&
        (buffer[4] === 0x37 || buffer[4] === 0x39) &&
        buffer[5] === 0x61
      ) {
        return 'image/gif';
      }

      // WebP: RIFF....WEBP
      if (
        buffer[0] === 0x52 &&
        buffer[1] === 0x49 &&
        buffer[2] === 0x46 &&
        buffer[3] === 0x46 &&
        buffer[8] === 0x57 &&
        buffer[9] === 0x45 &&
        buffer[10] === 0x42 &&
        buffer[11] === 0x50
      ) {
        return 'image/webp';
      }

      // BMP: BM
      if (buffer[0] === 0x42 && buffer[1] === 0x4d) {
        return 'image/bmp';
      }

      // PDF: %PDF
      if (
        buffer[0] === 0x25 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x44 &&
        buffer[3] === 0x46
      ) {
        return 'application/pdf';
      }

      return undefined;
    } finally {
      await fd.close();
    }
  } catch {
    return undefined;
  }
}

export interface SessionAssetsRouterDependencies {
  storageManager: FileStorageManager;
}

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

export function createSessionAssetsRouter(
  deps: SessionAssetsRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    prefix: config?.prefix ?? 'session-assets',
    mode: config?.mode,
    baseURL: config?.baseURL,
    enableCSRF: false,
  });

  const serveAssetHandler = async (req: Request, res: Response) => {
    try {
      const { agentId, sessionId } = req.params;
      const rawAssetPath = (req.params as unknown as { assetPath?: string | string[] }).assetPath;

      verboseLog(
        `🔍 [SessionAssetsRouter] Request params:`,
        JSON.stringify({ agentId, sessionId, rawAssetPath, params: req.params }, null, 2)
      );

      const assetSegmentsSource = Array.isArray(rawAssetPath)
        ? rawAssetPath
        : typeof rawAssetPath === 'string'
          ? [rawAssetPath]
          : [];
      const relativeSegments = assetSegmentsSource
        .map(segment => decodeURIComponent(segment.trim()))
        .filter(Boolean);

      verboseLog(
        `🔍 [SessionAssetsRouter] Parsed segments:`,
        JSON.stringify({ relativeSegments }, null, 2)
      );

      if (!agentId || !sessionId || relativeSegments.length === 0) {
        return res.status(400).json({ error: 'Invalid session asset path' });
      }

      const sessionRoot = deps.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId],
        { ensureDirectory: false }
      );


      const relativeAssetPath = path.join(...relativeSegments);
      const assetPath = path.resolve(sessionRoot, relativeAssetPath);

      verboseLog(
        `🔍 [SessionAssetsRouter] Resolved paths:`,
        JSON.stringify({ sessionRoot, assetPath }, null, 2)
      );

      if (assetPath === sessionRoot) {
        return res.status(400).json({ error: 'Asset path must reference a file' });
      }

      if (!assetPath.startsWith(sessionRoot)) {
        console.warn(
          '⚠️ [SessionAssetsRouter] Path traversal attempt blocked',
          JSON.stringify({ assetPath, sessionRoot }, null, 2)
        );
        return res.status(403).json({ error: 'Access to the requested asset is forbidden' });
      }

      const parseNumericQuery = (value: unknown): number | null => {
        if (value === undefined || value === null) {
          return null;
        }
        if (typeof value === 'string' && value.trim().length > 0) {
          const parsed = Number.parseInt(value, 10);
          return Number.isFinite(parsed) ? parsed : null;
        }
        if (Array.isArray(value) && value.length > 0) {
          return parseNumericQuery(value[0]);
        }
        return null;
      };

      // Retry logic to handle race conditions during session teardown or async asset generation
      const maxRetries =
        parseNumericQuery((req.query as Record<string, unknown>).maxRetries) ??
        parseNumericQuery((req.query as Record<string, unknown>).retries) ??
        40;
      const retryDelay =
        parseNumericQuery((req.query as Record<string, unknown>).retryDelayMs) ??
        parseNumericQuery((req.query as Record<string, unknown>).delayMs) ??
        250; // ms

      let stat = null;
      let lastError = null;

      for (let attempt = 0; attempt < maxRetries; attempt++) {
        try {
          stat = await fs.promises.stat(assetPath);
          lastError = null;
          break;
        } catch (err: any) {
          lastError = err;
          if (attempt < maxRetries - 1 && retryDelay > 0) {
            await new Promise(resolve => setTimeout(resolve, retryDelay));
          }
        }
      }

      if (lastError) {
        if ((lastError as NodeJS.ErrnoException).code === 'ENOENT') {
          verboseLog(
            `⌛ [SessionAssetsRouter] Asset still processing`,
            JSON.stringify({ agentId, sessionId, assetPath, attemptCount: maxRetries }, null, 2)
          );
          // Set headers if method exists (IPC mock responses may not have setHeader)
          if (typeof res.setHeader === 'function') {
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('Retry-After', `${Math.max(1, Math.ceil((retryDelay || 1000) / 1000))}`);
          }
          return res.status(202).json({
            status: 'processing',
            message: 'Asset is still being prepared',
            retryDelayMs: retryDelay,
          });
        }
        console.warn(
          `⚠️ [SessionAssetsRouter] fs.stat error after ${maxRetries} attempts for ${assetPath}:`,
          lastError.message
        );
      }

      if (!stat || !stat.isFile()) {
        console.warn(
          '⚠️ [SessionAssetsRouter] Asset not found',
          JSON.stringify({ agentId, sessionId, assetPath, sessionRoot, statExists: !!stat, retriedTimes: maxRetries }, null, 2)
        );
        return res.status(404).json({ error: 'Asset not found' });
      }

      // Detect MIME type for files without extensions
      const ext = path.extname(assetPath).toLowerCase();
      let contentType: string | undefined;
      if (!ext || ext === '.') {
        contentType = await detectMimeTypeFromContent(assetPath);
        verboseLog(
          `🔍 [SessionAssetsRouter] Detected MIME type from content:`,
          JSON.stringify({ assetPath, contentType }, null, 2)
        );
      }

      // Build headers with detected content type if available
      const headers: Record<string, string> = {
        'Cache-Control': 'private, max-age=60',
      };
      if (contentType) {
        headers['Content-Type'] = contentType;
      }

      res.sendFile(
        relativeAssetPath,
        {
          root: sessionRoot,
          headers,
        },
        error => {
          if (error) {
            // Request aborted errors are expected for live streams (browser cancels when new frame arrives)
            const isAborted = error.message === 'Request aborted' || (error as any).code === 'ECONNABORTED';

            if (isAborted) {
              // Only log aborted requests at verbose level since they're expected for live streams
              verboseLog(
                '🔄 [SessionAssetsRouter] Request aborted (likely new frame superseded this one):',
                JSON.stringify({ agentId, sessionId, assetPath }, null, 2)
              );
            } else {
              // Log unexpected errors normally
              console.error(
                '❌ [SessionAssetsRouter] sendFile error:',
                error,
                JSON.stringify({ agentId, sessionId, assetPath }, null, 2)
              );
            }

            if (!res.headersSent) {
              const status = typeof (error as any).status === 'number' ? (error as any).status : 500;
              res.status(status).json({ error: error.message || 'Failed to load asset' });
            }
          }
        }
      );
    } catch (error) {
      console.error('❌ [SessionAssetsRouter] Failed to serve asset:', error);
      res.status(500).json({ error: 'Failed to load session asset' });
    }
  };

  baseRouter.registerRoutes([
    {
      // Note: Using /*assetPath syntax for path-to-regexp v8+ compatibility
      path: '/:agentId/:sessionId/*assetPath',
      method: 'GET',
      handler: serveAssetHandler,
      requireCSRF: false,
    },
  ]);

  return baseRouter.getRouter();
}
