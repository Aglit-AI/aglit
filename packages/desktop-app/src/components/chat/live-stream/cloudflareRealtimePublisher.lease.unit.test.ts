import { CloudflareRealtimePublisher } from './cloudflareRealtimePublisher';

describe('CloudflareRealtimePublisher lease renewal', () => {
  it('does not renew the publisher lease on every connected ICE flap', async () => {
    const offer = { type: 'offer' as const, sdp: 'offer-sdp' };
    const answer = { type: 'answer' as const, sdp: 'answer-sdp' };
    const connectionListeners = new Set<() => void>();
    const peer = {
      connectionState: 'connected',
      iceGatheringState: 'complete',
      localDescription: offer,
      addEventListener: jest.fn((name: string, listener: () => void) => {
        if (name === 'connectionstatechange') connectionListeners.add(listener);
      }),
      removeEventListener: jest.fn((name: string, listener: () => void) => {
        if (name === 'connectionstatechange') connectionListeners.delete(listener);
      }),
      addTransceiver: jest.fn(() => ({ mid: '0' })),
      createDataChannel: jest.fn(() => ({
        readyState: 'open',
        send: jest.fn(),
        addEventListener: jest.fn(),
        close: jest.fn(),
      })),
      createOffer: jest.fn(async () => offer),
      createAnswer: jest.fn(async () => answer),
      setLocalDescription: jest.fn(async () => undefined),
      setRemoteDescription: jest.fn(async () => undefined),
      close: jest.fn(),
      getSenders: jest.fn(() => []),
    };
    const heartbeatPublisher = jest.fn(async () => ({ leaseExpiresAt: new Date().toISOString() }));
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
      heartbeatPublisher,
    };
    const publisher = new CloudflareRealtimePublisher({
      api: api as any,
      correlationId: 'publisher:device-1:display-1',
      createPeer: jest.fn(() => peer as any),
      onInput: async () => undefined,
    });

    try {
      jest.useFakeTimers();
      await publisher.connect({
        getVideoTracks: () => [{ kind: 'video' }],
        getTracks: () => [{ kind: 'video' }],
      } as any);
      expect(heartbeatPublisher).toHaveBeenCalledTimes(1);

      for (let i = 0; i < 20; i += 1) {
        for (const listener of connectionListeners) listener();
      }
      await Promise.resolve();
      expect(heartbeatPublisher).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(15_000);
      await Promise.resolve();
      expect(heartbeatPublisher).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
      await publisher.close();
    }
  });
});
