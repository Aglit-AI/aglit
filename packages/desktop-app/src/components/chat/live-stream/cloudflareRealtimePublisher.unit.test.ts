import {
  CloudflareRealtimePublisher,
  waitForCloudflarePublisherMediaConnection,
} from './cloudflareRealtimePublisher';

describe('CloudflareRealtimePublisher', () => {
  it('does not pass the publisher readiness gate before its media peer connects', async () => {
    const listeners = new Set<() => void>();
    const peer = {
      connectionState: 'new',
      getStats: jest.fn(),
      addEventListener: (_name: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_name: string, listener: () => void) => listeners.delete(listener),
    };
    let ready = false;
    const readiness = waitForCloudflarePublisherMediaConnection(peer as any, 1_000).then(() => {
      ready = true;
    });

    await Promise.resolve();
    expect(ready).toBe(false);
    peer.connectionState = 'connected';
    for (const listener of listeners) listener();
    await readiness;
    expect(ready).toBe(true);
  });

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
      connectionState: 'connected',
      iceGatheringState: 'complete',
      localDescription: offer,
      addEventListener: jest.fn(),
      addTransceiver: jest.fn(() => ({ mid: '0' })),
      createDataChannel: jest.fn(() => channel),
      createOffer: jest.fn(async () => offer),
      createAnswer: jest.fn(async () => answer),
      setLocalDescription: jest.fn(async () => undefined),
      setRemoteDescription: jest.fn(async () => undefined),
      close: jest.fn(),
      getSenders: jest.fn(() => []),
    };
    const api = {
      createSession: jest.fn(async () => ({ sessionId: 'publisher-session' })),
      addTracks: jest.fn(async () => ({ sessionDescription: answer, tracks: [] })),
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
      renegotiate: jest.fn(async () => undefined),
      closeSession: jest.fn(async () => undefined),
    };
    const publisher = new CloudflareRealtimePublisher({
      api: api as any,
      correlationId: 'publisher:device-1:display-1',
      createPeer: jest.fn(() => inputPeer as any),
      onInput: async () => undefined,
    });

    const videoTrack = { kind: 'video' };
    await publisher.connect({
      getVideoTracks: () => [videoTrack],
      getTracks: () => [videoTrack],
    } as any);
    await publisher.attachViewerInput('viewer-session');

    expect(send).toHaveBeenCalledWith('ack');
    expect(send).toHaveBeenCalledWith(expect.stringContaining('"type":"inputControlReady"'));
    expect(api.addDataChannels).toHaveBeenCalledWith({
      sessionId: 'publisher-session',
      dataChannels: [
        {
          location: 'local',
          dataChannelName: 'aglit-remote-desktop-cursor-v1',
        },
        {
          location: 'local',
          dataChannelName: 'aglit-remote-desktop-input-v1',
        },
      ],
    });
    expect(api.establishDataChannelTransport.mock.invocationCallOrder[0]).toBeLessThan(
      api.addDataChannels.mock.invocationCallOrder[0]
    );
    expect(api.establishDataChannelTransport).toHaveBeenCalledTimes(1);
    expect(inputPeer.createDataChannel).toHaveBeenNthCalledWith(1, 'server-events');
    expect(inputPeer.createDataChannel).toHaveBeenNthCalledWith(
      3,
      'aglit-remote-desktop-input-v1',
      { negotiated: true, id: 2, ordered: true }
    );
    expect(channel.addEventListener).not.toHaveBeenCalledWith(
      'open',
      expect.any(Function),
      expect.anything()
    );
  });

  it('keeps viewer leases on one shared peer and prunes expired leases', async () => {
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
        addEventListener: jest.fn(),
        addTransceiver: jest.fn(() => ({ mid: '0' })),
        createDataChannel: jest.fn(() => channel),
        createOffer: jest.fn(async () => offer),
        createAnswer: jest.fn(async () => answer),
        setLocalDescription: jest.fn(async () => undefined),
        setRemoteDescription: jest.fn(async () => undefined),
        close: jest.fn(),
        getSenders: jest.fn(() => []),
      };
      channels.push(channel);
      peers.push(peer);
      return peer as any;
    });
    const api = {
      createSession: jest.fn(async () => ({ sessionId: 'publisher-session' })),
      addTracks: jest.fn(async () => ({ sessionDescription: answer, tracks: [] })),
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
      renegotiate: jest.fn(async () => undefined),
      closeSession: jest.fn(async () => undefined),
    };
    const publisher = new CloudflareRealtimePublisher({
      api: api as any,
      correlationId: 'publisher:device-1:display-1',
      createPeer,
      onInput: async () => undefined,
    });

    const videoTrack = { kind: 'video' };
    await publisher.connect({
      getVideoTracks: () => [videoTrack],
      getTracks: () => [videoTrack],
    } as any);
    for (let viewer = 1; viewer <= 9; viewer += 1) {
      await publisher.attachViewerInput(`viewer-${viewer}`);
    }

    expect(publisher.hasViewerInput('viewer-1')).toBe(true);
    expect(publisher.hasViewerInput('viewer-9')).toBe(true);
    expect(createPeer).toHaveBeenCalledTimes(1);
    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(peers[0]?.close).not.toHaveBeenCalled();
    expect(api.closeSession).not.toHaveBeenCalled();

    for (const viewerSessionId of publisher.listAttachedViewerInputs()) {
      (publisher as any).viewerLastSeenAt.set(viewerSessionId, 0);
    }
    publisher.pruneViewerInputs(new Set(['viewer-9']));
    for (let viewer = 1; viewer <= 8; viewer += 1) {
      expect(publisher.hasViewerInput(`viewer-${viewer}`)).toBe(false);
    }
    expect(publisher.hasViewerInput('viewer-9')).toBe(true);
    expect(api.closeSession).not.toHaveBeenCalled();
    expect(channels.every(sharedChannel => sharedChannel.close.mock.calls.length === 0)).toBe(true);
  });

  it('replaces one terminal viewer channel and removes it when the replacement closes', async () => {
    const closeListeners = new Set<() => void>();
    const staleChannel = {
      readyState: 'closed',
      send: jest.fn(),
      addEventListener: jest.fn(),
      close: jest.fn(),
    };
    const replacementChannel = {
      readyState: 'open',
      send: jest.fn(),
      addEventListener: jest.fn((name: string, listener: () => void) => {
        if (name === 'close') closeListeners.add(listener);
      }),
      close: jest.fn(),
    };
    const inputChannel = {
      readyState: 'open',
      send: jest.fn(),
      addEventListener: jest.fn(),
      close: jest.fn(),
    };
    const api = {
      addDataChannels: jest.fn(async () => ({
        dataChannels: [
          {
            dataChannelName: 'aglit-remote-desktop-viewer-input-v1',
            id: 7,
            location: 'remote',
          },
        ],
      })),
    };
    const peer = {
      createDataChannel: jest.fn(() => replacementChannel),
    };
    const publisher = new CloudflareRealtimePublisher({
      api: api as any,
      correlationId: 'publisher:device-1:display-1',
      createPeer: jest.fn(),
      onInput: async () => undefined,
    });
    Object.assign(publisher as any, {
      peer,
      sessionId: 'publisher-session',
      cursorChannel: inputChannel,
      inputChannel,
    });
    (publisher as any).viewerInputChannels.set('viewer-session', staleChannel);
    (publisher as any).attachedViewers.add('viewer-session');

    await publisher.attachViewerInput('viewer-session');

    expect(staleChannel.close).toHaveBeenCalledTimes(1);
    expect(api.addDataChannels).toHaveBeenCalledTimes(1);
    expect(peer.createDataChannel).toHaveBeenCalledWith(
      'aglit-remote-desktop-viewer-input-v1:viewer-session',
      { negotiated: true, id: 7, ordered: true }
    );
    expect(publisher.listAttachedViewerInputs()).toEqual(['viewer-session']);

    replacementChannel.readyState = 'closed';
    for (const listener of closeListeners) listener();

    expect(replacementChannel.close).toHaveBeenCalledTimes(1);
    expect(publisher.listAttachedViewerInputs()).toEqual([]);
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
      connectionState: 'connected',
      iceGatheringState: 'complete',
      localDescription: offer,
      addEventListener: jest.fn(),
      addTransceiver: jest.fn(() => ({ mid: '0' })),
      createDataChannel: jest.fn(() => channel),
      createOffer: jest.fn(async () => offer),
      createAnswer: jest.fn(async () => answer),
      setLocalDescription: jest.fn(async () => undefined),
      setRemoteDescription: jest.fn(async () => undefined),
      close: jest.fn(),
      getSenders: jest.fn(() => []),
    };
    const api = {
      createSession: jest.fn(async () => ({ sessionId: 'publisher-session' })),
      addTracks: jest.fn(async () => ({ sessionDescription: answer, tracks: [] })),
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
      renegotiate: jest.fn(async () => undefined),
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

    const videoTrack = { kind: 'video' };
    await publisher.connect({
      getVideoTracks: () => [videoTrack],
      getTracks: () => [videoTrack],
    } as any);
    await publisher.attachViewerInput('viewer-session');
    const onMessage = listeners.get('message');
    expect(onMessage).toBeDefined();
    onMessage?.({
      data: JSON.stringify({ type: 'type', text: 'a', viewerSessionId: 'viewer-session' }),
    });
    onMessage?.({
      data: JSON.stringify({ type: 'type', text: 'b', viewerSessionId: 'viewer-session' }),
    });
    onMessage?.({
      data: JSON.stringify({ type: 'key', key: 'backspace', viewerSessionId: 'viewer-session' }),
    });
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

  it('publishes video and control through one durable peer and session', async () => {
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
    const api = {
      createSession: jest.fn(async () => ({ sessionId: 'publisher-session' })),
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
      createPeer: jest.fn(() => mediaPeer as any),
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
      sessionId: 'publisher-session',
      sessionDescription: offer,
    });
    expect(mediaPeer.createOffer).toHaveBeenCalledTimes(3);
    expect(mediaPeer.createAnswer).toHaveBeenCalledTimes(1);
    expect(api.renegotiate).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'publisher-session' })
    );
    expect(mediaPeer.createDataChannel).toHaveBeenCalledTimes(3);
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

  it('keeps the publisher connected while transient disconnect recovery is pending', () => {
    jest.useFakeTimers();
    try {
      const states: string[] = [];
      const publisher = new CloudflareRealtimePublisher({
        api: {} as any,
        correlationId: 'publisher:device-1:display-1',
        createPeer: jest.fn(),
        onInput: async () => undefined,
        onStateChange: state => states.push(state),
      });
      const reconnect = jest
        .spyOn(publisher as any, 'connectInternal')
        .mockResolvedValue(undefined);

      (publisher as any).scheduleReconnect(8_000, 'reconnect-retry');

      expect(states).toEqual([]);
      expect(reconnect).not.toHaveBeenCalled();

      jest.advanceTimersByTime(7_999);
      expect(states).toEqual([]);
      expect(reconnect).not.toHaveBeenCalled();

      jest.advanceTimersByTime(1);
      expect(reconnect).toHaveBeenCalledWith(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps multiple viewer leases on the shared channel and dispatches only the controller', async () => {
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
    const inputChannel = channels[channels.length - 1]!;

    inputChannel.emit('message', {
      data: JSON.stringify({
        type: 'inputControlHello',
        protocolVersion: 2,
        sentAt: Date.now(),
        email: 'allen@aglit.ai',
        viewerSessionId: 'viewer-a',
      }),
    });
    inputChannel.emit('message', {
      data: JSON.stringify({
        type: 'inputControlHello',
        protocolVersion: 2,
        sentAt: Date.now(),
        email: 'maya@aglit.ai',
        viewerSessionId: 'viewer-b',
      }),
    });
    inputChannel.emit('message', {
      data: JSON.stringify({ type: 'click', x: 1, y: 2, viewerSessionId: 'viewer-a' }),
    });
    inputChannel.emit('message', {
      data: JSON.stringify({ type: 'click', x: 3, y: 4, viewerSessionId: 'viewer-b' }),
    });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await new Promise(resolve => globalThis.setTimeout(resolve, 0));

    expect(onInput).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'click', x: 1, y: 2 }),
      'viewer-a'
    );
    expect(onInput).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'click', x: 3, y: 4 }),
      'viewer-b'
    );
    expect(publisher.hasViewerInput('viewer-a')).toBe(true);
    expect(publisher.hasViewerInput('viewer-b')).toBe(true);

    inputChannel.emit('message', {
      data: JSON.stringify({
        type: 'takeControl',
        sentAt: Date.now(),
        email: 'maya@aglit.ai',
        viewerSessionId: 'viewer-b',
      }),
    });
    inputChannel.emit('message', {
      data: JSON.stringify({ type: 'click', x: 8, y: 9, viewerSessionId: 'viewer-b' }),
    });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(onInput).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'click', x: 8, y: 9 }),
      'viewer-b'
    );
    expect(
      inputChannel.send.mock.calls.some(([value]) => {
        try {
          const parsed = JSON.parse(String(value));
          return parsed.type === 'inputControlState' && parsed.ownerViewerSessionId === 'viewer-b';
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
    const inputChannel = channels[channels.length - 1]!;
    inputChannel.emit('message', {
      data: JSON.stringify({
        type: 'inputControlHello',
        protocolVersion: 2,
        sentAt: Date.now(),
        email: 'allen@aglit.ai',
        viewerSessionId: 'viewer-a',
      }),
    });
    inputChannel.emit('message', {
      data: JSON.stringify({
        type: 'inputControlHello',
        protocolVersion: 2,
        sentAt: Date.now(),
        email: 'maya@aglit.ai',
        viewerSessionId: 'viewer-b',
      }),
    });
    inputChannel.emit('message', {
      data: JSON.stringify({
        type: 'takeControl',
        sentAt: Date.now(),
        viewerSessionId: 'viewer-b',
      }),
    });
    inputChannel.emit('message', {
      data: JSON.stringify({ type: 'move', x: 11, y: 12, viewerSessionId: 'viewer-b' }),
    });
    inputChannel.emit('message', {
      data: JSON.stringify({ type: 'move', x: 21, y: 22, viewerSessionId: 'viewer-a' }),
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(onInput).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'move', x: 11, y: 12 }),
      'viewer-b'
    );
    expect(onInput).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'move', x: 21, y: 22 }),
      'viewer-a'
    );
    expect(
      inputChannel.send.mock.calls.some(([value]) => {
        try {
          const parsed = JSON.parse(String(value));
          return parsed.type === 'inputControlState' && parsed.ownerViewerSessionId === 'viewer-b';
        } catch {
          return false;
        }
      })
    ).toBe(true);
    expect(
      inputChannel.send.mock.calls.some(([value]) => {
        try {
          const parsed = JSON.parse(String(value));
          return parsed.type === 'inputControlState' && parsed.ownerEmail === 'maya@aglit.ai';
        } catch {
          return false;
        }
      })
    ).toBe(true);
  });

  it('requires an explicit takeover when the original account remounts beside another viewer', async () => {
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
    const inputChannel = channels[channels.length - 1]!;
    inputChannel.emit('message', {
      data: JSON.stringify({
        type: 'inputControlHello',
        protocolVersion: 2,
        sentAt: Date.now(),
        email: 'allen@aglit.ai',
        viewerSessionId: 'viewer-a',
      }),
    });
    inputChannel.emit('message', {
      data: JSON.stringify({
        type: 'inputControlHello',
        protocolVersion: 2,
        sentAt: Date.now(),
        email: 'maya@aglit.ai',
        viewerSessionId: 'viewer-b',
      }),
    });
    (publisher as any).disposeViewerInput('viewer-a');
    inputChannel.emit('message', {
      data: JSON.stringify({ type: 'move', x: 5, y: 6, viewerSessionId: 'viewer-b' }),
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(onInput).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'move', x: 5, y: 6 }),
      'viewer-b'
    );
    onInput.mockClear();

    await publisher.attachViewerInput('viewer-a-reconnect');
    inputChannel.emit('message', {
      data: JSON.stringify({
        type: 'inputControlHello',
        protocolVersion: 2,
        sentAt: Date.now(),
        email: 'allen@aglit.ai',
        viewerSessionId: 'viewer-a-reconnect',
      }),
    });
    inputChannel.emit('message', {
      data: JSON.stringify({
        type: 'move',
        x: 8,
        y: 9,
        viewerSessionId: 'viewer-a-reconnect',
      }),
    });
    inputChannel.emit('message', {
      data: JSON.stringify({ type: 'move', x: 3, y: 4, viewerSessionId: 'viewer-b' }),
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(onInput).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'move', x: 8, y: 9 }),
      'viewer-a-reconnect'
    );
    expect(onInput).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'move', x: 3, y: 4 }),
      'viewer-b'
    );

    onInput.mockClear();
    inputChannel.emit('message', {
      data: JSON.stringify({
        type: 'takeControl',
        sentAt: Date.now(),
        email: 'allen@aglit.ai',
        viewerSessionId: 'viewer-a-reconnect',
      }),
    });
    inputChannel.emit('message', {
      data: JSON.stringify({
        type: 'move',
        x: 10,
        y: 11,
        viewerSessionId: 'viewer-a-reconnect',
      }),
    });
    inputChannel.emit('message', {
      data: JSON.stringify({ type: 'move', x: 12, y: 13, viewerSessionId: 'viewer-b' }),
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(onInput).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'move', x: 10, y: 11 }),
      'viewer-a-reconnect'
    );
    expect(onInput).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'move', x: 12, y: 13 }),
      'viewer-b'
    );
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
    expect(publisher.listAttachedViewerInputs()).toEqual(expect.arrayContaining(['hello-viewer']));
  });
});
