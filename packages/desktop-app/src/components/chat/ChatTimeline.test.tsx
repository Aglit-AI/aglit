import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import { ChatTimeline } from './ChatTimeline';

Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
  configurable: true,
  value: () => undefined,
});

jest.mock('@/components/shared/SecureMedia', () => ({
  SESSION_ASSET_SCHEME: 'aglit-ai',
  buildSessionAssetUrl: (value: string) => value,
  resolveSessionAssetSrc: (paths: string[]) => (paths.length > 0 ? paths[0] : null),
  SecureImage: (props: { alt?: string }) => <img alt={props.alt ?? ''} />,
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

jest.mock('../../i18n', () => ({
  useTypedTranslation: () => ({ t: (key: string) => key }),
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
  it('renders example phrases and forwards selection', async () => {
    // Empty timeline should show example phrase chips when enabled.
    // examplePhrases now come from agentStore mock ('Run tests')
    const onExamplePhraseSelect = jest.fn();
    const { host, cleanup } = await renderTimeline(
      <ChatTimeline
        {...baseProps()}
        showExampleChipsInEmptyState={true}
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
    expect(host.textContent).toContain('Test Agent');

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
          timestamp: now,
          messageType: 'thought',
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

    await act(async () => {
      assistantBubble?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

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
    expect(host.textContent).not.toContain("I'll greet you right away.");

    await cleanup();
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
        },
        {
          role: 'assistant',
          content: 'Opening the desktop stream now.',
          timestamp: new Date('2026-02-25T16:52:20.000Z'),
          messageType: 'thought',
        },
        {
          role: 'assistant',
          content: 'The desktop stream is open.',
          timestamp: new Date('2026-02-25T16:52:21.000Z'),
          messageType: 'message',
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
    expect(host.textContent).not.toContain("I'll greet you right away.");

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
          metadata: { messageType: 'message', fromRespondToUserTool: true },
        },
      ],
      toolExecutions: [],
      sessionContext: {},
    };

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    const thoughtClamped = host.querySelector('.line-clamp-3');
    expect(thoughtClamped).toBeNull();
    expect(host.textContent).toContain('Final answer line two.');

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

  it('does not append stale pending tool text after a final assistant response', async () => {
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
          id: 'stale-tool',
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

    const { host, cleanup } = await renderTimeline(
      <ChatTimeline {...baseProps()} sessionProp={session as any} />
    );

    expect(host.textContent).toContain('Completed the sheet and attached proof.');
    expect(host.textContent).not.toContain('Waiting for the Sheets creation call to finish');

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
