import { type ComponentProps, act } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import type { LiveStream } from '@aglit-ai/types';

import { CollapsedStreamPreview } from './CollapsedStreamPreview';
import {
  rememberPreservedWebRtcFrame,
  resetPreservedWebRtcFrameCacheForTests,
} from './webRtcPreservedFrameCache';

let mockLiveStreamState: {
  streams: Record<string, Record<string, LiveStream>>;
} = { streams: {} };
let mockTerminalStreamContent = '';

jest.mock('../../../stores/liveStreamStore', () => ({
  useLiveStreamStore: (
    selector: (state: { streams: Record<string, Record<string, LiveStream>> }) => unknown
  ) => selector(mockLiveStreamState),
  deriveStreamTargetHints: () => ({}),
  findBestMatchingLiveStreamAcrossSessions: () => null,
  getFileFrames: (entry: LiveStream) =>
    (entry.frames ?? []).filter(frame => frame?.type === 'file'),
  getVisualFrames: (entry: LiveStream) =>
    (entry.frames ?? []).filter(frame => frame?.type === 'visual'),
  hasUniqueStreamTargetTuple: () => false,
  isFileStream: (entry: LiveStream) => entry.appId === 'file',
  isTerminalStream: (entry: LiveStream) => entry.appId === 'terminal',
  streamMatchesTargetTuple: () => false,
}));

jest.mock('../../../stores/remoteScopeStore', () => ({
  useRemoteScopeStore: (selector: (state: { authReady: boolean }) => unknown) =>
    selector({ authReady: true }),
}));

jest.mock('./terminalLiveStreamUtils', () => ({
  getTerminalFrames: (frames: LiveStream['frames']) =>
    (frames ?? []).filter(frame => frame?.type === 'terminal'),
  hasVisibleTerminalText: (content: string) => content.trim().length > 0,
  loadTerminalContent: () => Promise.resolve(mockTerminalStreamContent),
}));

jest.mock('../../shared/SecureMedia', () => ({
  SecureImage: ({
    src,
    className,
    assetId,
  }: {
    src: string;
    className?: string;
    assetId?: string;
  }) => (
    <img
      alt=""
      data-testid="collapsed-preview-frame"
      data-asset-id={assetId}
      src={src}
      className={className}
    />
  ),
  resolveSessionAssetSrc: (paths: string[]) => paths[0],
}));

jest.mock('./TerminalStreamView', () => ({
  TerminalStreamView: ({
    autoFocusTerminal,
    content,
  }: {
    autoFocusTerminal?: boolean;
    content: string;
  }) => (
    <div
      data-auto-focus-terminal={autoFocusTerminal === false ? 'false' : 'true'}
      data-testid="collapsed-terminal-pty"
    >
      {content}
    </div>
  ),
}));

jest.mock('../dialog/ActivityStreamDialog', () => ({
  ActivityStreamDialog: ({ stream }: { stream: LiveStream }) => (
    <div data-testid="stream-audit-dialog" data-stream-id={stream.streamId} />
  ),
}));

jest.mock('./WebRTCLiveStreamWindow', () => ({
  WebRTCLiveStreamWindow: ({
    event,
    allowPreviewWebRtc,
  }: {
    event: LiveStream;
    allowPreviewWebRtc?: boolean;
  }) => (
    <div
      data-allow-preview-webrtc={allowPreviewWebRtc ? 'true' : 'false'}
      data-testid="collapsed-webrtc-preview"
      data-stream-id={event.streamId}
    >
      <button type="button" data-testid="nested-stream-control">
        <span data-testid="nested-stream-control-label">Stream control</span>
      </button>
      <div role="button" data-testid="nested-stream-role-control">
        <span data-testid="nested-stream-role-control-label">Stream action</span>
      </div>
    </div>
  ),
}));

jest.mock('../shared/ToolPillIcon', () => ({
  ToolPillIcon: ({
    src,
    sizeClassName,
    className,
    fallback,
  }: {
    src?: string | null;
    sizeClassName?: string;
    className?: string;
    fallback?: React.ReactNode;
  }) =>
    src ? (
      <img alt="" src={src} className={[sizeClassName, className].filter(Boolean).join(' ')} />
    ) : (
      <>{fallback}</>
    ),
}));

