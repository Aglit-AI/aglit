import { CloudflareRealtimePublisher } from './cloudflareRealtimePublisher';
import { type CloudflareRealtimeSessionApi } from './cloudflareRealtimeProtocol';
import { CloudflareRealtimeViewer } from './cloudflareRealtimeViewer';

type Listener = (event: any) => void;

class FakeDataChannel {
  bufferedAmount = 0;
  readyState: RTCDataChannelState = 'open';
  sent: string[] = [];
  listeners = new Map<string, Listener[]>();

  constructor(
    readonly label: string,
    readonly options?: RTCDataChannelInit
  ) {}

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, event: any = {}): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  send(payload: string): void {
    this.sent.push(payload);
  }

  close(): void {
    this.readyState = 'closed';
  }
}

class FakePeer {
  connectionState: RTCPeerConnectionState = 'new';
  iceGatheringState: RTCIceGatheringState = 'complete';
  localDescription: RTCSessionDescription | null = null;
  channels: FakeDataChannel[] = [];
  listeners = new Map<string, Listener[]>();
  senders = [{ track: { kind: 'video' }, replaceTrack: jest.fn().mockResolvedValue(undefined) }];

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  removeEventListener(): void {}

  emit(type: string, event: any = {}): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  addTransceiver(): RTCRtpTransceiver {
    return { mid: '0' } as RTCRtpTransceiver;
  }

  createDataChannel(label: string, options?: RTCDataChannelInit): RTCDataChannel {
    const channel = new FakeDataChannel(label, options);
    this.channels.push(channel);
    return channel as unknown as RTCDataChannel;
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'offer', sdp: 'offer-sdp' };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'answer', sdp: 'answer-sdp' };
  }

  async setLocalDescription(description: RTCLocalSessionDescriptionInit): Promise<void> {
    this.localDescription = description as RTCSessionDescription;
  }

  async setRemoteDescription(): Promise<void> {}

  getSenders(): RTCRtpSender[] {
    return this.senders as unknown as RTCRtpSender[];
  }

  close(): void {
    this.connectionState = 'closed';
  }
}

const makeApi = (): jest.Mocked<CloudflareRealtimeSessionApi> => {
  let sessionSequence = 0;
  let dataChannelSequence = 1;
  return {
    createSession: jest.fn(async () => ({ sessionId: `session-${++sessionSequence}` })),
    addTracks: jest.fn(async input => ({
      requiresImmediateRenegotiation: input.tracks[0]?.location === 'remote',
      sessionDescription: {
        type: input.tracks[0]?.location === 'remote' ? 'offer' : 'answer',
        sdp: 'cloudflare-sdp',
      },
      tracks: input.tracks.map(track => ({ ...track, mid: track.mid ?? '1' })),
    })),
    renegotiate: jest.fn(async () => undefined),
    establishDataChannelTransport: jest.fn(async () => ({
      requiresImmediateRenegotiation: true,
      sessionDescription: { type: 'offer', sdp: 'data-offer' },
    })),
    addDataChannels: jest.fn(async input => ({
      dataChannels: input.dataChannels.map(channel => ({
        ...channel,
        id: dataChannelSequence++,
      })),
    })),
    closeSession: jest.fn(async () => undefined),
  };
};

const makeMediaStream = (): MediaStream =>
  ({ getVideoTracks: () => [{ kind: 'video' }] }) as unknown as MediaStream;

