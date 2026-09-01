import {
  getPublicEmptyStreamPollDelay,
  getPublicRuntimeUnavailablePollDelay,
  resolveOpenStreamState,
  shouldKeepDesktopStreamSurfaceMounted,
  shouldPollPublicLiveStreamState,
} from './useLiveStreamUIHelpers';

describe('public live-stream runtime recovery polling', () => {
  it('uses bounded backoff for runtime-unavailable and empty-stream polling', () => {
    expect(getPublicRuntimeUnavailablePollDelay(1)).toBe(6_000);
    expect(getPublicRuntimeUnavailablePollDelay(2)).toBe(12_000);
    expect(getPublicRuntimeUnavailablePollDelay(20)).toBe(12_000);
    expect(getPublicEmptyStreamPollDelay(1)).toBe(6_000);
    expect(getPublicEmptyStreamPollDelay(4)).toBe(30_000);
    expect(getPublicEmptyStreamPollDelay(20)).toBe(30_000);
  });

  it('stops state recovery polling once a selected stream can render', () => {
    expect(
      shouldPollPublicLiveStreamState({
        isPublicLayout: true,
        hasUsablePreferredStream: false,
        hasSelectedRenderableStream: true,
      })
    ).toBe(false);
    expect(
      shouldPollPublicLiveStreamState({
        isPublicLayout: true,
        hasUsablePreferredStream: false,
        hasSelectedRenderableStream: false,
      })
    ).toBe(true);
  });

  it('keeps an opened desktop surface mounted when provider/runtime status stops', () => {
    const endedDesktopStream = {
      streamId: 'desktop-1',
      appId: 'desktop',
      type: 'desktop',
      status: 'ended',
      frames: [{ type: 'visual', path: 'desktop-last.jpg', timestamp: 1 }],
    } as any;

    expect(
      shouldKeepDesktopStreamSurfaceMounted({
        stream: endedDesktopStream,
        isPublicLayout: true,
        desktopStreamPinned: true,
        pendingDesktopOpen: false,
      })
    ).toBe(true);
    expect(
      shouldKeepDesktopStreamSurfaceMounted({
        stream: endedDesktopStream,
        isPublicLayout: true,
        desktopStreamPinned: false,
        pendingDesktopOpen: false,
      })
    ).toBe(false);
  });

  it('mounts a selected visual stream before the first persisted frame arrives', () => {
    expect(resolveOpenStreamState('stream-1', [{ streamId: 'stream-1' }] as any)).toEqual({
      activeStreamId: 'stream-1',
      pendingStreamId: null,
    });
  });
});
