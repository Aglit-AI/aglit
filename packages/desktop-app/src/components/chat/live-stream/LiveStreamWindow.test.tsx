import type { LiveStream } from '@aglit-ai/types';
import { render, screen } from '@testing-library/react';

import { LiveStreamWindow } from './LiveStreamWindow';

let mockMatchedStream: LiveStream | null = null;

jest.mock('../../../stores/liveStreamStore', () => ({
  useLiveStreamStore: (
    selector: (state: { streams: Record<string, Record<string, LiveStream>> }) => unknown
  ) => selector({ streams: { 'session-1': {} } }),
  findBestMatchingLiveStreamAcrossSessions: () => mockMatchedStream,
}));

jest.mock('./VisualLiveStreamWindow', () => ({
  VisualLiveStreamWindow: ({ event, startFrame }: { event: LiveStream; startFrame?: number }) => (
    <div
      data-testid="visual-live-stream-window"
      data-app-id={event.appId}
      data-start-frame={startFrame}
    />
  ),
}));

jest.mock('./WebRTCLiveStreamWindow', () => ({
  WebRTCLiveStreamWindow: ({
    event,
    signalingSessionId,
    allowPreviewWebRtc,
    showAuditFramesByDefault,
  }: {
    event: LiveStream;
    signalingSessionId?: string;
    allowPreviewWebRtc?: boolean;
    showAuditFramesByDefault?: boolean;
  }) => (
    <div
      data-testid="webrtc-live-stream-window"
      data-app-id={event.appId}
      data-signaling-session-id={signalingSessionId ?? ''}
      data-allow-preview-webrtc={allowPreviewWebRtc ? 'true' : 'false'}
      data-show-audit-frames={showAuditFramesByDefault ? 'true' : 'false'}
    />
  ),
}));

jest.mock('./FileLiveStreamWindow', () => ({
  FileLiveStreamWindow: () => <div data-testid="file-live-stream-window" />,
}));

jest.mock('./MusicLiveStreamWindow', () => ({
  MusicLiveStreamWindow: () => <div data-testid="music-live-stream-window" />,
}));

jest.mock('./SessionFileActivityStreamWindow', () => ({
  SessionFileActivityStreamWindow: () => <div data-testid="session-file-activity-stream-window" />,
}));

jest.mock('./SketchLiveStreamWindow', () => ({
  SketchLiveStreamWindow: () => <div data-testid="sketch-live-stream-window" />,
}));

jest.mock('./TerminalLiveStreamWindow', () => ({
  TerminalLiveStreamWindow: () => <div data-testid="terminal-live-stream-window" />,
}));

jest.mock('./webRtcLiveStreamShared', () => ({
  ...jest.requireActual('./webRtcLiveStreamShared'),
  isScopedRemoteChat: () => true,
}));

const buildDesktopEvent = (): LiveStream => ({
  streamId: 'display-1',
  appId: 'desktop',
  appName: 'Desktop',
  appIcon: null,
  windowId: 'display:1',
  windowName: 'Desktop #1',
  timestamp: Date.now(),
  createdAt: Date.now(),
  updatedAt: Date.now(),
  status: 'running',
  frames: [],
  annotations: [],
  sessionId: 'session-1',
  agentId: 'agent-1',
});

describe('LiveStreamWindow', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'RTCPeerConnection', {
      configurable: true,
      writable: true,
      value: function MockRTCPeerConnection() {},
    });
    mockMatchedStream = null;
  });

  it('keeps an explicitly selected preview on the WebRTC viewer', () => {
    render(
      <LiveStreamWindow event={buildDesktopEvent()} variant="preview" allowPreviewWebRtc={true} />
    );

    expect(
      screen.getByTestId('webrtc-live-stream-window').getAttribute('data-allow-preview-webrtc')
    ).toBe('true');
    expect(screen.queryByTestId('visual-live-stream-window')).toBeNull();
  });

  it('opens WebRTC stream history when requested by the containing dialog', () => {
    render(
      <LiveStreamWindow
        event={buildDesktopEvent()}
        variant="full"
        showAuditFramesByDefault={true}
      />
    );

    expect(
      screen.getByTestId('webrtc-live-stream-window').getAttribute('data-show-audit-frames')
    ).toBe('true');
  });

  it('keeps an explicit saved browser frame selected instead of auto-opening live', () => {
    const timestamp = Date.now();
    render(
      <LiveStreamWindow
        event={{
          ...buildDesktopEvent(),
          streamId: 'browser-audit-explicit-frame',
          appId: 'com.google.Chrome',
          type: 'browser',
          tabId: '41',
          frames: [{ type: 'visual', path: '/saved-browser.png', timestamp }],
        }}
        variant="full"
        startFrame={timestamp}
        showAuditFramesByDefault
      />
    );

    expect(screen.getByTestId('visual-live-stream-window').getAttribute('data-start-frame')).toBe(
      String(timestamp)
    );
    expect(screen.queryByTestId('webrtc-live-stream-window')).toBeNull();
  });

  it('preserves the WebRTC component while moving between expanded and preview layouts', () => {
    const event = buildDesktopEvent();
    const { rerender } = render(<LiveStreamWindow event={event} variant="full" />);
    const expandedViewer = screen.getByTestId('webrtc-live-stream-window');

    rerender(<LiveStreamWindow event={event} variant="preview" allowPreviewWebRtc={true} />);

    expect(screen.getByTestId('webrtc-live-stream-window')).toBe(expandedViewer);
    expect(screen.queryByTestId('visual-live-stream-window')).toBeNull();
  });

  it('passes an explicit signaling session id to WebRTC windows for synthetic stream sessions', () => {
    render(
      <LiveStreamWindow
        event={{
          ...buildDesktopEvent(),
          sessionId: 'stream-only-default-device-root-agent',
        }}
        signalingSessionId="chat-session-1"
        variant="preview"
        allowPreviewWebRtc={true}
      />
    );

    expect(
      screen.getByTestId('webrtc-live-stream-window').getAttribute('data-signaling-session-id')
    ).toBe('chat-session-1');
  });

  it('keeps frame proof visible while WebRTC waits for a durable chat session', () => {
    render(
      <LiveStreamWindow
        event={buildDesktopEvent()}
        signalingSessionId="__new-chat-draft__"
        deferWebRtc={true}
        variant="preview"
      />
    );

    expect(screen.getByTestId('visual-live-stream-window')).toBeTruthy();
    expect(screen.queryByTestId('webrtc-live-stream-window')).toBeNull();
  });

  it('routes with the resolved live stream app id after matching a thumbnail target', () => {
    mockMatchedStream = {
      ...buildDesktopEvent(),
      streamId: 'meridian-window-978',
      appId: 'com.meridian.desktop',
      appName: 'Meridian',
      windowId: '978',
      windowName: 'Meridian',
      status: 'ended',
      frames: [
        {
          type: 'visual',
          path: '/tmp/meridian.png',
          timestamp: Date.now(),
        },
      ],
    };

    render(
      <LiveStreamWindow
        event={{
          ...buildDesktopEvent(),
          streamId: 'tool-preview',
          appId: 'terminal',
          windowId: '978',
        }}
        variant="full"
      />
    );

    const visualWindow = screen.getByTestId('webrtc-live-stream-window');
    expect(visualWindow).toBeTruthy();
    expect(visualWindow.getAttribute('data-app-id')).toBe('com.meridian.desktop');
    expect(screen.queryByTestId('terminal-live-stream-window')).toBeNull();
  });
});
