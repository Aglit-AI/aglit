import { createPublicApiClient } from '@aglit-ai/public-api-client';
import { Response as NodeFetchResponse } from 'node-fetch';

import {
  createCloudflareRealtimeViewerBindings,
  createDefaultCloudflareRealtimeViewerBindings,
  createCloudflareRealtimeViewerInvoker,
  normalizeCloudflareRealtimePublicApiBaseUrl,
} from './cloudflareRealtimePublicApi';

Object.defineProperty(globalThis, 'Response', { configurable: true, value: NodeFetchResponse });

describe('normalizeCloudflareRealtimePublicApiBaseUrl', () => {
  it('uses the host origin when the configured base already contains the remote-access mount', () => {
    expect(
      normalizeCloudflareRealtimePublicApiBaseUrl(
        'https://app.aglit.ai/remote-access/api'
      )
    ).toBe('https://app.aglit.ai');
    expect(
      normalizeCloudflareRealtimePublicApiBaseUrl(
        'https://dedicated-http-host.example/remote-access/api'
      )
    ).toBe('https://dedicated-http-host.example');
  });
});

describe('createCloudflareRealtimeViewerInvoker', () => {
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
        body: { agentId: 'agent-1', participantRole: 'viewer', streamId: 'stream-1' },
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
    const bindings = createCloudflareRealtimeViewerBindings(client, scope);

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
});

describe('createDefaultCloudflareRealtimeViewerBindings', () => {
  it('uses the injected scoped API host for session creation and viewer source discovery', async () => {
    const originalFetch = globalThis.fetch;
    const originalApiBaseUrl = (window as Window & { __API_BASE_URL__?: string }).__API_BASE_URL__;
    const originalRemoteRuntime = (window as Window & { __REMOTE_RUNTIME__?: unknown })
      .__REMOTE_RUNTIME__;
    const originalHref = window.location.href;
    const requests: Array<{ method?: string; url: string }> = [];

    window.history.replaceState(
      {},
      '',
      'https://app.aglit.ai/devices/device-1/workspaces/workspace-1/chats/chat-1'
    );
    (window as Window & { __API_BASE_URL__?: string }).__API_BASE_URL__ =
      'https://dedicated-http-host.example/remote-access/api';
    (window as Window & {
      __REMOTE_RUNTIME__?: { apiBasePath: string; enabled: boolean; workspaceId: string };
    }).__REMOTE_RUNTIME__ = {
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
          method: 'POST',
          url: 'https://dedicated-http-host.example/remote-access/api/devices/device-1/workspaces/workspace-1/chats/chat-1/remote-desktop/realtime/sessions',
        },
        {
          method: undefined,
          url: 'https://dedicated-http-host.example/remote-access/api/devices/device-1/workspaces/workspace-1/chats/chat-1/remote-desktop/realtime/agents/agent-1/viewer-source?streamId=stream-1',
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
