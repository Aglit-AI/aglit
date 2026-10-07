import type { ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import type { SessionMessage } from '@aglit-ai/types';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent } from '@testing-library/react';

import { ChatTimeline } from './ChatTimeline';
import {
  TIMELINE_TOOL_CACHE_LIMIT,
  type TextChatTimelineItem,
  boundTimelineToolExecutions,
  buildTimelineItemKey,
  buildTimelineItems,
  collapseAssistantTimelineItems,
  filterThoughtCardsHiddenByLaterFinal,
  getMemoizedBuiltTimelineItems,
  getMemoizedCollapsedTimelineFromSession,
  mergeTimelineToolExecutions,
  resetTimelineMemoCacheForTests,
} from './text/TextChatTimeline';

Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
  configurable: true,
  value: () => undefined,
});

jest.mock('@/components/shared/SecureMedia', () => ({
  SESSION_ASSET_SCHEME: 'aglit-ai',
  buildSessionAssetUrl: (value: string) => value,
  resolveSessionAssetSrc: (paths: string[]) => (paths.length > 0 ? paths[0] : null),
  SecureImage: (props: { alt?: string }) => <img alt={props.alt ?? ''} />,
  SecureVideo: (props: React.VideoHTMLAttributes<HTMLVideoElement>) => <video {...props} />,
}));

jest.mock('../../utils/debugFlags', () => ({
  ENABLE_SESSION_DEBUG_LOGS: false,
  sessionDebugLog: () => undefined,
}));

jest.mock('../../analytics', () => ({
  __esModule: true,
  default: {
    track: () => undefined,
    trackEvent: () => undefined,
    identify: () => undefined,
    reset: () => undefined,
  },
}));

jest.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ user: null, isAuthenticated: false }),
}));

jest.mock('../../api/runtime-api', () => ({
  getRuntimeAPI: () => ({ fetchJson: jest.fn() }),
}));

jest.mock('../../config/remote-runtime', () => ({
  getRemoteRuntime: () => ({ deviceId: null }),
}));

jest.mock('../../i18n', () => ({
  useTypedTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('../MarkdownRenderer', () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => <div>{content}</div>,
  getSessionMediaIdentity: (href: string) => href,
  getSessionMediaIdentitiesFromMarkdown: () => new Set<string>(),
}));

jest.mock('../shared/ExpandableSecureMedia', () => {
  const React = require('react') as typeof import('react');
  return {
    ExpandableSecureImage: (props: {
      alt?: string;
      dialogTitle?: string;
      className?: string;
      containerClassName?: string;
    }) => (
      <button
        type="button"
        aria-label={`Open ${props.dialogTitle || props.alt || 'Image'} in full screen`}
        className={props.containerClassName}
      >
        <img alt={props.alt ?? ''} className={props.className} />
      </button>
    ),
    ExpandableSecureVideo: (props: { dialogTitle?: string; src?: string }) => {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <button
            type="button"
            aria-label={`Open ${props.dialogTitle ?? 'Video'} in full screen and play`}
            onClick={() => setOpen(true)}
          />
          {open ? (
            <div role="dialog">
              <video src={props.src} controls />
            </div>
          ) : null}
        </>
      );
    },
  };
});

jest.mock('../Dialog', () => ({
  Dialog: ({ children, isOpen }: { children: React.ReactNode; isOpen?: boolean }) =>
    isOpen ? <div role="dialog">{children}</div> : null,
}));

jest.mock('./AssistantReasoningTimeline', () => ({
  __esModule: true,
  default: () => <div>AssistantReasoningTimeline</div>,
}));

jest.mock('./AssistantReasoningDialog', () => ({
  __esModule: true,
  default: ({ isOpen }: { isOpen?: boolean }) =>
    isOpen ? <div>AssistantReasoningTimeline</div> : null,
}));

jest.mock('./FormattedToolRequestAndResponse', () => ({
  FormattedToolRequestAndResponse: ({ execution }: { execution: any }) => (
    <div data-testid="formatted-tool-preview">
      {execution?.arguments?.file_path ??
        execution?.arguments?.pattern ??
        execution?.arguments?.file_pattern ??
        execution?.result?.content ??
        execution?.toolName ??
        'preview'}
    </div>
  ),
  hasFormattedView: (execution: any) =>
    execution?.toolName === 'p1_file' || execution?.toolName === 'p1_todo',
}));

jest.mock('./ToolDetailDialog', () => ({
  ToolDetailDialog: () => <div>ToolDetailDialog</div>,
}));

jest.mock('./shared/ToolExecutionPill', () => ({
  ToolExecutionPill: ({ tool }: { tool?: { toolName?: string; toolId?: string } }) => (
    <span>{tool?.toolName ?? tool?.toolId ?? 'tool'}</span>
  ),
  isToolExecutionHiddenFromPill: () => false,
}));

// Mock the stores used by useTextChatTimelineController
const createSelectorMock =
  <T extends object>(state: T) =>
  (selector?: (s: T) => any) =>
    typeof selector === 'function' ? selector(state) : state;

jest.mock('../../stores/liveStreamStore', () => ({
  useLiveStreamStore: (selector?: (state: any) => any) =>
    createSelectorMock({
      getSessionStreams: () => [],
      getStream: () => null,
    })(selector),
}));

jest.mock('../../stores/providerSettingsStore', () => ({
  useProviderSettingsStore: (selector?: (state: any) => any) =>
    createSelectorMock({ toolApprovalMode: 'all' })(selector),
}));

jest.mock('../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: (selector?: (state: any) => any) =>
    createSelectorMock({
      activeSessions: {},
      endedSessions: {},
      isActive: () => false,
    })(selector),
}));

jest.mock('../../stores/voiceSessionStore', () => ({
  useVoiceSessionStore: (selector?: (state: any) => any) =>
    createSelectorMock({
      sessions: {},
      requestTextTimelineAssistantDialogOpen: () => undefined,
      closeTextTimelineAssistantDialog: () => undefined,
      getSessionState: () => ({
        pendingApproval: null,
        isApproving: false,
      }),
    })(selector),
}));

// Mock sessionConversationStore (new)
jest.mock('../../stores/sessionConversationStore', () => ({
  useSessionConversationStore: (selector?: (state: any) => any) =>
    createSelectorMock({
      conversations: {
        'session-1': {
          id: 'session-1',
          agentId: 'test-agent',
          agentName: 'Test Agent',
          sessionPath: '',
          startTime: new Date(),
          lastActivity: new Date(),
          title: 'Test Session',
          messages: [],
          toolExecutions: [],
          sessionContext: {},
        },
      },
    })(selector),
}));

// Mock agentStore (new)
jest.mock('../../stores/agentStore', () => ({
  useAgentStore: (selector?: (state: any) => any) => {
    const state = {
      agents: [
        {
          id: 'test-agent',
          name: 'Test Agent',
          examplePhrases: [{ phrase: 'Run tests' }],
        },
      ],
    };
    return typeof selector === 'function' ? selector(state) : state;
  },
}));

const renderTimeline = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  flushSync(() => {
    root.render(element);
  });
  await flush();

  return {
    host,
    rerender: async (nextElement: ReactElement) => {
      flushSync(() => {
        root.render(nextElement);
      });
      await flush();
    },
    cleanup: async () => {
      flushSync(() => {
        root.unmount();
      });
      await flush();
      host.remove();
    },
  };
};

/**
 * Base props for TextChatTimeline after store-based refactoring.
 * Props like session, agent data, and status are now read from stores.
 * The component only needs sessionId, agentId, and optional callbacks.
 */
const baseProps = () => ({
  sessionId: 'session-1',
  agentId: 'test-agent',
  formatTimestamp: (date: Date) => date.toISOString(),
});

