import { useSyncExternalStore } from 'react';
import { readDesktopWebClient } from '../../../config/api-auth-storage';
import { DESKTOP_SOURCE_KEY } from './desktopVideoDemand';

// This hint identifies the screen hosting this browser. It grants no access.
function readSource() {
  const source = readDesktopWebClient()?.previewSourceDeviceId;
  if (source) return source;
  try {
    return window.localStorage.getItem(DESKTOP_SOURCE_KEY);
  } catch {
    return null;
  }
}

function subscribe(notify: () => void) {
  const sync = (event: StorageEvent) => {
    if (!event.key || event.key === DESKTOP_SOURCE_KEY) notify();
  };
  window.addEventListener('storage', sync);
  return () => window.removeEventListener('storage', sync);
}

const empty = () => null;
const inactive = () => () => {};

export function useDesktopSourceDevice(enabled: boolean) {
  return useSyncExternalStore(enabled ? subscribe : inactive, enabled ? readSource : empty, empty);
}
