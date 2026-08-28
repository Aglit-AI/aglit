import { useLayoutEffect } from 'react';

import { fireEvent, render } from '@testing-library/react';

import { useRemoteNewChatLaunchStore } from '../../../stores/remoteNewChatLaunchStore';
import type { MiniChatDescriptor } from '../../../stores/webChatDockStore';
import { WebChatDock } from './WebChatDock';

let mockDialogMountCount = 0;
let mockDialogUnmountCount = 0;
let mockAutoLaunchCount = 0;
const mockGetChat = jest.fn().mockResolvedValue({ success: false });
let mockConversation: Record<string, unknown> | undefined;
let mockCachedConversation: Record<string, unknown> | undefined = { messages: [{}] };
let mockStoredAgentName = 'Agent';

jest.mock('../dialog/ChatDialog', () => ({
  ChatDialog: (props: {
    autoLaunch?: boolean;
    initialMessage?: string;
    layout?: string;
    onAutoLaunchComplete?: () => void;
    suppressPublicStreamPane?: boolean;
    windowed?: boolean;
    preserveLiveStreamOnPresentationChange?: boolean;
  }) => {
    useLayoutEffect(() => {
      mockDialogMountCount += 1;
      if (props.autoLaunch) {
        mockAutoLaunchCount += 1;
        props.onAutoLaunchComplete?.();
      }
      return () => {
        mockDialogUnmountCount += 1;
      };
    }, []);
    return (
      <div
        data-testid="chat-dialog-probe"
        data-layout={props.layout}
        data-stream-pane-suppressed={String(props.suppressPublicStreamPane)}
        data-windowed={String(props.windowed)}
        data-preserve-stream={String(props.preserveLiveStreamOnPresentationChange)}
      >
        <video data-testid="stream-video-probe" />
      </div>
    );
  },
}));

jest.mock('./MiniChatSettingsPopover', () => ({
  MiniChatSettingsPopover: () => null,
}));

jest.mock('../../../hooks/usePersistedTaskTitle', () => ({
  usePersistedTaskTitle: () => ({ data: '' }),
}));

jest.mock('../../../api/runtime-api', () => ({
  getRuntimeAPI: () => ({
    getChat: mockGetChat,
  }),
}));

jest.mock('../../../stores/agentStore', () => ({
  useAgentStore: (selector: (state: unknown) => unknown) =>
    selector({ agents: [{ id: 'agent-1', name: mockStoredAgentName }] }),
}));

jest.mock('../../../stores/sessionConversationStore', () => ({
  useSessionConversationStore: Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({ conversations: mockConversation ? { 'session-1': mockConversation } : {} }),
    {
      getState: () => ({
        getConversation: () => mockCachedConversation,
        updateConversation: jest.fn(),
        markConversationHydrated: jest.fn(),
      }),
    }
  ),
}));

jest.mock('../../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: (selector: (state: unknown) => unknown) =>
    selector({ activeSessions: {} }),
}));

const mockUpdateChat = jest.fn();
jest.mock('../../../stores/webChatDockStore', () => ({
  MIN_FLOATING_CHAT_VIEWPORT_WIDTH: 900,
  resolveMiniChatTitle: () => ({ title: '', hasExplicitTitle: false }),
  useWebChatDockStore: (selector: (state: unknown) => unknown) =>
    selector({ updateChat: mockUpdateChat }),
}));

const chat: MiniChatDescriptor = {
  sessionId: 'session-1',
  agentId: 'agent-1',
  title: 'Persistent stream chat',
  hasExplicitTitle: true,
  participants: [{ id: 'agent-1', name: 'Agent' }],
  workspaceId: 'workspace-1',
  deviceId: 'device-1',
};

