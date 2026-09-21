import {
  collapseTerminalStreamsToLatest,
  getCompactPublicCollapsedStreams,
  getSessionFileActivityCollapsedStreams,
  resolveCollapsedPreviewClickAction,
  shouldMountCollapsedPreviewActivityDialog,
} from './useLiveStreamUIHelpers';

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

  it('prepends one desktop takeover target to the files thumbnail', () => {
    expect(
      getCompactPublicCollapsedStreams([browserStream, filesStream, desktopStream], [filesStream])
    ).toEqual([desktopStream, filesStream]);
  });

  it('keeps files only when no desktop stream is present', () => {
    expect(getCompactPublicCollapsedStreams([browserStream, filesStream], [filesStream])).toEqual([
      filesStream,
    ]);
  });
});
