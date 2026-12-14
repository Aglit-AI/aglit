import type { FileStorageManager } from '../core/file-storage-manager';
import { createOriginalBrowserVoiceReader, originalVoiceBrowserProfiles } from '../../../../electron/consumer-voice-account';
import { mountNativeConsumerVoiceAccount } from '@aglit-ai/runtime-api/node/providers/voice-bridge/consumer-account';
type Owner = { ownerId: string; email: string; sessionId: string };
type Choice = { provider: 'claude' | 'gemini'; profileId: string; accountId: string; connectionId: string };
type Entry = { owner: Owner; choice: Choice; lifetime: AbortController;
  ready: Promise<{ connectionId: string; close(): void }>; close(): void };
const root = globalThis as typeof globalThis & { __aglitConsumerVoiceConnectionsV1?: Map<string, Entry> };
const entries = root.__aglitConsumerVoiceConnectionsV1 ??= new Map<string, Entry>();
const key = (storage: FileStorageManager, owner: Owner, provider: string, profileId: string) =>
  JSON.stringify([storage.userDataPath, owner.ownerId, owner.sessionId, provider, profileId]);
const database = 'native-consumer-voice';
const restorationAttempted = new Set<string>();
const choices = async (storage: FileStorageManager, owner: Owner): Promise<Choice[]> => {
  const value = await storage.get<Choice[]>(database, owner.ownerId) ?? [];
  if (!Array.isArray(value) || value.length > 8 || value.some(v => !v || !['claude','gemini'].includes(v.provider) ||
      !/^(Default|Profile [1-9][0-9]{0,2})$/.test(v.profileId) || !/^[a-f0-9]{64}$/.test(v.accountId) ||
      !/^local:voice:(claude|gemini):[a-f0-9]{32}$/.test(v.connectionId))) throw Error('Native voice account configuration invalid');
  return value;
};
export const listConsumerVoiceProfiles = (owner: Owner) => originalVoiceBrowserProfiles(owner.email);
async function start(storage: FileStorageManager, owner: Owner, choice: Choice, assertOwner: () => Promise<unknown>) {
  const id = key(storage, owner, choice.provider, choice.profileId);
  const previous = entries.get(id);
  if (previous) {
    if (previous.choice.accountId !== choice.accountId) throw Error('Original voice account changed; disconnect that account before connecting another');
    return previous.ready;
  }
  const lifetime = new AbortController();
  let reader: Awaited<ReturnType<typeof createOriginalBrowserVoiceReader>> | undefined;
  let mounted: Awaited<ReturnType<typeof mountNativeConsumerVoiceAccount>> | undefined;
  const live = async () => { lifetime.signal.throwIfAborted(); await assertOwner(); lifetime.signal.throwIfAborted(); };
  const entry: Entry = { owner, choice, lifetime, ready: undefined!,
    close() { lifetime.abort(); mounted?.close(); reader?.close(); if (entries.get(id) === entry) entries.delete(id); } };
  entries.set(id, entry);
  entry.ready = (async () => {
    try {
      await live();
      reader = await createOriginalBrowserVoiceReader({ ownerId: owner.ownerId, email: owner.email, profileId: choice.profileId,
        provider: choice.provider, expectedAccountId: choice.accountId || undefined, signal: lifetime.signal, assertOwner: live });
      mounted = await mountNativeConsumerVoiceAccount({ ownerId: owner.ownerId, accountId: reader.accountId,
        provider: choice.provider, name: (choice.provider === 'claude' ? 'Claude' : 'Gemini') + ' · native consumer voice',
        signal: lifetime.signal, assertOwner: live, readSession: reader.read });
      choice.accountId = reader.accountId; choice.connectionId = mounted.connectionId;
      await live(); return mounted;
    } catch (error) { entry.close(); throw error; }
  })();
  return entry.ready;
}
/** A saved owner choice restores in the background without delaying text discovery. */
export async function restoreConsumerVoiceAccounts(storage: FileStorageManager, owner: Owner, assertOwner: () => Promise<unknown>) {
  const selected = await choices(storage, owner);
  for (const choice of selected) {
    const id = key(storage, owner, choice.provider, choice.profileId);
    if (!entries.has(id) && !restorationAttempted.has(id)) { restorationAttempted.add(id);
      void start(storage, owner, choice, assertOwner).catch(() => {}); }
  }
}
export async function connectConsumerVoiceAccount(storage: FileStorageManager, owner: Owner,
  input: { provider: unknown; profileId: unknown }, assertOwner: () => Promise<unknown>) {
  await assertOwner();
  if (!['claude','gemini'].includes(input.provider as string) || typeof input.profileId !== 'string' ||
      !listConsumerVoiceProfiles(owner).some(v => v.profile_id === input.profileId)) throw Error('Select an original browser profile belonging to the signed-in owner');
  const current = await choices(storage, owner);
  const existing = current.find(v => v.provider === input.provider && v.profileId === input.profileId);
  if (!existing && current.length >= 8) throw Error('Native voice account limit reached');
  const choice = existing ?? { provider: input.provider as 'claude' | 'gemini', profileId: input.profileId, accountId: '', connectionId: '' };
  const mounted = await start(storage, owner, choice, assertOwner);
  try {
    await assertOwner();
    if (!existing) await storage.put(database, owner.ownerId, [...current, choice]);
    return { connection_id: mounted.connectionId, provider: choice.provider };
  } catch (error) { entries.get(key(storage, owner, choice.provider, choice.profileId))?.close(); throw error; }
}
export async function disconnectConsumerVoiceAccount(storage: FileStorageManager, owner: Owner, connectionId: string,
  assertOwner: () => Promise<unknown>) {
  await assertOwner(); const current = await choices(storage, owner), selected = current.find(v => v.connectionId === connectionId);
  if (!selected) throw Error('Original native voice account required');
  if (await selectedConsumerVoiceConnection(storage, owner) === connectionId) await storage.put(database, owner.ownerId + ':selected', null);
  await storage.put(database, owner.ownerId, current.filter(v => v !== selected)); await assertOwner();
  entries.get(key(storage, owner, selected.provider, selected.profileId))?.close();
}

