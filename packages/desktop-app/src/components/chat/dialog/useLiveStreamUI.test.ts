import {
  getMostRecentStream,
  getVisibleCollapsedStreams,
  isPublicLiveStreamHoldActive,
  getPersistedLastLiveStreamId,
  persistLastLiveStreamId,
  PUBLIC_LIVE_STREAM_TOOL_HOLD_MS,
  resolveOpenStreamState,
  resolvePendingStreamActivation,
} from './useLiveStreamUIHelpers';

describe('useLiveStreamUI helper logic', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('queues stream IDs when stream is not yet available', () => {
    const result = resolveOpenStreamState('stream-pending', []);
    expect(result.activeStreamId).toBeNull();
    expect(result.pendingStreamId).toBe('stream-pending');
  });

  it('opens stream IDs immediately when already available', () => {
    const result = resolveOpenStreamState('stream-ready', [{ streamId: 'stream-ready' }] as any);
    expect(result.activeStreamId).toBe('stream-ready');
    expect(result.pendingStreamId).toBeNull();
  });

  it('activates pending stream only after hydration', () => {
    expect(resolvePendingStreamActivation('stream-1', [])).toBeNull();
    expect(resolvePendingStreamActivation('stream-1', [{ streamId: 'stream-1' }] as any)).toBe(
      'stream-1'
    );
  });

  it('persists and restores the last opened stream per session', () => {
    persistLastLiveStreamId('session-123', 'desktop-1');
    expect(getPersistedLastLiveStreamId('session-123')).toBe('desktop-1');
    expect(getPersistedLastLiveStreamId('session-456')).toBeNull();
  });

  it('prefers the most recent stream candidate deterministically', () => {
    const result = getMostRecentStream([
      { streamId: 'older', updatedAt: 100 } as any,
      { streamId: 'newer', updatedAt: 200 } as any,
      { streamId: 'newest', updatedAt: 300 } as any,
    ]);
    expect(result?.streamId).toBe('newest');
  });

  it('treats the held public tool stream as active only during the hold window', () => {
    const now = 5_000;
    expect(
      isPublicLiveStreamHoldActive({
        activeStreamId: 'browser-1',
        heldStreamId: 'browser-1',
        holdUntil: now + PUBLIC_LIVE_STREAM_TOOL_HOLD_MS,
        now,
      })
    ).toBe(true);
    expect(
      isPublicLiveStreamHoldActive({
        activeStreamId: 'browser-1',
        heldStreamId: 'browser-1',
        holdUntil: now - 1,
        now,
      })
    ).toBe(false);
  });

  it('hides the active desktop thumbnail when desktop is open in the remote split pane', () => {
    const desktopStream = {
      streamId: 'display-1',
      appId: 'desktop',
      type: 'visual',
      status: 'running',
      frames: [{ type: 'visual', path: 'desktop.jpg', timestamp: 1 }],
    } as any;
    const browserStream = {
      streamId: 'browser-1',
      appId: 'com.google.Chrome',
      type: 'browser',
      status: 'running',
      frames: [{ type: 'visual', path: 'browser.jpg', timestamp: 2 }],
    } as any;

    const result = getVisibleCollapsedStreams({
      orderedStreams: [desktopStream, browserStream],
      isPublicLayout: true,
      shouldRenderPublicSplitLayout: true,
      livePublicPaneStream: desktopStream,
    });

    expect(result.map(stream => stream.streamId)).toEqual([]);
  });

  it('hides all desktop thumbnails while the public split pane is already showing desktop', () => {
    const activeDesktopStream = {
      streamId: 'display-1',
      sessionId: 'session-current',
      appId: 'desktop',
      type: 'visual',
      status: 'running',
      frames: [{ type: 'visual', path: 'desktop-current.jpg', timestamp: 1 }],
    } as any;
    const staleDesktopThumbnail = {
      streamId: 'display-2',
      sessionId: 'session-previous',
      appId: 'desktop',
      type: 'visual',
      status: 'running',
      frames: [{ type: 'visual', path: 'desktop-previous.jpg', timestamp: 2 }],
    } as any;

    const result = getVisibleCollapsedStreams({
      orderedStreams: [staleDesktopThumbnail, activeDesktopStream],
      isPublicLayout: true,
      shouldRenderPublicSplitLayout: true,
      livePublicPaneStream: activeDesktopStream,
    });

    expect(result).toEqual([]);
  });

  it('hides stale same-session desktop thumbnails when any desktop is open in the remote split pane', () => {
    const activeDesktopStream = {
      streamId: 'display-1',
      appId: 'desktop',
      type: 'visual',
      status: 'running',
      sessionId: 'session-1',
      frames: [{ type: 'visual', path: 'desktop.jpg', timestamp: 1 }],
    } as any;
    const staleDesktopStream = {
      streamId: 'dev-box-display',
      appId: 'desktop',
      type: 'visual',
      status: 'running',
      sessionId: 'session-1',
      frames: [{ type: 'visual', path: 'dev-box.jpg', timestamp: 2 }],
    } as any;
    const result = getVisibleCollapsedStreams({
      orderedStreams: [activeDesktopStream, staleDesktopStream],
      isPublicLayout: true,
      shouldRenderPublicSplitLayout: true,
      livePublicPaneStream: activeDesktopStream,
    });

    expect(result.map(stream => stream.streamId)).toEqual([]);
  });

  it('keeps the non-desktop thumbnail visible when that stream is open in the remote split pane', () => {
    const desktopStream = {
      streamId: 'display-1',
      appId: 'desktop',
      type: 'visual',
      status: 'running',
      frames: [{ type: 'visual', path: 'desktop.jpg', timestamp: 1 }],
    } as any;
    const browserStream = {
      streamId: 'browser-1',
      appId: 'com.google.Chrome',
      type: 'browser',
      status: 'running',
      frames: [{ type: 'visual', path: 'browser.jpg', timestamp: 2 }],
    } as any;

    const result = getVisibleCollapsedStreams({
      orderedStreams: [desktopStream, browserStream],
      isPublicLayout: true,
      shouldRenderPublicSplitLayout: true,
      livePublicPaneStream: browserStream,
    });

    expect(result.map(stream => stream.streamId)).toEqual(['display-1']);
  });
});
