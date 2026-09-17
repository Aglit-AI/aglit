import { createPublicApiClient } from '@aglit-ai/public-api-client';
import { Response as NodeFetchResponse } from 'node-fetch';

import {
  createCloudflareRealtimeViewerBindings,
  createDefaultCloudflareRealtimeViewerBindings,
  createCloudflareRealtimeViewerInvoker,
  normalizeCloudflareRealtimePublicApiBaseUrl,
  resolveCloudflareRealtimePublicApiTransportBaseUrl,
} from './cloudflareRealtimePublicApi';

Object.defineProperty(globalThis, 'Response', { configurable: true, value: NodeFetchResponse });

describe('normalizeCloudflareRealtimePublicApiBaseUrl', () => {
  it('uses the host origin when the configured base already contains the remote-access mount', () => {
    expect(
      normalizeCloudflareRealtimePublicApiBaseUrl('https://app.aglit.ai/remote-access/api')
    ).toBe('https://app.aglit.ai');
    expect(
      normalizeCloudflareRealtimePublicApiBaseUrl(
        'https://dedicated-http-host.example/remote-access/api'
      )
    ).toBe('https://dedicated-http-host.example');
  });

  it('uses the direct worker origin for realtime signaling behind the local subdomain proxy', () => {
    expect(
      resolveCloudflareRealtimePublicApiTransportBaseUrl(
        'http://app.localhost:8788/remote-access/api',
        {
          hostname: 'app.localhost',
          origin: 'http://app.localhost:8788',
          port: '8788',
          protocol: 'http:',
        }
      )
    ).toBe('http://localhost:8787');
    expect(
      resolveCloudflareRealtimePublicApiTransportBaseUrl('https://app.aglit.ai/remote-access/api', {
        hostname: 'app.aglit.ai',
        origin: 'https://app.aglit.ai',
        port: '',
        protocol: 'https:',
      })
    ).toBe('https://app.aglit.ai');
  });
});

