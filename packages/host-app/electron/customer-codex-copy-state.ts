import type { FileStorageManager } from '../../host-setup-shared/src/contracts/customer-host-record-storage';
import type { CustomerLocalOsPrincipal } from '../../desktop-app/electron/customer-local-os-owner';

const namespace = 'customer-local-codex-copy-v1';
type CopyRecord = { kind: typeof namespace; installationId: string; hostBinding: string; vmId: string;
  accountId: string; state: 'copying' | 'ready' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Deny-only history of the actual native copy. It grants no guest access and
 * never treats a host vault rotation as replacement of an existing guest login. */
export function customerCodexCopyState(storage: Pick<FileStorageManager, 'get' | 'put'>) {
  const key = (owner: CustomerLocalOsPrincipal, vmId: string) => {
    if (owner.kind !== 'customer-local-os-v1' || !uuid.test(owner.installationId) || !/^aglit-[0-9a-f-]{36}$/.test(vmId))
      throw new Error('Original Codex copy scope required');
    return owner.installationId + ':' + vmId;
  };
  const read = async (owner: CustomerLocalOsPrincipal, vmId: string): Promise<CopyRecord | null> => {
    const record = await storage.get<CopyRecord>(namespace, key(owner, vmId));
    if (record !== null && (!record || typeof record !== 'object' || Array.isArray(record) ||
        Object.keys(record).sort().join(',') !== 'accountId,hostBinding,installationId,kind,state,vmId' ||
        record.kind !== namespace || record.installationId !== owner.installationId || record.hostBinding !== owner.hostBinding ||
        record.vmId !== vmId || !uuid.test(record.accountId) || !['copying', 'ready'].includes(record.state)))
      throw new Error('Original Codex copy history changed');
    return record;
  };
  return {
    async state(owner: CustomerLocalOsPrincipal, vmId?: string): Promise<'not-copied' | CopyRecord['state']> { return vmId ? (await read(owner, vmId))?.state ?? 'not-copied' : 'not-copied'; },
    /** Correlation for an exact, non-refreshing retry through the original
     * guest seeding receipt. This never authorizes replacing guest bytes. */
    async copyingAccountId(owner: CustomerLocalOsPrincipal, vmId: string): Promise<string | null> {
      const previous = await read(owner, vmId);
      return previous?.state === 'copying' ? previous.accountId : null;
    },
    /** Correlation only; the native guest still verifies its own copy receipt and login. */
    async readyAccountId(owner: CustomerLocalOsPrincipal, vmId: string): Promise<string | null> {
      const previous = await read(owner, vmId);
      if (previous?.state === 'copying') throw new Error('The original Codex account copy is uncertain; its guest login was preserved');
      return previous?.accountId ?? null;
    },
    async record(owner: CustomerLocalOsPrincipal, vmId: string, accountId: string, state: CopyRecord['state']) {
      if (!uuid.test(accountId)) throw new Error('Original Codex account required');
      const previous = await read(owner, vmId);
      if (previous && previous.accountId !== accountId) throw new Error('The mini computer already owns its original Codex account');
      if (previous?.state === 'ready' && state === 'copying') return;
      await storage.put(namespace, key(owner, vmId), { kind: namespace, installationId: owner.installationId,
        hostBinding: owner.hostBinding, vmId, accountId, state } satisfies CopyRecord);
    },
  };
}
