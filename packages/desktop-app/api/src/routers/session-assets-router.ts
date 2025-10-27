import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';

import type { FileStorageManager } from '../services/core/file-storage-manager';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

export interface SessionAssetsRouterDependencies {
  storageManager: FileStorageManager;
}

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

      console.log(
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

      console.log(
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


      const assetPath = path.resolve(sessionRoot, ...relativeSegments);

      console.log(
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

      // Retry logic to handle race conditions during session teardown
      const maxRetries = 3;
      const retryDelay = 50; // ms

      let stat = null;
      let lastError = null;

      for (let attempt = 0; attempt < maxRetries; attempt++) {
        try {
          stat = await fs.promises.stat(assetPath);
          lastError = null;
          break;
        } catch (err: any) {
          lastError = err;
          if (attempt < maxRetries - 1) {
            await new Promise(resolve => setTimeout(resolve, retryDelay));
          }
        }
      }

      if (lastError) {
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
        assetPath,
        {
          headers: {
            'Cache-Control': 'private, max-age=60',
          },
        },
        error => {
          if (error) {
            console.error(
              '❌ [SessionAssetsRouter] sendFile error:',
              error,
              JSON.stringify({ agentId, sessionId, assetPath }, null, 2)
            );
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