describe('createCloudflareRealtimeViewerInvoker', () => {
  it.each([
    [404, 'realtime_session_not_found', true],
    [404, 'not_found', false],
    [403, 'scope_mismatch', false],
    [503, 'unavailable', false],
  ])(
    'handles viewer release status %s / %s without hiding other failures',
    async (status, error, complete) => {
      const client = createPublicApiClient({
        baseUrl: 'https://app.aglit.ai',
        fetch: async () =>
          new Response(JSON.stringify({ error }), {
            status: Number(status),
            headers: { 'Content-Type': 'application/json' },
          }),
      });
      const result = createCloudflareRealtimeViewerInvoker(client)({
        action: 'close-session',
        agentId: 'agent-1',
        deviceId: 'device-1',
        role: 'viewer',
        sessionId: 'chat-1',
        streamId: 'stream-1',
        workspaceId: 'workspace-1',
        realtimeSessionId: 'closed-viewer',
      });
      if (complete) await expect(result).resolves.toEqual({});
      else await expect(result).rejects.toMatchObject({ status });
    }
  );

  it('uses the generated scoped session route and generated JSON body', async () => {
    const requests: Array<{ body: unknown; headers: Headers; method?: string; url: string }> = [];
    const fetchMock: typeof fetch = async (input, init) => {
      requests.push({
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
        headers: new Headers(init?.headers),
        method: init?.method,
        url: String(input),
      });
      return new Response(
        JSON.stringify({
          participantId: 'viewer-participant',
          participantRole: 'viewer',
          sessionId: 'viewer-session',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    };
    const client = createPublicApiClient({
      baseUrl: 'https://app.aglit.ai',
      fetch: fetchMock,
    });
    const invoke = createCloudflareRealtimeViewerInvoker(client);

    await invoke({
      action: 'create-session',
      agentId: 'agent-1',
      deviceId: 'device-1',
      role: 'viewer',
      sessionId: 'chat-1',
      streamId: 'stream-1',
      workspaceId: 'workspace-1',
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual(
      expect.objectContaining({
        body: { participantRole: 'viewer', streamId: 'stream-1' },
        method: 'POST',
        url: 'https://app.aglit.ai/remote-access/api/devices/device-1/workspaces/workspace-1/chats/chat-1/remote-desktop/realtime/sessions',
      })
    );
    expect(requests[0].headers.get('Content-Type')).toBe('application/json');
    expect(JSON.stringify(requests)).not.toMatch(/api[_-]?token|api[_-]?secret|bearer/i);
  });

  it('discovers only the least-privilege viewer source route', async () => {
    const originalFetch = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async input => {
      urls.push(String(input));
      return new Response(
        JSON.stringify({
          publisherSessionId: 'publisher-session',
          videoTrackName: 'aglit-remote-desktop-video',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;
    const client = createPublicApiClient({
      baseUrl: 'https://app.aglit.ai',
      fetch: async () => new Response('{}', { status: 500 }),
    });
    const scope = {
      agentId: 'agent-1',
      deviceId: 'device-1',
      sessionId: 'chat-1',
      streamId: 'stream-1',
      workspaceId: 'workspace-1',
    };
    const bindings = createCloudflareRealtimeViewerBindings(
      client,
      scope,
      undefined,
      'https://app.aglit.ai'
    );

    try {
      await expect(bindings.getViewerSource(scope)).resolves.toEqual({
        publisherSessionId: 'publisher-session',
        videoTrackName: 'aglit-remote-desktop-video',
      });
      expect(urls).toEqual([
        'https://app.aglit.ai/remote-access/api/devices/device-1/workspaces/workspace-1/chats/chat-1/remote-desktop/realtime/agents/agent-1/viewer-source?streamId=stream-1',
      ]);
      expect(urls[0]).not.toContain('/orchestration');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('treats an authenticated pending publisher as retryable without an HTTP 4xx', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          status: 'pending',
          error: 'publisher_not_ready',
          message: 'The persistent publisher is starting for this stream scope.',
          retryAfterMs: 3000,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;
    const client = createPublicApiClient({
      baseUrl: 'https://app.aglit.ai/',
      fetch: async () => new Response('{}', { status: 500 }),
    });
    const scope = {
      agentId: 'agent-1',
      deviceId: 'device-1',
      sessionId: 'stream-only-workspace-1-device-1',
      streamId: 'display-1',
      workspaceId: 'workspace-1',
    };
    const bindings = createCloudflareRealtimeViewerBindings(
      client,
      scope,
      undefined,
      'https://app.aglit.ai/'
    );

    try {
      await expect(bindings.getViewerSource(scope)).rejects.toMatchObject({
        code: 'publisher_not_ready',
        retryAfterMs: 3000,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('refreshes the host CSRF cookie and replays realtime mutations once', async () => {
    const originalFetch = globalThis.fetch;
    const requests: Array<{ csrf: string | null; method?: string; url: string }> = [];
    let createAttempts = 0;
    document.cookie = 'aglit_csrf_token=stale; path=/';
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      requests.push({
        csrf: new Headers(init?.headers).get('X-AGLIT-CSRF'),
        method: init?.method,
        url,
      });
      if (url === 'https://app.aglit.ai/api/users/me') {
        document.cookie = 'aglit_csrf_token=fresh; path=/';
        return new Response(JSON.stringify({ user: { email: 'allen@aglit.ai' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      createAttempts += 1;
      if (createAttempts === 1) {
        return new Response(
          JSON.stringify({ error: 'csrf_invalid', message: 'Invalid CSRF token' }),
          {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }
      return new Response(JSON.stringify({ sessionId: 'viewer-session-repaired' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    const client = createPublicApiClient({
      baseUrl: 'https://app.aglit.ai',
      fetch: globalThis.fetch,
      resolveHeaders: () => ({
        'X-AGLIT-CSRF': document.cookie.includes('fresh') ? 'fresh' : 'stale',
      }),
    });
    const bindings = createCloudflareRealtimeViewerBindings(client, {
      agentId: 'agent-1',
      deviceId: 'device-1',
      sessionId: 'chat-1',
      streamId: 'stream-1',
      workspaceId: 'workspace-1',
    });

    try {
      await expect(
        bindings.api.createSession({ correlationId: 'corr-repair', role: 'viewer' })
      ).resolves.toEqual({ iceServers: undefined, sessionId: 'viewer-session-repaired' });
      expect(requests.map(request => [request.method, request.url, request.csrf])).toEqual([
        [
          'POST',
          'https://app.aglit.ai/remote-access/api/devices/device-1/workspaces/workspace-1/chats/chat-1/remote-desktop/realtime/sessions',
          'stale',
        ],
        ['GET', 'https://app.aglit.ai/api/users/me', null],
        [
          'POST',
          'https://app.aglit.ai/remote-access/api/devices/device-1/workspaces/workspace-1/chats/chat-1/remote-desktop/realtime/sessions',
          'fresh',
        ],
      ]);
    } finally {
      globalThis.fetch = originalFetch;
      document.cookie = 'aglit_csrf_token=; path=/; max-age=0';
    }
  });

  it('verifies a restored CSRF cookie before creating a realtime viewer', async () => {
    const originalFetch = globalThis.fetch;
    const requests: Array<{ csrf: string | null; method?: string; url: string }> = [];
    document.cookie = 'aglit_csrf_token=restored-stale; path=/';
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      requests.push({
        csrf: new Headers(init?.headers).get('X-AGLIT-CSRF'),
        method: init?.method,
        url,
      });
      if (url.endsWith('/api/users/me')) {
        document.cookie = 'aglit_csrf_token=verified-fresh; path=/';
        return new Response(JSON.stringify({ user: { email: 'allen@aglit.ai' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ sessionId: 'viewer-session-verified' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    const client = createPublicApiClient({
      baseUrl: 'https://app.aglit.ai',
      fetch: globalThis.fetch,
      resolveHeaders: () => ({
        'X-AGLIT-CSRF': document.cookie.includes('verified-fresh')
          ? 'verified-fresh'
          : 'restored-stale',
      }),
    });
    const bindings = createCloudflareRealtimeViewerBindings(
      client,
      {
        agentId: 'agent-1',
        deviceId: 'device-1',
        sessionId: 'chat-1',
        streamId: 'stream-1',
        workspaceId: 'workspace-1',
      },
      undefined,
      undefined,
      { verifyPublicAuthBeforeCreate: true }
    );

    try {
      await expect(
        bindings.api.createSession({ correlationId: 'corr-verified', role: 'viewer' })
      ).resolves.toEqual({ iceServers: undefined, sessionId: 'viewer-session-verified' });
      expect(requests.map(request => [request.method, request.url, request.csrf])).toEqual([
        ['GET', 'http://localhost/api/users/me', null],
        [
          'POST',
          'https://app.aglit.ai/remote-access/api/devices/device-1/workspaces/workspace-1/chats/chat-1/remote-desktop/realtime/sessions',
          'verified-fresh',
        ],
      ]);
    } finally {
      globalThis.fetch = originalFetch;
      document.cookie = 'aglit_csrf_token=; path=/; max-age=0';
    }
  });

  it('signals bootstrap recovery when the public host session has expired', async () => {
    const originalFetch = globalThis.fetch;
    const fetchMock: typeof fetch = async () =>
      new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    globalThis.fetch = fetchMock;
    const client = createPublicApiClient({ baseUrl: 'https://app.aglit.ai', fetch: fetchMock });
    const bindings = createCloudflareRealtimeViewerBindings(client, {
      agentId: 'agent-1',
      deviceId: 'device-1',
      sessionId: 'chat-1',
      streamId: 'stream-1',
      workspaceId: 'workspace-1',
    });
    const authRequired = jest.fn();
    window.addEventListener('remoteSessionAuthRequired', authRequired);

    try {
      await expect(
        bindings.api.createSession({ correlationId: 'corr-expired', role: 'viewer' })
      ).rejects.toMatchObject({ status: 401 });
      expect(authRequired).toHaveBeenCalledTimes(1);
      expect((authRequired.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({
        source: 'cloudflare-realtime-public-api',
        reason: 'public_session_expired',
      });
    } finally {
      window.removeEventListener('remoteSessionAuthRequired', authRequired);
      globalThis.fetch = originalFetch;
    }
  });

  it('repairs an expired public host session and replays realtime creation once', async () => {
    const originalFetch = globalThis.fetch;
    let createAttempts = 0;
    globalThis.fetch = (async input => {
      const url = String(input);
      if (url.endsWith('/api/users/me')) {
        return new Response(JSON.stringify({ user: { email: 'allen@aglit.ai' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      createAttempts += 1;
      if (createAttempts === 1) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ sessionId: 'viewer-session-repaired' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    const client = createPublicApiClient({
      baseUrl: 'https://app.aglit.ai',
      fetch: globalThis.fetch,
    });
    const bindings = createCloudflareRealtimeViewerBindings(client, {
      agentId: 'agent-1',
      deviceId: 'device-1',
      sessionId: 'chat-1',
      streamId: 'stream-1',
      workspaceId: 'workspace-1',
    });
    const authRequired = jest.fn();
    window.addEventListener('remoteSessionAuthRequired', authRequired);

    try {
      await expect(
        bindings.api.createSession({ correlationId: 'corr-expired-repaired', role: 'viewer' })
      ).resolves.toEqual({ iceServers: undefined, sessionId: 'viewer-session-repaired' });
      expect(createAttempts).toBe(2);
      expect(authRequired).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('remoteSessionAuthRequired', authRequired);
      globalThis.fetch = originalFetch;
    }
  });

  it('signals bootstrap recovery when one CSRF repair replay is still rejected', async () => {
    const originalFetch = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async input => {
      const url = String(input);
      urls.push(url);
      if (url === 'https://app.aglit.ai/api/users/me') {
        return new Response(JSON.stringify({ user: { email: 'allen@aglit.ai' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({ error: 'csrf_invalid', message: 'Invalid CSRF token' }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;
    const client = createPublicApiClient({
      baseUrl: 'https://app.aglit.ai',
      fetch: globalThis.fetch,
    });
    const bindings = createCloudflareRealtimeViewerBindings(client, {
      agentId: 'agent-1',
      deviceId: 'device-1',
      sessionId: 'chat-1',
      streamId: 'stream-1',
      workspaceId: 'workspace-1',
    });
    const authRequired = jest.fn();
    window.addEventListener('remoteSessionAuthRequired', authRequired);

    try {
      await expect(
        bindings.api.createSession({ correlationId: 'corr-still-invalid', role: 'viewer' })
      ).rejects.toMatchObject({ status: 403 });
      expect(urls.filter(url => url.endsWith('/api/users/me'))).toHaveLength(1);
      expect(urls.filter(url => url.includes('/realtime/sessions'))).toHaveLength(2);
      expect(authRequired).toHaveBeenCalledTimes(1);
      expect((authRequired.mock.calls[0]?.[0] as CustomEvent).detail.reason).toBe('csrf_invalid');
    } finally {
      window.removeEventListener('remoteSessionAuthRequired', authRequired);
      globalThis.fetch = originalFetch;
    }
  });

  it('bounds a stalled CSRF repair so later viewer attempts are not blocked forever', async () => {
    jest.useFakeTimers();
    const originalFetch = globalThis.fetch;
    const authRequired = jest.fn();
    let createAttempts = 0;
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/users/me')) {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
            { once: true }
          );
        });
      }
      createAttempts += 1;
      return new Response(
        JSON.stringify({ error: 'csrf_invalid', message: 'Invalid CSRF token' }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;
    const client = createPublicApiClient({
      baseUrl: 'https://app.aglit.ai',
      fetch: globalThis.fetch,
    });
    const bindings = createCloudflareRealtimeViewerBindings(client, {
      agentId: 'agent-1',
      deviceId: 'device-1',
      sessionId: 'chat-1',
      streamId: 'stream-1',
      workspaceId: 'workspace-1',
    });
    window.addEventListener('remoteSessionAuthRequired', authRequired);

    try {
      const create = bindings.api.createSession({ correlationId: 'corr-stalled', role: 'viewer' });
      const rejection = expect(create).rejects.toMatchObject({ status: 403 });
      await jest.advanceTimersByTimeAsync(5_000);
      await rejection;
      expect(createAttempts).toBe(1);
      expect(authRequired).toHaveBeenCalledTimes(1);
      expect((authRequired.mock.calls[0]?.[0] as CustomEvent).detail.reason).toBe('csrf_invalid');
    } finally {
      window.removeEventListener('remoteSessionAuthRequired', authRequired);
      globalThis.fetch = originalFetch;
      jest.useRealTimers();
    }
  });
});

describe('createDefaultCloudflareRealtimeViewerBindings', () => {
  it('uses the configured API host for session creation and viewer source discovery', async () => {
    const originalFetch = globalThis.fetch;
    const originalApiBaseUrl = (window as Window & { __API_BASE_URL__?: string }).__API_BASE_URL__;
    const originalRemoteRuntime = (window as Window & { __REMOTE_RUNTIME__?: unknown })
      .__REMOTE_RUNTIME__;
    const originalHref = window.location.href;
    const requests: Array<{ method?: string; url: string }> = [];

    window.history.replaceState({}, '', '/devices/device-1/workspaces/workspace-1/chats/chat-1');
    (window as Window & { __API_BASE_URL__?: string }).__API_BASE_URL__ =
      'https://dedicated-http-host.example/remote-access/api';
    (
      window as Window & {
        __REMOTE_RUNTIME__?: { apiBasePath: string; enabled: boolean; workspaceId: string };
      }
    ).__REMOTE_RUNTIME__ = {
      apiBasePath: '/remote-access/api',
      enabled: true,
      workspaceId: 'workspace-1',
    };
    globalThis.fetch = (async (input, init) => {
      requests.push({ method: init?.method, url: String(input) });
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ sessionId: 'viewer-session' }), {
          headers: { 'Content-Type': 'application/json' },
          status: 201,
        });
      }
      return new Response(
        JSON.stringify({
          publisherSessionId: 'publisher-session',
          videoTrackName: 'aglit-remote-desktop-video',
        }),
        {
          headers: { 'Content-Type': 'application/json' },
          status: 200,
        }
      );
    }) as typeof fetch;

    const scope = {
      agentId: 'agent-1',
      deviceId: 'device-1',
      sessionId: 'chat-1',
      streamId: 'stream-1',
      workspaceId: 'workspace-1',
    };
    const bindings = createDefaultCloudflareRealtimeViewerBindings(scope);

    try {
      await expect(
        bindings.api.createSession({ correlationId: 'corr-1', role: 'viewer' })
      ).resolves.toEqual({ iceServers: undefined, sessionId: 'viewer-session' });
      await expect(bindings.getViewerSource(scope)).resolves.toEqual({
        publisherSessionId: 'publisher-session',
        videoTrackName: 'aglit-remote-desktop-video',
      });
      expect(requests).toEqual([
        {
          method: 'GET',
          url: 'http://localhost/api/users/me',
        },
        {
          method: 'POST',
          url: 'http://localhost:49117/remote-access/api/devices/device-1/workspaces/workspace-1/chats/chat-1/remote-desktop/realtime/sessions',
        },
        {
          method: undefined,
          url: 'http://localhost:49117/remote-access/api/devices/device-1/workspaces/workspace-1/chats/chat-1/remote-desktop/realtime/agents/agent-1/viewer-source?streamId=stream-1',
        },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
      window.history.replaceState({}, '', originalHref);
      if (typeof originalApiBaseUrl === 'string') {
        (window as Window & { __API_BASE_URL__?: string }).__API_BASE_URL__ = originalApiBaseUrl;
      } else {
        delete (window as Window & { __API_BASE_URL__?: string }).__API_BASE_URL__;
      }
      if (originalRemoteRuntime) {
        (window as Window & { __REMOTE_RUNTIME__?: unknown }).__REMOTE_RUNTIME__ =
          originalRemoteRuntime;
      } else {
        delete (window as Window & { __REMOTE_RUNTIME__?: unknown }).__REMOTE_RUNTIME__;
      }
    }
  });
});
