import { deviceFetch } from '../../api/device-channel';
import { isMobileNativeRuntimeView } from '../../api/private-native-runtime';
import { runtimeAPI, type RuntimeEncryptedPayloadEnvelope } from '../../api/runtime-api';
import { subscribeDeviceChanges } from './deviceChangesSubscription';

type Scope = { deviceId: string; workspaceId?: string };
type Transport = {
  open(scope: Scope | undefined, signal: AbortSignal): Promise<Response>;
  decode(event: unknown, response: Response): Promise<unknown>;
};
const transport: Transport = {
  async open(scope, signal) {
    const url = runtimeAPI.getTaskChangesStreamUrl(scope);
    const parsed = new URL(url, window.location.origin);
    if (runtimeAPI.getContext() === 'desktop' && typeof window.electronAPI?.invoke === 'function') {
      return runtimeAPI.fetchRaw('GET', '/chats/active?tasksOnly=true', undefined, {
        headers: { Accept: 'text/event-stream' }, signal,
      });
    }
    if (runtimeAPI.getContext() === 'remote' || isMobileNativeRuntimeView()) {
      return runtimeAPI.fetchRaw('GET', parsed.pathname + parsed.search, undefined, {
        headers: { Accept: 'text/event-stream' },
        signal,
        skipRemoteContext: true,
      });
    }
    const signedUrl = runtimeAPI.securityUrlNeedsSigning(url)
      ? await runtimeAPI.signSecurityUrl(url)
      : url;
    return deviceFetch(signedUrl, {
      signal,
      credentials: 'include',
      headers: {
        ...(await runtimeAPI.getRequestHeaders('GET', undefined, { path: '/chats/active' })),
        Accept: 'text/event-stream',
      },
    });
  },
  async decode(event, response) {
    if (response.headers.get('x-aglit-encrypted') === '1') {
      if (!runtimeAPI.isSecurityEncryptedEnvelope(event))
        throw new Error('Invalid encrypted task event');
      return runtimeAPI.decryptSecurityPayloadWithAesKeyBase64(
        event as RuntimeEncryptedPayloadEnvelope,
        await runtimeAPI.tryGetSecurityDerivedAesKeyBase64()
      );
    }
    return event;
  },
};

/** One authenticated stream per principal/device, shared by task and project queries.
 * Invalidation never contains task data; readers reconcile through authorized list requests.
 */
export function createTaskChangesSubscriptions(io: Transport = transport) {
  type Entry = {
    listeners: Set<() => void>;
    controller: AbortController;
    retry?: ReturnType<typeof setTimeout>;
    attempt: number;
  };
  const entries = new Map<string, Entry>();
  return function subscribe(identity: string, scope: Scope | undefined, listener: () => void) {
    const key = JSON.stringify([identity, scope?.deviceId ?? null]);
    let entry = entries.get(key);
    const start = !entry;
    if (!entry) {
      entry = { listeners: new Set(), controller: new AbortController(), attempt: 0 };
      entries.set(key, entry);
    }
    const own = entry;
    own.listeners.add(listener);
    const connect = async () => {
      const controller = own.controller;
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      let forbidden = false;
      try {
        const response = await io.open(scope, controller.signal);
        if (response.status === 401 || response.status === 403) forbidden = true;
        if (!response.ok || !response.body) throw new Error('Task stream unavailable');
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        const armWatchdog = () => {
          clearTimeout(watchdog);
          watchdog = setTimeout(() => controller.abort(), 90_000);
        };
        armWatchdog();
        while (!controller.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          armWatchdog();
          buffer += decoder.decode(value, { stream: true });
          if (buffer.length > 64 * 1024) throw new Error('Task stream frame too large');
          const segments = buffer.split(/\r?\n\r?\n/);
          buffer = segments.pop() || '';
          for (const segment of segments) {
            const data = segment
              .split(/\r?\n/)
              .filter(line => line.startsWith('data:'))
              .map(line => line.slice(5).trimStart())
              .join('\n');
            if (!data) continue;
            const event = (await io.decode(JSON.parse(data), response)) as { type?: string };
            if (controller.signal.aborted) return;
            if (event?.type === 'sessions') {
              // Older device generations ignore tasksOnly. Reconcile at a bounded
              // reconnect interval until that target upgrades, then switch to push.
              own.attempt = 5;
              for (const callback of own.listeners) callback();
              throw new Error('Task streaming is unavailable on this device generation');
            }
            if (event?.type === 'tasks_changed') {
              own.attempt = 0;
              for (const callback of own.listeners) callback();
            }
          }
        }
      } catch (error) {
        if (!controller.signal.aborted && own.listeners.size && !forbidden)
          console.warn('[TaskChanges] Stream interrupted; reconnecting', error);
      } finally {
        clearTimeout(watchdog);
        await reader?.cancel().catch(() => undefined);
        if (!forbidden && own.listeners.size && entries.get(key) === own) {
          const delay = Math.min(30_000, 1000 * 2 ** Math.min(own.attempt++, 5));
          own.retry = setTimeout(() => {
            own.controller = new AbortController();
            void connect();
          }, delay);
        }
      }
    };
    if (start) void connect();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      own.listeners.delete(listener);
      if (own.listeners.size) return;
      entries.delete(key);
      clearTimeout(own.retry);
      own.controller.abort();
    };
  };
}
/** Task notices ride the shared per-device change stream (one connection per device for
 * every live surface). Devices without it fall back to the task stream inside that hub. */
export const subscribeTaskChanges = (
  identity: string,
  scope: Scope | undefined,
  listener: () => void
): (() => void) => subscribeDeviceChanges(identity, scope, 'tasks', listener);
