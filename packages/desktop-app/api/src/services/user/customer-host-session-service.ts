import { randomUUID } from 'node:crypto';
import type { RuntimeApi } from '@aglit-ai/types';
import type { HostControllerSessionScope } from '../../standalone/local-host-controller-contract';
import {
  LocalHostShellTargetReceiver,
  LocalHostTargetError,
  parseLocalHostTargetRequest,
  type LocalHostNativeTarget,
} from '../../standalone/local-host-shell-target';

export interface CustomerHostPrincipal {
  ownerId: string;
  ownerEmail: string;
  oauthSessionId: string;
}
export interface CustomerHostBinding {
  hostBinding: string;
  buildSha256: string;
  configSha256: string;
}
export interface CustomerHostSessionSnapshot {
  taskId: string;
  requesterEmail: string;
  held: boolean;
}
export interface CustomerHostSessionAdapters {
  // Native binding and canonical storage only; none of these are caller request fields.
  binding(): Promise<CustomerHostBinding>;
  liveOwner(principal: CustomerHostPrincipal): Promise<void>;
  session(employeeId: string, sessionId: string): Promise<CustomerHostSessionSnapshot>;
  confirm(scope: Readonly<HostControllerSessionScope>, employeeId: string): Promise<boolean>;
  createTarget(
    principal: CustomerHostPrincipal,
    authorize: () => Promise<void>
  ): Promise<LocalHostNativeTarget>;
}
type Lease = {
  id: string;
  employeeId: string;
  principal: Readonly<CustomerHostPrincipal>;
  scope: Readonly<HostControllerSessionScope>;
  receiver: LocalHostShellTargetReceiver;
  timer: NodeJS.Timeout;
  checking: boolean;
};
const sameOwner = (a: CustomerHostPrincipal, b: CustomerHostPrincipal) =>
  a.ownerId === b.ownerId && a.ownerEmail === b.ownerEmail && a.oauthSessionId === b.oauthSessionId;
const id = /^[A-Za-z0-9._-]{1,128}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function parseCustomerHostRequest(input: unknown): RuntimeApi.CustomerHostSessionRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new LocalHostTargetError(400, 'invalid_customer_host_input');
  const fields = input as Record<string, unknown>;
  const keys = Object.keys(fields).sort().join(',');
  if (
    fields.action === 'approve' &&
    keys === 'action,employee_id,session_id' &&
    typeof fields.employee_id === 'string' &&
    id.test(fields.employee_id) &&
    typeof fields.session_id === 'string' &&
    id.test(fields.session_id)
  )
    return { action: 'approve', employee_id: fields.employee_id, session_id: fields.session_id };
  if (
    fields.action === 'execute' &&
    keys === 'action,lease_id,request' &&
    typeof fields.lease_id === 'string' &&
    uuid.test(fields.lease_id)
  )
    return {
      action: 'execute',
      lease_id: fields.lease_id,
      request: parseLocalHostTargetRequest(fields.request),
    };
  throw new LocalHostTargetError(400, 'invalid_customer_host_input');
}

