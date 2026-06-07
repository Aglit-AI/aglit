import type { LiveStream } from '@aglit-ai/types';
import { render, waitFor } from '@testing-library/react';

import { CollapsedStreamPreview } from './CollapsedStreamPreview';

let mockLiveStreamState: {
  streams: Record<string, Record<string, LiveStream>>;
} = { streams: {} };
let mockTerminalStreamContent = '';
let mockLoadedTerminalContent = '';

jest.mock('../../../stores/liveStreamStore', () => ({
  useLiveStreamStore: (
    selector: (state: { streams: Record<string, Record<string, LiveStream>> }) => unknown
  ) => selector(mockLiveStreamState),
  deriveStreamTargetHints: () => ({}),
  findBestMatchingLiveStreamAcrossSessions: () => null,
  getVisualFrames: (entry: LiveStream) =>
    (entry.frames ?? []).filter(frame => frame?.type === 'visual'),
  hasUniqueStreamTargetTuple: () => false,
  isTerminalStream: (entry: LiveStream) => entry.appId === 'terminal',
  streamMatchesTargetTuple: () => false,
}));

jest.mock('./useTerminalStream', () => ({
  useTerminalStream: () => ({
    content: mockTerminalStreamContent,
    status: 'running',
    lastChunk: null,
    lastChunkRevision: 0,
    sendInput: jest.fn(),
    resize: jest.fn(),
  }),
}));

jest.mock('./terminalLiveStreamUtils', () => ({
  getTerminalFrames: (frames: Array<{ type?: string }>) =>
    (frames ?? []).filter(frame => frame?.type === 'terminal'),
  hasVisibleTerminalText: (value: string) => value.trim().length > 0,
  loadTerminalContent: jest.fn(() => Promise.resolve(mockLoadedTerminalContent)),
}));

jest.mock('../../shared/SecureMedia', () => ({
  SecureImage: ({ src, className }: { src: string; className?: string }) => (
    <img alt="" data-testid="collapsed-preview-frame" src={src} className={className} />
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

const buildMeridianStream = (): LiveStream =>
  ({
    streamId: 'meridian-stream',
    appId: 'com.meridian.desktop',
    appName: 'Meridian',
    appIcon: '/icons/meridian.png',
    windowId: 'window-1',
    windowName: 'Meridian',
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
        path: '/frames/meridian.png',
        timestamp: 100,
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

describe('CollapsedStreamPreview', () => {
  beforeEach(() => {
    mockTerminalStreamContent = '';
    mockLoadedTerminalContent = '';
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'meridian-stream': buildMeridianStream(),
        },
      },
    };
  });

  it('keeps the Meridian app icon size stable when the thumbnail is emphasized', () => {
    const { container, rerender } = render(
      <CollapsedStreamPreview
        sessionId="session-1"
        streamId="meridian-stream"
        onExpand={() => {}}
      />
    );

    const normalIcon = getMeridianIcon(container);
    const normalIconBox = normalIcon.closest('span');

    expect(normalIcon.className).toContain('h-full');
    expect(normalIcon.className).toContain('w-full');
    expect(normalIconBox?.style.width).toBe('14px');
    expect(normalIconBox?.style.height).toBe('14px');

    rerender(
      <CollapsedStreamPreview
        sessionId="session-1"
        streamId="meridian-stream"
        emphasized
        onExpand={() => {}}
      />
    );

    const emphasizedIcon = getMeridianIcon(container);
    const emphasizedIconBox = emphasizedIcon.closest('span');

    expect(emphasizedIcon.className).toContain('h-full');
    expect(emphasizedIcon.className).toContain('w-full');
    expect(emphasizedIconBox?.style.width).toBe('14px');
    expect(emphasizedIconBox?.style.height).toBe('14px');
  });

  it('uses sanitized PTY frame content for terminal previews even when a visual frame exists', async () => {
    mockLoadedTerminalContent = '\u001b[32mlive pty output\u001b[0m\r\nnext';
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'terminal-stream': buildTerminalStreamWithVisualFrame(),
        },
      },
    };

    const { queryByTestId, getByTestId } = render(
      <CollapsedStreamPreview
        sessionId="session-1"
        streamId="terminal-stream"
        onExpand={() => {}}
      />
    );

    expect(queryByTestId('collapsed-preview-frame')).toBeNull();
    await waitFor(() =>
      expect(getByTestId('collapsed-terminal-pty').textContent).toBe('live pty output\nnext')
    );
    expect(getByTestId('collapsed-terminal-pty').getAttribute('data-auto-focus-terminal')).toBe(
      'false'
    );
  });
});

function getMeridianIcon(container: HTMLElement): HTMLImageElement {
  const icon = container.querySelector('img[src="/icons/meridian.png"]');
  if (!(icon instanceof HTMLImageElement)) {
    throw new Error('Expected Meridian app icon to render');
  }
  return icon;
}
