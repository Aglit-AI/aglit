/// <reference types="jest" />
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as nodeCrypto from 'crypto';
import fs from 'fs';
import { Hono } from 'hono';
import path from 'path';
import { REMOTE_ACCESS_CORS_ALLOWED_HEADERS } from '@aglit-ai/types';
import { applyRemoteAccessApiRoutes } from '../remote-access-api-worker';
import {
  type CloudflareRealtimeSessionRecord,
  createCloudflareRealtimeSession,
  listCloudflareRealtimeSessionsForScope,
  listCloudflareRealtimeSessionsForSourceScope,
  loadCloudflareRealtimeSession,
  storeCloudflareRealtimeSession,
} from '../cloudflare-realtime-sfu';
import { createInMemoryKV } from './helpers/in-memory-kv';

describe('remote access CORS headers', () => {
  it('allows every browser runtime header used by remote chat and stream requests', () => {
    const allowed = new Set(REMOTE_ACCESS_CORS_ALLOWED_HEADERS.map(header => header.toLowerCase()));
    for (const header of [
      'cache-control',
      'x-aglit-auth-mode',
      'x-aglit-client-instance',
      'x-aglit-device-label',
      'x-aglit-remote-session',
      'x-aglit-runtime-session-id',
      'x-aglit-session-owner',
    ]) {
      expect(allowed).toContain(header);
    }
  });
});

const authState: {
  session: { sessionId: string; userId: string; email: string; csrfToken: string } | null;
  csrfValid: boolean;
} = { session: null, csrfValid: true };

const mockAuthService = {
  extractSessionFromCookie: jest.fn((cookieHeader?: string | null) => {
    const match = cookieHeader?.match(/aglit_session_id=([^;]+)/);
    return match?.[1] ?? null;
  }),
  validateSession: jest.fn(async (sessionId: string) =>
    authState.session?.sessionId === sessionId ? authState.session : null
  ),
  validateCsrfToken: jest.fn(() => authState.csrfValid),
  verifyGoogleApiAccessToken: jest.fn(async () => null),
  getSessionTokens: jest.fn(async () => null),
};

jest.mock('../../services/authorization-service', () => ({
  AuthorizationService: jest.fn().mockImplementation(() => mockAuthService),
  createAuthorizationService: jest.fn(() => mockAuthService),
}));

const base64EncodeBytes = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

const createWorkerPrivateKey = async (): Promise<string> => {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  return base64EncodeBytes(
    new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey))
  );
};

const createEnv = async () => {
  const env = {
    USER_REGISTRY: createInMemoryKV(),
    EMAIL_TO_USER_ID: createInMemoryKV(),
    USER_TUNNELS: createInMemoryKV(),
    USER_SESSIONS: createInMemoryKV(),
    SCOPED_REMOTE_DEVICES: createInMemoryKV(),
    ENVIRONMENT: 'test',
    GOOGLE_CLIENT_ID: 'client',
    GOOGLE_CLIENT_SECRET: 'secret',
    AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: await createWorkerPrivateKey(),
    CLOUDFLARE_REALTIME_APP_ID: 'realtime-app',
    CLOUDFLARE_REALTIME_API_TOKEN: 'realtime-token',
  };
  await env.EMAIL_TO_USER_ID.put('viewer@example.com', 'google_viewer');
  await env.USER_REGISTRY.put(
    'user:google_viewer',
    JSON.stringify({
      id: 'google_viewer',
      userId: 'public-viewer',
      email: 'viewer@example.com',
      firstName: 'Remote',
      lastName: 'Viewer',
      provider: 'google',
      plan: 'Free',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      isAutomaticRenewalDisabled: false,
    })
  );
  return env;
};

const createApp = () => {
  const app = new Hono();
  applyRemoteAccessApiRoutes(app, { standalone: true });
  return app;
};

const basePath =
  '/remote-access/api/devices/device-1/workspaces/workspace-1/chats/chat-1/remote-desktop/realtime/sessions';
const managedDeviceId = '6ff440cb793a8849';
const managedWorkspaceId = '5c380cb04542b8c3a1d56ae108cd7c7d';

const viewerRequest = (body: Record<string, unknown>, method = 'POST') => ({
  method,
  headers: {
    'Content-Type': 'application/json',
    Cookie: 'aglit_session_id=session-auth',
    'X-AGLIT-CSRF': 'csrf-token',
  },
  body: JSON.stringify(body),
});

const viewerGetRequest = () => ({
  headers: {
    Cookie: 'aglit_session_id=session-auth',
  },
});

const createSignedDeviceHeaders = (input: {
  method: string;
  requestUrl: string;
  body?: string;
}): Record<string, string> => {
  const privateKey = fs.readFileSync(
    path.resolve(
      __dirname,
      '../../../../managed-devices/secrets/identities',
      managedDeviceId,
      'app-rsa-key.pem'
    ),
    'utf8'
  );
  const url = new URL(input.requestUrl);
  const timestamp = new Date().toISOString();
  const nonce = nodeCrypto.randomUUID();
  const signedPath = url.pathname;
  const bodySha256 = nodeCrypto
    .createHash('sha256')
    .update(input.body ?? '')
    .digest('hex');
  const canonical = [
    `method=${input.method.toUpperCase()}`,
    `path=${signedPath}`,
    `timestamp=${timestamp}`,
    `nonce=${nonce}`,
    `deviceId=${managedDeviceId}`,
    `bodySha256=${bodySha256}`,
  ].join('\n');
  const signature = nodeCrypto
    .sign('RSA-SHA256', Buffer.from(canonical, 'utf8'), {
      key: privateKey,
      padding: nodeCrypto.constants.RSA_PKCS1_PADDING,
    })
    .toString('base64url');
  return {
    'x-aglit-device-id': managedDeviceId,
    'x-aglit-request-timestamp': timestamp,
    'x-aglit-request-nonce': nonce,
    'x-aglit-signed-path': signedPath,
    'x-aglit-body-sha256': bodySha256,
    'x-aglit-signature-version': 'v1',
    'x-aglit-signature-algorithm': 'RSA-SHA256',
    'x-aglit-request-signature': signature,
  };
};

