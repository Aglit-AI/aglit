import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { computerStorageBinding, type LocalComputerRef } from './computerRegistry';

const writes = new Map<string, Promise<unknown>>();
/** Record key names only, so explicit deletion can remove this computer's secure
 * records without enumerating another employee's data or the app's keychain. */
export function writeComputerRecord(ref: LocalComputerRef | undefined, key: string, action: () => Promise<void>) {
  if (!ref || Platform.OS === 'web') return action();
  const binding = computerStorageBinding(ref);
  const pending = (writes.get(binding.cacheKey) ?? Promise.resolve()).catch(() => {}).then(async () => {
    computerStorageBinding(ref);
    // A retained native descriptor can outlive its Documents directory after reinstall.
    await FileSystem.makeDirectoryAsync(binding.directory, { intermediates: true });
    computerStorageBinding(ref);
    const file = binding.directory + 'storage-keys.json';
    const info = await FileSystem.getInfoAsync(file);
    const keys: string[] = info.exists ? JSON.parse(await FileSystem.readAsStringAsync(file)) : [];
    if (!Array.isArray(keys) || keys.length > 4096 || keys.some(value => typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(value))) throw new Error('Invalid computer storage index');
    if (!keys.includes(key)) await FileSystem.writeAsStringAsync(file, JSON.stringify([...keys, key]));
    computerStorageBinding(ref);
    await action();
  });
  writes.set(binding.cacheKey, pending);
  return pending;
}
export async function settleComputerRecords(key: string) { await writes.get(key); }
