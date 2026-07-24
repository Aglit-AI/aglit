import { CloudflareRealtimePublisher } from './cloudflareRealtimePublisher';

describe('CloudflareRealtimePublisher', () => {
  it('acknowledges an attached input channel that is already open', async () => {
    const send = jest.fn();
    const channel = {
      readyState: 'open',
      send,
      addEventListener: jest.fn(),
    };
    const controlPeer = {
      createDataChannel: jest.fn(() => channel),
    };
    const api = {
      addDataChannels: jest.fn(async () => ({
        dataChannels: [
          { dataChannelName: 'aglit-remote-desktop-input-v1', id: 7, location: 'remote' },
        ],
      })),
    };
    const publisher = new CloudflareRealtimePublisher({
      api: api as any,
      correlationId: 'publisher:device-1:display-1',
      onInput: async () => undefined,
    });
    Object.assign(publisher as any, {
      controlPeer,
      controlSessionId: 'publisher-control-session',
    });

    await publisher.attachViewerInput('viewer-session');

    expect(send).toHaveBeenCalledWith('ack');
    expect(channel.addEventListener).not.toHaveBeenCalledWith(
      'open',
      expect.any(Function),
      expect.anything()
    );
  });

  it('rejects a remote attachment that has no negotiated channel id', async () => {
    const controlPeer = { createDataChannel: jest.fn() };
    const publisher = new CloudflareRealtimePublisher({
      api: {
        addDataChannels: jest.fn(async () => ({
          dataChannels: [
            {
              dataChannelName: 'aglit-remote-desktop-input-v1',
              location: 'remote',
              sessionId: 'viewer-session',
            },
          ],
        })),
      } as any,
      correlationId: 'publisher:device-1:display-1',
      onInput: async () => undefined,
    });
    Object.assign(publisher as any, {
      controlPeer,
      controlSessionId: 'publisher-control-session',
    });

    await expect(publisher.attachViewerInput('viewer-session')).rejects.toThrow(
      'did not return a valid viewer input channel id'
    );
    expect(controlPeer.createDataChannel).not.toHaveBeenCalled();
  });

  it('coalesces concurrent attachment attempts for the same exact viewer', async () => {
    let resolveChannel!: (value: unknown) => void;
    const addDataChannels = jest.fn(() => new Promise(resolve => (resolveChannel = resolve)));
    const channel = {
      readyState: 'open',
      send: jest.fn(),
      addEventListener: jest.fn(),
    };
    const controlPeer = { createDataChannel: jest.fn(() => channel) };
    const publisher = new CloudflareRealtimePublisher({
      api: { addDataChannels } as any,
      correlationId: 'publisher:device-1:display-1',
      onInput: async () => undefined,
    });
    Object.assign(publisher as any, {
      controlPeer,
      controlSessionId: 'publisher-control-session',
    });

    const first = publisher.attachViewerInput('viewer-session');
    const second = publisher.attachViewerInput('viewer-session');
    await Promise.resolve();
    expect(addDataChannels).toHaveBeenCalledTimes(1);
    resolveChannel({
      dataChannels: [
        { dataChannelName: 'aglit-remote-desktop-input-v1', id: 7, location: 'remote' },
      ],
    });

    await Promise.all([first, second]);
    expect(controlPeer.createDataChannel).toHaveBeenCalledTimes(1);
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
    await Promise.resolve();
    await Promise.resolve();
    expect(api.establishDataChannelTransport).toHaveBeenCalledWith({
      sessionId: 'publisher-control-session',
    });
    expect(controlPeer.createOffer).not.toHaveBeenCalled();
    expect(controlPeer.createAnswer).toHaveBeenCalledTimes(1);
    expect(api.renegotiate).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'publisher-control-session' })
    );
    expect(mediaPeer.createDataChannel).not.toHaveBeenCalled();
    expect(mediaPeer.addTransceiver).toHaveBeenCalledWith(
      videoTrack,
      expect.objectContaining({
        direction: 'sendonly',
        sendEncodings: [{ maxBitrate: 12_000_000, maxFramerate: 30 }],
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
      addDataChannels: jest.fn(async () => ({ dataChannels: [] })),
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
});