describe('Cloudflare Realtime remote desktop client', () => {
  it('publishes one simulcast track and attaches multiple viewer input channels', async () => {
    const api = makeApi();
    const peer = new FakePeer();
    const onInput = jest.fn().mockResolvedValue(undefined);
    const publisher = new CloudflareRealtimePublisher({
      api,
      correlationId: 'publisher-device-1',
      createPeer: () => peer as unknown as RTCPeerConnection,
      onInput,
    });

    await publisher.connect(makeMediaStream());
    await publisher.attachViewerInput('viewer-1');
    await publisher.attachViewerInput('viewer-2');

    expect(api.addTracks).toHaveBeenCalledTimes(1);
    expect(api.addDataChannels).toHaveBeenCalledWith(
      expect.objectContaining({
        dataChannels: [
          {
            location: 'remote',
            sessionId: 'viewer-1',
            dataChannelName: 'aglit-remote-desktop-input-v1',
          },
        ],
      })
    );
    expect(api.addDataChannels).toHaveBeenCalledWith(
      expect.objectContaining({
        dataChannels: [
          {
            location: 'remote',
            sessionId: 'viewer-2',
            dataChannelName: 'aglit-remote-desktop-input-v1',
          },
        ],
      })
    );

    const inputChannels = peer.channels.filter(
      channel => channel.label === 'aglit-remote-desktop-input-v1'
    );
    const viewerOneChannel = inputChannels[0]!;
    const viewerTwoChannel = inputChannels[1]!;
    viewerOneChannel.emit('open');
    viewerOneChannel.emit('message', { data: JSON.stringify({ type: 'click', x: 10, y: 20 }) });
    expect(viewerOneChannel.sent).toEqual(
      expect.arrayContaining([
        'ack',
        JSON.stringify({
          type: 'inputControlReady',
          protocolVersion: 2,
          heartbeatIntervalMs: 1_000,
          heartbeatTimeoutMs: 3_000,
        }),
      ])
    );
    expect(onInput).toHaveBeenCalledWith({ type: 'click', x: 10, y: 20 }, 'viewer-1');

    viewerOneChannel.emit('message', {
      data: JSON.stringify({
        type: 'inputControlHello',
        protocolVersion: 2,
        sentAt: Date.now(),
        email: 'allen@aglit.ai',
      }),
    });
    viewerTwoChannel.emit('message', {
      data: JSON.stringify({
        type: 'inputControlHello',
        protocolVersion: 2,
        sentAt: Date.now(),
        email: 'maya@aglit.ai',
      }),
    });
    viewerTwoChannel.emit('message', { data: JSON.stringify({ type: 'click', x: 40, y: 50 }) });
    expect(onInput).not.toHaveBeenCalledWith({ type: 'click', x: 40, y: 50 }, 'viewer-2');
    expect(
      viewerTwoChannel.sent
        .map(value => {
          try {
            return JSON.parse(value);
          } catch {
            return null;
          }
        })
        .some(value => value?.type === 'inputAck' && value.status === 'not-controller')
    ).toBe(true);

    viewerTwoChannel.emit('message', {
      data: JSON.stringify({ type: 'takeControl', sentAt: Date.now(), email: 'maya@aglit.ai' }),
    });
    viewerTwoChannel.emit('message', { data: JSON.stringify({ type: 'click', x: 60, y: 70 }) });
    expect(onInput).toHaveBeenCalledWith({ type: 'click', x: 60, y: 70 }, 'viewer-2');
    expect(
      viewerOneChannel.sent
        .map(value => {
          try {
            return JSON.parse(value);
          } catch {
            return null;
          }
        })
        .some(
          value =>
            value?.type === 'inputControlState' &&
            value.hasControl === false &&
            value.ownerEmail === 'maya@aglit.ai'
        )
    ).toBe(true);
  });

  it('lets the original account move the mouse after remounting beside another employee', async () => {
    const api = makeApi();
    const peer = new FakePeer();
    const onInput = jest.fn().mockResolvedValue(undefined);
    const publisher = new CloudflareRealtimePublisher({
      api,
      correlationId: 'publisher-device-1',
      createPeer: () => peer as unknown as RTCPeerConnection,
      onInput,
    });
    await publisher.connect(makeMediaStream());
    await publisher.attachViewerInput('viewer-1');
    await publisher.attachViewerInput('viewer-2');
    const inputChannels = peer.channels.filter(
      channel => channel.label === 'aglit-remote-desktop-input-v1'
    );
    const ownerChannel = inputChannels[0]!;
    const otherChannel = inputChannels[1]!;
    ownerChannel.emit('open');
    otherChannel.emit('open');
    ownerChannel.emit('message', {
      data: JSON.stringify({
        type: 'inputControlHello',
        protocolVersion: 2,
        sentAt: Date.now(),
        email: 'allen@aglit.ai',
      }),
    });
    otherChannel.emit('message', {
      data: JSON.stringify({
        type: 'inputControlHello',
        protocolVersion: 2,
        sentAt: Date.now(),
        email: 'maya@aglit.ai',
      }),
    });

    ownerChannel.readyState = 'closed';
    ownerChannel.emit('close');
    await publisher.attachViewerInput('viewer-1-reconnect');
    const reconnectChannel = peer.channels
      .filter(channel => channel.label === 'aglit-remote-desktop-input-v1')
      .at(-1)!;
    reconnectChannel.emit('open');
    reconnectChannel.emit('message', {
      data: JSON.stringify({
        type: 'inputControlHello',
        protocolVersion: 2,
        sentAt: Date.now(),
        email: 'allen@aglit.ai',
      }),
    });
    reconnectChannel.emit('message', { data: JSON.stringify({ type: 'move', x: 8, y: 9 }) });
    otherChannel.emit('message', { data: JSON.stringify({ type: 'move', x: 3, y: 4 }) });
    await Promise.resolve();
    await Promise.resolve();

    expect(onInput).toHaveBeenCalledWith({ type: 'move', x: 8, y: 9 }, 'viewer-1-reconnect');
    expect(onInput).not.toHaveBeenCalledWith({ type: 'move', x: 3, y: 4 }, 'viewer-2');
  });

  it('answers control heartbeats and drops stale input before dispatch', async () => {
    const api = makeApi();
    const peer = new FakePeer();
    const onInput = jest.fn().mockResolvedValue(undefined);
    const publisher = new CloudflareRealtimePublisher({
      api,
      correlationId: 'publisher-device-1',
      createPeer: () => peer as unknown as RTCPeerConnection,
      onInput,
    });
    await publisher.connect(makeMediaStream());
    await publisher.attachViewerInput('viewer-stale');
    const channel = peer.channels
      .filter(item => item.label === 'aglit-remote-desktop-input-v1')
      .at(-1)!;

    channel.emit('message', {
      data: JSON.stringify({ type: 'inputPing', nonce: 'heartbeat-1', sentAt: Date.now() }),
    });
    channel.emit('message', {
      data: JSON.stringify({
        type: 'click',
        seq: 9,
        inputDebugId: 'stale-click-9',
        sentAt: Date.now() - 75_000,
        x: 10,
        y: 20,
      }),
    });
    await Promise.resolve();

    const messages = channel.sent.filter(value => value !== 'ack').map(value => JSON.parse(value));
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'inputPong', nonce: 'heartbeat-1' }),
        expect.objectContaining({
          type: 'inputAck',
          status: 'dropped-stale',
          inputDebugId: 'stale-click-9',
          seq: 9,
        }),
      ])
    );
    expect(onInput).not.toHaveBeenCalled();
  });

  it('relays a late hover move instead of dropping it as stale', async () => {
    const api = makeApi();
    const peer = new FakePeer();
    const onInput = jest.fn().mockResolvedValue(undefined);
    const publisher = new CloudflareRealtimePublisher({
      api,
      correlationId: 'publisher-device-1',
      createPeer: () => peer as unknown as RTCPeerConnection,
      onInput,
    });
    await publisher.connect(makeMediaStream());
    await publisher.attachViewerInput('viewer-late-move');
    const channel = peer.channels
      .filter(item => item.label === 'aglit-remote-desktop-input-v1')
      .at(-1)!;

    channel.emit('message', {
      data: JSON.stringify({
        type: 'move',
        seq: 11,
        inputDebugId: 'late-move-11',
        sentAt: Date.now() - 5_000,
        x: 40,
        y: 80,
      }),
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(onInput).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'move',
        seq: 11,
        inputDebugId: 'late-move-11',
      }),
      'viewer-late-move'
    );
    const messages = channel.sent.filter(value => value !== 'ack').map(value => JSON.parse(value));
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'inputAck',
          status: 'accepted',
          inputDebugId: 'late-move-11',
          seq: 11,
        }),
      ])
    );
  });

  it('coalesces in-flight hover moves to the latest sample', async () => {
    const api = makeApi();
    const peer = new FakePeer();
    let releaseFirst: (() => void) | null = null;
    const firstGate = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    const onInput = jest.fn().mockImplementation((packet: { seq?: number }) => {
      if (packet.seq === 1) {
        return firstGate;
      }
      return Promise.resolve();
    });
    const publisher = new CloudflareRealtimePublisher({
      api,
      correlationId: 'publisher-device-1',
      createPeer: () => peer as unknown as RTCPeerConnection,
      onInput,
    });
    await publisher.connect(makeMediaStream());
    await publisher.attachViewerInput('viewer-coalesce-move');
    const channel = peer.channels
      .filter(item => item.label === 'aglit-remote-desktop-input-v1')
      .at(-1)!;

    channel.emit('message', {
      data: JSON.stringify({ type: 'move', seq: 1, x: 10, y: 10 }),
    });
    await Promise.resolve();
    channel.emit('message', {
      data: JSON.stringify({ type: 'move', seq: 2, x: 20, y: 20 }),
    });
    channel.emit('message', {
      data: JSON.stringify({ type: 'move', seq: 3, x: 30, y: 30 }),
    });
    await Promise.resolve();

    expect(onInput).toHaveBeenCalledTimes(1);
    expect(onInput).toHaveBeenCalledWith(
      expect.objectContaining({ seq: 1 }),
      'viewer-coalesce-move'
    );

    releaseFirst?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(onInput).toHaveBeenCalledTimes(2);
    expect(onInput).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ seq: 3, x: 30, y: 30 }),
      'viewer-coalesce-move'
    );
  });

  it('keeps media independent while the Cloudflare control plane connects', async () => {
    const api = makeApi();
    const peer = new FakePeer();
    const viewer = new CloudflareRealtimeViewer({
      api,
      correlationId: 'viewer-device-1',
      createPeer: () => peer as unknown as RTCPeerConnection,
      getSource: async () => ({
        publisherSessionId: 'publisher-1',
        videoTrackName: 'desktop-video',
      }),
    });

    await viewer.connect();
    for (
      let attempt = 0;
      attempt < 10 && viewer.inputTransport.readyState !== 'open';
      attempt += 1
    ) {
      await Promise.resolve();
    }

    expect(api.addTracks).toHaveBeenCalledTimes(1);
    expect(api.establishDataChannelTransport).toHaveBeenCalledWith({ sessionId: 'session-2' });
    expect(api.addDataChannels).toHaveBeenCalledTimes(1);
    expect(viewer.inputTransport.readyState).toBe('open');
  });

  it('refreshes a stale publisher source with a fresh viewer session', async () => {
    jest.useFakeTimers();
    try {
      const api = makeApi();
      const peers: FakePeer[] = [];
      api.addTracks.mockResolvedValueOnce({
        requiresImmediateRenegotiation: true,
        sessionDescription: { type: 'offer', sdp: 'cloudflare-sdp' },
        tracks: [
          {
            location: 'remote',
            trackName: 'desktop-video',
            errorCode: 'not_found_track_error',
            errorDescription: 'Track not found on remote peer',
          },
        ],
      });
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer-device-1',
        createPeer: () => {
          const peer = new FakePeer();
          peers.push(peer);
          return peer as unknown as RTCPeerConnection;
        },
        getSource: async () => ({
          publisherSessionId: 'publisher-1',
          videoTrackName: 'desktop-video',
        }),
      });

      const connecting = viewer.connect();
      await jest.advanceTimersByTimeAsync(250);
      await connecting;

      expect(api.closeSession).toHaveBeenCalledWith('session-1');
      expect(api.createSession).toHaveBeenCalledTimes(3);
      expect(api.addTracks).toHaveBeenCalledTimes(2);
      expect(peers[0]?.connectionState).toBe('closed');
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects after bounded retries when every publisher source is stale', async () => {
    jest.useFakeTimers();
    try {
      const api = makeApi();
      api.addTracks.mockResolvedValue({
        requiresImmediateRenegotiation: true,
        sessionDescription: { type: 'offer', sdp: 'cloudflare-sdp' },
        tracks: [
          {
            location: 'remote',
            trackName: 'desktop-video',
            errorCode: 'not_found_track_error',
            errorDescription: 'Track not found on remote peer',
          },
        ],
      });
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer-device-1',
        createPeer: () => new FakePeer() as unknown as RTCPeerConnection,
        getSource: async () => ({
          publisherSessionId: 'publisher-1',
          videoTrackName: 'desktop-video',
        }),
      });

      const connecting = viewer.connect();
      const rejection = expect(connecting).rejects.toThrow('Track not found on remote peer');
      await jest.advanceTimersByTimeAsync(5_500);
      await rejection;
      expect(api.createSession).toHaveBeenCalledTimes(5);
      expect(api.closeSession).toHaveBeenCalledTimes(5);
    } finally {
      jest.useRealTimers();
    }
  });

  it('resolves the publisher source while creating the viewer session', async () => {
    const api = makeApi();
    const peer = new FakePeer();
    const calls: string[] = [];
    let releaseCreate: (() => void) | null = null;
    const createSession = api.createSession;
    createSession.mockImplementation(async request => {
      calls.push(`create-start:${request.role}`);
      await new Promise<void>(resolve => {
        releaseCreate = resolve;
      });
      calls.push(`create-done:${request.role}`);
      return { sessionId: 'viewer-session' };
    });
    const viewer = new CloudflareRealtimeViewer({
      api,
      correlationId: 'viewer-device-1',
      createPeer: () => peer as unknown as RTCPeerConnection,
      getSource: async () => {
        calls.push('source');
        return {
          publisherSessionId: 'publisher-1',
          videoTrackName: 'desktop-video',
        };
      },
    });

    const connecting = viewer.connect();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual(['source', 'create-start:viewer']);
    releaseCreate?.();
    await connecting;
    expect(calls).toEqual(['source', 'create-start:viewer', 'create-done:viewer']);
  });

  it('creates a fresh viewer session after a failed peer connection', async () => {
    jest.useFakeTimers();
    try {
      const api = makeApi();
      const peers: FakePeer[] = [];
      const states: string[] = [];
      const diagnostics: Array<{ reason: string; connectionState: string | null }> = [];
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer-device-1',
        createPeer: () => {
          const peer = new FakePeer();
          peers.push(peer);
          return peer as unknown as RTCPeerConnection;
        },
        getSource: async () => ({
          publisherSessionId: 'publisher-1',
          videoTrackName: 'desktop-video',
        }),
        onDisconnectDiagnostic: diagnostic => diagnostics.push(diagnostic),
        onStateChange: state => states.push(state),
      });
      await viewer.connect();
      peers[0].connectionState = 'failed';
      peers[0].emit('connectionstatechange');
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      await Promise.resolve();

      expect(api.createSession).toHaveBeenCalledTimes(3);
      expect(states).toContain('reconnecting');
      expect(diagnostics).toContainEqual(
        expect.objectContaining({
          reason: 'peer-connection-failed',
          connectionState: 'failed',
        })
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('republishes through a fresh SFU session after publisher failure', async () => {
    jest.useFakeTimers();
    try {
      const api = makeApi();
      const peers: FakePeer[] = [];
      const onPublished = jest.fn();
      const diagnostics: Array<{ reason: string; connectionState: string | null }> = [];
      const publisher = new CloudflareRealtimePublisher({
        api,
        correlationId: 'publisher-device-1',
        createPeer: () => {
          const peer = new FakePeer();
          peers.push(peer);
          return peer as unknown as RTCPeerConnection;
        },
        onInput: jest.fn().mockResolvedValue(undefined),
        onDisconnectDiagnostic: diagnostic => diagnostics.push(diagnostic),
        onPublished,
      });
      await publisher.connect(makeMediaStream());
      peers[0].connectionState = 'failed';
      peers[0].emit('connectionstatechange');
      jest.runOnlyPendingTimers();
      for (let index = 0; index < 20; index += 1) {
        await Promise.resolve();
      }

      expect(api.createSession).toHaveBeenCalledTimes(3);
      expect(onPublished).toHaveBeenCalledTimes(2);
      expect(diagnostics).toContainEqual(
        expect.objectContaining({
          reason: 'peer-connection-failed',
          connectionState: 'failed',
        })
      );
    } finally {
      jest.useRealTimers();
    }
  });
});
