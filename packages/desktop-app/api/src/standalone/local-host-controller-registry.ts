import {
  canonicalControllerJson,
  HostControllerError,
  matchesHostControllerSchema,
} from './local-host-controller-authorization';
import {
  hostControllerSchemas,
  type HostControllerResult,
  type HostControllerSessionScope,
} from './local-host-controller-contract';
import type {
  HostSessionAuthorizer,
  HostSessionResourceRegistry,
} from './local-host-controller-session';

function identity(scope: HostControllerSessionScope): string {
  return canonicalControllerJson({ ...scope, issued_at: 0, expires_at: 0 });
}
type Entry = {
  scope: Readonly<HostControllerSessionScope>;
  context: unknown;
  execute: (context: unknown, request: unknown) => Promise<HostControllerResult>;
  revoke: () => Promise<void>;
  timer: NodeJS.Timeout;
  queue: Promise<unknown>;
};

/** Private nonproduction callback table. No resource URLs or canonical publication.
 * Only installed backend code can register; dispatch still requires live approval.
 * The trusted resolver is mandatory and cannot be replaced by caller IDs. */
export class IsolatedHostSessionCallbackRegistry implements HostSessionResourceRegistry {
  private readonly entries = new Map<string, Entry>();
  private disposed = false;
  constructor(
    private readonly authorize?: HostSessionAuthorizer,
    private readonly clock = Date.now
  ) {}

  private valid(scope: unknown): scope is HostControllerSessionScope {
    const now = this.clock();
    if (
      !matchesHostControllerSchema(hostControllerSchemas.HostControllerSessionScope, scope) ||
      !scope
    )
      return false;
    const value = scope as HostControllerSessionScope;
    return (
      Number.isSafeInteger(now) &&
      now > 0 &&
      value.issued_at <= now &&
      value.expires_at > now &&
      value.expires_at > value.issued_at &&
      value.expires_at - value.issued_at <= 300000
    );
  }
  async register(
    scope: Readonly<HostControllerSessionScope>,
    targetId: string,
    execute: Entry['execute'],
    context?: unknown,
    onRevoked?: Entry['revoke']
  ): Promise<{ unregister(): Promise<void> }> {
    if (this.disposed || !this.authorize || typeof onRevoked !== 'function')
      throw new HostControllerError(503, 'host_registry_adapters_required');
    if (
      !this.valid(scope) ||
      typeof execute !== 'function' ||
      !matchesHostControllerSchema(hostControllerSchemas.HostControllerSessionRegistration, {
        state: 'registered',
        target_id: targetId,
      })
    )
      throw new HostControllerError(400, 'invalid_host_registration');
    if (this.entries.has(targetId))
      throw new HostControllerError(409, 'host_target_already_registered');
    const live = await this.authorize(context);
    if (!this.valid(live) || identity(live) !== identity(scope))
      throw new HostControllerError(403, 'approved_host_registration_required');
    // Recheck after the resolver yields: shutdown, expiry, and duplicate registration can race.
    if (this.disposed || !this.valid(scope) || this.entries.has(targetId))
      throw new HostControllerError(409, 'host_registration_unavailable');
    const bound = Object.freeze({
      ...scope,
      expires_at: Math.min(scope.expires_at, live.expires_at),
    });
    const entry: Entry = {
      scope: bound,
      context,
      execute,
      revoke: onRevoked,
      timer: setTimeout(
        () => {
          void this.remove(targetId, entry, true).catch(() => undefined);
        },
        Math.max(0, bound.expires_at - this.clock())
      ),
      queue: Promise.resolve(),
    };
    entry.timer.unref();
    this.entries.set(targetId, entry);
    return { unregister: () => this.remove(targetId, entry, false) };
  }
  private async remove(targetId: string, entry: Entry, revoke: boolean): Promise<void> {
    if (this.entries.get(targetId) !== entry) return;
    this.entries.delete(targetId);
    clearTimeout(entry.timer);
    if (revoke) await entry.revoke();
  }
  private async checkOwner(targetId: string, entry: Entry): Promise<void> {
    try {
      const live = await this.authorize!(entry.context);
      if (
        this.entries.get(targetId) !== entry ||
        !this.valid(entry.scope) ||
        !this.valid(live) ||
        identity(live) !== identity(entry.scope)
      )
        throw new HostControllerError(403, 'host_registration_revoked');
      // A shorter live approval is effective immediately and may never extend this lease.
      if (live.expires_at < entry.scope.expires_at) {
        entry.scope = Object.freeze({ ...entry.scope, expires_at: live.expires_at });
        clearTimeout(entry.timer);
        entry.timer = setTimeout(
          () => {
            void this.remove(targetId, entry, true).catch(() => undefined);
          },
          Math.max(0, live.expires_at - this.clock())
        );
        entry.timer.unref();
      }
    } catch (error) {
      await this.remove(targetId, entry, true);
      throw error;
    }
  }
  dispatch(context: unknown, input: unknown): Promise<HostControllerResult> {
    if (
      !matchesHostControllerSchema(hostControllerSchemas.HostControllerRequest, input) ||
      !input ||
      typeof input !== 'object' ||
      !('target_id' in input)
    )
      return Promise.reject(new HostControllerError(400, 'invalid_registered_target_input'));
    const request = Object.freeze({ ...input }) as { target_id: string };
    const entry = this.entries.get(request.target_id);
    if (this.disposed || !entry)
      return Promise.reject(new HostControllerError(404, 'host_target_unavailable'));
    const run = entry.queue.then(async () => {
      await this.checkOwner(request.target_id, entry);
      const caller = await this.authorize!(context);
      if (!this.valid(caller) || identity(caller) !== identity(entry.scope))
        throw new HostControllerError(403, 'host_target_session_mismatch');
      // Validate original session again after authenticating the caller, before native work.
      await this.checkOwner(request.target_id, entry);
      const result = await entry.execute(context, request);
      if (result.state !== 'closed') {
        await this.checkOwner(request.target_id, entry);
        const refreshedCaller = await this.authorize!(context);
        if (!this.valid(refreshedCaller) || identity(refreshedCaller) !== identity(entry.scope))
          throw new HostControllerError(403, 'host_target_session_revoked');
        await this.checkOwner(request.target_id, entry);
      } else await this.remove(request.target_id, entry, false);
      return result;
    });
    entry.queue = run.catch(() => undefined);
    return run;
  }
  async dispose(): Promise<void> {
    this.disposed = true;
    const results = await Promise.allSettled(
      [...this.entries].map(([target, entry]) => this.remove(target, entry, true))
    );
    const failed = results.find(result => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  }
}