describe('WebChatDock presentation handoff', () => {
  beforeEach(() => {
    mockDialogMountCount = 0;
    mockDialogUnmountCount = 0;
    mockAutoLaunchCount = 0;
    mockUpdateChat.mockReset();
    mockGetChat.mockClear();
    mockConversation = undefined;
    mockCachedConversation = { messages: [{}] };
    mockStoredAgentName = 'Agent';
    window.sessionStorage.clear();
    useRemoteNewChatLaunchStore.setState({ pendingBySessionId: {} });
  });

  it('hydrates an optimistic conversation when its agent name is missing', () => {
    render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(mockGetChat).toHaveBeenCalledWith(
      'session-1',
      'agent-1',
      expect.objectContaining({ includeMessages: true }),
      'workspace-1'
    );
  });

  it('preserves the known agent participant while reconciling missing backend agent metadata', () => {
    mockConversation = {
      agentId: 'agent-1',
      agentName: '',
      messages: [{}],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    mockCachedConversation = mockConversation;

    render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(mockUpdateChat).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        participants: expect.arrayContaining([
          expect.objectContaining({ id: 'agent-1', name: 'Agent' }),
        ]),
      })
    );
  });

  it('replaces a generic participant label with the configured agent name', () => {
    mockStoredAgentName = 'Milly';
    mockConversation = {
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{}],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    mockCachedConversation = mockConversation;

    render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(mockUpdateChat).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        participants: expect.arrayContaining([
          expect.objectContaining({ id: 'agent-1', name: 'Milly' }),
        ]),
      })
    );
  });

  it('keeps the selected employee identity ahead of stale hydrated metadata', () => {
    mockStoredAgentName = 'Agle';
    mockConversation = {
      agentId: 'agent-1',
      agentName: 'Agle',
      messages: [{}],
      sessionContext: {},
      title: '',
    };
    mockCachedConversation = mockConversation;
    const millyChat: MiniChatDescriptor = {
      ...chat,
      title: '',
      hasExplicitTitle: false,
      participants: [{ id: 'agent-1', name: 'Milly' }],
    };

    const { getByLabelText, getByText } = render(
      <WebChatDock chats={[millyChat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );

    expect(getByText('Milly')).toBeTruthy();
    expect(getByLabelText('Chat participants').textContent).toBe('MI');
    expect(mockUpdateChat).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        participants: expect.arrayContaining([
          expect.objectContaining({ id: 'agent-1', name: 'Milly' }),
        ]),
      })
    );
  });

  it('keeps dock chats compact and delegates expansion to routed navigation', () => {
    const onExpand = jest.fn();
    const { getByTestId, getByRole } = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={onExpand} />
    );
    const dialog = getByTestId('chat-dialog-probe');

    expect(dialog.getAttribute('data-layout')).toBe('desktop');
    expect(dialog.getAttribute('data-stream-pane-suppressed')).toBe('true');
    expect(dialog.getAttribute('data-windowed')).toBe('true');
    expect(dialog.getAttribute('data-preserve-stream')).toBe('undefined');

    fireEvent.click(getByRole('button', { name: 'Expand Persistent stream chat' }));
    expect(onExpand).toHaveBeenCalledWith(chat);
  });

  it('does not retain a full dialog for a header-only minimized chat', () => {
    const { queryByTestId, rerender } = render(
      <WebChatDock
        chats={[{ ...chat, minimized: true }]}
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );

    expect(queryByTestId('chat-dialog-probe')).toBeNull();
    expect(mockDialogMountCount).toBe(0);

    rerender(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(queryByTestId('chat-dialog-probe')).not.toBeNull();
    expect(mockDialogMountCount).toBe(1);
  });

  it('atomically consumes a launch and does not replay it after restore or expansion', () => {
    useRemoteNewChatLaunchStore.getState().setPendingLaunch({
      sessionId: chat.sessionId,
      agentId: chat.agentId,
      workspaceId: chat.workspaceId ?? null,
      message: 'send this once',
      attachments: null,
      clientMessageId: `remote-new-chat-${chat.sessionId}`,
      dispatchState: 'retryable',
      createdAt: Date.now(),
    });

    const { getByRole, rerender } = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );

    expect(mockAutoLaunchCount).toBe(1);
    expect(useRemoteNewChatLaunchStore.getState().peekLaunch(chat.sessionId)).toBeNull();
    expect(
      window.sessionStorage.getItem(`aglit:remote-new-chat-launch:${chat.sessionId}`)
    ).toBeNull();

    rerender(
      <WebChatDock
        chats={[{ ...chat, minimized: true }]}
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    rerender(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(mockAutoLaunchCount).toBe(1);

    fireEvent.click(getByRole('button', { name: 'Expand Persistent stream chat' }));
    expect(mockAutoLaunchCount).toBe(1);
    expect(useRemoteNewChatLaunchStore.getState().peekLaunch(chat.sessionId)).toBeNull();
    expect(
      window.sessionStorage.getItem(`aglit:remote-new-chat-launch:${chat.sessionId}`)
    ).toBeNull();
  });

  it('keeps independently visible mini chats mounted for simultaneous clients', () => {
    const secondChat: MiniChatDescriptor = {
      ...chat,
      sessionId: 'session-2',
      title: 'Second visible chat',
    };
    const { getAllByTestId } = render(
      <WebChatDock chats={[chat, secondChat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );

    expect(getAllByTestId('chat-dialog-probe')).toHaveLength(2);
    expect(mockDialogMountCount).toBe(2);
  });

  it('reveals a newly appended chat at the right edge of the dock', () => {
    const { getByRole, rerender } = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    const dock = getByRole('region', { name: 'Open chats' });
    const scrollTo = jest.fn();
    Object.defineProperty(dock, 'scrollWidth', { configurable: true, value: 760 });
    Object.defineProperty(dock, 'scrollTo', { configurable: true, value: scrollTo });

    rerender(
      <WebChatDock
        chats={[chat, { ...chat, sessionId: 'session-2', title: 'New empty chat' }]}
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );

    expect(scrollTo).toHaveBeenCalledWith({ left: 760, behavior: 'smooth' });
  });

  it('does not scroll the dock when chats are only updated or removed', () => {
    const secondChat: MiniChatDescriptor = {
      ...chat,
      sessionId: 'session-2',
      title: 'Second visible chat',
    };
    const { getByRole, rerender } = render(
      <WebChatDock chats={[chat, secondChat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    const dock = getByRole('region', { name: 'Open chats' });
    const scrollTo = jest.fn();
    Object.defineProperty(dock, 'scrollTo', { configurable: true, value: scrollTo });

    rerender(
      <WebChatDock
        chats={[chat, { ...secondChat, title: 'Updated title' }]}
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    rerender(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(scrollTo).not.toHaveBeenCalled();
  });
});
