import { describe, expect, it, jest } from '@jest/globals';
import { act, render, waitFor } from '@testing-library/react';

import { TerminalMirroringDialog } from './TerminalMirroringDialog';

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

jest.mock('../../terminal/InteractiveTerminal', () => ({
  InteractiveTerminal: ({
    keyboardPanelPlacement,
    launchTerminal,
    metadata,
    onStatusChange,
    showKeyboardPanel,
  }: {
    keyboardPanelPlacement?: string;
    launchTerminal: () => Promise<unknown>;
    metadata?: Record<string, unknown>;
    onStatusChange?: (status: string) => void;
    showKeyboardPanel?: boolean;
  }) => {
    const { useEffect } = jest.requireActual<typeof import('react')>('react');
    useEffect(() => {
      let mounted = true;
      void launchTerminal().then(() => {
        if (mounted) {
          onStatusChange?.('running');
        }
      });
      return () => {
        mounted = false;
      };
    }, [launchTerminal, onStatusChange]);
    return (
      <div
        data-keyboard-panel-placement={keyboardPanelPlacement ?? ''}
        data-metadata={JSON.stringify(metadata ?? {})}
        data-show-keyboard-panel={showKeyboardPanel ? 'true' : 'false'}
        data-testid="interactive-terminal"
      />
    );
  },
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
        workspaceId: 'workspace-1',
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
        workspaceId: undefined,
        sessionId: 'chat-session-2',
      })
    );
  });

  it('marks embedded public terminals as remote device terminal streams with footer actions', async () => {
    const executeTool = jest.fn<any>().mockResolvedValue({
      success: true,
      data: {
        sessionId: 'chat-session-3',
        windowId: 'terminal-3',
      },
    });

    let rendered: ReturnType<typeof render> | null = null;
    await act(async () => {
      rendered = render(
        <TerminalMirroringDialog
          {...baseProps}
          targetSessionId="chat-session-3"
          agentId="root-agent"
          workspaceId={null}
          executeTool={executeTool}
        />
      );
    });

    const terminal = rendered!.getByTestId('interactive-terminal');
    expect(terminal.getAttribute('data-show-keyboard-panel')).toBe('true');
    expect(terminal.getAttribute('data-keyboard-panel-placement')).toBe('footer');
    expect(JSON.parse(terminal.getAttribute('data-metadata') ?? '{}')).toEqual(
      expect.objectContaining({ surface: 'remote-device-terminal', agentId: 'root-agent' })
    );
  });
});
