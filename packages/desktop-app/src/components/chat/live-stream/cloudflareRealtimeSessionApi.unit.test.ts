import { createCloudflareRealtimeSessionApi } from './cloudflareRealtimeSessionApi';

describe('Cloudflare Realtime session cleanup', () => {
  it('closes the exact scoped realtime session', async () => {
    const invoke = jest.fn(async () => ({}));
    const api = createCloudflareRealtimeSessionApi({
      invoke,
      role: 'viewer',
      scope: {
        agentId: 'agent-1',
        deviceId: 'device-1',
        sessionId: 'chat-1',
        streamId: 'stream-1',
        workspaceId: 'workspace-1',
      },
    });

    await api.closeSession?.('viewer-session');

    expect(invoke).toHaveBeenCalledWith({
      action: 'close-session',
      agentId: 'agent-1',
      deviceId: 'device-1',
      realtimeSessionId: 'viewer-session',
      role: 'viewer',
      sessionId: 'chat-1',
      streamId: 'stream-1',
      workspaceId: 'workspace-1',
    });
  });
});
