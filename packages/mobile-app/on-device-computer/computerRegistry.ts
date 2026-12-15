import { mobileStringHash } from '../utils/mobileStringHash';
import { retainMobileRuntimeState } from '../voice/retainMobileRuntimeState';
import { createCustomerEmployeeName } from '../../host-setup-shared/src/contracts/customer-employee-name';
import { resolveCustomerDefaultEmployeeName } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import { computerAppearance } from './computerAppearance';
import { Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import * as SecureStore from 'expo-secure-store';
import { DEVICE_LOCAL_NAMESPACE, cachedGuestComputerClaim, cachedProviderHomeClaim, commitGuestAdmission, finishGuestAdmission, guestClaimIds, nativeComputerIssuer, prepareGuestAdmission, readGuestComputerClaim, readProviderHomeClaim,
  type GuestAdmissionIntent, type GuestComputerClaim, type VerifiedComputerAccount } from './nativeGuestAdmission';

const PREFIX = 'aglit_on_device_computer_v1_';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const validId = (id: string) => typeof id === 'string' && (id === 'legacy' || UUID.test(id));
export const DEVICE_LOCAL_COMPUTER_SCOPE = 'native-device-local';

class UnavailableLocalComputer extends Error {
  constructor() { super('This phone employee is no longer available. Reopen the employee list to try again.'); }
}

export class SharedDeviceLocalProviderHome extends Error {
  constructor() { super('More than one local employee uses this provider home'); }
}

/** A capability issued only to the native composition. Never accept
 * a webpage's account/computer IDs as authority to construct or select this ref. */
export type LocalComputerRef = Readonly<{ id: string; name: string; accountNamespace: string; createdAt: number; appearance?: number }>;
type Binding = { keyPrefix: string; directory: string; cacheKey: string; deleted?: boolean; providerNamespace?: string; deviceLocalOrigin?: boolean; ownerIssuer?: string };
const { queues, deletedComputers, bindings } = retainMobileRuntimeState('computer-registry:v1', () => ({
  queues: new Map<string, Promise<unknown>>(),
  deletedComputers: new Set<string>(),
  bindings: new WeakMap<LocalComputerRef, Binding>(),
}));

export function computerStorageBinding(ref: LocalComputerRef): Binding {
  const binding = bindings.get(ref);
  if (!binding || binding.deleted || deletedComputers.has(binding.cacheKey)) throw new Error('Select a computer through the native registry');
  const claim = cachedGuestComputerClaim(ref.id);
  const home = cachedProviderHomeClaim(binding.providerNamespace ?? ref.accountNamespace);
  if (ref.accountNamespace === DEVICE_LOCAL_NAMESPACE && (claim || home) || binding.deviceLocalOrigin &&
      (!claim || !home || home.ownerNamespace !== ref.accountNamespace || home.issuer !== claim.issuer || claim.ownerNamespace !== ref.accountNamespace || claim.issuer !== binding.ownerIssuer || claim.issuer !== nativeComputerIssuer())) throw new Error('This employee belongs to another account');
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
  if (!FileSystem.documentDirectory) throw new Error('Native document storage is unavailable');
  await FileSystem.makeDirectoryAsync(root, { intermediates: true });
  const descriptorKey = (id: string) => prefix + id + '_descriptor';
  const retiredKey = (id: string) => prefix + id + '_retired_phone_registration';
  async function load(id: string, deleting = false): Promise<LocalComputerRef> {
    if (!validId(id)) throw new UnavailableLocalComputer();
    if (!deleting && (deletedComputers.has(namespace + ':' + id) || await read(prefix + id + '_deleted') === 'yes')) throw new UnavailableLocalComputer();
    const saved = await read(descriptorKey(id));
    if (saved === null) throw new UnavailableLocalComputer();
    const value = JSON.parse(saved) as Record<string, unknown>;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid local computer descriptor');
    if (Object.keys(value).some(key => !['createdAt', 'id', 'name', 'appearance', 'deviceLocalOrigin', 'providerNamespace'].includes(key)) ||
        value.deviceLocalOrigin !== undefined && value.deviceLocalOrigin !== true ||
        value.providerNamespace !== undefined && (typeof value.providerNamespace !== 'string' || !/^[a-f0-9]{64}$/.test(value.providerNamespace)) ||
        (value.appearance !== undefined && (!Number.isInteger(value.appearance) || Number(value.appearance) < 0 || Number(value.appearance) >= 32)) || value.id !== id || typeof value.name !== 'string' || nameOf(value.name) !== value.name || typeof value.createdAt !== 'number' || !Number.isSafeInteger(value.createdAt) || value.createdAt < 0) throw new Error('Invalid local computer descriptor');
    if (id === 'legacy' && (nativeAccountId === DEVICE_LOCAL_COMPUTER_SCOPE || await read('legacy_owner_v2') !== namespace)) throw new Error('Legacy computer belongs to another account');
    const claim = id !== 'legacy' ? await readGuestComputerClaim(id) : null;
    if (namespace === DEVICE_LOCAL_NAMESPACE && claim) throw new Error('This employee belongs to an account');
    if (namespace === DEVICE_LOCAL_NAMESPACE && value.providerNamespace !== undefined &&
        value.providerNamespace !== mobileStringHash('native-device-local-provider-v2\0' + id) &&
        // Retain only the old iOS-derived home of a persisted descriptor. New homes
        // always include the ID; the existing home/claim ownership checks still apply.
        !(Platform.OS === 'ios' && value.providerNamespace === mobileStringHash('native-device-local-provider-v2')))
      throw new Error('Invalid original native provider home');
    if (namespace !== DEVICE_LOCAL_NAMESPACE && !value.deviceLocalOrigin && value.providerNamespace !== undefined) throw new Error('Invalid native provider home alias');
    if (value.deviceLocalOrigin) {
      if (!claim || claim.ownerNamespace !== namespace || claim.issuer !== nativeComputerIssuer() || claim.createdAt !== value.createdAt || value.providerNamespace !== claim.providerNamespace) throw new Error('Native employee account claim unavailable');
      const home = await readProviderHomeClaim(claim.providerNamespace);
      if (!home || home.ownerNamespace !== namespace || home.issuer !== claim.issuer) throw new Error('Native provider home claim unavailable');
      await sourceIdentity(claim);
    } else if (namespace === DEVICE_LOCAL_NAMESPACE && await readProviderHomeClaim(typeof value.providerNamespace === 'string' ? value.providerNamespace : namespace)) {
      throw new Error('This provider home belongs to an account');
    }
    const ref = Object.freeze({ id, name: value.name, createdAt: value.createdAt, appearance: typeof value.appearance === 'number' ? value.appearance : 0, accountNamespace: namespace });
    bindings.set(ref, { keyPrefix: value.deviceLocalOrigin ? `account_${DEVICE_LOCAL_NAMESPACE}_${id}_` : id === 'legacy' ? '' : prefix + id + '_',
      directory: value.deviceLocalOrigin ? `${FileSystem.documentDirectory}on-device-computers/${DEVICE_LOCAL_NAMESPACE}/${id}/` : id === 'legacy' ? `${FileSystem.documentDirectory}on-device-computer/` : root + id + '/',
      ...(value.deviceLocalOrigin ? {deviceLocalOrigin: true, providerNamespace: claim!.providerNamespace, ownerIssuer: claim!.issuer} : typeof value.providerNamespace === 'string' ? {providerNamespace: value.providerNamespace} : {}),
      cacheKey: namespace + ':' + id, deleted: await read(prefix + id + '_deleted') === 'yes' });
    return ref;
  }
  function own(ref: LocalComputerRef) {
    computerStorageBinding(ref);
    if (ref.accountNamespace !== namespace) throw new Error('Computer belongs to another account');
  }
  async function createRecord(id: string, name: string) {
    const displayName = nameOf(name);
    const used = new Set<number>();
    for (const existing of await storedIds(true)) {
      if (await read(descriptorKey(existing)) !== null && await read(prefix + existing + '_deleted') !== 'yes') used.add((await load(existing)).appearance ?? 0);
    }
    let appearance = 0; while (used.has(appearance) && appearance < 31) appearance++;
    if (Platform.OS !== 'web') await FileSystem.makeDirectoryAsync(root + id + '/', { intermediates: true });
    const providerNamespace = namespace === DEVICE_LOCAL_NAMESPACE && await readProviderHomeClaim(DEVICE_LOCAL_NAMESPACE)
      ? mobileStringHash('native-device-local-provider-v2\0' + id) : undefined;
    await write(descriptorKey(id), JSON.stringify({ id, name: displayName, createdAt: Date.now(), appearance, ...(providerNamespace ? {providerNamespace} : {}) }));
    return load(id);
  }
  async function legacyExists() {
    // Identity keys alone can have been created by an abandoned setup. Only
    // configuration or workspace data constitutes a recoverable old computer.
    return await read('configuration') !== null || await read('workspace_slot') !== null || await read('workspace') !== null;
  }
  async function storedIds(includeRetired = false): Promise<string[]> {
    const start = PREFIX + prefix, end = '_descriptor';
    const ids = (Platform.OS === 'web'
      ? Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) ?? '')
        .filter(key => key.startsWith(start) && key.endsWith(end)).map(key => key.slice(start.length, -end.length))
      : (await FileSystem.readDirectoryAsync(root)).map(name => /^deleting-(legacy|[a-f0-9-]{36})\.json$/.exec(name)?.[1] ?? name));
    const available: string[] = [];
    for (const id of [...new Set(ids.filter(validId))].sort()) {
      if (!includeRetired && await read(retiredKey(id)) === 'yes') continue;
      if (Platform.OS !== 'web') {
        if (id !== 'legacy') {
          const claim = await readGuestComputerClaim(id);
          if (claim && (namespace === DEVICE_LOCAL_NAMESPACE || claim.ownerNamespace !== namespace || claim.issuer !== nativeComputerIssuer())) continue;
          if (namespace === DEVICE_LOCAL_NAMESPACE) {
            const descriptor = await read(descriptorKey(id));
            const home = descriptor ? JSON.parse(descriptor).providerNamespace ?? namespace : namespace;
            if (await readProviderHomeClaim(home)) continue;
          }
        }
      }
      available.push(id);
    }
    return available;
  }
  const hasConfiguration = async (id: string) => await read(computerStorageBinding(await load(id)).keyPrefix + 'configuration') !== null;
  async function sourceIdentity(source: GuestAdmissionIntent) {
    const sourcePrefix = `account_${DEVICE_LOCAL_NAMESPACE}_${source.id}_`;
    const descriptor = await read(sourcePrefix + 'descriptor');
    if (!descriptor || await read(sourcePrefix + 'deleted') === 'yes') throw new Error('Original device-local employee unavailable');
    const value = JSON.parse(descriptor) as {id?: unknown; createdAt?: unknown; providerNamespace?: unknown};
    const employeeId = await read(sourcePrefix + 'employee_id');
    const deviceId = await read(sourcePrefix + 'device_id');
    if (value.id !== source.id || value.createdAt !== source.createdAt || (value.providerNamespace ?? DEVICE_LOCAL_NAMESPACE) !== source.providerNamespace || employeeId !== source.employeeId || deviceId !== source.deviceId) throw new Error('Original device-local identity changed');
    const directory = `${FileSystem.documentDirectory}on-device-computers/${DEVICE_LOCAL_NAMESPACE}/${source.id}/`;
    const info = await FileSystem.getInfoAsync(directory);
    if (!info.exists || !info.isDirectory) throw new Error('Original device-local files unavailable');
  }
  async function installClaimAlias(claim: GuestComputerClaim) {
    if (claim.ownerNamespace !== namespace || claim.issuer !== nativeComputerIssuer() || nativeAccountId === DEVICE_LOCAL_COMPUTER_SCOPE) throw new Error('Native employee belongs to another account');
    await sourceIdentity(claim);
    if (await read(prefix + claim.id + '_deleted') === 'yes') throw new Error('This employee was deleted');
    const saved = await read(descriptorKey(claim.id));
    if (saved !== null) {
      const descriptor = JSON.parse(saved) as {deviceLocalOrigin?: unknown; createdAt?: unknown};
      if (descriptor.deviceLocalOrigin !== true || descriptor.createdAt !== claim.createdAt) throw new Error('Another employee already uses this identity');
      return load(claim.id);
    }
    const directory = root + claim.id + '/';
    const info = await FileSystem.getInfoAsync(directory);
    if (info.exists && (!info.isDirectory || (await FileSystem.readDirectoryAsync(directory)).length)) throw new Error('Existing employee files must be preserved');
    await FileSystem.makeDirectoryAsync(directory, {intermediates: true});
    await write(descriptorKey(claim.id), JSON.stringify({id: claim.id, name: claim.name, createdAt: claim.createdAt, appearance: claim.appearance, deviceLocalOrigin: true, providerNamespace: claim.providerNamespace}));
    return load(claim.id);
  }
  if (nativeAccountId !== DEVICE_LOCAL_COMPUTER_SCOPE) for (const id of await guestClaimIds()) {
    const claim = await readGuestComputerClaim(id);
    if (claim?.ownerNamespace !== namespace || claim.issuer !== nativeComputerIssuer() || await read(prefix + id + '_deleted') === 'yes') continue;
    // One stale claim (its device-local files are gone) must not take down the whole list:
    // skip that employee and keep the phone's other employees available.
    try { await installClaimAlias(claim); }
    catch (error) { console.warn('[computer-registry] Skipped phone employee claim', id, error instanceof Error ? error.message : String(error)); }
  }
  await serial(namespace, async () => {
    const ids = await storedIds(true);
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
    has: async (id: string) => validId(id) && await read(descriptorKey(id)) !== null,
    get: (id: string) => load(id),
    async find(id: string) {
      try { return await load(id); }
      catch (error) { if (error instanceof UnavailableLocalComputer) return null; throw error; }
    },
    async prepareDeviceLocalAdmission(ref: LocalComputerRef, issuer: string, current: () => void, expectedOwnerNamespace?: string) {
      own(ref); current();
      if (namespace !== DEVICE_LOCAL_NAMESPACE || ref.id === 'legacy') throw new Error('Original device-local employee required');
      const binding = computerStorageBinding(ref);
      const providerNamespace = binding.providerNamespace ?? ref.accountNamespace;
      for (const id of await storedIds(true)) if (id !== ref.id && await read(descriptorKey(id)) !== null) {
        const other = await load(id);
        if ((computerStorageBinding(other).providerNamespace ?? other.accountNamespace) === providerNamespace) throw new SharedDeviceLocalProviderHome();
      }
      const employeeId = await read(binding.keyPrefix + 'employee_id');
      const deviceId = await read(binding.keyPrefix + 'device_id'); current();
      if (!employeeId || !deviceId) throw new Error('Open the original employee before connecting it');
      return prepareGuestAdmission({id: ref.id, name: ref.name, createdAt: ref.createdAt, appearance: ref.appearance ?? 0, employeeId, deviceId, providerNamespace}, issuer, current, expectedOwnerNamespace);
    },
    async admitDeviceLocalComputer(request: GuestAdmissionIntent, authority: VerifiedComputerAccount) {
      return serial('device-local-admission', async () => {
        authority.assertCurrent();
        if (nativeAccountId === DEVICE_LOCAL_COMPUTER_SCOPE || authority.accountId.trim().toLowerCase() !== nativeAccountId || authority.issuer !== nativeComputerIssuer()) throw new Error('Verified native account required');
        await sourceIdentity(request); authority.assertCurrent();
        const saved = await read(descriptorKey(request.id));
        const existing = await readGuestComputerClaim(request.id); authority.assertCurrent();
        if (saved !== null && (!existing || existing.ownerNamespace !== namespace || existing.nonce !== request.nonce || JSON.parse(saved).deviceLocalOrigin !== true)) throw new Error('Another employee already uses this identity');
        const directory = root + request.id + '/';
        if (!existing && (await FileSystem.getInfoAsync(directory)).exists && (await FileSystem.readDirectoryAsync(directory)).length) throw new Error('Existing employee files must be preserved');
        authority.assertCurrent();
        const claim = await commitGuestAdmission(request, authority);
        authority.assertCurrent();
        const ref = await installClaimAlias(claim);
        authority.assertCurrent();
        await erase(retiredKey(ref.id));
        await write(prefix + 'default', ref.id);
        authority.assertCurrent();
        await finishGuestAdmission(request.nonce);
        return ref;
      });
    },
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
        if ((await storedIds(true)).length >= 32) throw new Error('Employee limit reached');
        // Do not change the saved default until the new employee finishes setup.
        return createRecord(Crypto.randomUUID(), createCustomerEmployeeName());
      });
    },
    async preview(ref: LocalComputerRef) {
      own(ref);
      const deviceId = await read(computerStorageBinding(ref).keyPrefix + 'device_id');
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
        const descriptor = JSON.parse((await read(descriptorKey(ref.id)))!);
        await write(descriptorKey(ref.id), JSON.stringify({ ...descriptor, id: ref.id, name: nameOf(name), createdAt: current.createdAt, appearance: current.appearance ?? 0 }));
        return load(ref.id);
      });
    },
    select(ref: LocalComputerRef) {
      own(ref);
      return serial(namespace, async () => {
        const current = await load(ref.id);
        await erase(retiredKey(current.id));
        await write(prefix + 'default', current.id);
        return current;
      });
    },
    defaultComputer() {
      return serial(namespace, async () => {
        const selected = await read(prefix + 'default');
        const candidates: { ref: LocalComputerRef; configured: boolean }[] = [];
        for (const id of await storedIds()) {
          if (deletedComputers.has(namespace + ':' + id) || await read(prefix + id + '_deleted') === 'yes' || await read(descriptorKey(id)) === null) continue;
          const ref = await load(id);
          const binding = computerStorageBinding(ref);
          candidates.push({ ref, configured: Boolean(binding.deviceLocalOrigin) || await read(binding.keyPrefix + 'configuration') !== null });
        }
        const saved = candidates.find(candidate => candidate.ref.id === selected);
        const configured = (saved?.configured ? saved : undefined) ?? candidates.find(candidate => candidate.configured);
        async function keep(ref: LocalComputerRef) {
          if (ref.id !== selected) await write(prefix + 'default', ref.id);
          return ref;
        }
        if (configured) return keep(configured.ref);
        // Adoption is an in-place claim, not a copy. Serialize the single legacy
        // claim across accounts so concurrent bootstraps cannot both adopt it.
        const legacy = await serial('legacy-claim', async () => {
          // Signed-out setup must never claim a previous account's computer.
          if (nativeAccountId === DEVICE_LOCAL_COMPUTER_SCOPE) return null;
          const owner = await read('legacy_owner_v2');
          if (await read(retiredKey('legacy')) === 'yes' || await read(prefix + 'legacy_deleted') === 'yes' || (owner !== null && owner !== namespace) || !await legacyExists()) return null;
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
        return keep(legacy ?? saved?.ref ?? candidates[0]?.ref ?? await createRecord(Crypto.randomUUID(), createCustomerEmployeeName()));
      });
    },
    async list(options: { cursor?: string; limit?: number; includeRetired?: boolean } = {}) {
      const limit = options.limit ?? 25;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (options.cursor !== undefined && !validId(options.cursor))) throw new Error('Invalid computer page');
      await (queues.get(namespace) ?? Promise.resolve());
      const ids = (await storedIds(options.includeRetired)).filter(id => !options.cursor || id > options.cursor);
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
