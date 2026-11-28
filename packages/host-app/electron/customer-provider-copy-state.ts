import type { FileStorageManager } from '../../host-setup-shared/src/contracts/customer-host-record-storage';
import { customerMacLocalProviders, type CustomerLocalProvider } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import type { CustomerLocalOsPrincipal } from '../../desktop-app/electron/customer-local-os-owner';
import { customerCodexCopyState } from './customer-codex-copy-state';

const namespace = 'customer-local-provider-copy-v1';
const hostNamespace = 'customer-local-provider-oauth-v1';
type HostSession = { kind: typeof hostNamespace; installationId: string; hostBinding: string;
  provider: CustomerLocalProvider; accountId: string };
type CopyRecord = { kind: typeof namespace; installationId: string; hostBinding: string; vmId: string;
  provider: CustomerLocalProvider; accountId: string; state: 'copying' | 'ready' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Deny-only refresh ownership. Mark before delivery: an interrupted handoff
 * must never make the host refresh a session the guest may already own. */
export function customerProviderCopyState(storage: Pick<FileStorageManager, 'get' | 'put'>) {
  const codex = customerCodexCopyState(storage);
  const scope = (owner: CustomerLocalOsPrincipal, provider: CustomerLocalProvider) => {
    if (owner.kind !== 'customer-local-os-v1' || !uuid.test(owner.installationId) ||
        typeof owner.hostBinding !== 'string' || !/^customer-mac:[a-f0-9]{64}$/.test(owner.hostBinding) ||
        !customerMacLocalProviders.includes(provider))
      throw Error('Original provider handoff scope required');
    return owner.installationId + ':' + provider;
  };
  const key = (owner: CustomerLocalOsPrincipal, vmId: string, provider: CustomerLocalProvider) => {
    scope(owner, provider);
    if (!/^aglit-[0-9a-f-]{36}$/.test(vmId)) throw Error('Original provider handoff scope required');
    return owner.installationId + ':' + vmId + ':' + provider;
  };
  const read = async (owner: CustomerLocalOsPrincipal, vmId: string, provider: CustomerLocalProvider): Promise<CopyRecord | null> => {
    const record = await storage.get<CopyRecord>(namespace, key(owner, vmId, provider));
    if (record !== null && (!record || typeof record !== 'object' || Array.isArray(record) ||
        Object.keys(record).sort().join(',') !== 'accountId,hostBinding,installationId,kind,provider,state,vmId' ||
        record.kind !== namespace || record.installationId !== owner.installationId || record.hostBinding !== owner.hostBinding ||
        record.vmId !== vmId || record.provider !== provider || !uuid.test(record.accountId) || !['copying', 'ready'].includes(record.state)))
      throw Error('Original provider handoff history changed');
    return record;
  };
  return {
    async ownsHostSession(owner: CustomerLocalOsPrincipal, provider: CustomerLocalProvider, accountId: string): Promise<boolean> {
      const record = await storage.get<HostSession>(hostNamespace, scope(owner, provider));
      if (record === null) return false;
      if (!record || typeof record !== 'object' || Array.isArray(record) ||
          Object.keys(record).sort().join(',') !== 'accountId,hostBinding,installationId,kind,provider' ||
          record.kind !== hostNamespace || record.installationId !== owner.installationId || record.hostBinding !== owner.hostBinding ||
          record.provider !== provider || !uuid.test(record.accountId)) throw Error('Original provider OAuth history changed');
      return record.accountId === accountId;
    },
    /** Called only after the native fresh OAuth operation succeeds. No unknown
     * cached credential is adopted as a new independent provider session. */
    async recordHostSession(owner: CustomerLocalOsPrincipal, provider: CustomerLocalProvider, accountId: string) {
      if (!uuid.test(accountId)) throw Error('Original provider account required');
      const id = scope(owner, provider);
      // Validate any existing record before replacing its correlation after a
      // user-approved fresh login. This does not revoke the former session.
      await this.ownsHostSession(owner, provider, accountId);
      await storage.put(hostNamespace, id, { kind: hostNamespace, installationId: owner.installationId,
        hostBinding: owner.hostBinding, provider, accountId } satisfies HostSession);
    },
    async state(owner: CustomerLocalOsPrincipal, vmId: string | undefined, provider: CustomerLocalProvider): Promise<'not-copied' | CopyRecord['state']> {
      scope(owner, provider);
      if (!vmId) return 'not-copied';
      if (provider === 'codex') { key(owner, vmId, provider); return codex.state(owner, vmId); }
      return (await read(owner, vmId, provider))?.state ?? 'not-copied';
    },
    async copyingAccountId(owner: CustomerLocalOsPrincipal, vmId: string, provider: CustomerLocalProvider): Promise<string | null> {
      key(owner, vmId, provider);
      if (provider === 'codex') return codex.copyingAccountId(owner, vmId);
      const record = await read(owner, vmId, provider);
      return record?.state === 'copying' ? record.accountId : null;
    },
    /** Correlation only; guest model admission still verifies its private login. */
    async readyAccountId(owner: CustomerLocalOsPrincipal, vmId: string, provider: CustomerLocalProvider): Promise<string | null> {
      key(owner, vmId, provider);
      if (provider === 'codex') return codex.readyAccountId(owner, vmId);
      const record = await read(owner, vmId, provider);
      if (record?.state === 'copying') throw Error('The original provider session handoff is uncertain; its guest login was preserved');
      return record?.accountId ?? null;
    },
    async record(owner: CustomerLocalOsPrincipal, vmId: string, provider: CustomerLocalProvider, accountId: string, state: CopyRecord['state']) {
      const id = key(owner, vmId, provider);
      if (!uuid.test(accountId) || !['copying', 'ready'].includes(state)) throw Error('Original provider account required');
      if (provider === 'codex') return codex.record(owner, vmId, accountId, state);
      const previous = await read(owner, vmId, provider);
      if (previous && previous.accountId !== accountId) throw Error('The mini computer already owns its original provider session');
      if (previous?.state === 'ready' && state === 'copying') return;
      await storage.put(namespace, id, { kind: namespace, installationId: owner.installationId, hostBinding: owner.hostBinding,
        vmId, provider, accountId, state } satisfies CopyRecord);
    },
  };
}
