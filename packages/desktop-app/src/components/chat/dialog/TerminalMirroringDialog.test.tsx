import { describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { TerminalMirroringDialog } from './TerminalMirroringDialog';

let mockTerminalStreamViewMounts = 0;
let mockUseTerminalStreamCalls: Array<Record<string, any>> = [];
let mockTerminalStreamViewProps: Array<Record<string, any>> = [];

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string) => {
      const translations: Record<string, string> = {
        'chat.terminalMirroring.terminal': 'Terminal',
        'chat.terminalMirroring.noActiveSessionOpenTerminal': 'No active session',
        'chat.terminalMirroring.terminalAccessUnavailable': 'Terminal unavailable',
        'chat.terminalMirroring.unableOpenTerminal': 'Unable to open terminal',
        'chat.terminalMirroring.terminalSessionEndedRestart': 'Terminal ended',
        'dialogs.closeDialog': 'Close dialog',
      };
      return translations[key] ?? key;
    },
  }),
}));

jest.mock('../../../utils/remoteScopedNavigation', () => ({
  setPreferredRemoteChatSurface: jest.fn(),
  setPreferredRemoteChatTerminalSession: jest.fn(),
}));

jest.mock('../live-stream/TerminalStreamView', () => ({
  TerminalStreamView: (props: {
    content?: string;
    title?: string;
    variant?: string;
    autoFocusTerminal?: boolean;
  }) => {
    const { content, title } = props;
    const { useEffect } = jest.requireActual<typeof import('react')>('react');
    useEffect(() => {
      mockTerminalStreamViewMounts += 1;
    }, []);
    mockTerminalStreamViewProps.push(props as Record<string, any>);
    return (
      <div data-testid="terminal-stream-view" data-title={title ?? ''}>
        {content ?? ''}
      </div>
    );
  },
}));

jest.mock('../live-stream/useTerminalStream', () => ({
  useTerminalStream: (options: Record<string, any>) => {
    mockUseTerminalStreamCalls.push(options);
    return {
      content: 'terminal output',
      status: 'running',
      lastChunk: null,
      lastChunkRevision: 0,
      sendInput: jest.fn(),
      resize: jest.fn(),
    };
  },
}));

jest.mock('../../terminal/useStandaloneTerminalStream', () => ({
  useStandaloneTerminalStream: () => ({
    content: 'standalone terminal output',
    status: 'running',
    lastChunk: null,
    lastChunkRevision: 0,
    sendInput: jest.fn(),
    resize: jest.fn(),
  }),
}));

const baseProps = {
  isOpen: true,
  isPublicLayout: true,
  embedded: true,
  targetSessionId: 'chat-session-1',
  allowSessionActions: true,
  showInfo: jest.fn<(message: string) => void>(),
  onClose: jest.fn<() => void>(),
  useUniversalWindowedSizing: true,
};

