import { retainMobileRuntimeState } from '../voice/retainMobileRuntimeState';
import { recordNativeSyncCapabilities } from './nativeComputerDiagnostics';
import { folderSyncStorage, mobileFolderSyncAvailable } from './folderSyncStorage';
import { readMobileModelSelection, type MobileModelSelection } from './mobileModelSelection';
import { writeComputerRecord } from './computerStorage';
import { NativeModules, Platform, Share } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import * as SecureStore from 'expo-secure-store';
import type { ConfigureOnDeviceComputerInput } from '@aglit-ai/types/generated/runtime-api-types';
import type { ComputerPersistence } from './runtime';
import type { BrowserPersistence, BrowserSnapshot } from './browserState';
import { computerStorageBinding, type LocalComputerRef } from './computerRegistry';

const PREFIX = 'aglit_on_device_computer_v1_';

async function read(key: string): Promise<string | null> {
  return Platform.OS === 'web' ? localStorage.getItem(PREFIX + key) : SecureStore.getItemAsync(PREFIX + key);
}
async function write(key: string, value: string | null) {
  if (Platform.OS === 'web') {
    if (value === null) localStorage.removeItem(PREFIX + key);
    else localStorage.setItem(PREFIX + key, value);
  } else if (value === null) await SecureStore.deleteItemAsync(PREFIX + key);
  else await SecureStore.setItemAsync(PREFIX + key, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
}

export type MissingSnapshotKind = 'workspace' | 'sessions' | 'tasks';
type MissingSnapshotHandler = (kind: MissingSnapshotKind) => void;

function nativeSnapshot(root: string, kind: MissingSnapshotKind | 'previews' | 'browser', readValue: (key: string) => Promise<string | null>, writeValue: (key: string, text: string) => Promise<void>, onMissing?: MissingSnapshotHandler, byteLimit?: number) {
  let loadedSlot: 'a' | 'b' | undefined;
  return {
    async load(): Promise<unknown> {
      const slot = await readValue(`${kind}_slot`);
      if (slot === null) return null;
      if (slot !== 'a' && slot !== 'b') throw new Error(`Invalid saved ${kind} slot`);
      for (const candidate of [slot, slot === 'a' ? 'b' : 'a'] as const) {
        const path = root + `${kind}-${candidate}.json`, info = await FileSystem.getInfoAsync(path);
        if (!info.exists) continue;
        if (info.isDirectory) throw new Error(`Saved ${kind} slot ${candidate} is a directory, not a file`);
        if (byteLimit !== undefined && info.size > byteLimit) throw new Error(`Saved ${kind} exceeds the mobile storage limit`);
        const snapshot = JSON.parse(await FileSystem.readAsStringAsync(path));
        // Repair the pointer before a later save can overwrite the missing slot.
        if (candidate !== slot) await writeValue(`${kind}_slot`, candidate);
        loadedSlot = candidate;
        return snapshot;
      }
      // iOS Keychain can survive a reinstall after the app's files are gone.
      // Establish an empty committed baseline without changing identity/settings.
      // A failed later save must not make its inactive slot look committed.
      const path = root + `${kind}-${slot}.json`;
      if ((await FileSystem.getInfoAsync(path)).exists) throw new Error(`Saved ${kind} changed while opening; retry`);
      await FileSystem.writeAsStringAsync(path, 'null');
      loadedSlot = slot;
      if (kind !== 'previews' && kind !== 'browser') onMissing?.(kind);
      return null;
    },
    async save(snapshot: unknown) {
      const slot = (loadedSlot ?? await readValue(`${kind}_slot`)) === 'a' ? 'b' : 'a';
      await FileSystem.writeAsStringAsync(root + `${kind}-${slot}.json`, JSON.stringify(snapshot));
      await writeValue(`${kind}_slot`, slot);
      loadedSlot = slot;
    },
  };
}

const identityState = retainMobileRuntimeState('computer-identity-writes:v1', () => ({
  pending: Promise.resolve() as Promise<unknown>,
}));
/** Serialize first-open/key upgrades so concurrent callers retain one employee UUID. */
function employeeIdentity(readValue: (key: string) => Promise<string | null>, writeValue: (key: string, value: string | null) => Promise<void>): Promise<string> {
  const pending = identityState.pending.catch(() => undefined).then(async () => {
  const previous = await readValue('agent_id');
  if (previous) {
    await writeValue('employee_id', previous);
    await writeValue('agent_id', null);
    return previous;
  }
  const saved = await readValue('employee_id');
  if (saved) return saved;
  const created = Crypto.randomUUID();
  await writeValue('employee_id', created);
  return created;
  });
  identityState.pending = pending;
  return pending;
}

export async function openComputerPersistence(computer?: LocalComputerRef, onMissing?: MissingSnapshotHandler): Promise<ComputerPersistence> {
  const binding = computer ? computerStorageBinding(computer) : null;
  const key = (value: string) => (binding?.keyPrefix ?? '') + value;
  const readValue = (value: string) => { if (computer) computerStorageBinding(computer); return read(key(value)); };
  const writeValue = (value: string, text: string | null) => writeComputerRecord(computer, value, () => write(key(value), text));
  // Independent Keychain reads; employeeIdentity serializes its own writes.
  // This is the same employee ID used by the native chat/session store.
  let [deviceId, employeeId] = await Promise.all([readValue('device_id'), employeeIdentity(readValue, writeValue)]);
  if (!deviceId) { deviceId = `mobile-${Crypto.randomUUID()}`; await writeValue('device_id', deviceId); }
  const root = binding?.directory ?? `${FileSystem.documentDirectory}on-device-computer/`;
  if (Platform.OS !== 'web') {
    if (!FileSystem.documentDirectory) throw new Error('Native document storage is unavailable');
    await FileSystem.makeDirectoryAsync(root, { intermediates: true });
  }
  const workspace = nativeSnapshot(root, 'workspace', readValue, writeValue, onMissing, 12 * 1024 * 1024);
  const syncedFiles = computer && mobileFolderSyncAvailable() ? folderSyncStorage(computer, undefined, {employeeId, deviceId}) : undefined;
  recordNativeSyncCapabilities({modulePresent:Boolean(NativeModules.MobileComputerExecutionModule),
    replaceFunctionPresent:typeof NativeModules.MobileComputerExecutionModule?.replaceSyncFile==='function',
    storageSyncedFilesPresent:Boolean(syncedFiles),computerRefPresent:Boolean(computer)});
  return {
    ...(computer ? { providerNamespace: binding?.providerNamespace ?? computer.accountNamespace } : {}),
    ...(computer ? { employeeName: computer.name, appearance: computer.appearance } : {}),
    ...(syncedFiles ? { syncedFiles } : {}),
    deviceId, employeeId, platform: Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'web',
    async openBrowserProfile(accountKey: string): Promise<BrowserPersistence> {
      // The caller supplies the native account context, never a tool/page value.
      const accountHash = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, JSON.stringify([employeeId, accountKey]));
      const profileKey = 'browser_profile_' + accountHash;
      let profileId = await readValue(profileKey);
      if (profileId === null) { profileId = Crypto.randomUUID(); await writeValue(profileKey, profileId); }
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(profileId)) throw new Error('Saved browser profile could not be opened');
      const browserRoot = root + 'browser/' + profileId + '/';
      if (Platform.OS !== 'web') await FileSystem.makeDirectoryAsync(browserRoot, { intermediates: true });
      const profileRead = (name: string) => readValue('browser_' + profileId + '_' + name);
      const profileWrite = (name: string, text: string) => writeValue('browser_' + profileId + '_' + name, text);
      const snapshot = nativeSnapshot(browserRoot, 'browser', profileRead, profileWrite, undefined, 1024 * 1024);
      let saving: Promise<void> = Promise.resolve();
      return {
        profileId,
        async load() {
          await saving.catch(() => {});
          if (Platform.OS !== 'web') return snapshot.load();
          const text = await profileRead('snapshot');
          if (text !== null && text.length > 1024 * 1024) throw new Error('Saved browser data exceeds its storage limit');
          return text === null ? null : JSON.parse(text);
        },
        save(value: BrowserSnapshot) {
          const text = JSON.stringify(value);
          if (text.length > 1024 * 1024) return Promise.reject(new Error('Browser data exceeds its storage limit'));
          const task = saving.catch(() => {}).then(() => Platform.OS === 'web' ? profileWrite('snapshot', text) : snapshot.save(JSON.parse(text)));
          saving = task;
          return task;
        },
      };
    },
    async loadWorkspace() {
      if (Platform.OS === 'web') { const saved = await readValue('workspace'); return saved === null ? null : JSON.parse(saved); }
      return workspace.load();
    },
    async saveWorkspace(snapshot) {
      if (Platform.OS === 'web') { await writeValue('workspace', JSON.stringify(snapshot)); return; }
      await workspace.save(snapshot);
    },
    async loadLinuxMigration() { return await readValue(NativeModules.MobileLinuxModule?.runtimeKind === 'android-native' ? 'android_native_workspace_imported_v1' : NativeModules.MobileLinuxModule?.containerEngineVersion === 2 ? 'linux_workspace_imported_v2' : 'linux_workspace_imported_v1') === 'yes'; },
    saveLinuxMigration: () => writeValue(NativeModules.MobileLinuxModule?.runtimeKind === 'android-native' ? 'android_native_workspace_imported_v1' : NativeModules.MobileLinuxModule?.containerEngineVersion === 2 ? 'linux_workspace_imported_v2' : 'linux_workspace_imported_v1', 'yes'),
    async loadConfiguration() {
      const saved = await readValue('configuration');
      if (saved === null) return null;
      const record = JSON.parse(saved);
      if (record?.version === 2) {
        if (Object.keys(record).some(key => !['version', 'configuration', 'modelSelection'].includes(key))) throw new Error('Invalid saved model selection');
        const selection = readMobileModelSelection(record.modelSelection);
        if (selection.provider !== (record.configuration?.provider ?? 'codex') || selection.model !== record.configuration?.model)
          throw new Error('Saved model selection does not match this computer');
        return record.configuration as ConfigureOnDeviceComputerInput;
      }
      return record as ConfigureOnDeviceComputerInput;
    },
    async loadModelSelection() {
      const saved = await readValue('configuration');
      const record = saved === null ? null : JSON.parse(saved);
      return record?.version === 2 ? readMobileModelSelection(record.modelSelection) : null;
    },
    async saveModelSelection(configuration: ConfigureOnDeviceComputerInput, selection: MobileModelSelection) {
      readMobileModelSelection(selection);
      if (selection.provider !== (configuration.provider ?? 'codex') || selection.model !== configuration.model) throw new Error('Model selection changed');
      await writeValue('configuration', JSON.stringify({ version: 2, configuration, modelSelection: selection }));
    },
    async saveConfiguration(configuration) {
      const saved = await readValue('configuration');
      const record = saved === null ? null : JSON.parse(saved);
      if (record?.version === 2 && record.configuration?.model === configuration.model &&
          (record.configuration?.provider ?? 'codex') === (configuration.provider ?? 'codex')) {
        await writeValue('configuration', JSON.stringify({ version: 2, configuration, modelSelection: readMobileModelSelection(record.modelSelection) }));
      } else await writeValue('configuration', JSON.stringify(configuration));
    },
  };
}

