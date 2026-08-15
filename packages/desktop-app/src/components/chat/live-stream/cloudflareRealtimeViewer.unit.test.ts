import { CloudflareRealtimeViewer } from './cloudflareRealtimeViewer';

class TestDataChannel {
  bufferedAmount = 0;
  readyState: RTCDataChannelState = 'open';
  close = jest.fn(() => {
    this.readyState = 'closed';
  });
  send = jest.fn();
  private readonly listeners = new Map<string, Array<(event: any) => void>>();
  addEventListener = jest.fn((type: string, listener: (event: any) => void) => {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  });
  emit(type: string, event: any = {}): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

const makePeer = () => {
  const channels: Array<{ label: string; channel: TestDataChannel }> = [];
  return {
    channels,
    connectionState: 'new' as RTCPeerConnectionState,
    iceGatheringState: 'complete' as RTCIceGatheringState,
    localDescription: null as RTCSessionDescription | null,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    createDataChannel: jest.fn((label: string) => {
      const channel = new TestDataChannel();
      channels.push({ label, channel });
      return channel;
    }),
    createOffer: jest.fn(async () => ({ type: 'offer' as const, sdp: 'offer' })),
    createAnswer: jest.fn(async () => ({ type: 'answer' as const, sdp: 'answer' })),
    setLocalDescription: jest.fn(async function (description: RTCSessionDescriptionInit) {
      this.localDescription = description as RTCSessionDescription;
    }),
    setRemoteDescription: jest.fn(async () => undefined),
    close: jest.fn(),
  };
};

const getPeerListener = (peer: ReturnType<typeof makePeer>, type: string) =>
  peer.addEventListener.mock.calls.find(([eventType]) => eventType === type)?.[1] as
    | ((event: any) => void)
    | undefined;

const getInputChannel = (peer: ReturnType<typeof makePeer>) =>
  peer.channels.find(item => item.label === 'aglit-remote-desktop-input-v1')?.channel;

describe('CloudflareRealtimeViewer control plane', () => {
  it('does not reconnect when replacing its own media peer ends the old track', async () => {
    jest.useFakeTimers();
    try {
      const firstMediaPeer = makePeer();
      const controlPeer = makePeer();
      const replacementMediaPeer = makePeer();
      const api = {
        createSession: jest
          .fn()
          .mockResolvedValueOnce({ sessionId: 'viewer-media-1' })
          .mockResolvedValueOnce({ sessionId: 'viewer-control-1' })
          .mockResolvedValueOnce({ sessionId: 'viewer-media-2' }),
        addTracks: jest.fn(async () => ({
          requiresImmediateRenegotiation: true,
          sessionDescription: { type: 'offer' as const, sdp: 'video-offer' },
          tracks: [{ location: 'remote' as const, trackName: 'desktop-video' }],
        })),
        renegotiate: jest.fn(async () => ({})),
        establishDataChannelTransport: jest.fn(async () => ({
          dataChannel: {
            dataChannelName: 'aglit-remote-desktop-input-v1',
            id: 7,
            location: 'local' as const,
          },
          requiresImmediateRenegotiation: true,
          sessionDescription: { type: 'offer' as const, sdp: 'control-offer' },
        })),
        addDataChannels: jest.fn(async () => ({
          dataChannels: [
            {
              dataChannelName: 'aglit-remote-desktop-input-v1',
              id: 7,
              location: 'local' as const,
            },
          ],
        })),
        closeSession: jest.fn(async () => undefined),
      };
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:peer-replacement',
        createPeer: jest
          .fn()
          .mockReturnValueOnce(firstMediaPeer as unknown as RTCPeerConnection)
          .mockReturnValueOnce(controlPeer as unknown as RTCPeerConnection)
          .mockReturnValueOnce(replacementMediaPeer as unknown as RTCPeerConnection),
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });

      await viewer.connect();
      for (
        let attempt = 0;
        attempt < 30 && !getInputChannel(controlPeer)?.send.mock.calls.length;
        attempt += 1
      ) {
        await Promise.resolve();
      }
      const track = new EventTarget();
      getPeerListener(
        firstMediaPeer,
        'track'
      )?.({
        track,
        streams: [{ getTracks: () => [] }],
      });
      (firstMediaPeer as any).connectionState = 'failed';
      getPeerListener(firstMediaPeer, 'connectionstatechange')?.({});
      await jest.advanceTimersByTimeAsync(0);
      track.dispatchEvent(new Event('ended'));
      await jest.advanceTimersByTimeAsync(1);

      expect(api.createSession).toHaveBeenCalledTimes(3);
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('negotiates input on a peer that is isolated from the video peer', async () => {
    const mediaPeer = makePeer();
    const controlPeer = makePeer();
    const api = {
      createSession: jest
        .fn()
        .mockResolvedValueOnce({ sessionId: 'viewer-media' })
        .mockResolvedValueOnce({ sessionId: 'viewer-control' }),
      addTracks: jest.fn(async () => ({
        requiresImmediateRenegotiation: true,
        sessionDescription: { type: 'offer' as const, sdp: 'video-offer' },
        tracks: [{ location: 'remote' as const, trackName: 'desktop-video' }],
      })),
      renegotiate: jest.fn(async () => ({})),
      establishDataChannelTransport: jest.fn(async () => ({
        dataChannel: {
          dataChannelName: 'aglit-remote-desktop-input-v1',
          id: 7,
          location: 'local' as const,
        },
        requiresImmediateRenegotiation: true,
        sessionDescription: { type: 'offer' as const, sdp: 'control-offer' },
      })),
      addDataChannels: jest.fn(async () => ({
        dataChannels: [
          {
            dataChannelName: 'aglit-remote-desktop-input-v1',
            id: 7,
            location: 'local' as const,
          },
        ],
      })),
      closeSession: jest.fn(async () => undefined),
    };
    const viewer = new CloudflareRealtimeViewer({
      api,
      correlationId: 'viewer:test',
      createPeer: jest
        .fn()
        .mockReturnValueOnce(mediaPeer as unknown as RTCPeerConnection)
        .mockReturnValueOnce(controlPeer as unknown as RTCPeerConnection),
      getSource: async () => ({
        publisherSessionId: 'publisher-media',
        videoTrackName: 'desktop-video',
      }),
    });

    await viewer.connect();
    for (
      let attempt = 0;
      attempt < 30 && !getInputChannel(controlPeer)?.send.mock.calls.length;
      attempt += 1
    ) {
      await Promise.resolve();
    }
    getInputChannel(controlPeer)?.emit('message', {
      data: JSON.stringify({
        type: 'inputControlReady',
        protocolVersion: 2,
        heartbeatIntervalMs: 1_000,
        heartbeatTimeoutMs: 3_000,
      }),
    });
    expect(viewer.inputTransport.readyState).toBe('open');
    expect(getInputChannel(controlPeer)?.send).toHaveBeenCalledWith(
      expect.stringContaining('"type":"inputControlHello"')
    );
    expect(getInputChannel(controlPeer)?.send).toHaveBeenCalledWith(
      expect.stringContaining('"type":"inputPing"')
    );
    await viewer.close();

    expect(mediaPeer.createDataChannel).not.toHaveBeenCalled();
    expect(controlPeer.channels.map(item => item.label)).toEqual([
      'server-events',
      'aglit-remote-desktop-input-v1',
    ]);
    expect(api.establishDataChannelTransport).toHaveBeenCalledWith({
      sessionId: 'viewer-control',
      sessionDescription: { type: 'offer', sdp: 'offer' },
    });
    expect(controlPeer.createOffer).toHaveBeenCalledTimes(2);
    expect(controlPeer.createAnswer).toHaveBeenCalledTimes(1);
    expect(api.establishDataChannelTransport).toHaveBeenCalledTimes(1);
    expect(api.establishDataChannelTransport.mock.invocationCallOrder[0]).toBeLessThan(
      api.addDataChannels.mock.invocationCallOrder[0]!
    );
    expect(api.addDataChannels.mock.invocationCallOrder[0]).toBeLessThan(
      api.renegotiate.mock.invocationCallOrder.at(-1)!
    );
    expect(api.renegotiate).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'viewer-control' })
    );
    expect(api.closeSession).toHaveBeenCalledWith('viewer-media');
    expect(api.closeSession).toHaveBeenCalledWith('viewer-control');
  });

