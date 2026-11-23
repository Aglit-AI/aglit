import { useSyncExternalStore } from 'react';
import { resolvePublicAccountOrigin } from '../../../config/publicAccountOrigin';
import { getPublicChatAuthGeneration, getRemotePublicApiAuthHeaders, getRemoteUserEmail, PUBLIC_CHAT_AUTH_CHANGED_EVENT } from '../../../config/api-auth-storage';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';

// Authentication material stays in this private closure, never cache keys or React state.
let fingerprint: string | undefined;
let epoch = 0;
const resets = new Set<() => void>();
export const projectReadScope = () => {
  const state = useRemoteScopeStore.getState();
  const next = JSON.stringify([
    typeof window === 'undefined' ? '' : resolvePublicAccountOrigin(window.location.origin),
    getRemoteUserEmail(), getPublicChatAuthGeneration(), state.cacheEpoch, state.apiBasePath,
    Object.entries(getRemotePublicApiAuthHeaders()).sort(([a], [b]) => a.localeCompare(b)),
  ]);
  if (next !== fingerprint) {
    fingerprint = next;
    epoch++;
    for (const reset of resets) reset();
  }
  return epoch;
};
const subscribe = (notify: () => void) => {
  const unsubscribe = useRemoteScopeStore.subscribe(notify);
  if (typeof window === 'undefined') return unsubscribe;
  window.addEventListener(PUBLIC_CHAT_AUTH_CHANGED_EVENT, notify);
  window.addEventListener('storage', notify);
  return () => {
    unsubscribe();
    window.removeEventListener(PUBLIC_CHAT_AUTH_CHANGED_EVENT, notify);
    window.removeEventListener('storage', notify);
  };
};
export const useProjectReadScope = () => useSyncExternalStore(subscribe, projectReadScope, projectReadScope);

// Active reads only: no timers, no persisted code, and no stale authorization fallback.
export const createProjectReadCache = <T,>() => {
  const entries = new Map<string, { value: T; at: number; bytes: number }>();
  let bytes = 0;
  const remove = (key: string) => {
    bytes -= entries.get(key)?.bytes ?? 0;
    entries.delete(key);
  };
  const clear = () => { entries.clear(); bytes = 0; };
  resets.add(clear);
  const prune = () => {
    for (const [key, entry] of entries)
      if (Date.now() - entry.at >= 60_000) remove(key);
  };
  return {
    dispose() { resets.delete(clear); clear(); },
    get(scope: number, key: string): T | undefined {
      if (scope !== projectReadScope()) return;
      prune();
      const entry = entries.get(key);
      if (entry) { entries.delete(key); entries.set(key, entry); }
      return entry?.value;
    },
    set(scope: number, key: string, value: T) {
      if (scope !== projectReadScope()) return;
      prune(); remove(key);
      // UTF-16 serialized size is a conservative retained-payload budget.
      let size: number;
      try { size = JSON.stringify(value).length * 2; } catch { return; }
      if (size > 2 * 1024 * 1024) return;
      while (entries.size >= 16 || bytes + size > 8 * 1024 * 1024)
        remove(entries.keys().next().value!);
      entries.set(key, { value, at: Date.now(), bytes: size }); bytes += size;
    },
    delete(scope: number, key: string) {
      if (scope === projectReadScope()) remove(key);
    },
  };
};