const buildMeridianStream = (
  framePath = '/frames/meridian.png',
  frameTimestamp = 100
): LiveStream =>
  ({
    streamId: 'meridian-stream',
    appId: 'com.meridian.desktop',
    appName: 'Meridian',
    appIcon: '/icons/meridian.png',
    windowId: 'window-1',
    windowName: 'Meridian',
    status: 'running',
    timestamp: frameTimestamp,
    createdAt: 100,
    updatedAt: frameTimestamp,
    sessionId: 'session-1',
    agentId: 'agent-1',
    annotations: [],
    frames: [
      {
        type: 'visual',
        path: framePath,
        timestamp: frameTimestamp,
      },
    ],
  }) as LiveStream;

const buildTerminalStreamWithVisualFrame = (): LiveStream =>
  ({
    streamId: 'terminal-stream',
    appId: 'terminal',
    appName: 'Terminal',
    appIcon: null,
    windowId: 'pty-1',
    windowName: 'Terminal',
    status: 'running',
    timestamp: 100,
    createdAt: 100,
    updatedAt: 100,
    sessionId: 'session-1',
    agentId: 'agent-1',
    annotations: [],
    frames: [
      {
        type: 'visual',
        path: '/frames/terminal-screenshot.png',
        timestamp: 100,
      },
      {
        type: 'terminal',
        path: '/frames/terminal-output.txt',
        timestamp: 101,
      },
    ],
  }) as LiveStream;

const buildDesktopStream = (framePath = '/frames/desktop.png'): LiveStream =>
  ({
    ...buildMeridianStream(framePath, 700),
    streamId: 'desktop-stream',
    appId: 'desktop',
    appName: 'Desktop',
    appIcon: null,
    displayName: 'Desktop',
    type: 'desktop',
    windowId: 'display-1',
    status: 'running',
  }) as LiveStream;

type CollapsedStreamPreviewTestProps = ComponentProps<typeof CollapsedStreamPreview>;

