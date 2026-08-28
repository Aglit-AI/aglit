import type { LiveStream } from '@aglit-ai/types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { focusLiveStreamPreviewTarget } from '../tool-previews/preview-focus';
import { ActivityStreamDialog } from './ActivityStreamDialog';

jest.mock('../tool-previews/preview-focus', () => ({
  focusLiveStreamPreviewTarget: jest.fn().mockResolvedValue(true),
}));

jest.mock('../live-stream/LiveStreamWindow', () => ({
  LiveStreamWindow: ({
    startFrame,
    showAuditFramesByDefault,
    showControls,
    hideWindowHeader,
  }: {
    startFrame?: number;
    showAuditFramesByDefault?: boolean;
    showControls?: boolean;
    hideWindowHeader?: boolean;
  }) => (
    <div
      data-testid="activity-stream-window"
      data-start-frame={startFrame}
      data-show-audit-frames={String(showAuditFramesByDefault)}
      data-show-controls={String(showControls)}
      data-hide-window-header={String(hideWindowHeader)}
    />
  ),
}));

jest.mock('./ChatSurfaceDialog', () => ({
  ChatSurfaceDialog: ({
    title,
    headerExtra,
    children,
  }: {
    title: string;
    headerExtra?: React.ReactNode;
    children: React.ReactNode;
  }) => (
    <section data-testid="chat-surface-dialog">
      <h2>{title}</h2>
      {headerExtra}
      {children}
    </section>
  ),
}));

const buildStream = (): LiveStream =>
  ({
    streamId: 'browser-tab-41',
    appId: 'com.google.Chrome',
    appName: 'Chrome',
    displayName: 'Aglit Workspace',
    type: 'browser',
    tabId: '41',
    windowId: 'window:1736',
    sessionId: 'session-stream',
    agentId: 'agent-stream',
    frames: [
      { type: 'visual', path: '/frame-1.png', timestamp: 100 },
      { type: 'terminal', path: '/terminal.txt', timestamp: 200 },
      { type: 'visual', path: '/frame-2.png', timestamp: 300 },
    ],
  }) as LiveStream;

describe('ActivityStreamDialog', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('opens on the latest visual frame with frame history visible', () => {
    render(
      <ActivityStreamDialog
        isOpen
        stream={buildStream()}
        workspaceId="workspace-1"
        deviceId="device-1"
        onClose={jest.fn()}
      />
    );

    expect(screen.getByTestId('chat-surface-dialog').textContent).toContain('Aglit Workspace');
    expect(screen.getByRole('button', { name: 'Bring Aglit Workspace to front' })).not.toBeNull();
    const streamWindow = screen.getByTestId('activity-stream-window');
    expect(streamWindow.getAttribute('data-start-frame')).toBe('300');
    expect(streamWindow.getAttribute('data-show-audit-frames')).toBe('true');
    expect(streamWindow.getAttribute('data-show-controls')).toBe('false');
    expect(streamWindow.getAttribute('data-hide-window-header')).toBe('true');
  });

  it('focuses the exact stream target from the dialog button', async () => {
    const stream = buildStream();
    render(
      <ActivityStreamDialog
        isOpen
        stream={stream}
        sessionId="fallback-session"
        agentId="fallback-agent"
        workspaceId="workspace-1"
        onClose={jest.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Bring Aglit Workspace to front' }));

    await waitFor(() =>
      expect(focusLiveStreamPreviewTarget).toHaveBeenCalledWith({
        stream,
        agentId: 'agent-stream',
        sessionId: 'session-stream',
        workspaceId: 'workspace-1',
      })
    );
  });
});
