import {
  canonicalControllerJson,
  HostControllerAuthority,
  HostControllerError,
  matchesHostControllerSchema,
} from './local-host-controller-authorization';
import {
  hostControllerSchemas,
  type HostControllerRequest,
  type HostControllerResult,
  type HostControllerSessionScope,
} from './local-host-controller-contract';
import type { ProtectedHostControllerIssuer } from './local-host-controller-issuer';
import type { LocalHostController } from './local-host-controller';

function sessionIdentity(value: HostControllerSessionScope): string {
  return canonicalControllerJson({ ...value, issued_at: 0, expires_at: 0 });
}

/** Trusted backend adapter resolves live principal AND explicit reviewed host approval.
 * Context is opaque backend invocation state; IDs/roles from a tool request are not authority. */
export type HostSessionAuthorizer = (
  context: unknown
) => Promise<HostControllerSessionScope | undefined>;
/** Implemented only by the canonical authenticated session resource runtime.
 * Must enforce scope ownership before invoking the handler; no URL fabrication here. */
export interface HostSessionResourceRegistry {
  register(
    scope: Readonly<HostControllerSessionScope>,
    targetId: string,
    execute: (context: unknown, request: unknown) => Promise<HostControllerResult>,
    context?: unknown,
    onRevoked?: () => Promise<void>
  ): Promise<{ unregister(): Promise<void> }>;
}

