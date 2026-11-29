import { randomUUID } from 'node:crypto';

/**
 * In-process change notices for device-owned state.
 *
 * Producers call `publishDeviceChange(topic)` after they commit a change; a
 * source registered with `registerDeviceChangeSource` adapts an existing event
 * emitter, watcher or storage subscription and runs only while someone listens.
 * Notices are deliberately metadata-free: a topic name says "re-read this
 * surface", never which record changed or what it contains. Every reader
 * reconciles through its normal authorized request, so streaming a notice
 * never widens what a principal can see.
 */
export const DEVICE_CHANGE_TOPICS = [
  'tasks',
  'stream-devices',
  'folder-sync',
  'remote-devices',
  'remote-security',
  'account-server',
  'team-security',
  'team-invitations',
  'subscription',
  'project-directory',
  'dependencies',
  'auth',
  'storybook',
] as const;
export type DeviceChangeTopic = (typeof DEVICE_CHANGE_TOPICS)[number];

const isTopic = (value: string): value is DeviceChangeTopic =>
  (DEVICE_CHANGE_TOPICS as readonly string[]).includes(value);

type Listener = (topic: DeviceChangeTopic) => void;
type Release = () => void;
type Source = (emit: () => void) => Release | Promise<Release>;

// A checkpoint contains only revisions for the topics admitted on that connection.
const revisions = new Map<DeviceChangeTopic, number>();
const checkpoints = new Map<string, Map<DeviceChangeTopic, number>>();
export function deviceChangeCheckpoint(topics: DeviceChangeTopic[], after?: string) {
  const previous = after && checkpoints.get(after);
  const snapshot = new Map(topics.map(topic => [topic, revisions.get(topic) ?? 0] as const));
  const changed = topics.filter(topic => !previous || previous.get(topic) !== snapshot.get(topic));
  const cursor = randomUUID();
  checkpoints.set(cursor, snapshot);
  if (checkpoints.size > 512) checkpoints.delete(checkpoints.keys().next().value!);
  return { cursor, changed };
}

const listeners = new Map<DeviceChangeTopic, Set<Listener>>();
const sources = new Map<DeviceChangeTopic, Source[]>();
const running = new Map<DeviceChangeTopic, Release[]>();

export function publishDeviceChange(topic: DeviceChangeTopic): void {
  revisions.set(topic, (revisions.get(topic) ?? 0) + 1);
  for (const listener of [...(listeners.get(topic) ?? [])]) {
    try {
      listener(topic);
    } catch (error) {
      console.warn('[DeviceChanges] Listener failed:', error);
    }
  }
}

const startSource = (topic: DeviceChangeTopic, source: Source): Release => {
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 1_000;
  let release: Release | undefined;
  const emit = () => {
    if (!stopped) publishDeviceChange(topic);
  };
  const attach = () => {
    if (stopped) return;
    void Promise.resolve()
      .then(() => source(emit))
      .then(detach => {
        if (stopped) {
          detach();
          return;
        }
        release = detach;
        emit();
      }, error => {
        if (stopped) return;
        if (!retry) console.warn(`[DeviceChanges] ${topic} source unavailable:`, error);
        retry = setTimeout(attach, delay);
        retry.unref();
        delay = Math.min(30_000, delay * 2);
      });
  };
  attach();
  return () => {
    stopped = true;
    clearTimeout(retry);
    release?.();
  };
};

const stopSources = (topic: DeviceChangeTopic) => {
  // A detached external watcher cannot attest to writes during the gap.
  if (running.get(topic)?.length) revisions.set(topic, (revisions.get(topic) ?? 0) + 1);
  for (const release of running.get(topic)?.splice(0) ?? []) release();
  running.delete(topic);
};

/** Adapt an existing change signal. Started lazily on the first subscriber. */
export function registerDeviceChangeSource(topic: DeviceChangeTopic, source: Source): Release {
  const list = sources.get(topic) ?? [];
  list.push(source);
  sources.set(topic, list);
  if (listeners.get(topic)?.size) running.get(topic)?.push(startSource(topic, source));
  return () => {
    const index = list.indexOf(source);
    if (index >= 0) list.splice(index, 1);
    if (listeners.get(topic)?.size) {
      stopSources(topic);
      running.set(topic, list.map(entry => startSource(topic, entry)));
    }
  };
}

export function subscribeDeviceChanges(
  topics: readonly string[],
  listener: Listener
): Release {
  const owned = [...new Set(topics)].filter(isTopic);
  for (const topic of owned) {
    let set = listeners.get(topic);
    if (!set) listeners.set(topic, (set = new Set()));
    set.add(listener);
    if (set.size === 1)
      running.set(topic, (sources.get(topic) ?? []).map(source => startSource(topic, source)));
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const topic of owned) {
      const set = listeners.get(topic);
      set?.delete(listener);
      if (set && !set.size) {
        listeners.delete(topic);
        stopSources(topic);
      }
    }
  };
}

export function parseDeviceChangeTopics(value: unknown): DeviceChangeTopic[] {
  if (typeof value !== 'string' || !value) return [...DEVICE_CHANGE_TOPICS];
  return [...new Set(value.split(',').map(entry => entry.trim()).filter(isTopic))];
}
