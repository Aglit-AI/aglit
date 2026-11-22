import { deviceFetch } from '../../api/device-channel';
import { isMobileNativeRuntimeView } from '../../api/private-native-runtime';
import { runtimeAPI, type RuntimeEncryptedPayloadEnvelope } from '../../api/runtime-api';

/** Coarse surfaces a device announces changes for (see device-change-bus.ts). */
export type DeviceChangeTopic =
  | 'tasks'
  | 'stream-devices'
  | 'folder-sync'
  | 'remote-devices'
  | 'remote-security'
  | 'account-server'
  | 'team-security'
  | 'team-invitations'
  | 'subscription'
  | 'project-directory'
  | 'dependencies'
  | 'auth'
  | 'storybook';

type Scope = { deviceId: string; workspaceId?: string };
export type DeviceChangesStreamMode = 'changes' | 'tasks';
export type DeviceChangesTransport = {
  open(mode: DeviceChangesStreamMode, scope: Scope | undefined, signal: AbortSignal, after?: string): Promise<Response>;
  decode(event: unknown, response: Response): Promise<unknown>;
};

const streamPath = (mode: DeviceChangesStreamMode) =>
  mode === 'changes' ? '/chats/active?changes=true' : '/chats/active?tasksOnly=true';

const transport: DeviceChangesTransport = {
  async open(mode, scope, signal, after) {
    const cursorQuery = after && mode === 'changes' ? '&after=' + encodeURIComponent(after) : '';
    const url = runtimeAPI
      .getTaskChangesStreamUrl(scope)
      .replace('tasksOnly=true', mode === 'changes' ? 'changes=true' : 'tasksOnly=true') + cursorQuery;
    const parsed = new URL(url, window.location.origin);
    if (runtimeAPI.getContext() === 'desktop' && typeof window.electronAPI?.invoke === 'function') {
      return runtimeAPI.fetchRaw('GET', streamPath(mode) + cursorQuery, undefined, {
        headers: { Accept: 'text/event-stream' },
        signal,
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
        throw new Error('Invalid encrypted device change event');
      return runtimeAPI.decryptSecurityPayloadWithAesKeyBase64(
        event as RuntimeEncryptedPayloadEnvelope,
        await runtimeAPI.tryGetSecurityDerivedAesKeyBase64()
      );
    }
    return event;
  },
};

type Listener = () => void;

/**
 * One authenticated, encrypted change stream per principal/device, shared by every
 * surface that renders device state. Notices never contain data: a listener re-reads
 * its surface through the normal authorized request. Each (re)connect starts with a
 * reconcile frame, so a dropped connection never leaves a surface stale.
 *
 * Devices from before the change stream only offer the task stream; they keep task
 * notices and get one reconcile per connection for other surfaces.
 */
export function createDeviceChangeSubscriptions(io: DeviceChangesTransport = transport) {
  type Entry = {
    listeners: Map<string, Set<Listener>>;
    controller: AbortController;
    retry?: ReturnType<typeof setTimeout>;
    attempt: number;
    mode: DeviceChangesStreamMode;
    cursor?: string;
    supported?: Set<string>;
    denied?: boolean;
    availability: Set<() => void>;
  };
  const entries = new Map<string, Entry>();
  const size = (entry: Entry) => [...entry.listeners.values()].reduce((n, set) => n + set.size, 0);
  const notify = (entry: Entry, topics: readonly string[]) => {
    for (const topic of topics)
      for (const callback of [...(entry.listeners.get(topic) ?? [])]) callback();
  };
  return function subscribe(
    identity: string,
    scope: Scope | undefined,
    topic: DeviceChangeTopic,
    listener: Listener,
    setFallback?: (needed: boolean) => void
  ) {
    const key = JSON.stringify([identity, scope?.deviceId ?? null]);
    let entry = entries.get(key);
    const start = !entry;
    if (!entry) {
      entry = { listeners: new Map(), availability: new Set(), controller: new AbortController(), attempt: 0, mode: 'changes' };
      entries.set(key, entry);
    }
    const own = entry;
    let set = own.listeners.get(topic);
    if (!set) own.listeners.set(topic, (set = new Set()));
    set.add(listener);
    const updateAvailability = () => setFallback?.(!own.denied && !own.supported?.has(topic));
    if (setFallback) {
      own.availability.add(updateAvailability);
      updateAvailability();
    }
    const connect = async () => {
      const controller = own.controller;
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      let forbidden = false;
      try {
        const response = await io.open(own.mode, scope, controller.signal, own.cursor);
        if (response.status === 401 || response.status === 403) forbidden = true;
        if (!response.ok || !response.body) throw new Error('Device change stream unavailable');
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let first = true;
        // The device writes a keep-alive comment every 30s; silence means a dead link.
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
          if (buffer.length > 64 * 1024) throw new Error('Device change frame too large');
          const segments = buffer.split(/\r?\n\r?\n/);
          buffer = segments.pop() || '';
          for (const segment of segments) {
            const data = segment
              .split(/\r?\n/)
              .filter(line => line.startsWith('data:'))
              .map(line => line.slice(5).trimStart())
              .join('\n');
            if (!data) continue;
            const event = (await io.decode(JSON.parse(data), response)) as {
              type?: string;
              topics?: unknown;
              cursor?: unknown;
              supportedTopics?: unknown;
            };
            if (controller.signal.aborted) return;
            const reconcile = first;
            first = false;
            if (event?.type === 'changed' && Array.isArray(event.topics)) {
              // A reconcile-only connection that keeps dropping must still back off.
              if (reconcile) {
                const topics = Array.isArray(event.supportedTopics) ? event.supportedTopics : event.topics;
                own.supported = new Set(topics.filter((topic): topic is string => typeof topic === 'string'));
                own.availability.forEach(update => update());
              } else own.attempt = 0;
              notify(own, event.topics.filter((t): t is string => typeof t === 'string'));
              own.cursor = typeof event.cursor === 'string' && event.cursor.length <= 64 ? event.cursor : undefined;
            } else if (event?.type === 'tasks_changed') {
              if (!reconcile) own.attempt = 0;
              notify(own, reconcile ? [...own.listeners.keys()] : ['tasks']);
            } else if (event?.type === 'sessions') {
              // This device predates the requested stream and ignored the query.
              if (own.mode === 'changes') {
                own.mode = 'tasks';
                own.attempt = 0;
                throw new Error('Device change stream unsupported; using task stream');
              }
              own.attempt = 5;
              notify(own, [...own.listeners.keys()]);
              throw new Error('Task streaming is unavailable on this device generation');
            }
          }
        }
      } catch (error) {
        if (!controller.signal.aborted && size(own) && !forbidden)
          console.warn('[DeviceChanges] Stream interrupted; reconnecting', error);
      } finally {
        own.supported = undefined;
        own.denied = forbidden;
        own.availability.forEach(update => update());
        clearTimeout(watchdog);
        await reader?.cancel().catch(() => undefined);
        if (!forbidden && size(own) && entries.get(key) === own) {
          const delay = own.attempt === 0 ? 250 : Math.min(30_000, 1000 * 2 ** Math.min(own.attempt, 5));
          own.attempt++;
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
      own.availability.delete(updateAvailability);
      own.listeners.get(topic)?.delete(listener);
      if (!own.listeners.get(topic)?.size) own.listeners.delete(topic);
      if (size(own)) return;
      entries.delete(key);
      clearTimeout(own.retry);
      own.controller.abort();
    };
  };
}

export const subscribeDeviceChanges = createDeviceChangeSubscriptions();
