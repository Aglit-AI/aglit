import type { DurableObjectNamespace, DurableObjectState } from '@cloudflare/workers-types';
import {
  RealtimeSessionState,
  readRealtimeSessionState,
  writeRealtimeSessionState,
} from '../realtime-session-state';
import {
  createCloudflareRealtimeSession,
  storeCloudflareRealtimeSession,
  loadCloudflareRealtimeSession,
  deleteCloudflareRealtimeSession,
  type CloudflareRealtimeSessionRecord,
} from '../cloudflare-realtime-sfu';
import { createInMemoryKV } from './helpers/in-memory-kv';

const record: CloudflareRealtimeSessionRecord = {
  realtimeSessionId: 'viewer-session',
  participantId: 'viewer',
  participantRole: 'viewer',
  participantSubject: 'user-1',
  deviceId: 'device-1',
  workspaceId: 'workspace-1',
  chatSessionId: 'chat-1',
  agentId: 'agent-1',
  streamId: 'display-1',
  createdAt: new Date(0).toISOString(),
};

const createNamespace = () => {
  const objects = new Map<string, RealtimeSessionState>();
  return {
    idFromName: (name: string) => name,
    get: (name: string) => ({
      fetch: async (url: string, init: RequestInit) => {
        let object = objects.get(name);
        if (!object) {
          const values = new Map<string, unknown>();
          let queue = Promise.resolve();
          object = new RealtimeSessionState({
            blockConcurrencyWhile: (callback: () => Promise<unknown>) => {
              const result = queue.then(callback);
              queue = result.then(
                () => undefined,
                () => undefined
              );
              return result;
            },
            storage: {
              get: async (key: string) => values.get(key),
              put: async (key: string, value: unknown) => void values.set(key, value),
              setAlarm: async () => undefined,
              deleteAll: async () => void values.clear(),
            },
          } as unknown as DurableObjectState);
          objects.set(name, object);
        }
        return object.fetch(new Request(url, init));
      },
    }),
  } as unknown as DurableObjectNamespace;
};

