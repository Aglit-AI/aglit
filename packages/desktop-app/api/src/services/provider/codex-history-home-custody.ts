/** Process coordination only. Admission and account ownership stay with the caller. */
type Lane = { cold: Promise<void>; readers: number; launching?: Promise<void>; ready?: () => void };
const lanes = new Map<string, Lane>();
const coldClosers = new Map<string, () => Promise<void>>();
export function registerColdCodexHistoryCloser(home: string, close: () => Promise<void>): () => void {
  coldClosers.set(home, close);
  return () => { if (coldClosers.get(home) === close) coldClosers.delete(home); };
}
const laneFor = (home: string) => {
  let lane = lanes.get(home);
  if (!lane) { lane = { cold: Promise.resolve(), readers: 0 }; lanes.set(home, lane); }
  return lane;
};

/** Cold readers serialize on the original home and wait for an admitted launch. */
export async function withColdCodexHistoryHome<T>(home: string, operation: () => Promise<T>): Promise<T> {
  const lane = laneFor(home);
  lane.readers++;
  const launched = lane.launching ?? Promise.resolve();
  const previous = lane.cold;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const tail = previous.then(() => held);
  lane.cold = tail;
  try { await previous; await launched; return await operation(); }
  finally {
    release();
    lane.readers--;
    if (!lane.readers && !lane.launching && lanes.get(home) === lane) lanes.delete(home);
  }
}

/** Reserve synchronously before awaiting readers, so later readers cannot race spawn. */
export async function reserveCodexHistoryHomeForLaunch(home: string): Promise<() => void> {
  const lane = laneFor(home);
  if (lane.launching) { await lane.launching; return reserveCodexHistoryHomeForLaunch(home); }
  const readers = lane.cold;
  const launching = new Promise<void>(resolve => { lane.ready = resolve; });
  lane.launching = launching;
  await readers;
  try { await coldClosers.get(home)?.(); }
  catch (error) { releaseCodexHistoryHomeLaunch(home); throw error; }
  return () => {
    if (lane.launching !== launching) return;
    lane.ready?.(); delete lane.launching; delete lane.ready;
    if (!lane.readers && lanes.get(home) === lane) lanes.delete(home);
  };
}

export function holdClosingCodexHistoryHome(home: string | undefined): void {
  if (!home) return;
  const lane = laneFor(home);
  if (!lane.launching) lane.launching = new Promise(resolve => { lane.ready = resolve; });
}

/** The original native owner calls this after registering readiness or closing. */
export function releaseCodexHistoryHomeLaunch(home: string | undefined): void {
  if (!home) return;
  const lane = lanes.get(home);
  lane?.ready?.();
  if (lane) {
    delete lane.launching; delete lane.ready;
    if (!lane.readers) lanes.delete(home);
  }
}
