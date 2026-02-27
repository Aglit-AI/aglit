import type { Request, Response } from 'express';

import { BaseRouter, type BaseRouterConfig } from '../utils/base-router';

export interface PackageResourcesRouterDependencies {}

export function createPackageResourcesRouter(
  _deps?: PackageResourcesRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: config?.prefix || 'system/package-resources',
  });

  baseRouter.registerRoutes([
    {
      path: '/status',
      method: 'GET',
      handler: async (_req: Request, res: Response) => {
        res.json({
          success: true,
          available: false,
          reason: 'package resource import backend is not configured in this build',
        });
      },
    },
    {
      path: '/import',
      method: 'POST',
      handler: async (_req: Request, res: Response) => {
        res.status(501).json({
          success: false,
          error: 'Package resource import is not implemented on this desktop build yet.',
        });
      },
    },
  ]);

  return baseRouter.getRouter();
}

export default createPackageResourcesRouter;
