import { randomUUID } from 'node:crypto';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import type { CustomerHostPrincipal } from '../api/src/services/user/customer-host-session-service';

/** Internal persisted contract. This is an operation receipt, never an activation attestation. */
export const customerRestoreRecordSchema = {
  type: 'object', additionalProperties: false,
  required: ['kind', 'restoreId', 'vmId', 'owner', 'hostBinding', 'ipswSha256', 'state', 'startedAt', 'updatedAt'],
  properties: {
    kind: { const: 'customer-guest-restore-v1' },
    restoreId: { type: 'string', pattern: '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' },
    vmId: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' },
    owner: { type: 'object', additionalProperties: false,
      required: ['ownerId', 'ownerEmail', 'oauthSessionId'],
      properties: { ownerId: { type: 'string', minLength: 1 }, ownerEmail: { type: 'string', minLength: 1 }, oauthSessionId: { type: 'string', minLength: 1 } } },
    hostBinding: { type: 'string', pattern: '^customer-mac:[a-f0-9]{64}$' },
    ipswSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    state: { enum: ['pending', 'created', 'interrupted'] },
    startedAt: { type: 'integer', minimum: 1 }, updatedAt: { type: 'integer', minimum: 1 },
  },
} as const;

export interface CustomerRestoreRecord {
  kind: 'customer-guest-restore-v1';
  restoreId: string;
  vmId: string;
  owner: Readonly<CustomerHostPrincipal>;
  hostBinding: string;
  ipswSha256: string;
  state: 'pending' | 'created' | 'interrupted';
  startedAt: number;
  updatedAt: number;
}
const namespace = 'customer-native-restores';
const uuid = new RegExp(customerRestoreRecordSchema.properties.restoreId.pattern);
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && !value.includes('\0');

export function parseCustomerRestoreRecord(value: unknown): CustomerRestoreRecord {
  const props = customerRestoreRecordSchema.properties;
  if (!object(value) || Object.keys(value).length !== customerRestoreRecordSchema.required.length ||
      customerRestoreRecordSchema.required.some(key => !Object.hasOwn(value, key)) ||
      value.kind !== props.kind.const || typeof value.restoreId !== 'string' || !uuid.test(value.restoreId) ||
      typeof value.vmId !== 'string' || !new RegExp(props.vmId.pattern).test(value.vmId) ||
      typeof value.hostBinding !== 'string' || !new RegExp(props.hostBinding.pattern).test(value.hostBinding) ||
      typeof value.ipswSha256 !== 'string' || !new RegExp(props.ipswSha256.pattern).test(value.ipswSha256) ||
      !props.state.enum.some(state => state === value.state) ||
      !Number.isSafeInteger(value.startedAt) || (value.startedAt as number) < 1 ||
      !Number.isSafeInteger(value.updatedAt) || (value.updatedAt as number) < (value.startedAt as number) ||
      !object(value.owner) || Object.keys(value.owner).sort().join(',') !== 'oauthSessionId,ownerEmail,ownerId' ||
      ![value.owner.ownerId, value.owner.ownerEmail, value.owner.oauthSessionId].every(text))
    throw new Error('Invalid native customer restore record');
  return Object.freeze({ ...value, owner: Object.freeze({ ...value.owner }) }) as unknown as CustomerRestoreRecord;
}

/** A single native restore owner writes exact-key receipts through the existing SQLite worker.
 * Scope must be resolved from persisted OAuth/native host custody, never renderer arguments.
 * Pending records survive process loss; this class never resumes, deletes or adopts their VMs.
 */
export class CustomerGuestRestoreJournal {
  private readonly owned = new WeakSet<CustomerRestoreRecord>();
  private readonly finishing = new WeakSet<CustomerRestoreRecord>();
  private readonly owner: Readonly<CustomerHostPrincipal>;
  constructor(
    private readonly storage: Pick<FileStorageManager, 'get' | 'put'>,
    owner: Readonly<CustomerHostPrincipal>,
    private readonly hostBinding: string,
    private readonly assertLive: () => Promise<void>,
    private readonly clock = Date.now,
  ) { this.owner = Object.freeze({ ...owner }); }

  async begin(vmId: string, ipswSha256: string): Promise<CustomerRestoreRecord> {
    const now = this.clock();
    const record = parseCustomerRestoreRecord({ kind: 'customer-guest-restore-v1', restoreId: randomUUID(),
      vmId, owner: this.owner, hostBinding: this.hostBinding, ipswSha256, state: 'pending', startedAt: now, updatedAt: now });
    await this.assertLive();
    await this.storage.put(namespace, record.restoreId, record);
    // Record first: loss of authority or process after this point must leave a pending receipt.
    await this.assertLive();
    this.owned.add(record);
    return record;
  }

  async read(restoreId: string): Promise<CustomerRestoreRecord | null> {
    if (typeof restoreId !== 'string' || !uuid.test(restoreId)) throw new Error('Invalid restore receipt ID');
    await this.assertLive();
    const stored = await this.storage.get<unknown>(namespace, restoreId);
    await this.assertLive();
    if (stored === null) return null;
    const record = parseCustomerRestoreRecord(stored);
    if (record.restoreId !== restoreId || record.hostBinding !== this.hostBinding ||
        record.owner.ownerId !== this.owner.ownerId || record.owner.ownerEmail !== this.owner.ownerEmail ||
        record.owner.oauthSessionId !== this.owner.oauthSessionId)
      throw new Error('Customer restore receipt is outside native owner scope');
    return record;
  }

  async finish(record: CustomerRestoreRecord, state: 'created' | 'interrupted'): Promise<void> {
    // Cleanup may record interruption after logout, but only for this exact in-memory receipt.
    // An ID, copied record, or record loaded after restart cannot obtain this write capability.
    if (!this.owned.has(record) || this.finishing.has(record) || !['created', 'interrupted'].includes(state))
      throw new Error('Native restore completion capability required');
    this.finishing.add(record);
    try {
      const next = parseCustomerRestoreRecord({ ...record, state, updatedAt: this.clock() });
      await this.storage.put(namespace, record.restoreId, next);
      this.owned.delete(record);
    } finally { this.finishing.delete(record); }
  }
}
