import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { ApiAgent } from '../../../types/api';
import { DesktopChatHeader } from './DesktopChatHeader';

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

jest.mock('./chatSettingsStore', () => ({
  useChatSettingsStore: (selector?: (state: { openSettings: jest.Mock }) => unknown) =>
    selector ? selector({ openSettings: jest.fn() }) : { openSettings: jest.fn() },
}));

const renderHeader = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  await act(async () => {
    root.render(element);
  });

  return {
    host,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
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
    // Default headers should include publish + docs actions.
    providerSettingsState.developerModeEnabled = true;
    const onAgentClick = jest.fn();
    const loadPublishAgent = jest.fn<() => Promise<ApiAgent | null>>(() =>
      Promise.resolve({
        id: 'agent-1',
        name: 'Atlas',
      })
    );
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
        loadPublishAgent={loadPublishAgent}
        docsBaseUrl="https://example.com/docs"
        sessionId="session-1"
      />
    );

    expect(host.textContent).toContain('Atlas');
    expect(host.textContent).toContain('Short');
    expect(host.textContent).toContain('Publish');
    expect(host.textContent).toContain('Docs');

    const publishButton = Array.from(host.querySelectorAll('button')).find(
      button => button.textContent === 'Publish'
    );
    const settingsButton = host.querySelector('button[aria-label^="Chat settings"]');

    expect(settingsButton).not.toBeNull();
    if (publishButton) {
      await act(async () => {
        publishButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
    }
    expect(loadPublishAgent).toHaveBeenCalled();

    await cleanup();
  });

  it('hides settings and memory controls when developer mode is disabled', async () => {
    const loadPublishAgent = jest.fn<() => Promise<ApiAgent | null>>(() => Promise.resolve(null));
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
        loadPublishAgent={loadPublishAgent}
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
    const loadPublishAgent = jest.fn<() => Promise<ApiAgent | null>>(() => Promise.resolve(null));
    const { host, cleanup } = await renderHeader(
      <DesktopChatHeader
        agent={null}
        agentId="public-agent"
        allowSessionActions={false}
        variant="publicChat"
        onBack={onBack}
        loadPublishAgent={loadPublishAgent}
      />
    );

    expect(host.textContent).toContain('public-agent');
    expect(host.textContent).not.toContain('Publish');
    expect(host.textContent).not.toContain('Docs');

    const backButton = host.querySelector('button[aria-label="Go back"]');
    expect(backButton).not.toBeNull();
    if (backButton) {
      await act(async () => {
        backButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
    }
    expect(onBack).toHaveBeenCalled();

    await cleanup();
  });

  it('shows the chat title as subtitle in windowed mode', async () => {
    const loadPublishAgent = jest.fn<() => Promise<ApiAgent | null>>(() => Promise.resolve(null));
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
        loadPublishAgent={loadPublishAgent}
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
    const loadPublishAgent = jest.fn<() => Promise<ApiAgent | null>>(() => Promise.resolve(null));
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
        loadPublishAgent={loadPublishAgent}
        sessionId="session-1"
      />
    );

    expect(host.textContent).toContain('Atlas');
    expect(host.textContent).toContain('Autopilot');
    expect(host.textContent).toContain('Remote incident triage');
    expect(host.textContent).not.toContain('Short');

    await cleanup();
  });

  it('prefers an explicit chat subtitle over chat title and agent description', async () => {
    const loadPublishAgent = jest.fn<() => Promise<ApiAgent | null>>(() => Promise.resolve(null));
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
        loadPublishAgent={loadPublishAgent}
        sessionId="session-1"
      />
    );

    expect(host.textContent).toContain('First real user message');
    expect(host.textContent).not.toContain('Short');

    await cleanup();
  });

  it('shows Report Issue in the agent menu and calls the callback', async () => {
    providerSettingsState.developerModeEnabled = true;
    const loadPublishAgent = jest.fn<() => Promise<ApiAgent | null>>(() => Promise.resolve(null));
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
        loadPublishAgent={loadPublishAgent}
        sessionId="session-1"
        onReportIssue={onReportIssue}
      />
    );

    const menuButton = host.querySelector('button[aria-label="Open agent menu"]');
    expect(menuButton).not.toBeNull();
    if (menuButton) {
      await act(async () => {
        menuButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
    }

    const reportIssueButton = Array.from(document.querySelectorAll('button')).find(button =>
      button.textContent?.includes('Report Issue')
    );
    expect(reportIssueButton).not.toBeNull();
    if (reportIssueButton) {
      await act(async () => {
        reportIssueButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
    }

    expect(onReportIssue).toHaveBeenCalledTimes(1);

    await cleanup();
  });
});
