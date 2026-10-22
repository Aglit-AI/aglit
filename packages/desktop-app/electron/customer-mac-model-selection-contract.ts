import { PROVIDER_MODELS } from '@aglit-ai/types';
import type { CustomerMacGuestLocalOwner } from '../api/src/services/user/customer-guest-local-owner';
export type CustomerMacModelSelection = {
  kind: 'customer-mac-model-selection-v1'; installationId: string; hostBinding: string; vmId: string; guestUid: number;
  enrollmentRevision: string; provider: 'codex' | 'grok' | 'gemini' | 'claude' | 'muse' | 'antigravity'; accountId: string; model: string; browserAccountId?: string;
};
/** Pure guest catalog admission only. A supplied owner does not grant authority;
 * the native caller must independently resolve/revalidate its actual enrollment. */
export function parseCustomerMacModelSelection(value: unknown, owner: Readonly<CustomerMacGuestLocalOwner>): Readonly<CustomerMacModelSelection> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Closed Mac guest model selection required');
  const v = value as CustomerMacModelSelection, uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  if (Object.keys(v).sort().join(',') !== (v.browserAccountId === undefined ?
      'accountId,enrollmentRevision,guestUid,hostBinding,installationId,kind,model,provider,vmId' :
      'accountId,browserAccountId,enrollmentRevision,guestUid,hostBinding,installationId,kind,model,provider,vmId') ||
      v.kind !== 'customer-mac-model-selection-v1' || owner.kind !== 'customer-local-guest-owner-v1' ||
      !uuid.test(v.installationId) || !uuid.test(v.enrollmentRevision) || !uuid.test(v.accountId) ||
      !/^customer-mac:[a-f0-9]{64}$/.test(v.hostBinding) || !/^aglit-[a-f0-9-]{36}$/.test(v.vmId) ||
      !Number.isSafeInteger(v.guestUid) || v.guestUid < 1 ||
      ['installationId', 'enrollmentRevision', 'hostBinding', 'vmId', 'guestUid'].some(k => v[k as keyof typeof v] !== owner[k as keyof typeof owner]) ||
      !['codex', 'grok', 'gemini', 'claude', 'muse', 'antigravity'].includes(v.provider) || typeof v.model !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(v.model) ||
      ((v.provider === 'codex' || v.provider === 'gemini') && !PROVIDER_MODELS[v.provider].some(row => row.id === v.model)) ||
      v.browserAccountId !== undefined && !uuid.test(v.browserAccountId))
    throw new Error('Actual guest supported model and native scope required');
  return Object.freeze({ ...v });
}
