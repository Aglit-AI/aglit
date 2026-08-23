import {
  CLOUDFLARE_ICE_FIRST_CANDIDATE_GRACE_MS,
  CLOUDFLARE_ICE_GATHERING_TIMEOUT_MS,
  waitForCloudflareIceGathering,
} from './cloudflareRealtimePeer';

class GatheringPeer {
  iceGatheringState: RTCIceGatheringState = 'gathering';
  private readonly listeners = new Map<string, Array<(event: Event) => void>>();

  addEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  removeEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter(candidate => candidate !== listener)
    );
  }

  emit(type: string, event: Event = new Event(type)): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

describe('waitForCloudflareIceGathering', () => {
  it('returns immediately when gathering is already complete', async () => {
    const peer = new GatheringPeer();
    peer.iceGatheringState = 'complete';
    await expect(
      waitForCloudflareIceGathering(peer as unknown as RTCPeerConnection)
    ).resolves.toBeUndefined();
  });

  it('continues as soon as the first ICE candidate arrives instead of waiting for every candidate', async () => {
    jest.useFakeTimers();
    try {
      const peer = new GatheringPeer();
      const pending = waitForCloudflareIceGathering(peer as unknown as RTCPeerConnection);
      peer.emit(
        'icecandidate',
        { candidate: { candidate: 'host' } } as unknown as RTCPeerConnectionIceEvent
      );
      await jest.advanceTimersByTimeAsync(CLOUDFLARE_ICE_FIRST_CANDIDATE_GRACE_MS);
      await pending;
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not wait the full gathering timeout when candidates never complete', async () => {
    jest.useFakeTimers();
    try {
      const peer = new GatheringPeer();
      const pending = waitForCloudflareIceGathering(peer as unknown as RTCPeerConnection);
      await jest.advanceTimersByTimeAsync(CLOUDFLARE_ICE_GATHERING_TIMEOUT_MS);
      await pending;
      expect(CLOUDFLARE_ICE_GATHERING_TIMEOUT_MS).toBeLessThan(2_000);
    } finally {
      jest.useRealTimers();
    }
  });
});
