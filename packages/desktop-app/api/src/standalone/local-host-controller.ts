import crypto from 'node:crypto';
import express from 'express';
import type { RuntimeApi } from '@aglit-ai/types';
import { readNativePhysicalHost } from '../services/user/local-host-hardware';
import { assertUnmanagedHostShellEnvironment } from './local-host-shell-profile';
import {
  hostControllerOperationPath,
  hostControllerSchemas,
  type HostControllerResult,
} from './local-host-controller-contract';
import {
  HostControllerAuthority,
  HostControllerError,
  createHostControllerAuthorizationMiddleware,
  matchesHostControllerSchema,
  type AuthorizedHostControllerOperation,
} from './local-host-controller-authorization';

/** Implemented by the approved host-resident process launcher, never HTTP input. */
export interface HostControllerLauncher {
  start(): Promise<HostControllerPendingShell>;
}
export interface HostControllerPendingShell {
  consentUrl: string;
  ready: Promise<HostControllerReadyShell>;
  dispose(): Promise<void>;
}
export interface HostControllerReadyShell {
  metadata: RuntimeApi.LocalHostShellMetadata;
  execute(
    request: RuntimeApi.LocalHostShellTargetRequest
  ): Promise<RuntimeApi.LocalHostShellTargetResult>;
}
type Binding = {
  bootstrapId: string;
  task: string;
  session: string;
  owner: string;
  email: string;
  expiresAt: number;
  handle: HostControllerPendingShell;
  ready?: HostControllerReadyShell;
  failed?: boolean;
  publicTargetId?: string;
  nativeTargetId?: string;
  expiryTimer?: NodeJS.Timeout;
};
function validateReady(ready: HostControllerReadyShell, binding: Binding): void {
  const metadata = ready.metadata;
  if (
    metadata?.surface !== 'isolated-local-host' ||
    metadata.host?.platform !== 'darwin' ||
    metadata.host?.provenance !== 'native-physical-host' ||
    !/^(MacBookPro|MacBookAir|MacBook|Macmini|MacPro|iMacPro|iMac|MacStudio|Mac)[0-9]+,[0-9]+$/.test(
      metadata.host.hardwareModel
    ) ||
    metadata.owner?.id !== binding.owner ||
    metadata.owner?.email?.toLowerCase() !== binding.email.toLowerCase() ||
    Object.keys(metadata.capabilities || {})
      .sort()
      .join(',') !== 'configuration,guestActivation,inference,onDevice,publishing' ||
    Object.values(metadata.capabilities).some(value => value !== false)
  ) {
    throw new HostControllerError(403, 'native_host_owner_binding_mismatch');
  }
}
/** One separately launched process, privately bound to its signed bootstrap owner/session. */
export class LocalHostController {
  private binding?: Binding;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;
  constructor(
    private readonly authority: HostControllerAuthority,
    private readonly launcher: HostControllerLauncher,
    private readonly clock = Date.now
  ) {}
  execute(operation: AuthorizedHostControllerOperation): Promise<HostControllerResult> {
    const run = this.queue.then(async (): Promise<HostControllerResult> => {
      if (this.disposed) throw new HostControllerError(503, 'host_controller_disposed');
      this.authority.take(operation);
      assertUnmanagedHostShellEnvironment();
      const now = this.clock();
      if (!Number.isSafeInteger(now) || now <= 0)
        throw new HostControllerError(503, 'controller_clock_unavailable');
      if (this.binding && this.binding.expiresAt <= now) await this.release();
      const { claims, request } = operation;
      if (
        this.binding &&
        (this.binding.task !== claims.task_id ||
          this.binding.session !== claims.session_id ||
          this.binding.owner !== claims.owner_id ||
          this.binding.email.toLowerCase() !== claims.owner_email.toLowerCase())
      )
        throw new HostControllerError(403, 'controller_session_owner_mismatch');
      if (request.action === 'start') {
        if (this.binding) throw new HostControllerError(409, 'owned_bootstrap_exists');
        await readNativePhysicalHost();
        this.authority.recheck(operation);
        assertUnmanagedHostShellEnvironment();
        const handle = await this.launcher.start();
        try {
          this.authority.recheck(operation);
          const consent = new URL(handle.consentUrl);
          if (
            consent.origin !== 'https://accounts.google.com' ||
            consent.username ||
            consent.password
          )
            throw new HostControllerError(503, 'invalid_host_consent_origin');
          const binding: Binding = {
            bootstrapId: crypto.randomUUID(),
            task: claims.task_id,
            session: claims.session_id,
            owner: claims.owner_id,
            email: claims.owner_email,
            expiresAt: claims.expires_at,
            handle,
          };
          this.binding = binding;
          binding.expiryTimer = setTimeout(
            () => {
              const release = this.queue.then(async () => {
                if (this.binding === binding) await this.release();
              });
              this.queue = release.catch(() => undefined);
            },
            Math.max(0, binding.expiresAt - this.clock())
          );
          binding.expiryTimer.unref();
          // No target registration until the actual native shell completes fresh owner OAuth.
          void handle.ready
            .then(ready => {
              validateReady(ready, binding);
              binding.ready = ready;
            })
            .catch(() => {
              binding.failed = true;
            });
          return {
            state: 'awaiting_owner',
            bootstrap_id: binding.bootstrapId,
            consent_url: handle.consentUrl,
          };
        } catch (error) {
          await handle.dispose();
          throw error;
        }
      }
      const binding = this.binding;
      if (!binding) throw new HostControllerError(404, 'controller_target_unavailable');
      if (binding.failed) {
        await this.release();
        throw new HostControllerError(403, 'native_host_owner_binding_mismatch');
      }
      if (request.action === 'register') {
        if (request.bootstrap_id !== binding.bootstrapId)
          throw new HostControllerError(404, 'controller_target_unavailable');
        if (!binding.ready) throw new HostControllerError(409, 'fresh_owner_sign_in_pending');
        if (!binding.publicTargetId) {
          validateReady(binding.ready, binding);
          const opened = await binding.ready.execute({ action: 'open' });
          this.authority.recheck(operation);
          if (
            opened.state !== 'open' ||
            opened.route !== '/setup/local-employee' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
              opened.target_id
            )
          ) {
            await this.release();
            throw new HostControllerError(503, 'native_registration_unavailable');
          }
          binding.nativeTargetId = opened.target_id;
          binding.publicTargetId = crypto.randomUUID();
        }
        return { state: 'registered', target_id: binding.publicTargetId };
      }
      if (!binding.ready || !binding.nativeTargetId || request.target_id !== binding.publicTargetId)
        throw new HostControllerError(404, 'controller_target_unavailable');
      validateReady(binding.ready, binding);
      if (request.action === 'close') {
        const targetId = binding.publicTargetId!;
        await this.release();
        return { state: 'closed', target_id: targetId };
      }
      const result = await binding.ready.execute({
        ...request,
        target_id: binding.nativeTargetId,
      });
      this.authority.recheck(operation);
      if (
        result.target_id !== binding.nativeTargetId ||
        result.state !== 'open' ||
        result.route !== '/setup/local-employee'
      )
        throw new HostControllerError(503, 'native_target_binding_mismatch');
      if (request.action === 'view') {
        if (!result.image_base64) throw new HostControllerError(503, 'native_capture_unavailable');
        return {
          state: 'viewed',
          target_id: binding.publicTargetId!,
          image_base64: result.image_base64,
        };
      }
      if (result.input_dispatched !== true)
        throw new HostControllerError(503, 'native_input_unavailable');
      return { state: 'clicked', target_id: binding.publicTargetId!, input_dispatched: true };
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async release(): Promise<void> {
    const binding = this.binding;
    this.binding = undefined;
    if (binding) {
      clearTimeout(binding.expiryTimer);
      await binding.handle.dispose();
    }
  }
  async dispose(): Promise<void> {
    this.disposed = true;
    await this.queue;
    await this.release();
  }
}
/** Entire controller surface passes through one pinned grant middleware before launch/lookup. */
export function createLocalHostControllerApp(
  authority: HostControllerAuthority,
  controller: LocalHostController
) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '')) {
      res.status(403).json({ error: 'physical_host_loopback_required' });
      return;
    }
    if (
      req.method !== 'POST' ||
      req.path !== hostControllerOperationPath ||
      Object.keys(req.query).length
    ) {
      res.status(400).json({ error: 'invalid_controller_route' });
      return;
    }
    next();
  });
  app.use(
    express.json({ limit: '1kb', strict: true }),
    createHostControllerAuthorizationMiddleware(authority)
  );
  app.post(hostControllerOperationPath, async (_req, res) => {
    try {
      const result = await controller.execute(res.locals.hostControllerOperation);
      if (!matchesHostControllerSchema(hostControllerSchemas.HostControllerResult, result))
        throw new HostControllerError(503, 'invalid_controller_result');
      res.json(result);
    } catch (error) {
      res.status(error instanceof HostControllerError ? error.status : 503).json({
        error: error instanceof HostControllerError ? error.message : 'host_controller_unavailable',
      });
    }
  });
  app.use(
    (_error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) =>
      res.status(400).json({ error: 'invalid_controller_input' })
  );
  return app;
}
