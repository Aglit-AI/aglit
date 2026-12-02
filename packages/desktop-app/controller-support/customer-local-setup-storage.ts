import { createCustomerEmployeeName } from '../../host-setup-shared/src/contracts/customer-employee-name';
import { PROVIDER_MODELS, getDefaultModel } from '@aglit-ai/types';
import type { FileStorageManager } from '../../host-setup-shared/src/contracts/customer-host-record-storage';
import { customerAccountPoolModelSource, customerDefaultEmployeeName, customerLocalProviders, customerMacLocalProviders, type CustomerLocalDraft, type CustomerLocalProvider } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import { parseCustomerLocalOsPrincipal, sameLocalOsIdentity, type CustomerLocalOsPrincipal } from '../electron/customer-local-os-owner';

const namespace = 'customer-local-os-setup-v1';
const currentKind = 'customer-local-os-setup-v2';
const fields = 'employeeName,model,primaryProvider,providers,systemPrompt';

/** Strict native input; there are no account claims, host paths or remote settings. */
export function parseCustomerLocalDraft(input: unknown, options: { allowIncomplete?: boolean } = {}): CustomerLocalDraft {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).filter(key => key !== 'employeeName' && key !== 'modelSource').sort().join(',') !== 'model,primaryProvider,providers,systemPrompt')
    throw new Error('Invalid local VM configuration');
  const value = input as CustomerLocalDraft;
  if ((value.employeeName !== undefined && (typeof value.employeeName !== 'string' || value.employeeName.length > 100)) ||
      typeof value.systemPrompt !== 'string' || value.systemPrompt.length > 16000 ||
      !Array.isArray(value.providers) || value.providers.length > customerMacLocalProviders.length || new Set(value.providers).size !== value.providers.length ||
      value.providers.some(provider => !customerMacLocalProviders.includes(provider)))
    throw new Error('Invalid local VM configuration');
  if (value.modelSource !== undefined && (value.modelSource !== customerAccountPoolModelSource ||
      value.primaryProvider !== 'codex' || value.providers.length !== 1 || value.providers[0] !== 'codex'))
    throw new Error('Invalid local VM configuration');
  if (value.primaryProvider === null) {
    if (!options.allowIncomplete || value.model !== null || value.providers.length) throw new Error('Connect an account and choose a model before continuing');
  } else if (!customerMacLocalProviders.includes(value.primaryProvider) || !value.providers.includes(value.primaryProvider) ||
      typeof value.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value.model)) {
    throw new Error('Choose an available model');
  }
  return { employeeName: value.employeeName?.trim() || customerDefaultEmployeeName, providers: [...value.providers] as CustomerLocalProvider[],
    primaryProvider: value.primaryProvider, model: value.model, systemPrompt: value.systemPrompt.trim(),
    ...(value.modelSource ? { modelSource: value.modelSource } : {}) };
}

/** Closed historical v1 storage only. Never use this to admit new renderer input. */
export function recoverStoredCustomerLocalDraft(input: unknown): { draft: CustomerLocalDraft; requiresSave: boolean } {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).sort().join(',') !== fields)
    throw new Error('Invalid stored local VM configuration');
  const value = input as Record<string, unknown>;
  const historicalProviders = ['codex', 'claude', 'grok', 'gemini'];
  if (typeof value.employeeName !== 'string' || !value.employeeName.trim() || value.employeeName.length > 100 ||
      typeof value.systemPrompt !== 'string' || value.systemPrompt.length > 16000 ||
      !Array.isArray(value.providers) || value.providers.length > historicalProviders.length ||
      new Set(value.providers).size !== value.providers.length ||
      value.providers.some(provider => typeof provider !== 'string' || !historicalProviders.includes(provider)) ||
      (value.primaryProvider === null ? value.model !== null || value.providers.length !== 0 :
        typeof value.primaryProvider !== 'string' || !historicalProviders.includes(value.primaryProvider) ||
        !value.providers.includes(value.primaryProvider) || typeof value.model !== 'string' || !value.model || value.model.length > 100))
    throw new Error('Invalid stored local VM configuration');
  try {
    if (value.providers.some(provider => provider !== 'codex')) throw new Error('Historical provider requires review');
    return { draft: parseCustomerLocalDraft(input), requiresSave: false };
  }
  catch { /* A valid historical selection needs an explicit owner save. */ }
  const codexSelected = value.providers.includes('codex');
  const model = codexSelected ? value.primaryProvider === 'codex' && PROVIDER_MODELS.codex.some(model => model.id === value.model)
    ? value.model as string : getDefaultModel('codex')?.id ?? null : null;
  const draft = parseCustomerLocalDraft({ employeeName: value.employeeName, systemPrompt: value.systemPrompt,
    providers: codexSelected ? [...customerLocalProviders] : [], primaryProvider: codexSelected ? 'codex' : null, model }, { allowIncomplete: true });
  return { draft, requiresSave: true };
}

/** Separate from authenticated account configuration and inaccessible to its HTTP routes. */
export function customerLocalSetupStorage(storage: Pick<FileStorageManager, 'get' | 'put'>,
  localPrincipal: () => Promise<Readonly<CustomerLocalOsPrincipal>>) {
  let pending: Promise<unknown> = Promise.resolve();
  const readStatus = async (): Promise<ReturnType<typeof recoverStoredCustomerLocalDraft> | null> => {
    const owner = await localPrincipal();
    const record = await storage.get<{ kind: string; owner: CustomerLocalOsPrincipal; draft: unknown }>(namespace, 'configuration');
    if (!record) return null;
    if (Object.keys(record).sort().join(',') !== 'draft,kind,owner' || ![namespace, currentKind].includes(record.kind) ||
        !sameLocalOsIdentity(parseCustomerLocalOsPrincipal(record.owner), owner))
      throw new Error('Local configuration ownership changed');
    // Recovery is a view only. The original historical record is replaced only
    // when this owner explicitly saves current model choices.
    const recovered = record.kind === currentKind ? { draft: parseCustomerLocalDraft(record.draft), requiresSave: false } :
      recoverStoredCustomerLocalDraft(record.draft);
    if (!sameLocalOsIdentity(owner, await localPrincipal())) throw new Error('Local configuration ownership changed');
    return recovered;
  };
  const read = async () => (await readStatus())?.draft ?? null;
  return {
    read,
    readStatus,
    async readReady() {
      const record = await readStatus();
      if (!record || record.requiresSave) throw new Error('Review and save your model choices before finishing setup');
      return parseCustomerLocalDraft(record.draft);
    },
    save(input: unknown): Promise<CustomerLocalDraft> {
      const draft = parseCustomerLocalDraft(input);
      const save = async () => {
        const owner = await localPrincipal();
        const existing = await read();
        if (!(input as CustomerLocalDraft).employeeName?.trim()) {
          draft.employeeName = existing?.employeeName ?? createCustomerEmployeeName();
        }
        await storage.put(namespace, 'configuration', { kind: currentKind, owner, draft });
        if (!sameLocalOsIdentity(owner, await localPrincipal())) throw new Error('Local configuration ownership changed');
        return draft;
      };
      const result = pending.then(save, save);
      pending = result.catch(() => undefined);
      return result;
    },
  };
}
