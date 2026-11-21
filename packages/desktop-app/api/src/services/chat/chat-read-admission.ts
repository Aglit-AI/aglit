// Bounded, coalesced execution of heavy chat history loads on this device.
// Viewers (dock cards, timelines, notifications, several browsers) often ask for
// the same chat at the same moment; without this each one runs its own full
// load and an open console can keep ~20 of them in flight. Authorization and
// scope checks always run per request before a load is admitted; only the
// load itself is shared, and every caller receives its own copy of the result.
const MAX_CONCURRENT_LOADS = 4;
const MAX_WAITING_LOADS = 48;

export class ChatReadBusyError extends Error {
  readonly status = 503;
  constructor() {
    super('This device is busy loading chats. Retry shortly.');
    this.name = 'ChatReadBusyError';
  }
}

let running = 0;
const waiting: Array<() => void> = [];
const inFlight = new Map<string, Promise<unknown>>();

const acquire = async (): Promise<void> => {
  if (running < MAX_CONCURRENT_LOADS) {
    running += 1;
    return;
  }
  if (waiting.length >= MAX_WAITING_LOADS) throw new ChatReadBusyError();
  await new Promise<void>(resolve => waiting.push(resolve));
};

const release = (): void => {
  const next = waiting.shift();
  if (next) next();
  else running -= 1;
};

/** Run `load` once per identical key at a time, within the device-wide load budget. */
export async function admitChatRead<T>(key: string, load: () => Promise<T>): Promise<T> {
  const shared = inFlight.get(key) as Promise<T> | undefined;
  if (shared) {
    const value = await shared;
    return value == null ? value : structuredClone(value);
  }
  const promise = (async () => {
    await acquire();
    try {
      return await load();
    } finally {
      release();
    }
  })();
  inFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    if (inFlight.get(key) === promise) inFlight.delete(key);
  }
}
