import { CloudflareRealtimePublisher } from './cloudflareRealtimePublisher';

describe('CloudflareRealtimePublisher', () => {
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
});