describe('remote desktop Cloudflare Realtime routes', () => {
  beforeEach(() => {
    authState.session = {
      sessionId: 'session-auth',
      userId: 'google_viewer',
      email: 'viewer@example.com',
      csrfToken: 'csrf-token',
    };
    authState.csrfValid = true;
    jest.clearAllMocks();
  });

  it('requires existing Aglit authentication and CSRF for viewers', async () => {
    authState.session = null;
    const env = await createEnv();
    const unauthenticated = await createApp().request(
      `https://app.aglit.ai${basePath}`,
      viewerRequest({ agentId: 'agent-1', participantRole: 'viewer' }),
      env
    );
    expect(unauthenticated.status).toBe(401);

    authState.session = {
      sessionId: 'session-auth',
      userId: 'google_viewer',
      email: 'viewer@example.com',
      csrfToken: 'csrf-token',
    };
    authState.csrfValid = false;
    const invalidCsrf = await createApp().request(
      `https://app.aglit.ai${basePath}`,
      viewerRequest({ agentId: 'agent-1', participantRole: 'viewer' }),
      env
    );
    expect(invalidCsrf.status).toBe(403);
  });

  it('authorizes Allen for Brian through the managed registry fallback', async () => {
    authState.session = {
      sessionId: 'session-auth',
      userId: 'google_100000000000000000001',
      email: 'allen@aglit.ai',
      csrfToken: 'csrf-token',
    };
    const env = await createEnv();
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'brian-publisher',
      participantId: 'brian-publisher-participant',
      participantRole: 'publisher',
      participantSubject: '591197d57223499c',
      deviceId: '591197d57223499c',
      workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
      chatSessionId: 'publisher-chat',
      agentId: 'aglit-brian-agent',
      streamId: 'display-1',
      createdAt: new Date().toISOString(),
      publisherLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      tracks: [{ location: 'local', kind: 'video', trackName: 'desktop-video', mid: '0' }],
    });
    const response = await createApp().request(
      'https://app.aglit.ai/remote-access/api/devices/591197d57223499c/workspaces/5c380cb04542b8c3a1d56ae108cd7c7d/chats/viewer-chat/remote-desktop/realtime/agents/aglit-brian-agent/viewer-source?streamId=display-1',
      viewerGetRequest(),
      env
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      status: 'ready',
      publisherSessionId: 'brian-publisher',
    });
  });

  it('does not accept browser user authentication for publisher session creation', async () => {
    const env = await createEnv();
    const response = await createApp().request(
      `https://app.aglit.ai${basePath}`,
      viewerRequest({ agentId: 'agent-1', participantRole: 'publisher' }),
      env
    );
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ error: 'missing_device_signature' });
  });

  it('creates a signed device publisher without any chat or agent probe', async () => {
    const env = await createEnv();
    const requestPath = `/remote-access/api/devices/${managedDeviceId}/workspaces/${managedWorkspaceId}/chats/chat-1/remote-desktop/realtime/sessions`;
    const requestUrl = `https://app.aglit.ai${requestPath}`;
    const body = JSON.stringify({
      agentId: 'agent-1',
      participantRole: 'publisher',
      streamId: 'display-1',
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      expect(request.url).toContain('/v1/apps/realtime-app/sessions/new');
      expect(request.url).not.toContain('/remote-access/api/chats/');
      return new Response(JSON.stringify({ sessionId: 'publisher-sfu-session' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    try {
      const app = createApp();
      const response = await app.request(
        requestUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...createSignedDeviceHeaders({ method: 'POST', requestUrl, body }),
          },
          body,
        },
        env
      );
      expect(response.status).toBe(201);
      await expect(response.json()).resolves.toMatchObject({
        sessionId: 'publisher-sfu-session',
        participantRole: 'publisher',
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  }, 15_000);

  it('keeps a pre-heartbeat publisher discoverable during a rolling desktop upgrade', async () => {
    const env = await createEnv();
    const sessionsPath = `/remote-access/api/devices/${managedDeviceId}/workspaces/${managedWorkspaceId}/chats/chat-1/remote-desktop/realtime/sessions`;
    const createUrl = `https://app.aglit.ai${sessionsPath}`;
    const createBody = JSON.stringify({
      agentId: 'agent-1',
      participantRole: 'publisher',
      streamId: 'display-1',
    });
    const tracksUrl = `${createUrl}/publisher-sfu-session/tracks`;
    const tracksBody = JSON.stringify({
      agentId: 'agent-1',
      sessionDescription: { type: 'offer', sdp: 'publisher-offer' },
      tracks: [{ location: 'local', mid: '0', trackName: 'desktop-video' }],
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      if (new URL(request.url).pathname.endsWith('/sessions/new')) {
        return new Response(JSON.stringify({ sessionId: 'publisher-sfu-session' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      expect(request.url).toContain('/sessions/publisher-sfu-session/tracks/new');
      return new Response(
        JSON.stringify({
          sessionDescription: { type: 'answer', sdp: 'publisher-answer' },
          tracks: [{ mid: '0', trackName: 'desktop-video' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    try {
      const app = createApp();
      const createResponse = await app.request(
        createUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...createSignedDeviceHeaders({
              method: 'POST',
              requestUrl: createUrl,
              body: createBody,
            }),
          },
          body: createBody,
        },
        env
      );
      expect(createResponse.status).toBe(201);

      const tracksResponse = await app.request(
        tracksUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...createSignedDeviceHeaders({
              method: 'POST',
              requestUrl: tracksUrl,
              body: tracksBody,
            }),
          },
          body: tracksBody,
        },
        env
      );
      expect(tracksResponse.status).toBe(200);

      const viewerSourceResponse = await app.request(
        `https://app.aglit.ai/remote-access/api/devices/${managedDeviceId}/workspaces/${managedWorkspaceId}/chats/viewer-chat/remote-desktop/realtime/agents/agent-1/viewer-source?streamId=display-1`,
        viewerGetRequest(),
        env
      );
      expect(viewerSourceResponse.status).toBe(200);
      await expect(viewerSourceResponse.json()).resolves.toMatchObject({
        publisherSessionId: 'publisher-sfu-session',
        videoTrackName: 'desktop-video',
      });
    } finally {
      fetchSpy.mockRestore();
    }
  }, 15_000);

  it('authorizes the device once and creates a viewer without probing chat or agent scope', async () => {
    const env = await createEnv();
    let orchestrationAttempts = 0;
    const backgroundPromises: Promise<unknown>[] = [];
    const executionCtx: ExecutionContext = {
      waitUntil: promise => backgroundPromises.push(promise),
      passThroughOnException: () => {},
      props: {},
    };
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (request.url.endsWith('/system/remote-desktop/realtime/publisher/orchestrate')) {
        orchestrationAttempts += 1;
        expect(request.method).toBe('POST');
        await expect(request.json()).resolves.toMatchObject({
          agentId: 'agent-1',
          deviceId: 'device-1',
          workspaceId: 'workspace-1',
          sessionId: 'chat-1',
          streamType: 'desktop',
          publicApiBaseUrl: 'https://app.aglit.ai',
        });
        if (orchestrationAttempts === 1) {
          return new Response(JSON.stringify({ error: 'generation_promoting' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      expect(request.url).toContain('/v1/apps/realtime-app/sessions/new');
      expect(request.headers.get('Authorization')).toBe('Bearer realtime-token');
      return new Response(JSON.stringify({ sessionId: 'viewer-sfu-session' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    try {
      const baseRequest = viewerRequest({
        agentId: 'agent-1',
        participantRole: 'viewer',
        sessionPurpose: 'control',
      });
      const request = {
        ...baseRequest,
        headers: {
          ...baseRequest.headers,
          'X-Aglit-Public-Chat-Session': 'stale-public-session',
          'X-Aglit-Encrypted': '1',
        },
      };
      const app = createApp();
      const response = await app.request(
        `https://app.aglit.ai${basePath}`,
        request,
        env,
        executionCtx
      );
      expect(response.status).toBe(201);
      const payload = (await response.json()) as Record<string, unknown>;
      expect(payload).toMatchObject({
        sessionId: 'viewer-sfu-session',
        participantRole: 'viewer',
      });
      expect(JSON.stringify(payload)).not.toContain('realtime-token');
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(orchestrationAttempts).toBe(0);
      const viewerSession = await loadCloudflareRealtimeSession(env, 'viewer-sfu-session');
      expect(viewerSession).not.toBeNull();
      await storeCloudflareRealtimeSession(env, {
        ...viewerSession!,
        dataChannels: [
          {
            dataChannelName: 'aglit-remote-desktop-input-v1',
            id: 0,
            location: 'local',
          },
        ],
      });
      await Promise.all(backgroundPromises);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(orchestrationAttempts).toBe(1);
      const repeatedResponse = await app.request(
        `https://app.aglit.ai${basePath}`,
        request,
        env,
        executionCtx
      );
      expect(repeatedResponse.status).toBe(201);
      await repeatedResponse.json();
      await Promise.all(backgroundPromises);
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(orchestrationAttempts).toBe(1);
      expect(fetchSpy.mock.calls.some(([input]) => String(input).includes('/api/chats/'))).toBe(
        false
      );
    } finally {
      fetchSpy.mockRestore();
    }
  }, 15_000);

  it('returns the viewer SFU session before persistent publisher orchestration completes', async () => {
    const env = await createEnv();
    let releaseOrchestration: (() => void) | undefined;
    const orchestrationPending = new Promise<void>(resolve => {
      releaseOrchestration = resolve;
    });
    const backgroundPromises: Promise<unknown>[] = [];
    const executionCtx: ExecutionContext = {
      waitUntil: (promise: Promise<unknown>) => {
        backgroundPromises.push(promise);
      },
      passThroughOnException: () => {},
      props: {},
    };
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (request.url.includes('/remote-access/api/chats/chat-1')) {
        return new Response(
          JSON.stringify({
            success: true,
            conversation: {
              id: 'chat-1',
              agentId: 'agent-1',
              sessionContext: { workspaceId: 'workspace-1' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (request.url.endsWith('/system/remote-desktop/realtime/publisher/orchestrate')) {
        await orchestrationPending;
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      expect(request.url).toContain('/v1/apps/realtime-app/sessions/new');
      return new Response(JSON.stringify({ sessionId: 'nonblocking-viewer-session' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    try {
      const response = await createApp().request(
        `https://app.aglit.ai${basePath}`,
        viewerRequest({ agentId: 'agent-1', participantRole: 'viewer' }),
        env,
        executionCtx
      );
      expect(response.status).toBe(201);
      await expect(response.json()).resolves.toMatchObject({
        sessionId: 'nonblocking-viewer-session',
        participantRole: 'viewer',
      });
      expect(backgroundPromises).toHaveLength(1);
    } finally {
      releaseOrchestration?.();
      await Promise.all(backgroundPromises);
      fetchSpy.mockRestore();
    }
  }, 15_000);

  it('fans out one device stream across chat, workspace, and agent UI contexts', async () => {
    const env = await createEnv();
    const now = new Date().toISOString();
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'publisher-session',
      participantId: 'publisher-id',
      participantRole: 'publisher',
      participantSubject: 'device-1',
      deviceId: 'device-1',
      workspaceId: 'publisher-workspace',
      chatSessionId: 'publisher-chat',
      agentId: 'publisher-agent',
      streamId: 'display-1',
      createdAt: now,
    });
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'viewer-session',
      participantId: 'viewer-id',
      participantRole: 'viewer',
      participantSubject: 'google_viewer',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      createdAt: now,
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      expect(request.url).toContain('/sessions/viewer-session/tracks/new');
      const body = (await request.json()) as Record<string, unknown>;
      expect(body).toMatchObject({
        tracks: [
          {
            location: 'remote',
            sessionId: 'publisher-session',
            trackName: 'desktop-video',
          },
        ],
      });
      return new Response(JSON.stringify({ tracks: [{ mid: '1' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    try {
      const response = await createApp().request(
        `https://app.aglit.ai${basePath}/viewer-session/tracks`,
        viewerRequest({
          agentId: 'agent-1',
          tracks: [
            {
              location: 'remote',
              sessionId: 'publisher-session',
              trackName: 'desktop-video',
            },
          ],
        }),
        env
      );
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        tracks: [
          {
            location: 'remote',
            mid: '1',
            sessionId: 'publisher-session',
            trackName: 'desktop-video',
          },
        ],
      });
      await expect(loadCloudflareRealtimeSession(env, 'viewer-session')).resolves.toMatchObject({
        tracks: [
          {
            location: 'remote',
            mid: '1',
            sessionId: 'publisher-session',
            trackName: 'desktop-video',
          },
        ],
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('prunes a stale publisher when Cloudflare reports its remote track is missing', async () => {
    const env = await createEnv();
    const now = new Date().toISOString();
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'publisher-session',
      participantId: 'publisher-id',
      participantRole: 'publisher',
      participantSubject: 'device-1',
      deviceId: 'device-1',
      workspaceId: 'publisher-workspace',
      chatSessionId: 'publisher-chat',
      agentId: 'publisher-agent',
      streamId: 'display-1',
      createdAt: now,
      tracks: [{ location: 'local', kind: 'video', trackName: 'desktop-video', mid: '0' }],
    });
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'viewer-session',
      participantId: 'viewer-id',
      participantRole: 'viewer',
      participantSubject: 'google_viewer',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      streamId: 'display-1',
      createdAt: now,
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          tracks: [
            {
              location: 'remote',
              sessionId: 'publisher-session',
              trackName: 'desktop-video',
              errorCode: 'not_found_track_error',
              errorDescription: 'Track not found on remote peer',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    try {
      const response = await createApp().request(
        `https://app.aglit.ai${basePath}/viewer-session/tracks`,
        viewerRequest({
          agentId: 'agent-1',
          tracks: [
            {
              location: 'remote',
              sessionId: 'publisher-session',
              trackName: 'desktop-video',
            },
          ],
        }),
        env
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        tracks: [
          {
            location: 'remote',
            sessionId: 'publisher-session',
            trackName: 'desktop-video',
            errorCode: 'not_found_track_error',
          },
        ],
      });
      await expect(loadCloudflareRealtimeSession(env, 'publisher-session')).resolves.toBeNull();
      await expect(
        listCloudflareRealtimeSessionsForSourceScope(env, {
          deviceId: 'device-1',
          streamId: 'display-1',
        })
      ).resolves.toEqual([]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('prunes a stale publisher when Cloudflare rejects add-tracks with track not found', async () => {
    const env = await createEnv();
    const now = new Date().toISOString();
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'publisher-session',
      participantId: 'publisher-id',
      participantRole: 'publisher',
      participantSubject: 'device-1',
      deviceId: 'device-1',
      workspaceId: 'publisher-workspace',
      chatSessionId: 'publisher-chat',
      agentId: 'publisher-agent',
      streamId: 'display-1',
      createdAt: now,
      tracks: [{ location: 'local', kind: 'video', trackName: 'desktop-video', mid: '0' }],
    });
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'viewer-session',
      participantId: 'viewer-id',
      participantRole: 'viewer',
      participantSubject: 'google_viewer',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      streamId: 'display-1',
      createdAt: now,
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          errors: [
            {
              code: 'not_found_track_error',
              message: 'Track not found on remote peer',
            },
          ],
        }),
        { status: 404, headers: { 'Content-Type': 'application/json' } }
      )
    );
    try {
      const response = await createApp().request(
        `https://app.aglit.ai${basePath}/viewer-session/tracks`,
        viewerRequest({
          agentId: 'agent-1',
          tracks: [
            {
              location: 'remote',
              sessionId: 'publisher-session',
              trackName: 'desktop-video',
            },
          ],
        }),
        env
      );

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: 'source_track_not_ready',
        retryable: true,
      });
      await expect(loadCloudflareRealtimeSession(env, 'publisher-session')).resolves.toBeNull();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('rejects cross-scope remote track sources before calling Cloudflare', async () => {
    const env = await createEnv();
    const now = new Date().toISOString();
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'other-publisher',
      participantId: 'publisher-id',
      participantRole: 'publisher',
      participantSubject: 'device-2',
      deviceId: 'device-2',
      workspaceId: 'workspace-2',
      chatSessionId: 'chat-2',
      agentId: 'agent-2',
      createdAt: now,
    });
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'viewer-session',
      participantId: 'viewer-id',
      participantRole: 'viewer',
      participantSubject: 'google_viewer',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      createdAt: now,
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    try {
      const response = await createApp().request(
        `https://app.aglit.ai${basePath}/viewer-session/tracks`,
        viewerRequest({
          agentId: 'agent-1',
          tracks: [
            { location: 'remote', sessionId: 'other-publisher', trackName: 'desktop-video' },
          ],
        }),
        env
      );
      expect(response.status).toBe(403);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps a same-scope viewer retryable while a newly published track source propagates', async () => {
    const env = await createEnv();
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'viewer-session',
      participantId: 'viewer-id',
      participantRole: 'viewer',
      participantSubject: 'google_viewer',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      streamId: 'display-1',
      createdAt: new Date().toISOString(),
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    try {
      const response = await createApp().request(
        `https://app.aglit.ai${basePath}/viewer-session/tracks`,
        viewerRequest({
          agentId: 'agent-1',
          tracks: [
            {
              location: 'remote',
              sessionId: 'publisher-still-propagating',
              trackName: 'desktop-video',
            },
          ],
        }),
        env
      );

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: 'source_track_not_ready',
        retryable: true,
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('orchestrates same-scope DataChannel establish, create, and close operations', async () => {
    const env = await createEnv();
    const now = new Date().toISOString();
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'publisher-session',
      participantId: 'publisher-id',
      participantRole: 'publisher',
      participantSubject: 'device-1',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      createdAt: now,
      dataChannels: [{ location: 'local', dataChannelName: 'publisher-cursor', id: 7 }],
    });
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'viewer-session',
      participantId: 'viewer-id',
      participantRole: 'viewer',
      participantSubject: 'google_viewer',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      createdAt: now,
    });
    const observedPaths: string[] = [];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      observedPaths.push(new URL(request.url).pathname);
      const body = (await request.json()) as Record<string, unknown>;
      if (request.url.endsWith('/datachannels/establish')) {
        expect(body).toEqual({
          dataChannel: {
            location: 'remote',
            dataChannelName: 'server-events',
          },
          sessionDescription: { type: 'offer', sdp: 'data-offer' },
        });
        return new Response(JSON.stringify({ dataChannel: { id: 0 } }), { status: 200 });
      }
      if (request.url.endsWith('/datachannels/new')) {
        expect(body).toEqual({
          dataChannels: [
            { location: 'local', dataChannelName: 'viewer-input' },
            {
              location: 'remote',
              sessionId: 'publisher-session',
              dataChannelName: 'publisher-cursor',
              waitForAck: true,
            },
          ],
        });
        return new Response(
          JSON.stringify({
            dataChannels: [
              { location: 'local', dataChannelName: 'viewer-input', id: 1 },
              {
                location: 'remote',
                sessionId: 'publisher-session',
                dataChannelName: 'publisher-cursor',
                waitForAck: true,
                id: 2,
              },
            ],
          }),
          { status: 200 }
        );
      }
      expect(request.url).toContain('/datachannels/close');
      expect(body).toEqual({ dataChannels: [{ id: 1 }, { id: 2 }] });
      return new Response(JSON.stringify({ dataChannels: [] }), { status: 200 });
    });
    try {
      const establish = await createApp().request(
        `https://app.aglit.ai${basePath}/viewer-session/datachannels/establish`,
        viewerRequest({
          agentId: 'agent-1',
          sessionDescription: { type: 'offer', sdp: 'data-offer' },
        }),
        env
      );
      expect(establish.status).toBe(200);
      await expect(establish.json()).resolves.toMatchObject({
        dataChannel: { id: 0 },
      });

      const add = await createApp().request(
        `https://app.aglit.ai${basePath}/viewer-session/datachannels`,
        viewerRequest({
          agentId: 'agent-1',
          dataChannels: [
            { location: 'local', dataChannelName: 'viewer-input' },
            {
              location: 'remote',
              sessionId: 'publisher-session',
              dataChannelName: 'publisher-cursor',
              waitForAck: true,
            },
          ],
        }),
        env
      );
      expect(add.status).toBe(200);

      const close = await createApp().request(
        `https://app.aglit.ai${basePath}/viewer-session/datachannels/close`,
        viewerRequest({ agentId: 'agent-1', dataChannels: [{ id: 1 }, { id: 2 }] }, 'PUT'),
        env
      );
      expect(close.status).toBe(200);
      expect(observedPaths).toEqual([
        '/v1/apps/realtime-app/sessions/viewer-session/datachannels/establish',
        '/v1/apps/realtime-app/sessions/viewer-session/datachannels/new',
        '/v1/apps/realtime-app/sessions/viewer-session/datachannels/close',
      ]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps a realtime session retryable until provider cleanup succeeds', async () => {
    const env = await createEnv();
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'viewer-session',
      participantId: 'viewer-id',
      participantRole: 'viewer',
      participantSubject: 'google_viewer',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      streamId: 'display-1',
      createdAt: new Date().toISOString(),
      tracks: [{ location: 'remote', mid: '1', trackName: 'desktop-video' }],
      dataChannels: [{ location: 'local', dataChannelName: 'viewer-input', id: 2 }],
    });

    let failTrackCleanup = true;
    const observedPaths: string[] = [];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      observedPaths.push(path);
      if (path.endsWith('/tracks/close') && failTrackCleanup) {
        return new Response(
          JSON.stringify({ errors: [{ code: 'cleanup_failed', message: 'retry cleanup' }] }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ tracks: [], dataChannels: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const closeUrl = `https://app.aglit.ai${basePath}/viewer-session`;
      const failedClose = await createApp().request(
        closeUrl,
        viewerRequest({ agentId: 'agent-1' }, 'DELETE'),
        env
      );
      expect(failedClose.status).toBe(502);
      await expect(loadCloudflareRealtimeSession(env, 'viewer-session')).resolves.toMatchObject({
        realtimeSessionId: 'viewer-session',
      });

      failTrackCleanup = false;
      const retriedClose = await createApp().request(
        closeUrl,
        viewerRequest({ agentId: 'agent-1' }, 'DELETE'),
        env
      );
      expect(retriedClose.status).toBe(200);
      await expect(retriedClose.json()).resolves.toEqual({ success: true });
      await expect(loadCloudflareRealtimeSession(env, 'viewer-session')).resolves.toBeNull();
      await expect(
        listCloudflareRealtimeSessionsForScope(env, {
          deviceId: 'device-1',
          workspaceId: 'workspace-1',
          chatSessionId: 'chat-1',
          agentId: 'agent-1',
        })
      ).resolves.toEqual([]);
      expect(observedPaths).toEqual([
        '/v1/apps/realtime-app/sessions/viewer-session/tracks/close',
        '/v1/apps/realtime-app/sessions/viewer-session/datachannels/close',
        '/v1/apps/realtime-app/sessions/viewer-session/tracks/close',
        '/v1/apps/realtime-app/sessions/viewer-session/datachannels/close',
      ]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('forgets an already-expired realtime session during cleanup', async () => {
    const env = await createEnv();
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'expired-viewer-session',
      participantId: 'viewer-id',
      participantRole: 'viewer',
      participantSubject: 'google_viewer',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      streamId: 'display-1',
      createdAt: new Date().toISOString(),
      tracks: [{ location: 'remote', mid: '1', trackName: 'desktop-video' }],
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ errors: [{ code: 'session_not_found' }] }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    try {
      const response = await createApp().request(
        `https://app.aglit.ai${basePath}/expired-viewer-session`,
        viewerRequest({ agentId: 'agent-1' }, 'DELETE'),
        env
      );
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ success: true, alreadyClosed: true });
      await expect(
        loadCloudflareRealtimeSession(env, 'expired-viewer-session')
      ).resolves.toBeNull();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('rejects cross-scope remote DataChannels before calling Cloudflare', async () => {
    const env = await createEnv();
    const now = new Date().toISOString();
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'other-publisher',
      participantId: 'other-publisher-id',
      participantRole: 'publisher',
      participantSubject: 'device-2',
      deviceId: 'device-2',
      workspaceId: 'workspace-2',
      chatSessionId: 'chat-2',
      agentId: 'agent-2',
      createdAt: now,
    });
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'viewer-session',
      participantId: 'viewer-id',
      participantRole: 'viewer',
      participantSubject: 'google_viewer',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      createdAt: now,
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    try {
      const response = await createApp().request(
        `https://app.aglit.ai${basePath}/viewer-session/datachannels`,
        viewerRequest({
          agentId: 'agent-1',
          dataChannels: [
            {
              location: 'remote',
              sessionId: 'other-publisher',
              dataChannelName: 'publisher-cursor',
              waitForAck: true,
            },
          ],
        }),
        env
      );
      expect(response.status).toBe(403);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('returns a retryable conflict while a same-scope DataChannel source propagates', async () => {
    const env = await createEnv();
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'viewer-session',
      participantId: 'viewer-id',
      participantRole: 'viewer',
      participantSubject: 'google_viewer',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      createdAt: new Date().toISOString(),
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    try {
      const response = await createApp().request(
        `https://app.aglit.ai${basePath}/viewer-session/datachannels`,
        viewerRequest({
          agentId: 'agent-1',
          dataChannels: [
            {
              location: 'remote',
              sessionId: 'publisher-still-propagating',
              dataChannelName: 'publisher-cursor',
              waitForAck: true,
            },
          ],
        }),
        env
      );
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: 'source_datachannel_not_ready',
        retryable: true,
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('uses provider readiness for an authorized remote DataChannel source', async () => {
    const env = await createEnv();
    const now = new Date().toISOString();
    const publisher: CloudflareRealtimeSessionRecord = {
      realtimeSessionId: 'publisher-session',
      participantId: 'publisher-id',
      participantRole: 'publisher',
      participantSubject: 'device-1',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      createdAt: now,
    };
    await storeCloudflareRealtimeSession(env, publisher);
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'viewer-session',
      participantId: 'viewer-id',
      participantRole: 'viewer',
      participantSubject: 'google_viewer',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      createdAt: now,
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ dataChannels: [{ id: 4 }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    try {
      const response = await createApp().request(
        `https://app.aglit.ai${basePath}/viewer-session/datachannels`,
        viewerRequest({
          agentId: 'agent-1',
          dataChannels: [
            {
              location: 'remote',
              sessionId: 'publisher-session',
              dataChannelName: 'publisher-cursor',
              waitForAck: true,
            },
          ],
        }),
        env
      );
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        dataChannels: [
          {
            location: 'remote',
            sessionId: 'publisher-session',
            dataChannelName: 'publisher-cursor',
            id: 4,
          },
        ],
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('returns only a ready same-scope publisher source without repeating authenticated user KV lookups', async () => {
    const env = await createEnv();
    const emailIndexGet = jest.spyOn(env.EMAIL_TO_USER_ID, 'get');
    const userRegistryGet = jest.spyOn(env.USER_REGISTRY, 'get');
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'ready-publisher',
      participantId: 'publisher-id',
      participantRole: 'publisher',
      participantSubject: 'device-1',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      streamId: 'stream-1',
      createdAt: new Date().toISOString(),
      publisherLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      tracks: [{ location: 'local', kind: 'video', trackName: 'desktop-video', mid: '0' }],
      dataChannels: [
        { location: 'local', dataChannelName: 'desktop-cursor', id: 7 },
        { location: 'remote', dataChannelName: 'viewer-input', id: 8 },
      ],
    });
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'viewer-private-session',
      participantId: 'viewer-private-id',
      participantRole: 'viewer',
      participantSubject: 'google_viewer',
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      streamId: 'stream-1',
      createdAt: new Date().toISOString(),
      dataChannels: [{ location: 'local', dataChannelName: 'private-input', id: 9 }],
    });
    const viewerSourcePath =
      '/remote-access/api/devices/device-1/workspaces/workspace-1/chats/chat-1/remote-desktop/realtime/agents/agent-1/viewer-source?streamId=stream-1';
    const response = await createApp().request(
      `https://app.aglit.ai${viewerSourcePath}`,
      viewerGetRequest(),
      env
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      status: 'ready',
      publisherSessionId: 'ready-publisher',
      videoTrackName: 'desktop-video',
      cursorDataChannelName: 'desktop-cursor',
    });
    expect(mockAuthService.validateSession).toHaveBeenCalledTimes(1);
    expect(emailIndexGet).not.toHaveBeenCalled();
    expect(userRegistryGet).not.toHaveBeenCalledWith('user:google_viewer', expect.anything());
  });

  it('exposes a publisher only after its connected peer renews the signed source lease', async () => {
    const env = await createEnv();
    const requestPath = `/remote-access/api/devices/${managedDeviceId}/workspaces/${managedWorkspaceId}/chats/chat-1/remote-desktop/realtime/sessions/publisher-sfu-session/publisher-heartbeat`;
    const requestUrl = `https://app.aglit.ai${requestPath}`;
    const body = JSON.stringify({ videoTrackName: 'desktop-video' });
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'publisher-sfu-session',
      participantId: 'publisher-id',
      participantRole: 'publisher',
      participantSubject: managedDeviceId,
      deviceId: managedDeviceId,
      workspaceId: managedWorkspaceId,
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      streamId: 'display-1',
      createdAt: new Date().toISOString(),
      publisherLeaseRequired: true,
      tracks: [{ location: 'local', kind: 'video', trackName: 'desktop-video', mid: '0' }],
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      expect(request.method).toBe('GET');
      expect(request.url).toContain('/sessions/publisher-sfu-session');
      return new Response(
        JSON.stringify({
          tracks: [{ location: 'local', trackName: 'desktop-video', status: 'active' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    await expect(
      listCloudflareRealtimeSessionsForSourceScope(env, {
        deviceId: managedDeviceId,
        streamId: 'display-1',
      })
    ).resolves.toEqual([]);

    const response = await createApp().request(
      requestUrl,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...createSignedDeviceHeaders({ method: 'PUT', requestUrl, body }),
        },
        body,
      },
      env
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true });
    await expect(
      listCloudflareRealtimeSessionsForSourceScope(env, {
        deviceId: managedDeviceId,
        streamId: 'display-1',
      })
    ).resolves.toEqual([
      expect.objectContaining({
        realtimeSessionId: 'publisher-sfu-session',
        publisherLeaseExpiresAt: expect.any(String),
      }),
    ]);
    fetchSpy.mockRestore();
  });

  it('rejects and removes a publisher lease when Cloudflare no longer has an active track', async () => {
    const env = await createEnv();
    const requestPath = `/remote-access/api/devices/${managedDeviceId}/workspaces/${managedWorkspaceId}/chats/chat-1/remote-desktop/realtime/sessions/stale-publisher/publisher-heartbeat`;
    const requestUrl = `https://app.aglit.ai${requestPath}`;
    const body = JSON.stringify({ videoTrackName: 'desktop-video' });
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'stale-publisher',
      participantId: 'publisher-id',
      participantRole: 'publisher',
      participantSubject: managedDeviceId,
      deviceId: managedDeviceId,
      workspaceId: managedWorkspaceId,
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      streamId: 'display-1',
      createdAt: new Date().toISOString(),
      tracks: [{ location: 'local', kind: 'video', trackName: 'desktop-video', mid: '0' }],
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          tracks: [{ location: 'local', trackName: 'desktop-video', status: 'inactive' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const response = await createApp().request(
      requestUrl,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...createSignedDeviceHeaders({ method: 'PUT', requestUrl, body }),
        },
        body,
      },
      env
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: 'publisher_track_not_active',
      retryable: true,
    });
    await expect(loadCloudflareRealtimeSession(env, 'stale-publisher')).resolves.toBeNull();
    fetchSpy.mockRestore();
  });

  it('returns the device publisher regardless of the viewer UI context', async () => {
    const env = await createEnv();
    await storeCloudflareRealtimeSession(env, {
      realtimeSessionId: 'persistent-publisher',
      participantId: 'publisher-id',
      participantRole: 'publisher',
      participantSubject: 'device-1',
      deviceId: 'device-1',
      workspaceId: 'publisher-workspace',
      chatSessionId: 'publisher-chat',
      agentId: 'publisher-agent',
      streamId: 'stream-1',
      createdAt: new Date().toISOString(),
      publisherLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      tracks: [{ location: 'local', kind: 'video', trackName: 'desktop-video', mid: '0' }],
    });

    const response = await createApp().request(
      'https://app.aglit.ai/remote-access/api/devices/device-1/workspaces/workspace-1/chats/viewer-chat/remote-desktop/realtime/agents/agent-1/viewer-source?streamId=stream-1',
      viewerGetRequest(),
      env
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      status: 'ready',
      publisherSessionId: 'persistent-publisher',
      videoTrackName: 'desktop-video',
    });
  });

  it('wakes the publisher without restarting it when source discovery is still pending', async () => {
    const env = await createEnv();
    const backgroundPromises: Promise<unknown>[] = [];
    const executionCtx: ExecutionContext = {
      waitUntil: promise => backgroundPromises.push(promise),
      passThroughOnException: () => {},
      props: {},
    };
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      expect(request.url).toContain('/system/remote-desktop/realtime/publisher/orchestrate');
      const orchestrationRequest = await request.json();
      expect(orchestrationRequest).toMatchObject({
        deviceId: 'device-1',
        streamId: 'stream-1',
      });
      expect(orchestrationRequest).not.toHaveProperty('forceRestart');
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    try {
      const response = await createApp().request(
        'https://app.aglit.ai/remote-access/api/devices/device-1/workspaces/workspace-1/chats/viewer-chat/remote-desktop/realtime/agents/agent-1/viewer-source?streamId=stream-1',
        viewerGetRequest(),
        env,
        executionCtx
      );
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        status: 'pending',
        error: 'publisher_not_ready',
        retryAfterMs: 3000,
      });
      await Promise.all(backgroundPromises);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps full orchestration managed-device only', async () => {
    const env = await createEnv();
    const orchestrationPath = `/remote-access/api/devices/${managedDeviceId}/workspaces/${managedWorkspaceId}/chats/chat-1/remote-desktop/realtime/agents/agent-1/orchestration`;
    const userResponse = await createApp().request(
      `https://app.aglit.ai${orchestrationPath}`,
      viewerGetRequest(),
      env
    );
    expect(userResponse.status).toBe(401);
    await expect(userResponse.json()).resolves.toMatchObject({ error: 'missing_device_signature' });

    const managedViewerSession: CloudflareRealtimeSessionRecord = {
      realtimeSessionId: 'managed-viewer-session',
      participantId: 'managed-viewer-id',
      participantRole: 'viewer',
      participantSubject: 'viewer-user-id',
      deviceId: managedDeviceId,
      workspaceId: managedWorkspaceId,
      chatSessionId: 'chat-1',
      agentId: 'agent-1',
      createdAt: new Date().toISOString(),
      dataChannels: [{ location: 'local', dataChannelName: 'viewer-input', id: 3 }],
    };
    await createCloudflareRealtimeSession(env, managedViewerSession);
    await storeCloudflareRealtimeSession(env, managedViewerSession);
    const requestUrl = `https://app.aglit.ai${orchestrationPath}`;
    const managedResponse = await createApp().request(
      requestUrl,
      { headers: createSignedDeviceHeaders({ method: 'GET', requestUrl }) },
      env
    );
    expect(managedResponse.status).toBe(200);
    await expect(managedResponse.json()).resolves.toMatchObject({
      deviceId: managedDeviceId,
      workspaceId: managedWorkspaceId,
      sessionId: 'chat-1',
      agentId: 'agent-1',
      sessions: [
        {
          sessionId: 'managed-viewer-session',
          participantRole: 'viewer',
          dataChannels: [{ dataChannelName: 'viewer-input', id: 3 }],
        },
      ],
    });
  });

  it('reports redacted Cloudflare Realtime configuration health', async () => {
    const env = await createEnv();
    const response = await createApp().request('/health', {}, env);
    const payload = (await response.json()) as Record<string, unknown>;
    expect(payload).toMatchObject({
      services: { cloudflareRealtimeSfu: { configured: true, status: 'configured' } },
    });
    expect(JSON.stringify(payload)).not.toContain('realtime-token');
    expect(JSON.stringify(payload)).not.toContain('realtime-app');
  });
});