/** Unmounted host backend composition. Missing adapters disable it before signing or launching. */
export class HostControllerSessionBridge {
  private scope?: Readonly<HostControllerSessionScope>;
  private ownerContext?: unknown;
  private registration?: { unregister(): Promise<void> };
  private targetId?: string;
  private timer?: NodeJS.Timeout;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;
  private released = false;
  constructor(
    private readonly issuer: ProtectedHostControllerIssuer,
    private readonly pinnedPublicKey: string,
    private readonly authority: HostControllerAuthority,
    private readonly controller: LocalHostController,
    private readonly authorize?: HostSessionAuthorizer,
    private readonly registry?: HostSessionResourceRegistry,
    private readonly clock = Date.now
  ) {}
  private validScope(raw: unknown): raw is HostControllerSessionScope {
    const now = this.clock();
    if (!matchesHostControllerSchema(hostControllerSchemas.HostControllerSessionScope, raw))
      return false;
    const scope = raw as HostControllerSessionScope;
    return (
      Number.isSafeInteger(now) &&
      now > 0 &&
      scope.issued_at <= now &&
      scope.expires_at > now &&
      scope.expires_at > scope.issued_at &&
      scope.expires_at - scope.issued_at <= 300000
    );
  }
  private async checkOwner(): Promise<void> {
    if (this.disposed) throw new HostControllerError(503, 'host_session_bridge_disposed');
    if (!this.scope) return;
    try {
      const live = await this.authorize!(this.ownerContext);
      if (this.disposed) throw new HostControllerError(503, 'host_session_bridge_disposed');
      if (
        !this.validScope(this.scope) ||
        !this.validScope(live) ||
        sessionIdentity(live) !== sessionIdentity(this.scope)
      )
        throw new HostControllerError(403, 'host_session_owner_revoked');
      this.scope = Object.freeze({
        ...this.scope,
        expires_at: Math.min(this.scope.expires_at, live.expires_at),
      });
      clearTimeout(this.timer);
      this.timer = setTimeout(
        () => {
          void this.dispose().catch(() => undefined);
        },
        Math.max(0, this.scope.expires_at - this.clock())
      );
      this.timer.unref();
    } catch (error) {
      this.disposed = true;
      await this.release();
      throw error;
    }
  }
  execute(context: unknown, input: unknown): Promise<HostControllerResult> {
    const run = this.queue.then(async () => {
      if (this.disposed) throw new HostControllerError(503, 'host_session_bridge_disposed');
      if (!this.authorize || !this.registry)
        throw new HostControllerError(503, 'canonical_host_session_adapters_required');
      if (!matchesHostControllerSchema(hostControllerSchemas.HostControllerRequest, input))
        throw new HostControllerError(400, 'invalid_controller_input');
      const request = Object.freeze({ ...(input as HostControllerRequest) });
      // The original owner's loss revokes the target. A foreign caller's failure must
      // only deny that caller, otherwise guessed target/session IDs become a revoke API.
      await this.checkOwner();
      let raw: HostControllerSessionScope | undefined;
      try {
        raw = await this.authorize(context);
      } catch (error) {
        await this.checkOwner();
        throw error;
      }
      await this.checkOwner();
      const now = this.clock();
      if (
        !matchesHostControllerSchema(hostControllerSchemas.HostControllerSessionScope, raw) ||
        !Number.isSafeInteger(now) ||
        now <= 0 ||
        !raw ||
        raw.issued_at > now ||
        raw.expires_at <= now ||
        raw.expires_at <= raw.issued_at ||
        raw.expires_at - raw.issued_at > 300000
      ) {
        throw new HostControllerError(403, 'approved_live_host_session_required');
      }
      const scope = Object.freeze({ ...raw });
      if (this.scope) {
        if (sessionIdentity(scope) !== sessionIdentity(this.scope) || now >= this.scope.expires_at)
          throw new HostControllerError(403, 'host_session_binding_mismatch');
      }
      let bound = this.scope
        ? { ...scope, expires_at: Math.min(scope.expires_at, this.scope.expires_at) }
        : scope;
      // Pin the first principal before asynchronous native work; subsequent calls
      // cannot replace it or extend the original lease.
      if (!this.scope) {
        this.scope = Object.freeze({ ...bound });
        this.ownerContext = context;
      }
      await this.checkOwner();
      bound = { ...bound, expires_at: Math.min(bound.expires_at, this.scope!.expires_at) };
      const header = this.issuer.signApprovedRequest(
        bound,
        request,
        this.pinnedPublicKey,
        this.clock()
      );
      const result = await this.controller.execute(this.authority.authorize(header, request));
      await this.checkOwner();
      // Reauthorization after native work prevents publishing/returning a revoked target.
      let refreshed: HostControllerSessionScope | undefined;
      try {
        refreshed = await this.authorize(context);
      } catch (error) {
        this.disposed = true;
        await this.release();
        throw error;
      }
      const completedAt = this.clock();
      if (
        !refreshed ||
        !matchesHostControllerSchema(hostControllerSchemas.HostControllerSessionScope, refreshed) ||
        !Number.isSafeInteger(completedAt) ||
        completedAt <= 0 ||
        refreshed.issued_at > completedAt ||
        refreshed.expires_at <= completedAt ||
        refreshed.expires_at - refreshed.issued_at > 300000 ||
        bound.expires_at <= completedAt ||
        sessionIdentity(refreshed) !== sessionIdentity(scope)
      ) {
        this.disposed = true;
        await this.release();
        throw new HostControllerError(403, 'host_session_revoked_during_operation');
      }
      {
        this.scope = Object.freeze({
          ...scope,
          expires_at: Math.min(this.scope!.expires_at, bound.expires_at, refreshed.expires_at),
        });
        clearTimeout(this.timer);
        this.timer = setTimeout(
          () => {
            void this.dispose().catch(() => undefined);
          },
          Math.max(0, this.scope.expires_at - this.clock())
        );
        this.timer.unref();
      }
      if (result.state === 'registered' && !this.registration) {
        this.targetId = result.target_id;
        try {
          const registration = await this.registry.register(
            this.scope,
            result.target_id,
            (ctx, value) => {
              if (
                !matchesHostControllerSchema(hostControllerSchemas.HostControllerRequest, value) ||
                !value ||
                typeof value !== 'object'
              )
                return Promise.reject(
                  new HostControllerError(400, 'invalid_registered_target_input')
                );
              const operation = value as HostControllerRequest;
              if (!('target_id' in operation) || operation.target_id !== this.targetId)
                return Promise.reject(
                  new HostControllerError(403, 'registered_host_target_required')
                );
              return this.execute(ctx, operation);
            },
            context,
            async () => {
              this.disposed = true;
              await this.release();
            }
          );
          if (!registration || typeof registration.unregister !== 'function')
            throw new HostControllerError(503, 'canonical_host_registration_unavailable');
          this.registration = registration;
          await this.checkOwner();
          const registeredScope = await this.authorize(context);
          const registeredAt = this.clock();
          if (
            !matchesHostControllerSchema(
              hostControllerSchemas.HostControllerSessionScope,
              registeredScope
            ) ||
            !registeredScope ||
            !Number.isSafeInteger(registeredAt) ||
            registeredAt <= 0 ||
            registeredScope.issued_at > registeredAt ||
            registeredScope.expires_at <= registeredAt ||
            registeredScope.expires_at <= registeredScope.issued_at ||
            registeredScope.expires_at - registeredScope.issued_at > 300000 ||
            registeredAt >= this.scope.expires_at ||
            sessionIdentity(registeredScope) !== sessionIdentity(this.scope)
          )
            throw new HostControllerError(403, 'host_session_revoked_during_registration');
          // Registration may shorten approval; it must never renew the original lease.
          this.scope = Object.freeze({
            ...this.scope,
            expires_at: Math.min(this.scope.expires_at, registeredScope.expires_at),
          });
          clearTimeout(this.timer);
          this.timer = setTimeout(
            () => {
              void this.dispose().catch(() => undefined);
            },
            Math.max(0, this.scope.expires_at - this.clock())
          );
          this.timer.unref();
        } catch (error) {
          this.disposed = true;
          await this.release();
          throw error;
        }
      }
      if (result.state === 'closed') {
        this.disposed = true;
        await this.release();
      }
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    clearTimeout(this.timer);
    const registration = this.registration;
    this.registration = undefined;
    this.targetId = undefined;
    this.ownerContext = undefined;
    try {
      await registration?.unregister();
    } finally {
      await this.controller.dispose();
    }
  }
  async dispose(): Promise<void> {
    this.disposed = true;
    await this.queue;
    await this.release();
  }
}