export async function shareComputerFile(name: string, content: string) {
  if (Platform.OS === 'web') {
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = name; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000); return;
  }
  if (Platform.OS === 'ios' && FileSystem.cacheDirectory) {
    const safeName = name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'document.txt';
    const uri = `${FileSystem.cacheDirectory}aglit-export-${safeName}`;
    await FileSystem.writeAsStringAsync(uri, content);
    try { await Share.share({ title: name, url: uri }); }
    finally { await FileSystem.deleteAsync(uri, { idempotent: true }); }
  } else await Share.share({ title: name, message: content });
}

/** Histories stay inside this installation; the Keychain pointer commits each snapshot. */
export async function openNativeSessionPersistence(computer?: LocalComputerRef, onMissing?: MissingSnapshotHandler) {
  const binding = computer ? computerStorageBinding(computer) : null;
  const key = (value: string) => (binding?.keyPrefix ?? '') + value;
  const readValue = (value: string) => { if (computer) computerStorageBinding(computer); return read(key(value)); };
  const writeValue = (value: string, text: string | null) => writeComputerRecord(computer, value, () => write(key(value), text));
  const root = binding?.directory ?? `${FileSystem.documentDirectory}on-device-computer/`;
  if (Platform.OS !== 'web') {
    if (!FileSystem.documentDirectory) throw new Error('Native document storage is unavailable');
    await FileSystem.makeDirectoryAsync(root, { intermediates: true });
  }
  const sessions = nativeSnapshot(root, 'sessions', readValue, writeValue, onMissing);
  // The identity check below reads the same committed snapshot the store opens
  // with. Hand that one read to the store's first load instead of reading and
  // parsing the largest saved file twice on every employee open.
  let preloaded: { snapshot: unknown } | undefined;
  let employeeId: string;
  if (computer && Platform.OS !== 'web') {
    const [identity, saved, originalDeviceId] = await Promise.all([employeeIdentity(readValue, writeValue),
      sessions.load() as Promise<import('./sessionStore').NativeSessionSnapshot | null>, readValue('device_id')]);
    employeeId = identity; preloaded = { snapshot: saved };
    if (saved?.version === 1 && Array.isArray(saved.sessions) && saved.sessions.length > 0 && saved.sessions.length <= 100) {
      const owners = new Set(saved.sessions.map(entry => {
        const conversation = entry.conversation as typeof entry.conversation & {agentId?: string};
        return conversation?.employeeId ?? conversation?.agentId;
      }));
      const original = owners.size === 1 ? [...owners][0] : undefined;
      if (original && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(original) &&
          saved.sessions.every(entry => entry.conversation?.sessionContext?.deviceId === originalDeviceId) && original !== employeeId) {
        // This exact native account/computer still owns its original device and
        // saved chats. Repair the identity key; never reassign those chats.
        await writeValue('employee_id', original);
        employeeId = original;
      }
    }
  } else employeeId = await employeeIdentity(readValue, writeValue);
  return {
    employeeId,
    async load(): Promise<unknown> {
      if (Platform.OS === 'web') { const saved = await readValue('sessions'); return saved === null ? null : JSON.parse(saved); }
      const first = preloaded; preloaded = undefined;
      return first ? first.snapshot : sessions.load();
    },
    async save(snapshot: import('./sessionStore').NativeSessionSnapshot) {
      if (Platform.OS === 'web') { await writeValue('sessions', JSON.stringify(snapshot)); return; }
      preloaded = undefined;
      await sessions.save(snapshot);
    },
  };
}

