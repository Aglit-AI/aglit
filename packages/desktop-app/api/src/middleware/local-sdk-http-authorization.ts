import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { admitCustomerHostPipelineExchange } from './customer-host-pipeline-admission';
import { admitCustomerGuestConsole, customerGuestConsoleDenialReason, CustomerGuestToolInputError } from './customer-guest-console-authorization';
import { admitLocalTerminalOperation, getTerminalOperation } from './terminal-operation-admission';
import type { NextFunction, Request, Response } from 'express';
import { container } from 'tsyringe';
import * as path from 'node:path';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { ANYWHERE_ACCESS_APPROVAL_HEADER, verifyAnywhereAccessApproval } from '../../../../host-setup-shared/src/native/anywhere-access-approval';
import { bindLocalSettingsApproval } from '../services/sdk/local-settings-approval';
import { RemoteRequestReplayGuard } from '../services/remote/remote-request-replay-guard';
import { REMOTE_ACCESS_API_PREFIX, RUNTIME_API_ROUTE_DEFS, matchRoute } from '@aglit-ai/types';

import { hasValidLocalSdkHttpAuthorization, markAuthenticatedLocalSdkRequest, getLocalSdkAuthorizationHeaders, LOCAL_SDK_HTTP_AUTHORIZATION_HEADER } from '../services/sdk/local-sdk-authorization';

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
        if (matched.operationId === 'updateAnywhereAccess') {
          const approval = verifyAnywhereAccessApproval(
            getLocalSdkAuthorizationHeaders()[LOCAL_SDK_HTTP_AUTHORIZATION_HEADER], req.body,
            req.headers[ANYWHERE_ACCESS_APPROVAL_HEADER]);
          const storage = container.resolve<FileStorageManager>('StorageManager');
          const guard = new RemoteRequestReplayGuard(path.join(storage.userDataPath, 'security', 'settings-approval-nonces'));
          await guard.cleanup();
          if (!await guard.claim(owner.deviceId, approval.nonce, approval.timestamp + 60000))
            throw Error('Local OS approval already consumed');
          await owner.assertCurrent();
          bindLocalSettingsApproval(req, req.body, approval.timestamp + 60000);
        }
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
