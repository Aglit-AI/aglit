/** @jest-environment jsdom */

import { Response as NodeFetchResponse } from 'node-fetch';

jest.mock('@aglit-ai/public-api-client', () => {
  class PublicApiClientError extends Error {
    status = 500;
    url = '';
  }
  return {
    PublicApiClientError,
    createPublicApiClient:
      ({ baseUrl }: { baseUrl: string }) =>
      ({
        invoke: async (route: string, input: Record<string, unknown>) => {
          const path = route.replace(/:([A-Za-z]+)/g, (_match, key: string) =>
            encodeURIComponent(String(input[key]))
          );
          const response = await fetch(new URL(path, baseUrl), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
          });
          return response.json();
        },
      }),
  };
});

jest.mock('../../../config/api', () => ({
  getApiBaseUrl: () => 'https://app.aglit.ai/',
  getRemotePublicApiAuthHeaders: () => ({}),
}));

import { createDefaultCloudflareRealtimeViewerBindings } from './cloudflareRealtimePublicApi';

Object.defineProperty(globalThis, 'Response', { configurable: true, value: NodeFetchResponse });

describe('createDefaultCloudflareRealtimeViewerBindings auth startup', () => {
  it('verifies the authenticated public session before creating a viewer session', async () => {
    const originalFetch = globalThis.fetch;
    const requests: Array<{ method: string; url: string }> = [];

    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      requests.push({ method, url });
      if (url.endsWith('/api/users/me')) {
        return new Response(JSON.stringify({ user: { email: 'viewer@aglit.ai' } }), {
          headers: { 'Content-Type': 'application/json' },
          status: 200,
        });
      }
      return new Response(JSON.stringify({ sessionId: 'viewer-session' }), {
        headers: { 'Content-Type': 'application/json' },
        status: 201,
      });
    }) as typeof fetch;

    const bindings = createDefaultCloudflareRealtimeViewerBindings({
      agentId: 'agent-1',
      deviceId: 'device-1',
      sessionId: 'chat-1',
      streamId: 'stream-1',
      workspaceId: 'workspace-1',
    });

    try {
      await expect(
        bindings.api.createSession({ correlationId: 'corr-1', role: 'viewer' })
      ).resolves.toEqual({ iceServers: undefined, sessionId: 'viewer-session' });
      expect(requests).toEqual([
        { method: 'GET', url: 'http://localhost/api/users/me' },
        {
          method: 'POST',
          url: 'https://app.aglit.ai/remote-access/api/devices/device-1/workspaces/workspace-1/chats/chat-1/remote-desktop/realtime/sessions',
        },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
