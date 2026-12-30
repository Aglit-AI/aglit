import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { customerHostBridge, customerHostMediaReadScope, subscribeCustomerHostTransport } from '../../../api/customer-host-transport';

const TTL_MS = 30_000;
const MAX_FRAMES = 4;
const frames = new Map<string, { src: string; timer: ReturnType<typeof setTimeout> }>();
const listeners = new Map<string, Set<() => void>>();
const publishers = new Map<string, Set<() => void>>();

/** Only sample an active desktop while a visible document needs its thumbnail. */
export function scheduleDesktopPreview(key: string, publish: () => void): () => void {
  const group = publishers.get(key) ?? new Set<() => void>();
  let timer: number | undefined;
  const sync = () => {
    if (document.visibilityState !== 'visible' || !nativeDesktopPreviewRequested(key)) {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    } else if (timer === undefined) {
      timer = window.setInterval(publish, 2_000);
      publish();
    }
  };
  group.add(sync);
  publishers.set(key, group);
  document.addEventListener('visibilitychange', sync);
  sync();
  return () => {
    if (timer !== undefined) window.clearInterval(timer);
    document.removeEventListener('visibilitychange', sync);
    group.delete(sync);
    if (!group.size) publishers.delete(key);
  };
}
type PreviewObservation = { device?: 'missing' | 'presentation' | 'device'; binding?: boolean; decoded?: boolean; demand?: boolean; current?: boolean; frame?: boolean };
const observations = new Set<string>();
let observationSequence = 0;
/** Closed source-only telemetry; hashes correlate partitions without emitting identities. */
export function observeNativeDesktopPreview(stage: 'publisher' | 'consumer' | 'sample' | 'stored', key: string | null,
  facts: PreviewObservation = {}): void {
  if (!import.meta.hot || !customerHostBridge() || observationSequence >= 32) return;
  let scope = false; try { scope = Boolean(customerHostMediaReadScope()); } catch { /* Observation only. */ }
  const record = { version: 1, stage, scope, device: facts.device ?? 'missing', binding: facts.binding === true,
    decoded: facts.decoded === true, demand: facts.demand === true, current: facts.current === true, frame: facts.frame === true };
  const observation = JSON.stringify([key, record]); if (observations.has(observation)) return;
  observations.add(observation); const sequence = ++observationSequence;
  void (async () => {
    const bytes = key ? await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)) : null;
    const keyHash = bytes ? Array.from(new Uint8Array(bytes).slice(0, 8), value => value.toString(16).padStart(2, '0')).join('') : null;
    import.meta.hot?.send('aglit:native-preview-observation', { ...record, keyHash, sequence });
  })().catch(() => {});
}
function notify(key: string): void {
  for (const listener of listeners.get(key) ?? []) {
    try { listener(); } catch { /* One observer cannot interrupt cache custody. */ }
  }
}

function previewKey(deviceId: string | null | undefined): string | null {
  if (!deviceId || deviceId.length > 512 || /[\x00-\x1f\x7f]/.test(deviceId)) return null;
  try {
    const scope = customerHostMediaReadScope();
    return scope ? JSON.stringify([scope.namespace, scope.epoch, deviceId]) : null;
  } catch { return null; }
}

// Attached device identifiers (especially simulators) are local to their host.
function mobilePreviewKey(host: string, device: string, { activeContext, cacheEpoch } = useRemoteScopeStore.getState()): string | null {
  const account = activeContext?.authenticatedEmail;
  return account && host && device && device !== host
    ? JSON.stringify(['mobile', cacheEpoch, account, host, device]) : null;
}

export function useMobilePreviewKey(host?: string | null, device?: string | null) {
  return useRemoteScopeStore(state => host && device ? mobilePreviewKey(host, device, state) : null);
}

function isCurrentKey(key: string): boolean {
  try {
    const value = JSON.parse(key);
    if (!Array.isArray(value)) return false;
    if (value.length === 5 && value[0] === 'mobile') {
      return mobilePreviewKey(value[3], value[4]) === key;
    }
    return value.length === 3 &&
      typeof value[2] === 'string' && previewKey(value[2]) === key;
  } catch { return false; }
}

/** Native presentation partition only. Publication additionally requires the
 * current admitted full-desktop RTC binding and its already-decoded stream. */
export function useNativeDesktopPreviewKey(deviceId: string | null | undefined): string | null {
  return useSyncExternalStore(subscribeCustomerHostTransport,
    useCallback(() => previewKey(deviceId), [deviceId]), () => null);
}

function remove(key: string): void {
  const frame = frames.get(key);
  if (!frame) return;
  clearTimeout(frame.timer); frames.delete(key);
  notify(key);
}

export function nativeDesktopPreviewRequested(key: string): boolean {
  return isCurrentKey(key) && Boolean(listeners.get(key)?.size);
}

export function rememberNativeDesktopPreview(key: string, src: string): void {
  if (!isCurrentKey(key) ||
      src.length > 256 * 1024 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(src)) return;
  const old = frames.get(key); if (old) clearTimeout(old.timer);
  frames.delete(key);
  const frame = { src, timer: setTimeout(() => remove(key), TTL_MS) };
  frames.set(key, frame);
  while (frames.size > MAX_FRAMES) remove(frames.keys().next().value!);
  notify(key);
  observeNativeDesktopPreview('stored', key, { current: true, frame: true });
}

/** Passive cards consume only frames from this native namespace/epoch/device;
 * no viewer, native capture or backend request is opened by this hook. */
export function useNativeDesktopPreviewFrame(deviceId: string | null | undefined, enabled: boolean): string | null {
  const key = useNativeDesktopPreviewKey(enabled ? deviceId : null);
  useEffect(() => { observeNativeDesktopPreview('consumer', key, {
    device: !deviceId ? 'missing' : deviceId.startsWith('agent:') ? 'presentation' : 'device',
    binding: enabled, current: Boolean(key && isCurrentKey(key)), demand: Boolean(key && listeners.get(key)?.size),
    frame: Boolean(key && frames.has(key)),
  }); }, [key, deviceId, enabled]);
  return usePreviewFrame(key);
}

export function useMobilePreviewFrame(host: string, device: string) {
  const remote = useMobilePreviewKey(host, device);
  const native = useNativeDesktopPreviewKey(device);
  return usePreviewFrame(native ?? remote);
}

function usePreviewFrame(key: string | null) {
  return useSyncExternalStore(useCallback(listener => {
    if (!key) return () => {};
    const current = listeners.get(key) ?? new Set<() => void>();
    current.add(listener); listeners.set(key, current);
    if (current.size === 1) for (const sync of publishers.get(key) ?? []) sync();
    return () => {
      current.delete(listener);
      if (!current.size) {
        listeners.delete(key);
        for (const sync of publishers.get(key) ?? []) sync();
      }
    };
  }, [key]), useCallback(() => key && isCurrentKey(key) ? frames.get(key)?.src ?? null : null, [key]), () => null);
}
