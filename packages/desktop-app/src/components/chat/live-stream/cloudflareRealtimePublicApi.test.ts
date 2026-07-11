import { createPublicApiClient } from '@aglit-ai/public-api-client';
import { Response as NodeFetchResponse } from 'node-fetch';

import {
  createCloudflareRealtimeViewerBindings,
  createCloudflareRealtimeViewerInvoker,
} from './cloudflareRealtimePublicApi';

Object.defineProperty(globalThis, 'Response', { configurable: true, value: NodeFetchResponse });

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
      workspaceId: 'workspace-1',
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual(
      expect.objectContaining({
        body: { agentId: 'agent-1', participantRole: 'viewer' },
        method: 'POST',
        url: 'https://app.aglit.ai/remote-access/api/devices/device-1/workspaces/workspace-1/chats/chat-1/remote-desktop/realtime/sessions',
      })
    );
    expect(requests[0].headers.get('Content-Type')).toBe('application/json');
    expect(JSON.stringify(requests)).not.toMatch(/api[_-]?token|api[_-]?secret|bearer/i);
  });

  it('discovers only the least-privilege viewer source route', async () => {
    const urls: string[] = [];
    const client = createPublicApiClient({
      baseUrl: 'https://app.aglit.ai',
      fetch: async input => {
        urls.push(String(input));
        return new Response(
          JSON.stringify({
            publisherSessionId: 'publisher-session',
            videoTrackName: 'aglit-remote-desktop-video',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    });
    const scope = {
      agentId: 'agent-1',
      deviceId: 'device-1',
      sessionId: 'chat-1',
      streamId: 'stream-1',
      workspaceId: 'workspace-1',
    };
    const bindings = createCloudflareRealtimeViewerBindings(client, scope);

    await expect(bindings.getViewerSource(scope)).resolves.toEqual({
      publisherSessionId: 'publisher-session',
      videoTrackName: 'aglit-remote-desktop-video',
    });
    expect(urls).toEqual([
      'https://app.aglit.ai/remote-access/api/devices/device-1/workspaces/workspace-1/chats/chat-1/remote-desktop/realtime/agents/agent-1/viewer-source',
    ]);
    expect(urls[0]).not.toContain('/orchestration');
  });
});
