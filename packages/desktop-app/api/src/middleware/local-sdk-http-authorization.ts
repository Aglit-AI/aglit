import { isSourceDevelopmentSdkRuntime } from '../../source-development-sdk-operator';
import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { admitCustomerHostPipelineExchange } from './customer-host-pipeline-admission';
import { admitCustomerGuestConsole, customerGuestConsoleDenialReason, CustomerGuestToolInputError } from './customer-guest-console-authorization';
import { admitLocalTerminalOperation, getTerminalOperation } from './terminal-operation-admission';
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
      void admitCustomerGuestConsole(req, res, matched.operationId, matched.params).then(async () => {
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
  // Optional native alternatives preserve existing browser access. An operation
  // that explicitly declares localSdk still requires it on local HTTP; encrypted
  // remote callers retain their independently authenticated channel instead.
  const requiredSchemes = definition.security;
  const explicitlyRequiresLocalSdk = requiredSchemes.includes('localSdkAuthorization') || requiredSchemes.includes('localSdk');
  if (definition.localSdkAlternative === true &&
      (context === 'remote' || !isSourceDevelopmentSdkRuntime() && !explicitlyRequiresLocalSdk && !Object.prototype.hasOwnProperty.call(req.headers, 'x-aglit-sdk-authorization'))) {
    next();
    return;
  }
  if (definition.localSdkAlternative !== true && !requiredSchemes.includes('localSdkAuthorization') && !requiredSchemes.includes('localSdk')) {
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
    void admitCustomerGuestConsole(req, res, matched.operationId, matched.params).then(() => {
      if (!req.aborted && !res.destroyed && !res.writableEnded) next();
    }).catch(error => {
      if (error instanceof CustomerGuestToolInputError) {
        if (!res.headersSent) res.status(400).json({ error: 'invalid_native_tool_input',
          details: 'Read p1_system view_action_input_schema for this action, then correct its arguments.' });
        else res.destroy();
        return;
      }
      try {
        console.error('[LocalSDK] Native console scope denied', {
          operationId: matched.operationId, reason: customerGuestConsoleDenialReason(error),
        });
      } catch { /* Diagnostic delivery cannot change the denial. */ }
      if (!res.headersSent) res.status(403).json({ error: 'customer_guest_console_scope_denied' }); else res.destroy();
    });
  });
};
