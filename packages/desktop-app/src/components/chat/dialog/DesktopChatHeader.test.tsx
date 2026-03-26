import type { ReactElement } from 'react';

import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react';
import path from 'node:path';

import { DesktopChatHeader } from './DesktopChatHeader';

jest.mock('react', () =>
  jest.requireActual(path.resolve(__dirname, '../../../../../../node_modules/react'))
);

const providerSettingsState = {
  developerModeEnabled: false,
  isInitialized: true,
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
  beforeEach(() => {
    providerSettingsState.developerModeEnabled = false;
    providerSettingsState.isInitialized = true;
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

    const settingsButton = host.querySelector('button[aria-label^="Chat settings"]');

    expect(settingsButton).not.toBeNull();

    await cleanup();
  });

  it('hides settings and memory controls when developer mode is disabled', async () => {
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

    expect(host.querySelector('button[aria-label="Agent memory"]')).toBeNull();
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
    expect(host.textContent).toContain('Autopilot');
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
    expect(host.textContent).toContain('Autopilot');
    expect(host.textContent).toContain('Remote incident triage');
    expect(host.textContent).not.toContain('Short');

    await cleanup();
  });

  it('applies the autopilot flare when autopilot is available but disabled in default mode', async () => {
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

    const autopilotButton = host.querySelector('button[aria-label="Autopilot is off"]');
    expect(autopilotButton?.className).toContain('autopilot-attention-flare');

    await cleanup();
  });

  it('applies the enhanced enabled styling when autopilot is on', async () => {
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
        autopilotEnabled={true}
        sessionId="session-1"
      />
    );

    const autopilotButton = host.querySelector('button[aria-label="Autopilot is on"]');
    expect(autopilotButton?.className).toContain('autopilot-enabled-state');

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

  it('marks the computer button as active when desktop stream is open', async () => {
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

    const computerButton = host.querySelector('button[aria-label="Open computer"]');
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
});
