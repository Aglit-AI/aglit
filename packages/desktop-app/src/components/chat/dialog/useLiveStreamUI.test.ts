/** @jest-environment jsdom */

import {
  getMostRecentStream,
  getVisibleCollapsedStreams,
  isPublicLiveStreamHoldActive,
  resolveCollapsedPreviewClickAction,
  getPersistedLastLiveStreamId,
  persistLastLiveStreamId,
  PUBLIC_LIVE_STREAM_TOOL_HOLD_MS,
  resolveOpenStreamState,
  resolvePendingStreamActivation,
  selectPreferredPublicVisualStream,
  shouldAllowPublicSidebarStreamPane,
  shouldShowCollapsedStreamPreviews,
  shouldUseMobileFullscreenStreamLayout,
} from './useLiveStreamUIHelpers';
import {
  SESSION_FILE_ACTIVITY_STREAM_ID_PREFIX,
  collapseSessionFileActivityStreams,
  getSessionFileActivityItems,
} from '../live-stream/sessionFileActivityStream';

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

  it('collapses per-file streams into one session file activity stream', () => {
    const firstFile = {
      streamId: 'file-a',
      sessionId: 'session-1',
      appId: 'file',
      appName: 'File',
      type: 'file',
      windowId: '/repo/a.ts',
      windowName: 'a.ts',
      timestamp: 10,
      frames: [
        {
          type: 'file',
          operation: 'read',
          summary: 'Viewed a.ts',
          after: 'const a = 1;',
          timestamp: 10,
        },
      ],
    } as any;
    const secondFile = {
      streamId: 'file-b',
      sessionId: 'session-1',
      appId: 'file',
      appName: 'File',
      type: 'file',
      windowId: '/repo/b.ts',
      windowName: 'b.ts',
      timestamp: 20,
      frames: [
        {
          type: 'file',
          operation: 'update',
          summary: 'Updated b.ts',
          after: 'const b = 2;',
          diff: '+const b = 2;',
          timestamp: 20,
        },
      ],
    } as any;
    const terminalStream = {
      streamId: 'terminal-1',
      sessionId: 'session-1',
      appId: 'terminal',
      appName: 'Terminal',
      windowId: 'terminal-1',
      windowName: 'Terminal',
      timestamp: 30,
      frames: [],
    } as any;
    const result = collapseSessionFileActivityStreams([terminalStream, secondFile, firstFile]);
    expect(result.map(stream => stream.streamId)).toEqual([
      'terminal-1',
      `${SESSION_FILE_ACTIVITY_STREAM_ID_PREFIX}session-1`,
    ]);
    expect(result[1].windowName).toBe('2 files in this session');
  });

  it('uses file metadata names instead of opaque stream/window IDs for session file activity', () => {
    const items = getSessionFileActivityItems([
      {
        streamId: 'file-opaque',
        sessionId: 'session-1',
        appId: 'file',
        appName: 'File',
        type: 'file',
        windowId: '17f7ac4e32b91c9a',
        windowName: '17f7ac4e32b91c9a',
        timestamp: 10,
        frames: [
          {
            type: 'file',
            operation: 'read',
            summary: 'Viewed file',
            timestamp: 10,
            metadata: {
              filePath: '/Users/admin/Projects/aglit-ai/packages/app/src/photo-preview.png',
              mimeType: 'image/png',
            },
          },
        ],
      } as any,
    ]);

    expect(items).toHaveLength(1);
    expect(items[0].fileName).toBe('photo-preview.png');
    expect(items[0].displayPath).toBe('packages/app/src/photo-preview.png');
  });

  it('suppresses terminal ANSI artifacts from session file activity streams', () => {
    const terminalAsset = {
      streamId: 'terminal-asset',
      sessionId: 'session-1',
      appId: 'file',
      appName: 'File',
      type: 'file',
      windowId: '/session-assets/sessions/session-1/terminal-assets/terminal-1.ansi',
      windowName: 'terminal-1.ansi',
      timestamp: 30,
      frames: [
        {
          type: 'file',
          operation: 'read',
          summary: 'Viewed terminal output',
          timestamp: 30,
          metadata: {
            filePath: '/session-assets/sessions/session-1/terminal-assets/terminal-1.ansi',
          },
        },
      ],
    } as any;
    const editedFile = {
      streamId: 'file-edit',
      sessionId: 'session-1',
      appId: 'file',
      appName: 'File',
      type: 'file',
      windowId: '/repo/app.ts',
      windowName: 'app.ts',
      timestamp: 20,
      frames: [
        {
          type: 'file',
          operation: 'update',
          summary: 'Updated app.ts',
          after: 'export const value = 1;',
          timestamp: 20,
        },
      ],
    } as any;
    const collapsed = collapseSessionFileActivityStreams([terminalAsset, editedFile]);
    expect(collapsed.map(stream => stream.streamId)).toEqual([
      `${SESSION_FILE_ACTIVITY_STREAM_ID_PREFIX}session-1`,
    ]);
    expect(getSessionFileActivityItems([terminalAsset, editedFile], 'session-1')).toHaveLength(1);
  });
  it('includes viewed image streams in the session file activity stack', () => {
    const editedFile = {
      streamId: 'file-edit',
      sessionId: 'session-1',
      appId: 'file',
      appName: 'File',
      type: 'file',
      windowId: '/repo/app.ts',
      windowName: 'app.ts',
      timestamp: 20,
      frames: [
        {
          type: 'file',
          operation: 'update',
          summary: 'Updated app.ts',
          after: 'export const value = 1;',
          diff: '+export const value = 1;',
          timestamp: 20,
        },
      ],
    } as any;
    const viewedImage = {
      streamId: 'image-view',
      sessionId: 'session-1',
      appId: 'file',
      appName: 'File',
      type: 'file',
      windowId: '6d9f0aabed2efc21',
      windowName: '6d9f0aabed2efc21',
      timestamp: 30,
      metadata: {
        filePath: '/repo/screenshots/result.png',
        mimeType: 'image/png',
      },
      frames: [
        {
          type: 'visual',
          path: 'aglit-ai://session/session-1/live-streams/image-view/frame.png',
          timestamp: 30,
        },
      ],
    } as any;

    const collapsed = collapseSessionFileActivityStreams([editedFile, viewedImage]);
    const items = getSessionFileActivityItems([editedFile, viewedImage], 'session-1');

    expect(collapsed.map(stream => stream.streamId)).toEqual([
      `${SESSION_FILE_ACTIVITY_STREAM_ID_PREFIX}session-1`,
    ]);
    expect(collapsed[0].windowName).toBe('2 files in this session');
    expect(items.map(item => item.fileName)).toEqual(['result.png', 'app.ts']);
    expect(items[0].operation).toBe('read');
    expect(items[0].mimeType).toBe('image/png');
    expect(items[0].preferredPath).toBe(
      'aglit-ai://session/session-1/live-streams/image-view/frame.png'
    );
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

  it('keeps desktop proof preferred over held public tool streams', () => {
    const now = 10_000;
    const desktopStream = {
      streamId: 'desktop-1',
      appId: 'desktop',
      status: 'running',
      updatedAt: now,
      frames: [{ type: 'visual', path: 'desktop.jpg', timestamp: now }],
    } as any;
    const browserStream = {
      streamId: 'browser-1',
      appId: 'com.google.Chrome',
      status: 'running',
      updatedAt: now + 1,
      frames: [{ type: 'visual', path: 'browser.jpg', timestamp: now + 1 }],
    } as any;

    const result = selectPreferredPublicVisualStream({
      scopedVisualCandidates: [desktopStream, browserStream],
      desktopStream,
      publicToolHoldState: {
        streamId: browserStream.streamId,
        holdUntil: now + PUBLIC_LIVE_STREAM_TOOL_HOLD_MS,
      },
      now,
    });

    expect(result?.streamId).toBe('desktop-1');
  });

  it('keeps pinned desktop proof preferred when desktop metadata is stale', () => {
    const now = 60_000;
    const desktopStream = {
      streamId: 'desktop-1',
      appId: 'desktop',
      status: 'running',
      updatedAt: 1,
      frames: [{ type: 'visual', path: 'desktop.jpg', timestamp: 1 }],
    } as any;
    const browserStream = {
      streamId: 'browser-1',
      appId: 'com.google.Chrome',
      status: 'running',
      updatedAt: now,
      frames: [{ type: 'visual', path: 'browser.jpg', timestamp: now }],
    } as any;
    const result = selectPreferredPublicVisualStream({
      scopedVisualCandidates: [desktopStream, browserStream],
      desktopStream,
      publicToolHoldState: {
        streamId: browserStream.streamId,
        holdUntil: now + PUBLIC_LIVE_STREAM_TOOL_HOLD_MS,
      },
      preserveDesktopStream: true,
      now,
    });
    expect(result?.streamId).toBe('desktop-1');
  });

  it('allows fresh tool streams when stale desktop proof is not pinned', () => {
    const now = 60_000;
    const desktopStream = {
      streamId: 'desktop-1',
      appId: 'desktop',
      status: 'running',
      updatedAt: 1,
      frames: [{ type: 'visual', path: 'desktop.jpg', timestamp: 1 }],
    } as any;
    const browserStream = {
      streamId: 'browser-1',
      appId: 'com.google.Chrome',
      status: 'running',
      updatedAt: now,
      frames: [{ type: 'visual', path: 'browser.jpg', timestamp: now }],
    } as any;
    const result = selectPreferredPublicVisualStream({
      scopedVisualCandidates: [desktopStream, browserStream],
      desktopStream,
      publicToolHoldState: {
        streamId: browserStream.streamId,
        holdUntil: now + PUBLIC_LIVE_STREAM_TOOL_HOLD_MS,
      },
      now,
    });
    expect(result?.streamId).toBe('browser-1');
  });

  it('returns to desktop proof after the public tool stream hold expires', () => {
    const now = 10_000;
    const desktopStream = {
      streamId: 'desktop-1',
      appId: 'desktop',
      status: 'running',
      updatedAt: now,
      frames: [{ type: 'visual', path: 'desktop.jpg', timestamp: now }],
    } as any;
    const browserStream = {
      streamId: 'browser-1',
      appId: 'com.google.Chrome',
      status: 'running',
      updatedAt: now + 1,
      frames: [{ type: 'visual', path: 'browser.jpg', timestamp: now + 1 }],
    } as any;

    const result = selectPreferredPublicVisualStream({
      scopedVisualCandidates: [desktopStream, browserStream],
      desktopStream,
      publicToolHoldState: {
        streamId: browserStream.streamId,
        holdUntil: now - 1,
      },
      now,
    });

    expect(result?.streamId).toBe('desktop-1');
  });
  it('hides the active desktop thumbnail when multiple streams exist in the remote split pane', () => {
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

    expect(result.map(stream => stream.streamId)).toEqual(['browser-1']);
  });

  it('hides the active desktop thumbnail when it is the only stream already open in the pane', () => {
    const desktopStream = {
      streamId: 'display-1',
      appId: 'desktop',
      type: 'visual',
      status: 'running',
      frames: [{ type: 'visual', path: 'desktop.jpg', timestamp: 1 }],
    } as any;

    const result = getVisibleCollapsedStreams({
      orderedStreams: [desktopStream],
      isPublicLayout: true,
      shouldRenderPublicSplitLayout: true,
      livePublicPaneStream: desktopStream,
    });

    expect(result.map(stream => stream.streamId)).toEqual([]);
  });

  it('hides frameless placeholder thumbnails when one contentful stream is already open in the pane', () => {
    const desktopStream = {
      streamId: 'display-1',
      appId: 'desktop',
      type: 'desktop',
      status: 'running',
      frames: [{ type: 'visual', path: 'desktop.jpg', timestamp: 1 }],
    } as any;
    const placeholderBrowserStream = {
      streamId: 'browser-placeholder',
      appId: 'com.google.Chrome',
      type: 'browser',
      status: 'running',
      frames: [],
    } as any;

    const result = getVisibleCollapsedStreams({
      orderedStreams: [desktopStream, placeholderBrowserStream],
      isPublicLayout: true,
      shouldRenderPublicSplitLayout: true,
      livePublicPaneStream: desktopStream,
    });

    expect(result.map(stream => stream.streamId)).toEqual([]);
  });

  it('keeps non-desktop thumbnails visible when the public stream pane is suppressed', () => {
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
      suppressPublicStreamPane: true,
      shouldRenderPublicSplitLayout: true,
      livePublicPaneStream: desktopStream,
      includeDesktopStream: false,
    });

    expect(result.map(stream => stream.streamId)).toEqual(['browser-1']);
  });

  it('hides desktop stream thumbnails unless compact fullscreen control is enabled', () => {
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

    const withoutDesktop = getVisibleCollapsedStreams({
      orderedStreams: [desktopStream, browserStream],
      isPublicLayout: false,
      shouldRenderPublicSplitLayout: false,
      livePublicPaneStream: null,
      includeDesktopStream: false,
    });
    const withDesktop = getVisibleCollapsedStreams({
      orderedStreams: [browserStream, desktopStream],
      isPublicLayout: true,
      suppressPublicStreamPane: true,
      shouldRenderPublicSplitLayout: false,
      livePublicPaneStream: null,
      includeDesktopStream: true,
    });

    expect(withoutDesktop.map(stream => stream.streamId)).toEqual(['browser-1']);
    expect(withDesktop.map(stream => stream.streamId)).toEqual(['browser-1', 'display-1']);
  });

  it('uses a full-screen stream layout after a compact public thumbnail selection', () => {
    expect(
      shouldUseMobileFullscreenStreamLayout({
        isCompactPublicViewport: true,
        isMobileEmbeddedPublicChat: false,
        hasExplicitStreamSelection: true,
        hasLiveStream: true,
        suppressPublicStreamPane: false,
      })
    ).toBe(true);
    expect(
      shouldUseMobileFullscreenStreamLayout({
        isCompactPublicViewport: false,
        isMobileEmbeddedPublicChat: true,
        hasExplicitStreamSelection: true,
        hasLiveStream: true,
        suppressPublicStreamPane: false,
      })
    ).toBe(true);
    expect(
      shouldUseMobileFullscreenStreamLayout({
        isCompactPublicViewport: false,
        isMobileEmbeddedPublicChat: false,
        hasExplicitStreamSelection: true,
        hasLiveStream: true,
        suppressPublicStreamPane: false,
      })
    ).toBe(false);
  });

  it.each([
    { isCompactPublicViewport: true, isMobileEmbeddedPublicChat: false },
    { isCompactPublicViewport: false, isMobileEmbeddedPublicChat: true },
  ])('keeps an embedded chat in its drawer when the outer page owns the stream: %j', viewport => {
    expect(
      shouldUseMobileFullscreenStreamLayout({
        ...viewport,
        hasExplicitStreamSelection: true,
        hasLiveStream: true,
        suppressPublicStreamPane: true,
      })
    ).toBe(false);
  });

  it('hides the active desktop thumbnail while keeping other desktop thumbnails', () => {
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

    expect(result.map(stream => stream.streamId)).toEqual(['display-2']);
  });

  it('hides framed desktop thumbnails for the stream already rendered in the public split pane', () => {
    const desktopStream = {
      streamId: 'display-1',
      appId: 'desktop',
      type: 'visual',
      status: 'ended',
      frames: [{ type: 'visual', path: 'desktop-last.jpg', timestamp: 1 }],
    } as any;

    const result = getVisibleCollapsedStreams({
      orderedStreams: [desktopStream],
      isPublicLayout: true,
      shouldRenderPublicSplitLayout: true,
      livePublicPaneStream: desktopStream,
    });

    expect(result.map(stream => stream.streamId)).toEqual([]);
  });

  it('keeps ended desktop streams with frames renderable as stable snapshots', () => {
    const desktopStream = {
      streamId: 'display-1',
      appId: 'desktop',
      type: 'visual',
      status: 'ended',
      frames: [{ type: 'visual', path: 'desktop-last.jpg', timestamp: 1 }],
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

    expect(result.map(stream => stream.streamId)).toContain('display-1');
  });

  it('keeps the intended desktop pane out of thumbnails while live pane hydration is transient', () => {
    const desktopStream = {
      streamId: 'display-1',
      appId: 'desktop',
      type: 'visual',
      status: 'running',
      sessionId: 'session-1',
      frames: [{ type: 'visual', path: 'desktop.jpg', timestamp: 1 }],
    } as any;

    const result = getVisibleCollapsedStreams({
      orderedStreams: [desktopStream],
      isPublicLayout: true,
      shouldRenderPublicSplitLayout: true,
      livePublicPaneStream: null,
      intendedPublicPaneStream: desktopStream,
    });

    expect(result.map(stream => stream.streamId)).toEqual([]);
  });

  it('hides only the active same-session desktop thumbnail when multiple desktop streams exist', () => {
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

    expect(result.map(stream => stream.streamId)).toEqual(['dev-box-display']);
  });

  it('keeps same stream ID thumbnails from other sessions when multiple streams exist', () => {
    const activeDesktopStream = {
      streamId: 'display-1',
      appId: 'desktop',
      type: 'visual',
      status: 'running',
      sessionId: 'session-current',
      frames: [{ type: 'visual', path: 'desktop-current.jpg', timestamp: 1 }],
    } as any;
    const previousSessionDesktopStream = {
      streamId: 'display-1',
      appId: 'desktop',
      type: 'visual',
      status: 'running',
      sessionId: 'session-previous',
      frames: [{ type: 'visual', path: 'desktop-previous.jpg', timestamp: 2 }],
    } as any;

    const result = getVisibleCollapsedStreams({
      orderedStreams: [activeDesktopStream, previousSessionDesktopStream],
      isPublicLayout: true,
      shouldRenderPublicSplitLayout: true,
      livePublicPaneStream: activeDesktopStream,
    });

    expect(result.map(stream => `${stream.sessionId}:${stream.streamId}`)).toEqual([
      'session-previous:display-1',
    ]);
  });

  it('hides the active non-desktop thumbnail while keeping other streams visible', () => {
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

  it('deduplicates duplicate web app thumbnails by URL', () => {
    const firstWebStream = {
      streamId: 'web-app-1',
      appId: 'com.google.Chrome',
      appName: 'Web app',
      displayName: 'Web app',
      type: 'browser',
      status: 'running',
      tabUrl: 'http://localhost:6173/',
      frames: [{ type: 'visual', path: 'web-1.jpg', timestamp: 1 }],
    } as any;
    const duplicateWebStream = {
      streamId: 'web-app-2',
      appId: 'com.google.Chrome',
      appName: 'Web app',
      displayName: 'Web app',
      type: 'browser',
      status: 'running',
      url: 'http://localhost:6173/',
      frames: [{ type: 'visual', path: 'web-2.jpg', timestamp: 2 }],
    } as any;

    const result = getVisibleCollapsedStreams({
      orderedStreams: [firstWebStream, duplicateWebStream],
      isPublicLayout: true,
      suppressPublicStreamPane: true,
      shouldRenderPublicSplitLayout: true,
      livePublicPaneStream: null,
    });

    expect(result.map(stream => stream.streamId)).toEqual(['web-app-1']);
  });

  it('preserves creation order instead of pinning desktop thumbnails', () => {
    const browserStream = {
      streamId: 'browser-1',
      appId: 'com.google.Chrome',
      appName: 'Chrome',
      type: 'browser',
      status: 'running',
      frames: [{ type: 'visual', path: 'browser.jpg', timestamp: 2 }],
    } as any;
    const desktopStream = {
      streamId: 'display-1',
      appId: 'desktop',
      appName: 'Desktop',
      type: 'visual',
      status: 'running',
      frames: [{ type: 'visual', path: 'desktop.jpg', timestamp: 1 }],
    } as any;

    const result = getVisibleCollapsedStreams({
      orderedStreams: [browserStream, desktopStream],
      isPublicLayout: true,
      suppressPublicStreamPane: true,
      shouldRenderPublicSplitLayout: true,
      livePublicPaneStream: null,
    });

    expect(result.map(stream => stream.streamId)).toEqual(['browser-1', 'display-1']);
  });

  it('does not duplicate stream previews above existing public text chats', () => {
    expect(
      shouldShowCollapsedStreamPreviews({
        isVoiceMode: false,
        isPublicLayout: true,
        isExistingRouteChatSession: true,
        hasVisibleChatMessages: true,
      })
    ).toBe(false);
  });

  it('routes collapsed preview clicks to focus, terminal dialog, or compact desktop control', () => {
    expect(
      resolveCollapsedPreviewClickAction({
        streamId: 'browser-1',
        appId: 'com.google.Chrome',
        appName: 'Chrome',
      } as any)
    ).toBe('focus-target');
    expect(
      resolveCollapsedPreviewClickAction({
        streamId: 'app-1',
        appId: 'com.apple.finder',
        appName: 'Finder',
      } as any)
    ).toBe('focus-target');
    expect(
      resolveCollapsedPreviewClickAction({
        streamId: 'term-1',
        appId: 'terminal',
        appName: 'Terminal',
      } as any)
    ).toBe('open-terminal-dialog');
    expect(
      resolveCollapsedPreviewClickAction({
        streamId: 'display-1',
        appId: 'desktop',
        appName: 'Desktop',
      } as any)
    ).toBe('open-desktop-fullscreen');
    expect(
      resolveCollapsedPreviewClickAction({
        streamId: 'file-1',
        appId: 'file',
        appName: 'File',
      } as any)
    ).toBe('open-file-dialog');
    expect(
      resolveCollapsedPreviewClickAction({
        streamId: 'session-file-activity:session-1',
        appId: 'file',
        appName: 'Files',
      } as any)
    ).toBe('open-file-dialog');
  });

  it('shows collapsed stream previews in mini chats for an existing session', () => {
    expect(
      shouldShowCollapsedStreamPreviews({
        isVoiceMode: false,
        isPublicLayout: false,
        isExistingRouteChatSession: true,
        hasVisibleChatMessages: true,
        windowed: true,
        isMiniChat: true,
      })
    ).toBe(true);
  });

  it('hides collapsed stream previews on empty public new chat pages', () => {
    expect(
      shouldShowCollapsedStreamPreviews({
        isVoiceMode: false,
        isPublicLayout: true,
        isExistingRouteChatSession: false,
        hasVisibleChatMessages: false,
      })
    ).toBe(false);
  });

  it('allows the public stream pane for empty scoped chat routes and stream routes only', () => {
    expect(
      shouldAllowPublicSidebarStreamPane({
        isRemoteScopedWorkspaceStreamSurface: false,
        isRemoteScopedWorkspaceChatSurface: true,
        isExistingRouteChatSession: false,
        hasVisibleChatMessages: false,
        hasExplicitStreamSelection: false,
      })
    ).toBe(true);
    expect(
      shouldAllowPublicSidebarStreamPane({
        isRemoteScopedWorkspaceStreamSurface: false,
        isRemoteScopedWorkspaceChatSurface: true,
        isExistingRouteChatSession: true,
        hasVisibleChatMessages: false,
        hasExplicitStreamSelection: false,
      })
    ).toBe(false);
    expect(
      shouldAllowPublicSidebarStreamPane({
        isRemoteScopedWorkspaceStreamSurface: false,
        isRemoteScopedWorkspaceChatSurface: true,
        isExistingRouteChatSession: true,
        hasVisibleChatMessages: true,
        hasExplicitStreamSelection: false,
      })
    ).toBe(false);
    expect(
      shouldAllowPublicSidebarStreamPane({
        isRemoteScopedWorkspaceStreamSurface: false,
        isRemoteScopedWorkspaceChatSurface: true,
        isExistingRouteChatSession: true,
        hasVisibleChatMessages: true,
        hasExplicitStreamSelection: true,
      })
    ).toBe(true);
    expect(
      shouldAllowPublicSidebarStreamPane({
        isRemoteScopedWorkspaceStreamSurface: true,
        isRemoteScopedWorkspaceChatSurface: false,
        isExistingRouteChatSession: true,
        hasVisibleChatMessages: true,
        hasExplicitStreamSelection: false,
      })
    ).toBe(true);
  });
});
