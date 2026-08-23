import {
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

  it('waits until gathering completes instead of sending after the first candidate', async () => {
    jest.useFakeTimers();
    try {
      const peer = new GatheringPeer();
      let settled = false;
      const pending = waitForCloudflareIceGathering(peer as unknown as RTCPeerConnection).then(
        () => {
          settled = true;
        }
      );
      await jest.advanceTimersByTimeAsync(150);
      expect(settled).toBe(false);
      peer.iceGatheringState = 'complete';
      peer.emit('icegatheringstatechange');
      await pending;
      expect(settled).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('gives ICE enough time to finish before sending an incomplete offer', async () => {
    jest.useFakeTimers();
    try {
      const peer = new GatheringPeer();
      const pending = waitForCloudflareIceGathering(peer as unknown as RTCPeerConnection);
      await jest.advanceTimersByTimeAsync(CLOUDFLARE_ICE_GATHERING_TIMEOUT_MS);
      await pending;
      expect(CLOUDFLARE_ICE_GATHERING_TIMEOUT_MS).toBeGreaterThanOrEqual(8_000);
    } finally {
      jest.useRealTimers();
    }
  });
});
