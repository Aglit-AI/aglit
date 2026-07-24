import {
  createManagedDeviceCloudflareRealtimeInvoker,
  createCloudflareRealtimeSessionApi,
  type CloudflareRealtimeOrchestrationRequest,
} from './cloudflareRealtimeSessionApi';

const scope = {
  agentId: 'agent-1',
  deviceId: 'device-1',
  sessionId: 'chat-1',
  streamId: 'stream-1',
  workspaceId: 'workspace-1',
};

describe('createCloudflareRealtimeSessionApi', () => {
  it('creates the Cloudflare session before negotiation with no body fields', async () => {
    const requests: CloudflareRealtimeOrchestrationRequest[] = [];
    const api = createCloudflareRealtimeSessionApi({
      invoke: async request => {
        requests.push(request);
        return { sessionId: 'realtime-session-1' };
      },
      role: 'publisher',
      scope,
    });

    await expect(
      api.createSession({ correlationId: 'ignored', role: 'publisher' })
    ).resolves.toEqual({ sessionId: 'realtime-session-1', iceServers: undefined });
    expect(requests).toEqual([
      {
        action: 'create-session',
        agentId: 'agent-1',
        deviceId: 'device-1',
        role: 'publisher',
        sessionId: 'chat-1',
        streamId: 'stream-1',
        workspaceId: 'workspace-1',
      },
    ]);
    expect(requests[0]).not.toHaveProperty('body');
    expect(requests[0]).not.toHaveProperty('sessionDescription');
  });

  it('builds an exact managed-device signed request boundary', async () => {
    const transport = jest.fn(async () => ({ sessionId: 'publisher-session' }));
    const invoke = createManagedDeviceCloudflareRealtimeInvoker({
      identity: { deviceId: 'device-1', keyFingerprint: 'fingerprint-1' },
      transport,
    });
    await invoke({
      action: 'create-session',
      agentId: 'agent-1',
      deviceId: 'device-1',
      role: 'publisher',
      sessionId: 'chat-1',
      streamId: 'stream-1',
      workspaceId: 'workspace-1',
    });

    expect(transport).toHaveBeenCalledWith({
      body: {
        participantRole: 'publisher',
        streamId: 'stream-1',
      },
      deviceId: 'device-1',
      keyFingerprint: 'fingerprint-1',
      method: 'POST',
      path: '/remote-access/api/devices/device-1/workspaces/workspace-1/chats/chat-1/remote-desktop/realtime/sessions',
    });
  });

  it('preserves the control-session purpose across the public request boundary', async () => {
    const transport = jest.fn(async () => ({ sessionId: 'viewer-control-session' }));
    const invoke = createManagedDeviceCloudflareRealtimeInvoker({
      identity: { deviceId: 'device-1', keyFingerprint: 'fingerprint-1' },
      transport,
    });

    await invoke({
      action: 'create-session',
      agentId: 'agent-1',
      deviceId: 'device-1',
      role: 'viewer',
      sessionId: 'chat-1',
      sessionPurpose: 'control',
      streamId: 'stream-1',
      workspaceId: 'workspace-1',
    });

    expect(transport).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          participantRole: 'viewer',
          sessionPurpose: 'control',
          streamId: 'stream-1',
        },
      })
    );
  });

  it('serializes browser session descriptions before crossing Electron IPC', async () => {
    const transport = jest.fn(async () => ({
      sessionDescription: { type: 'answer' as const, sdp: 'ok' },
    }));
    const invoke = createManagedDeviceCloudflareRealtimeInvoker({
      identity: { deviceId: 'device-1', keyFingerprint: 'fingerprint-1' },
      transport,
    });
    const browserDescription = Object.create(null) as RTCSessionDescriptionInit;
    Object.defineProperties(browserDescription, {
      type: { value: 'offer', enumerable: false },
      sdp: { value: 'publisher-offer', enumerable: false },
    });

    await invoke({
      action: 'add-tracks',
      agentId: 'agent-1',
      deviceId: 'device-1',
      realtimeSessionId: 'publisher-session',
      role: 'publisher',
      sessionDescription: browserDescription,
      sessionId: 'chat-1',
      streamId: 'stream-1',
      tracks: [{ location: 'local', mid: '0', trackName: 'desktop-video' }],
      workspaceId: 'workspace-1',
    });

    expect(transport).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          sessionDescription: { type: 'offer', sdp: 'publisher-offer' },
          tracks: [{ location: 'local', mid: '0', trackName: 'desktop-video' }],
        },
      })
    );
  });

  it('rejects a managed-device signer with a different device scope', async () => {
    const invoke = createManagedDeviceCloudflareRealtimeInvoker({
      identity: { deviceId: 'other-device', keyFingerprint: 'fingerprint-1' },
      transport: jest.fn(),
    });
    await expect(
      invoke({
        action: 'create-session',
        agentId: 'agent-1',
        deviceId: 'device-1',
        role: 'publisher',
        sessionId: 'chat-1',
        streamId: 'stream-1',
        workspaceId: 'workspace-1',
      })
    ).rejects.toThrow('signer scope');
  });

  it('carries explicit scope through data-channel orchestration', async () => {
    const invoke = jest.fn(async () => ({ dataChannels: [] }));
    const api = createCloudflareRealtimeSessionApi({ invoke, role: 'viewer', scope });
    await api.addDataChannels({
      sessionId: 'viewer-session',
      dataChannels: [
        {
          dataChannelName: 'aglit-remote-desktop-cursor-v1',
          location: 'remote',
          sessionId: 'publisher-session',
          waitForAck: true,
        },
      ],
    });

    expect(invoke).toHaveBeenCalledWith({
      action: 'add-data-channels',
      agentId: 'agent-1',
      dataChannels: [
        {
          dataChannelName: 'aglit-remote-desktop-cursor-v1',
          location: 'remote',
          sessionId: 'publisher-session',
          waitForAck: true,
        },
      ],
      deviceId: 'device-1',
      realtimeSessionId: 'viewer-session',
      role: 'viewer',
      sessionId: 'chat-1',
      streamId: 'stream-1',
      workspaceId: 'workspace-1',
    });
  });
});
