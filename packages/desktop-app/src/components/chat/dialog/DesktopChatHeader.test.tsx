import type { ReactElement } from 'react';

import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react';

import { DesktopChatHeader } from './DesktopChatHeader';

jest.mock('react', () => jest.requireActual('react'));

jest.mock('../../../analytics', () => ({
  __esModule: true,
  default: {
    trackEvent: jest.fn(),
  },
}));

jest.mock('../../../config/remote-runtime', () => ({
  getRemoteRuntime: () => ({ enabled: false }),
}));

jest.mock('../../../i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string, params?: Record<string, string>) => {
      const translations: Record<string, string> = {
        'chatHeader.settings': 'Chat settings',
        'chatHeader.settingsForChat': `Chat settings for ${params?.chatTitle ?? ''}`,
        'chatHeader.agentConfigSettings': 'Agent Settings',
        'chatHeader.interactiveSession': 'Interactive session',
        'chatHeader.goBack': 'Go back',
        'chatHeader.autopilot': 'Autopilot',
        'chatHeader.autopilotOn': 'Autopilot On',
        'chatHeader.autopilotOff': 'Autopilot Off',
        'chatHeader.popOutToOverlay': 'Pop out to overlay',
        'chatHeader.agentMemory': 'Agent memory',
        'chatHeader.openTerminal': 'Open terminal',
        'chatHeader.openComputer': 'Open desktop',
        'chat.overlay.closeWindow': 'Close window',
      };
      return translations[key] ?? key;
    },
  }),
}));

jest.mock('../../../stores/agentStore', () => ({
  useAgentStore: (selector?: (state: { agents: any[] }) => unknown) =>
    selector ? selector({ agents: [] }) : { agents: [] },
}));

const providerSettingsState = {
  developerModeEnabled: false,
  isInitialized: true,
  toolApprovalMode: 'intelligent',
  setToolApprovalMode: jest.fn<
    (mode: 'all' | 'read_only' | 'intelligent' | 'none') => Promise<void>
  >(() => Promise.resolve()),
  refresh: jest.fn<() => Promise<void>>(() => Promise.resolve()),
};

jest.mock('../../../stores/providerSettingsStore', () => ({
  useProviderSettingsStore: (selector?: (state: typeof providerSettingsState) => unknown) =>
    selector ? selector(providerSettingsState) : providerSettingsState,
}));

jest.mock('../ChatPublishDialog', () => ({
  ChatPublishDialog: () => null,
}));

jest.mock('./AgentMemoryDialog', () => ({
  AgentMemoryDialog: () => null,
}));

jest.mock('./ChatDocsDialog', () => ({
  ChatDocsDialog: () => null,
}));

jest.mock('../../home/HomeAgentSettingsDialogs', () => ({
  HomeAgentSettingsDialogs: () => null,
}));

jest.mock('./chatSettingsStore', () => ({
  useChatSettingsStore: (selector?: (state: { openSettings: jest.Mock }) => unknown) =>
    selector ? selector({ openSettings: jest.fn() }) : { openSettings: jest.fn() },
}));

const renderHeader = async (element: ReactElement) => {
  const rendered = render(element);
  const host = rendered.container;

  return {
    host,
    cleanup: async () => {
      rendered.unmount();
    },
  };
};

