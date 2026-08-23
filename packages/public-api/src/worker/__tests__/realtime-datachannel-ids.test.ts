import { describe, expect, it } from '@jest/globals';

import { resolveCloudflareRealtimeAddedDataChannels } from '../remote-access/realtime-datachannel-ids';

describe('Cloudflare Realtime DataChannel add results', () => {
  it('reuses a persisted remote DataChannel id when Cloudflare omits one', () => {
    expect(
      resolveCloudflareRealtimeAddedDataChannels({
        requestedChannels: [
          {
            location: 'remote',
            sessionId: 'viewer-1',
            dataChannelName: 'aglit-remote-desktop-input-v1',
          },
        ],
        providerChannels: [{ errorCode: 'already_exists' }],
        existingChannels: [
          {
            id: 7,
            location: 'remote',
            sessionId: 'viewer-1',
            dataChannelName: 'aglit-remote-desktop-input-v1',
          },
        ],
      })
    ).toEqual([
      expect.objectContaining({
        id: 7,
        sessionId: 'viewer-1',
        dataChannelName: 'aglit-remote-desktop-input-v1',
      }),
    ]);
  });

  it('keeps a provider-issued id when Cloudflare returns one', () => {
    expect(
      resolveCloudflareRealtimeAddedDataChannels({
        requestedChannels: [
          {
            location: 'remote',
            sessionId: 'viewer-2',
            dataChannelName: 'aglit-remote-desktop-input-v1',
          },
        ],
        providerChannels: [{ id: '9' }],
        existingChannels: [],
      })
    ).toEqual([
      expect.objectContaining({
        id: 9,
        sessionId: 'viewer-2',
      }),
    ]);
  });

  it('returns no channel when Cloudflare omits an id and nothing is persisted', () => {
    expect(
      resolveCloudflareRealtimeAddedDataChannels({
        requestedChannels: [
          {
            location: 'remote',
            sessionId: 'viewer-3',
            dataChannelName: 'aglit-remote-desktop-input-v1',
          },
        ],
        providerChannels: [{ errorCode: 'not_found' }],
        existingChannels: [],
      })
    ).toEqual([]);
  });
});