describe('TerminalMirroringDialog', () => {
  beforeEach(() => {
    mockTerminalStreamViewMounts = 0;
    mockUseTerminalStreamCalls = [];
    mockTerminalStreamViewProps = [];
    useLiveStreamStore.getState().clearAll();
  });

  it('opens a dialog with the referenced PTY selected without launching a terminal', async () => {
    const executeTool = jest.fn<any>();
    await act(async () => {
      render(
        <TerminalMirroringDialog
          {...baseProps}
          embedded={false}
          targetSessionId="referenced-chat"
          agentId="referenced-agent"
          workspaceId="workspace-1"
          deviceId="referenced-device"
          allowSessionActions={false}
          executeTool={executeTool}
          initialTerminalSession={{
            sessionId: 'referenced-chat',
            streamId: 'referenced-stream',
            terminalSessionId: 'referenced-pty',
            agentId: 'referenced-agent',
          }}
        />
      );
    });
    await waitFor(() => expect(screen.getByTestId('terminal-stream-view')).toBeTruthy());
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(mockUseTerminalStreamCalls).toContainEqual(
      expect.objectContaining({
        sessionId: 'referenced-chat',
        streamId: 'referenced-stream',
        terminalSessionId: 'referenced-pty',
        agentId: 'referenced-agent',
        enabled: true,
        metadata: expect.objectContaining({
          deviceId: 'referenced-device',
          workspaceId: 'workspace-1',
        }),
      })
    );
    expect(executeTool).not.toHaveBeenCalled();
  });

  it('lets workspace-scoped remote terminal launches resolve the workspace agent on the backend', async () => {
    const executeTool = jest.fn<any>().mockResolvedValue({
      success: true,
      data: {
        sessionId: 'chat-session-1',
        windowId: 'terminal-1',
      },
    });

    await act(async () => {
      render(
        <TerminalMirroringDialog
          {...baseProps}
          agentId="workspace-primary-agent"
          workspaceId="workspace-1"
          executeTool={executeTool}
        />
      );
    });

    await waitFor(() => expect(executeTool).toHaveBeenCalled());
    expect(executeTool.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        toolName: 'p1_terminal',
        agentId: undefined,
        sessionId: 'chat-session-1',
      })
    );
  });

  it('keeps explicit agent routing for non-workspace terminal launches', async () => {
    const executeTool = jest.fn<any>().mockResolvedValue({
      success: true,
      data: {
        sessionId: 'chat-session-2',
        windowId: 'terminal-2',
      },
    });

    await act(async () => {
      render(
        <TerminalMirroringDialog
          {...baseProps}
          targetSessionId="chat-session-2"
          agentId="root-agent"
          workspaceId={null}
          executeTool={executeTool}
        />
      );
    });

    await waitFor(() => expect(executeTool).toHaveBeenCalled());
    expect(executeTool.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        toolName: 'p1_terminal',
        agentId: 'root-agent',
        sessionId: 'chat-session-2',
      })
    );
  });

  it('marks embedded public terminals as remote device terminal streams', async () => {
    const executeTool = jest.fn<any>().mockResolvedValue({
      success: true,
      data: {
        sessionId: 'chat-session-3',
        windowId: 'terminal-3',
      },
    });

    await act(async () => {
      render(
        <TerminalMirroringDialog
          {...baseProps}
          targetSessionId="chat-session-3"
          agentId="root-agent"
          workspaceId={null}
          executeTool={executeTool}
        />
      );
    });

    await waitFor(() => expect(screen.getByTestId('terminal-stream-view')).toBeTruthy());
    expect(mockUseTerminalStreamCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          metadata: expect.objectContaining({
            surface: 'remote-device-terminal',
            agentId: 'root-agent',
          }),
        }),
      ])
    );
    expect(mockTerminalStreamViewProps.at(-1)).toEqual(
      expect.objectContaining({
        variant: 'full',
        autoFocusTerminal: false,
      })
    );
  });

  it('keeps the terminal mounted when the remote surface chat toggle changes', async () => {
    const executeTool = jest.fn<any>();
    const terminalSession = {
      sessionId: 'chat-session-4',
      streamId: 'terminal-4',
      terminalSessionId: 'terminal-4',
      agentId: 'root-agent',
    };

    let rendered: ReturnType<typeof render> | null = null;
    await act(async () => {
      rendered = render(
        <TerminalMirroringDialog
          {...baseProps}
          targetSessionId="chat-session-4"
          agentId="root-agent"
          workspaceId={null}
          executeTool={executeTool}
          allowOpenChatButton
          chatOpen={false}
          onToggleChat={() => {}}
          initialTerminalSession={terminalSession}
        />
      );
    });

    expect(mockTerminalStreamViewMounts).toBe(1);
    expect(executeTool).not.toHaveBeenCalled();

    await act(async () => {
      rendered!.rerender(
        <TerminalMirroringDialog
          {...baseProps}
          targetSessionId="chat-session-4"
          agentId="root-agent"
          workspaceId={null}
          executeTool={executeTool}
          allowOpenChatButton={false}
          chatOpen
          onToggleChat={() => {}}
          initialTerminalSession={terminalSession}
        />
      );
    });

    expect(mockTerminalStreamViewMounts).toBe(1);
    expect(executeTool).not.toHaveBeenCalled();
  });

  it('switches active PTY sessions without remounting or reopening the terminal', async () => {
    const executeTool = jest.fn<any>();
    const terminalSessionA = {
      sessionId: 'chat-session-6',
      streamId: 'terminal-stream-a',
      terminalSessionId: 'terminal-window-a',
      agentId: 'root-agent',
    };
    const terminalSessionB = {
      sessionId: 'chat-session-6',
      streamId: 'terminal-stream-b',
      terminalSessionId: 'terminal-window-b',
      agentId: 'root-agent',
    };

    for (const [descriptor, updatedAt] of [
      [terminalSessionA, 100],
      [terminalSessionB, 200],
    ] as const) {
      useLiveStreamStore.getState().updateStream(
        descriptor.sessionId,
        {
          streamId: descriptor.streamId,
          appId: 'terminal',
          appName: 'Terminal',
          windowId: descriptor.terminalSessionId,
          windowName: 'Terminal',
          status: 'running',
          timestamp: updatedAt,
          createdAt: updatedAt,
          updatedAt,
          sessionId: descriptor.sessionId,
          agentId: descriptor.agentId,
          annotations: [],
          frames: [],
        } as any,
        'root-agent'
      );
    }

    await act(async () => {
      render(
        <TerminalMirroringDialog
          {...baseProps}
          embedded={false}
          targetSessionId="chat-session-6"
          agentId="root-agent"
          workspaceId={null}
          executeTool={executeTool}
          initialTerminalSession={terminalSessionA}
        />
      );
    });

    const terminalButtons = Array.from(
      document.querySelectorAll<HTMLButtonElement>('aside button')
    );
    const newerTerminalButton = terminalButtons.find(button =>
      button.textContent?.includes('Terminal 1')
    );
    expect(newerTerminalButton).toBeDefined();
    expect(mockTerminalStreamViewMounts).toBe(1);
    expect(executeTool).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(newerTerminalButton!);
    });

    expect(newerTerminalButton!.className).toContain('ring-sky-400/30');
    expect(mockTerminalStreamViewMounts).toBe(1);
    expect(executeTool).not.toHaveBeenCalled();
  });

  it('renders unique fallback labels for multiple active PTY sessions', async () => {
    useLiveStreamStore.getState().updateStream(
      'chat-session-5',
      {
        streamId: 'terminal-stream-a',
        appId: 'terminal',
        appName: 'Terminal',
        windowId: 'terminal-window-a',
        windowName: 'Terminal',
        status: 'running',
        timestamp: 100,
        createdAt: 100,
        updatedAt: 100,
        sessionId: 'chat-session-5',
        agentId: 'root-agent',
        annotations: [],
        frames: [],
      } as any,
      'root-agent'
    );
    useLiveStreamStore.getState().updateStream(
      'chat-session-5',
      {
        streamId: 'terminal-stream-b',
        appId: 'terminal',
        appName: 'Terminal',
        windowId: 'terminal-window-b',
        windowName: 'Terminal',
        status: 'running',
        timestamp: 200,
        createdAt: 200,
        updatedAt: 200,
        sessionId: 'chat-session-5',
        agentId: 'root-agent',
        annotations: [],
        frames: [],
      } as any,
      'root-agent'
    );

    await act(async () => {
      render(
        <TerminalMirroringDialog
          {...baseProps}
          embedded={false}
          targetSessionId="chat-session-5"
          agentId="root-agent"
          workspaceId={null}
          executeTool={jest.fn<any>()}
        />
      );
    });

    const options = Array.from(document.querySelectorAll<HTMLButtonElement>('aside button')).map(
      option => option.textContent?.replace(/\s+/g, ' ').trim()
    );
    expect(options).toEqual(['Terminal 1Running', 'Terminal 2Running']);
  });

  it('uses the shared Dialog card for overlay terminals instead of a full-window pane', async () => {
    const executeTool = jest.fn<any>();
    const terminalSession = {
      sessionId: 'chat-session-7',
      streamId: 'terminal-7',
      terminalSessionId: 'terminal-7',
      agentId: 'root-agent',
    };

    await act(async () => {
      render(
        <TerminalMirroringDialog
          {...baseProps}
          embedded={false}
          targetSessionId="chat-session-7"
          agentId="root-agent"
          workspaceId={null}
          executeTool={executeTool}
          initialTerminalSession={terminalSession}
        />
      );
    });

    const dialog = await screen.findByRole('dialog');
    expect(dialog.getAttribute('data-dialog-layout')).toBe('modal');
    expect(dialog.className).toContain('max-w-5xl');
    expect(dialog.className).not.toContain('rounded-none');
    expect(dialog.className).toContain('min-h-[min(70vh,640px)]');
    expect(screen.getByRole('heading', { name: 'Terminal' })).toBeTruthy();
    expect(screen.getByTestId('terminal-stream-view')).toBeTruthy();
  });
});
