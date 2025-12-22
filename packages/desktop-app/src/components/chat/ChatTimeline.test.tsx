import { describe, expect, it, jest } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import type { ReactElement } from 'react';

jest.mock('../../utils/sessionAssetUtils', () => ({
  SESSION_ASSET_SCHEME: 'aglit-ai',
  buildSessionAssetUrl: (value: string) => value,
  resolveSessionAssetSrc: (paths: string[]) => (paths.length > 0 ? paths[0] : null),
}));

jest.mock('../../utils/debugFlags', () => ({
  ENABLE_SESSION_DEBUG_LOGS: false,
  sessionDebugLog: () => undefined,
}));

jest.mock('../MarkdownRenderer', () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => <div>{content}</div>,
}));

jest.mock('../Dialog', () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

jest.mock('./AssistantReasoningTimeline', () => ({
  __esModule: true,
  default: () => <div>AssistantReasoningTimeline</div>,
}));

jest.mock('./ToolDetailDialog', () => ({
  ToolDetailDialog: () => <div>ToolDetailDialog</div>,
}));

jest.mock('../shared/SecureMedia', () => ({
  SecureImage: (props: { alt?: string }) => <img alt={props.alt ?? ''} />,
}));

import { ChatTimeline } from './ChatTimeline';

const renderTimeline = async (element: ReactElement) => {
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
  items: [],
  session: { id: 'session-1', messages: [] } as any,
  latestAssistantMessage: null,
  collapsedMessages: {},
  onToggleMessageCollapsed: jest.fn(),
  expandedTools: new Set<number>(),
  expandedArgs: new Set<number>(),
  onToggleToolExpanded: jest.fn(),
  onToggleArgsExpanded: jest.fn(),
  pendingToolApproval: null,
  formatTimestamp: (date: Date) => date.toISOString(),
  isStreaming: false,
  isSessionActive: false,
  wasSessionManuallyStopped: false,
  liveStreams: [],
});

describe('ChatTimeline', () => {
  it('renders example phrases and forwards selection', async () => {
    // Empty timeline should show example phrase chips when enabled.
    const onExamplePhraseSelect = jest.fn();
    const { host, cleanup } = await renderTimeline(
      <ChatTimeline
        {...baseProps()}
        showExampleChipsInEmptyState={true}
        examplePhrases={['Run tests']}
        onExamplePhraseSelect={onExamplePhraseSelect}
      />
    );

    const phraseButton = Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent?.includes('"Run tests"')
    );
    expect(phraseButton).not.toBeNull();

    await act(async () => {
      phraseButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onExamplePhraseSelect).toHaveBeenCalledWith('Run tests');

    await cleanup();
  });

  it('shows pending approval banner and handles review click', async () => {
    // Pending approvals should surface a review banner.
    const onOpenApprovalDialog = jest.fn();
    const { host, cleanup } = await renderTimeline(
      <ChatTimeline
        {...baseProps()}
        pendingToolApproval={{ id: 'approval-1', status: 'pending' } as any}
        onOpenApprovalDialog={onOpenApprovalDialog}
      />
    );

    expect(host.textContent).toContain('Tool approval pending');

    const reviewButton = Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent?.includes('Review')
    );
    expect(reviewButton).not.toBeNull();

    await act(async () => {
      reviewButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onOpenApprovalDialog).toHaveBeenCalled();

    await cleanup();
  });

  it('shows the thinking banner while streaming', async () => {
    // Streaming sessions should display a thinking banner.
    const { host, cleanup } = await renderTimeline(
      <ChatTimeline
        {...baseProps()}
        isStreaming={true}
        isSessionActive={true}
        agentName="Atlas"
      />
    );

    expect(host.textContent).toContain('thinking');
    expect(host.textContent).toContain('Atlas');

    await cleanup();
  });
});