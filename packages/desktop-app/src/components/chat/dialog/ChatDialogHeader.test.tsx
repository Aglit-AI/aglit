import { describe, expect, it, jest } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';

import { ChatDialogHeader } from './ChatDialogHeader';
import type { ReactElement } from 'react';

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

describe('ChatDialogHeader', () => {
  it('renders agent info and action buttons in default mode', async () => {
    // Default headers should include publish + docs actions.
    const onPublish = jest.fn();
    const onDocsClick = jest.fn();
    const onAgentClick = jest.fn();
    const onOpenSettings = jest.fn();
    const { host, cleanup } = await renderHeader(
      <ChatDialogHeader
        agent={{
          id: 'agent-1',
          name: 'Atlas',
          picture: null,
          description: 'Primary agent',
          shortDescription: 'Short',
        }}
        agentId="agent-1"
        allowSessionActions={true}
        publishLoading={false}
        onPublish={onPublish}
        onDocsClick={onDocsClick}
        onAgentClick={onAgentClick}
        onOpenSettings={onOpenSettings}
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
    expect(onPublish).toHaveBeenCalled();

    await cleanup();
  });

  it('uses public chat layout and shows a back button', async () => {
    // Public chat headers hide publish/docs and show back navigation.
    const onBack = jest.fn();
    const { host, cleanup } = await renderHeader(
      <ChatDialogHeader
        agent={null}
        agentId="public-agent"
        allowSessionActions={false}
        publishLoading={false}
        onPublish={jest.fn()}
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
        backButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
    }
    expect(onBack).toHaveBeenCalled();

    await cleanup();
  });
});