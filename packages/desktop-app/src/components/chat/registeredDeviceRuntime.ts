import { createDesktopRuntimeAPI, getRuntimeAPI } from '../../api/runtime-api';

const publisherRuntime = createDesktopRuntimeAPI();

/** The isolated native publisher belongs to its local runtime. Hydrated remote
 * viewer state must not redirect its capture requests to a remote namespace. */
export function registeredDeviceRuntime() {
  return typeof window !== 'undefined' && window.electronAPI &&
    new URLSearchParams(window.location.search).get('aglitRemoteDesktopHost') === '1'
    ? publisherRuntime : getRuntimeAPI();
}
