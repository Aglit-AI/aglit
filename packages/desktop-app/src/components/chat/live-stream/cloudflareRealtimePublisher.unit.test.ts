import { CloudflareRealtimePublisher } from './cloudflareRealtimePublisher';

describe('CloudflareRealtimePublisher', () => {
  it('establishes SCTP before subscribing and acknowledging an open input channel', async () => {
    const offer = { type: 'offer' as const, sdp: 'offer-sdp' };
    const answer = { type: 'answer' as const, sdp: 'answer-sdp' };
    const send = jest.fn();
    const channel = {
      readyState: 'open',
      send,
      addEventListener: jest.fn(),
    };
    const inputPeer = {
      iceGatheringState: 'complete',
      localDescription: offer,
      createDataChannel: jest.fn(() => channel),
      createOffer: jest.fn(async () => offer),
      setLocalDescription: jest.fn(async () => undefined),
      setRemoteDescription: jest.fn(async () => undefined),
      close: jest.fn(),
    };
    const api = {
      createSession: jest.fn(async () => ({ sessionId: 'publisher-input-session' })),
      addDataChannels: jest.fn(async () => ({
        dataChannels: [
          { dataChannelName: 'aglit-remote-desktop-cursor-v1', id: 1, location: 'local' },
          { dataChannelName: 'aglit-remote-desktop-input-v1', id: 2, location: 'local' },
        ],
      })),
      establishDataChannelTransport: jest.fn(async () => ({
        requiresImmediateRenegotiation: false,
        sessionDescription: answer,
      })),
      closeSession: jest.fn(async () => undefined),
    };
    const publisher = new CloudflareRealtimePublisher({
      api: api as any,
      correlationId: 'publisher:device-1:display-1',
      createPeer: jest.fn(() => inputPeer as any),
      onInput: async () => undefined,
    });

    await publisher.attachViewerInput('viewer-session');

    expect(send).toHaveBeenCalledWith('ack');
    expect(send).toHaveBeenCalledWith(expect.stringContaining('"type":"inputControlReady"'));
    expect(api.addDataChannels).toHaveBeenCalledWith({
      sessionId: 'publisher-input-session',
      dataChannels: [
        {
          location: 'remote',
          sessionId: 'viewer-session',
          dataChannelName: 'aglit-remote-desktop-input-v1',
        },
      ],
    });
    expect(api.establishDataChannelTransport.mock.invocationCallOrder[0]).toBeLessThan(
      api.addDataChannels.mock.invocationCallOrder[0]
    );
    expect(api.establishDataChannelTransport).toHaveBeenCalledTimes(2);
    expect(inputPeer.createDataChannel).toHaveBeenNthCalledWith(1, 'server-events');
    expect(inputPeer.createDataChannel).toHaveBeenNthCalledWith(
      2,
      'aglit-remote-desktop-input-v1',
      { negotiated: true, id: 7, ordered: true }
    );
    expect(channel.addEventListener).not.toHaveBeenCalledWith(
      'open',
      expect.any(Function),
      expect.anything()
    );
  });

  it('bounds viewer input peers and prunes sessions outside the active set', async () => {
    const offer = { type: 'offer' as const, sdp: 'offer-sdp' };
    const answer = { type: 'answer' as const, sdp: 'answer-sdp' };
    const channels: Array<{
      readyState: string;
      send: jest.Mock;
      addEventListener: jest.Mock;
      close: jest.Mock;
    }> = [];
    const peers: Array<{
      connectionState: string;
      createDataChannel: jest.Mock;
      createOffer: jest.Mock;
      setLocalDescription: jest.Mock;
      setRemoteDescription: jest.Mock;
      close: jest.Mock;
      iceGatheringState: string;
      localDescription: typeof offer;
    }> = [];
    const createPeer = jest.fn(() => {
      const channel = {
        readyState: 'open',
        send: jest.fn(),
        addEventListener: jest.fn(),
        close: jest.fn(),
      };
      const peer = {
        connectionState: 'connected',
        iceGatheringState: 'complete',
        localDescription: offer,
        createDataChannel: jest.fn(() => channel),
        createOffer: jest.fn(async () => offer),
        setLocalDescription: jest.fn(async () => undefined),
        setRemoteDescription: jest.fn(async () => undefined),
        close: jest.fn(),
      };
      channels.push(channel);
      peers.push(peer);
      return peer as any;
    });
    let sessionSequence = 0;
    const api = {
      createSession: jest.fn(async () => ({
        sessionId: `publisher-input-${++sessionSequence}`,
      })),
      addDataChannels: jest.fn(async () => ({
        dataChannels: [
          { dataChannelName: 'aglit-remote-desktop-cursor-v1', id: 1, location: 'local' },
          { dataChannelName: 'aglit-remote-desktop-input-v1', id: 2, location: 'local' },
        ],
      })),
      establishDataChannelTransport: jest.fn(async () => ({
        requiresImmediateRenegotiation: false,
        sessionDescription: answer,
      })),
      closeSession: jest.fn(async () => undefined),
    };
    const publisher = new CloudflareRealtimePublisher({
      api: api as any,
      correlationId: 'publisher:device-1:display-1',
      createPeer,
      onInput: async () => undefined,
    });

    for (let viewer = 1; viewer <= 9; viewer += 1) {
      await publisher.attachViewerInput(`viewer-${viewer}`);
    }

    expect(publisher.hasViewerInput('viewer-1')).toBe(false);
    expect(publisher.hasViewerInput('viewer-9')).toBe(true);
    expect(channels[0]?.close).toHaveBeenCalledTimes(1);
    expect(peers[0]?.close).toHaveBeenCalledTimes(1);
    expect(api.closeSession).toHaveBeenCalledWith('publisher-input-1');

    publisher.pruneViewerInputs(new Set(['viewer-9']));
    for (let viewer = 1; viewer <= 8; viewer += 1) {
      expect(publisher.hasViewerInput(`viewer-${viewer}`)).toBe(false);
    }
    expect(publisher.hasViewerInput('viewer-9')).toBe(true);
    expect(api.closeSession).toHaveBeenCalledTimes(8);
  });

  it('dispatches rapid reliable input in DataChannel order', async () => {
    const offer = { type: 'offer' as const, sdp: 'offer-sdp' };
    const answer = { type: 'answer' as const, sdp: 'answer-sdp' };
    const listeners = new Map<string, (event: { data: string }) => void>();
    const channel = {
      readyState: 'open',
      send: jest.fn(),
      addEventListener: jest.fn((name: string, listener: (event: { data: string }) => void) => {
        listeners.set(name, listener);
      }),
      close: jest.fn(),
    };
    const inputPeer = {
      iceGatheringState: 'complete',
      localDescription: offer,
      createDataChannel: jest.fn(() => channel),
      createOffer: jest.fn(async () => offer),
      setLocalDescription: jest.fn(async () => undefined),
      setRemoteDescription: jest.fn(async () => undefined),
      close: jest.fn(),
    };
    const api = {
      createSession: jest.fn(async () => ({ sessionId: 'publisher-input-session' })),
      addDataChannels: jest.fn(async () => ({
        dataChannels: [
          { dataChannelName: 'aglit-remote-desktop-cursor-v1', id: 1, location: 'local' },
          { dataChannelName: 'aglit-remote-desktop-input-v1', id: 2, location: 'local' },
        ],
      })),
      establishDataChannelTransport: jest.fn(async () => ({
        requiresImmediateRenegotiation: false,
        sessionDescription: answer,
      })),
    };
    const releases: Array<() => void> = [];
    const started: string[] = [];
    const completed: string[] = [];
    const onInput = jest.fn(
      (packet: { text?: string }) =>
        new Promise<void>(resolve => {
          started.push(packet.text ?? '');
          releases.push(() => {
            completed.push(packet.text ?? '');
            resolve();
          });
        })
    );
    const publisher = new CloudflareRealtimePublisher({
      api: api as any,
      correlationId: 'publisher:device-1:display-1',
      createPeer: jest.fn(() => inputPeer as any),
      onInput: onInput as any,
    });

    await publisher.attachViewerInput('viewer-session');
    const onMessage = listeners.get('message');
    expect(onMessage).toBeDefined();
    onMessage?.({ data: JSON.stringify({ type: 'type', text: 'a' }) });
    onMessage?.({ data: JSON.stringify({ type: 'type', text: 'b' }) });
    onMessage?.({ data: JSON.stringify({ type: 'key', key: 'backspace' }) });
    const flushDispatch = () => new Promise(resolve => globalThis.setTimeout(resolve, 0));
    await flushDispatch();

    const acceptedAcks = channel.send.mock.calls
      .map(([payload]) => {
        try {
          return JSON.parse(payload);
        } catch {
          return null;
        }
      })
      .filter(payload => payload?.type === 'inputAck' && payload.status === 'accepted');
    expect(acceptedAcks).toHaveLength(0);

    expect(started).toEqual(['a']);
    releases.shift()?.();
    await flushDispatch();
    expect(started).toEqual(['a', 'b']);
    releases.shift()?.();
    await flushDispatch();
    expect(started).toEqual(['a', 'b', '']);
    releases.shift()?.();
    await flushDispatch();
    expect(completed).toEqual(['a', 'b', '']);
  });

  it('publishes video while negotiating control on an independent peer', async () => {
    const states: string[] = [];
    const published: string[] = [];
    const offer = { type: 'offer' as const, sdp: 'offer-sdp' };
    const answer = { type: 'answer' as const, sdp: 'answer-sdp' };
    const makePeer = () => ({
      iceGatheringState: 'complete',
      connectionState: 'new',
      localDescription: offer,
      addEventListener: jest.fn(),
      addTransceiver: jest.fn(() => ({ mid: '0' })),
      createOffer: jest.fn(async () => offer),
      createAnswer: jest.fn(async () => answer),
      setLocalDescription: jest.fn(async () => undefined),
      setRemoteDescription: jest.fn(async () => undefined),
      createDataChannel: jest.fn(() => ({
        addEventListener: jest.fn(),
        close: jest.fn(),
      })),
      close: jest.fn(),
      getSenders: jest.fn(() => []),
    });
    const mediaPeer = makePeer();
    const controlPeer = makePeer();
    const api = {
      createSession: jest
        .fn()
        .mockResolvedValueOnce({ sessionId: 'publisher-session' })
        .mockResolvedValueOnce({ sessionId: 'publisher-control-session' }),
      addTracks: jest.fn(async () => ({
        requiresImmediateRenegotiation: false,
        sessionDescription: answer,
        tracks: [],
      })),
      establishDataChannelTransport: jest.fn(async () => ({
        requiresImmediateRenegotiation: true,
        sessionDescription: offer,
      })),
      addDataChannels: jest.fn(async () => ({
        dataChannels: [
          { dataChannelName: 'aglit-remote-desktop-cursor-v1', id: 1, location: 'local' },
          { dataChannelName: 'aglit-remote-desktop-input-v1', id: 2, location: 'local' },
        ],
      })),
      renegotiate: jest.fn(async () => undefined),
    };
    const publisher = new CloudflareRealtimePublisher({
      api: api as any,
      correlationId: 'publisher:device-1:display-1',
      createPeer: jest
        .fn()
        .mockReturnValueOnce(mediaPeer as any)
        .mockReturnValueOnce(controlPeer as any),
      onInput: async () => undefined,
      onPublished: source => {
        published.push(source.publisherSessionId);
      },
      onStateChange: state => states.push(state),
    });
    const videoTrack = { kind: 'video' };
    const mediaStream = {
      getVideoTracks: () => [videoTrack],
      getTracks: () => [videoTrack],
    } as any;

    const source = await publisher.connect(mediaStream);

    expect(source).toEqual({
      publisherSessionId: 'publisher-session',
      videoTrackName: 'aglit-remote-desktop-video',
    });
    expect(published).toEqual(['publisher-session']);
    expect(states).toEqual(['connecting', 'connected']);
    await (publisher as any).ensureControlPlane();
    expect(api.establishDataChannelTransport).toHaveBeenCalledWith({
      sessionId: 'publisher-control-session',
      sessionDescription: offer,
    });
    expect(controlPeer.createOffer).toHaveBeenCalledTimes(1);
    expect(controlPeer.createAnswer).toHaveBeenCalledTimes(1);
    expect(api.renegotiate).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'publisher-control-session' })
    );
    expect(mediaPeer.createDataChannel).not.toHaveBeenCalled();
    expect(mediaPeer.addTransceiver).toHaveBeenCalledWith(
      videoTrack,
      expect.objectContaining({
        direction: 'sendonly',
        sendEncodings: [{ maxBitrate: 10_000_000, maxFramerate: 24 }],
      })
    );
  });

  it('reports the replacement publisher session after reconnecting', async () => {
    const published: string[] = [];
    const offer = { type: 'offer' as const, sdp: 'offer-sdp' };
    const answer = { type: 'answer' as const, sdp: 'answer-sdp' };
    const makePeer = () => ({
      iceGatheringState: 'complete',
      connectionState: 'new',
      localDescription: offer,
      addEventListener: jest.fn(),
      addTransceiver: jest.fn(() => ({ mid: '0' })),
      createOffer: jest.fn(async () => offer),
      createAnswer: jest.fn(async () => answer),
      setLocalDescription: jest.fn(async () => undefined),
      setRemoteDescription: jest.fn(async () => undefined),
      createDataChannel: jest.fn(() => ({
        addEventListener: jest.fn(),
        close: jest.fn(),
      })),
      close: jest.fn(),
      getSenders: jest.fn(() => []),
    });
    const api = {
      createSession: jest
        .fn()
        .mockResolvedValueOnce({ sessionId: 'publisher-session-1' })
        .mockResolvedValueOnce({ sessionId: 'publisher-control-session' })
        .mockResolvedValueOnce({ sessionId: 'publisher-session-2' }),
      closeSession: jest.fn(async () => undefined),
      addTracks: jest.fn(async () => ({ sessionDescription: answer, tracks: [] })),
      establishDataChannelTransport: jest.fn(async () => ({
        requiresImmediateRenegotiation: true,
        sessionDescription: offer,
      })),
      addDataChannels: jest.fn(async () => ({
        dataChannels: [
          { dataChannelName: 'aglit-remote-desktop-cursor-v1', id: 1, location: 'local' },
          { dataChannelName: 'aglit-remote-desktop-input-v1', id: 2, location: 'local' },
        ],
      })),
      renegotiate: jest.fn(async () => undefined),
    };
    const publisher = new CloudflareRealtimePublisher({
      api: api as any,
      correlationId: 'publisher:device-1:display-1',
      createPeer: jest.fn(() => makePeer() as any),
      onInput: async () => undefined,
      onPublished: source => published.push(source.publisherSessionId),
    });
    const videoTrack = { kind: 'video' };
    const mediaStream = {
      getVideoTracks: () => [videoTrack],
      getTracks: () => [videoTrack],
    } as any;

    await publisher.connect(mediaStream);
    await Promise.resolve();
    await (publisher as any).connectInternal(true);

    expect(published).toEqual(['publisher-session-1', 'publisher-session-2']);
    expect(api.closeSession).toHaveBeenCalledWith('publisher-session-1');
  });

  it('keeps multiple viewer channels attached and only dispatches the controlling account', async () => {
    const offer = { type: 'offer' as const, sdp: 'offer-sdp' };
    const answer = { type: 'answer' as const, sdp: 'answer-sdp' };
    let nextChannelId = 7;
    const channels: Array<{
      id: number;
      readyState: string;
      send: jest.Mock;
      close: jest.Mock;
      listeners: Map<string, Array<(event: { data: string }) => void>>;
      addEventListener: jest.Mock;
      emit: (type: string, event?: { data: string }) => void;
    }> = [];
    const peer = {
      iceGatheringState: 'complete',
      connectionState: 'connected',
      localDescription: offer,
      addEventListener: jest.fn(),
      addTransceiver: jest.fn(() => ({ mid: '0' })),
      createOffer: jest.fn(async () => offer),
      createAnswer: jest.fn(async () => answer),
      setLocalDescription: jest.fn(async () => undefined),
      setRemoteDescription: jest.fn(async () => undefined),
      createDataChannel: jest.fn(() => {
        const channel = {
          id: nextChannelId++,
          readyState: 'open',
          send: jest.fn(),
          close: jest.fn(),
          listeners: new Map<string, Array<(event: { data: string }) => void>>(),
          addEventListener: jest.fn((type: string, listener: (event: { data: string }) => void) => {
            channel.listeners.set(type, [...(channel.listeners.get(type) ?? []), listener]);
          }),
          emit(type: string, event: { data: string } = { data: '' }) {
            for (const listener of channel.listeners.get(type) ?? []) {
              listener(event);
            }
          },
        };
        channels.push(channel);
        return channel;
      }),
      close: jest.fn(),
      getSenders: jest.fn(() => []),
    };
    const api = {
      createSession: jest.fn(async () => ({ sessionId: 'publisher-session' })),
      addTracks: jest.fn(async () => ({
        requiresImmediateRenegotiation: false,
        sessionDescription: answer,
        tracks: [],
      })),
      establishDataChannelTransport: jest.fn(async () => ({
        requiresImmediateRenegotiation: false,
        sessionDescription: answer,
      })),
      addDataChannels: jest.fn(async () => ({
        dataChannels: [
          { dataChannelName: 'aglit-remote-desktop-cursor-v1', id: 1, location: 'local' },
          { dataChannelName: 'aglit-remote-desktop-input-v1', id: 2, location: 'local' },
        ],
      })),
      renegotiate: jest.fn(async () => undefined),
      closeSession: jest.fn(async () => undefined),
    };
    const onInput = jest.fn(async () => undefined);
    const publisher = new CloudflareRealtimePublisher({
      api: api as any,
      correlationId: 'publisher:device-1:display-1',
      createPeer: jest.fn(() => peer as any),
      onInput,
    });
    const videoTrack = { kind: 'video' };
    await publisher.connect({
      getVideoTracks: () => [videoTrack],
      getTracks: () => [videoTrack],
    } as any);

    await publisher.attachViewerInput('viewer-a');
    await publisher.attachViewerInput('viewer-b');
    const ownerChannel = channels[channels.length - 2]!;
    const otherChannel = channels[channels.length - 1]!;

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
    ownerChannel.emit('message', { data: JSON.stringify({ type: 'click', x: 1, y: 2 }) });
    otherChannel.emit('message', { data: JSON.stringify({ type: 'click', x: 3, y: 4 }) });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(onInput).toHaveBeenCalledWith({ type: 'click', x: 1, y: 2 }, 'viewer-a');
    expect(onInput).not.toHaveBeenCalledWith({ type: 'click', x: 3, y: 4 }, 'viewer-b');
    expect(publisher.hasViewerInput('viewer-a')).toBe(true);
    expect(publisher.hasViewerInput('viewer-b')).toBe(true);

    otherChannel.emit('message', {
      data: JSON.stringify({ type: 'takeControl', sentAt: Date.now(), email: 'maya@aglit.ai' }),
    });
    otherChannel.emit('message', { data: JSON.stringify({ type: 'click', x: 8, y: 9 }) });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(onInput).toHaveBeenCalledWith({ type: 'click', x: 8, y: 9 }, 'viewer-b');
    expect(
      ownerChannel.send.mock.calls.some(([value]) => {
        try {
          const parsed = JSON.parse(String(value));
          return parsed.type === 'inputControlState' && parsed.hasControl === false;
        } catch {
          return false;
        }
      })
    ).toBe(true);
  });

  it('transfers exclusive control even when Take control omits email', async () => {
    const offer = { type: 'offer' as const, sdp: 'offer-sdp' };
    const answer = { type: 'answer' as const, sdp: 'answer-sdp' };
    let nextChannelId = 20;
    const channels: Array<{
      readyState: string;
      send: jest.Mock;
      close: jest.Mock;
      listeners: Map<string, Array<(event: { data: string }) => void>>;
      addEventListener: jest.Mock;
      emit: (type: string, event?: { data: string }) => void;
    }> = [];
    const peer = {
      iceGatheringState: 'complete',
      connectionState: 'connected',
      localDescription: offer,
      addEventListener: jest.fn(),
      addTransceiver: jest.fn(() => ({ mid: '0' })),
      createOffer: jest.fn(async () => offer),
      createAnswer: jest.fn(async () => answer),
      setLocalDescription: jest.fn(async () => undefined),
      setRemoteDescription: jest.fn(async () => undefined),
      createDataChannel: jest.fn(() => {
        const channel = {
          id: nextChannelId++,
          readyState: 'open',
          send: jest.fn(),
          close: jest.fn(),
          listeners: new Map<string, Array<(event: { data: string }) => void>>(),
          addEventListener: jest.fn((type: string, listener: (event: { data: string }) => void) => {
            channel.listeners.set(type, [...(channel.listeners.get(type) ?? []), listener]);
          }),
          emit(type: string, event: { data: string } = { data: '' }) {
            for (const listener of channel.listeners.get(type) ?? []) {
              listener(event);
            }
          },
        };
        channels.push(channel);
        return channel;
      }),
      close: jest.fn(),
      getSenders: jest.fn(() => []),
    };
    const api = {
      createSession: jest.fn(async () => ({ sessionId: 'publisher-session' })),
      addTracks: jest.fn(async () => ({
        requiresImmediateRenegotiation: false,
        sessionDescription: answer,
        tracks: [],
      })),
      establishDataChannelTransport: jest.fn(async () => ({
        requiresImmediateRenegotiation: false,
        sessionDescription: answer,
      })),
      addDataChannels: jest.fn(async () => ({
        dataChannels: [
          { dataChannelName: 'aglit-remote-desktop-cursor-v1', id: 1, location: 'local' },
          { dataChannelName: 'aglit-remote-desktop-input-v1', id: 2, location: 'local' },
        ],
      })),
      renegotiate: jest.fn(async () => undefined),
      closeSession: jest.fn(async () => undefined),
    };
    const onInput = jest.fn(async () => undefined);
    const publisher = new CloudflareRealtimePublisher({
      api: api as any,
      correlationId: 'publisher:device-1:display-1',
      createPeer: jest.fn(() => peer as any),
      onInput,
    });
    const videoTrack = { kind: 'video' };
    await publisher.connect({
      getVideoTracks: () => [videoTrack],
      getTracks: () => [videoTrack],
    } as any);
    await publisher.attachViewerInput('viewer-a');
    await publisher.attachViewerInput('viewer-b');
    const ownerChannel = channels[channels.length - 2]!;
    const otherChannel = channels[channels.length - 1]!;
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
    otherChannel.emit('message', {
      data: JSON.stringify({ type: 'takeControl', sentAt: Date.now() }),
    });
    otherChannel.emit('message', { data: JSON.stringify({ type: 'move', x: 11, y: 12 }) });
    ownerChannel.emit('message', { data: JSON.stringify({ type: 'move', x: 21, y: 22 }) });
    await Promise.resolve();
    await Promise.resolve();

    expect(onInput).toHaveBeenCalledWith({ type: 'move', x: 11, y: 12 }, 'viewer-b');
    expect(onInput).not.toHaveBeenCalledWith({ type: 'move', x: 21, y: 22 }, 'viewer-a');
    expect(
      otherChannel.send.mock.calls.some(([value]) => {
        try {
          const parsed = JSON.parse(String(value));
          return parsed.type === 'inputControlState' && parsed.hasControl === true;
        } catch {
          return false;
        }
      })
    ).toBe(true);
    expect(
      ownerChannel.send.mock.calls.some(([value]) => {
        try {
          const parsed = JSON.parse(String(value));
          return (
            parsed.type === 'inputControlState' &&
            parsed.hasControl === false &&
            parsed.ownerEmail === 'maya@aglit.ai'
          );
        } catch {
          return false;
        }
      })
    ).toBe(true);
  });

  it('lets the original account move the mouse after remounting beside another employee', async () => {
    const offer = { type: 'offer' as const, sdp: 'offer-sdp' };
    const answer = { type: 'answer' as const, sdp: 'answer-sdp' };
    let nextChannelId = 30;
    const channels: Array<{
      readyState: string;
      send: jest.Mock;
      close: jest.Mock;
      listeners: Map<string, Array<(event: { data: string }) => void>>;
      addEventListener: jest.Mock;
      emit: (type: string, event?: { data: string }) => void;
    }> = [];
    const peer = {
      iceGatheringState: 'complete',
      connectionState: 'connected',
      localDescription: offer,
      addEventListener: jest.fn(),
      addTransceiver: jest.fn(() => ({ mid: '0' })),
      createOffer: jest.fn(async () => offer),
      createAnswer: jest.fn(async () => answer),
      setLocalDescription: jest.fn(async () => undefined),
      setRemoteDescription: jest.fn(async () => undefined),
      createDataChannel: jest.fn(() => {
        const channel = {
          id: nextChannelId++,
          readyState: 'open',
          send: jest.fn(),
          close: jest.fn(),
          listeners: new Map<string, Array<(event: { data: string }) => void>>(),
          addEventListener: jest.fn((type: string, listener: (event: { data: string }) => void) => {
            channel.listeners.set(type, [...(channel.listeners.get(type) ?? []), listener]);
          }),
          emit(type: string, event: { data: string } = { data: '' }) {
            for (const listener of channel.listeners.get(type) ?? []) {
              listener(event);
            }
          },
        };
        channels.push(channel);
        return channel;
      }),
      close: jest.fn(),
      getSenders: jest.fn(() => []),
    };
    const api = {
      createSession: jest.fn(async () => ({ sessionId: 'publisher-session' })),
      addTracks: jest.fn(async () => ({
        requiresImmediateRenegotiation: false,
        sessionDescription: answer,
        tracks: [],
      })),
      establishDataChannelTransport: jest.fn(async () => ({
        requiresImmediateRenegotiation: false,
        sessionDescription: answer,
      })),
      addDataChannels: jest.fn(async () => ({
        dataChannels: [
          { dataChannelName: 'aglit-remote-desktop-cursor-v1', id: 1, location: 'local' },
          { dataChannelName: 'aglit-remote-desktop-input-v1', id: 2, location: 'local' },
        ],
      })),
      renegotiate: jest.fn(async () => undefined),
      closeSession: jest.fn(async () => undefined),
    };
    const onInput = jest.fn(async () => undefined);
    const publisher = new CloudflareRealtimePublisher({
      api: api as any,
      correlationId: 'publisher:device-1:display-1',
      createPeer: jest.fn(() => peer as any),
      onInput,
    });
    const videoTrack = { kind: 'video' };
    await publisher.connect({
      getVideoTracks: () => [videoTrack],
      getTracks: () => [videoTrack],
    } as any);
    await publisher.attachViewerInput('viewer-a');
    await publisher.attachViewerInput('viewer-b');
    const ownerChannel = channels[channels.length - 2]!;
    const otherChannel = channels[channels.length - 1]!;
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
    otherChannel.emit('message', { data: JSON.stringify({ type: 'move', x: 5, y: 6 }) });
    await Promise.resolve();
    await Promise.resolve();
    expect(onInput).toHaveBeenCalledWith({ type: 'move', x: 5, y: 6 }, 'viewer-b');

    await publisher.attachViewerInput('viewer-a-reconnect');
    const reconnectChannel = channels[channels.length - 1]!;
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

    expect(onInput).toHaveBeenCalledWith({ type: 'move', x: 8, y: 9 }, 'viewer-a-reconnect');
    expect(onInput).not.toHaveBeenCalledWith({ type: 'move', x: 3, y: 4 }, 'viewer-b');
  });

  it('keeps a hello-attached viewer across an empty orchestration prune', async () => {
    const offer = { type: 'offer' as const, sdp: 'offer-sdp' };
    const answer = { type: 'answer' as const, sdp: 'answer-sdp' };
    const channels: Array<{
      readyState: string;
      send: jest.Mock;
      close: jest.Mock;
      listeners: Map<string, Array<(event: { data: string }) => void>>;
      addEventListener: jest.Mock;
      emit: (type: string, event?: { data: string }) => void;
    }> = [];
    const peer = {
      iceGatheringState: 'complete',
      connectionState: 'connected',
      localDescription: offer,
      addEventListener: jest.fn(),
      addTransceiver: jest.fn(() => ({ mid: '0' })),
      createOffer: jest.fn(async () => offer),
      createAnswer: jest.fn(async () => answer),
      setLocalDescription: jest.fn(async () => undefined),
      setRemoteDescription: jest.fn(async () => undefined),
      createDataChannel: jest.fn(() => {
        const channel = {
          readyState: 'open',
          send: jest.fn(),
          close: jest.fn(),
          listeners: new Map<string, Array<(event: { data: string }) => void>>(),
          addEventListener: jest.fn((type: string, listener: (event: { data: string }) => void) => {
            channel.listeners.set(type, [...(channel.listeners.get(type) ?? []), listener]);
          }),
          emit(type: string, event: { data: string } = { data: '' }) {
            for (const listener of channel.listeners.get(type) ?? []) {
              listener(event);
            }
          },
        };
        channels.push(channel);
        return channel;
      }),
      close: jest.fn(),
      getSenders: jest.fn(() => []),
    };
    const api = {
      createSession: jest.fn(async () => ({ sessionId: 'publisher-session' })),
      addTracks: jest.fn(async () => ({
        requiresImmediateRenegotiation: false,
        sessionDescription: answer,
        tracks: [],
      })),
      establishDataChannelTransport: jest.fn(async () => ({
        requiresImmediateRenegotiation: false,
        sessionDescription: answer,
      })),
      addDataChannels: jest.fn(async () => ({
        dataChannels: [
          { dataChannelName: 'aglit-remote-desktop-cursor-v1', id: 1, location: 'local' },
          { dataChannelName: 'aglit-remote-desktop-input-v1', id: 2, location: 'local' },
        ],
      })),
      renegotiate: jest.fn(async () => undefined),
      closeSession: jest.fn(async () => undefined),
    };
    const publisher = new CloudflareRealtimePublisher({
      api: api as any,
      correlationId: 'publisher:device-1:display-1',
      createPeer: jest.fn(() => peer as any),
      onInput: async () => undefined,
    });
    const videoTrack = { kind: 'video' };
    await publisher.connect({
      getVideoTracks: () => [videoTrack],
      getTracks: () => [videoTrack],
    } as any);
    await publisher.attachViewerInput('stream-only');
    const inputChannel = channels[channels.length - 1]!;
    inputChannel.emit('message', {
      data: JSON.stringify({
        type: 'inputControlHello',
        protocolVersion: 2,
        sentAt: Date.now(),
        viewerSessionId: 'hello-viewer',
        email: 'allen@aglit.ai',
      }),
    });

    expect(publisher.hasViewerInput('hello-viewer')).toBe(true);
    publisher.pruneViewerInputs(new Set());
    expect(publisher.hasViewerInput('hello-viewer')).toBe(true);
    expect(publisher.listAttachedViewerInputs()).toEqual(
      expect.arrayContaining(['hello-viewer'])
    );
  });
});
