import { useEffect, useSyncExternalStore } from 'react';
import { Appearance, Platform, useColorScheme } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import palette from '../../types/src/appearance-palette.json';

type AppearancePreference = 'system' | 'light' | 'dark';
const storageKey = 'aglit_appearance_v1';
let preference: AppearancePreference = 'system';
let revision = 0;
let restoring: Promise<void> | undefined;
let saving = Promise.resolve();
let lastReceived: AppearancePreference | undefined;
const listeners = new Set<() => void>();
const validPreference = (value: unknown): value is AppearancePreference =>
  value === 'system' || value === 'light' || value === 'dark';
const publish = (value: AppearancePreference) => {
  if (preference === value) return;
  preference = value;
  if (Platform.OS === 'ios') Appearance.setColorScheme(value === 'system' ? null : value);
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => preference;
function restorePreference() {
  if (restoring) return restoring;
  const started = revision;
  restoring = (async () => {
    const value = Platform.OS === 'web' ? globalThis.localStorage?.getItem(storageKey) : await SecureStore.getItemAsync(storageKey);
    if (started === revision && validPreference(value)) publish(value);
  })().catch(() => {});
  return restoring;
}

/** Accept only an appearance message after the caller has verified its document origin. */
export function receiveDeviceAppearanceMessage(data: string): boolean {
  if (data.length > 160) return false;
  let message: unknown;
  try { message = JSON.parse(data); } catch { return false; }
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
  const value = message as Record<string, unknown>;
  if (value.type !== 'aglit:appearance' || Object.keys(value).length !== 2 || !validPreference(value.preference)) return false;
  const next = value.preference;
  revision++;
  publish(next);
  if (lastReceived === next) return true;
  lastReceived = next;
  saving = saving.catch(() => {}).then(async () => {
    if (Platform.OS === 'web') globalThis.localStorage?.setItem(storageKey, next);
    else await SecureStore.setItemAsync(storageKey, next, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
  }).catch(() => {});
  return true;
}

const light = { ...palette.light, dark: false, action: palette.light.primary, onAction: palette.light.onPrimary };
const dark = { ...palette.dark, dark: true, action: palette.dark.primary, onAction: palette.dark.onPrimary };
export function useDevicePalette() {
  const scheme = useColorScheme();
  const selected = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => { void restorePreference(); }, []);
  return (selected === 'dark' || selected === 'system' && scheme === 'dark') ? dark : light;
}
