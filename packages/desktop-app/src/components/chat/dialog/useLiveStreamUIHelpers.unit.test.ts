import type { LiveStream } from '@aglit-ai/types';

import {
  collapseTerminalStreamsToLatest,
  compareStreamThumbnailOrder,
  getCompactPublicCollapsedStreams,
  getSessionFileActivityCollapsedStreams,
  getVisibleCollapsedStreams,
  resolveCollapsedPreviewClickAction,
  shouldOpenCollapsedPreviewHistory,
  resolveCollapsedPreviewExpansionTarget,
  resolveStreamCreationTimestamp,
  shouldMountCollapsedPreviewActivityDialog,
} from './useLiveStreamUIHelpers';
import { buildSessionFileActivityStream } from '../live-stream/sessionFileActivityStream';

describe('stream thumbnail creation ordering', () => {
  it('keeps a live iPhone beside the laptop before any saved frame exists', () => {
    const phone = {
      streamId: 'device:phone',
      registeredDeviceId: 'phone',
      appId: 'desktop',
      status: 'running',
      frames: [],
      createdAt: 300,
    } as any;
    const laptop = {
      streamId: 'desktop',
      appId: 'desktop',
      status: 'running',
      frames: [],
      createdAt: 100,
    } as any;
    expect(getCompactPublicCollapsedStreams([phone, laptop], [])).toEqual([phone, laptop]);
    expect(
      getCompactPublicCollapsedStreams([phone, laptop], [], {
        includeDesktop: false,
      })
    ).toEqual([phone]);
    expect(resolveCollapsedPreviewClickAction(phone)).toBe('open-desktop-fullscreen');
    expect(getCompactPublicCollapsedStreams([{ ...phone, status: 'stopped' }, laptop], [])).toEqual(
      [laptop]
    );
  });
  it('ignores later tool updates when resolving creation time', () => {
    expect(
      resolveStreamCreationTimestamp({
        createdAt: 100,
        timestamp: 900,
        updatedAt: 1_000,
        latestAnnotationTimestamp: 1_100,
      } as any)
    ).toBe(100);
  });

  it('preserves newest-created input order without promoting desktop', () => {
    const browser = {
      streamId: 'browser-new',
      appId: 'browser',
      createdAt: 300,
      status: 'running',
    } as any;
    const desktop = {
      streamId: 'desktop-old',
      appId: 'desktop',
      createdAt: 100,
      status: 'running',
    } as any;

    expect(
      getVisibleCollapsedStreams({
        orderedStreams: [browser, desktop],
        isPublicLayout: true,
        suppressPublicStreamPane: true,
        shouldRenderPublicSplitLayout: false,
        livePublicPaneStream: null,
      }).map(stream => stream.streamId)
    ).toEqual(['browser-new', 'desktop-old']);
  });

  it('puts newest interactive streams first and pins desktop and files on the right', () => {
    const streams = [
      { streamId: 'desktop-newest', appId: 'desktop', createdAt: 500 },
      { streamId: 'browser-older', appId: 'browser', createdAt: 200 },
      { streamId: 'files-new', appId: 'file', createdAt: 400 },
      { streamId: 'terminal-newest-interactive', appId: 'terminal', createdAt: 300 },
    ] as any[];

    expect(streams.sort(compareStreamThumbnailOrder).map(stream => stream.streamId)).toEqual([
      'terminal-newest-interactive',
      'browser-older',
      'desktop-newest',
      'files-new',
    ]);
  });

  it('keeps the Files aggregate anchored to its first file stream', () => {
    const aggregate = buildSessionFileActivityStream('session-1', [
      {
        streamId: 'file-new',
        sessionId: 'session-1',
        appId: 'file',
        createdAt: 300,
        timestamp: 500,
        frames: [{ type: 'file', operation: 'update', summary: 'new', after: '', timestamp: 500 }],
      } as any,
      {
        streamId: 'file-first',
        sessionId: 'session-1',
        appId: 'file',
        createdAt: 100,
        timestamp: 100,
        frames: [
          { type: 'file', operation: 'create', summary: 'first', after: '', timestamp: 100 },
        ],
      } as any,
    ]);

    expect(aggregate?.createdAt).toBe(100);
  });
});

