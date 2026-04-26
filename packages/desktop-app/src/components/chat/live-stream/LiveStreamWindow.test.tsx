import type { LiveStream } from '@aglit-ai/types';
import { render, screen } from '@testing-library/react';

import { LiveStreamWindow } from './LiveStreamWindow';

jest.mock('../../../stores/liveStreamStore', () => ({
  useLiveStreamStore: () => null,
  findBestMatchingLiveStreamAcrossSessions: () => null,
}));

jest.mock('./VisualLiveStreamWindow', () => ({
  VisualLiveStreamWindow: () => <div data-testid="visual-live-stream-window" />,
}));

jest.mock('./WebRTCLiveStreamWindow', () => ({
  WebRTCLiveStreamWindow: () => <div data-testid="webrtc-live-stream-window" />,
}));

jest.mock('./FileLiveStreamWindow', () => ({
  FileLiveStreamWindow: () => <div data-testid="file-live-stream-window" />,
}));

jest.mock('./MusicLiveStreamWindow', () => ({
  MusicLiveStreamWindow: () => <div data-testid="music-live-stream-window" />,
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
  });

  it('auto-requests dedicated WebRTC for scoped remote preview desktop streams', () => {
    render(<LiveStreamWindow event={buildDesktopEvent()} variant="preview" />);

    expect(screen.getByTestId('webrtc-live-stream-window')).toBeTruthy();
    expect(screen.queryByTestId('visual-live-stream-window')).toBeNull();
  });
});