async function renderCollapsedStreamPreview(
  props: Omit<CollapsedStreamPreviewTestProps, 'onExpand'> & {
    onExpand?: CollapsedStreamPreviewTestProps['onExpand'];
  }
) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const renderWithProps = (nextProps: typeof props) => {
    flushSync(() => {
      root.render(<CollapsedStreamPreview onExpand={() => {}} {...nextProps} />);
    });
  };
  renderWithProps(props);
  return {
    container,
    getByTestId: (testId: string) => {
      const element = container.querySelector(`[data-testid="${testId}"]`);
      if (!element) {
        throw new Error(`Unable to find element by test id: ${testId}`);
      }
      return element as HTMLElement;
    },
    queryByTestId: (testId: string) =>
      container.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null,
    rerender: renderWithProps,
    cleanup: () => {
      flushSync(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

async function flushEffects() {
  await Promise.resolve();
}

async function waitForTextContent(element: HTMLElement, expected: string) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (element.textContent === expected) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  expect(element.textContent).toBe(expected);
}

describe('CollapsedStreamPreview', () => {
  const originalImage = global.Image;

  beforeEach(() => {
    resetPreservedWebRtcFrameCacheForTests();
    mockTerminalStreamContent = '';
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'meridian-stream': buildMeridianStream(),
        },
      },
    };
  });

  afterEach(() => {
    global.Image = originalImage;
  });

  it('does not nest stream controls inside a native button', async () => {
    const desktopStream = buildDesktopStream('');
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'desktop-stream': desktopStream,
        },
      },
    };

    const onExpand = jest.fn();
    const { container, getByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'desktop-stream',
      selected: true,
      onExpand,
    });

    expect(container.querySelector('button button')).toBeNull();
    expect(container.querySelector('.stream-preview-card')?.getAttribute('role')).toBe('button');
    getByTestId('nested-stream-control').click();
    getByTestId('nested-stream-control-label').click();
    getByTestId('nested-stream-role-control-label').click();
    expect(onExpand).not.toHaveBeenCalled();
    getByTestId('collapsed-webrtc-preview').click();
    expect(onExpand).toHaveBeenCalledTimes(1);
    onExpand.mockClear();
    (container.querySelector('.stream-preview-card') as HTMLElement).click();
    expect(onExpand).toHaveBeenCalledTimes(1);
    await cleanup();
  });

  it.each([
    ['application', buildMeridianStream()],
    ['desktop', buildDesktopStream()],
  ] as const)('expands %s resources from image and label taps', async (_kind, stream) => {
    mockLiveStreamState = { streams: { 'session-1': { [stream.streamId]: stream } } };
    const onExpand = jest.fn();
    const { container, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: stream.streamId,
      displayName: 'Selected resource',
      allowLiveWebRtcPreview: false,
      onExpand,
    });
    try {
      const label = container.querySelector('.stream-preview-label-text') as HTMLElement;
      const frame = container.querySelector('.stream-preview-frame') as HTMLElement;
      expect(label).not.toBeNull();
      expect(frame).not.toBeNull();
      label.click();
      expect(onExpand).toHaveBeenCalledTimes(1);
      frame.click();
      expect(onExpand).toHaveBeenCalledTimes(2);
    } finally {
      await cleanup();
    }
  });

  it('shows the device name and OS icon for a desktop thumbnail', async () => {
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'desktop-stream': buildDesktopStream(),
        },
      },
    };

    const { container, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'desktop-stream',
      displayName: 'Agle',
      platform: 'mac',
    });

    expect(container.textContent).toContain('Agle');
    expect(container.querySelector('[data-platform-icon="apple"]')).not.toBeNull();
    await cleanup();
  });

  it('shows the audit action only on hover for ended non-desktop thumbnails', async () => {
    const endedStream = { ...buildMeridianStream(), status: 'ended' as const };
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'meridian-stream': endedStream,
        },
      },
    };
    const onExpand = jest.fn();
    const onOpenAudit = jest.fn();
    const { container, getByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'meridian-stream',
      onExpand,
      onOpenAudit,
    });

    const auditButton = getByTestId('open-stream-audit');
    expect(auditButton.tagName).toBe('BUTTON');
    expect(auditButton.getAttribute('aria-label')).toBe('Open stream audit');
    expect(auditButton.className).toContain('opacity-0');
    expect(auditButton.className).toContain('group-hover:opacity-100');
    expect(auditButton.className).toContain('group-hover:pointer-events-auto');
    expect(auditButton.className).toContain('bg-slate-950/70');
    expect(auditButton.className).not.toContain('stream-preview-label');
    expect(auditButton.querySelector('svg')).not.toBeNull();
    expect(container.querySelector('[data-testid="terminated-stream-icon"]')).toBeNull();
    expect(container.textContent).not.toContain('Closed');

    auditButton.click();
    expect(onOpenAudit).toHaveBeenCalledTimes(1);
    expect(onExpand).not.toHaveBeenCalled();
    (container.querySelector('.stream-preview-card') as HTMLElement).click();
    expect(onExpand).toHaveBeenCalledTimes(1);
    await cleanup();
  });

  it('opens the audit dialog from ended desktop thumbnails', async () => {
    const endedStream = { ...buildDesktopStream(), status: 'ended' as const };
    mockLiveStreamState = {
      streams: { 'session-1': { 'desktop-stream': endedStream } },
    };
    const onExpand = jest.fn();
    const { container, getByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'desktop-stream',
      platform: 'mac',
      onExpand,
    });

    expect(container.querySelector('[data-testid="terminated-stream-icon"]')).toBeNull();
    flushSync(() => getByTestId('open-stream-audit').click());
    expect(getByTestId('stream-audit-dialog').getAttribute('data-stream-id')).toBe(
      'desktop-stream'
    );
    expect(onExpand).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="closed-stream-label"]')).toBeNull();
    await cleanup();
  });

  it('shows no audit or pause icon for ended terminal thumbnails', async () => {
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'terminal-stream': { ...buildTerminalStreamWithVisualFrame(), status: 'ended' },
        },
      },
    };
    const { queryByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'terminal-stream',
    });

    expect(queryByTestId('terminated-stream-icon')).toBeNull();
    expect(queryByTestId('open-stream-audit')).toBeNull();
    await cleanup();
  });

  it('keeps the audit action available through brief running status reversals', async () => {
    jest.useFakeTimers();
    const endedStream = { ...buildMeridianStream(), status: 'ended' as const };
    mockLiveStreamState = {
      streams: { 'session-1': { 'meridian-stream': endedStream } },
    };
    const props = { sessionId: 'session-1', streamId: 'meridian-stream' };
    const { getByTestId, queryByTestId, rerender, cleanup } =
      await renderCollapsedStreamPreview(props);

    try {
      mockLiveStreamState = {
        streams: {
          'session-1': {
            'meridian-stream': { ...endedStream, status: 'running' },
          },
        },
      };
      rerender(props);
      expect(getByTestId('open-stream-audit')).not.toBeNull();
      act(() => jest.advanceTimersByTime(2500));
      expect(getByTestId('open-stream-audit')).not.toBeNull();

      mockLiveStreamState = {
        streams: { 'session-1': { 'meridian-stream': endedStream } },
      };
      rerender(props);
      act(() => jest.advanceTimersByTime(1000));
      expect(getByTestId('open-stream-audit')).not.toBeNull();

      mockLiveStreamState = {
        streams: {
          'session-1': {
            'meridian-stream': { ...endedStream, status: 'running' },
          },
        },
      };
      rerender(props);
      act(() => jest.advanceTimersByTime(3000));
      expect(queryByTestId('open-stream-audit')).toBeNull();
    } finally {
      await cleanup();
      jest.useRealTimers();
    }
  });

  it('uses the terminal opening purpose and rejects filesystem paths as labels', async () => {
    const terminalStream = {
      ...buildTerminalStreamWithVisualFrame(),
      windowName: '/Users/admin/Projects/aglit-ai',
      displayName: '/Users/admin/Projects/aglit-ai',
      annotations: [
        {
          action: 'open',
          toolReason: 'Validating terminal previews',
        },
      ],
    } as unknown as LiveStream;
    mockTerminalStreamContent = 'terminal output';
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'terminal-stream': terminalStream,
        },
      },
    };

    const { container, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'terminal-stream',
    });
    await flushEffects();

    expect(container.textContent).toContain('Validating terminal previews');
    expect(container.textContent).not.toContain('/Users/admin/Projects/aglit-ai');
    await cleanup();
  });

  it('prefers an explicit terminal name over a legacy open label', async () => {
    const terminalStream = {
      ...buildTerminalStreamWithVisualFrame(),
      displayName: 'Local verification server',
      windowName: 'open',
      annotations: [
        {
          action: 'open',
          displayName: 'open',
          toolReason: 'Starting the local verification server',
        },
      ],
    } as unknown as LiveStream;
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'terminal-stream': terminalStream,
        },
      },
    };

    const { container, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'terminal-stream',
    });

    expect(container.textContent).toContain('Local verification server');
    expect(container.textContent).not.toContain('open');
    await cleanup();
  });

  it('prefers the terminal opening reason over a legacy open label', async () => {
    const terminalStream = {
      ...buildTerminalStreamWithVisualFrame(),
      displayName: undefined,
      windowName: 'open',
      annotations: [
        {
          action: 'open',
          displayName: 'open',
          toolReason: 'Starting the local verification server',
        },
      ],
    } as unknown as LiveStream;
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'terminal-stream': terminalStream,
        },
      },
    };

    const { container, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'terminal-stream',
    });

    expect(container.textContent).toContain('Starting the local verification server');
    expect(container.textContent).not.toContain('open');
    await cleanup();
  });

  it('keeps the Meridian app icon size stable when the thumbnail is emphasized', async () => {
    const { container, rerender, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'meridian-stream',
    });

    const normalIcon = getMeridianIcon(container);
    const normalIconBox = normalIcon.closest('span');

    expect(normalIcon.className).toContain('h-full');
    expect(normalIcon.className).toContain('w-full');
    expect(normalIconBox?.style.width).toBe('14px');
    expect(normalIconBox?.style.height).toBe('14px');

    await rerender({
      sessionId: 'session-1',
      streamId: 'meridian-stream',
      emphasized: true,
    });

    const emphasizedIcon = getMeridianIcon(container);
    const emphasizedIconBox = emphasizedIcon.closest('span');

    expect(emphasizedIcon.className).toContain('h-full');
    expect(emphasizedIcon.className).toContain('w-full');
    expect(emphasizedIconBox?.style.width).toBe('14px');
    expect(emphasizedIconBox?.style.height).toBe('14px');
    await cleanup();
  });

  it('uses the live stream display name for the collapsed thumbnail label', async () => {
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'web-logs-stream': {
            ...buildMeridianStream('/frames/web-logs.png', 200),
            streamId: 'web-logs-stream',
            displayName: 'Web Logs',
            windowName: 'Terminal',
          } as LiveStream,
        },
      },
    };

    const { container, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'web-logs-stream',
    });

    expect(container.textContent).toContain('Web Logs');
    await cleanup();
  });

  it('rejects click diagnostics as browser preview titles', async () => {
    const browserStream = {
      ...buildMeridianStream('/frames/browser.png', 250),
      streamId: 'browser-stream',
      appId: 'com.google.Chrome',
      appName: 'Chrome',
      displayName: undefined,
      type: 'browser',
      windowId: 'browser-window-1',
      windowName: 'CLICKED 738 391',
      tabId: '7',
      tabName: 'CLICKED 738 391',
    } as LiveStream;
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'browser-stream': browserStream,
        },
      },
    };

    const { container, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'browser-stream',
      displayName: 'CLICKED 738 391',
    });

    expect(container.textContent).toContain('Chrome');
    expect(container.textContent).not.toContain('CLICKED');
    await cleanup();
  });

  it('uses the PTY renderer for terminal previews even when a visual frame exists', async () => {
    mockTerminalStreamContent = 'live pty output';
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'terminal-stream': buildTerminalStreamWithVisualFrame(),
        },
      },
    };

    const { queryByTestId, getByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'terminal-stream',
    });

    expect(queryByTestId('collapsed-preview-frame')).toBeNull();
    await flushEffects();
    const terminalPreview = getByTestId('collapsed-terminal-pty');
    await waitForTextContent(terminalPreview, 'live pty output');
    expect(getByTestId('collapsed-terminal-pty').getAttribute('data-auto-focus-terminal')).toBe(
      'false'
    );
    const frame = getByTestId('collapsed-terminal-pty').closest('.stream-preview-frame');
    expect(frame).toBeInstanceOf(HTMLDivElement);
    expect((frame as HTMLDivElement).style.width).toBe('193px');
    expect((frame as HTMLDivElement).style.height).toBe('111px');
    expect((frame as HTMLDivElement).getAttribute('style')).not.toContain('aspect-ratio');
    await cleanup();
  });

  it('renders visual thumbnails from session asset URIs when frame path is missing', async () => {
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'meridian-stream': {
            ...buildMeridianStream('', 200),
            frames: [
              {
                type: 'visual',
                path: '',
                sessionAssetUri: '/frames/session-asset-frame.png',
                timestamp: 200,
              } as any,
            ],
          } as LiveStream,
        },
      },
    };

    const { getByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'meridian-stream',
    });

    expect(getByTestId('collapsed-preview-frame').getAttribute('src')).toBe(
      '/frames/session-asset-frame.png'
    );
    await cleanup();
  });

  it('uses a refreshed backend thumbnail as both the image source and cache identity', async () => {
    const backendThumbnail =
      '/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png?deviceId=device-1&version=2';
    const { getByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'meridian-stream',
      previewImageSrc: backendThumbnail,
    });

    const frame = getByTestId('collapsed-preview-frame');
    expect(frame.getAttribute('src')).toBe(backendThumbnail);
    expect(frame.getAttribute('data-asset-id')).toBe(backendThumbnail);
    await cleanup();
  });

  it('trusts SecureImage for remote session asset thumbnails instead of unauthenticated image preload', async () => {
    const createdImages: string[] = [];
    global.Image = class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;

      set src(value: string) {
        createdImages.push(value);
        this.onerror?.();
      }
    } as unknown as typeof Image;
    const remoteFramePath =
      '/remote-access/api/session-assets/sessions/session-1/live-streams/chrome/frame.png';
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'meridian-stream': buildMeridianStream(remoteFramePath, 200),
        },
      },
    };

    const { getByTestId, queryByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'meridian-stream',
    });

    await flushEffects();
    expect(createdImages).toEqual([]);
    expect(queryByTestId('collapsed-preview-fallback')).toBeNull();
    expect(getByTestId('collapsed-preview-frame').getAttribute('src')).toBe(remoteFramePath);
    await cleanup();
  });

  it('shows a loading tile for non-terminal streams without a renderable visual frame', async () => {
    mockTerminalStreamContent = 'Terminal output that should not appear in a browser preview';
    mockLiveStreamState = {
      streams: {
        'html-session': {
          'html-stream': {
            ...buildMeridianStream(
              '/session-assets/session-1/live-streams/browser/index.html',
              200
            ),
            sessionId: 'html-session',
            streamId: 'html-stream',
            frames: [
              {
                type: 'visual',
                path: 'data:text/html;base64,PGh0bWw+PC9odG1sPg==',
                sessionAssetUri: '/session-assets/session-1/live-streams/browser/index.html',
                timestamp: 200,
              } as any,
              {
                type: 'terminal',
                path: '/session-assets/session-1/live-streams/browser/terminal.json',
                timestamp: 201,
              } as any,
            ],
          } as LiveStream,
        },
      },
    };

    const { container, queryByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'html-session',
      streamId: 'html-stream',
    });

    await flushEffects();
    expect(queryByTestId('collapsed-preview-frame')).toBeNull();
    expect(queryByTestId('collapsed-terminal-pty')).toBeNull();
    expect(queryByTestId('collapsed-preview-loading')).not.toBeNull();
    expect(container.textContent).toContain('Connecting');
    expect(container.textContent).not.toContain('Terminal output that should not appear');
    await cleanup();
  });

  it('paints the last decoded WebRTC frame instead of Connecting during reconnect', async () => {
    rememberPreservedWebRtcFrame('session-1:desktop-stream', {
      dataUrl: 'data:image/jpeg;base64,lastframe',
      width: 1280,
      height: 800,
    });
    mockLiveStreamState = {
      streams: {
        'session-1': {},
      },
    };

    const { container, getByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'desktop-stream',
      displayName: 'Desktop',
    });

    await flushEffects();
    expect(getByTestId('collapsed-preview-frame').getAttribute('src')).toBe(
      'data:image/jpeg;base64,lastframe'
    );
    expect(container.textContent).not.toContain('Connecting');
    await cleanup();
  });

  it('keeps showing the last loaded visual thumbnail until the next frame loads', async () => {
    const createdImages: Array<{
      src: string;
      onload: (() => void) | null;
      onerror: (() => void) | null;
    }> = [];
    global.Image = class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = '';

      set src(value: string) {
        this._src = value;
        createdImages.push(this);
      }

      get src() {
        return this._src;
      }
    } as unknown as typeof Image;

    const { getByTestId, rerender, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'meridian-stream',
    });

    flushSync(() => {
      createdImages[0]?.onload?.();
    });
    expect(getByTestId('collapsed-preview-frame').getAttribute('src')).toBe('/frames/meridian.png');

    mockLiveStreamState = {
      streams: {
        'session-1': {
          'meridian-stream': buildMeridianStream('/frames/meridian-next.png', 200),
        },
      },
    };
    await rerender({
      sessionId: 'session-1',
      streamId: 'meridian-stream',
    });

    expect(getByTestId('collapsed-preview-frame').getAttribute('src')).toBe('/frames/meridian.png');

    flushSync(() => {
      createdImages[1]?.onload?.();
    });
    expect(getByTestId('collapsed-preview-frame').getAttribute('src')).toBe(
      '/frames/meridian-next.png'
    );
    await cleanup();
  });

  it('initializes from the last stable visual thumbnail after remount', async () => {
    const createdImages: Array<{
      src: string;
      onload: (() => void) | null;
      onerror: (() => void) | null;
    }> = [];
    global.Image = class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = '';

      set src(value: string) {
        this._src = value;
        createdImages.push(this);
      }

      get src() {
        return this._src;
      }
    } as unknown as typeof Image;

    mockLiveStreamState = {
      streams: {
        'cache-session': {
          'cache-stream': {
            ...buildMeridianStream('/frames/cached.png', 400),
            sessionId: 'cache-session',
            streamId: 'cache-stream',
          } as LiveStream,
        },
      },
    };

    const first = await renderCollapsedStreamPreview({
      sessionId: 'cache-session',
      streamId: 'cache-stream',
    });
    flushSync(() => {
      createdImages[0]?.onload?.();
    });
    expect(first.getByTestId('collapsed-preview-frame').getAttribute('src')).toBe(
      '/frames/cached.png'
    );
    await first.cleanup();

    mockLiveStreamState = {
      streams: {
        'cache-session': {},
      },
    };
    const second = await renderCollapsedStreamPreview({
      sessionId: 'cache-session',
      streamId: 'cache-stream',
    });

    expect(second.queryByTestId('collapsed-preview-fallback')).toBeNull();
    expect(second.getByTestId('collapsed-preview-frame').getAttribute('src')).toBe(
      '/frames/cached.png'
    );
    await second.cleanup();
  });

  it('keeps a loading tile visible when the latest visual thumbnail fails to load', async () => {
    const createdImages: Array<{
      src: string;
      onload: (() => void) | null;
      onerror: (() => void) | null;
    }> = [];
    global.Image = class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = '';

      set src(value: string) {
        this._src = value;
        createdImages.push(this);
      }

      get src() {
        return this._src;
      }
    } as unknown as typeof Image;

    mockLiveStreamState = {
      streams: {
        'session-fallback': {
          'fallback-stream': {
            ...buildMeridianStream('/frames/fallback-source.png', 300),
            streamId: 'fallback-stream',
            sessionId: 'session-fallback',
          } as LiveStream,
        },
      },
    };

    const { getByTestId, queryByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-fallback',
      streamId: 'fallback-stream',
    });

    expect(getByTestId('collapsed-preview-frame').getAttribute('src')).toBe(
      '/frames/fallback-source.png'
    );
    flushSync(() => {
      createdImages[0]?.onerror?.();
    });
    expect(queryByTestId('collapsed-preview-frame')).toBeNull();
    expect(queryByTestId('collapsed-preview-loading')).not.toBeNull();
    await cleanup();
  });

  it('renders session file activity thumbnails as filename lists without file content', async () => {
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'session-file-activity:session-1': {
            streamId: 'session-file-activity:session-1',
            appId: 'file',
            appName: 'Files',
            windowId: 'session-file-activity:session-1',
            windowName: 'Files',
            status: 'running',
            timestamp: 300,
            createdAt: 300,
            updatedAt: 300,
            sessionId: 'session-1',
            agentId: 'agent-1',
            frames: [],
          } as LiveStream,
          'file-stream-1': {
            streamId: 'file-stream-1',
            appId: 'file',
            appName: 'File',
            windowId: '/Users/admin/Projects/aglit-ai/packages/desktop-app/src/App.tsx',
            windowName: '/Users/admin/Projects/aglit-ai/packages/desktop-app/src/App.tsx',
            status: 'running',
            timestamp: 100,
            createdAt: 100,
            updatedAt: 100,
            sessionId: 'session-1',
            agentId: 'agent-1',
            frames: [
              {
                type: 'file',
                operation: 'update',
                timestamp: 100,
                diff: '+SECRET_SOURCE_LINE_SHOULD_NOT_RENDER',
                after: 'FULL_FILE_CONTENT_SHOULD_NOT_RENDER',
                summary: 'Updated App.tsx',
                metadata: {
                  filePath: '/Users/admin/Projects/aglit-ai/packages/desktop-app/src/App.tsx',
                },
              },
            ],
          } as LiveStream,
          'file-stream-2': {
            streamId: 'file-stream-2',
            appId: 'file',
            appName: 'File',
            windowId: '/Users/admin/Projects/aglit-ai/packages/public-api/src/worker/index.ts',
            windowName: '/Users/admin/Projects/aglit-ai/packages/public-api/src/worker/index.ts',
            status: 'running',
            timestamp: 200,
            createdAt: 200,
            updatedAt: 200,
            sessionId: 'session-1',
            agentId: 'agent-1',
            frames: [
              {
                type: 'file',
                operation: 'create',
                timestamp: 200,
                after: 'ANOTHER_CONTENT_SHOULD_NOT_RENDER',
                summary: 'Created index.ts',
                metadata: {
                  filePath:
                    '/Users/admin/Projects/aglit-ai/packages/public-api/src/worker/index.ts',
                },
              },
            ],
          } as LiveStream,
        },
      },
    };

    const { getByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'session-file-activity:session-1',
    });

    const fileList = getByTestId('session-file-activity-file-list');
    expect(fileList.textContent).toContain('App.tsx');
    expect(fileList.textContent).toContain('index.ts');
    expect(fileList.textContent).not.toContain('packages/desktop-app');
    expect(fileList.textContent).not.toContain('packages/public-api');
    expect(fileList.textContent).not.toContain('SECRET_SOURCE_LINE_SHOULD_NOT_RENDER');
    expect(fileList.textContent).not.toContain('FULL_FILE_CONTENT_SHOULD_NOT_RENDER');
    expect(fileList.textContent).not.toContain('ANOTHER_CONTENT_SHOULD_NOT_RENDER');
    await cleanup();
  });

  it('shows a loading thumbnail for a running browser stream until its first frame arrives', async () => {
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'web-stream': {
            ...buildMeridianStream('', 500),
            streamId: 'web-stream',
            appId: 'browser',
            appName: 'Web app',
            displayName: 'Web app',
            type: 'browser',
            windowId: 'window:123',
            frames: [],
            status: 'running',
          } as LiveStream,
        },
      },
    };

    const { getByTestId, queryByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'web-stream',
      workspaceId: 'workspace-1',
      deviceId: 'device-1',
      selected: true,
    });

    expect(queryByTestId('collapsed-preview-frame')).toBeNull();
    expect(queryByTestId('collapsed-webrtc-preview')).toBeNull();
    expect(getByTestId('collapsed-preview-loading')).toBeTruthy();
    await cleanup();
  });

  it('keeps a persisted remote frame for selected running browser thumbnails', async () => {
    const remoteFramePath =
      '/remote-access/api/session-assets/sessions/session-1/live-streams/web/frame.png';
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'web-stream': {
            ...buildMeridianStream(remoteFramePath, 600),
            streamId: 'web-stream',
            appId: 'browser',
            appName: 'Web app',
            displayName: 'Web app',
            type: 'browser',
            windowId: 'window:123',
            status: 'running',
          } as LiveStream,
        },
      },
    };

    const { getByTestId, queryByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'web-stream',
      workspaceId: 'workspace-1',
      deviceId: 'device-1',
      selected: true,
    });

    expect(queryByTestId('collapsed-webrtc-preview')).toBeNull();
    expect(getByTestId('collapsed-preview-frame').getAttribute('src')).toBe(remoteFramePath);
    await cleanup();
  });

  it('keeps the selected browser thumbnail on its saved frame even with a live surface target', async () => {
    const framePath = '/frames/browser-leftmost.png';
    const browserSessionId = 'session-leftmost-browser';
    mockLiveStreamState = {
      streams: {
        [browserSessionId]: {
          'web-stream': {
            ...buildMeridianStream(framePath, 600),
            sessionId: browserSessionId,
            streamId: 'web-stream',
            appId: 'browser',
            type: 'browser',
            status: 'running',
          } as LiveStream,
        },
      },
    };
    const liveSurfaceTargetRef = jest.fn();
    const { getByTestId, queryByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: browserSessionId,
      streamId: 'web-stream',
      selected: true,
      liveSurfaceTargetRef,
    });

    expect(getByTestId('collapsed-preview-frame').getAttribute('src')).toBe(framePath);
    expect(queryByTestId('collapsed-webrtc-preview')).toBeNull();
    expect(liveSurfaceTargetRef).not.toHaveBeenCalled();
    await cleanup();
  });

  it('keeps unselected desktop previews on their cheap stable frame', async () => {
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'desktop-stream': buildDesktopStream('/frames/desktop-last-frame.png'),
        },
      },
    };

    const { getByTestId, queryByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'desktop-stream',
      workspaceId: 'workspace-1',
      deviceId: 'device-1',
    });

    expect(getByTestId('collapsed-preview-frame').getAttribute('src')).toBe(
      '/frames/desktop-last-frame.png'
    );
    expect(queryByTestId('collapsed-webrtc-preview')).toBeNull();
    await cleanup();
  });

  it('keeps the selected desktop thumbnail on its persisted frame', async () => {
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'desktop-stream': buildDesktopStream('/frames/desktop-last-frame.png'),
        },
      },
    };

    const { getByTestId, queryByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'desktop-stream',
      workspaceId: 'workspace-1',
      deviceId: 'device-1',
      selected: true,
    });

    expect(queryByTestId('collapsed-webrtc-preview')).toBeNull();
    expect(getByTestId('collapsed-preview-frame').getAttribute('src')).toBe(
      '/frames/desktop-last-frame.png'
    );
    await cleanup();
  });

  it('keeps the selected expanded desktop stream on its stable thumbnail frame', async () => {
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'desktop-stream': buildDesktopStream('/frames/desktop-last-frame.png'),
        },
      },
    };

    const { getByTestId, queryByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'desktop-stream',
      workspaceId: 'workspace-1',
      deviceId: 'device-1',
      selected: true,
      allowLiveWebRtcPreview: false,
    });

    expect(queryByTestId('collapsed-webrtc-preview')).toBeNull();
    expect(getByTestId('collapsed-preview-frame').getAttribute('src')).toBe(
      '/frames/desktop-last-frame.png'
    );
    await cleanup();
  });

  it('does not reconnect a selected desktop preview after its persisted lifecycle ended', async () => {
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'desktop-stream': {
            ...buildDesktopStream('/frames/desktop-restored-frame.png'),
            status: 'ended',
          } as LiveStream,
        },
      },
    };

    const { getByTestId, queryByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'desktop-stream',
      selected: true,
    });

    expect(queryByTestId('collapsed-webrtc-preview')).toBeNull();
    expect(getByTestId('collapsed-preview-frame').getAttribute('src')).toBe(
      '/frames/desktop-restored-frame.png'
    );
    await cleanup();
  });

  it('uses the backend stream while the local store is still hydrating', async () => {
    mockLiveStreamState = { streams: { 'session-1': {} } };
    const backendStream = buildDesktopStream('/frames/desktop-backend-frame.png');

    const { getByTestId, queryByTestId, cleanup } = await renderCollapsedStreamPreview({
      sessionId: 'session-1',
      streamId: 'desktop-stream',
      stream: backendStream,
      workspaceId: 'workspace-1',
      deviceId: 'device-1',
      selected: true,
    });

    expect(queryByTestId('collapsed-webrtc-preview')).toBeNull();
    expect(getByTestId('collapsed-preview-frame').getAttribute('src')).toBe(
      '/frames/desktop-backend-frame.png'
    );
    await cleanup();
  });
});

function getMeridianIcon(container: HTMLElement): HTMLImageElement {
  const icon = container.querySelector('img[src="/icons/meridian.png"]');
  if (!(icon instanceof HTMLImageElement)) {
    throw new Error('Expected Meridian app icon to render');
  }
  return icon;
}
