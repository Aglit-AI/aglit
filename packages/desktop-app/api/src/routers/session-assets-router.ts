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
      const assetSegmentsSource = Array.isArray(rawAssetPath)
        ? rawAssetPath
        : typeof rawAssetPath === 'string'
          ? [rawAssetPath]
          : [];
      const relativeSegments = assetSegmentsSource
        .map(segment => decodeURIComponent(segment.trim()))
        .filter(Boolean);

      if (!agentId || !sessionId || relativeSegments.length === 0) {
        return res.status(400).json({ error: 'Invalid session asset path' });
      }

      const sessionRoot = deps.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId],
        { ensureDirectory: true }
      );


      const assetPath = path.resolve(sessionRoot, ...relativeSegments);
      if (assetPath === sessionRoot) {
        return res.status(400).json({ error: 'Asset path must reference a file' });
      }

      if (!assetPath.startsWith(sessionRoot)) {
        return res.status(403).json({ error: 'Access to the requested asset is forbidden' });
      }

      const stat = await fs.promises
        .stat(assetPath)
        .catch(() => null);

      if (!stat || !stat.isFile()) {
        console.warn(
          '⚠️ [SessionAssetsRouter] Asset not found',
          JSON.stringify({ agentId, sessionId, assetPath, sessionRoot }, null, 2)
        );
        return res.status(404).json({ error: 'Asset not found' });
      }

      res.sendFile(assetPath, {
        headers: {
          'Cache-Control': 'private, max-age=60',
        },
      });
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
