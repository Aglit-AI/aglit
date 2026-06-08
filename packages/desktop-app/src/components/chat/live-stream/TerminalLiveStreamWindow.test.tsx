import type { LiveStream } from '@aglit-ai/types';
import { render, screen } from '@testing-library/react';

import { TerminalLiveStreamWindow } from './TerminalLiveStreamWindow';

let mockTerminalContent = '';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string) => {
      const translations: Record<string, string> = {
        'liveStream.terminalWindow.noOutputYet': 'No output yet',
      };
      return translations[key] ?? key;
    },
  }),
}));

jest.mock('./useTerminalStream', () => ({
  useTerminalStream: () => ({
    content: mockTerminalContent,
    status: 'running',
    lastChunk: null,
    lastChunkRevision: 0,
    sendInput: jest.fn(),
    resize: jest.fn(),
  }),
}));

jest.mock('./LiveStreamWindowHeader', () => ({
  LiveStreamWindowHeader: () => null,
}));

jest.mock('./LiveStreamWindowFooter', () => ({
  PREVIEW_FOOTER_HEIGHT: 24,
  LiveStreamWindowFooter: () => null,
}));

jest.mock('./terminalLiveStreamUtils', () => ({
  formatFooterText: () => '',
  formatTimestamp: () => '',
  getLatestAnnotation: () => null,
  getLatestPreviewLine: (content: string) => content,
  getTerminalFrames: () => [],
  hasVisibleTerminalText: (content: string) => content.trim().length > 0,
  loadTerminalContent: () => Promise.resolve(''),
  terminalContentCache: new Map(),
  truncateText: (content: string) => content,
}));

jest.mock('./TerminalStreamView', () => ({
  TerminalStreamView: ({
    content,
    disableScroll,
    streamId,
    variant,
  }: {
    content: string;
    disableScroll?: boolean;
    streamId?: string;
    variant?: string;
  }) => (
    <div
      data-disable-scroll={disableScroll ? 'true' : 'false'}
      data-stream-id={streamId ?? ''}
      data-testid="terminal-stream-view"
      data-variant={variant ?? ''}
    >
      {content}
    </div>
  ),
}));

const buildTerminalEvent = (): LiveStream =>
  ({
    streamId: 'terminal-stream-1',
    appId: 'terminal',
    appName: 'Terminal',
    appIcon: null,
    windowId: 'terminal-window-1',
    windowName: 'Terminal',
    status: 'running',
    timestamp: 100,
    createdAt: 100,
    updatedAt: 100,
    sessionId: 'chat-session-1',
    agentId: 'root-agent',
    annotations: [],
    frames: [],
  }) as LiveStream;

describe('TerminalLiveStreamWindow', () => {
  beforeEach(() => {
    mockTerminalContent = '';
  });

  it('mounts the compact PTY renderer for previews before output arrives', () => {
    render(
      <TerminalLiveStreamWindow
        event={buildTerminalEvent()}
        variant="preview"
        borderless
        showControls={false}
      />
    );

    const streamView = screen.getByTestId('terminal-stream-view');
    expect(streamView.getAttribute('data-variant')).toBe('compact');
    expect(streamView.getAttribute('data-disable-scroll')).toBe('true');
    expect(streamView.getAttribute('data-stream-id')).toBe('terminal-stream-1');
    expect(screen.getByText('No output yet')).toBeTruthy();
  });

  it('caps terminal preview height by viewport height instead of a pixel-only thumbnail size', () => {
    render(
      <TerminalLiveStreamWindow
        event={buildTerminalEvent()}
        variant="preview"
        borderless
        showControls={false}
      />
    );

    const body = screen.getByTestId('terminal-stream-view').parentElement as HTMLElement;
    const root = body.parentElement as HTMLElement;
    expect(root.style.minHeight).toBe('min(22vh, 150px)');
    expect(root.getAttribute('style')).toContain('min-height: min(22vh, 150px)');
  });
});