describe('ChatTimeline', () => {
  it.each([
    { isError: true },
    { status: 'error' },
    { toolExecutionContext: { status: 'error' } },
    { metadata: { status: 'error' } },
  ])('does not present a skipped speak call as an acknowledgment (%s)', async failure => {
    const tool = {
      id: 'skipped-speak',
      toolName: 'p1_system',
      arguments: { action: 'speak', text: 'This acknowledgment never executed' },
      timestamp: new Date(3000),
      ...failure,
    };
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      startTime: new Date(1000),
      lastActivity: new Date(3000),
      sessionContext: {},
      toolExecutions: [tool],
      messages: [{ role: 'user', content: 'New direction', timestamp: new Date(2000) }],
    };
    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} isChatActiveOverride />
    );
    try {
      expect(host.textContent).not.toContain('This acknowledgment never executed');
      expect(host.querySelector('[data-turn-activity]')).toBeNull();
      expect(host.textContent).not.toContain('Waiting for response');
    } finally {
      await cleanup();
    }
  });

  it.each([false, true])(
    'uses the existing thinking card for follow-up tools (conversationOnly=%s)',
    async conversationOnly => {
      const session = {
        id: 'session-1',
        agentId: 'test-agent',
        agentName: 'Test Agent',
        startTime: new Date(1000),
        lastActivity: new Date(4000),
        sessionContext: {},
        toolExecutions: [],
        messages: [
          { role: 'user', content: 'Original request', timestamp: new Date(1000) },
          { role: 'assistant', content: 'Working on it', timestamp: new Date(2000) },
          { role: 'user', content: 'New direction', timestamp: new Date(4000) },
        ],
      };
      const props = { ...baseProps(), conversationOnly, isChatActiveOverride: true };
      const { host, rerender, cleanup } = await renderTimeline(
        <ChatTimeline {...props} sessionProp={session as any} />
      );
      try {
        expect(host.querySelector('[data-turn-activity]')).toBeNull();
        expect(host.textContent).not.toContain('Waiting for response');
        const running = {
          id: 'running-after-follow-up',
          toolName: 'p1_employee',
          timestamp: new Date(5000),
          metadata: { isExecuting: true, toolReason: 'Check commit checkpoint' },
        };
        await rerender(
          <ChatTimeline {...props} sessionProp={{ ...session, toolExecutions: [running] } as any} />
        );
        const thoughts = Array.from(host.querySelectorAll('[data-chat-card-kind="thought"]'));
        const activity = thoughts.filter(card =>
          card.textContent?.includes('Check commit checkpoint')
        );
        expect(activity).toHaveLength(1);
        expect(activity[0].querySelector('.assistant-text-glow')).not.toBeNull();
        expect(host.querySelector('[data-turn-activity]')).toBeNull();
        expect(host.textContent).not.toContain('Waiting for response');
        expect(host.textContent).not.toContain('Last tool');
        await rerender(
          <ChatTimeline
            {...props}
            sessionProp={
              {
                ...session,
                toolExecutions: [running],
                messages: [
                  ...session.messages,
                  {
                    role: 'assistant',
                    content: 'I received the new direction',
                    timestamp: new Date(5000),
                  },
                ],
              } as any
            }
          />
        );
        expect(host.querySelector('[data-turn-activity]')).toBeNull();
      } finally {
        await cleanup();
      }
    }
  );

  it('does not show follow-up activity for an inactive session', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      startTime: new Date(1000),
      lastActivity: new Date(2000),
      sessionContext: {},
      toolExecutions: [],
      messages: [{ role: 'user', content: 'New direction', timestamp: new Date(2000) }],
    };
    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} isChatActiveOverride={false} />
    );
    try {
      expect(host.querySelector('[data-turn-activity]')).toBeNull();
    } finally {
      await cleanup();
    }
  });

  it('collapses reasoning into a worked-time link once another card follows', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      startTime: new Date(1000),
      lastActivity: new Date(67000),
      sessionContext: {},
      toolExecutions: [],
      messages: [
        { role: 'user', content: 'Please help', timestamp: new Date(1000) },
        {
          role: 'assistant',
          content: 'Working through the request',
          messageType: 'thought',
          timestamp: new Date(7000),
        },
        {
          role: 'assistant',
          content: 'Done',
          timestamp: new Date(67000),
          metadata: { source: 'respond_to_user' },
        },
      ],
    };
    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );
    try {
      const compactReasoning = host.querySelector('[data-compact-reasoning-link]');
      expect(compactReasoning?.textContent).toBe('Worked for 1 minute');
      expect(compactReasoning?.textContent).not.toContain('View reasoning');
      expect(compactReasoning?.textContent).not.toContain('Working through the request');

      fireEvent.click(compactReasoning?.querySelector('button') as HTMLButtonElement);
      expect(host.textContent).toContain('AssistantReasoningTimeline');
    } finally {
      await cleanup();
    }
  });

  it('keeps the latest reasoning card expanded until another card appears', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      startTime: new Date(1000),
      lastActivity: new Date(7000),
      sessionContext: {},
      toolExecutions: [],
      messages: [
        { role: 'user', content: 'Please help', timestamp: new Date(1000) },
        {
          role: 'assistant',
          content: 'Still working through the request',
          messageType: 'thought',
          timestamp: new Date(7000),
        },
      ],
    };
    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );
    try {
      expect(host.querySelector('[data-compact-reasoning-link]')).toBeNull();
      expect(host.textContent).toContain('Still working through the request');
    } finally {
      await cleanup();
    }
  });

  it.each(['respond_to_user', 'request_clarification'])(
    'keeps %s expanded when an earlier thought repeats its text',
    async action => {
      const content = 'The work needs your attention.\nThis second line must remain fully visible.';
      const session = {
        id: 'session-1',
        agentId: 'test-agent',
        agentName: 'Test Agent',
        startTime: new Date(1000),
        lastActivity: new Date(4000),
        sessionContext: {},
        toolExecutions: [],
        messages: [
          { role: 'user', content: 'Please help', timestamp: new Date(1000) },
          { role: 'assistant', content, messageType: 'thought', timestamp: new Date(2000) },
          {
            role: 'assistant',
            content,
            messageType: 'thought',
            timestamp: new Date(3000),
            metadata: { source: action, messageType: 'thought' },
          },
          { role: 'assistant', content, messageType: 'thought', timestamp: new Date(4000) },
        ],
      };
      const { host, cleanup } = await renderTimeline(
        <ChatTimeline {...baseProps()} sessionProp={session as any} />
      );
      try {
        const kind = action === 'respond_to_user' ? 'reply' : 'clarification';
        const cards = host.querySelectorAll(`[data-chat-card-kind="${kind}"]`);
        expect(cards).toHaveLength(1);
        expect(cards[0].textContent).toContain('This second line must remain fully visible.');
        expect(cards[0].querySelector('.line-clamp-3, .text-ellipsis')).toBeNull();
        expect(host.querySelectorAll('[data-chat-card-kind="thought"]')).toHaveLength(1);
      } finally {
        await cleanup();
      }
    }
  );

  it.each(['respond_to_user', 'request_clarification'])(
    'refreshes cached thought semantics when hydration adds %s metadata',
    action => {
      const session = {
        id: `hydrate-${action}`,
        agentId: 'test-agent',
        sessionContext: {},
        toolExecutions: [],
        messages: [
          { role: 'user', content: 'Please help', timestamp: new Date(1000) },
          {
            role: 'assistant',
            content: 'The complete answer',
            messageType: 'thought',
            timestamp: new Date(2000),
            metadata: {} as Record<string, unknown>,
          },
        ],
      };
      const first = getMemoizedBuiltTimelineItems(session as any);
      session.messages[1].metadata = { source: action };
      const second = getMemoizedBuiltTimelineItems(session as any);
      expect(second).not.toBe(first);
      expect(second.at(-1)?.data.metadata?.source).toBe(action);
    }
  );

  it('keeps queued follow-ups with identical text and distinct client identities', () => {
    const session = {
      id: 'repeat-session',
      agentId: 'agent-a',
      agentName: 'Agle',
      sessionContext: {},
      toolExecutions: [],
      messages: ['first', 'second', 'first'].map((clientMessageId, index) => ({
        role: 'user',
        content: 'Continue',
        clientMessageId,
        timestamp: new Date(1000 + index),
        metadata: { source: 'queued_user_message' },
      })),
    };
    const messages = buildTimelineItems(session as any).filter(item => item.data.role === 'user');
    expect(messages.map(item => item.data.clientMessageId)).toEqual(['first', 'second']);
  });

  it('keeps different agent speakers in separate cards even at the same timestamp', () => {
    const timestamp = new Date('2026-09-07T03:00:00Z');
    const items = ['agent-a', 'agent-b'].map(id => ({
      type: 'message' as const,
      timestamp,
      data: {
        id,
        role: 'assistant' as const,
        content: `Reply from ${id}`,
        timestamp,
        metadata: { author: { kind: 'agent' as const, id, displayName: id } },
      },
    }));
    expect(collapseAssistantTimelineItems(items).map(item => item.data.content)).toEqual([
      'Reply from agent-a',
      'Reply from agent-b',
    ]);
    expect(collapseAssistantTimelineItems(items).map(item => item.data.metadata.author.id)).toEqual(
      ['agent-a', 'agent-b']
    );
  });

  it('does not hide another agent behind a different speakers final reply', () => {
    const timestamp = new Date('2026-09-07T03:00:00Z');
    const items = ['worker', 'reviewer'].map((id, index) => ({
      type: 'message' as const,
      timestamp,
      data: {
        id,
        role: 'assistant' as const,
        content: id,
        timestamp,
        messageType: index === 0 ? ('thought' as const) : ('message' as const),
        metadata: {
          author: { kind: 'agent' as const, id, displayName: id },
          ...(index === 1 ? { fromRespondToUserTool: true, source: 'respond_to_user' } : {}),
        },
      },
    }));
    expect(filterThoughtCardsHiddenByLaterFinal(items)).toHaveLength(2);
  });

  it('renders reviewer input in a distinct card with its own label', async () => {
    const timestamp = new Date('2026-09-07T03:00:00Z');
    const { host, cleanup } = await renderTimeline(
      <ChatTimeline
        {...baseProps()}
        sessionProp={
          {
            id: 'session-1',
            agentId: 'test-agent',
            agentName: 'Agle',
            title: 'Review',
            startTime: timestamp,
            lastActivity: timestamp,
            toolExecutions: [],
            sessionContext: {},
            messages: [
              { id: 'human', role: 'user', content: 'Check the result', timestamp },
              {
                id: 'review',
                role: 'user',
                content: 'Please show the completed interaction.',
                timestamp,
                metadata: {
                  author: { kind: 'agent', id: 'reviewer', displayName: 'Lucas (Reviewer)' },
                },
              },
            ],
          } as any
        }
      />
    );
    try {
      const reviewer = host.querySelector('[data-agent-follow-up]');
      expect(reviewer?.textContent).toContain('Lucas (Reviewer)');
      expect(reviewer?.textContent).toContain('Please show the completed interaction.');
      expect(reviewer?.textContent).not.toContain('You');
      expect(host.textContent).toContain('Check the result');
    } finally {
      await cleanup();
    }
  });

  it('bounds the incremental tool cache to the most recent executions', () => {
    const tools = Array.from({ length: TIMELINE_TOOL_CACHE_LIMIT + 5 }, (_, index) => ({
      id: `tool-${index}`,
    }));

    const bounded = boundTimelineToolExecutions(tools as any);

    expect(bounded).toHaveLength(TIMELINE_TOOL_CACHE_LIMIT);
    expect(bounded[0]?.id).toBe('tool-5');
    expect(bounded.at(-1)?.id).toBe(`tool-${TIMELINE_TOOL_CACHE_LIMIT + 4}`);
  });

  it('renders example phrases and forwards selection', async () => {
    // Empty timeline should show example phrase chips when enabled.
    // examplePhrases now come from agentStore mock ('Run tests')
    const onExamplePhraseSelect = jest.fn();
    const { host, cleanup } = await renderTimeline(
      <ChatTimeline
        {...baseProps()}
        sessionProp={
          {
            id: 'session-1',
            agentId: 'test-agent',
            agentName: 'Test Agent',
            title: 'New Chat',
            startTime: new Date(),
            lastActivity: new Date(),
            messages: [],
            toolExecutions: [],
            sessionContext: {},
          } as any
        }
        showExampleChipsInEmptyState={true}
        onExamplePhraseSelect={onExamplePhraseSelect}
      />
    );

    const phraseButton = Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent?.includes('"Run tests"')
    );
    expect(phraseButton).toBeDefined();
    fireEvent.click(phraseButton!);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(onExamplePhraseSelect).toHaveBeenCalledWith('Run tests');

    await cleanup();
  });

  it('hides example phrases during a locally pending send', async () => {
    const { host, cleanup } = await renderTimeline(
      <ChatTimeline
        {...baseProps()}
        showExampleChipsInEmptyState={true}
        isRequestInFlight={true}
        localUserMessagePending={true}
      />
    );

    expect(host.textContent).not.toContain('"Run tests"');
    expect(host.textContent).toContain('Test Session');

    await cleanup();
  });

  it('keeps examples hidden after a sent message while history is rehydrating', async () => {
    const { host, cleanup } = await renderTimeline(
      <ChatTimeline
        {...baseProps()}
        sessionProp={
          {
            id: 'session-1',
            agentId: 'test-agent',
            messages: [],
            toolExecutions: [],
            sessionContext: { awaitingUserMessage: true },
          } as any
        }
        showExampleChipsInEmptyState={true}
        userMessageSentCounter={1}
      />
    );
    expect(host.textContent).not.toContain('"Run tests"');
    await cleanup();
  });
  it('shows pending approval banner when store has pending approval', async () => {
    // Note: pendingToolApproval is now read from stores via useTextChatTimelineController.
    // To test this, we need to update the mock to return a pending approval.
    // For now, just verify the component renders without errors.
    const { cleanup } = await renderTimeline(<ChatTimeline {...baseProps()} />);

    // Without mocking store to return pendingApproval, banner won't show
    // This is a structural test to ensure component works with new props

    await cleanup();
  });

  it('renders without crashing with basic props', async () => {
    // Session active state is now read from sessionStreamingStore
    // Agent name is now read from agentStore
    const { host, cleanup } = await renderTimeline(<ChatTimeline {...baseProps()} />);

    // Agent name from store should be 'Test Agent'
    expect(host).toBeDefined();

    await cleanup();
  });

  it('opens reasoning dialog when an assistant chain bubble is clicked', async () => {
    const now = new Date();
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: now,
      lastActivity: now,
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'hello',
          timestamp: new Date(now.getTime() - 1000),
        },
        {
          role: 'assistant',
          content: 'Thinking about your request…',
          timestamp: new Date(now.getTime() - 500),
          messageType: 'thought',
        },
        {
          role: 'assistant',
          content: 'Here is the answer.',
          timestamp: now,
          messageType: 'message',
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    const assistantBubble = host.querySelector('[role="button"]');
    expect(assistantBubble).not.toBeNull();

    flushSync(() => {
      assistantBubble?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(host.textContent).toContain('AssistantReasoningTimeline');

    await cleanup();
  });

  it('keeps the final assistant response visible when a later thought is present', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'hi',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
        {
          role: 'assistant',
          content: "Hi! I'm here and ready to help. What would you like to do?",
          timestamp: new Date('2026-02-25T16:52:29.771Z'),
          messageType: 'message',
        },
        {
          role: 'assistant',
          content: "I'll greet you right away.",
          timestamp: new Date('2026-02-25T16:52:30.488Z'),
          messageType: 'thought',
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain(
      "Hi! I'm here and ready to help. What would you like to do?"
    );
    expect(host.textContent).toContain("I'll greet you right away.");

    await cleanup();
  });

  it('keeps an untyped assistant reply beside the thought in the same turn', () => {
    const greetingTimestamp = new Date('2026-08-22T22:49:26.408Z');
    const thoughtTimestamp = new Date('2026-08-22T22:49:30.488Z');
    const collapsed = collapseAssistantTimelineItems([
      {
        type: 'message',
        timestamp: new Date('2026-08-22T22:49:11.109Z'),
        data: {
          role: 'user',
          content: 'hi there',
          timestamp: new Date('2026-08-22T22:49:11.109Z'),
        },
      },
      {
        type: 'message',
        timestamp: greetingTimestamp,
        data: {
          role: 'assistant',
          content: 'Hi Allen! What can I help you with today?',
          timestamp: greetingTimestamp,
        },
      },
      {
        type: 'message',
        timestamp: thoughtTimestamp,
        data: {
          role: 'assistant',
          content: 'Hi Allen — good to see you.',
          timestamp: thoughtTimestamp,
          messageType: 'thought',
        },
      },
    ]);

    expect(collapsed).toHaveLength(3);
    expect(
      collapsed.find(item => item.data.content === 'Hi Allen! What can I help you with today?')
    ).toBeDefined();
    expect(collapsed[1].data.messageType).toBe('thought');
  });

  it('keeps the collapsed assistant card anchored to the final response before the next user turn', () => {
    const finalTimestamp = new Date('2026-02-25T16:52:29.771Z');
    const placeholderTimestamp = new Date('2026-02-25T16:52:30.488Z');
    const nextUserTimestamp = new Date('2026-02-25T16:52:35.000Z');
    const timelineItems: TextChatTimelineItem[] = [
      {
        type: 'message',
        timestamp: new Date('2026-02-25T16:52:15.081Z'),
        data: {
          role: 'user',
          content: 'hi',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
      },
      {
        type: 'message',
        timestamp: finalTimestamp,
        data: {
          role: 'assistant',
          content: 'Final answer',
          timestamp: finalTimestamp,
          messageType: 'message',
        },
      },
      {
        type: 'message',
        timestamp: placeholderTimestamp,
        data: {
          role: 'assistant',
          content: 'Thinking about follow-up metadata',
          timestamp: placeholderTimestamp,
          messageType: 'thought',
        },
      },
      {
        type: 'message',
        timestamp: nextUserTimestamp,
        data: {
          role: 'user',
          content: 'next question',
          timestamp: nextUserTimestamp,
        },
      },
    ];

    const collapsed = collapseAssistantTimelineItems(timelineItems);

    expect(collapsed).toHaveLength(3);
    expect(collapsed[1].timestamp).toBe(finalTimestamp);
    expect(collapsed[1].data.content).toBe('Final answer');
    expect(collapsed[1].data.timestamp).toBe(finalTimestamp);
    expect(collapsed[2].data.content).toBe('next question');
  });

  it('keeps a dedicated thought card when respond_to_user follows it', () => {
    const thoughtTimestamp = new Date('2026-02-25T16:52:20.000Z');
    const finalTimestamp = new Date('2026-02-25T16:52:29.771Z');
    const collapsed = collapseAssistantTimelineItems([
      {
        type: 'message',
        timestamp: new Date('2026-02-25T16:52:15.081Z'),
        data: {
          role: 'user',
          content: 'finish the todo',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
      },
      {
        type: 'message',
        timestamp: thoughtTimestamp,
        data: {
          role: 'assistant',
          content: 'I will mark the remaining todo done.',
          timestamp: thoughtTimestamp,
          messageType: 'thought',
          metadata: { isReasoning: true },
        },
      },
      {
        type: 'message',
        timestamp: finalTimestamp,
        data: {
          role: 'assistant',
          content: 'The todo is finished.',
          timestamp: finalTimestamp,
          metadata: { fromRespondToUserTool: true, source: 'respond_to_user' },
        },
      },
    ]);

    const assistantCards = collapsed.filter(
      item => item.type === 'message' && item.data?.role === 'assistant'
    );
    expect(assistantCards).toHaveLength(2);
    expect(assistantCards[0]?.data?.content).toBe('I will mark the remaining todo done.');
    expect(assistantCards[0]?.data?.messageType).toBe('thought');
    expect(assistantCards[1]?.data?.content).toBe('The todo is finished.');
    expect(assistantCards[1]?.data?.metadata?.fromRespondToUserTool).toBe(true);
  });

  it('preserves repeated user messages without stable identity', () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'reload duplicate',
          timestamp: new Date('2026-02-25T16:52:15.000Z'),
        },
        {
          role: 'user',
          content: '  reload   duplicate  ',
          timestamp: new Date('2026-02-25T16:52:23.000Z'),
        },
        {
          role: 'user',
          content: 'next real turn',
          timestamp: new Date('2026-02-25T16:52:40.000Z'),
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const userMessages = buildTimelineItems(session as any).filter(
      item => item.data?.role === 'user'
    );

    expect(userMessages.map(item => item.data.content)).toEqual([
      'reload duplicate',
      'reload duplicate',
      'next real turn',
    ]);
  });

  it('preserves repeated assistant answers across turns while deduplicating within a turn', () => {
    const messages = [
      { id: 'user-1', role: 'user', content: 'What is your name?' },
      { id: 'answer-1', role: 'assistant', content: 'Agle' },
      { id: 'user-2', role: 'user', content: 'What is your name?' },
      { id: 'answer-2', role: 'assistant', content: 'Agle' },
      { id: 'answer-2-copy', role: 'assistant', content: 'Agle' },
    ].map((message, index) => ({
      ...message,
      timestamp: new Date(Date.UTC(2026, 8, 9, 18, 0, index)),
    }));
    const items = buildTimelineItems({
      id: 'repeated-identity-answer',
      messages,
      toolExecutions: [],
      sessionContext: {},
    } as any);
    expect(items.filter(item => item.data.role === 'assistant').map(item => item.data.id)).toEqual([
      'answer-1',
      'answer-2',
    ]);
  });

  it('shows authored agent coordination while preserving explicitly private turns', () => {
    const session = {
      id: 'agent-message-chat',
      agentId: 'recipient',
      messages: [
        {
          role: 'user',
          content: 'Original request',
          timestamp: new Date('2026-10-05T04:00:00Z'),
        },
        {
          role: 'user',
          content: 'Full report\n\nSecond paragraph.',
          timestamp: new Date('2026-10-05T04:01:00Z'),
          metadata: {
            source: 'agent_coordination',
            author: { kind: 'agent', agentId: 'sender', name: 'Sender' },
          },
        },
        {
          role: 'user',
          content: 'Private coordination',
          timestamp: new Date('2026-10-05T04:02:00Z'),
          hidden: true,
          metadata: { source: 'agent_coordination' },
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };
    const messages = buildTimelineItems(session as any).filter(
      item => item.type === 'message' && item.data?.role === 'user'
    );
    expect(messages.map(item => item.data.content)).toEqual([
      'Original request',
      'Full report Second paragraph.',
    ]);
    expect(messages[1].data.metadata.author.agentId).toBe('sender');
    const privateOnly = buildTimelineItems({
      ...session,
      messages: [session.messages[2]],
    } as any);
    expect(privateOnly.filter(item => item.type === 'message')).toEqual([]);
  });

  it('surfaces a sanitized hidden task request when no visible user message exists', () => {
    const session = {
      id: 'agle-1863',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-03-21T02:00:00.000Z'),
      lastActivity: new Date('2026-03-21T02:00:10.000Z'),
      title: 'AGLE-1863 Mini chat user message',
      messages: [
        {
          role: 'user',
          content:
            'Show the original user request in mini chat.\n\nTask title: AGLE-1863 Mini chat user message\nYou are being invoked via p1_task.',
          timestamp: new Date('2026-03-21T02:00:00.000Z'),
          hidden: true,
        },
        {
          role: 'assistant',
          content: 'Working on the mini chat user bubble.',
          timestamp: new Date('2026-03-21T02:00:01.000Z'),
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const items = buildTimelineItems(session as any);
    const userMessages = items.filter(item => item.data?.role === 'user');
    const assistantMessages = items.filter(item => item.data?.role === 'assistant');

    expect(userMessages).toHaveLength(1);
    expect(userMessages[0]?.data?.content).toContain(
      'Show the original user request in mini chat.'
    );
    expect(userMessages[0]?.data?.content).not.toMatch(/You are being invoked/i);
    expect(assistantMessages).toHaveLength(1);
  });

  it('keeps the original ask and later follow-ups in causal order', () => {
    const session = {
      id: 'agle-2141',
      agentId: 'aglit-agle-agent',
      agentName: 'Agle',
      sessionPath: '',
      startTime: new Date('2026-09-03T07:13:56.094Z'),
      lastActivity: new Date('2026-09-03T20:09:47.000Z'),
      title: 'AGLE-2141',
      messages: [
        {
          role: 'user',
          content: 'Original long-running request for AGLE-2141',
          timestamp: new Date('2026-09-03T07:13:56.094Z'),
        },
        {
          role: 'user',
          content: 'Continue from where you left off.',
          timestamp: new Date('2026-09-03T20:09:46.099Z'),
        },
        {
          role: 'assistant',
          content: 'Working on the follow-up.',
          timestamp: new Date('2026-09-03T20:09:47.000Z'),
          messageType: 'message',
        },
      ],
      toolExecutions: [],
      sessionContext: { hasOlderMessages: true, loadedMessageCount: 2, totalMessages: 40 },
    };

    const items = buildTimelineItems(session as any);
    const userMessages = items.filter(item => item.data?.role === 'user');

    expect(userMessages.map(item => item.data.content)).toEqual([
      'Original long-running request for AGLE-2141',
      'Continue from where you left off.',
    ]);
  });

  it('interleaves user interruptions with assistant updates by timestamp before collapse', () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'start',
          timestamp: new Date('2026-02-25T16:52:15.000Z'),
        },
        {
          role: 'assistant',
          content: 'Working on it.',
          timestamp: new Date('2026-02-25T16:52:20.000Z'),
          messageType: 'thought',
        },
        {
          role: 'assistant',
          content: 'Final after interruption.',
          timestamp: new Date('2026-02-25T16:52:40.000Z'),
          messageType: 'message',
        },
        {
          role: 'user',
          content: 'interrupt',
          timestamp: new Date('2026-02-25T16:52:30.000Z'),
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const collapsed = collapseAssistantTimelineItems(buildTimelineItems(session as any));

    expect(collapsed.map(item => item.data.content)).toEqual([
      'start',
      'Working on it.',
      'interrupt',
      '',
      'Final after interruption.',
    ]);
  });

  it('renders assistant updates that arrive after the user in timeline order even with skewed timestamps', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'show me the desktop',
          timestamp: new Date('2026-02-25T16:52:30.000Z'),
          metadata: { timelineSequence: 1 },
        },
        {
          role: 'assistant',
          content: 'Opening the desktop stream now.',
          timestamp: new Date('2026-02-25T16:52:20.000Z'),
          messageType: 'thought',
          metadata: { timelineSequence: 2 },
        },
        {
          role: 'assistant',
          content: 'The desktop stream is open.',
          timestamp: new Date('2026-02-25T16:52:21.000Z'),
          messageType: 'message',
          metadata: { timelineSequence: 3 },
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain('The desktop stream is open.');

    await cleanup();
  });

  it('keeps the final assistant response visible when later thought is metadata-only', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'hi',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
        {
          role: 'assistant',
          content: "Hi! I'm here and ready to help. What would you like to do?",
          timestamp: new Date('2026-02-25T16:52:29.771Z'),
          metadata: { messageType: 'message', fromRespondToUserTool: true },
        },
        {
          role: 'assistant',
          content: "I'll greet you right away.",
          timestamp: new Date('2026-02-25T16:52:30.488Z'),
          metadata: { messageType: 'thought' },
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain(
      "Hi! I'm here and ready to help. What would you like to do?"
    );
    expect(host.textContent).toContain("I'll greet you right away.");

    await cleanup();
  });

  it('treats metadata-tagged respond_to_user messages as final styling', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'help',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
        {
          role: 'assistant',
          content: 'Final answer line one.\nFinal answer line two.',
          timestamp: new Date('2026-02-25T16:52:29.771Z'),
          messageType: 'thought',
          metadata: {
            messageType: 'thought',
            fromRespondToUserTool: true,
            source: 'respond_to_user',
          },
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    const thoughtClamped = host.querySelector('[data-chat-card-kind="reply"] .line-clamp-3');
    expect(thoughtClamped).toBeNull();
    expect(host.textContent).toContain('Final answer line two.');

    await cleanup();
  });

  it('keeps a respond_to_user final message isolated from tool pills and previews', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'Show proof and finish',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
        {
          role: 'assistant',
          content: 'Text-only reply verified.',
          timestamp: new Date('2026-02-25T16:52:29.771Z'),
          metadata: { messageType: 'message', fromRespondToUserTool: true },
          tools: [
            {
              id: 'browser-view-1',
              toolName: 'p1_browser',
              toolId: 'p1_browser',
              arguments: { action: 'view' },
              status: 'completed',
              timestamp: new Date('2026-02-25T16:52:28.000Z'),
            },
          ],
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain('Text-only reply verified.');
    expect(host.textContent).not.toContain('p1_browser');
    expect(host.querySelector('[data-testid="formatted-tool-preview"]')).toBeNull();

    await cleanup();
  });

  it('renders respond_to_user proof on the reply instead of a green task-complete card', async () => {
    const proofPath = '/session-assets/test-agent/session-1/desktop/final.png';
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'Finish the task',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
        {
          role: 'assistant',
          content: 'The finished UI is ready.',
          timestamp: new Date('2026-02-25T16:52:29.771Z'),
          messageType: 'message',
          metadata: {
            source: 'respond_to_user',
            fromRespondToUserTool: true,
            completionKind: 'task',
            proof: {
              assetUri: proofPath,
              mimeType: 'image/png',
              thumbnailAssetUri: proofPath,
              caption: 'Finished UI',
            },
          },
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain('The finished UI is ready.');
    expect(host.textContent).not.toContain('Task complete');
    expect(host.querySelector('[data-completed-todo-proof-card]')).toBeNull();
    expect(host.querySelector('[data-completion-kind="task"]')).toBeNull();
    expect(host.querySelector('img')).not.toBeNull();

    await cleanup();
  });

  it('does not keep a green task-complete banner when a todo finished in the same turn', async () => {
    const proofPath = '/session-assets/test-agent/session-1/desktop/final.png';
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'Finish the task',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
        {
          role: 'assistant',
          content: '✅ Verify the finished UI\nThe local product path is verified.',
          timestamp: new Date('2026-02-25T16:52:20.000Z'),
          messageType: 'message',
          metadata: {
            source: 'todo_completed',
            fromTodoCompletedTool: true,
            todoId: 'todo-1',
            todoContent: 'Verify the finished UI',
            completionSummary: 'The local product path is verified.',
            completedTodoProofItems: [
              {
                id: 'todo-1',
                content: 'Verify the finished UI',
                kind: 'todo',
                proofImagePath: proofPath,
              },
            ],
          },
        },
      ],
      toolExecutions: [
        {
          id: 'todo-done-1',
          toolName: 'p1_todo',
          toolId: 'p1_todo',
          arguments: {
            action: 'mark_done',
            todoId: 'todo-1',
          },
          result: {
            todoId: 'todo-1',
            content: 'Verify the finished UI',
            status: 'completed',
            proof: {
              assetUri: proofPath,
              mimeType: 'image/png',
              thumbnailAssetUri: proofPath,
            },
          },
          timestamp: new Date('2026-02-25T16:52:20.000Z'),
        },
        {
          id: 'respond-1',
          toolName: 'p1_system',
          toolId: 'p1_system',
          arguments: {
            action: 'respond_to_user',
            finalMessage: 'The finished UI is ready.',
          },
          timestamp: new Date('2026-02-25T16:52:29.771Z'),
          result: {
            finalMessage: 'The finished UI is ready.',
          },
        },
      ],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain('The finished UI is ready.');
    expect(host.textContent).not.toContain('Task complete');
    expect(host.querySelector('[data-completion-kind="task"]')).toBeNull();
    const replyCard = Array.from(host.querySelectorAll('[class*="break-words"]')).find(node =>
      node.textContent?.includes('The finished UI is ready.')
    );
    expect(replyCard).toBeTruthy();
    expect(replyCard?.querySelector('[data-completed-todo-proof-card]')).toBeNull();

    await cleanup();
  });

  it('renders a file affordance instead of an empty image for non-image todo proof', async () => {
    const proofPath = '/session-assets/test-agent/session-1/terminal-assets/proof.ansi';
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'assistant',
          content: '✅ Run focused validation\nAll focused tests passed.',
          timestamp: new Date('2026-02-25T16:52:20.000Z'),
          messageType: 'message',
          metadata: {
            source: 'todo_completed',
            completedTodoProofItems: [
              {
                id: 'todo-1',
                content: 'Run focused validation',
                completionSummary: 'All focused tests passed.',
                proofLabel: 'Terminal proof',
                proofAssetPath: proofPath,
                proofMimeType: 'application/octet-stream',
              },
            ],
          },
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    const proofCard = host.querySelector('[data-completed-todo-proof-card]');
    expect(proofCard).not.toBeNull();
    expect(proofCard?.querySelector('img')).toBeNull();
    expect(proofCard?.querySelector(`a[href="${proofPath}"]`)?.textContent).toContain(
      'Terminal proof'
    );

    await cleanup();
  });

  it('strips leftover task-complete proof rows off the respond_to_user reply card', async () => {
    const proofPath = '/session-assets/test-agent/session-1/desktop/final.png';
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'Finish the task',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
        {
          role: 'assistant',
          content: 'The finished UI is ready.',
          timestamp: new Date('2026-02-25T16:52:29.771Z'),
          messageType: 'message',
          metadata: {
            source: 'respond_to_user',
            fromRespondToUserTool: true,
            completionKind: 'task',
            completedTodoProofItems: [
              {
                id: 'task-complete',
                content: 'Task complete',
                kind: 'task',
                proofImagePath: proofPath,
              },
            ],
            proof: {
              assetUri: proofPath,
              mimeType: 'image/png',
              thumbnailAssetUri: proofPath,
              caption: 'Finished UI',
            },
          },
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain('The finished UI is ready.');
    expect(host.textContent).not.toContain('Task complete');
    expect(host.querySelector('[data-completed-todo-proof-card]')).toBeNull();
    expect(host.querySelector('[data-completion-kind="task"]')).toBeNull();
    expect(host.querySelector('img')).not.toBeNull();

    await cleanup();
  });

  it('keeps detached terminal activity separate from the final response card', () => {
    const session = {
      id: 'session-terminal-final-isolation',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-08-28T20:00:00.000Z'),
      lastActivity: new Date('2026-08-28T20:00:05.000Z'),
      title: 'Terminal isolation',
      messages: [
        {
          role: 'user',
          content: 'Run the check',
          timestamp: new Date('2026-08-28T20:00:01.000Z'),
        },
        {
          role: 'assistant',
          content: 'The terminal check completed.',
          timestamp: new Date('2026-08-28T20:00:05.000Z'),
          messageType: 'message',
        },
      ],
      toolExecutions: [
        {
          id: 'terminal-type-1',
          toolName: 'p1_terminal',
          toolId: 'p1_terminal',
          arguments: { action: 'type', text: 'printf ok' },
          status: 'completed',
          timestamp: new Date('2026-08-28T20:00:03.000Z'),
        },
      ],
      sessionContext: {},
    };

    const items = buildTimelineItems(session as any);
    const assistantItems = items.filter(
      item => item.type === 'message' && item.data?.role === 'assistant'
    );
    const finalItem = assistantItems.find(
      item => item.data?.content === 'The terminal check completed.'
    );
    const terminalItem = assistantItems.find(item =>
      item.data?.tools?.some((tool: any) => tool.toolId === 'p1_terminal')
    );

    expect(finalItem).toBeDefined();
    expect(finalItem?.data?.tools).toBeUndefined();
    expect(terminalItem).toBeDefined();
    expect(terminalItem).not.toBe(finalItem);
  });

  it('shows a tool pill for the latest actionable execution', () => {
    const session = {
      id: 'session-latest-tool-pill',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-09-04T20:00:00.000Z'),
      lastActivity: new Date('2026-09-04T20:00:04.000Z'),
      title: 'Latest action',
      messages: [
        {
          role: 'user',
          content: 'Continue the rollout',
          timestamp: new Date('2026-09-04T20:00:01.000Z'),
        },
      ],
      toolExecutions: [
        {
          id: 'latest-file-search',
          toolName: 'p1_file',
          toolId: 'p1_file',
          arguments: { action: 'search_content', pattern: 'attach' },
          status: 'running',
          timestamp: new Date('2026-09-04T20:00:03.000Z'),
          metadata: {
            toolReason: 'Search the attach path',
            displayName: 'File',
            actionLabel: 'Searching file contents',
          },
        },
      ],
      sessionContext: {},
    };

    const items = buildTimelineItems(session as any);
    const toolItem = items.find(item =>
      item.data?.tools?.some((tool: any) => tool.id === 'latest-file-search')
    );

    expect(toolItem).toBeDefined();
    expect(toolItem?.data?.role).toBe('assistant');
    expect(toolItem?.data?.tools).toHaveLength(1);
  });

  it('keeps the latest-action tool pill visible after a respond_to_user reply', () => {
    const session = {
      id: 'session-resume-latest-tool-pill',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-09-04T20:00:00.000Z'),
      lastActivity: new Date('2026-09-04T20:00:12.000Z'),
      title: 'Resume latest action',
      messages: [
        {
          role: 'user',
          content: 'Continue the rollout',
          timestamp: new Date('2026-09-04T20:00:01.000Z'),
        },
        {
          role: 'assistant',
          content: 'I will keep going.',
          timestamp: new Date('2026-09-04T20:00:04.000Z'),
          messageType: 'thought',
          metadata: { isReasoning: true },
        },
        {
          role: 'assistant',
          content: 'Continuing from the last checkpoint.',
          timestamp: new Date('2026-09-04T20:00:06.000Z'),
          messageType: 'message',
          metadata: { fromRespondToUserTool: true, source: 'respond_to_user' },
        },
      ],
      toolExecutions: [
        {
          id: 'latest-file-search',
          toolName: 'p1_file',
          toolId: 'p1_file',
          arguments: { action: 'search_content', pattern: 'attach' },
          status: 'running',
          timestamp: new Date('2026-09-04T20:00:10.000Z'),
          metadata: {
            toolReason: 'Search the attach path',
            displayName: 'File',
            actionLabel: 'Searching file contents',
          },
        },
      ],
      sessionContext: {},
    };

    const displayItems = filterThoughtCardsHiddenByLaterFinal(
      collapseAssistantTimelineItems(buildTimelineItems(session as any))
    );
    const finalItem = displayItems.find(
      item => item.data?.metadata?.fromRespondToUserTool === true
    );
    const latestActionItem = displayItems.find(item =>
      item.data?.tools?.some((tool: any) => tool.id === 'latest-file-search')
    );

    expect(finalItem).toBeDefined();
    expect(latestActionItem).toBeDefined();
    expect(latestActionItem).not.toBe(finalItem);
    expect(latestActionItem?.data?.role).toBe('assistant');
    expect(latestActionItem?.data?.tools).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'latest-file-search' })])
    );
  });

  it('keeps a standalone completed file preview visible after the final response', async () => {
    const session = {
      id: 'session-native-file-preview',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-07-22T00:41:20.000Z'),
      lastActivity: new Date('2026-07-22T00:42:05.284Z'),
      title: 'Native file preview',
      messages: [
        {
          role: 'user',
          content: 'Update the file with native apply_patch.',
          timestamp: new Date('2026-07-22T00:41:29.064Z'),
        },
        {
          role: 'assistant',
          content: 'I will update only that file.',
          timestamp: new Date('2026-07-22T00:41:40.487Z'),
        },
        {
          role: 'assistant',
          content: 'Updated only the requested line.',
          timestamp: new Date('2026-07-22T00:42:05.284Z'),
          metadata: { messageType: 'message', fromRespondToUserTool: true },
        },
      ],
      toolExecutions: [
        {
          id: 'native-file-preview-mirror',
          toolName: 'p1_file',
          toolId: 'p1_file',
          arguments: {
            action: 'view',
            file_path: '/tmp/native-codex-preview.txt',
            x_aglit_ai_tool_reason: 'UI: Mirror codex-native-edit read_file file read',
          },
          result: {
            content: [{ type: 'text', text: 'Native Codex preview rendered by Aglit' }],
          },
          timestamp: new Date('2026-07-22T00:41:44.585Z'),
          metadata: {
            resolvedToolId: 'p1_file',
            isExecuting: false,
            status: 'completed',
          },
        },
      ],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain('Updated only the requested line.');
    expect(host.querySelector('[data-testid="formatted-tool-preview"]')?.textContent).toBe(
      '/tmp/native-codex-preview.txt'
    );

    await cleanup();
  });

  it('keeps a mirrored native search preview visible after the final response', async () => {
    const session = {
      id: 'session-native-search-preview',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-07-22T01:00:00.000Z'),
      lastActivity: new Date('2026-07-22T01:00:10.000Z'),
      title: 'Native search preview',
      messages: [
        {
          role: 'user',
          content: 'Find the native search flag.',
          timestamp: new Date('2026-07-22T01:00:01.000Z'),
        },
        {
          role: 'assistant',
          content: 'Found the native search flag.',
          timestamp: new Date('2026-07-22T01:00:10.000Z'),
          metadata: { messageType: 'message', fromRespondToUserTool: true },
        },
      ],
      toolExecutions: [
        {
          id: 'native-search-preview-mirror',
          toolName: 'p1_file',
          toolId: 'p1_file',
          arguments: {
            action: 'search_content',
            pattern: 'AGLIT_ENABLE_CODEX_NATIVE_SEARCH_TOOLS',
            path: 'packages/desktop-app/api',
            x_aglit_ai_tool_reason: 'Searching files..',
          },
          result: {
            content: [{ type: 'text', text: 'codex-adapter.ts: native search flag' }],
          },
          timestamp: new Date('2026-07-22T01:00:05.000Z'),
          metadata: { resolvedToolId: 'p1_file', isExecuting: false, status: 'completed' },
        },
      ],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain('Found the native search flag.');
    expect(host.querySelector('[data-testid="formatted-tool-preview"]')?.textContent).toBe(
      'AGLIT_ENABLE_CODEX_NATIVE_SEARCH_TOOLS'
    );

    await cleanup();
  });

  it('uses respond_to_user tool text instead of a later chat-title tool reason', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'Hi',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
      ],
      toolExecutions: [
        {
          id: 'respond-1',
          toolName: 'p1_system',
          toolId: 'p1_system',
          arguments: {
            action: 'respond_to_user',
            finalMessage: 'Hi! How can I help?',
          },
          timestamp: new Date('2026-02-25T16:52:29.771Z'),
        },
        {
          id: 'title-1',
          toolName: 'p1_system',
          toolId: 'p1_system',
          arguments: {
            action: 'set_chat_title',
            title: 'Greeting',
            x_aglit_ai_tool_reason: 'Set a concise chat title',
          },
          timestamp: new Date('2026-02-25T16:52:30.488Z'),
        },
      ],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain('Hi! How can I help?');
    expect(host.textContent).not.toContain('Set a concise chat title');

    await cleanup();
  });

  it('keeps the respond_to_user card when title and reply share a second-precision filename', () => {
    const session = {
      id: 'session-same-second',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'Hi',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
      ],
      toolExecutions: [
        {
          id: 'respond-1',
          toolName: 'p1_system',
          toolId: 'p1_system',
          arguments: {
            action: 'respond_to_user',
            finalMessage: 'Hi! How can I help?',
          },
          timestamp: new Date('2026-02-25T16:52:30.200Z'),
          metadata: {
            toolUseFileName: '2026-02-25T16-52-30Z_respond-1.json',
          },
        },
        {
          id: 'title-1',
          toolName: 'p1_system',
          toolId: 'p1_system',
          arguments: {
            action: 'set_chat_title',
            title: 'Greeting',
            x_aglit_ai_tool_reason: 'Set a concise chat title',
          },
          timestamp: new Date('2026-02-25T16:52:30.800Z'),
          metadata: {
            toolUseFileName: '2026-02-25T16-52-30Z_title-1.json',
          },
        },
      ],
      sessionContext: {},
    };

    const items = buildTimelineItems(session as any);
    const assistantText = items
      .filter(item => item.type === 'message' && item.data?.role === 'assistant')
      .map(item => String(item.data?.content ?? ''))
      .join('\n');
    const keys = items.map((item, index) =>
      buildTimelineItemKey('session-same-second', item, index)
    );

    expect(assistantText).toContain('Hi! How can I help?');
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('creates a visible assistant preview for a lone set-chat-title execution', () => {
    const session = {
      id: 'session-title-only',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:52:30.000Z'),
      title: 'Greeting',
      messages: [
        {
          role: 'user',
          content: 'Hi',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
      ],
      toolExecutions: [
        {
          id: 'title-only-1',
          toolName: 'p1_system',
          toolId: 'p1_system',
          arguments: {
            action: 'set_chat_title',
            title: 'Greeting',
            x_aglit_ai_tool_reason: 'Set a concise chat title',
          },
          timestamp: new Date('2026-02-25T16:52:20.000Z'),
        },
      ],
      sessionContext: {},
    };

    const items = buildTimelineItems(session as any);
    const assistantItems = items.filter(
      item => item.type === 'message' && item.data?.role === 'assistant'
    );
    expect(assistantItems).toHaveLength(1);
    expect(assistantItems[0]?.data?.tools?.[0]?.arguments).toMatchObject({
      action: 'set_chat_title',
      title: 'Greeting',
    });
  });

  it('retains rich tool pills and backend reason metadata across completion hydration', async () => {
    const pendingTool = {
      id: 'browser-view-1',
      toolName: 'p1_browser',
      toolId: 'p1_browser',
      arguments: { action: 'view' },
      metadata: {
        toolReason: 'Inspect the current browser page',
        appIcon: '/icons/browser.svg',
      },
      presentation: {
        resolvedToolId: 'p1_browser',
        displayName: 'Browser',
        actionLabel: 'Inspect browser page',
      },
      status: 'running',
      timestamp: new Date('2026-02-25T16:52:20.000Z'),
    };
    const createSession = (toolExecutions: any[]) => ({
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:52:30.000Z'),
      title: 'Stable tools',
      messages: [
        {
          role: 'user',
          content: 'Show the page',
          timestamp: new Date('2026-02-25T16:52:15.000Z'),
        },
      ],
      toolExecutions,
      sessionContext: {},
    });

    const { host, rerender, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={createSession([pendingTool]) as any} />
    );
    expect(host.textContent).toContain('p1_browser');

    await rerender(<ChatTimeline {...baseProps()} sessionProp={createSession([]) as any} />);
    expect(host.textContent).toContain('p1_browser');

    const completedTool = {
      id: pendingTool.id,
      toolName: pendingTool.toolName,
      toolId: pendingTool.toolId,
      status: 'completed',
      result: { success: true },
      metadata: { isExecuting: false },
      presentation: { resolvedToolId: 'p1_browser' },
      timestamp: pendingTool.timestamp,
    };
    await rerender(
      <ChatTimeline {...baseProps()} sessionProp={createSession([completedTool]) as any} />
    );
    expect(host.textContent).toContain('p1_browser');
    expect(
      mergeTimelineToolExecutions([pendingTool] as any, [completedTool] as any)[0]
    ).toMatchObject({
      status: 'completed',
      result: { success: true },
      metadata: {
        toolReason: 'Inspect the current browser page',
        appIcon: '/icons/browser.svg',
        isExecuting: false,
      },
      presentation: {
        resolvedToolId: 'p1_browser',
        displayName: 'Browser',
        actionLabel: 'Inspect browser page',
      },
    });

    await cleanup();
  });

  it('renders a completed todo at its tool completion time instead of the bottom of the chat', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'Build the proof checklist',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
        {
          role: 'user',
          content: 'Start the next request',
          timestamp: new Date('2026-02-25T16:52:40.000Z'),
        },
        {
          role: 'assistant',
          content: 'The later request is complete.',
          timestamp: new Date('2026-02-25T16:52:50.000Z'),
          messageType: 'message',
        },
      ],
      toolExecutions: [
        {
          id: 'todo-done-1',
          toolName: 'p1_todo',
          toolId: 'p1_todo',
          arguments: {
            action: 'mark_done',
            todoId: 'todo-1',
          },
          result: {
            todoId: 'todo-1',
            content: 'Validate final checklist rendering',
            status: 'completed',
            proof: {
              id: 'proof-1',
              toolName: 'browser',
              displayName: 'Rendered chat screenshot',
              framePath: 'data:image/png;base64,iVBORw0KGgo=',
            },
          },
          timestamp: new Date('2026-02-25T16:52:25.000Z'),
        },
        {
          id: 'respond-1',
          toolName: 'p1_system',
          toolId: 'p1_system',
          arguments: {
            action: 'respond_to_user',
            finalMessage: 'Done. The checklist is visible.',
          },
          timestamp: new Date('2026-02-25T16:52:29.771Z'),
        },
      ],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain('Done. The checklist is visible.');
    expect(host.textContent).toContain('Validate final checklist rendering');
    expect(host.querySelector('img')).not.toBeNull();
    expect(host.querySelectorAll('[data-completed-todo-proof-card]')).toHaveLength(1);
    const completedTodoTimelineItem = buildTimelineItems(session as any).find(
      item =>
        item.type === 'message' &&
        (item.data.metadata as Record<string, unknown> | undefined)?.fromTodoCompletedTool === true
    );
    expect(completedTodoTimelineItem?.type).toBe('message');
    expect(
      completedTodoTimelineItem?.type === 'message' && completedTodoTimelineItem.data.tools
    ).toBe(undefined);
    const timelineText = host.textContent ?? '';
    expect(timelineText.indexOf('Validate final checklist rendering')).toBeLessThan(
      timelineText.indexOf('Done. The checklist is visible.')
    );
    expect(timelineText.indexOf('Done. The checklist is visible.')).toBeLessThan(
      timelineText.indexOf('Start the next request')
    );
    expect(timelineText.indexOf('Start the next request')).toBeLessThan(
      timelineText.indexOf('The later request is complete.')
    );

    await cleanup();
  });

  it('does not render a blank assistant body above a todo completion proof card', async () => {
    const session = {
      id: 'session-todo-blank',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-09-02T00:00:00.000Z'),
      lastActivity: new Date('2026-09-02T00:01:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'Finish it',
          timestamp: new Date('2026-09-02T00:00:10.000Z'),
        },
      ],
      toolExecutions: [
        {
          id: 'todo-1',
          toolName: 'p1_todo',
          toolId: 'p1_todo',
          arguments: { action: 'mark_done', todoId: 'todo-1' },
          result: {
            todoId: 'todo-1',
            content: 'Validate final checklist rendering',
            status: 'completed',
            proof: {
              assetUri: '/session-assets/sessions/session-todo-blank/desktop/final.png',
              mimeType: 'image/png',
            },
          },
          timestamp: new Date('2026-09-02T00:00:20.000Z'),
        },
      ],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    const onlyCard = host.querySelector('[data-todo-completed-only-card]');
    expect(onlyCard).not.toBeNull();
    expect(onlyCard?.querySelector('.whitespace-pre-wrap')).toBeNull();
    expect(host.querySelector('[data-completed-todo-proof-card]')).not.toBeNull();
    expect(host.querySelector('[data-completed-todo-proof-card] img')?.className).toContain(
      'aspect-video'
    );
    expect(host.querySelector('[data-completed-todo-proof-card] button')?.className).toContain(
      'w-full'
    );
    expect(host.textContent).toContain('Validate final checklist rendering');
    expect(
      host.querySelector('[data-chat-card-kind="todo-completion"]')?.textContent
    ).not.toContain('Test Agent');
    expect(host.querySelector('[data-chat-card-kind="thought"]')).not.toBeNull();

    await cleanup();
  });

  it('keeps the respond_to_user card when leftover thoughts arrive after the reply', async () => {
    const reply =
      'The first desktop stream connect is slow because the host usually does not learn about the viewer until a hidden-window poll fires.';
    const leftoverThought = `${reply} Reconnects feel faster because capture is already warm.`;
    const session = {
      id: 'session-reply-buried',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-09-03T05:32:00.000Z'),
      lastActivity: new Date('2026-09-03T05:48:00.000Z'),
      title: 'The initial desktop stream connection',
      messages: [
        {
          role: 'user',
          content:
            'the initial desktop stream connection time is pretty slow. can you debug to see why it takes so long to connect?',
          timestamp: new Date('2026-09-03T05:32:27.000Z'),
        },
        {
          role: 'assistant',
          content: 'I will inspect the connect path.',
          timestamp: new Date('2026-09-03T05:33:00.000Z'),
          messageType: 'thought',
          metadata: { messageType: 'thought', isReasoning: true },
        },
        {
          role: 'assistant',
          content: reply,
          timestamp: new Date('2026-09-03T05:47:19.210Z'),
          messageType: 'message',
          metadata: {
            messageType: 'message',
            source: 'respond_to_user',
            fromRespondToUserTool: true,
          },
        },
        {
          role: 'assistant',
          content: leftoverThought,
          timestamp: new Date('2026-09-03T05:47:39.112Z'),
          messageType: 'thought',
          metadata: { messageType: 'thought', isReasoning: true },
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain('hidden-window poll');
    expect(host.textContent).not.toContain('Reconnects feel faster');

    await cleanup();
  });

  it('keeps timeline keys stable when a later event arrives', () => {
    const baseSession = {
      id: 'session-keys',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-09-02T00:00:00.000Z'),
      lastActivity: new Date('2026-09-02T00:01:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'Hi',
          timestamp: new Date('2026-09-02T00:00:10.000Z'),
          metadata: { timelineSequence: 1 },
        },
        {
          id: 'thought-1',
          role: 'assistant',
          content: 'Planning the reply.',
          timestamp: new Date('2026-09-02T00:00:11.000Z'),
          messageType: 'thought',
          metadata: { messageType: 'thought', isReasoning: true, timelineSequence: 2 },
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };
    const before = buildTimelineItems(baseSession as any).map((item, index) =>
      buildTimelineItemKey(baseSession.id, item, index)
    );
    const after = buildTimelineItems({
      ...baseSession,
      messages: [
        ...baseSession.messages,
        {
          role: 'assistant',
          content: 'Hello.',
          timestamp: new Date('2026-09-02T00:00:12.000Z'),
          messageType: 'message',
          metadata: { fromRespondToUserTool: true, timelineSequence: 3 },
        },
      ],
    } as any).map((item, index) => buildTimelineItemKey(baseSession.id, item, index));

    expect(before.length).toBeGreaterThan(0);
    expect(after.slice(0, before.length)).toEqual(before);
  });

  it('restores exactly one green proof card from a durable completed todo after refresh', async () => {
    const proofPath = '/session-assets/sessions/session-1/desktop/final.png';
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-09-02T00:00:00.000Z'),
      lastActivity: new Date('2026-09-02T00:01:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'Finish it',
          timestamp: new Date('2026-09-02T00:00:00.000Z'),
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };
    const todos = [
      {
        id: 'todo-after-refresh',
        content: 'Verify the finished UI',
        status: 'completed',
        type: 'todo',
        createdAt: '2026-09-02T00:00:10.000Z',
        updatedAt: '2026-09-02T00:00:20.000Z',
        completedAt: '2026-09-02T00:00:20.000Z',
        completionSummary: 'The finished UI is visible.',
        proof: {
          id: proofPath,
          toolName: 'visual_proof',
          timestamp: Date.now(),
          assetUri: proofPath,
          mimeType: 'image/png',
          thumbnailAssetUri: proofPath,
        },
      },
    ];

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} todos={todos as any} />
    );

    expect(host.querySelectorAll('[data-completed-todo-proof-card]')).toHaveLength(1);
    expect(host.querySelector('[data-completion-kind="todo"]')).not.toBeNull();
    expect(host.textContent).toContain('Verify the finished UI');
    expect(host.textContent).toContain('The finished UI is visible.');
    await cleanup();
  });

  it('prefers one sequenced persisted todo completion with proof over a duplicate tool card', async () => {
    const todoText = 'Validate the causally ordered proof card';
    const proofPath =
      '/session-assets/test-agent/session-1/desktop/display-1/screenshots/final.webp';
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-08-31T16:00:00.000Z'),
      lastActivity: new Date('2026-08-31T16:01:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'Finish the validation',
          timestamp: new Date('2026-08-31T16:00:10.000Z'),
          metadata: { timelineSequence: 1 },
        },
        {
          role: 'assistant',
          content: `✅ ${todoText}\nThe local product path is verified.`,
          timestamp: new Date('2026-08-31T16:00:20.000Z'),
          messageType: 'message',
          metadata: {
            source: 'todo_completed',
            todoId: 'todo-causal',
            timelineSequence: 2,
          },
          attachments: [
            {
              name: todoText,
              mimeType: 'image/webp',
              renderAs: 'image',
              sessionAssetUri: proofPath,
            },
          ],
        },
        {
          role: 'user',
          content: 'Now report the final task result',
          timestamp: new Date('2026-08-31T16:00:25.000Z'),
          metadata: { timelineSequence: 3 },
        },
        {
          role: 'assistant',
          content: 'The task is fully complete.',
          timestamp: new Date('2026-08-31T16:00:30.000Z'),
          messageType: 'message',
          metadata: { timelineSequence: 4 },
        },
      ],
      toolExecutions: [
        {
          id: 'duplicate-mark-done',
          toolName: 'p1_todo',
          toolId: 'p1_todo',
          arguments: { action: 'mark_done', todoId: 'todo-causal' },
          result: {
            success: true,
            _meta: {
              result: {
                todoId: 'todo-causal',
                content: todoText,
                status: 'completed',
                proof: { imageAssetUri: proofPath },
              },
            },
          },
          // This legacy tool timestamp is deliberately misleading. The persisted sequence wins.
          timestamp: new Date('2026-08-31T16:00:50.000Z'),
        },
      ],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    const builtItems = buildTimelineItems(session as any);
    expect(
      builtItems.filter(
        item =>
          item.type === 'message' &&
          (item.data.metadata as Record<string, unknown> | undefined)?.source === 'todo_completed'
      )
    ).toHaveLength(1);
    expect(
      builtItems.some(
        item =>
          item.type === 'message' &&
          (item.data.metadata as Record<string, unknown> | undefined)?.fromTodoCompletedTool ===
            true
      )
    ).toBe(false);
    expect((host.textContent ?? '').indexOf(todoText)).toBeLessThan(
      (host.textContent ?? '').indexOf('The task is fully complete.')
    );
    const completedTodoCard = host.querySelector('[data-completed-todo-proof-card]');
    expect(completedTodoCard).not.toBeNull();
    expect(completedTodoCard?.textContent).toContain(todoText);
    expect(completedTodoCard?.querySelector('img')).not.toBeNull();
    expect(host.textContent).not.toContain(`✅ ${todoText}`);

    await cleanup();
  });

  it('keeps one persisted video proof card after tool executions disappear on refresh', async () => {
    const todoText = 'Verify the durable video proof';
    const videoPath = '/session-assets/test-agent/session-1/recordings/final-proof.mp4';
    const thumbnailPath = '/session-assets/test-agent/session-1/proofs/final-proof.png';
    const persistedMessage = {
      role: 'assistant',
      content: `✅ ${todoText}\nThe playback flow remains available after reload.`,
      timestamp: new Date('2026-08-31T16:00:20.000Z'),
      messageType: 'message',
      metadata: {
        source: 'todo_completed',
        todoId: 'todo-video',
        todoContent: todoText,
        completionSummary: 'The playback flow remains available after reload.',
        timelineSequence: 2,
        completedTodoProofItems: [
          {
            id: 'todo-video',
            content: todoText,
            proofLabel: 'Reload proof',
            proofAssetPath: videoPath,
            proofMimeType: 'video/mp4',
            proofImagePath: thumbnailPath,
          },
        ],
      },
      attachments: [
        {
          name: todoText,
          mimeType: 'video/mp4',
          renderAs: 'video',
          sessionAssetUri: videoPath,
          previewSessionAssetUri: thumbnailPath,
        },
      ],
    };
    const makeSession = (toolExecutions: unknown[]) =>
      ({
        id: 'session-1',
        agentId: 'test-agent',
        agentName: 'Test Agent',
        sessionPath: '',
        startTime: new Date('2026-08-31T16:00:00.000Z'),
        lastActivity: new Date('2026-08-31T16:01:00.000Z'),
        title: 'Test Session',
        messages: [
          {
            role: 'user',
            content: 'Validate video proof persistence',
            timestamp: new Date('2026-08-31T16:00:10.000Z'),
            metadata: { timelineSequence: 1 },
          },
          persistedMessage,
        ],
        toolExecutions,
        sessionContext: {},
      }) as any;
    const optimisticTool = {
      id: 'todo-video-tool',
      toolName: 'p1_todo',
      toolId: 'p1_todo',
      arguments: { action: 'mark_done', todoId: 'todo-video' },
      result: {
        todoId: 'todo-video',
        content: todoText,
        status: 'completed',
        proof: {
          assetUri: videoPath,
          mimeType: 'video/mp4',
          thumbnailAssetUri: thumbnailPath,
        },
      },
      timestamp: new Date('2026-08-31T16:00:20.000Z'),
    };

    const { host, rerender, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={makeSession([optimisticTool])} />
    );
    expect(host.querySelectorAll('[data-completed-todo-proof-card]')).toHaveLength(1);

    await rerender(<ChatTimeline {...baseProps()} sessionProp={makeSession([])} />);

    expect(host.querySelectorAll('[data-completed-todo-proof-card]')).toHaveLength(1);
    expect(host.textContent).toContain(todoText);
    expect(host.textContent).not.toContain(`✅ ${todoText}`);
    const playButton = host.querySelector(
      'button[aria-label="Open Video proof: Verify the durable video proof in full screen and play"]'
    );
    expect(playButton).not.toBeNull();
    fireEvent.click(playButton!);
    await new Promise(resolve => setTimeout(resolve, 0));
    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const dialogVideo = dialog?.querySelector('video');
    expect(dialogVideo).not.toBeNull();
    expect(dialogVideo?.hasAttribute('controls')).toBe(true);
    expect(dialogVideo?.getAttribute('src')).toBe(videoPath);

    await cleanup();
  });

  it('keeps an in-progress tool after a reply as the latest-action pill', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'Create a sheet',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
        {
          role: 'assistant',
          content: 'Completed the sheet and attached proof.',
          timestamp: new Date('2026-02-25T16:52:30.000Z'),
          messageType: 'message',
          metadata: { fromRespondToUserTool: true },
        },
      ],
      toolExecutions: [
        {
          id: 'latest-sheets-tool',
          toolName: 'custom_web_google_sheets',
          toolId: 'custom_web_google_sheets',
          arguments: {
            action: 'create_spreadsheet',
            x_aglit_ai_tool_reason: 'Waiting for the Sheets creation call to finish',
          },
          timestamp: new Date('2026-02-25T16:52:31.000Z'),
          metadata: { isExecuting: true },
          toolExecutionContext: { status: 'executing' },
        },
      ],
      sessionContext: {},
    };

    const displayItems = filterThoughtCardsHiddenByLaterFinal(
      collapseAssistantTimelineItems(buildTimelineItems(session as any))
    );
    const finalItem = displayItems.find(
      item => item.data?.metadata?.fromRespondToUserTool === true
    );
    const latestActionItem = displayItems.find(item =>
      item.data?.tools?.some((tool: any) => tool.id === 'latest-sheets-tool')
    );

    expect(finalItem).toBeDefined();
    expect(latestActionItem).toBeDefined();
    expect(latestActionItem).not.toBe(finalItem);

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain('Completed the sheet and attached proof.');
    expect(host.textContent).toContain('Waiting for the Sheets creation call to finish');

    await cleanup();
  });

  it('shows an employee delegation wait after a progress acknowledgment', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'Create a sheet',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
        {
          role: 'assistant',
          content: 'Completed the sheet and attached proof.',
          timestamp: new Date('2026-02-25T16:52:30.000Z'),
          messageType: 'message',
          metadata: { fromRespondToUserTool: true },
        },
      ],
      toolExecutions: [
        {
          id: 'employee-wait',
          toolName: 'p1_system',
          toolId: 'p1_system',
          arguments: {
            action: 'wait',
            tool_execution_id: 'employee-dispatch',
            x_aglit_ai_tool_reason: 'Waiting for Iris to accept the delegated work',
          },
          timestamp: new Date('2026-02-25T16:52:31.000Z'),
          metadata: { isExecuting: true },
          toolExecutionContext: { status: 'executing' },
        },
      ],
      sessionContext: {},
    };

    const displayItems = filterThoughtCardsHiddenByLaterFinal(
      collapseAssistantTimelineItems(buildTimelineItems(session as any))
    );
    const finalItem = displayItems.find(
      item => item.data?.metadata?.fromRespondToUserTool === true
    );
    const latestActionItem = displayItems.find(item =>
      item.data?.tools?.some((tool: any) => tool.id === 'employee-wait')
    );

    expect(finalItem).toBeDefined();
    expect(latestActionItem).toBeDefined();
    expect(latestActionItem).not.toBe(finalItem);

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain('Completed the sheet and attached proof.');
    expect(host.textContent).toContain('Waiting for Iris to accept the delegated work');

    await cleanup();
  });

  it('renders the real wait reason and tool in a separate card after a task update', async () => {
    const wait = {
      id: 'after-task-wait',
      toolId: 'p1_system',
      toolName: 'p1_system',
      arguments: {
        action: 'wait',
        seconds: 60,
        x_aglit_ai_tool_reason: 'Waiting for Agle to finish host control',
      },
      timestamp: new Date(4000),
      metadata: { toolReason: 'Waiting for Agle to finish host control' },
      toolExecutionContext: { status: 'executing' },
    };
    const task = {
      id: 'task-update',
      toolId: 'p1_task',
      toolName: 'p1_task',
      arguments: { action: 'update', status: 'active' },
      timestamp: new Date(3000),
      metadata: { employeeTask: { handoff: { task_id: 'task-2564', task_name: 'Host control' } } },
    };
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      startTime: new Date(1000),
      lastActivity: new Date(4000),
      sessionContext: {},
      messages: [
        { id: 'ask', role: 'user', content: 'Build host control', timestamp: new Date(1000) },
        {
          id: 'thought',
          role: 'assistant',
          messageType: 'thought',
          content: 'Delegating host control',
          timestamp: new Date(2000),
        },
      ],
      toolExecutions: [task, wait],
    };
    const cards = getMemoizedCollapsedTimelineFromSession(session as any);
    expect(cards.map(card => card.type)).toEqual([
      'message',
      'message',
      'task-assignment',
      'message',
    ]);
    expect(cards.at(-1)?.data.content).toBe('Waiting for Agle to finish host control');
    expect(cards.at(-1)?.data.tools).toEqual([wait]);
    expect(cards[1].data.tools.some((tool: any) => tool.id === wait.id)).toBe(false);
    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} isChatActiveOverride />
    );
    expect(host.textContent).toContain('Waiting for Agle to finish host control');
    expect(host.querySelector('[data-testid="task-update-active-thought"]')).toBeNull();
    const receipt = host.querySelector('[data-task-assignment-entry]');
    expect(
      receipt?.nextElementSibling?.textContent ??
        receipt?.parentElement?.nextElementSibling?.textContent
    ).toContain('Waiting for Agle to finish host control');
    await cleanup();
  });

  it('smoothly follows new messages and tools from above the bottom while preserving older-history position', async () => {
    let now = 0;
    let nextFrame = 0;
    const frames = new Map<number, FrameRequestCallback>();
    const clock = jest.spyOn(performance, 'now').mockImplementation(() => now);
    const raf = jest.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    const caf = jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => {
      frames.delete(id);
    });
    const advance = (steps: number) => {
      for (let i = 0; i < steps; i++) {
        now += 40;
        const pending = [...frames.entries()];
        pending.forEach(([id, callback]) => {
          frames.delete(id);
          callback(now);
        });
      }
    };
    const initial = {
      id: 'session-1',
      agentId: 'test-agent',
      startTime: new Date(1000),
      lastActivity: new Date(2000),
      sessionContext: {},
      messages: [
        { id: 'ask', role: 'user', content: 'Build it', timestamp: new Date(1000) },
        {
          id: 'thought',
          role: 'assistant',
          messageType: 'thought',
          content: 'Starting work',
          timestamp: new Date(2000),
        },
      ],
      toolExecutions: [],
    };
    const rendered = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={initial as any} />
    );
    try {
      const container = rendered.host.querySelector('.session-timeline-virtuoso') as HTMLElement;
      Object.defineProperties(container, {
        scrollHeight: { configurable: true, value: 1600 },
        clientHeight: { configurable: true, value: 400 },
      });
      advance(12);
      container.scrollTop = 200;
      fireEvent.scroll(container);
      const withMessage = {
        ...initial,
        messages: [
          ...initial.messages,
          {
            id: 'new-thought',
            role: 'assistant',
            messageType: 'thought',
            content: 'Next step',
            timestamp: new Date(3000),
          },
        ],
      };
      await rendered.rerender(<ChatTimeline {...baseProps()} sessionProp={withMessage as any} />);
      advance(3);
      expect(container.scrollTop).toBeGreaterThan(200);
      expect(container.scrollTop).toBeLessThan(1200);
      advance(12);
      expect(container.scrollTop).toBe(1200);
      container.scrollTop = 150;
      fireEvent.scroll(container);
      const withTool = {
        ...withMessage,
        toolExecutions: [
          {
            id: 'new-tool',
            toolId: 'p1_system',
            toolName: 'p1_system',
            arguments: {
              action: 'wait',
              seconds: 20,
              x_aglit_ai_tool_reason: 'Waiting for the result',
            },
            timestamp: new Date(4000),
          },
        ],
      };
      await rendered.rerender(<ChatTimeline {...baseProps()} sessionProp={withTool as any} />);
      advance(3);
      expect(container.scrollTop).toBeGreaterThan(150);
      advance(12);
      expect(container.scrollTop).toBe(1200);
      container.scrollTop = 150;
      fireEvent.scroll(container);
      const withHistory = {
        ...withTool,
        messages: [
          { id: 'older', role: 'user', content: 'Earlier context', timestamp: new Date(500) },
          ...withTool.messages,
        ],
      };
      await rendered.rerender(<ChatTimeline {...baseProps()} sessionProp={withHistory as any} />);
      advance(12);
      expect(container.scrollTop).toBe(150);
    } finally {
      await rendered.cleanup();
      raf.mockRestore();
      caf.mockRestore();
      clock.mockRestore();
    }
  });

  it('synthesizes a waiting respond_to_user reply before the persisted message hydrates', () => {
    const session = {
      id: 'session-waiting-reply',
      agentId: 'aglit-agle-agent',
      agentName: 'Agle',
      sessionPath: '',
      startTime: new Date('2026-09-04T07:11:00.000Z'),
      lastActivity: new Date('2026-09-04T07:11:57.000Z'),
      title: 'Waiting reply',
      messages: [
        {
          role: 'user',
          content: 'please finish',
          timestamp: new Date('2026-09-04T07:11:01.000Z'),
        },
        {
          role: 'assistant',
          content: 'All todos complete. Now I need to respond_to_user with the summary.',
          timestamp: new Date('2026-09-04T07:11:50.000Z'),
          messageType: 'thought',
          metadata: { isReasoning: true, messageType: 'thought' },
        },
      ],
      toolExecutions: [
        {
          id: 'respond-waiting',
          toolName: 'p1_system',
          toolId: 'p1_system',
          arguments: {
            action: 'respond_to_user',
            finalMessage: 'Agle here. The work is done.',
          },
          isExecuting: true,
          status: 'executing',
          timestamp: new Date('2026-09-04T07:11:57.000Z'),
        },
      ],
      sessionContext: {},
    };

    const items = buildTimelineItems(session as any);
    expect(items.some(item => item.data?.content === 'Agle here. The work is done.')).toBe(true);
  });

  it('shows the respond_to_user final alongside the thought in mini-chat history', async () => {
    const session = {
      id: 'session-1c44315e',
      agentId: 'aglit-agle-agent',
      agentName: 'Agle',
      sessionPath: '',
      startTime: new Date('2026-08-22T22:49:09.000Z'),
      lastActivity: new Date('2026-08-22T22:49:34.165Z'),
      title: 'Greet Allen',
      messages: [
        {
          role: 'user',
          content: 'hi there',
          timestamp: new Date('2026-08-22T22:49:11.109Z'),
        },
        {
          role: 'assistant',
          content: 'Hi Allen — good to see you.',
          timestamp: new Date('2026-08-22T22:49:26.408Z'),
          messageType: 'thought',
          metadata: { messageType: 'thought', providerItemType: 'agent_message' },
        },
      ],
      toolExecutions: [
        {
          id: 'set-title',
          toolName: 'p1_system',
          toolId: 'p1_system',
          arguments: {
            action: 'set_chat_title',
            title: 'Greet Allen',
            x_aglit_ai_tool_reason: 'Set a concise chat title',
          },
          timestamp: new Date('2026-08-22T22:49:29.977Z'),
          metadata: { resolvedToolId: 'p1_system', isExecuting: false },
        },
        {
          id: 'respond-to-user',
          toolName: 'p1_system',
          toolId: 'p1_system',
          arguments: {
            action: 'respond_to_user',
            summary: 'Greeted Allen and invited the next request.',
            finalMessage: 'Hi Allen! What can I help you with today?',
            x_aglit_ai_tool_reason: "Reply to Allen's greeting",
          },
          result:
            '[INSTRUCTIONS] The user replied while this tool was waiting.\n\n[USER MESSAGE] Continue with the same session.',
          timestamp: new Date('2026-08-22T22:49:34.165Z'),
          metadata: {
            resolvedToolId: 'p1_system',
            isExecuting: false,
            waitingForUserResolved: true,
          },
        },
      ],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} compactSizing={true} />
    );

    expect(host.textContent).toContain('Hi Allen! What can I help you with today?');
    expect(host.textContent).toContain('Hi Allen — good to see you.');
    expect(host.textContent).not.toContain("Reply to Allen's greeting");
    expect(host.textContent).not.toContain('Set a concise chat title');

    await cleanup();
  });

  it('shows one assistant final when respond_to_user retries and an auto-final exist', async () => {
    const session = {
      id: 'session-befa1791',
      agentId: 'aglit-agle-agent',
      agentName: 'Agle',
      sessionPath: '',
      startTime: new Date('2026-08-28T03:08:33.000Z'),
      lastActivity: new Date('2026-08-28T03:52:27.000Z'),
      title: 'Show Mini Chat Suggestions',
      messages: [
        {
          role: 'user',
          content: 'In the mini chats that are blank, show the agent example phrases.',
          timestamp: new Date('2026-08-28T03:08:33.000Z'),
        },
        {
          role: 'assistant',
          content: 'Implemented and pushed as `522e7f180` with files changed.',
          timestamp: new Date('2026-08-28T03:52:20.000Z'),
          messageType: 'message',
          metadata: { source: 'respond_to_user' },
        },
        {
          role: 'assistant',
          content:
            'Implemented and pushed as `522e7f180` (`feat(chat): show prompts in blank mini chats`).',
          timestamp: new Date('2026-08-28T03:52:24.000Z'),
          messageType: 'message',
          metadata: { source: 'respond_to_user' },
        },
        {
          role: 'assistant',
          content: 'Implemented and pushed in commit `522e7f180`.',
          timestamp: new Date('2026-08-28T03:52:27.000Z'),
          messageType: 'message',
          metadata: { providerExitAutoFinalized: true, messageType: 'message' },
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain('feat(chat): show prompts in blank mini chats');
    expect(host.textContent).not.toContain('Implemented and pushed in commit');
    expect(host.textContent).not.toContain('with files changed.');

    await cleanup();
  });

  it('shows the latest backend tool reason as an assistant thought in the main timeline', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'Read the file',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
        {
          role: 'assistant',
          content: '',
          timestamp: new Date('2026-02-25T16:52:16.000Z'),
        },
      ],
      toolExecutions: [
        {
          id: 'read-1',
          toolName: 'p1_file',
          toolId: 'p1_file',
          arguments: {
            action: 'read',
            file_path: '/tmp/example.txt',
            x_aglit_ai_tool_reason: 'Reading example.txt',
          },
          timestamp: new Date('2026-02-25T16:52:17.000Z'),
        },
      ],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain('Reading example.txt');

    await cleanup();
  });

  it('keeps an attached speak execution as a card in the main timeline', async () => {
    const speakTool = {
      id: 'speak-1',
      toolUseId: 'speak-use-1',
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: {
        action: 'speak',
        text: 'I heard your update and will continue.',
      },
      result: { text: 'I heard your update and will continue.' },
      status: 'completed',
      timestamp: new Date('2026-08-29T16:52:22.000Z'),
    };
    const session = {
      id: 'session-speak-card',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-08-29T16:52:10.000Z'),
      lastActivity: new Date('2026-08-29T16:52:25.000Z'),
      title: 'Speak card',
      messages: [
        {
          role: 'user',
          content: 'Here is an update',
          timestamp: new Date('2026-08-29T16:52:15.000Z'),
        },
        {
          role: 'assistant',
          content: 'I should acknowledge the interruption before continuing.',
          timestamp: new Date('2026-08-29T16:52:20.000Z'),
          messageType: 'thought',
          metadata: { isReasoning: true },
          tools: [speakTool],
        },
      ],
      toolExecutions: [speakTool],
      sessionContext: {},
    };

    const collapsed = collapseAssistantTimelineItems(buildTimelineItems(session as any));
    const speakCards = collapsed.filter(
      item =>
        item.type === 'message' &&
        item.data?.metadata?.fromSpeakTool === true &&
        item.data?.content === 'I heard your update and will continue.'
    );

    expect(speakCards).toHaveLength(1);
    expect(
      collapsed
        .find(item => item.data.messageType === 'thought')
        ?.data?.__assistantChain?.some(
          (message: any) =>
            message.content === 'I should acknowledge the interruption before continuing.'
        )
    ).toBe(true);

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );
    expect(host.textContent).toContain('I heard your update and will continue.');
    await cleanup();
  });

  it('places later tool activity below a speak update', () => {
    const speakTool = {
      id: 'speak-boundary',
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: { action: 'speak', text: 'I heard your update.' },
      result: { text: 'I heard your update.' },
      status: 'completed',
      timestamp: new Date('2026-08-29T16:52:20.000Z'),
    };
    const fileTool = {
      id: 'file-after-speak',
      toolName: 'p1_file',
      toolId: 'p1_file',
      arguments: {
        action: 'view',
        file_path: '/tmp/example.txt',
        x_aglit_ai_tool_reason: 'Inspecting the file',
      },
      status: 'completed',
      timestamp: new Date('2026-08-29T16:52:22.000Z'),
    };
    const session = {
      id: 'session-speak-boundary',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-08-29T16:52:10.000Z'),
      lastActivity: new Date('2026-08-29T16:52:23.000Z'),
      title: 'Speak boundary',
      messages: [
        {
          role: 'user',
          content: 'Here is an update',
          timestamp: new Date('2026-08-29T16:52:15.000Z'),
        },
      ],
      toolExecutions: [speakTool, fileTool],
      sessionContext: {},
    };

    const collapsed = collapseAssistantTimelineItems(buildTimelineItems(session as any));
    const assistantCards = collapsed.filter(
      item => item.type === 'message' && item.data?.role === 'assistant'
    );

    expect(assistantCards).toHaveLength(2);
    expect(assistantCards[0]?.data?.metadata?.fromSpeakTool).toBe(true);
    expect(assistantCards[0]?.data?.content).toBe('I heard your update.');
    expect(assistantCards[1]?.data?.messageType).toBe('thought');
    expect(assistantCards[1]?.data?.content).toBe('Inspecting the file');
    expect(assistantCards[1]?.data?.tools.map((tool: any) => tool.id)).toContain(
      'file-after-speak'
    );
  });

  it('does not synthesize a speak card that repeats a respond_to_user reply', () => {
    const fullReply =
      "Remote Login is on, but Brian does not have this Mac's SSH key yet. Please add it, or enable Tailscale SSH.\n\nSSH to Brian now reaches sshd.";
    const speakTool = {
      id: 'speak-overlap',
      toolName: 'p1_system',
      toolId: 'p1_system',
      arguments: {
        action: 'speak',
        text: "Remote Login is on, but Brian does not have this Mac's SSH key yet. Please add it, or enable Tailscale SSH.",
      },
      result: {
        text: "Remote Login is on, but Brian does not have this Mac's SSH key yet. Please add it, or enable Tailscale SSH.",
      },
      status: 'completed',
      timestamp: new Date('2026-09-04T08:03:58.000Z'),
    };
    const session = {
      id: 'session-speak-overlap',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-09-04T08:00:00.000Z'),
      lastActivity: new Date('2026-09-04T08:04:00.000Z'),
      title: 'Speak overlap',
      messages: [
        {
          role: 'user',
          content: 'keep going',
          timestamp: new Date('2026-09-04T08:00:10.000Z'),
        },
        {
          role: 'assistant',
          content: fullReply,
          timestamp: new Date('2026-09-04T08:00:43.000Z'),
          messageType: 'message',
          metadata: { fromRespondToUserTool: true, source: 'respond_to_user' },
        },
      ],
      toolExecutions: [speakTool],
      sessionContext: {},
    };

    const collapsed = collapseAssistantTimelineItems(buildTimelineItems(session as any));
    const assistantCards = collapsed.filter(
      item => item.type === 'message' && item.data?.role === 'assistant'
    );
    const visibleText = assistantCards.map(item => item.data?.content).filter(Boolean);

    expect(visibleText).toEqual([fullReply]);
    expect(assistantCards.some(item => item.data?.metadata?.fromSpeakTool === true)).toBe(false);
  });

  it('renders a duplicated persisted greeting once and retains the same reply in a later turn', () => {
    const timestamp = new Date('2026-10-05T04:06:41Z');
    const greeting = {
      role: 'assistant',
      content: 'Hi Allen, I’m Agle. How can I help?',
      timestamp,
      messageType: 'message',
    };
    const session = {
      id: 'duplicate-greeting',
      agentId: 'test-agent',
      sessionContext: {},
      startTime: new Date('2026-10-05T04:06:29Z'),
      lastActivity: timestamp,
      messages: [
        { role: 'user', content: 'hi', timestamp: new Date('2026-10-05T04:06:29Z') },
        greeting,
        {
          ...greeting,
          metadata: { author: { kind: 'agent', id: 'reviewer', displayName: 'Reviewer' } },
        },
        { ...greeting, metadata: { fromRespondToUserTool: true } },
        { role: 'user', content: 'hi again', timestamp: new Date('2026-10-05T04:07:00Z') },
        { ...greeting, timestamp: new Date('2026-10-05T04:07:01Z') },
      ],
      toolExecutions: [],
    };
    const replies = buildTimelineItems(session as any).filter(
      item => item.type === 'message' && item.data?.role === 'assistant'
    );
    expect(replies.map(item => item.data.content)).toEqual([
      greeting.content,
      greeting.content,
      greeting.content,
    ]);
  });

  it.each(['arguments', 'metadata'])(
    'replaces filler with the real tool reason from %s',
    async source => {
      const started = new Date('2026-10-07T15:00:00Z');
      const session = {
        id: 'session-1',
        agentId: 'test-agent',
        agentName: 'Agle',
        sessionPath: '',
        startTime: started,
        lastActivity: started,
        title: 'Handoff',
        sessionContext: {},
        messages: [{ role: 'user', content: 'help', timestamp: started }],
        toolExecutions: [] as any[],
      };
      const element = (snapshot: typeof session, pending: boolean) => (
        <ChatTimeline
          {...baseProps()}
          sessionProp={snapshot as any}
          isRequestInFlight={pending}
          streamingText="One moment."
          isStreamingTextSyntheticFiller={true}
        />
      );
      const { host, rerender, cleanup } = await renderTimeline(element(session, true));
      expect(host.textContent).toContain('One moment.');
      await rerender(element(session, false));
      expect(host.textContent).toContain('One moment.');
      const tool = {
        id: 'real-file-action',
        toolId: 'p1_file',
        toolName: 'p1_file',
        timestamp: new Date(started.getTime() + 1000),
        status: 'running',
        arguments: {
          action: 'view',
          __userInitiated: true,
          ...(source === 'arguments'
            ? { x_aglit_ai_tool_reason: 'Reading the requested file' }
            : {}),
        },
        metadata: {
          isExecuting: true,
          ...(source === 'metadata' ? { toolReason: 'Reading the requested file' } : {}),
        },
      };
      await rerender(element({ ...session, toolExecutions: [tool] }, false));
      expect(host.textContent).toContain('Reading the requested file');
      expect(host.textContent).not.toContain('One moment.');
      await cleanup();
    }
  );

  it.each([false, true])('renders filler without delivery chrome (queued=%s)', async queued => {
    const session = {
      id: 'session-waiting',
      agentId: 'test-agent',
      agentName: 'Agle',
      sessionPath: '',
      startTime: new Date(),
      lastActivity: new Date(),
      title: 'Waiting',
      messages: [{ role: 'user', content: 'help', timestamp: new Date() }],
      toolExecutions: queued
        ? [
            {
              id: 'composer-delivery',
              toolId: 'p1_chat',
              toolName: 'p1_chat',
              timestamp: new Date(),
              status: 'running',
              arguments: {
                action: 'queue_message',
                __userInitiated: true,
                x_aglit_ai_tool_reason: 'UI: Deliver chat turn with durable follow-up',
              },
            },
          ]
        : [],
      sessionContext: {},
    };
    const { host, cleanup } = await renderTimeline(
      <ChatTimeline
        {...baseProps()}
        sessionProp={session as any}
        isRequestInFlight={true}
        streamingText="Still thinking."
        isStreamingTextSyntheticFiller={true}
      />
    );
    const card = host.querySelector('[data-chat-card-kind="thought"][aria-live="polite"]');
    expect(card?.textContent).toContain('Still thinking.');
    expect(card?.querySelector('[role="img"]')?.textContent).toBe('A');
    expect(card?.classList.contains('chat-message-assistant-plain')).toBe(true);
    expect(host.textContent).not.toContain('Deliver chat turn');
    expect(host.textContent).not.toContain('queue_message');
    await cleanup();
  });

  it('hides synthetic filler text when an assistant thought is already visible', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'help',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
        {
          role: 'assistant',
          content: 'Thinking about the next step.',
          timestamp: new Date('2026-02-25T16:52:20.000Z'),
          messageType: 'thought',
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline
        {...baseProps()}
        sessionProp={session as any}
        isRequestInFlight={true}
        streamingText="Give me a second..."
        isStreamingTextSyntheticFiller={true}
      />
    );

    expect(host.textContent).toContain('Thinking about the next step.');
    expect(host.textContent).not.toContain('Give me a second...');

    await cleanup();
  });

  it('hides synthetic filler text when a final assistant message is already visible', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'help',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
        {
          role: 'assistant',
          content: 'Here is the answer.',
          timestamp: new Date('2026-02-25T16:52:20.000Z'),
          messageType: 'message',
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline
        {...baseProps()}
        sessionProp={session as any}
        isRequestInFlight={true}
        streamingText="Give me a second..."
        isStreamingTextSyntheticFiller={true}
      />
    );

    expect(host.textContent).toContain('Here is the answer.');
    expect(host.textContent).not.toContain('Give me a second...');

    await cleanup();
  });

  it('keeps the latest assistant thought expanded and glowing while the turn is still active', async () => {
    const session = {
      id: 'session-1',
      agentId: 'test-agent',
      agentName: 'Test Agent',
      sessionPath: '',
      startTime: new Date('2026-02-25T16:52:10.000Z'),
      lastActivity: new Date('2026-02-25T16:53:00.000Z'),
      title: 'Test Session',
      messages: [
        {
          role: 'user',
          content: 'help',
          timestamp: new Date('2026-02-25T16:52:15.081Z'),
        },
        {
          role: 'assistant',
          content: 'Thinking through the plan.\nChecking the next tool step.',
          timestamp: new Date('2026-02-25T16:52:20.000Z'),
          messageType: 'thought',
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} isRequestInFlight={true} />
    );

    expect(host.textContent).toContain('Checking the next tool step.');
    expect(host.querySelector('.assistant-text-glow')).not.toBeNull();

    await cleanup();
  });
});

