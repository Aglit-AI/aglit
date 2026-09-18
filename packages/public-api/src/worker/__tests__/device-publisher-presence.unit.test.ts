import { describe, expect, it } from '@jest/globals';

import { sanitizeDevicePublisherPresence } from '../remote-access/device-publisher-presence';

describe('sanitizeDevicePublisherPresence', () => {
  it('drops publishers that do not match the authorized device and stream', () => {
    const leaseExpiresAt = new Date(Date.now() + 60_000).toISOString();
    expect(
      sanitizeDevicePublisherPresence(
        {
          publishers: [
            {
              deviceId: 'other-device',
              streamId: 'display-1',
              realtimeSessionId: 'rt-evil',
              videoTrackName: 'aglit-remote-desktop-video',
              leaseExpiresAt,
            },
            {
              deviceId: 'device-1',
              streamId: 'display-2',
              realtimeSessionId: 'rt-wrong-stream',
              videoTrackName: 'aglit-remote-desktop-video',
              leaseExpiresAt,
            },
            {
              deviceId: 'device-1',
              streamId: 'display-1',
              realtimeSessionId: 'rt-ok',
              videoTrackName: 'aglit-remote-desktop-video',
              leaseExpiresAt,
            },
          ],
        },
        'device-1',
        'display-1'
      )
    ).toEqual([
      {
        deviceId: 'device-1',
        streamId: 'display-1',
        realtimeSessionId: 'rt-ok',
        videoTrackName: 'aglit-remote-desktop-video',
        leaseExpiresAt,
      },
    ]);
  });

  it('rejects expired or malformed payloads', () => {
    expect(sanitizeDevicePublisherPresence(null, 'device-1', 'display-1')).toEqual([]);
    expect(
      sanitizeDevicePublisherPresence(
        {
          publishers: [
            {
              deviceId: 'device-1',
              streamId: 'display-1',
              realtimeSessionId: 'rt-old',
              videoTrackName: 'aglit-remote-desktop-video',
              leaseExpiresAt: new Date(Date.now() - 1_000).toISOString(),
            },
          ],
        },
        'device-1',
        'display-1'
      )
    ).toEqual([]);
  });
});
