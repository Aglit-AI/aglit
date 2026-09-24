import type { NextFunction, Request, Response } from 'express';
import { REMOTE_ACCESS_API_PREFIX, RUNTIME_API_ROUTE_DEFS, matchRoute } from '@aglit-ai/types';

import { hasValidLocalSdkHttpAuthorization, markAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';

/** Consolidated deny-by-default boundary for metadata-bearing local SDK HTTP routes. */
export const requireLocalSdkHttpAuthorization = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (!hasValidLocalSdkHttpAuthorization(req.headers)) {
    res.status(401).json({ error: 'local_sdk_unauthorized' });
    return;
  }
  markAuthenticatedLocalSdkRequest(req);
  next();
};

/** Enforces OpenAPI-declared runtime security schemes before any matching route handler. */
export const runtimeApiAuthorization = (req: Request, res: Response, next: NextFunction): void => {
  const context = req.path.startsWith(REMOTE_ACCESS_API_PREFIX) ? 'remote' : undefined;
  const matched = matchRoute(req.method, req.path, context);
  if (!matched) {
    next();
    return;
  }
  const requiredSchemes = RUNTIME_API_ROUTE_DEFS[matched.operationId].security;
  if (!requiredSchemes.includes('localSdk')) {
    next();
    return;
  }
  requireLocalSdkHttpAuthorization(req, res, next);
};
