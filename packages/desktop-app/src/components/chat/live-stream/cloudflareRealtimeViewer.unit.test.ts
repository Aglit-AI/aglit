import { CloudflareRealtimeViewer } from './cloudflareRealtimeViewer';

class TestDataChannel {
  bufferedAmount = 0;
  readyState: RTCDataChannelState = 'open';
  close = jest.fn(() => {
    this.readyState = 'closed';
  });
  send = jest.fn();
  addEventListener = jest.fn();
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

describe('CloudflareRealtimeViewer control plane', () => {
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
      renegotiate: jest.fn(async () => undefined),
      establishDataChannelTransport: jest.fn(async () => ({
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
      attempt < 10 && viewer.inputTransport.readyState !== 'open';
      attempt += 1
    ) {
      await Promise.resolve();
    }
    expect(viewer.inputTransport.readyState).toBe('open');
    await viewer.close();

    expect(mediaPeer.createDataChannel).not.toHaveBeenCalled();
    expect(controlPeer.channels.map(item => item.label)).toEqual(['aglit-remote-desktop-input-v1']);
    expect(api.establishDataChannelTransport).toHaveBeenCalledWith({
      sessionId: 'viewer-control',
    });
    expect(controlPeer.createOffer).not.toHaveBeenCalled();
    expect(controlPeer.createAnswer).toHaveBeenCalledTimes(1);
    expect(api.renegotiate).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'viewer-control' })
    );
    expect(api.closeSession).toHaveBeenCalledWith('viewer-media');
    expect(api.closeSession).toHaveBeenCalledWith('viewer-control');
  });
});
