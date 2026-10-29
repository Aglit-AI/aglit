import { useCallback, useSyncExternalStore } from 'react';
import { customerHostChatReadScope, subscribeCustomerHostTransport } from '../../../api/customer-host-transport';

const TTL_MS = 30_000;
const MAX_FRAMES = 4;
const frames = new Map<string, { src: string; timer: ReturnType<typeof setTimeout> }>();
const listeners = new Map<string, Set<() => void>>();
function notify(key: string): void {
  for (const listener of listeners.get(key) ?? []) {
    try { listener(); } catch { /* One observer cannot interrupt cache custody. */ }
  }
}

function previewKey(deviceId: string | null | undefined): string | null {
  if (!deviceId || deviceId.length > 512 || /[\x00-\x1f\x7f]/.test(deviceId)) return null;
  try {
    const scope = customerHostChatReadScope();
    return scope ? JSON.stringify([scope.namespace, scope.epoch, deviceId]) : null;
  } catch { return null; }
}

function isCurrentKey(key: string): boolean {
  try { const value = JSON.parse(key); return Array.isArray(value) && value.length === 3 &&
    typeof value[2] === 'string' && previewKey(value[2]) === key; } catch { return false; }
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
}

/** Passive cards consume only frames from this native namespace/epoch/device;
 * no viewer, native capture or backend request is opened by this hook. */
export function useNativeDesktopPreviewFrame(deviceId: string | null | undefined, enabled: boolean): string | null {
  const key = useNativeDesktopPreviewKey(enabled ? deviceId : null);
  return useSyncExternalStore(useCallback(listener => {
    if (!key) return () => {};
    const current = listeners.get(key) ?? new Set<() => void>();
    current.add(listener); listeners.set(key, current);
    return () => { current.delete(listener); if (!current.size) listeners.delete(key); };
  }, [key]), useCallback(() => key && isCurrentKey(key) ? frames.get(key)?.src ?? null : null, [key]), () => null);
}
