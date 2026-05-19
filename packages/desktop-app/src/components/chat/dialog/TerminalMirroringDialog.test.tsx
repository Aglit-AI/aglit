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
    launchTerminal,
    onStatusChange,
  }: {
    launchTerminal: () => Promise<unknown>;
    onStatusChange?: (status: string) => void;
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
    return <div data-testid="interactive-terminal" />;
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
});
