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

const listeners = new Map<DeviceChangeTopic, Set<Listener>>();
const sources = new Map<DeviceChangeTopic, Source[]>();
const running = new Map<DeviceChangeTopic, Array<Promise<Release | undefined>>>();

export function publishDeviceChange(topic: DeviceChangeTopic): void {
  for (const listener of [...(listeners.get(topic) ?? [])]) {
    try {
      listener(topic);
    } catch (error) {
      console.warn('[DeviceChanges] Listener failed:', error);
    }
  }
}

const startSource = (topic: DeviceChangeTopic, source: Source) =>
  Promise.resolve()
    .then(() => source(() => publishDeviceChange(topic)))
    .catch(error => {
      console.warn(`[DeviceChanges] ${topic} source unavailable:`, error);
      return undefined;
    });

const stopSources = (topic: DeviceChangeTopic) => {
  for (const pending of running.get(topic)?.splice(0) ?? [])
    void pending.then(release => release?.());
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