export async function openNativeTaskPersistence(computer?: LocalComputerRef, onMissing?: MissingSnapshotHandler) {
  const binding = computer ? computerStorageBinding(computer) : null;
  const key = (value: string) => (binding?.keyPrefix ?? '') + value;
  const readValue = (value: string) => { if (computer) computerStorageBinding(computer); return read(key(value)); };
  const writeValue = (value: string, text: string | null) => writeComputerRecord(computer, value, () => write(key(value), text));
  const root = binding?.directory ?? `${FileSystem.documentDirectory}on-device-computer/`;
  if (Platform.OS !== 'web') {
    if (!FileSystem.documentDirectory) throw new Error('Native document storage is unavailable');
    await FileSystem.makeDirectoryAsync(root, { intermediates: true });
  }
  const tasks = nativeSnapshot(root, 'tasks', readValue, writeValue, onMissing, 4_000_000);
  return {
    async load(): Promise<unknown> {
      if (Platform.OS === 'web') { const saved = await readValue('tasks'); return saved === null ? null : JSON.parse(saved); }
      return tasks.load();
    },
    async save(snapshot: import('./taskStore').NativeTaskSnapshot) {
      if (Platform.OS === 'web') { await writeValue('tasks', JSON.stringify(snapshot)); return; }
      await tasks.save(snapshot);
    },
  };
}

/** Small device/account-local cache of real captured preview frames, separate from chat history. */
export async function openNativePreviewPersistence(computer?: LocalComputerRef) {
  const binding = computer ? computerStorageBinding(computer) : null;
  const root = binding?.directory ?? `${FileSystem.documentDirectory}on-device-computer/`;
  const key = (value: string) => (binding?.keyPrefix ?? '') + value;
  if (Platform.OS === 'web') return { load: async () => null, save: async (_value: unknown) => {} };
  if (!FileSystem.documentDirectory) throw new Error('Native document storage is unavailable');
  await FileSystem.makeDirectoryAsync(root, { intermediates: true });
  return nativeSnapshot(root, 'previews', value => read(key(value)), (value, text) => writeComputerRecord(computer, value, () => write(key(value), text)), undefined, 6 * 1024 * 1024);
}