describe('Consistent Realtime session storage', () => {
  afterEach(() => jest.restoreAllMocks());

  it('reads a created viewer from another worker even when KV returns a cached miss', async () => {
    const USER_SESSIONS = createInMemoryKV();
    const REALTIME_SESSION_STATE = createNamespace();
    const writer = { USER_SESSIONS, REALTIME_SESSION_STATE };
    await createCloudflareRealtimeSession(writer, record);
    const reader = {
      REALTIME_SESSION_STATE,
      USER_SESSIONS: { ...USER_SESSIONS, get: jest.fn(async () => null) },
    };
    await expect(loadCloudflareRealtimeSession(reader, record.realtimeSessionId)).resolves.toEqual(
      record
    );
    expect(reader.USER_SESSIONS.get).not.toHaveBeenCalled();
  });

  it('negotiates from committed viewer state while legacy indexes are pending', async () => {
    const USER_SESSIONS = createInMemoryKV();
    const REALTIME_SESSION_STATE = createNamespace();
    const env = { USER_SESSIONS, REALTIME_SESSION_STATE };
    let release!: () => void;
    const blocked = new Promise<void>(resolve => {
      release = resolve;
    });
    let blockMirrors = true;
    const put = USER_SESSIONS.put.bind(USER_SESSIONS);
    jest.spyOn(USER_SESSIONS, 'put').mockImplementation(async (...args) => {
      if (blockMirrors) await blocked;
      return put(...args);
    });
    const background: Promise<void>[] = [];
    const options = {
      waitUntil: (work: Promise<void>) => {
        background.push(work);
      },
    };
    try {
      await createCloudflareRealtimeSession(env, record, options);
      const updated = {
        ...record,
        dataChannels: [{ location: 'local', dataChannelName: 'input', id: 7 }],
      };
      await storeCloudflareRealtimeSession(env, updated, {
        ...options,
        dataChannelMutation: { add: updated.dataChannels },
      });
      await expect(loadCloudflareRealtimeSession(env, record.realtimeSessionId)).resolves.toEqual(
        updated
      );
      expect(background).toHaveLength(2);
      blockMirrors = false;
      await deleteCloudflareRealtimeSession(env, record.realtimeSessionId);
    } finally {
      release();
      await Promise.all(background);
    }
    // Late legacy writes must not revive a viewer closed during startup.
    await expect(loadCloudflareRealtimeSession(env, record.realtimeSessionId)).resolves.toBeNull();
  });

  it('retains allocations from concurrent stale snapshots and ignores stale heartbeat channels', async () => {
    const env = { USER_SESSIONS: createInMemoryKV(), REALTIME_SESSION_STATE: createNamespace() };
    await createCloudflareRealtimeSession(env, record);
    const input = { location: 'local', dataChannelName: 'input', id: 7 };
    const events = { location: 'local', dataChannelName: 'events', id: 9 };
    await Promise.all([
      storeCloudflareRealtimeSession(env, record, { dataChannelMutation: { add: [input] } }),
      storeCloudflareRealtimeSession(env, record, { dataChannelMutation: { add: [events] } }),
    ]);
    await storeCloudflareRealtimeSession(env, { ...record, dataChannels: [input] });
    expect(
      (await loadCloudflareRealtimeSession(env, record.realtimeSessionId))?.dataChannels
    ).toEqual([input, events]);
    await storeCloudflareRealtimeSession(env, record, { dataChannelMutation: { removeIds: [7] } });
    await storeCloudflareRealtimeSession(env, { ...record, dataChannels: [input, events] });
    expect(
      (await loadCloudflareRealtimeSession(env, record.realtimeSessionId))?.dataChannels
    ).toEqual([events]);
  });

  it('rejects a late allocation and heartbeat after close without reviving the session', async () => {
    const env = { USER_SESSIONS: createInMemoryKV(), REALTIME_SESSION_STATE: createNamespace() };
    await createCloudflareRealtimeSession(env, record);
    await deleteCloudflareRealtimeSession(env, record.realtimeSessionId);
    await expect(
      storeCloudflareRealtimeSession(env, record, {
        dataChannelMutation: { add: [{ location: 'local', dataChannelName: 'input', id: 7 }] },
      })
    ).rejects.toThrow('Realtime session storage failed (409)');
    await expect(storeCloudflareRealtimeSession(env, record)).rejects.toThrow(
      'Realtime session storage failed (409)'
    );
    await expect(loadCloudflareRealtimeSession(env, record.realtimeSessionId)).resolves.toBeNull();
  });

  it('retains awaited indexes when consistent storage is unavailable', async () => {
    const USER_SESSIONS = createInMemoryKV();
    const waitUntil = jest.fn();
    await createCloudflareRealtimeSession({ USER_SESSIONS }, record, { waitUntil });
    expect(waitUntil).not.toHaveBeenCalled();
    await expect(
      loadCloudflareRealtimeSession({ USER_SESSIONS }, record.realtimeSessionId)
    ).resolves.toEqual(record);
  });

  it('reads current channel state instead of a stale KV record after an update', async () => {
    const USER_SESSIONS = createInMemoryKV();
    const REALTIME_SESSION_STATE = createNamespace();
    const env = { USER_SESSIONS, REALTIME_SESSION_STATE };
    await createCloudflareRealtimeSession(env, record);
    const updated = {
      ...record,
      dataChannels: [{ location: 'local', dataChannelName: 'input', id: 7 }],
    };
    await storeCloudflareRealtimeSession(env, updated, {
      dataChannelMutation: { add: updated.dataChannels },
    });
    const reader = {
      ...env,
      USER_SESSIONS: { ...USER_SESSIONS, get: async () => JSON.stringify(record) },
    };
    await expect(loadCloudflareRealtimeSession(reader, record.realtimeSessionId)).resolves.toEqual(
      updated
    );
  });

  it('does not revive a closed viewer from a stale KV record', async () => {
    const USER_SESSIONS = createInMemoryKV();
    const REALTIME_SESSION_STATE = createNamespace();
    const env = { USER_SESSIONS, REALTIME_SESSION_STATE };
    await createCloudflareRealtimeSession(env, record);
    await deleteCloudflareRealtimeSession(env, record.realtimeSessionId);
    const reader = {
      ...env,
      USER_SESSIONS: { ...USER_SESSIONS, get: async () => JSON.stringify(record) },
    };
    await expect(
      loadCloudflareRealtimeSession(reader, record.realtimeSessionId)
    ).resolves.toBeNull();
  });

  it('retains an expired record as a miss that cannot fall back to stale KV', async () => {
    const env = { REALTIME_SESSION_STATE: createNamespace() };
    const now = Date.now();
    await writeRealtimeSessionState(env, record);
    jest.spyOn(Date, 'now').mockReturnValue(now + 86_400_001);
    await expect(readRealtimeSessionState(env, record.realtimeSessionId)).resolves.toEqual({
      found: true,
      record: null,
    });
  });

  it('keeps pre-migration sessions readable through KV', async () => {
    const USER_SESSIONS = createInMemoryKV();
    await createCloudflareRealtimeSession({ USER_SESSIONS }, record);
    await expect(
      loadCloudflareRealtimeSession(
        { USER_SESSIONS, REALTIME_SESSION_STATE: createNamespace() },
        record.realtimeSessionId
      )
    ).resolves.toEqual(record);
  });

  it('fails closed on consistent-storage errors instead of accepting stale KV authorization', async () => {
    const USER_SESSIONS = createInMemoryKV();
    await createCloudflareRealtimeSession({ USER_SESSIONS }, record);
    const REALTIME_SESSION_STATE = {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => new Response(null, { status: 503 }) }),
    } as unknown as DurableObjectNamespace;
    await expect(
      loadCloudflareRealtimeSession(
        { USER_SESSIONS, REALTIME_SESSION_STATE },
        record.realtimeSessionId
      )
    ).rejects.toThrow('Realtime session storage failed (503)');
  });
});
