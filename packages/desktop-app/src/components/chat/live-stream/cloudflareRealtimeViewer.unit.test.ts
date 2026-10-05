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

const makePeer = (options?: { inputReadyState?: RTCDataChannelState }) => {
  const channels: Array<{ label: string; channel: TestDataChannel }> = [];
  return {
    channels,
    connectionState: 'connected' as RTCPeerConnectionState,
    iceGatheringState: 'complete' as RTCIceGatheringState,
    localDescription: null as RTCSessionDescription | null,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    createDataChannel: jest.fn((label: string) => {
      const channel = new TestDataChannel();
      if (label === 'aglit-remote-desktop-input-v1' && options?.inputReadyState) {
        channel.readyState = options.inputReadyState;
      }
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
const settleInputSetup = async () => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
};
const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');

describe('CloudflareRealtimeViewer control plane', () => {
  beforeAll(() => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: globalThis,
    });
  });

  afterAll(() => {
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  });

  it('reconnects when the shared input channel closes', async () => {
    jest.useFakeTimers();
    try {
      const firstPeer = makePeer();
      const api = createViewerSessionApi();
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:closed-control',
        createPeer: jest
          .fn()
          .mockReturnValueOnce(firstPeer)
          .mockImplementation(() => makePeer()),
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });
      await viewer.connect();
      await settleInputSetup();
      const channel = getInputChannel(firstPeer)!;
      channel.close();
      channel.emit('close');
      await jest.advanceTimersByTimeAsync(1);
      expect(api.createSession).toHaveBeenCalledTimes(2);
      expect(firstPeer.close).toHaveBeenCalledTimes(1);
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('replaces a silent publisher only after discovering a new publisher identity', async () => {
    jest.useFakeTimers({ now: 1_700_000_000_000 });
    try {
      const firstPeer = makePeer();
      const api = createViewerSessionApi();
      let publisherSessionId = 'publisher-media';
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:publisher-replaced',
        createPeer: jest
          .fn()
          .mockReturnValueOnce(firstPeer)
          .mockImplementation(() => makePeer()),
        getSource: async () => ({ publisherSessionId, videoTrackName: 'desktop-video' }),
      });
      await viewer.connect();
      await settleInputSetup();
      getInputChannel(firstPeer)!.emit('message', {
        data: JSON.stringify({ type: 'inputControlReady', protocolVersion: 2 }),
      });
      await jest.advanceTimersByTimeAsync(7_000);
      expect(api.createSession).toHaveBeenCalledTimes(1);
      publisherSessionId = 'replacement-publisher';
      await jest.advanceTimersByTimeAsync(12_000);
      expect(api.createSession).toHaveBeenCalledTimes(2);
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('observes source discovery when viewer-session creation fails first', async () => {
    jest.useFakeTimers();
    try {
      const api = {
        createSession: jest.fn(async () => {
          throw new Error('viewer session unavailable');
        }),
        addTracks: jest.fn(),
        renegotiate: jest.fn(),
        establishDataChannelTransport: jest.fn(),
        addDataChannels: jest.fn(),
        closeSession: jest.fn(async () => undefined),
      };
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:session-fails-before-source',
        getSource: jest.fn(async () => {
          throw new Error('publisher source unavailable');
        }),
      });

      await expect(viewer.connect()).rejects.toThrow('viewer session unavailable');
      await viewer.close();
      await jest.advanceTimersByTimeAsync(150);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not recreate five viewer sessions when publisher discovery is unavailable', async () => {
    const api = createViewerSessionApi();
    const viewer = new CloudflareRealtimeViewer({
      api, correlationId: 'viewer:publisher-not-ready',
      createPeer: () => makePeer() as unknown as RTCPeerConnection,
      getSource: async () => { throw Object.assign(new Error('Publisher is still starting'), {
        code: 'publisher_not_ready',
      }); },
    });
    try {
      await expect(viewer.connect()).rejects.toMatchObject({ code: 'publisher_not_ready' });
      expect(api.createSession).toHaveBeenCalledTimes(1);
      expect(api.closeSession).toHaveBeenCalledTimes(1);
    } finally { await viewer.close(); }
  });

  it('recovers a retryable public API track-source miss without abandoning startup', async () => {
    jest.useFakeTimers();
    const api = createViewerSessionApi();
    const success = {
      requiresImmediateRenegotiation: true,
      sessionDescription: { type: 'offer' as const, sdp: 'video-offer' },
      tracks: [{ location: 'remote' as const, trackName: 'desktop-video' }],
    };
    api.addTracks
      .mockRejectedValueOnce(
        Object.assign(
          new Error('Remote track source is not visible yet. Discover the source again.'),
          {
            status: 409,
            payload: { error: 'source_track_not_ready', retryable: true },
          }
        )
      )
      .mockResolvedValue(success);
    const getSource = jest.fn(async () => ({
      publisherSessionId: 'publisher-media',
      videoTrackName: 'desktop-video',
    }));
    const viewer = new CloudflareRealtimeViewer({
      api,
      correlationId: 'viewer:retryable-public-source',
      createPeer: () => makePeer() as unknown as RTCPeerConnection,
      getSource,
    });
    try {
      const connection = viewer.connect();
      await jest.advanceTimersByTimeAsync(1_500);
      await expect(connection).resolves.toBeUndefined();
      expect(api.createSession).toHaveBeenCalledTimes(2);
      expect(getSource).toHaveBeenCalledTimes(2);
    } finally {
      await viewer.close();
      jest.useRealTimers();
    }
  });

  it('keeps decoded video when input never becomes protocol-ready', async () => {
    jest.useFakeTimers();
    try {
      const firstPeer = makePeer();
      const replacementPeer = makePeer();
      const api = {
        createSession: jest
          .fn()
          .mockResolvedValueOnce({ sessionId: 'viewer-1' })
          .mockResolvedValueOnce({ sessionId: 'viewer-2' }),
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
        correlationId: 'viewer:control-ready-timeout',
        createPeer: jest
          .fn()
          .mockReturnValueOnce(firstPeer as unknown as RTCPeerConnection)
          .mockReturnValueOnce(replacementPeer as unknown as RTCPeerConnection),
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });

      await viewer.connect();
      await settleInputSetup();
      expect(getInputChannel(firstPeer)).toBeDefined();

      await jest.advanceTimersByTimeAsync(4_999);
      expect(api.createSession).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(1);
      await jest.advanceTimersByTimeAsync(5_000);
      for (let attempt = 0; attempt < 30 && api.createSession.mock.calls.length < 2; attempt += 1) {
        await Promise.resolve();
      }

      expect(api.createSession).toHaveBeenCalledTimes(1);
      expect(firstPeer.close).not.toHaveBeenCalled();
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('subscribes to video when the publisher input channel is still propagating', async () => {
    const peer = makePeer();
    const api = {
      createSession: jest.fn(async () => ({ sessionId: 'viewer-propagating-input' })),
      addTracks: jest.fn(async () => ({
        requiresImmediateRenegotiation: true,
        sessionDescription: { type: 'offer' as const, sdp: 'video-offer' },
        tracks: [{ location: 'remote' as const, trackName: 'desktop-video' }],
      })),
      renegotiate: jest.fn(async () => ({})),
      establishDataChannelTransport: jest.fn(async () => ({
        dataChannel: {
          dataChannelName: 'server-events',
          id: 0,
          location: 'local' as const,
        },
        requiresImmediateRenegotiation: true,
        sessionDescription: { type: 'offer' as const, sdp: 'control-offer' },
      })),
      addDataChannels: jest.fn(async () => {
        throw Object.assign(new Error('DataChannel source is not visible yet.'), {
          code: 'source_datachannel_not_ready',
          status: 409,
        });
      }),
      closeSession: jest.fn(async () => undefined),
    };
    const viewer = new CloudflareRealtimeViewer({
      api,
      correlationId: 'viewer:propagating-input',
      createPeer: () => peer as unknown as RTCPeerConnection,
      getSource: async () => ({
        publisherSessionId: 'publisher-media',
        videoTrackName: 'desktop-video',
      }),
    });

    await expect(viewer.connect()).resolves.toBeUndefined();
    expect(api.addTracks).toHaveBeenCalledTimes(1);
    expect(api.closeSession).not.toHaveBeenCalled();

    await viewer.close();
  });

  it('replaces only the viewer session when its input channel never opens', async () => {
    jest.useFakeTimers();
    try {
      const firstPeer = makePeer({ inputReadyState: 'connecting' });
      const replacementPeer = makePeer();
      const api = createViewerSessionApi();
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:input-never-opened',
        createPeer: jest
          .fn()
          .mockReturnValueOnce(firstPeer as unknown as RTCPeerConnection)
          .mockReturnValueOnce(replacementPeer as unknown as RTCPeerConnection),
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });

      await viewer.connect();
      await settleInputSetup();
      await jest.advanceTimersByTimeAsync(5_000);
      // Let the zero-delay reconnect start and its bounded old-session cleanup settle.
      await jest.advanceTimersByTimeAsync(1_500);
      for (let attempt = 0; attempt < 30 && api.createSession.mock.calls.length < 2; attempt += 1) {
        await Promise.resolve();
      }

      expect(api.createSession).toHaveBeenCalledTimes(2);
      expect(firstPeer.close).toHaveBeenCalled();
      expect(getInputChannel(replacementPeer)?.readyState).toBe('open');
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('connects video while the provider input attachment is still pending', async () => {
    const peer = makePeer();
    const api = createViewerSessionApi();
    const onStateChange = jest.fn();
    let finishInput!: (value: Awaited<ReturnType<typeof api.addDataChannels>>) => void;
    api.addDataChannels.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishInput = resolve;
        })
    );
    const viewer = new CloudflareRealtimeViewer({
      api,
      correlationId: 'viewer:video-before-input',
      createPeer: () => peer as unknown as RTCPeerConnection,
      getSource: async () => ({
        publisherSessionId: 'publisher-media',
        videoTrackName: 'desktop-video',
      }),
      onStateChange,
    });
    try {
      await viewer.connect();
      await settleInputSetup();
      expect(onStateChange).toHaveBeenCalledWith('connected');
      expect(api.addTracks).toHaveBeenCalledTimes(1);
      expect(api.addDataChannels).toHaveBeenCalledTimes(1);
      expect(getInputChannel(peer)).toBeUndefined();
      // An abandoned provider response must not create a channel on a closed peer.
      await viewer.close();
      finishInput({
        dataChannels: [
          {
            dataChannelName: 'aglit-remote-desktop-input-v1',
            id: 7,
            location: 'remote',
          },
        ],
      });
      await Promise.resolve();
      expect(peer.createDataChannel).not.toHaveBeenCalled();
    } finally {
      await viewer.close();
    }
  });

  it('reconnects while remote cleanup of the disposed generation is unresolved', async () => {
    jest.useFakeTimers();
    try {
      const firstPeer = makePeer();
      const replacementPeer = makePeer();
      const api = {
        createSession: jest
          .fn()
          .mockResolvedValueOnce({ sessionId: 'viewer-stuck-cleanup-1' })
          .mockResolvedValueOnce({ sessionId: 'viewer-stuck-cleanup-2' }),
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
        closeSession: jest
          .fn()
          .mockImplementationOnce(() => new Promise<void>(() => undefined))
          .mockResolvedValue(undefined),
      };
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:stuck-cleanup',
        createPeer: jest
          .fn()
          .mockReturnValueOnce(firstPeer as unknown as RTCPeerConnection)
          .mockReturnValueOnce(replacementPeer as unknown as RTCPeerConnection),
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });

      await viewer.connect();
      await settleInputSetup();
      (firstPeer as any).connectionState = 'failed';
      getPeerListener(firstPeer, 'connectionstatechange')?.({});
      await jest.advanceTimersByTimeAsync(0);
      expect(api.closeSession).toHaveBeenCalledWith('viewer-stuck-cleanup-1');
      expect(api.createSession).toHaveBeenCalledTimes(2);

      await jest.advanceTimersByTimeAsync(15_000);

      expect(firstPeer.close).toHaveBeenCalled();
      expect(api.createSession).toHaveBeenCalledTimes(2);
      expect(getInputChannel(replacementPeer)).toBeDefined();
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('resolves the publisher source while creating the viewer session', async () => {
    const calls: string[] = [];
    let releaseCreate: (() => void) | null = null;
    const peer = makePeer();
    const api = {
      createSession: jest.fn(async () => {
        calls.push('create-start');
        await new Promise<void>(resolve => {
          releaseCreate = resolve;
        });
        calls.push('create-done');
        return { sessionId: 'viewer-overlap' };
      }),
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
      correlationId: 'viewer:overlap-source',
      createPeer: () => peer as unknown as RTCPeerConnection,
      getSource: async () => {
        calls.push('source');
        return {
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        };
      },
    });

    const connecting = viewer.connect();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual(['source', 'create-start']);
    releaseCreate?.();
    await connecting;
    expect(calls).toEqual(['source', 'create-start', 'create-done']);
    await viewer.close();
  });

  it('does not replace the media session when ICE briefly disconnects', async () => {
    jest.useFakeTimers();
    try {
      const mediaPeer = makePeer();
      const replacementPeer = makePeer();
      const api = {
        createSession: jest
          .fn()
          .mockResolvedValueOnce({ sessionId: 'viewer-ice' })
          .mockResolvedValueOnce({ sessionId: 'viewer-ice-2' }),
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
        correlationId: 'viewer:ice-disconnected',
        createPeer: jest
          .fn()
          .mockReturnValueOnce(mediaPeer as unknown as RTCPeerConnection)
          .mockReturnValueOnce(replacementPeer as unknown as RTCPeerConnection),
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });

      await viewer.connect();
      await settleInputSetup();
      (mediaPeer as any).connectionState = 'disconnected';
      getPeerListener(mediaPeer, 'connectionstatechange')?.({});
      await jest.advanceTimersByTimeAsync(7_999);
      expect(api.createSession).toHaveBeenCalledTimes(1);
      expect(mediaPeer.close).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(1);
      await jest.advanceTimersByTimeAsync(0);
      await jest.advanceTimersByTimeAsync(750);
      for (let attempt = 0; attempt < 30 && api.createSession.mock.calls.length < 2; attempt += 1) {
        await Promise.resolve();
      }
      expect(api.createSession).toHaveBeenCalledTimes(2);
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not reconnect when replacing its own media peer ends the old track', async () => {
    jest.useFakeTimers();
    try {
      const firstMediaPeer = makePeer();
      const replacementMediaPeer = makePeer();
      const api = {
        createSession: jest
          .fn()
          .mockResolvedValueOnce({ sessionId: 'viewer-media-1' })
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
          .mockReturnValueOnce(replacementMediaPeer as unknown as RTCPeerConnection),
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });

      await viewer.connect();
      await settleInputSetup();
      for (
        let attempt = 0;
        attempt < 30 && !getInputChannel(firstMediaPeer)?.send.mock.calls.length;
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

      expect(api.createSession).toHaveBeenCalledTimes(2);
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('negotiates input on the same peer as the video track', async () => {
    const mediaPeer = makePeer();
    const api = {
      createSession: jest.fn().mockResolvedValueOnce({ sessionId: 'viewer-media' }),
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
      updateDataChannels: jest.fn(async () => ({})),
      closeSession: jest.fn(async () => undefined),
    };
    const viewer = new CloudflareRealtimeViewer({
      api,
      correlationId: 'viewer:test',
      createPeer: jest.fn().mockReturnValueOnce(mediaPeer as unknown as RTCPeerConnection),
      getSource: async () => ({
        publisherSessionId: 'publisher-media',
        videoTrackName: 'desktop-video',
      }),
    });

    await viewer.connect();
    for (
      let attempt = 0;
      attempt < 30 && !getInputChannel(mediaPeer)?.send.mock.calls.length;
      attempt += 1
    ) {
      await Promise.resolve();
    }
    expect(api.addDataChannels).toHaveBeenCalledWith({
      sessionId: 'viewer-media',
      dataChannels: [
        {
          location: 'remote',
          sessionId: 'publisher-media',
          dataChannelName: 'aglit-remote-desktop-input-v1',
          canReply: true,
        },
      ],
    });
    expect(api.updateDataChannels).not.toHaveBeenCalled();
    viewer.nudgeInputHandshake();
    viewer.nudgeInputHandshake();
    await Promise.resolve();
    expect(api.updateDataChannels).not.toHaveBeenCalled();
    expect(getInputChannel(mediaPeer)?.send).toHaveBeenCalledWith(
      expect.stringContaining('"type":"inputControlHello"')
    );
    getInputChannel(mediaPeer)?.emit('message', {
      data: JSON.stringify({
        type: 'inputControlReady',
        protocolVersion: 2,
        heartbeatIntervalMs: 1_000,
        heartbeatTimeoutMs: 3_000,
      }),
    });
    expect(viewer.inputTransport.readyState).toBe('connecting');
    const inputPing = getInputChannel(mediaPeer)
      ?.send.mock.calls.map(([payload]) => {
        try {
          return JSON.parse(String(payload));
        } catch {
          return null;
        }
      })
      .filter(payload => payload?.type === 'inputPing')
      .at(-1);
    const sentBeforeOwnershipSnapshot = getInputChannel(mediaPeer)?.send.mock.calls.length;
    getInputChannel(mediaPeer)?.emit('message', {
      data: JSON.stringify({
        type: 'inputControlState',
        protocolVersion: 2,
        connectedEmails: [],
        connectedViewerCount: 2,
        ownerViewerSessionId: null,
        hasControl: false,
      }),
    });
    expect(getInputChannel(mediaPeer)?.send.mock.calls.length).toBe(sentBeforeOwnershipSnapshot);
    getInputChannel(mediaPeer)?.emit('message', {
      data: JSON.stringify({
        type: 'inputPong',
        nonce: inputPing?.nonce,
        sentAt: inputPing?.sentAt,
        hostReceivedAt: Date.now(),
      }),
    });
    expect(viewer.inputTransport.readyState).toBe('open');
    expect(getInputChannel(mediaPeer)?.send).toHaveBeenCalledWith(
      expect.stringContaining('"type":"inputControlHello"')
    );
    expect(getInputChannel(mediaPeer)?.send).toHaveBeenCalledWith(
      expect.stringContaining('"type":"inputPing"')
    );
    await viewer.close();

    expect(mediaPeer.channels.map(item => item.label)).toEqual(['aglit-remote-desktop-input-v1']);
    expect(api.establishDataChannelTransport).toHaveBeenCalledWith({
      sessionId: 'viewer-media',
    });
    expect(mediaPeer.createOffer).toHaveBeenCalled();
    expect(mediaPeer.createAnswer).toHaveBeenCalledTimes(2);
    expect(api.establishDataChannelTransport).toHaveBeenCalledTimes(1);
    expect(api.renegotiate).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'viewer-media' })
    );
    expect(api.closeSession).toHaveBeenCalledWith('viewer-media');
  });

  it('creates a replacement independently of the previous session close', async () => {
    jest.useFakeTimers();
    try {
      const firstPeer = makePeer();
      const replacementPeer = makePeer();
      let finishClose: (() => void) | undefined;
      const closePending = new Promise<void>(resolve => {
        finishClose = resolve;
      });
      const api = {
        createSession: jest
          .fn()
          .mockResolvedValueOnce({ sessionId: 'viewer-old' })
          .mockResolvedValueOnce({ sessionId: 'viewer-new' }),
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
        updateDataChannels: jest.fn(async () => ({})),
        closeSession: jest.fn(async () => closePending),
      };
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:serialized-reconnect',
        createPeer: jest
          .fn()
          .mockReturnValueOnce(firstPeer as unknown as RTCPeerConnection)
          .mockReturnValueOnce(replacementPeer as unknown as RTCPeerConnection),
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });

      await viewer.connect();
      await settleInputSetup();
      (firstPeer as { connectionState: RTCPeerConnectionState }).connectionState = 'failed';
      getPeerListener(firstPeer, 'connectionstatechange')?.({});
      await jest.advanceTimersByTimeAsync(0);
      await Promise.resolve();

      expect(api.closeSession).toHaveBeenCalledWith('viewer-old');
      expect(api.createSession).toHaveBeenCalledTimes(2);

      finishClose?.();
      await Promise.resolve();
      await Promise.resolve();
      for (let attempt = 0; attempt < 30 && api.createSession.mock.calls.length < 2; attempt += 1) {
        await Promise.resolve();
      }
      expect(api.createSession).toHaveBeenCalledTimes(2);
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps decoded video and the input channel when reliable acknowledgements lag', async () => {
    jest.useFakeTimers();
    try {
      const firstPeer = makePeer();
      const replacementPeer = makePeer();
      let sessionSequence = 0;
      const api = {
        createSession: jest.fn(async () => ({
          sessionId: ['viewer-1', 'viewer-2'][sessionSequence++],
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
          .mockReturnValueOnce(firstPeer as unknown as RTCPeerConnection)
          .mockReturnValueOnce(replacementPeer as unknown as RTCPeerConnection),
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });

      await viewer.connect();
      await settleInputSetup();
      for (
        let attempt = 0;
        attempt < 30 && !getInputChannel(firstPeer)?.send.mock.calls.length;
        attempt += 1
      ) {
        await Promise.resolve();
      }
      const firstChannel = getInputChannel(firstPeer)!;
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
      getInputChannel(firstPeer)?.emit('message', {
        data: JSON.stringify({
          type: 'inputControlReady',
          protocolVersion: 2,
          heartbeatIntervalMs: 1_000,
          heartbeatTimeoutMs: 3_000,
        }),
      });
      expect(getInputChannel(firstPeer)?.send).toHaveBeenCalledWith(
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
      const deliveryFailures: Array<Record<string, unknown>> = [];
      viewer.inputTransport.subscribeReliableDeliveryFailures?.(payload => {
        deliveryFailures.push(payload);
      });
      viewer.inputTransport.send(
        JSON.stringify({
          type: 'click',
          inputDebugId: 'missing-ack-click',
          seq: 1,
          target: { streamId: 'display-1' },
        })
      );

      await jest.advanceTimersByTimeAsync(1_000);
      // The live DataChannel may still deliver this click. HTTP fallback would duplicate it.
      expect(deliveryFailures).toEqual([]);
      answerLatestHeartbeat();
      await jest.advanceTimersByTimeAsync(1_000);
      answerLatestHeartbeat();
      await jest.advanceTimersByTimeAsync(1_000);
      await jest.advanceTimersByTimeAsync(1);
      for (
        let attempt = 0;
        attempt < 30 && !getInputChannel(replacementPeer)?.send.mock.calls.length;
        attempt += 1
      ) {
        await Promise.resolve();
      }

      expect(api.closeSession).not.toHaveBeenCalled();
      expect(firstPeer.close).not.toHaveBeenCalled();
      expect(api.createSession).toHaveBeenCalledTimes(1);
      expect(replacementPeer.channels).toHaveLength(0);
      expect(viewer.inputTransport.readyState).toBe('open');
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  const createViewerSessionApi = () => ({
    createSession: jest
      .fn()
      .mockResolvedValueOnce({ sessionId: 'viewer-silent-1' })
      .mockResolvedValueOnce({ sessionId: 'viewer-silent-2' }),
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
  });

  it.each(['establishDataChannelTransport', 'addDataChannels'] as const)(
    'recovers failed %s after video connects without replacing the publisher',
    async method => {
      jest.useFakeTimers();
      const firstPeer = makePeer();
      const secondPeer = makePeer();
      const api = createViewerSessionApi();
      api[method].mockRejectedValueOnce(new Error('temporary input setup failure'));
      const getSource = jest.fn(async () => ({
        publisherSessionId: 'publisher-media',
        videoTrackName: 'desktop-video',
      }));
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:input-setup-recovery',
        createPeer: jest.fn().mockReturnValueOnce(firstPeer).mockReturnValueOnce(secondPeer),
        getSource,
      });
      try {
        await viewer.connect();
        await settleInputSetup();
        expect(api.addTracks).toHaveBeenCalledTimes(1);
        expect(firstPeer.close).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(3_001);
        await settleInputSetup();
        expect(api.createSession).toHaveBeenCalledTimes(2);
        expect(firstPeer.close).toHaveBeenCalledTimes(1);
        expect(getInputChannel(secondPeer)?.readyState).toBe('open');
        expect(
          api.addTracks.mock.calls.every(
            ([input]) => input.tracks[0].sessionId === 'publisher-media'
          )
        ).toBe(true);
      } finally {
        await viewer.close();
        jest.useRealTimers();
      }
    }
  );

  it('negotiates viewer data transport while publisher discovery is pending', async () => {
    const peer = makePeer();
    const api = createViewerSessionApi();
    let releaseSource!: (value: { publisherSessionId: string; videoTrackName: string }) => void;
    const source = new Promise<{ publisherSessionId: string; videoTrackName: string }>(resolve => {
      releaseSource = resolve;
    });
    const viewer = new CloudflareRealtimeViewer({
      api,
      correlationId: 'viewer:overlap-source-and-transport',
      createPeer: () => peer as unknown as RTCPeerConnection,
      getSource: () => source,
    });
    const connecting = viewer.connect();
    await settleInputSetup();
    expect(api.establishDataChannelTransport).toHaveBeenCalledTimes(1);
    expect(api.renegotiate).toHaveBeenCalledTimes(1);
    expect(api.addTracks).not.toHaveBeenCalled();
    releaseSource({ publisherSessionId: 'publisher-media', videoTrackName: 'desktop-video' });
    try {
      await connecting;
      await settleInputSetup();
      expect(api.addTracks).toHaveBeenCalledTimes(1);
      expect(getInputChannel(peer)?.readyState).toBe('open');
    } finally {
      await viewer.close();
    }
  });

  const waitForReplacementSession = async (api: ReturnType<typeof createViewerSessionApi>) => {
    await jest.advanceTimersByTimeAsync(1_500);
    await Promise.resolve();
    await Promise.resolve();
    for (let attempt = 0; attempt < 30 && api.createSession.mock.calls.length < 2; attempt += 1) {
      await Promise.resolve();
    }
  };

  it('publishes independent input and receives replies without acquiring exclusive reply access', async () => {
    const peer = makePeer();
    const api = createViewerSessionApi();
    api.addDataChannels
      .mockResolvedValueOnce({
        dataChannels: [
          {
            dataChannelName: 'aglit-remote-desktop-viewer-input-v1',
            id: 8,
            location: 'local',
          },
        ],
      })
      .mockResolvedValueOnce({
        dataChannels: [
          {
            dataChannelName: 'aglit-remote-desktop-input-v1',
            id: 9,
            location: 'remote' as never,
          },
        ],
      });
    const viewer = new CloudflareRealtimeViewer({
      api,
      correlationId: 'viewer:independent',
      createPeer: () => peer as never,
      getSource: async () => ({
        publisherSessionId: 'publisher-media',
        videoTrackName: 'desktop-video',
        inputChannelMode: 'per-viewer',
      }),
    });
    await viewer.connect();
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(api.addDataChannels.mock.calls).toEqual([
      [
        {
          sessionId: 'viewer-silent-1',
          dataChannels: [
            { location: 'local', dataChannelName: 'aglit-remote-desktop-viewer-input-v1' },
          ],
        },
      ],
      [
        {
          sessionId: 'viewer-silent-1',
          dataChannels: [
            {
              location: 'remote',
              sessionId: 'publisher-media',
              dataChannelName: 'aglit-remote-desktop-input-v1',
              canReply: false,
            },
          ],
        },
      ],
    ]);
    const replies = peer.channels.find(c => c.label.endsWith('-replies'))!.channel;
    replies.emit('message', {
      data: JSON.stringify({ type: 'inputControlReady', protocolVersion: 2 }),
    });
    const ping = getInputChannel(peer)!
      .send.mock.calls.map(([p]) => JSON.parse(p))
      .find(p => p.type === 'inputPing');
    replies.emit('message', {
      data: JSON.stringify({ type: 'inputPong', nonce: ping.nonce, sentAt: ping.sentAt }),
    });
    expect(viewer.inputTransport.readyState).toBe('open');
    await viewer.close();
    expect(replies.close).toHaveBeenCalledTimes(1);
  });

  it('queues takeover through slow video and input negotiation without replacing the viewer', async () => {
    jest.useFakeTimers();
    try {
      const peer = makePeer({ inputReadyState: 'connecting' });
      const api = createViewerSessionApi();
      let releaseVideo!: () => void;
      let releaseInput!: () => void;
      const videoGate = new Promise<void>(resolve => {
        releaseVideo = resolve;
      });
      const inputGate = new Promise<void>(resolve => {
        releaseInput = resolve;
      });
      const addTracks = api.addTracks.getMockImplementation()!;
      const addDataChannels = api.addDataChannels.getMockImplementation()!;
      api.addTracks.mockImplementation(async () => {
        await videoGate;
        return addTracks();
      });
      api.addDataChannels.mockImplementation(async () => {
        await inputGate;
        return addDataChannels();
      });
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:queued-takeover-negotiation',
        createPeer: () => peer as unknown as RTCPeerConnection,
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });
      const connection = viewer.connect();
      viewer.takeControl();
      await jest.advanceTimersByTimeAsync(2_250);
      expect(api.createSession).toHaveBeenCalledTimes(1);
      expect(peer.close).not.toHaveBeenCalled();
      releaseVideo();
      await connection;
      await jest.advanceTimersByTimeAsync(2_250);
      expect(api.createSession).toHaveBeenCalledTimes(1);
      expect(peer.close).not.toHaveBeenCalled();
      releaseInput();
      await jest.advanceTimersByTimeAsync(1_500);
      expect(api.createSession).toHaveBeenCalledTimes(1);
      expect(peer.close).not.toHaveBeenCalled();
      const channel = getInputChannel(peer)!;
      channel.readyState = 'open';
      channel.emit('open');
      expect(
        channel.send.mock.calls.some(([value]) => JSON.parse(value).type === 'takeControl')
      ).toBe(true);
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('sends takeover once while waiting for the publisher ownership snapshot', async () => {
    jest.useFakeTimers({ now: 1_700_000_000_000 });
    try {
      const peer = makePeer();
      const api = createViewerSessionApi();
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:take-control-retry',
        createPeer: () => peer as unknown as RTCPeerConnection,
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });

      await viewer.connect();
      await settleInputSetup();
      const channel = getInputChannel(peer)!;
      const takeControlCount = () =>
        channel.send.mock.calls.filter(([value]) => {
          try {
            return JSON.parse(String(value)).type === 'takeControl';
          } catch {
            return false;
          }
        }).length;

      viewer.takeControl();
      await Promise.resolve();
      expect(takeControlCount()).toBe(1);

      await jest.advanceTimersByTimeAsync(750);
      expect(takeControlCount()).toBe(1);

      channel.emit('message', {
        data: JSON.stringify({
          type: 'inputControlState',
          protocolVersion: 2,
          connectedEmails: [],
          connectedViewerCount: 1,
          hasControl: true,
          ownerViewerSessionId: 'viewer-silent-1',
        }),
      });
      const acknowledgedCount = takeControlCount();
      await jest.advanceTimersByTimeAsync(2_250);
      expect(takeControlCount()).toBe(acknowledgedCount);

      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps takeover pending when the first data-channel send fails under load', async () => {
    jest.useFakeTimers({ now: 1_700_000_000_000 });
    try {
      const peer = makePeer();
      const api = createViewerSessionApi();
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:take-control-send-failure',
        createPeer: () => peer as unknown as RTCPeerConnection,
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });

      await viewer.connect();
      await settleInputSetup();
      const channel = getInputChannel(peer)!;
      const restartControlPlane = jest
        .spyOn(viewer as any, 'restartControlPlane')
        .mockResolvedValue(undefined);
      channel.send.mockImplementationOnce(() => {
        throw new Error('SCTP temporarily congested');
      });

      expect(() => viewer.takeControl()).not.toThrow();
      expect(restartControlPlane).toHaveBeenCalledWith('take-control-send-failed');
      await jest.advanceTimersByTimeAsync(750);

      expect(
        channel.send.mock.calls.filter(([value]) => {
          try {
            return JSON.parse(String(value)).type === 'takeControl';
          } catch {
            return false;
          }
        })
      ).toHaveLength(2);
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a healthy media session after a missed input heartbeat', async () => {
    jest.useFakeTimers({ now: 1_700_000_000_000 });
    try {
      const firstPeer = makePeer();
      const replacementPeer = makePeer();
      const api = createViewerSessionApi();
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:host-silence',
        createPeer: jest
          .fn()
          .mockReturnValueOnce(firstPeer as unknown as RTCPeerConnection)
          .mockReturnValueOnce(replacementPeer as unknown as RTCPeerConnection),
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });

      await viewer.connect();
      await settleInputSetup();
      getInputChannel(firstPeer)?.emit('message', {
        data: JSON.stringify({
          type: 'inputControlReady',
          protocolVersion: 2,
          heartbeatIntervalMs: 1_000,
          heartbeatTimeoutMs: 3_000,
        }),
      });
      expect(getInputChannel(firstPeer)?.send).toHaveBeenCalledWith(
        expect.stringContaining('"type":"inputPing"')
      );

      await jest.advanceTimersByTimeAsync(3_000);
      expect(api.createSession).toHaveBeenCalledTimes(1);
      expect(firstPeer.close).not.toHaveBeenCalled();
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('requires a nonce-matched pong without replacing a silent subscriber', async () => {
    jest.useFakeTimers({ now: 1_700_000_000_000 });
    try {
      const peer = makePeer();
      const api = {
        ...createViewerSessionApi(),
        updateDataChannels: jest.fn(async () => ({})),
      };
      const onInputStateChange = jest.fn();
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:reply-proof',
        createPeer: () => peer as unknown as RTCPeerConnection,
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
        onInputStateChange,
      });

      await viewer.connect();
      await settleInputSetup();
      const channel = getInputChannel(peer)!;
      channel.emit('message', {
        data: JSON.stringify({
          type: 'inputControlReady',
          protocolVersion: 2,
          heartbeatIntervalMs: 1_000,
          heartbeatTimeoutMs: 3_000,
        }),
      });
      expect(onInputStateChange).not.toHaveBeenCalledWith(true);
      expect(viewer.inputTransport.readyState).toBe('connecting');
      expect(() => viewer.inputTransport.send(JSON.stringify({ type: 'click', seq: 1 }))).toThrow(
        'Cloudflare Realtime input delivery is not ready'
      );

      const firstPing = channel.send.mock.calls
        .map(([payload]) => {
          try {
            return JSON.parse(String(payload));
          } catch {
            return null;
          }
        })
        .find(payload => payload?.type === 'inputPing');
      expect(firstPing?.nonce).toEqual(expect.any(String));
      channel.emit('message', {
        data: JSON.stringify({
          type: 'inputPong',
          nonce: firstPing.nonce,
          sentAt: firstPing.sentAt,
          hostReceivedAt: Date.now(),
        }),
      });
      expect(onInputStateChange).toHaveBeenLastCalledWith(true);
      expect(viewer.inputTransport.readyState).toBe('open');

      onInputStateChange.mockClear();
      await jest.advanceTimersByTimeAsync(1_000);
      await jest.advanceTimersByTimeAsync(3_000);
      expect(onInputStateChange).not.toHaveBeenCalledWith(false);
      expect(api.updateDataChannels).not.toHaveBeenCalled();
      expect(api.createSession).toHaveBeenCalledTimes(1);
      expect(peer.close).not.toHaveBeenCalled();
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not replace video after a second missed heartbeat on a buffered channel', async () => {
    jest.useFakeTimers({ now: 1_700_000_000_000 });
    try {
      const firstPeer = makePeer();
      const replacementPeer = makePeer();
      const api = createViewerSessionApi();
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:host-silence-buffered',
        createPeer: jest
          .fn()
          .mockReturnValueOnce(firstPeer as unknown as RTCPeerConnection)
          .mockReturnValueOnce(replacementPeer as unknown as RTCPeerConnection),
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });

      await viewer.connect();
      await settleInputSetup();
      const channel = getInputChannel(firstPeer);
      if (channel) {
        channel.bufferedAmount = 12_000;
      }
      channel?.emit('message', {
        data: JSON.stringify({
          type: 'inputControlReady',
          protocolVersion: 2,
          heartbeatIntervalMs: 1_000,
          heartbeatTimeoutMs: 3_000,
        }),
      });

      await jest.advanceTimersByTimeAsync(3_000);
      expect(api.createSession).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(3_000);
      await waitForReplacementSession(api);

      expect(api.createSession).toHaveBeenCalledTimes(1);
      expect(firstPeer.close).not.toHaveBeenCalled();
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('reconnects while a browser tab is hidden', async () => {
    jest.useFakeTimers({ now: 1_700_000_000_000 });
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const hiddenDocument = {
      visibilityState: 'hidden' as DocumentVisibilityState,
    };
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: hiddenDocument,
    });
    try {
      const firstPeer = makePeer();
      const replacementPeer = makePeer();
      const api = createViewerSessionApi();
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:hidden-rearm',
        createPeer: jest
          .fn()
          .mockReturnValueOnce(firstPeer as unknown as RTCPeerConnection)
          .mockReturnValueOnce(replacementPeer as unknown as RTCPeerConnection),
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });

      await viewer.connect();
      await settleInputSetup();
      (firstPeer as { connectionState: RTCPeerConnectionState }).connectionState = 'failed';
      getPeerListener(firstPeer, 'connectionstatechange')?.({});
      await jest.advanceTimersByTimeAsync(0);
      for (let attempt = 0; attempt < 30 && api.createSession.mock.calls.length < 2; attempt += 1) {
        await Promise.resolve();
      }

      expect(api.createSession).toHaveBeenCalledTimes(2);
      expect(firstPeer.close).toHaveBeenCalled();
      await viewer.close();
    } finally {
      if (previousDocument) {
        Object.defineProperty(globalThis, 'document', previousDocument);
      } else {
        Reflect.deleteProperty(globalThis, 'document');
      }
      jest.useRealTimers();
    }
  });

  it('re-hellos on a live channel after a tab returns', async () => {
    jest.useFakeTimers({ now: 1_700_000_000_000 });
    try {
      const peer = makePeer();
      const api = createViewerSessionApi();
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:foreground-hello',
        createPeer: () => peer as unknown as RTCPeerConnection,
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
        viewerEmail: 'allen@aglit.ai',
      });

      await viewer.connect();
      await settleInputSetup();
      const channel = getInputChannel(peer)!;
      channel.emit('message', {
        data: JSON.stringify({
          type: 'inputControlReady',
          protocolVersion: 2,
          heartbeatIntervalMs: 1_000,
          heartbeatTimeoutMs: 3_000,
        }),
      });
      channel.send.mockClear();

      viewer.nudgeInputHandshake();
      expect(channel.send).toHaveBeenCalledWith(
        expect.stringContaining('"type":"inputControlHello"')
      );
      expect(channel.send).toHaveBeenCalledWith(
        expect.stringContaining('"viewerSessionId":"viewer-silent-1"')
      );
      expect(channel.send).toHaveBeenCalledWith(expect.stringContaining('allen@aglit.ai'));

      channel.emit('message', {
        data: JSON.stringify({
          type: 'inputControlReady',
          protocolVersion: 2,
          heartbeatIntervalMs: 1_000,
          heartbeatTimeoutMs: 3_000,
        }),
      });
      await jest.advanceTimersByTimeAsync(1_500);
      expect(api.createSession).toHaveBeenCalledTimes(1);
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a silent subscriber session after returning from a hidden tab', async () => {
    jest.useFakeTimers({ now: 1_700_000_000_000 });
    try {
      const firstPeer = makePeer();
      const replacementPeer = makePeer();
      const api = createViewerSessionApi();
      const viewer = new CloudflareRealtimeViewer({
        api,
        correlationId: 'viewer:foreground-stale',
        createPeer: jest
          .fn()
          .mockReturnValueOnce(firstPeer as unknown as RTCPeerConnection)
          .mockReturnValueOnce(replacementPeer as unknown as RTCPeerConnection),
        getSource: async () => ({
          publisherSessionId: 'publisher-media',
          videoTrackName: 'desktop-video',
        }),
      });

      await viewer.connect();
      await settleInputSetup();
      getInputChannel(firstPeer)?.emit('message', {
        data: JSON.stringify({
          type: 'inputControlReady',
          protocolVersion: 2,
          heartbeatIntervalMs: 1_000,
          heartbeatTimeoutMs: 3_000,
        }),
      });

      viewer.nudgeInputHandshake();
      await jest.advanceTimersByTimeAsync(1_500);
      expect(api.createSession).toHaveBeenCalledTimes(1);
      expect(firstPeer.close).not.toHaveBeenCalled();
      await viewer.close();
    } finally {
      jest.useRealTimers();
    }
  });
});
