import { describe, expect, it, jest } from '@jest/globals';
import {
  CloudflareRealtimeConfigurationError,
  buildCloudflareRealtimeScopePrefix,
  buildCloudflareRealtimeParticipantId,
  callCloudflareRealtime,
  getCloudflareRealtimeHealth,
  loadCloudflareRealtimeSession,
  listCloudflareRealtimeSessionsForScope,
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

  it('fails closed without both app bindings', async () => {
    await expect(
      callCloudflareRealtime(
        { USER_SESSIONS: createInMemoryKV() },
        { action: 'create-session', correlationId: 'scope-id' }
      )
    ).rejects.toBeInstanceOf(CloudflareRealtimeConfigurationError);
  });

  it('redacts provider failures and configuration health', async () => {
    const fetchMock = jest.fn<typeof fetch>(async () =>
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
    await storeCloudflareRealtimeSession(env, record);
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

  it('queries only the deterministic exact-scope index and lazily removes stale members', async () => {
    const env = createEnv();
    const scope = {
      deviceId: 'device-a',
      workspaceId: 'workspace-a',
      chatSessionId: 'chat-a',
      agentId: 'agent-a',
    };
    const otherScope = { ...scope, chatSessionId: 'chat-b' };
    await storeCloudflareRealtimeSession(env, {
      ...scope,
      realtimeSessionId: 'scope-session',
      participantId: 'scope-participant',
      participantRole: 'viewer',
      participantSubject: 'viewer-a',
      createdAt: new Date().toISOString(),
    });
    await storeCloudflareRealtimeSession(env, {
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
    expect(listSpy).toHaveBeenCalledWith(expect.objectContaining({ prefix: scopePrefix }));
    expect(listSpy.mock.calls.every(([options]) => Boolean(options?.prefix))).toBe(true);
    expect(env.USER_SESSIONS.store.has(`${scopePrefix}stale-session`)).toBe(false);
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