// Resolve a one-off narration without changing the owner's saved Voice choice.
export async function consumerVoiceForProvider(
  storage: FileStorageManager, owner: Owner, provider: string, selected: string | null
): Promise<string | undefined> {
  if (provider !== 'claude' && provider !== 'gemini') return undefined;
  const matches = (await choices(storage, owner)).filter(choice => choice.provider === provider);
  if (selected && matches.some(choice => choice.connectionId === selected)) return selected;
  if (matches.length > 1) throw Error('Select a single native voice account');
  return matches[0]?.connectionId;
}

export async function selectedConsumerVoiceConnection(storage: FileStorageManager, owner: Owner): Promise<string | null> {
  const selected = await storage.get<string>(database, owner.ownerId + ':selected');
  if (selected == null) return null;
  if (!(await choices(storage, owner)).some(v => v.connectionId === selected)) throw Error('Selected native voice account unavailable');
  return selected;
}
export async function selectConsumerVoiceConnection(storage: FileStorageManager, owner: Owner, connectionId: string | null,
  assertOwner: () => Promise<unknown>) {
  await assertOwner();
  if (connectionId !== null && !(await choices(storage, owner)).some(v => v.connectionId === connectionId)) throw Error('Original native voice account required');
  await storage.put(database, owner.ownerId + ':selected', connectionId); await assertOwner();
}

export async function prepareConsumerVoiceConnection(storage: FileStorageManager, owner: Owner, connectionId: string,
  assertOwner: () => Promise<unknown>) {
  await assertOwner(); const choice = (await choices(storage, owner)).find(value => value.connectionId === connectionId);
  if (!choice) throw Error('Original native voice account required');
  await start(storage, owner, choice, assertOwner); await assertOwner();
}
