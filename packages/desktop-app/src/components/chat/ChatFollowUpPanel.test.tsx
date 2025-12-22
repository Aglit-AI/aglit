import { describe, expect, it, jest } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import type { ReactElement } from 'react';

import type { Provider } from '@aglit-ai/types';

jest.mock('../../stores/liveStreamStore', () => ({
  useLiveStreamStore: (selector: any) => selector({ streams: {} }),
}));

jest.mock('./FormattedToolRequestAndResponse', () => ({
  FormattedToolRequestAndResponse: () => null,
  hasFormattedView: () => false,
}));

import { ChatFollowUpPanel } from './ChatFollowUpPanel';

const renderPanel = async (element: ReactElement) => {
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

const baseProps = () => ({
  providerOptions: [
    { value: 'codex' as Provider, label: 'Codex' },
    { value: 'claude' as Provider, label: 'Claude' },
  ],
  currentProvider: 'codex' as Provider,
  onProviderChange: jest.fn<(provider: Provider) => void>(),
  isSending: false,
  isStreaming: false,
  showUnsafeWarning: false,
  followUpMessage: '',
  placeholder: 'Ask a follow-up...',
  onMessageChange: jest.fn<(value: string) => void>(),
  fileInputRef: { current: document.createElement('input') },
  onFileSelect: jest.fn<(e: React.ChangeEvent<HTMLInputElement>) => void>(),
  onAttachmentClick: jest.fn<() => void>(),
  onMicrophoneClick: jest.fn<() => void>(),
  recordingState: 'idle' as const,
  onSendClick: jest.fn<() => void | Promise<void>>(),
  followUpDisabled: false,
});

describe('ChatFollowUpPanel', () => {
  it('renders suggestion chips and triggers click handlers', async () => {
    // Suggestions should render and forward clicks.
    const onSuggestionClick = jest.fn();
    const { host, cleanup } = await renderPanel(
      <ChatFollowUpPanel
        {...baseProps()}
        suggestedFollowUps={['Run tests']}
        onSuggestionClick={onSuggestionClick}
      />
    );

    const suggestion = Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent?.includes('"Run tests"')
    );
    expect(suggestion).not.toBeNull();

    await act(async () => {
      suggestion?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onSuggestionClick).toHaveBeenCalledWith('Run tests');

    await cleanup();
  });

  it('opens attachment menu and triggers upload action', async () => {
    // The attachment menu should appear when capture options are enabled.
    const onAttachmentClick = jest.fn();
    const onSelectAppClick = jest.fn();
    const { host, cleanup } = await renderPanel(
      <ChatFollowUpPanel
        {...baseProps()}
        onAttachmentClick={onAttachmentClick}
        onSelectAppClick={onSelectAppClick}
      />
    );

    const attachButton = host.querySelector('button[aria-label=\"Attach content\"]');
    expect(attachButton).not.toBeNull();

    await act(async () => {
      attachButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(host.textContent).toContain('Upload File');
    expect(host.textContent).toContain('Capture App');

    const uploadButton = Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent?.includes('Upload File')
    );
    await act(async () => {
      uploadButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onAttachmentClick).toHaveBeenCalled();

    await cleanup();
  });

  it('shows pending queue count badge', async () => {
    // Pending queue count should display on the checklist button.
    const { host, cleanup } = await renderPanel(
      <ChatFollowUpPanel {...baseProps()} queuedPendingCount={2} onQueueClick={jest.fn<() => void>()} />
    );

    const badge = Array.from(host.querySelectorAll('span')).find(
      span => span.textContent === '2'
    );
    expect(badge).not.toBeNull();

    await cleanup();
  });

  it('shows unsafe warning copy for the active provider', async () => {
    // Warning copy should reflect the provider name.
    const { host, cleanup } = await renderPanel(
      <ChatFollowUpPanel {...baseProps()} currentProvider={'claude' as Provider} showUnsafeWarning={true} />
    );

    expect(host.textContent).toContain('Anthropic');

    await cleanup();
  });

  it('invokes attachment removal when requested', async () => {
    // Attached inputs should render remove controls.
    const onAttachmentRemove = jest.fn<() => void>();
    const { host, cleanup } = await renderPanel(
      <ChatFollowUpPanel
        {...baseProps()}
        attachedInput={{ name: 'report.pdf', sizeLabel: '20 KB' }}
        onAttachmentRemove={onAttachmentRemove}
      />
    );

    const removeButton = host.querySelector('button[aria-label="Remove attachment"]');
    expect(removeButton).not.toBeNull();

    await act(async () => {
      removeButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onAttachmentRemove).toHaveBeenCalled();

    await cleanup();
  });

  it('enables enqueue button for active sessions with a message', async () => {
    // Active sessions should show a + enqueue button.
    const onEnqueueClick = jest.fn<() => void>();
    const { host, cleanup } = await renderPanel(
      <ChatFollowUpPanel
        {...baseProps()}
        isSessionActive={true}
        onEnqueueClick={onEnqueueClick}
        followUpMessage="Queue this"
      />
    );

    const enqueueButton = host.querySelector('button[aria-label="Add to queue"]');
    expect(enqueueButton).not.toBeNull();

    await act(async () => {
      enqueueButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onEnqueueClick).toHaveBeenCalled();

    await cleanup();
  });

  it('opens the queue dialog when checklist button is clicked', async () => {
    // Checklist button should show the dialog when not enqueueing.
    const { host, cleanup } = await renderPanel(
      <ChatFollowUpPanel {...baseProps()} onQueueClick={jest.fn<() => void>()} />
    );

    const checklistButton = host.querySelector('button[aria-label="View checklist"]');
    expect(checklistButton).not.toBeNull();

    await act(async () => {
      checklistButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(document.body.textContent).toContain('Session Todo List');

    await cleanup();
  });
});