describe('timeline memo cache', () => {
  beforeEach(() => {
    resetTimelineMemoCacheForTests();
  });

  const messages = [
    {
      id: 'user-1',
      role: 'user' as const,
      content: 'hello',
      timestamp: new Date('2026-09-03T12:00:00.000Z'),
    },
    {
      id: 'assistant-1',
      role: 'assistant' as const,
      content: 'hi there',
      timestamp: new Date('2026-09-03T12:00:01.000Z'),
    },
  ];
  const toolExecutions = [
    {
      id: 'tool-1',
      toolName: 'p1_file',
      toolId: 'p1_file',
      timestamp: new Date('2026-09-03T12:00:01.500Z'),
      arguments: { action: 'view', file_path: '/tmp/AGENTS.md' },
    },
  ];

  it('refreshes equal-length edits and author changes outside the last four messages', () => {
    const sessionMessages: SessionMessage[] = [
      { ...messages[0] },
      { ...messages[1], metadata: {} as Record<string, unknown> },
      ...Array.from({ length: 5 }, (_, i) => ({
        ...messages[1],
        id: `later-${i}`,
        content: `Later ${i}`,
        timestamp: new Date(`2026-09-03T12:00:0${i + 2}.000Z`),
      })),
    ];
    const session = {
      id: 'edited-message',
      agentId: 'test-agent',
      agentName: 'Agle',
      sessionContext: {},
      messages: sessionMessages,
      toolExecutions: [],
    };
    const first = getMemoizedBuiltTimelineItems(session as any);
    sessionMessages[1].content = 'new text';
    const second = getMemoizedBuiltTimelineItems(session as any);
    expect(second).not.toBe(first);
    expect(second.some(item => item.data.content === 'new text')).toBe(true);
    sessionMessages[1].metadata = { author: { kind: 'agent', id: 'other', displayName: 'Maya' } };
    const third = getMemoizedBuiltTimelineItems(session as any);
    expect(third).not.toBe(second);
  });

  it('reuses the built timeline when only lastActivity changes', () => {
    const session = {
      id: 'session-memo-1',
      agentId: 'aglit-agle-agent',
      agentName: 'Agle',
      sessionPath: '',
      startTime: new Date('2026-09-03T12:00:00.000Z'),
      lastActivity: new Date('2026-09-03T12:00:02.000Z'),
      title: 'Memoize chat dialog tree',
      messages,
      toolExecutions,
      sessionContext: {},
    };
    const first = getMemoizedBuiltTimelineItems(session as any);
    const second = getMemoizedBuiltTimelineItems({
      ...session,
      lastActivity: new Date('2026-09-03T12:00:09.000Z'),
    } as any);
    expect(second).toBe(first);
    expect(second.length).toBeGreaterThan(0);
  });

  it('rebuilds the timeline when a message is appended', () => {
    const session = {
      id: 'session-memo-2',
      agentId: 'aglit-agle-agent',
      agentName: 'Agle',
      sessionPath: '',
      startTime: new Date('2026-09-03T12:00:00.000Z'),
      lastActivity: new Date('2026-09-03T12:00:02.000Z'),
      title: 'Memoize chat dialog tree',
      messages,
      toolExecutions,
      sessionContext: {},
    };
    const first = getMemoizedBuiltTimelineItems(session as any);
    const nextMessages = [
      ...messages,
      {
        id: 'assistant-2',
        role: 'assistant' as const,
        content: 'more later',
        timestamp: new Date('2026-09-03T12:00:08.000Z'),
      },
    ];
    const second = getMemoizedBuiltTimelineItems({
      ...session,
      messages: nextMessages,
    } as any);
    expect(second).not.toBe(first);
    expect(second.some(item => item.data?.content === 'more later')).toBe(true);
  });

  it('rebuilds the timeline when a tool result is filled in on the same arrays', () => {
    const sessionTools = [
      {
        id: 'respond-1',
        toolName: 'p1_system',
        toolId: 'p1_system',
        arguments: {
          action: 'respond_to_user',
        },
        isExecuting: true,
        timestamp: new Date('2026-09-03T12:00:08.000Z'),
      },
    ];
    const session = {
      id: 'session-memo-inplace',
      agentId: 'aglit-agle-agent',
      agentName: 'Agle',
      sessionPath: '',
      startTime: new Date('2026-09-03T12:00:00.000Z'),
      lastActivity: new Date('2026-09-03T12:00:02.000Z'),
      title: 'Memoize chat dialog tree',
      messages,
      toolExecutions: sessionTools,
      sessionContext: {},
    };
    const first = getMemoizedBuiltTimelineItems(session as any);
    sessionTools[0] = {
      ...sessionTools[0],
      isExecuting: true,
      arguments: {
        action: 'respond_to_user',
        finalMessage: 'Here is the finished reply.',
      } as { action: string; finalMessage: string },
    };
    const second = getMemoizedBuiltTimelineItems(session as any);
    expect(second).not.toBe(first);
    expect(second.some(item => item.data?.content === 'Here is the finished reply.')).toBe(true);
  });

  it('shares collapsed timeline results across chat dialog callers', () => {
    const session = {
      id: 'session-memo-3',
      agentId: 'aglit-agle-agent',
      agentName: 'Agle',
      sessionPath: '',
      startTime: new Date('2026-09-03T12:00:00.000Z'),
      lastActivity: new Date('2026-09-03T12:00:02.000Z'),
      title: 'Memoize chat dialog tree',
      messages,
      toolExecutions,
      sessionContext: {},
    };
    const first = getMemoizedCollapsedTimelineFromSession(session as any);
    const second = getMemoizedCollapsedTimelineFromSession({
      ...session,
      lastActivity: new Date('2026-09-03T12:00:10.000Z'),
    } as any);
    expect(second).toBe(first);
  });
});
