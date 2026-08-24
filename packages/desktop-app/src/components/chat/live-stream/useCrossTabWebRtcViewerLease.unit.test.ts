import {
  canAcquireCrossTabWebRtcViewerLease,
  getCrossTabWebRtcViewerLeaseKey,
  parseCrossTabWebRtcViewerLease,
} from './useCrossTabWebRtcViewerLease';

describe('cross-tab WebRTC viewer lease', () => {
  it('scopes ownership to the supplied physical target', () => {
    expect(getCrossTabWebRtcViewerLeaseKey('device-1:display-1')).toBe(
      'aglit:webrtc-viewer-lease:device-1:display-1'
    );
  });

  it('rejects malformed persisted ownership', () => {
    expect(parseCrossTabWebRtcViewerLease(null)).toBeNull();
    expect(parseCrossTabWebRtcViewerLease('{')).toBeNull();
    expect(
      parseCrossTabWebRtcViewerLease(JSON.stringify({ ownerId: '', expiresAt: 10 }))
    ).toBeNull();
  });

  it('keeps a live owner unless the focused contender explicitly preempts it', () => {
    const current = { ownerId: 'viewer-a', expiresAt: 20_000 };
    expect(
      canAcquireCrossTabWebRtcViewerLease({
        current,
        now: 10_000,
        ownerId: 'viewer-b',
        preempt: false,
      })
    ).toBe(false);
    expect(
      canAcquireCrossTabWebRtcViewerLease({
        current,
        now: 10_000,
        ownerId: 'viewer-b',
        preempt: true,
      })
    ).toBe(true);
  });

  it('recovers an abandoned or already-owned lease deterministically', () => {
    expect(
      canAcquireCrossTabWebRtcViewerLease({
        current: { ownerId: 'viewer-a', expiresAt: 9_999 },
        now: 10_000,
        ownerId: 'viewer-b',
        preempt: false,
      })
    ).toBe(true);
    expect(
      canAcquireCrossTabWebRtcViewerLease({
        current: { ownerId: 'viewer-b', expiresAt: 20_000 },
        now: 10_000,
        ownerId: 'viewer-b',
        preempt: false,
      })
    ).toBe(true);
  });
});
