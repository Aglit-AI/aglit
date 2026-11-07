import { retainMobileRuntimeState } from '../voice/retainMobileRuntimeState';
import { createCustomerEmployeeName } from '../../host-setup-shared/src/contracts/customer-employee-name';
import { resolveCustomerDefaultEmployeeName } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import { computerAppearance } from './computerAppearance';
import { Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import * as SecureStore from 'expo-secure-store';

const PREFIX = 'aglit_on_device_computer_v1_';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const validId = (id: string) => typeof id === 'string' && (id === 'legacy' || UUID.test(id));
export const DEVICE_LOCAL_COMPUTER_SCOPE = 'native-device-local';

/** A capability issued only to the native composition. Never accept
 * a webpage's account/computer IDs as authority to construct or select this ref. */
export type LocalComputerRef = Readonly<{ id: string; name: string; accountNamespace: string; createdAt: number; appearance?: number }>;
type Binding = { keyPrefix: string; directory: string; cacheKey: string; deleted?: boolean };
const { queues, deletedComputers, bindings } = retainMobileRuntimeState('computer-registry:v1', () => ({
  queues: new Map<string, Promise<unknown>>(),
  deletedComputers: new Set<string>(),
  bindings: new WeakMap<LocalComputerRef, Binding>(),
}));

export function computerStorageBinding(ref: LocalComputerRef): Binding {
  const binding = bindings.get(ref);
  if (!binding || binding.deleted || deletedComputers.has(binding.cacheKey)) throw new Error('Select a computer through the native registry');
  return binding;
}

async function read(key: string) {
  return Platform.OS === 'web' ? localStorage.getItem(PREFIX + key) : SecureStore.getItemAsync(PREFIX + key);
}
async function write(key: string, value: string) {
  if (Platform.OS === 'web') localStorage.setItem(PREFIX + key, value);
  else await SecureStore.setItemAsync(PREFIX + key, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
}
async function erase(key: string) {
  if (Platform.OS === 'web') localStorage.removeItem(PREFIX + key);
  else await SecureStore.deleteItemAsync(PREFIX + key);
}
function serial<T>(namespace: string, action: () => Promise<T>): Promise<T> {
  const result = (queues.get(namespace) ?? Promise.resolve()).catch(() => {}).then(action);
  queues.set(namespace, result.then(() => {}, () => {}));
  return result;
}
function nameOf(name: string) {
  if (typeof name !== 'string') throw new Error('Enter a computer name');
  const value = name.trim();
  if (!value || value.length > 120 || /[\u0000-\u001f]/.test(value)) throw new Error('Enter a computer name of 1–120 characters');
  return value;
}

/** Use the canonical account subject for signed-in computers, or the fixed
 * device-local scope for signed-out setup. Names are hashed for storage and
 * never sent through the product bridge. */
export async function openLocalComputerRegistry(nativeAccountId: string) {
  if (Platform.OS === 'web') throw new Error('Local employees are managed by the native mobile app');
  if (typeof nativeAccountId !== 'string' || !nativeAccountId.trim() || nativeAccountId.length > 512 || /[\u0000-\u001f]/.test(nativeAccountId)) throw new Error('A native computer scope is required');
  const namespace = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, nativeAccountId);
  const prefix = `account_${namespace}_`, root = `${FileSystem.documentDirectory}on-device-computers/${namespace}/`;
  if (Platform.OS !== 'web') {
    if (!FileSystem.documentDirectory) throw new Error('Native document storage is unavailable');
    await FileSystem.makeDirectoryAsync(root, { intermediates: true });
  }
  const descriptorKey = (id: string) => prefix + id + '_descriptor';
  async function load(id: string, deleting = false): Promise<LocalComputerRef> {
    if (!deleting && (deletedComputers.has(namespace + ':' + id) || await read(prefix + id + '_deleted') === 'yes')) throw new Error('This computer was deleted');
    if (!validId(id)) throw new Error('Unknown local computer');
    const saved = await read(descriptorKey(id));
    if (saved === null) throw new Error('Unknown local computer');
    const value = JSON.parse(saved) as Record<string, unknown>;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid local computer descriptor');
    if (Object.keys(value).some(key => !['createdAt', 'id', 'name', 'appearance'].includes(key)) || (value.appearance !== undefined && (!Number.isInteger(value.appearance) || Number(value.appearance) < 0 || Number(value.appearance) >= 32)) || value.id !== id || typeof value.name !== 'string' || nameOf(value.name) !== value.name || typeof value.createdAt !== 'number' || !Number.isSafeInteger(value.createdAt) || value.createdAt < 0) throw new Error('Invalid local computer descriptor');
    if (id === 'legacy' && (nativeAccountId === DEVICE_LOCAL_COMPUTER_SCOPE || await read('legacy_owner_v2') !== namespace)) throw new Error('Legacy computer belongs to another account');
    const ref = Object.freeze({ id, name: value.name, createdAt: value.createdAt, appearance: typeof value.appearance === 'number' ? value.appearance : 0, accountNamespace: namespace });
    bindings.set(ref, { keyPrefix: id === 'legacy' ? '' : prefix + id + '_',
      directory: id === 'legacy' ? `${FileSystem.documentDirectory}on-device-computer/` : root + id + '/', cacheKey: namespace + ':' + id, deleted: await read(prefix + id + '_deleted') === 'yes' });
    return ref;
  }
  function own(ref: LocalComputerRef) {
    computerStorageBinding(ref);
    if (ref.accountNamespace !== namespace) throw new Error('Computer belongs to another account');
  }
  async function createRecord(id: string, name: string) {
    const displayName = nameOf(name);
    const used = new Set<number>();
    for (const existing of await storedIds()) {
      if (await read(descriptorKey(existing)) !== null && await read(prefix + existing + '_deleted') !== 'yes') used.add((await load(existing)).appearance ?? 0);
    }
    let appearance = 0; while (used.has(appearance) && appearance < 31) appearance++;
    if (Platform.OS !== 'web') await FileSystem.makeDirectoryAsync(root + id + '/', { intermediates: true });
    await write(descriptorKey(id), JSON.stringify({ id, name: displayName, createdAt: Date.now(), appearance }));
    return load(id);
  }
  async function legacyExists() {
    // Identity keys alone can have been created by an abandoned setup. Only
    // configuration or workspace data constitutes a recoverable old computer.
    return await read('configuration') !== null || await read('workspace_slot') !== null || await read('workspace') !== null;
  }
  async function storedIds(): Promise<string[]> {
    if (Platform.OS !== 'web') return [...new Set((await FileSystem.readDirectoryAsync(root)).map(name => /^deleting-(legacy|[a-f0-9-]{36})\.json$/.exec(name)?.[1] ?? name).filter(validId))].sort();
    const start = PREFIX + prefix, end = '_descriptor';
    return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) ?? '')
      .filter(key => key.startsWith(start) && key.endsWith(end))
      .map(key => key.slice(start.length, -end.length)).filter(validId).sort();
  }
  const hasConfiguration = async (id: string) =>
    await read(id === 'legacy' ? 'configuration' : prefix + id + '_configuration') !== null;
  await serial(namespace, async () => {
    const ids = await storedIds();
    if (ids.length > 100) throw new Error('Local employee catalog needs review');
    const descriptors: { id: string; name: string; createdAt: number; appearance?: number }[] = [];
    for (const id of ids) {
      const saved = await read(descriptorKey(id));
      if (!saved || await read(prefix + id + '_deleted') === 'yes') continue;
      await load(id); descriptors.push(JSON.parse(saved));
    }
    const used = new Set(descriptors.flatMap(value => value.appearance === undefined ? [] : [value.appearance]));
    for (const descriptor of descriptors.sort((a, b) => a.createdAt - b.createdAt)) {
      if (descriptor.appearance !== undefined) continue;
      let appearance = 0; while (used.has(appearance) && appearance < 31) appearance++;
      used.add(appearance);
      await write(descriptorKey(descriptor.id), JSON.stringify({ ...descriptor, appearance }));
    }
  });
  return {
    accountNamespace: namespace,
    get: (id: string) => load(id),
    async isConfigured(ref: LocalComputerRef) { own(ref); return hasConfiguration(ref.id); },
    isDeleting: (id: string) => read(prefix + id + '_deleted').then(value => value === 'yes'),
    remove(id: string, cleanup: (plan: { ref: LocalComputerRef; directory: string; keyPrefix: string; cacheKey: string; deviceId: string | null; profiles: string[] }) => Promise<void>) {
      return serial(namespace, async () => {
        const ref = await load(id, true), binding = bindings.get(ref)!;
        const journal = root + 'deleting-' + id + '.json';
        const savedPlan = await read(prefix + id + '_deletion_plan');
        const identity = savedPlan ? JSON.parse(savedPlan) as { deviceId: string | null } : null;
        const saved = Platform.OS !== 'web' && (await FileSystem.getInfoAsync(journal)).exists ? JSON.parse(await FileSystem.readAsStringAsync(journal)) as { keys: string[]; profiles: string[] } : null;
        const keyFile = binding.directory + 'storage-keys.json';
        const keys: string[] = saved?.keys ?? (Platform.OS !== 'web' && (await FileSystem.getInfoAsync(keyFile)).exists ? JSON.parse(await FileSystem.readAsStringAsync(keyFile)) : []);
        if (!Array.isArray(keys) || keys.length > 4096 || keys.some(key => typeof key !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(key))) throw new Error('Invalid computer storage index');
        const browserRoot = binding.directory + 'browser/';
        const profiles = saved?.profiles ?? (Platform.OS !== 'web' && (await FileSystem.getInfoAsync(browserRoot)).exists ? (await FileSystem.readDirectoryAsync(browserRoot)).filter(value => UUID.test(value)) : []);
        const deviceId = identity ? identity.deviceId : await read(binding.keyPrefix + 'device_id');
        if (!Array.isArray(profiles) || profiles.length > 64 || profiles.some(value => !UUID.test(value)) || (deviceId !== null && !/^mobile-[a-f0-9-]{36}$/.test(deviceId))) throw new Error('Invalid computer deletion journal');
        // Durable intent permits recovery after interruption; no other computer's scope is accepted.
        await write(prefix + id + '_deletion_plan', JSON.stringify({ deviceId }));
        if (Platform.OS !== 'web') await FileSystem.writeAsStringAsync(journal, JSON.stringify({ keys, profiles }));
        await write(prefix + id + '_deleted', 'yes'); deletedComputers.add(binding.cacheKey); binding.deleted = true;
        await cleanup({ ref, ...binding, deviceId, profiles });
        const latestKeys: string[] = Platform.OS !== 'web' && (await FileSystem.getInfoAsync(keyFile)).exists ? JSON.parse(await FileSystem.readAsStringAsync(keyFile)) : [];
        if (!Array.isArray(latestKeys) || latestKeys.length > 4096 || latestKeys.some(key => typeof key !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(key))) throw new Error('Invalid computer storage index');
        for (const key of new Set([...keys, ...latestKeys, 'device_id', 'employee_id', 'configuration', 'workspace', 'sessions', 'tasks', 'previews', 'workspace_slot', 'sessions_slot', 'tasks_slot', 'previews_slot', 'linux_workspace_imported_v1', 'linux_workspace_imported_v2', 'android_native_workspace_imported_v1', ...profiles.flatMap(profile => ['browser_' + profile + '_browser_slot'])])) await erase(binding.keyPrefix + key);
        if (Platform.OS !== 'web') await FileSystem.deleteAsync(binding.directory, { idempotent: true });
        await erase(descriptorKey(id));
        if (await read(prefix + 'default') === id) await erase(prefix + 'default');
        if (Platform.OS !== 'web') await FileSystem.deleteAsync(journal, { idempotent: true });
        await erase(prefix + id + '_deletion_plan');
      });
    },
    create() {
      return serial(namespace, async () => {
        if ((await storedIds()).length >= 32) throw new Error('Employee limit reached');
        // Do not change the saved default until the new employee finishes setup.
        return createRecord(Crypto.randomUUID(), createCustomerEmployeeName());
      });
    },
    async preview(ref: LocalComputerRef) {
      own(ref);
      const deviceId = await read((ref.id === 'legacy' ? '' : prefix + ref.id + '_') + 'device_id');
      const background = computerAppearance(deviceId ?? ref.id, ref.appearance).sky;
      const file = computerStorageBinding(ref).directory + 'employee-preview.jpg';
      if (Platform.OS === 'web' || !(await FileSystem.getInfoAsync(file)).exists) return { background };
      const info = await FileSystem.getInfoAsync(file);
      if (!info.exists || info.isDirectory || info.size > 24576) return { background };
      const base64 = await FileSystem.readAsStringAsync(file, { encoding: FileSystem.EncodingType.Base64 });
      return { background, preview: 'data:image/jpeg;base64,' + base64 };
    },
    rename(ref: LocalComputerRef, name: string) {
      own(ref);
      return serial(namespace, async () => {
        const current = await load(ref.id);
        await write(descriptorKey(ref.id), JSON.stringify({ id: ref.id, name: nameOf(name), createdAt: current.createdAt, appearance: current.appearance ?? 0 }));
        return load(ref.id);
      });
    },
    select(ref: LocalComputerRef) {
      own(ref);
      return serial(namespace, async () => {
        const current = await load(ref.id);
        await write(prefix + 'default', current.id);
        return current;
      });
    },
    defaultComputer() {
      return serial(namespace, async () => {
        let selected = await read(prefix + 'default');
        if (selected && await read(prefix + selected + '_deleted') === 'yes') { await erase(prefix + 'default'); selected = null; }
        if (selected !== null) {
          const current = await load(selected);
          if (await hasConfiguration(selected)) return current;
          // Older New Employee actions selected a draft before setup completed.
          // Recover only an unambiguous configured employee in this same account.
          const ids = await storedIds();
          if (ids.length > 100) return current;
          let configured: LocalComputerRef | null = null;
          for (const id of ids) {
            if (id === selected || await read(prefix + id + '_deleted') === 'yes' || await read(descriptorKey(id)) === null || !await hasConfiguration(id)) continue;
            const candidate = await load(id);
            if (configured) return current;
            configured = candidate;
          }
          if (!configured) return current;
          await write(prefix + 'default', configured.id);
          return configured;
        }
        for (const id of await storedIds()) {
          if (await read(prefix + id + '_deleted') === 'yes' || await read(descriptorKey(id)) === null || !await hasConfiguration(id)) continue;
          const ref = await load(id); await write(prefix + 'default', id); return ref;
        }
        // Adoption is an in-place claim, not a copy. Serialize the single legacy
        // claim across accounts so concurrent bootstraps cannot both adopt it.
        const legacy = await serial('legacy-claim', async () => {
          // Signed-out setup must never claim a previous account's computer.
          if (nativeAccountId === DEVICE_LOCAL_COMPUTER_SCOPE) return null;
          const owner = await read('legacy_owner_v2');
          if (await read(prefix + 'legacy_deleted') === 'yes' || (owner !== null && owner !== namespace) || !await legacyExists()) return null;
          if (owner === null) await write('legacy_owner_v2', namespace);
          let name = resolveCustomerDefaultEmployeeName('mobile');
          const configuration = await read('configuration');
          if (configuration !== null) {
            const value = JSON.parse(configuration) as { name?: unknown };
            if (typeof value.name === 'string') name = nameOf(value.name);
          }
          if (await read(descriptorKey('legacy')) === null) return createRecord('legacy', name);
          return load('legacy');
        });
        const ref = legacy ?? await createRecord(Crypto.randomUUID(), createCustomerEmployeeName());
        await write(prefix + 'default', ref.id);
        return ref;
      });
    },
    async list(options: { cursor?: string; limit?: number } = {}) {
      const limit = options.limit ?? 25;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (options.cursor !== undefined && !validId(options.cursor))) throw new Error('Invalid computer page');
      await (queues.get(namespace) ?? Promise.resolve());
      const ids = (await storedIds()).filter(id => !options.cursor || id > options.cursor);
      const page = ids.slice(0, limit);
      const computers: LocalComputerRef[] = [];
      for (const id of page) {
        if (await read(descriptorKey(id)) !== null) computers.push(await load(id, true));
      }
      return { computers, ...(ids.length > page.length ? { nextCursor: page[page.length - 1] } : {}) };
    },
  };
}
export type LocalComputerRegistry = Awaited<ReturnType<typeof openLocalComputerRegistry>>;
