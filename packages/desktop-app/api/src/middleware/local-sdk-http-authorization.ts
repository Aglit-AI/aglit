import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { admitCustomerHostPipelineExchange } from './customer-host-pipeline-admission';
import { admitLocalSdkRequestScope } from './local-sdk-request-scope';
import { admitLocalTerminalOperation, getTerminalOperation } from './terminal-operation-admission';
import type { NextFunction, Request, Response } from 'express';
import { REMOTE_ACCESS_API_PREFIX, RUNTIME_API_ROUTE_DEFS, matchRoute } from '@aglit-ai/types';

import { hasValidLocalSdkHttpAuthorization, isAuthenticatedLocalSdkRequest, markAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';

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

// Express routes without regard to letter case or a trailing slash, and answers HEAD from a
// GET handler; matchRoute is exact. A respelled path must never reach a handler that its
// declared path protects, so any such spelling of a declared route is refused.
const escapeRouteSegment = (segment: string): string => segment.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');
const declaredRouteSpellings = (Object.keys(RUNTIME_API_ROUTE_DEFS) as (keyof typeof RUNTIME_API_ROUTE_DEFS)[]).map(operationId => {
  const definition = RUNTIME_API_ROUTE_DEFS[operationId];
  const segments = definition.expressPath.split('/').map((segment: string) =>
    segment.startsWith(':') ? '[^/]+' : escapeRouteSegment(segment));
  return { method: definition.method as string, pattern: new RegExp('^' + segments.join('/+') + '/*$', 'i') };
});
const isRespelledDeclaredRoute = (method: string, path: string): boolean => {
  const localPath = path.toLowerCase().startsWith(REMOTE_ACCESS_API_PREFIX.toLowerCase())
    ? path.slice(REMOTE_ACCESS_API_PREFIX.length) : path;
  return declaredRouteSpellings.some(route => route.method === method && route.pattern.test(localPath));
};

// The local HTTP API serves settings, security sessions, tool files and account state under
// these prefixes, mostly on routes the OpenAPI does not declare (runtimeApiAuthorization passes
// those through). The runtime supervisor already demands the local SDK credential for the same
// prefixes on its stable port (requiresLocalSdkAuthorization); a generation's own port and
// unsupervised Dev must not answer them without it. The app window uses IPC, never this path.
const LOCAL_SDK_PREFIXES = /^\/(?:system|user|agents|api\/agents)(?:\/|$)/i;
// Browser redirects carry no credential; their OAuth state is the check.
const BROWSER_OAUTH_PATHS = /^\/user\/oauth\/[^/]+\/(?:authorize|callback)\/*$/i;

/** Mount on the local API servers only, after runtimeApiAuthorization. Not the remote server. */
export const localApiPrefixAuthorization = (req: Request, res: Response, next: NextFunction): void => {
  if (req.method.toUpperCase() === 'OPTIONS' || isAuthenticatedLocalSdkRequest(req) ||
      !LOCAL_SDK_PREFIXES.test(req.path) || BROWSER_OAUTH_PATHS.test(req.path)) {
    next();
    return;
  }
  if (!hasValidLocalSdkHttpAuthorization(req.headers)) {
    console.warn('[LocalSDK] Refused an unauthenticated local API request', { method: req.method, path: req.path });
    res.status(401).json({ error: 'local_sdk_unauthorized' });
    return;
  }
  // Only a presence check. Do not mark the request: handlers that grant SDK-operator powers
  // keep relying on runtimeApiAuthorization's scoped admission for declared routes.
  next();
};

/** Enforces OpenAPI-declared runtime security schemes before any matching route handler. */
export const runtimeApiAuthorization = (req: Request, res: Response, next: NextFunction): void => {
  const context = req.path.startsWith(REMOTE_ACCESS_API_PREFIX) ? 'remote' : undefined;
  const method = req.method.toUpperCase() === 'HEAD' ? 'GET' : req.method.toUpperCase();
  const matched = matchRoute(method, req.path, context);
  if (!matched) {
    if (isRespelledDeclaredRoute(method, req.path)) {
      console.warn('[LocalSDK] Refused a respelled declared route', { method: req.method, path: req.path });
      res.status(404).json({ error: 'route_not_found' });
      return;
    }
    next();
    return;
  }
  const terminalOperation = getTerminalOperation(req.method, context === 'remote' ? req.path.slice(REMOTE_ACCESS_API_PREFIX.length) : req.path);
  if (terminalOperation) {
    // Remote operations inherit the consolidated encrypted viewer boundary.
    // Its OAuth alternative must never be replaced by a local SDK credential.
    if (context === 'remote') { next(); return; }
    requireLocalSdkHttpAuthorization(req, res, async error => {
      if (error) { next(error); return; }
      try { await admitLocalTerminalOperation(req, terminalOperation); next(); }
      catch { res.status(403).json({ error: 'terminal_scope_denied' }); }
    });
    return;
  }
  const definition = RUNTIME_API_ROUTE_DEFS[matched.operationId];
  if (definition.desktopSettingsOnly) {
    if (context === 'remote') { res.status(403).json({ error: 'desktop_agent_settings_required' }); return; }
    requireLocalSdkHttpAuthorization(req, res, error => {
      if (error) { next(error); return; }
      void admitLocalSdkRequestScope(req, res, matched.operationId, matched.params).then(async () => {
        const owner = customerGuestConsoleReceipt(req);
        if (!owner) throw new Error('Original desktop owner required');
        await owner.assertCurrent();
        if (!req.aborted && !res.destroyed && !res.writableEnded) next();
      }).catch(() => { if (!res.headersSent) res.status(403).json({ error: 'desktop_agent_settings_required' }); });
    });
    return;
  }
  if (definition.rejectUnknownQuery && Object.keys(req.query).some(key => !definition.queryParams.includes(key))) {
    res.status(400).json({ error: 'unknown_query_parameter' });
    return;
  }
  if (definition.rejectUnknownQuery && Object.values(req.query).some(value => typeof value !== 'string')) {
    res.status(400).json({ error: 'malformed_query_parameter' });
    return;
  }
  // The remote router authenticates, authorizes and encrypts this request through
  // its channel boundary. Local SDK credentials are not a second remote identity.
  if (context === 'remote') {
    next();
    return;
  }
  const requiredSchemes = definition.security;
  const explicitlyRequiresLocalSdk = requiredSchemes.includes('localSdkAuthorization') || requiredSchemes.includes('localSdk');
  if (!explicitlyRequiresLocalSdk && !(definition.localSdkAlternative &&
      Object.prototype.hasOwnProperty.call(req.headers, 'x-aglit-sdk-authorization'))) {
    // OAuth and signed viewer operations require their remote channel boundary.
    // Their declaration must not become an unauthenticated local route.
    if (requiredSchemes.length > 0) {
      res.status(403).json({ error: 'runtime_authorization_scope_required' });
      return;
    }
    next();
    return;
  }
  requireLocalSdkHttpAuthorization(req, res, error => {
    if (error) { next(error); return; }
    // Local enrollment scope is enforced before handlers, never by claimed UI IDs.
    if (matched.operationId === 'exchangeCustomerHostPipelines') {
      if (!definition.nativeMainOnly) { res.status(403).json({ error: 'original_host_pipeline_scope_denied' }); return; }
      void admitCustomerHostPipelineExchange(req).then(() => {
        if (!req.aborted && !res.destroyed && !res.writableEnded) next();
      }).catch(() => {
        if (!res.headersSent) res.status(403).json({ error: 'original_host_pipeline_scope_denied' }); else res.destroy();
      });
      return;
    }
    void admitLocalSdkRequestScope(req, res, matched.operationId, matched.params).then(() => {
      if (!req.aborted && !res.destroyed && !res.writableEnded) next();
    }).catch(() => {
      try {
        console.error('[LocalSDK] Request identity or record scope denied', {
          operationId: matched.operationId,
        });
      } catch { /* Diagnostic delivery cannot change the denial. */ }
      if (!res.headersSent) res.status(403).json({ error: 'local_sdk_request_scope_denied' }); else res.destroy();
    });
  });
};
