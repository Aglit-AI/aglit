import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';

import type { FileStorageManager } from '../services/core/file-storage-manager';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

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
          return res
            .status(202)
            .set('Cache-Control', 'no-store')
            .set('Retry-After', `${Math.max(1, Math.ceil((retryDelay || 1000) / 1000))}`)
            .json({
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

      res.sendFile(
        relativeAssetPath,
        {
          root: sessionRoot,
          headers: {
            'Cache-Control': 'private, max-age=60',
          },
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
      path: '/:agentId/:sessionId/*assetPath',
      method: 'GET',
      handler: serveAssetHandler,
      requireCSRF: false,
    },
  ]);

  return baseRouter.getRouter();
}
