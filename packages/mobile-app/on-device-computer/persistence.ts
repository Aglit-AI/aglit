import { Platform, Share } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import * as SecureStore from 'expo-secure-store';
import type { ConfigureOnDeviceComputerInput } from '@aglit-ai/types/generated/runtime-api-types';
import type { ComputerPersistence } from './runtime';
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

export async function openComputerPersistence(computer?: LocalComputerRef): Promise<ComputerPersistence> {
  const binding = computer ? computerStorageBinding(computer) : null;
  const key = (value: string) => (binding?.keyPrefix ?? '') + value;
  const readValue = (value: string) => read(key(value));
  const writeValue = (value: string, text: string) => write(key(value), text);
  let deviceId = await readValue('device_id');
  if (!deviceId) { deviceId = `mobile-${Crypto.randomUUID()}`; await writeValue('device_id', deviceId); }
  const root = binding?.directory ?? `${FileSystem.documentDirectory}on-device-computer/`;
  if (Platform.OS !== 'web') {
    if (!FileSystem.documentDirectory) throw new Error('Native document storage is unavailable');
    await FileSystem.makeDirectoryAsync(root, { intermediates: true });
  }
  return {
    ...(computer ? { providerNamespace: computer.accountNamespace } : {}),
    ...(computer ? { employeeName: computer.name } : {}),
    deviceId, platform: Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'web',
    async loadWorkspace() {
      if (Platform.OS === 'web') { const saved = await readValue('workspace'); return saved === null ? null : JSON.parse(saved); }
      const slot = await readValue('workspace_slot');
      if (slot === null) return null;
      if (slot !== 'a' && slot !== 'b') throw new Error('Invalid saved workspace slot');
      const path = root + `workspace-${slot}.json`;
      const info = await FileSystem.getInfoAsync(path);
      if (!info.exists || info.isDirectory || info.size > 12 * 1024 * 1024) throw new Error('Saved workspace is missing or exceeds the mobile limit');
      return JSON.parse(await FileSystem.readAsStringAsync(path));
    },
    async saveWorkspace(snapshot) {
      if (Platform.OS === 'web') { await writeValue('workspace', JSON.stringify(snapshot)); return; }
      // Write the inactive slot, then atomically switch the small Keychain pointer.
      // A failed or interrupted write leaves the previously committed workspace readable.
      const slot = await readValue('workspace_slot') === 'a' ? 'b' : 'a';
      await FileSystem.writeAsStringAsync(root + `workspace-${slot}.json`, JSON.stringify(snapshot));
      await writeValue('workspace_slot', slot);
    },
    async loadLinuxMigration() { return await readValue('linux_workspace_imported_v1') === 'yes'; },
    saveLinuxMigration: () => writeValue('linux_workspace_imported_v1', 'yes'),
    async loadConfiguration() {
      const saved = await readValue('configuration');
      return saved === null ? null : JSON.parse(saved) as ConfigureOnDeviceComputerInput;
    },
    saveConfiguration: configuration => writeValue('configuration', JSON.stringify(configuration)),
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
export async function openNativeSessionPersistence(computer?: LocalComputerRef) {
  const binding = computer ? computerStorageBinding(computer) : null;
  const key = (value: string) => (binding?.keyPrefix ?? '') + value;
  const readValue = (value: string) => read(key(value));
  const writeValue = (value: string, text: string) => write(key(value), text);
  let agentId = await readValue('agent_id');
  if (!agentId) { agentId = Crypto.randomUUID(); await writeValue('agent_id', agentId); }
  const root = binding?.directory ?? `${FileSystem.documentDirectory}on-device-computer/`;
  if (Platform.OS !== 'web') {
    if (!FileSystem.documentDirectory) throw new Error('Native document storage is unavailable');
    await FileSystem.makeDirectoryAsync(root, { intermediates: true });
  }
  return {
    agentId,
    async load(): Promise<unknown> {
      if (Platform.OS === 'web') { const saved = await readValue('sessions'); return saved === null ? null : JSON.parse(saved); }
      const slot = await readValue('sessions_slot');
      if (slot === null) return null;
      if (slot !== 'a' && slot !== 'b') throw new Error('Invalid saved sessions slot');
      const path = root + `sessions-${slot}.json`, info = await FileSystem.getInfoAsync(path);
      if (!info.exists || info.isDirectory || info.size > 12 * 1024 * 1024) throw new Error('Saved sessions are missing or exceed the mobile limit');
      return JSON.parse(await FileSystem.readAsStringAsync(path));
    },
    async save(snapshot: import('./sessionStore').NativeSessionSnapshot) {
      if (Platform.OS === 'web') { await writeValue('sessions', JSON.stringify(snapshot)); return; }
      const slot = await readValue('sessions_slot') === 'a' ? 'b' : 'a';
      await FileSystem.writeAsStringAsync(root + `sessions-${slot}.json`, JSON.stringify(snapshot));
      await writeValue('sessions_slot', slot);
    },
  };
}

export async function openNativeTaskPersistence(computer?: LocalComputerRef) {
  const binding = computer ? computerStorageBinding(computer) : null;
  const key = (value: string) => (binding?.keyPrefix ?? '') + value;
  const readValue = (value: string) => read(key(value));
  const writeValue = (value: string, text: string) => write(key(value), text);
  const root = binding?.directory ?? `${FileSystem.documentDirectory}on-device-computer/`;
  if (Platform.OS !== 'web') {
    if (!FileSystem.documentDirectory) throw new Error('Native document storage is unavailable');
    await FileSystem.makeDirectoryAsync(root, { intermediates: true });
  }
  return {
    async load(): Promise<unknown> {
      if (Platform.OS === 'web') { const saved = await readValue('tasks'); return saved === null ? null : JSON.parse(saved); }
      const slot = await readValue('tasks_slot');
      if (slot === null) return null;
      if (slot !== 'a' && slot !== 'b') throw new Error('Invalid saved tasks slot');
      const path = root + `tasks-${slot}.json`, info = await FileSystem.getInfoAsync(path);
      if (!info.exists || info.isDirectory || info.size > 4_000_000) throw new Error('Saved tasks are missing or exceed the mobile limit');
      return JSON.parse(await FileSystem.readAsStringAsync(path));
    },
    async save(snapshot: import('./taskStore').NativeTaskSnapshot) {
      if (Platform.OS === 'web') { await writeValue('tasks', JSON.stringify(snapshot)); return; }
      const slot = await readValue('tasks_slot') === 'a' ? 'b' : 'a';
      await FileSystem.writeAsStringAsync(root + `tasks-${slot}.json`, JSON.stringify(snapshot));
      await writeValue('tasks_slot', slot);
    },
  };
}
