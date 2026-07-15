import { CloudflareRealtimePublisher } from './cloudflareRealtimePublisher';

describe('CloudflareRealtimePublisher', () => {
  it('publishes video without mutating the media peer for control negotiation', async () => {
    const states: string[] = [];
    const published: string[] = [];
    let establishStarted = false;
    const offer = { type: 'offer' as const, sdp: 'offer-sdp' };
    const answer = { type: 'answer' as const, sdp: 'answer-sdp' };
    const peer = {
      iceGatheringState: 'complete',
      connectionState: 'new',
      localDescription: offer,
      addEventListener: jest.fn(),
      addTransceiver: jest.fn(() => ({ mid: '0' })),
      createOffer: jest.fn(async () => offer),
      setLocalDescription: jest.fn(async () => undefined),
      setRemoteDescription: jest.fn(async () => undefined),
      createDataChannel: jest.fn(() => ({
        addEventListener: jest.fn(),
        close: jest.fn(),
      })),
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
      establishDataChannelTransport: jest.fn(() => {
        establishStarted = true;
        throw new Error('control transport should stay disabled');
      }),
      addDataChannels: jest.fn(async () => ({ dataChannels: [] })),
      renegotiate: jest.fn(async () => undefined),
    };
    const publisher = new CloudflareRealtimePublisher({
      api: api as any,
      correlationId: 'publisher:device-1:display-1',
      createPeer: () => peer as any,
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
    expect(establishStarted).toBe(false);
    expect(peer.addTransceiver).toHaveBeenCalledWith(
      videoTrack,
      expect.objectContaining({
        direction: 'sendonly',
        sendEncodings: [{ maxBitrate: 12_000_000, maxFramerate: 30 }],
      })
    );
  });
});
