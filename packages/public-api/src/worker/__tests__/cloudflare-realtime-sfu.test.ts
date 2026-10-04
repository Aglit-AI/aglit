import { describe, expect, it, jest } from '@jest/globals';
import {
  CloudflareRealtimeConfigurationError,
  buildCloudflareRealtimeScopePrefix,
  buildCloudflareRealtimeParticipantId,
  callCloudflareRealtime,
  createCloudflareRealtimeSession,
  deleteCloudflareRealtimeSession,
  getCloudflareRealtimeHealth,
  loadCloudflareRealtimeSession,
  listCloudflareRealtimeSessionsForScope,
  listCloudflareRealtimeSessionsForSourceScope,
  mergeCloudflareRealtimeDataChannels,
  storeCloudflareRealtimeSession,
} from '../cloudflare-realtime-sfu';
import { createInMemoryKV } from './helpers/in-memory-kv';

const createEnv = () => ({
  CLOUDFLARE_REALTIME_APP_ID: 'app-id',
  CLOUDFLARE_REALTIME_API_TOKEN: 'api-token',
  USER_SESSIONS: createInMemoryKV(),
});

describe('Cloudflare Realtime SFU adapter', () => {
  it('bounds empty legacy scans while reading snapshots on every request and discovering new sessions immediately', async () => {
    const env = createEnv();
    const scope = {
      deviceId: 'empty-device',
      workspaceId: 'empty-workspace',
      chatSessionId: 'empty-chat',
      agentId: 'empty-agent',
    };
    const list = jest.spyOn(env.USER_SESSIONS, 'list');
    const now = jest.spyOn(Date, 'now').mockReturnValue(100_000);
    try {
      await expect(listCloudflareRealtimeSessionsForScope(env, scope)).resolves.toEqual([]);
      await expect(listCloudflareRealtimeSessionsForScope(env, scope)).resolves.toEqual([]);
      expect(list).toHaveBeenCalledTimes(1);
      // Another namespace must never inherit this namespace's negative result.
      const other = createEnv();
      const otherList = jest.spyOn(other.USER_SESSIONS, 'list');
      await listCloudflareRealtimeSessionsForScope(other, scope);
      expect(otherList).toHaveBeenCalledTimes(1);
      now.mockReturnValue(105_001);
      await listCloudflareRealtimeSessionsForScope(env, scope);
      expect(list).toHaveBeenCalledTimes(2);
      await createCloudflareRealtimeSession(env, {
        ...scope,
        realtimeSessionId: 'new-session',
        participantId: 'p',
        participantRole: 'viewer',
        participantSubject: 'viewer',
        createdAt: new Date().toISOString(),
      });
      await expect(listCloudflareRealtimeSessionsForScope(env, scope)).resolves.toEqual([
        expect.objectContaining({ realtimeSessionId: 'new-session' }),
      ]);
      expect(list).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it('creates sessions with server-side bearer credentials', async () => {
    const fetchMock = jest.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toBe(
        'https://rtc.live.cloudflare.com/v1/apps/app-id/sessions/new?correlationId=scope-id'
      );
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer api-token');
      expect(new Headers(init?.headers).get('Content-Type')).toBeNull();
      expect(init?.body).toBeUndefined();
      return new Response(JSON.stringify({ sessionId: 'sfu-session' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await expect(
      callCloudflareRealtime(
        createEnv(),
        { action: 'create-session', correlationId: 'scope-id' },
        fetchMock
      )
    ).resolves.toEqual({ sessionId: 'sfu-session' });
  });

  it('reads authoritative session state without a request body', async () => {
    const fetchMock = jest.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toBe(
        'https://rtc.live.cloudflare.com/v1/apps/app-id/sessions/session-id'
      );
      expect(init?.method).toBe('GET');
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer api-token');
      expect(new Headers(init?.headers).get('Content-Type')).toBeNull();
      expect(init?.body).toBeUndefined();
      return new Response(
        JSON.stringify({
          tracks: [{ location: 'local', trackName: 'desktop-video', status: 'active' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    await expect(
      callCloudflareRealtime(
        createEnv(),
        { action: 'get-session-state', realtimeSessionId: 'session-id' },
        fetchMock
      )
    ).resolves.toMatchObject({
      tracks: [{ location: 'local', trackName: 'desktop-video', status: 'active' }],
    });
  });

  for (const [action, method, suffix] of [
    ['add-tracks', 'POST', '/tracks/new'],
    ['renegotiate', 'PUT', '/renegotiate'],
    ['close-tracks', 'PUT', '/tracks/close'],
    ['establish-datachannels', 'POST', '/datachannels/establish'],
    ['add-datachannels', 'POST', '/datachannels/new'],
    ['close-datachannels', 'PUT', '/datachannels/close'],
  ] as const) {
    it(`maps ${action} to the official SFU operation`, async () => {
      const fetchMock = jest.fn<typeof fetch>(async (input, init) => {
        expect(String(input).endsWith(`/sessions/session-id${suffix}`)).toBe(true);
        expect(init?.method).toBe(method);
        return new Response(JSON.stringify({ tracks: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });
      await callCloudflareRealtime(
        createEnv(),
        { action, realtimeSessionId: 'session-id', body: { tracks: [] } },
        fetchMock
      );
    });
  }

  it('aborts a stalled SFU request at the configured deadline', async () => {
    const fetchMock = jest.fn<typeof fetch>(
      async (_input, init) =>
        await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(init.signal?.reason ?? new Error('aborted')),
            { once: true }
          );
        })
    );

    await expect(
      callCloudflareRealtime(
        createEnv(),
        { action: 'add-tracks', realtimeSessionId: 'session-id', body: { tracks: [] } },
        fetchMock,
        5
      )
    ).rejects.toThrow('Cloudflare Realtime request timed out after 5ms');
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/sessions/session-id/tracks/new'),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it('keeps the deadline active while reading a stalled SFU response body', async () => {
    const fetchMock = jest.fn<typeof fetch>(
      async (_input, init) =>
        ({
          ok: true,
          status: 200,
          json: async () =>
            await new Promise((_resolve, reject) => {
              init?.signal?.addEventListener(
                'abort',
                () => reject(init.signal?.reason ?? new Error('aborted')),
                { once: true }
              );
            }),
        }) as Response
    );
    await expect(
      callCloudflareRealtime(
        createEnv(),
        { action: 'add-tracks', realtimeSessionId: 'session-id', body: { tracks: [] } },
        fetchMock,
        5
      )
    ).rejects.toThrow('Cloudflare Realtime request timed out after 5ms');
  });

  it('absorbs transient SFU reply-grant conflicts for idempotent DataChannel updates', async () => {
    const fetchMock = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ errorCode: 'binding_transition' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ dataChannels: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );

    await expect(
      callCloudflareRealtime(
        createEnv(),
        {
          action: 'update-datachannels',
          realtimeSessionId: 'viewer-session',
          body: { dataChannels: [{ id: 7, canReply: true }] },
        },
        fetchMock
      )
    ).resolves.toEqual({ dataChannels: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not replay non-idempotent SFU mutations after a provider rejection', async () => {
    const fetchMock = jest.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ errorCode: 'provider_unavailable' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        })
    );

    await expect(
      callCloudflareRealtime(
        createEnv(),
        { action: 'add-tracks', realtimeSessionId: 'viewer-session', body: { tracks: [] } },
        fetchMock
      )
    ).rejects.toMatchObject({ providerStatus: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('fails closed without both app bindings', async () => {
    await expect(
      callCloudflareRealtime(
        { USER_SESSIONS: createInMemoryKV() },
        { action: 'create-session', correlationId: 'scope-id' }
      )
    ).rejects.toBeInstanceOf(CloudflareRealtimeConfigurationError);
  });

  it('redacts provider failures and configuration health', async () => {
    const fetchMock = jest.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ errorCode: 'invalid_session', secret: 'provider-detail' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        })
    );
    await expect(
      callCloudflareRealtime(
        createEnv(),
        { action: 'create-session', correlationId: 'scope-id' },
        fetchMock
      )
    ).rejects.toEqual(expect.objectContaining({ providerStatus: 404 }));

    const health = getCloudflareRealtimeHealth(createEnv());
    expect(health).toEqual({
      status: 'configured',
      configured: true,
      appIdConfigured: true,
      apiTokenConfigured: true,
    });
    expect(JSON.stringify(health)).not.toContain('api-token');
  });

  it('stores scoped session ownership in the existing session KV', async () => {
    const env = createEnv();
    const record = {
      realtimeSessionId: 'session-id',
      participantId: 'participant-id',
      participantRole: 'viewer' as const,
      participantSubject: 'user-id',
      deviceId: 'device-id',
      workspaceId: 'workspace-id',
      chatSessionId: 'chat-id',
      agentId: 'agent-id',
      createdAt: new Date().toISOString(),
    };
    await createCloudflareRealtimeSession(env, record);
    await expect(loadCloudflareRealtimeSession(env, 'session-id')).resolves.toEqual(record);
    expect(
      buildCloudflareRealtimeParticipantId({
        ...record,
        participantRole: 'viewer',
      })
    ).toBe(
      buildCloudflareRealtimeParticipantId({
        ...record,
        participantRole: 'viewer',
      })
    );
  });

  it('publishes ready replicas once while retaining an active publisher during half-started replacement', async () => {
    const env = createEnv();
    const put = jest.spyOn(env.USER_SESSIONS, 'put');
    const ready = {
      realtimeSessionId: 'ready',
      participantId: 'publisher',
      participantRole: 'publisher' as const,
      participantSubject: 'device',
      deviceId: 'device',
      workspaceId: 'workspace',
      chatSessionId: 'chat',
      agentId: 'agent',
      streamId: 'display',
      createdAt: new Date().toISOString(),
      tracks: [{ location: 'local', trackName: 'video', kind: 'video' }],
    };
    await createCloudflareRealtimeSession(env, ready);
    expect(put).toHaveBeenCalledTimes(5); // Previously create + store required seven writes.
    const scope = { deviceId: 'device', streamId: 'display' };
    await expect(listCloudflareRealtimeSessionsForSourceScope(env, scope)).resolves.toEqual([ready]);
    put.mockClear();
    await createCloudflareRealtimeSession(env, { ...ready, realtimeSessionId: 'starting', tracks: [] });
    expect(put).toHaveBeenCalledTimes(4);
    await expect(listCloudflareRealtimeSessionsForSourceScope(env, scope)).resolves.toEqual([ready]);
    await deleteCloudflareRealtimeSession(env, 'ready');
    await expect(loadCloudflareRealtimeSession(env, 'ready')).resolves.toBeNull();
  });

  it('keeps hot-path mutations to one viewer write and two publisher writes', async () => {
    const env = createEnv();
    const putSpy = jest.spyOn(env.USER_SESSIONS, 'put');
    const listSpy = jest.spyOn(env.USER_SESSIONS, 'list');
    const baseRecord = {
      participantId: 'participant-id',
      participantSubject: 'subject-id',
      deviceId: 'device-id',
      workspaceId: 'workspace-id',
      chatSessionId: 'chat-id',
      agentId: 'agent-id',
      streamId: 'display-1',
      createdAt: new Date().toISOString(),
    };

    await storeCloudflareRealtimeSession(env, {
      ...baseRecord,
      realtimeSessionId: 'viewer-session',
      participantRole: 'viewer',
    });
    expect(putSpy).toHaveBeenCalledTimes(2);

    putSpy.mockClear();
    await storeCloudflareRealtimeSession(env, {
      ...baseRecord,
      realtimeSessionId: 'publisher-session',
      participantRole: 'publisher',
      participantSubject: 'device-id',
      publisherLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      tracks: [{ location: 'local', trackName: 'desktop' }],
    });
    expect(putSpy).toHaveBeenCalledTimes(3);

    await expect(
      listCloudflareRealtimeSessionsForSourceScope(env, {
        deviceId: 'device-id',
        streamId: 'display-1',
      })
    ).resolves.toEqual([
      expect.objectContaining({
        realtimeSessionId: 'publisher-session',
        tracks: [{ location: 'local', trackName: 'desktop' }],
      }),
    ]);
    expect(listSpy).not.toHaveBeenCalled();
  });

  it('bounds exact-scope reads and prioritizes the newest session', async () => {
    const env = createEnv();
    const baseCreatedAt = Date.parse('2026-07-31T00:00:00.000Z');
    for (let index = 0; index < 60; index += 1) {
      await createCloudflareRealtimeSession(env, {
        realtimeSessionId: `viewer-session-${index}`,
        participantId: `participant-${index}`,
        participantRole: 'viewer',
        participantSubject: 'subject-id',
        deviceId: 'device-id',
        workspaceId: 'workspace-id',
        chatSessionId: 'chat-id',
        agentId: 'agent-id',
        streamId: 'display-1',
        createdAt: new Date(baseCreatedAt + index).toISOString(),
      });
    }
    const getSpy = jest.spyOn(env.USER_SESSIONS, 'get');
    const listSpy = jest.spyOn(env.USER_SESSIONS, 'list');

    const sessions = await listCloudflareRealtimeSessionsForScope(env, {
      deviceId: 'device-id',
      workspaceId: 'workspace-id',
      chatSessionId: 'chat-id',
      agentId: 'agent-id',
      streamId: 'display-1',
    });

    expect(sessions).toHaveLength(32);
    expect(sessions[0]).toMatchObject({ realtimeSessionId: 'viewer-session-59' });
    expect(listSpy).not.toHaveBeenCalled();
    expect(getSpy).toHaveBeenCalledTimes(1);
  });

  it('deletes publisher records and both scope indexes atomically', async () => {
    const env = createEnv();
    await createCloudflareRealtimeSession(env, {
      realtimeSessionId: 'publisher-session',
      participantId: 'publisher-id',
      participantRole: 'publisher',
      participantSubject: 'device-1',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      streamId: 'display-1',
      createdAt: new Date().toISOString(),
    });

    await deleteCloudflareRealtimeSession(env, 'publisher-session');

    await expect(loadCloudflareRealtimeSession(env, 'publisher-session')).resolves.toBeNull();
    await expect(
      listCloudflareRealtimeSessionsForScope(env, {
        agentId: 'agent-1',
        chatSessionId: 'chat-1',
        deviceId: 'device-1',
        streamId: 'display-1',
        workspaceId: 'workspace-1',
      })
    ).resolves.toEqual([]);
  });

  it('queries only the deterministic exact-scope index without spending cleanup subrequests', async () => {
    const env = createEnv();
    const scope = {
      deviceId: 'device-a',
      workspaceId: 'workspace-a',
      chatSessionId: 'chat-a',
      agentId: 'agent-a',
    };
    const otherScope = { ...scope, chatSessionId: 'chat-b' };
    await createCloudflareRealtimeSession(env, {
      ...scope,
      realtimeSessionId: 'scope-session',
      participantId: 'scope-participant',
      participantRole: 'viewer',
      participantSubject: 'viewer-a',
      createdAt: new Date().toISOString(),
    });
    await createCloudflareRealtimeSession(env, {
      ...otherScope,
      realtimeSessionId: 'other-session',
      participantId: 'other-participant',
      participantRole: 'viewer',
      participantSubject: 'viewer-b',
      createdAt: new Date().toISOString(),
    });
    const scopePrefix = buildCloudflareRealtimeScopePrefix(scope);
    env.USER_SESSIONS.store.set(`${scopePrefix}stale-session`, { value: 'stale-session' });
    const listSpy = jest.spyOn(env.USER_SESSIONS, 'list');

    await expect(listCloudflareRealtimeSessionsForScope(env, scope)).resolves.toEqual([
      expect.objectContaining({ realtimeSessionId: 'scope-session', chatSessionId: 'chat-a' }),
    ]);
    expect(listSpy).not.toHaveBeenCalled();
    expect(env.USER_SESSIONS.store.has(`${scopePrefix}stale-session`)).toBe(true);
  });

  it('merges multiple viewer channels and replaces only a matching reconnect', () => {
    const first = mergeCloudflareRealtimeDataChannels(undefined, [
      {
        id: 1,
        location: 'remote',
        sessionId: 'viewer-1',
        dataChannelName: 'viewer-input',
      },
    ]);
    const twoViewers = mergeCloudflareRealtimeDataChannels(first, [
      {
        id: 2,
        location: 'remote',
        sessionId: 'viewer-2',
        dataChannelName: 'viewer-input',
      },
    ]);
    const reconnected = mergeCloudflareRealtimeDataChannels(twoViewers, [
      {
        id: 3,
        location: 'remote',
        sessionId: 'viewer-1',
        dataChannelName: 'viewer-input',
      },
    ]);
    expect(reconnected).toEqual([
      expect.objectContaining({ id: 2, sessionId: 'viewer-2' }),
      expect.objectContaining({ id: 3, sessionId: 'viewer-1' }),
    ]);
  });
});