describe('DesktopChatHeader', () => {
  it('places a parent Project icon before the task ID without repeating it beside the title', async () => {
    const onOpenProject = jest.fn();
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={null}
        agentId="agle"
        allowSessionActions={true}
        chatTitle="Repair Tasks"
        currentSession={{ taskId: 'TASK-43' } as any}
        project={{ id: 'project', name: 'Sprint', color: '#10b981', isSelf: false }}
        onOpenProject={onOpenProject}
      />
    );
    const icon = host.querySelector('button[aria-label="Open Project: Sprint"]');
    expect(icon?.nextElementSibling?.textContent).toBe('TASK-43');
    expect(host.querySelectorAll('.lucide-folder-kanban')).toHaveLength(1);
    fireEvent.click(icon!);
    expect(onOpenProject).toHaveBeenCalledTimes(1);
    await cleanup();
  });

  it('places a Project’s own icon only before its title', async () => {
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={null}
        agentId="agle"
        allowSessionActions={true}
        chatTitle="Sprint"
        currentSession={{ taskId: 'TASK-44' } as any}
        project={{ id: 'project', name: 'Sprint', color: '#f59e0b', isSelf: true }}
      />
    );
    expect(
      host.querySelector('[aria-label="Project: Sprint"]')?.nextElementSibling?.textContent
    ).toBe('Sprint');
    expect(host.querySelectorAll('.lucide-folder-kanban')).toHaveLength(1);
    expect(host.querySelector('button[aria-label="Open Project: Sprint"]')).toBeNull();
    await cleanup();
  });

  beforeEach(() => {
    providerSettingsState.developerModeEnabled = false;
    providerSettingsState.isInitialized = true;
    providerSettingsState.toolApprovalMode = 'intelligent';
    providerSettingsState.setToolApprovalMode.mockClear();
    providerSettingsState.refresh.mockClear();
  });

  it('renders agent info and action buttons in default mode', async () => {
    // Default header should render uniform controls.
    providerSettingsState.developerModeEnabled = true;
    const onAgentClick = jest.fn();
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={{
          id: 'agent-1',
          name: 'Atlas',
          picture: null,
          description: 'Primary agent',
          shortDescription: 'Short',
        }}
        agentId="agent-1"
        allowSessionActions={true}
        onAgentClick={onAgentClick}
        sessionId="session-1"
      />
    );

    expect(host.textContent).toContain('Atlas');
    expect(host.textContent).toContain('Short');
    expect(host.textContent).not.toContain('Publish');
    expect(host.textContent).not.toContain('Docs');

    const settingsButton = host.querySelector('button[aria-label="Agent Settings"]');

    expect(settingsButton).not.toBeNull();

    await cleanup();
  });

  it('keeps agent settings visible when developer mode is disabled', async () => {
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={{
          id: 'agent-1',
          name: 'Atlas',
          picture: null,
          description: 'Primary agent',
          shortDescription: 'Short',
        }}
        agentId="agent-1"
        allowSessionActions={true}
        variant="publicChat"
        sessionId="session-1"
      />
    );

    expect(host.querySelector('button[aria-label="Agent Settings"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label^="Chat settings"]')).toBeNull();

    await cleanup();
  });

  it('uses public chat layout and shows a back button', async () => {
    // Public chat headers hide publish/docs and show back navigation.
    const onBack = jest.fn();
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={null}
        agentId="public-agent"
        allowSessionActions={false}
        variant="publicChat"
        onBack={onBack}
      />
    );

    expect(host.textContent).toContain('public-agent');
    expect(host.textContent).not.toContain('Publish');
    expect(host.textContent).not.toContain('Docs');

    const backButton = host.querySelector('button[aria-label="Go back"]');
    expect(backButton).not.toBeNull();
    if (backButton) {
      await act(async () => {
        fireEvent.click(backButton);
      });
    }
    expect(onBack).toHaveBeenCalled();

    await cleanup();
  });

  it('shows the chat title as subtitle in windowed mode', async () => {
    const onAutopilotToggle = jest.fn();
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={{
          id: 'agent-1',
          name: 'Atlas',
          picture: null,
          description: 'Primary agent',
          shortDescription: 'Short',
        }}
        agentId="agent-1"
        allowSessionActions={true}
        variant="windowed"
        chatTitle="Sprint planning notes"
        onAutopilotToggle={onAutopilotToggle}
        sessionId="session-1"
      />
    );

    expect(host.textContent).toContain('Atlas');
    expect(host.textContent).not.toContain('Autopilot');
    expect(host.textContent).toContain('Sprint planning notes');
    expect(host.textContent).not.toContain('Short');

    await cleanup();
  });

  it('shows the chat title as subtitle in public chat mode', async () => {
    const onAutopilotToggle = jest.fn();
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={{
          id: 'agent-1',
          name: 'Atlas',
          picture: null,
          description: 'Primary agent',
          shortDescription: 'Short',
        }}
        agentId="agent-1"
        allowSessionActions={true}
        variant="publicChat"
        chatTitle="Remote incident triage"
        onAutopilotToggle={onAutopilotToggle}
        sessionId="session-1"
      />
    );

    expect(host.textContent).toContain('Atlas');
    expect(host.textContent).not.toContain('Autopilot');
    expect(host.textContent).toContain('Remote incident triage');
    expect(host.textContent).not.toContain('Short');

    await cleanup();
  });

  it('adds extra safe-area spacing for the compact mobile public header', async () => {
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={{ id: 'agent-1', name: 'Atlas', picture: null }}
        agentId="agent-1"
        allowSessionActions={true}
        variant="publicChat"
        compactMobilePublicHeader={true}
        sessionId="session-1"
      />
    );

    const header = host.querySelector('header[data-chat-dialog-header="true"]');
    expect(header?.className).toContain('pt-[calc(env(safe-area-inset-top)+0.75rem)]');
    expect(header?.className).toContain('pl-[max(env(safe-area-inset-left),0.5rem)]');
    expect(header?.className).toContain('pr-[max(env(safe-area-inset-right),0.5rem)]');

    await cleanup();
  });

  it('shows autopilot as an approval mode inside the agent menu', async () => {
    const onAutopilotToggle = jest.fn();
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={{
          id: 'agent-1',
          name: 'Atlas',
          picture: null,
          description: 'Primary agent',
          shortDescription: 'Short',
        }}
        agentId="agent-1"
        allowSessionActions={true}
        onAutopilotToggle={onAutopilotToggle}
        autopilotEnabled={false}
        sessionId="session-1"
      />
    );

    expect(host.querySelector('button[aria-label="Autopilot is off"]')).toBeNull();

    const menuButton = host.querySelector('button[aria-label="Open agent menu"]');
    expect(menuButton).not.toBeNull();
    if (menuButton) {
      await act(async () => {
        fireEvent.click(menuButton);
      });
    }

    const approvalSelect = document.body.querySelector(
      'select[aria-label="Approval mode"]'
    ) as HTMLSelectElement | null;
    expect(approvalSelect).not.toBeNull();
    expect(approvalSelect?.value).toBe('intelligent');
    expect(document.body.textContent).toContain('Read only');
    expect(document.body.textContent).toContain('Intelligent');
    expect(document.body.textContent).toContain('Autopilot');

    if (approvalSelect) {
      await act(async () => {
        fireEvent.change(approvalSelect, { target: { value: 'approve-all' } });
      });
    }
    expect(onAutopilotToggle).toHaveBeenCalledWith(true);

    await cleanup();
  });

  it('updates the approval mode from the agent menu', async () => {
    const onAutopilotToggle = jest.fn();
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={{
          id: 'agent-1',
          name: 'Atlas',
          picture: null,
          description: 'Primary agent',
          shortDescription: 'Short',
        }}
        agentId="agent-1"
        allowSessionActions={true}
        onAutopilotToggle={onAutopilotToggle}
        autopilotEnabled={false}
        sessionId="session-1"
      />
    );

    const menuButton = host.querySelector('button[aria-label="Open agent menu"]');
    expect(menuButton).not.toBeNull();
    if (menuButton) {
      await act(async () => {
        fireEvent.click(menuButton);
      });
    }

    const approvalSelect = document.body.querySelector(
      'select[aria-label="Approval mode"]'
    ) as HTMLSelectElement | null;
    expect(approvalSelect).not.toBeNull();
    if (approvalSelect) {
      await act(async () => {
        fireEvent.change(approvalSelect, { target: { value: 'read_only' } });
      });
    }
    expect(onAutopilotToggle).toHaveBeenCalledWith(false);
    expect(providerSettingsState.setToolApprovalMode).toHaveBeenCalledWith('read_only');

    await cleanup();
  });

  it('prefers an explicit chat subtitle over chat title and agent description', async () => {
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={{
          id: 'agent-1',
          name: 'Atlas',
          picture: null,
          description: 'Primary agent',
          shortDescription: 'Short',
        }}
        agentId="agent-1"
        allowSessionActions={true}
        variant="windowed"
        chatTitle="Session title"
        chatSubtitle="First real user message"
        sessionId="session-1"
      />
    );

    expect(host.textContent).toContain('First real user message');
    expect(host.textContent).not.toContain('Short');

    await cleanup();
  });

  it('suppresses fallback subtitle text for remote desktop split chat headers', async () => {
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={{
          id: 'agent-1',
          name: 'Atlas',
          picture: null,
          description: 'Primary agent',
          shortDescription: 'Short',
        }}
        agentId="agent-1"
        allowSessionActions={true}
        variant="publicChat"
        chatTitle=""
        suppressSubtitleFallback={true}
        sessionId="session-1"
        currentSession={
          {
            id: 'session-1',
            title: 'Visible Desktop Marker',
            messages: [
              {
                role: 'user',
                content: 'What exact marker is visible?',
              },
            ],
          } as any
        }
      />
    );

    expect(host.textContent).toContain('Atlas');
    expect(host.textContent).not.toContain('Visible Desktop Marker');
    expect(host.textContent).not.toContain('What exact marker is visible?');
    expect(host.textContent).not.toContain('Short');

    await cleanup();
  });

  it('shows Report Issue in the agent menu and calls the callback', async () => {
    providerSettingsState.developerModeEnabled = true;
    const onReportIssue = jest.fn();
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={{
          id: 'agent-1',
          name: 'Atlas',
          picture: null,
          description: 'Primary agent',
          shortDescription: 'Short',
        }}
        agentId="agent-1"
        allowSessionActions={true}
        sessionId="session-1"
        onReportIssue={onReportIssue}
      />
    );

    const menuButton = host.querySelector('button[aria-label="Open agent menu"]');
    expect(menuButton).not.toBeNull();
    if (menuButton) {
      await act(async () => {
        fireEvent.click(menuButton);
      });
    }

    const reportIssueButton = Array.from(document.querySelectorAll('button')).find(button =>
      button.textContent?.includes('Report Issue')
    );
    expect(reportIssueButton).not.toBeNull();
    if (reportIssueButton) {
      await act(async () => {
        fireEvent.click(reportIssueButton);
      });
    }

    expect(onReportIssue).toHaveBeenCalledTimes(1);

    await cleanup();
  });

  it('renders the desktop button when remote computer control is available', async () => {
    const onOpenComputer = jest.fn();
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={null}
        agentId="public-agent"
        allowSessionActions={true}
        variant="publicChat"
        onOpenComputer={onOpenComputer}
        computerActive={true}
      />
    );

    const computerButton = host.querySelector('button[aria-label="Open desktop"]');
    expect(computerButton).not.toBeNull();
    expect(computerButton?.getAttribute('aria-pressed')).toBe('true');
    if (computerButton) {
      await act(async () => {
        fireEvent.click(computerButton);
      });
    }
    expect(onOpenComputer).toHaveBeenCalledTimes(1);

    await cleanup();
  });

  it('places the agent menu before desktop and terminal controls', async () => {
    const onOpenTerminal = jest.fn();
    const onOpenComputer = jest.fn();
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={{
          id: 'agent-1',
          name: 'Atlas',
          picture: null,
          description: 'Primary agent',
          shortDescription: 'Short',
        }}
        agentId="agent-1"
        allowSessionActions={true}
        variant="publicChat"
        onOpenTerminal={onOpenTerminal}
        onOpenComputer={onOpenComputer}
      />
    );

    const menuButton = host.querySelector('button[aria-label="Open agent menu"]');
    const terminalButton = host.querySelector('button[aria-label="Open terminal"]');
    const computerButton = host.querySelector('button[aria-label="Open desktop"]');

    expect(menuButton).not.toBeNull();
    expect(terminalButton).not.toBeNull();
    expect(computerButton).not.toBeNull();
    if (!menuButton || !computerButton || !terminalButton) {
      throw new Error('Expected chat header action controls to render');
    }
    expect(menuButton.compareDocumentPosition(computerButton)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(computerButton.compareDocumentPosition(terminalButton)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(menuButton.compareDocumentPosition(terminalButton)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );

    await cleanup();
  });
});

test('renders a configured meeting icon for a task header', async () => {
  const {host,cleanup}=await renderHeader(<DesktopChatHeader agent={null} agentId="agle" allowSessionActions={false} chatTitle="Hourly Standup" taskIcon="meeting" />);
  expect(host.querySelector('[aria-label="Meeting icon"]')).not.toBeNull();
  await cleanup();
});
