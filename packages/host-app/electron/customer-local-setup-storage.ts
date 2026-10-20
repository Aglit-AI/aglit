import { PROVIDER_MODELS } from '@aglit-ai/types';
import type { FileStorageManager } from '../../host-setup-shared/src/contracts/customer-host-record-storage';
import { customerLocalProviders, type CustomerLocalDraft, type CustomerLocalProvider } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import { parseCustomerLocalOsPrincipal, sameLocalOsIdentity, type CustomerLocalOsPrincipal } from './customer-local-os-owner';

const namespace = 'customer-local-os-setup-v1';
const fields = 'employeeName,model,primaryProvider,providers,systemPrompt';

/** Strict native input; there are no account claims, host paths or remote settings. */
export function parseCustomerLocalDraft(input: unknown, options: { allowIncomplete?: boolean } = {}): CustomerLocalDraft {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).sort().join(',') !== fields)
    throw new Error('Invalid local VM configuration');
  const value = input as CustomerLocalDraft;
  if (typeof value.employeeName !== 'string' || !value.employeeName.trim() || value.employeeName.length > 100 ||
      typeof value.systemPrompt !== 'string' || value.systemPrompt.length > 16000 ||
      !Array.isArray(value.providers) || value.providers.length > customerLocalProviders.length || new Set(value.providers).size !== value.providers.length ||
      value.providers.some(provider => !customerLocalProviders.includes(provider)))
    throw new Error('Invalid local VM configuration');
  if (value.primaryProvider === null) {
    if (!options.allowIncomplete || value.model !== null || value.providers.length) throw new Error('Connect Codex and choose a model before continuing');
  } else if (!customerLocalProviders.includes(value.primaryProvider) || !value.providers.includes(value.primaryProvider) ||
      typeof value.model !== 'string' || value.model.length > 100 ||
      !PROVIDER_MODELS[value.primaryProvider].some(model => model.id === value.model)) {
    throw new Error('Choose an available model');
  }
  return { employeeName: value.employeeName.trim(), providers: [...value.providers] as CustomerLocalProvider[],
    primaryProvider: value.primaryProvider, model: value.model, systemPrompt: value.systemPrompt.trim() };
}

/** Separate from authenticated account configuration and inaccessible to its HTTP routes. */
export function customerLocalSetupStorage(storage: Pick<FileStorageManager, 'get' | 'put'>,
  localPrincipal: () => Promise<Readonly<CustomerLocalOsPrincipal>>) {
  let pending: Promise<unknown> = Promise.resolve();
  const read = async (): Promise<CustomerLocalDraft | null> => {
    const owner = await localPrincipal();
    const record = await storage.get<{ kind: string; owner: CustomerLocalOsPrincipal; draft: unknown }>(namespace, 'configuration');
    if (!record) return null;
    if (Object.keys(record).sort().join(',') !== 'draft,kind,owner' || record.kind !== namespace ||
        !sameLocalOsIdentity(parseCustomerLocalOsPrincipal(record.owner), owner))
      throw new Error('Local configuration ownership changed');
    // Older setup allowed saving without an account. Keep it readable so the
    // owner can connect Codex; new saves and activation require a complete draft.
    const draft = parseCustomerLocalDraft(record.draft, { allowIncomplete: true });
    if (!sameLocalOsIdentity(owner, await localPrincipal())) throw new Error('Local configuration ownership changed');
    return draft;
  };
  return {
    read,
    save(input: unknown): Promise<CustomerLocalDraft> {
      const draft = parseCustomerLocalDraft(input);
      const save = async () => {
        const owner = await localPrincipal();
        await read();
        await storage.put(namespace, 'configuration', { kind: namespace, owner, draft });
        if (!sameLocalOsIdentity(owner, await localPrincipal())) throw new Error('Local configuration ownership changed');
        return draft;
      };
      const result = pending.then(save, save);
      pending = result.catch(() => undefined);
      return result;
    },
  };
}