  it('rebuilds only the control peer when reliable input acknowledgements stop', async () => {
    jest.useFakeTimers();
    try {
      const mediaPeer = makePeer();
      const firstControlPeer = makePeer();
      const replacementControlPeer = makePeer();
      let sessionSequence = 0;
      const api = {
        createSession: jest.fn(async () => ({
          sessionId: ['viewer-media', 'viewer-control-1', 'viewer-control-2'][sessionSequence++],
        })),
        addTracks: jest.fn(async () => ({
          requiresImmediateRenegotiation: true,
          sessionDescription: { type: 'offer' as const, sdp: 'video-offer' },
          tracks: [{ location: 'remote' as const, trackName: 'desktop-video' }],
        })),
        renegotiate: jest.fn(async () => ({})),
        establishDataChannelTransport: jest.fn(async () => ({
          dataChannel: {
            dataChannelName: 'aglit-remote-desktop-input-v1',
            id: 7,
            location: 'local' as const,
          },
          requiresImmediateRenegotiation: true,
          sessionDescription: { type: 'offer' as const, sdp: 'control-offer' },
        })),
        addDataChannels: jest.fn(async () => ({
          dataChannels: [
            {
              dataChannelName: 'aglit-remote-desktop-input-v1',
              id: 7,
              location: 'local' as const,
            },
          ],
        })),
        closeSession: jest.fn(async () => undefined),
      };
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:heartbeat-recovery',
        createPeer: jest
          .fn()
          .mockReturnValueOnce(mediaPeer as unknown as RTCPeerConnection)
          .mockReturnValueOnce(firstControlPeer as unknown as RTCPeerConnection)
          .mockReturnValueOnce(replacementControlPeer as unknown as RTCPeerConnection),
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });

      await viewer.connect();
      for (
        let attempt = 0;
        attempt < 30 && !getInputChannel(firstControlPeer)?.send.mock.calls.length;
        attempt += 1
      ) {
        await Promise.resolve();
      }
      const firstChannel = getInputChannel(firstControlPeer)!;
      const controlHelloCount = () =>
        firstChannel.send.mock.calls.filter(([value]) => {
          try {
            return JSON.parse(String(value)).type === 'inputControlHello';
          } catch {
            return false;
          }
        }).length;
      expect(controlHelloCount()).toBe(1);
      await jest.advanceTimersByTimeAsync(2_000);
      expect(controlHelloCount()).toBe(3);
      getInputChannel(firstControlPeer)?.emit('message', {
        data: JSON.stringify({
          type: 'inputControlReady',
          protocolVersion: 2,
          heartbeatIntervalMs: 1_000,
          heartbeatTimeoutMs: 3_000,
        }),
      });
      expect(getInputChannel(firstControlPeer)?.send).toHaveBeenCalledWith(
        expect.stringContaining('"type":"inputPing"')
      );
      const helloCountAfterReady = controlHelloCount();
      await jest.advanceTimersByTimeAsync(1_000);
      expect(controlHelloCount()).toBe(helloCountAfterReady);
      const answerLatestHeartbeat = () => {
        const payloads = firstChannel.send.mock.calls
          .map(([value]) => {
            try {
              return JSON.parse(String(value));
            } catch {
              return null;
            }
          })
          .filter(value => value?.type === 'inputPing');
        const heartbeat = payloads.at(-1);
        if (heartbeat) {
          firstChannel.emit('message', {
            data: JSON.stringify({
              type: 'inputPong',
              nonce: heartbeat.nonce,
              sentAt: heartbeat.sentAt,
              hostReceivedAt: Date.now(),
            }),
          });
        }
      };
      answerLatestHeartbeat();
      viewer.inputTransport.send(
        JSON.stringify({ type: 'click', inputDebugId: 'missing-ack-click', seq: 1 })
      );

      await jest.advanceTimersByTimeAsync(1_000);
      answerLatestHeartbeat();
      await jest.advanceTimersByTimeAsync(1_000);
      answerLatestHeartbeat();
      await jest.advanceTimersByTimeAsync(1_000);
      for (
        let attempt = 0;
        attempt < 30 && !getInputChannel(replacementControlPeer)?.send.mock.calls.length;
        attempt += 1
      ) {
        await Promise.resolve();
      }
      getInputChannel(replacementControlPeer)?.emit('message', {
        data: JSON.stringify({
          type: 'inputControlReady',
          protocolVersion: 2,
          heartbeatIntervalMs: 1_000,
          heartbeatTimeoutMs: 3_000,
        }),
      });

      expect(api.closeSession).toHaveBeenCalledWith('viewer-control-1');
      expect(firstControlPeer.close).toHaveBeenCalled();
      expect(replacementControlPeer.channels).toHaveLength(2);
      expect(mediaPeer.close).not.toHaveBeenCalled();
      expect(viewer.inputTransport.readyState).toBe('open');
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });
});