/** Installed customer composition. No caller-supplied approval flags, owner or hardware. */
export class CustomerHostSessionService {
  private readonly leases = new Map<string, Lease>();
  private readonly cleanup = new Set<Promise<void>>();
  private confirming = false;
  private disposed = false;
  // Incremented synchronously by the canonical terminal hook, including while a dialog is pending.
  private pending?: { key: string; revoked: boolean };
  constructor(
    private readonly adapters: CustomerHostSessionAdapters,
    private readonly clock = Date.now
  ) {}
  private key(employeeId: string, sessionId: string) {
    return employeeId + ':' + sessionId;
  }
  private async checkSession(principal: CustomerHostPrincipal, employeeId: string, sessionId: string) {
    await this.adapters.liveOwner(principal);
    const snapshot = await this.adapters.session(employeeId, sessionId);
    await this.adapters.liveOwner(principal);
    if (
      !snapshot.taskId ||
      snapshot.held ||
      snapshot.requesterEmail?.toLowerCase() !== principal.ownerEmail
    )
      throw new LocalHostTargetError(403, 'active_owner_requested_session_required');
    if (this.disposed) throw new LocalHostTargetError(503, 'customer_host_runtime_disposed');
    return snapshot;
  }
  private async check(lease: Lease) {
    try {
      const now = this.clock();
      if (
        this.leases.get(lease.id) !== lease ||
        this.disposed ||
        !Number.isSafeInteger(now) ||
        now < lease.scope.issued_at ||
        now >= lease.scope.expires_at
      )
        throw new LocalHostTargetError(403, 'customer_host_lease_revoked');
      const snapshot = await this.checkSession(
        lease.principal,
        lease.employeeId,
        lease.scope.session_id
      );
      const binding = await this.adapters.binding();
      const refreshed = await this.checkSession(
        lease.principal,
        lease.employeeId,
        lease.scope.session_id
      );
      if (
        this.leases.get(lease.id) !== lease ||
        this.clock() >= lease.scope.expires_at ||
        snapshot.taskId !== lease.scope.task_id ||
        refreshed.taskId !== lease.scope.task_id ||
        binding.hostBinding !== lease.scope.host_binding ||
        binding.buildSha256 !== lease.scope.approved_build_sha256 ||
        binding.configSha256 !== lease.scope.approved_config_sha256
      )
        throw new LocalHostTargetError(403, 'customer_host_binding_changed');
    } catch (error) {
      // Detach immediately; do not await receiver disposal from its own authorization callback.
      this.revoke(lease);
      throw error;
    }
  }
  private revoke(lease: Lease) {
    if (this.leases.get(lease.id) !== lease) return;
    this.leases.delete(lease.id);
    clearInterval(lease.timer);
    const cleanup = lease.receiver.dispose().catch(() => undefined);
    this.cleanup.add(cleanup);
    void cleanup.finally(() => {
      this.cleanup.delete(cleanup);
    });
  }
  revokeSession(sessionId: string, employeeId?: string | null) {
    // Also invalidate in-flight confirmation when there is no lease yet.
    if (
      this.pending &&
      (employeeId
        ? this.pending.key === this.key(employeeId, sessionId)
        : this.pending.key.endsWith(':' + sessionId))
    )
      this.pending.revoked = true;
    for (const lease of this.leases.values())
      if (lease.scope.session_id === sessionId && (!employeeId || lease.employeeId === employeeId))
        this.revoke(lease);
  }
  async approve(
    principal: CustomerHostPrincipal,
    employeeId: string,
    sessionId: string
  ): Promise<RuntimeApi.CustomerHostSessionLease> {
    if (!id.test(employeeId) || !id.test(sessionId))
      throw new LocalHostTargetError(400, 'invalid_customer_session');
    if (this.confirming || this.leases.size >= 8)
      throw new LocalHostTargetError(409, 'customer_host_confirmation_pending');
    this.confirming = true;
    const key = this.key(employeeId, sessionId);
    const pending = { key, revoked: false };
    this.pending = pending;
    try {
      const original = await this.checkSession(principal, employeeId, sessionId);
      const binding = await this.adapters.binding();
      if (
        !/^[0-9a-f]{64}$/.test(binding.buildSha256) ||
        !/^[0-9a-f]{64}$/.test(binding.configSha256) ||
        !binding.hostBinding
      )
        throw new LocalHostTargetError(503, 'installed_host_binding_required');
      // Lease starts before confirmation; a delayed dialog cannot renew its lifetime.
      const now = this.clock();
      if (!Number.isSafeInteger(now) || now <= 0)
        throw new LocalHostTargetError(503, 'invalid_host_clock');
      const scope: Readonly<HostControllerSessionScope> = Object.freeze({
        host_binding: binding.hostBinding,
        approved_build_sha256: binding.buildSha256,
        approved_config_sha256: binding.configSha256,
        task_id: original.taskId,
        session_id: sessionId,
        owner_id: principal.ownerId,
        owner_email: principal.ownerEmail,
        issued_at: now,
        expires_at: now + 300000,
      });
      if (!(await this.adapters.confirm(scope, employeeId)))
        throw new LocalHostTargetError(403, 'customer_host_confirmation_denied');
      const latestBinding = await this.adapters.binding();
      const current = await this.checkSession(principal, employeeId, sessionId);
      if (
        pending.revoked ||
        this.clock() >= scope.expires_at ||
        current.taskId !== original.taskId ||
        JSON.stringify(latestBinding) !== JSON.stringify(binding)
      )
        throw new LocalHostTargetError(403, 'customer_host_confirmation_revoked');
      for (const existing of this.leases.values())
        if (existing.employeeId === employeeId && existing.scope.session_id === sessionId)
          this.revoke(existing);
      const owner = Object.freeze({ ...principal });
      const leaseId = randomUUID();
      let lease: Lease;
      const receiver = new LocalHostShellTargetReceiver(() =>
        this.adapters.createTarget(owner, () => this.check(lease))
      );
      const timer = setInterval(() => {
        if (lease.checking) return;
        lease.checking = true;
        void this.check(lease)
          .catch(() => undefined)
          .finally(() => {
            lease.checking = false;
          });
      }, 1000);
      timer.unref();
      lease = { id: leaseId, employeeId, principal: owner, scope, receiver, timer, checking: false };
      this.leases.set(leaseId, lease);
      return {
        lease_id: leaseId,
        expires_at: scope.expires_at,
        employee_id: employeeId,
        scope: { ...scope },
      };
    } finally {
      this.confirming = false;
      if (this.pending === pending) this.pending = undefined;
    }
  }
  async execute(
    principal: CustomerHostPrincipal,
    leaseId: string,
    request: RuntimeApi.LocalHostShellTargetRequest
  ) {
    const parsed = parseLocalHostTargetRequest(request);
    const lease = this.leases.get(leaseId);
    if (!lease) throw new LocalHostTargetError(404, 'customer_host_lease_unavailable');
    // Foreign failures deny only the caller, never revoke the owner's lease.
    if (!sameOwner(principal, lease.principal))
      throw new LocalHostTargetError(403, 'customer_host_owner_mismatch');
    await this.check(lease);
    const result = await lease.receiver.execute(principal.ownerId, parsed, () => this.check(lease));
    await this.check(lease);
    if (result.state === 'closed') this.revoke(lease);
    return result;
  }
  /** Trusted signer/resolver adapter can inspect only a live, originally approved owner binding. */
  async resolveScope(
    principal: CustomerHostPrincipal,
    leaseId: string
  ): Promise<Readonly<HostControllerSessionScope> | undefined> {
    const lease = this.leases.get(leaseId);
    if (!lease || !sameOwner(principal, lease.principal)) return undefined;
    await this.check(lease);
    return lease.scope;
  }
  async dispose() {
    this.disposed = true;
    const leases = [...this.leases.values()];
    for (const lease of leases) this.revoke(lease);
    await Promise.allSettled([...this.cleanup]);
  }
}