describe('collapseTerminalStreamsToLatest', () => {
  it('keeps the newest terminal card while preserving non-terminal streams', () => {
    const newestTerminal = { streamId: 'terminal-new', appId: 'terminal' } as any;
    const olderTerminal = { streamId: 'terminal-old', appId: 'terminal' } as any;
    const browser = { streamId: 'browser-1', appId: 'browser' } as any;

    expect(collapseTerminalStreamsToLatest([newestTerminal, browser, olderTerminal])).toEqual([
      newestTerminal,
      browser,
    ]);
  });
});

describe('resolveCollapsedPreviewClickAction', () => {
  it.each(['ended', 'error'] as const)(
    'activates a completed browser target with status %s',
    status => {
      expect(
        shouldOpenCollapsedPreviewHistory({
          type: 'browser',
          appId: 'browser',
          status,
        } as LiveStream)
      ).toBe(false);
      expect(
        shouldOpenCollapsedPreviewHistory({
          type: 'app',
          appId: 'com.google.Chrome',
          status,
        } as LiveStream)
      ).toBe(false);
      expect(
        shouldOpenCollapsedPreviewHistory({
          type: 'terminal',
          appId: 'terminal',
          status,
        } as LiveStream)
      ).toBe(true);
    }
  );
  it('opens a terminal dialog, file preview, or focuses the live target', () => {
    expect(
      resolveCollapsedPreviewClickAction({
        streamId: 'browser-1',
        appId: 'com.google.Chrome',
        appName: 'Chrome',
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
    expect(
      resolveCollapsedPreviewClickAction({
        streamId: 'display-1',
        appId: 'desktop',
        appName: 'Desktop',
      } as any)
    ).toBe('open-desktop-fullscreen');
  });
});

describe('shouldMountCollapsedPreviewActivityDialog', () => {
  it('keeps the windowed activity dialog for mini-chat and non-compact layouts', () => {
    expect(
      shouldMountCollapsedPreviewActivityDialog({
        isCompactPublicViewport: false,
      })
    ).toBe(true);
    expect(
      shouldMountCollapsedPreviewActivityDialog({
        isCompactPublicViewport: true,
        isMiniChat: true,
      })
    ).toBe(true);
  });

  it('skips the activity dialog on compact public chat so fullscreen owns the only viewer', () => {
    expect(
      shouldMountCollapsedPreviewActivityDialog({
        isCompactPublicViewport: true,
      })
    ).toBe(false);
  });
});

describe('getSessionFileActivityCollapsedStreams', () => {
  const browserStream = {
    streamId: 'browser-1',
    appId: 'com.google.Chrome',
    appName: 'Chrome',
  } as any;
  const filesStream = {
    streamId: 'session-file-activity:session-1',
    appId: 'file',
    appName: 'Files',
  } as any;

  it('keeps only the session files thumbnail', () => {
    expect(getSessionFileActivityCollapsedStreams([browserStream, filesStream])).toEqual([
      filesStream,
    ]);
  });

  it('hides the files thumbnail in voice mode', () => {
    expect(getSessionFileActivityCollapsedStreams([filesStream], { hidden: true })).toEqual([]);
  });
});

describe('getCompactPublicCollapsedStreams', () => {
  const browserStream = {
    streamId: 'browser-1',
    appId: 'com.google.Chrome',
    appName: 'Chrome',
    status: 'running',
  } as any;
  const filesStream = {
    streamId: 'session-file-activity:session-1',
    appId: 'file',
    appName: 'Files',
  } as any;
  const desktopStream = {
    streamId: 'display-1',
    appId: 'desktop',
    appName: 'Desktop',
    status: 'running',
  } as any;

  it('retains browser navigation alongside one desktop takeover target and Files', () => {
    expect(
      getCompactPublicCollapsedStreams([browserStream, filesStream, desktopStream], [filesStream])
    ).toEqual([browserStream, filesStream, desktopStream]);
  });

  it('keeps browser and files navigation when no desktop stream is present', () => {
    expect(getCompactPublicCollapsedStreams([browserStream, filesStream], [filesStream])).toEqual([
      browserStream,
      filesStream,
    ]);
  });

  it('retains app and newest terminal navigation without duplicating an external desktop preview', () => {
    const app = { streamId: 'app-1', appId: 'com.apple.TextEdit', createdAt: 500 } as any;
    const terminal = { streamId: 'terminal-new', appId: 'terminal', createdAt: 400 } as any;
    const olderTerminal = { streamId: 'terminal-old', appId: 'terminal', createdAt: 100 } as any;
    expect(
      getCompactPublicCollapsedStreams(
        [app, terminal, olderTerminal, desktopStream, browserStream],
        [],
        { includeDesktop: false }
      )
    ).toEqual([app, terminal, browserStream]);
  });

  it('orders compact desktop and files thumbnails by creation time', () => {
    const olderDesktop = { ...desktopStream, createdAt: 100 };
    const newerFiles = { ...filesStream, createdAt: 200 };

    expect(
      getCompactPublicCollapsedStreams([newerFiles, olderDesktop, browserStream], [newerFiles])
    ).toEqual([browserStream, newerFiles, olderDesktop]);
  });
});

describe('resolveCollapsedPreviewExpansionTarget', () => {
  const browser = {
    streamId: 'browser-1',
    appId: 'com.google.Chrome',
    tabId: '42',
    sessionId: 'chat-1',
    status: 'running',
  } as any;
  const desktop = {
    streamId: 'desktop-1',
    appId: 'desktop',
    sessionId: 'chat-1',
    status: 'running',
  } as any;

  it('selects the actual desktop on compact screens and keeps browser selection on wide screens', () => {
    expect(
      resolveCollapsedPreviewExpansionTarget({
        stream: browser,
        desktopStream: desktop,
        isCompactViewport: true,
      })
    ).toBe(desktop);
    expect(
      resolveCollapsedPreviewExpansionTarget({
        stream: browser,
        desktopStream: desktop,
        isCompactViewport: false,
      })
    ).toBe(browser);
    expect(browser.tabId).toBe('42');
  });

  it.each([
    null,
    { ...desktop, status: 'ended' },
    { ...desktop, sessionId: 'other-chat' },
    browser,
  ])(
    'requests a fresh desktop instead of substituting an unavailable or unrelated capture',
    desktopStream => {
      expect(
        resolveCollapsedPreviewExpansionTarget({
          stream: browser,
          desktopStream,
          isCompactViewport: true,
        })
      ).toBeNull();
    }
  );

  it.each(['terminal', 'file', 'desktop'])('preserves the %s action on compact screens', appId => {
    const stream = { ...browser, appId };
    expect(
      resolveCollapsedPreviewExpansionTarget({
        stream,
        desktopStream: desktop,
        isCompactViewport: true,
      })
    ).toBe(stream);
  });
});

describe('resolveCollapsedPreviewExpansionTarget', () => {
  const browser = {
    streamId: 'browser-1',
    appId: 'com.google.Chrome',
    tabId: '42',
    sessionId: 'chat-1',
    status: 'running',
  } as any;
  const desktop = {
    streamId: 'desktop-1',
    appId: 'desktop',
    sessionId: 'chat-1',
    status: 'running',
  } as any;

  it('selects the actual desktop on compact screens and keeps browser selection on wide screens', () => {
    expect(
      resolveCollapsedPreviewExpansionTarget({
        stream: browser,
        desktopStream: desktop,
        isCompactViewport: true,
      })
    ).toBe(desktop);
    expect(
      resolveCollapsedPreviewExpansionTarget({
        stream: browser,
        desktopStream: desktop,
        isCompactViewport: false,
      })
    ).toBe(browser);
    expect(browser.tabId).toBe('42');
  });

  it.each([
    null,
    { ...desktop, status: 'ended' },
    { ...desktop, sessionId: 'other-chat' },
    browser,
  ])(
    'requests a fresh desktop instead of substituting an unavailable or unrelated capture',
    desktopStream => {
      expect(
        resolveCollapsedPreviewExpansionTarget({
          stream: browser,
          desktopStream,
          isCompactViewport: true,
        })
      ).toBeNull();
    }
  );

  it.each(['terminal', 'file', 'desktop'])('preserves the %s action on compact screens', appId => {
    const stream = { ...browser, appId };
    expect(
      resolveCollapsedPreviewExpansionTarget({
        stream,
        desktopStream: desktop,
        isCompactViewport: true,
      })
    ).toBe(stream);
  });
});
