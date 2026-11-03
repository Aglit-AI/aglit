import { createCustomerEmployeeName } from '../../host-setup-shared/src/contracts/customer-employee-name';
import { resolveCustomerDefaultEmployeeName } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import { Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import * as SecureStore from 'expo-secure-store';

const PREFIX = 'aglit_on_device_computer_v1_';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const validId = (id: string) => typeof id === 'string' && (id === 'legacy' || UUID.test(id));
const queues = new Map<string, Promise<unknown>>();
export const DEVICE_LOCAL_COMPUTER_SCOPE = 'native-device-local';

/** A capability issued only to the native composition. Never accept
 * a webpage's account/computer IDs as authority to construct or select this ref. */
export type LocalComputerRef = Readonly<{ id: string; name: string; accountNamespace: string; createdAt: number }>;
type Binding = { keyPrefix: string; directory: string; cacheKey: string };
const bindings = new WeakMap<LocalComputerRef, Binding>();

export function computerStorageBinding(ref: LocalComputerRef): Binding {
  const binding = bindings.get(ref);
  if (!binding) throw new Error('Select a computer through the native registry');
  return binding;
}

async function read(key: string) {
  return Platform.OS === 'web' ? localStorage.getItem(PREFIX + key) : SecureStore.getItemAsync(PREFIX + key);
}
async function write(key: string, value: string) {
  if (Platform.OS === 'web') localStorage.setItem(PREFIX + key, value);
  else await SecureStore.setItemAsync(PREFIX + key, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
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
  if (typeof nativeAccountId !== 'string' || !nativeAccountId.trim() || nativeAccountId.length > 512 || /[\u0000-\u001f]/.test(nativeAccountId)) throw new Error('A native computer scope is required');
  const namespace = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, nativeAccountId);
  const prefix = `account_${namespace}_`, root = `${FileSystem.documentDirectory}on-device-computers/${namespace}/`;
  if (Platform.OS !== 'web') {
    if (!FileSystem.documentDirectory) throw new Error('Native document storage is unavailable');
    await FileSystem.makeDirectoryAsync(root, { intermediates: true });
  }
  const descriptorKey = (id: string) => prefix + id + '_descriptor';
  async function load(id: string): Promise<LocalComputerRef> {
    if (!validId(id)) throw new Error('Unknown local computer');
    const saved = await read(descriptorKey(id));
    if (saved === null) throw new Error('Unknown local computer');
    const value = JSON.parse(saved) as Record<string, unknown>;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid local computer descriptor');
    if (Object.keys(value).sort().join(',') !== 'createdAt,id,name' || value.id !== id || typeof value.name !== 'string' || nameOf(value.name) !== value.name || typeof value.createdAt !== 'number' || !Number.isSafeInteger(value.createdAt) || value.createdAt < 0) throw new Error('Invalid local computer descriptor');
    if (id === 'legacy' && (nativeAccountId === DEVICE_LOCAL_COMPUTER_SCOPE || await read('legacy_owner_v2') !== namespace)) throw new Error('Legacy computer belongs to another account');
    const ref = Object.freeze({ id, name: value.name, createdAt: value.createdAt, accountNamespace: namespace });
    bindings.set(ref, { keyPrefix: id === 'legacy' ? '' : prefix + id + '_',
      directory: id === 'legacy' ? `${FileSystem.documentDirectory}on-device-computer/` : root + id + '/', cacheKey: namespace + ':' + id });
    return ref;
  }
  function own(ref: LocalComputerRef) {
    computerStorageBinding(ref);
    if (ref.accountNamespace !== namespace) throw new Error('Computer belongs to another account');
  }
  async function createRecord(id: string, name: string) {
    const displayName = nameOf(name);
    if (Platform.OS !== 'web') await FileSystem.makeDirectoryAsync(root + id + '/', { intermediates: true });
    await write(descriptorKey(id), JSON.stringify({ id, name: displayName, createdAt: Date.now() }));
    return load(id);
  }
  async function legacyExists() {
    // Identity keys alone can have been created by an abandoned setup. Only
    // configuration or workspace data constitutes a recoverable old computer.
    return await read('configuration') !== null || await read('workspace_slot') !== null || await read('workspace') !== null;
  }
  async function storedIds(): Promise<string[]> {
    if (Platform.OS !== 'web') return (await FileSystem.readDirectoryAsync(root)).filter(validId).sort();
    const start = PREFIX + prefix, end = '_descriptor';
    return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) ?? '')
      .filter(key => key.startsWith(start) && key.endsWith(end))
      .map(key => key.slice(start.length, -end.length)).filter(validId).sort();
  }
  const hasConfiguration = async (id: string) =>
    await read(id === 'legacy' ? 'configuration' : prefix + id + '_configuration') !== null;
  return {
    accountNamespace: namespace,
    get: load,
    rename(ref: LocalComputerRef, name: string) {
      own(ref);
      return serial(namespace, async () => {
        const current = await load(ref.id);
        await write(descriptorKey(ref.id), JSON.stringify({ id: ref.id, name: nameOf(name), createdAt: current.createdAt }));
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
        const selected = await read(prefix + 'default');
        if (selected !== null) {
          const current = await load(selected);
          if (await hasConfiguration(selected)) return current;
          // Older New Employee actions selected a draft before setup completed.
          // Recover only an unambiguous configured employee in this same account.
          const ids = await storedIds();
          if (ids.length > 100) return current;
          let configured: LocalComputerRef | null = null;
          for (const id of ids) {
            if (id === selected || await read(descriptorKey(id)) === null || !await hasConfiguration(id)) continue;
            const candidate = await load(id);
            if (configured) return current;
            configured = candidate;
          }
          if (!configured) return current;
          await write(prefix + 'default', configured.id);
          return configured;
        }
        // Adoption is an in-place claim, not a copy. Serialize the single legacy
        // claim across accounts so concurrent bootstraps cannot both adopt it.
        const legacy = await serial('legacy-claim', async () => {
          // Signed-out setup must never claim a previous account's computer.
          if (nativeAccountId === DEVICE_LOCAL_COMPUTER_SCOPE) return null;
          const owner = await read('legacy_owner_v2');
          if ((owner !== null && owner !== namespace) || !await legacyExists()) return null;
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
        if (await read(descriptorKey(id)) !== null) computers.push(await load(id));
      }
      return { computers, ...(ids.length > page.length ? { nextCursor: page[page.length - 1] } : {}) };
    },
  };
}
export type LocalComputerRegistry = Awaited<ReturnType<typeof openLocalComputerRegistry>>;
