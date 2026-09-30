import { describe, expect, it } from '@jest/globals';

import {
  resolveCloudflareRealtimeAddedDataChannels,
  resolveCloudflareRealtimeInspectedDataChannels,
} from '../remote-access/realtime-datachannel-ids';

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

  it('matches reordered named results to the exact source rather than the batch index', () => {
    const first = { location: 'remote', sessionId: 'viewer-1', dataChannelName: 'input' };
    const second = { ...first, sessionId: 'viewer-2' };
    expect(
      resolveCloudflareRealtimeAddedDataChannels({
        requestedChannels: [first, second],
        providerChannels: [
          { ...second, id: 9 },
          { ...first, id: 7 },
        ],
      })
    ).toEqual([
      { ...first, id: 7 },
      { ...second, id: 9 },
    ]);
    expect(
      resolveCloudflareRealtimeAddedDataChannels({
        requestedChannels: [first],
        providerChannels: [{ ...second, id: 9 }],
      })
    ).toEqual([]);
  });

  it('does not treat a stored ID as live when the provider reports its source is gone', () => {
    const channel = { location: 'remote', sessionId: 'viewer-1', dataChannelName: 'input' };
    expect(
      resolveCloudflareRealtimeAddedDataChannels({
        requestedChannels: [channel],
        providerChannels: [{ ...channel, errorCode: 'not_found_track_error' }],
        existingChannels: [{ ...channel, id: 7 }],
      })
    ).toEqual([]);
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

describe('recovering uncertain DataChannel allocations', () => {
  const requested = { location: 'remote', sessionId: 'viewer-1', dataChannelName: 'input' };
  it('recovers a provider-issued ID from an active exact subscription', () => {
    expect(
      resolveCloudflareRealtimeInspectedDataChannels({
        requestedChannels: [requested],
        sessionChannels: [{ ...requested, id: '12', status: 'active' }],
      })
    ).toEqual([{ ...requested, id: 12, status: 'active' }]);
  });
  it('keeps connecting allocations instead of allocating duplicates', () => {
    expect(
      resolveCloudflareRealtimeInspectedDataChannels({
        requestedChannels: [requested],
        sessionChannels: [{ ...requested, id: 0, status: 'initializing' }],
      })
    ).toEqual([{ ...requested, id: 0, status: 'initializing' }]);
  });
  it('rejects inactive, wrong-source and invalid allocations', () => {
    expect(
      resolveCloudflareRealtimeInspectedDataChannels({
        requestedChannels: [requested],
        sessionChannels: [
          { ...requested, id: 12, status: 'inactive' },
          { ...requested, sessionId: 'different-viewer', id: 13, status: 'active' },
          { ...requested, id: 65535, status: 'active' },
        ],
      })
    ).toEqual([]);
  });
  it('does not guess which allocation to use when inspection is ambiguous', () => {
    expect(
      resolveCloudflareRealtimeInspectedDataChannels({
        requestedChannels: [requested],
        sessionChannels: [
          { ...requested, id: 12, status: 'active' },
          { ...requested, id: 13, status: 'active' },
        ],
      })
    ).toEqual([]);
  });
  it('recovers local publications without treating a remote channel as local', () => {
    const local = { location: 'local', dataChannelName: 'input' };
    expect(
      resolveCloudflareRealtimeInspectedDataChannels({
        requestedChannels: [local],
        sessionChannels: [
          { ...requested, id: 12, status: 'active' },
          { ...local, id: 14, status: 'active' },
        ],
      })
    ).toEqual([{ ...local, id: 14, status: 'active' }]);
  });
});
