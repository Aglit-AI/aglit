import {
  forgetPublisherPresence,
  listLivePublisherPresence,
  rememberPublisherPresence,
  resetPublisherPresenceForTests,
} from './publisher-presence-store';

describe('publisher presence store', () => {
  beforeEach(() => {
    resetPublisherPresenceForTests();
  });

  it('keeps only unexpired leases for this process', () => {
    const leaseExpiresAt = new Date(Date.now() + 60_000).toISOString();
    rememberPublisherPresence({
      deviceId: 'device-1',
      streamId: 'display-1',
      realtimeSessionId: 'rt-1',
      videoTrackName: 'aglit-remote-desktop-video',
      leaseExpiresAt,
    });
    rememberPublisherPresence({
      deviceId: 'device-1',
      streamId: 'display-2',
      realtimeSessionId: 'rt-2',
      videoTrackName: 'aglit-remote-desktop-video',
      leaseExpiresAt: new Date(Date.now() - 1_000).toISOString(),
    });
    expect(listLivePublisherPresence('display-1')).toEqual([
      expect.objectContaining({ realtimeSessionId: 'rt-1' }),
    ]);
    forgetPublisherPresence('device-1', 'display-1');
    expect(listLivePublisherPresence()).toEqual([]);
  });
});
