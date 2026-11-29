import { deviceFetch } from '../../api/device-channel';
import { isMobileNativeRuntimeView, isPrivateNativeRuntimeView } from '../../api/private-native-runtime';
import { createPublicRemoteRuntimeAPI, runtimeAPI, type RuntimeEncryptedPayloadEnvelope } from '../../api/runtime-api';
import { isMobileAppBackgrounded, subscribeMobileAppBackground } from '../../utils/mobileAppLifecycle';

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
export type DeviceChangesTransport = {
  open(scope: Scope | undefined, signal: AbortSignal, after?: string): Promise<Response>;
  decode(event: unknown, response: Response): Promise<unknown>;
};

const STREAM_PATH = '/chats/active?changes=true';

const transport: DeviceChangesTransport = {
  async open(scope, signal, after) {
    const cursorQuery = after ? '&after=' + encodeURIComponent(after) : '';
    const context = runtimeAPI.getContext();
    const desktopIpc = context === 'desktop' && typeof window.electronAPI?.invoke === 'function';
    const scopedRemote = desktopIpc && Boolean(scope) && !isPrivateNativeRuntimeView();
    const api = scopedRemote ? createPublicRemoteRuntimeAPI() : runtimeAPI;
    const url = api.getTaskChangesStreamUrl(scope).replace('tasksOnly=true', 'changes=true') + cursorQuery;
    const parsed = new URL(url, window.location.origin);
    if (desktopIpc && !scopedRemote) {
      return runtimeAPI.fetchRaw('GET', STREAM_PATH + cursorQuery, undefined, {
        headers: { Accept: 'text/event-stream' },
        signal,
      });
    }
    if (scopedRemote || context === 'remote' || isMobileNativeRuntimeView()) {
      return api.fetchRaw('GET', parsed.pathname + parsed.search, undefined, {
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

type Listener = (unchangedReconcile: boolean) => void;

/**
 * One authenticated, encrypted change stream per principal/device, shared by every
 * surface that renders device state. Notices never contain data: a listener re-reads
 * its surface through the normal authorized request. Each (re)connect starts with a
 * reconcile frame, so a dropped connection never leaves a surface stale.
 *
 * While the native mobile app is in the background every stream is closed and nothing
 * retries: each one otherwise wakes the radio for a keep-alive every 30s per device.
 * Foreground reconnects with the saved cursor, and the reconcile frame refreshes every
 * surface (security and team changes included) before the user sees it.
 */
export function createDeviceChangeSubscriptions(io: DeviceChangesTransport = transport) {
  type Entry = {
    listeners: Map<string, Set<Listener>>;
    controller: AbortController;
    retry?: ReturnType<typeof setTimeout>;
    attempt: number;
    cursor?: string;
    /** Closed because the mobile app is in the background; reconnects on foreground. */
    paused?: boolean;
    connect?: () => Promise<void>;
  };
  const entries = new Map<string, Entry>();
  subscribeMobileAppBackground(backgrounded => {
    for (const entry of entries.values()) {
      if (backgrounded) {
        if (entry.paused) continue;
        entry.paused = true;
        clearTimeout(entry.retry);
        entry.retry = undefined;
        entry.controller.abort();
      } else if (entry.paused) {
        entry.paused = false;
        entry.attempt = 0;
        entry.controller = new AbortController();
        void entry.connect?.();
      }
    }
  });
  const size = (entry: Entry) => [...entry.listeners.values()].reduce((n, set) => n + set.size, 0);
  const notify = (entry: Entry, topics: readonly string[]) => {
    for (const topic of topics)
      for (const callback of [...(entry.listeners.get(topic) ?? [])]) callback(false);
  };
  return function subscribe(
    identity: string,
    scope: Scope | undefined,
    topic: DeviceChangeTopic,
    listener: () => void,
    reconcileUnchanged?: () => void
  ) {
    const key = JSON.stringify([identity, scope?.deviceId ?? null]);
    let entry = entries.get(key);
    const start = !entry;
    if (!entry) {
      entry = { listeners: new Map(), controller: new AbortController(), attempt: 0 };
      entries.set(key, entry);
    }
    const own = entry;
    let set = own.listeners.get(topic);
    if (!set) own.listeners.set(topic, (set = new Set()));
    const onNotice: Listener = unchanged => {
      if (unchanged) reconcileUnchanged?.();
      else listener();
    };
    set.add(onNotice);
    const connect = async () => {
      const controller = own.controller;
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      let forbidden = false;
      try {
        const response = await io.open(scope, controller.signal, own.cursor);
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
              if (!reconcile) own.attempt = 0;
              const changed = event.topics.filter((t): t is string => typeof t === 'string');
              notify(own, changed);
              if (reconcile && Array.isArray(event.supportedTopics)) {
                for (const topic of event.supportedTopics) {
                  if (typeof topic !== 'string' || changed.includes(topic)) continue;
                  for (const callback of [...(own.listeners.get(topic as DeviceChangeTopic) ?? [])]) callback(true);
                }
              }
              own.cursor = typeof event.cursor === 'string' && event.cursor.length <= 64 ? event.cursor : undefined;
            }
          }
        }
      } catch (error) {
        if (!controller.signal.aborted && size(own) && !forbidden)
          console.warn('[DeviceChanges] Stream interrupted; reconnecting', error);
      } finally {
        clearTimeout(watchdog);
        await reader?.cancel().catch(() => undefined);
        // Only the connection that still owns the entry retries; a pause or a
        // foreground resume has already replaced or stopped it.
        if (!forbidden && size(own) && entries.get(key) === own && !own.paused &&
            own.controller === controller) {
          const delay = own.attempt === 0 ? 250 : Math.min(30_000, 1000 * 2 ** Math.min(own.attempt, 5));
          own.attempt++;
          own.retry = setTimeout(() => {
            own.controller = new AbortController();
            void connect();
          }, delay);
        }
      }
    };
    if (start) {
      own.connect = connect;
      if (isMobileAppBackgrounded()) own.paused = true;
      else void connect();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      own.listeners.get(topic)?.delete(onNotice);
      if (!own.listeners.get(topic)?.size) own.listeners.delete(topic);
      if (size(own)) return;
      entries.delete(key);
      clearTimeout(own.retry);
      own.controller.abort();
    };
  };
}

export const subscribeDeviceChanges = createDeviceChangeSubscriptions();
