import { type ReactNode, useLayoutEffect } from 'react';

import { act, fireEvent, render, waitFor } from '@testing-library/react';

import { useRemoteNewChatLaunchStore } from '../../../stores/remoteNewChatLaunchStore';
import type { MiniChatDescriptor } from '../../../stores/webChatDockStore';
import { WebChatDock } from './WebChatDock';
import { selectMiniChatDesktop } from './miniChatNavigation';

jest.mock('./miniChatNavigation', () => ({ selectMiniChatDesktop: jest.fn() }));

let mockViewedUpdate: { viewed: boolean; canClose: boolean; closed: boolean } | undefined;
let mockDialogMountCount = 0;
let mockDialogUnmountCount = 0;
let mockAutoLaunchCount = 0;
const mockGetChat = jest.fn().mockResolvedValue({ success: false });
let mockConversation: Record<string, unknown> | undefined;
let mockCachedConversation: Record<string, unknown> | undefined = { messages: [{}] };
let mockStoredAgentName = 'Agent';
let mockActiveSessions: Record<string, Record<string, unknown>> = {};
let mockSessionRunActive = false;
const mockUpdateConversation = jest.fn();
const mockMarkConversationHydrated = jest.fn();
let mockChatParticipants: Array<{
  agentId: string;
  deviceId: string;
  sessionId: string;
  displayName: string;
  desktopLabel: string;
  thumbnailUri?: string;
  isActive?: boolean;
}> = [];
const mockSelectParticipant = jest.fn();
jest.mock('../live-stream/useAssignedStreamDevices', () => ({
  useAssignedStreamDevices: () => ({
    participants: mockChatParticipants,
    selectedParticipant: mockChatParticipants[0] ?? null,
    selectParticipant: mockSelectParticipant,
  }),
}));
jest.mock('../live-stream/CollapsedStreamPreview', () => ({
  CollapsedStreamPreview: (props: {
    displayName?: string | null;
    deviceId?: string | null;
    onExpand?: () => void;
  }) => (
    <button
      type="button"
      data-testid="mini-chat-desktop-thumbnail"
      data-device-id={props.deviceId}
      onClick={() => props.onExpand?.()}
    >
      {props.displayName}
    </button>
  ),
}));

jest.mock('../dialog/ChatDialog', () => ({
  ChatDialog: (props: {
    autoLaunch?: boolean;
    initialMessage?: string;
    layout?: string;
    onAutoLaunchComplete?: () => void;
    suppressPublicStreamPane?: boolean;
    additionalStreamPreview?: ReactNode;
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
        data-has-desktop-thumbnails={String(Boolean(props.additionalStreamPreview))}
        data-windowed={String(props.windowed)}
        data-preserve-stream={String(props.preserveLiveStreamOnPresentationChange)}
      >
        {props.additionalStreamPreview}
        <video data-testid="stream-video-probe" />
      </div>
    );
  },
}));

jest.mock('./MiniChatSettingsPopover', () => ({
  MiniChatSettingsPopover: () => null,
}));

jest.mock('../../../hooks/useChatViewedUpdate', () => ({
  useChatViewedUpdate: () => mockViewedUpdate,
}));

jest.mock('../../../hooks/usePersistedTaskTitle', () => ({
  usePersistedTaskTitle: () => ({ data: '' }),
  usePersistedTaskMetadata: () => ({ data: undefined }),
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
      selector({
        conversations: mockConversation
          ? {
              'session-1': mockConversation,
              'session-2': { ...mockConversation, id: 'session-2' },
              'session-3': { ...mockConversation, id: 'session-3' },
            }
          : {},
      }),
    {
      getState: () => ({
        getConversation: () => mockCachedConversation,
        updateConversation: mockUpdateConversation,
        markConversationHydrated: mockMarkConversationHydrated,
      }),
    }
  ),
}));

jest.mock('../../../stores/sessionStreamingStore', () => ({
  deriveSessionActivityState: () => ({ isRunActive: mockSessionRunActive }),
  useSessionStreamingStore: (selector: (state: unknown) => unknown) =>
    selector({ activeSessions: mockActiveSessions, isActive: () => false }),
}));

const mockUpdateChat = jest.fn();
let mockAccountScopeKey = 'email:allen@aglit.ai';
jest.mock('../../../stores/webChatDockStore', () => ({
  resolveMiniChatTitle: () => ({ title: '', hasExplicitTitle: false }),
  useWebChatDockStore: (selector: (state: unknown) => unknown) =>
    selector({ updateChat: mockUpdateChat, accountScopeKey: mockAccountScopeKey }),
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
    mockViewedUpdate = { viewed: true, canClose: true, closed: false };
    mockDialogMountCount = 0;
    mockDialogUnmountCount = 0;
    mockAutoLaunchCount = 0;
    mockUpdateChat.mockReset();
    mockGetChat.mockClear();
    mockUpdateConversation.mockReset();
    mockMarkConversationHydrated.mockReset();
    mockConversation = undefined;
    mockCachedConversation = { messages: [{}] };
    mockStoredAgentName = 'Agent';
    mockActiveSessions = {};
    mockSessionRunActive = false;
    mockChatParticipants = [];
    mockSelectParticipant.mockReset();
    window.sessionStorage.clear();
    mockAccountScopeKey = 'email:allen@aglit.ai';
    useRemoteNewChatLaunchStore.setState({ pendingBySessionId: {} });
  });

  it('selects the employee desktop without expanding the mini chat', () => {
    mockConversation = { messages: [{}] };
    mockChatParticipants = [
      {
        agentId: 'agent-1',
        deviceId: 'device-1',
        sessionId: 'session-1',
        displayName: 'Milly',
        desktopLabel: 'Milly’s computer',
        thumbnailUri: '/thumb-milly.png',
      },
      {
        agentId: 'agent-2',
        deviceId: 'device-2',
        sessionId: 'session-2',
        displayName: 'Brian',
        desktopLabel: 'Brian’s computer',
        thumbnailUri: '/thumb-brian.png',
      },
    ];
    const onExpand = jest.fn();
    const { getByTestId, getAllByTestId } = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={onExpand} />
    );
    expect(getByTestId('chat-dialog-probe').getAttribute('data-has-desktop-thumbnails')).toBe(
      'true'
    );
    const thumbs = getAllByTestId('mini-chat-desktop-thumbnail');
    expect(thumbs).toHaveLength(2);
    fireEvent.click(thumbs[1]);
    expect(mockSelectParticipant).toHaveBeenCalledWith('device-2');
    expect(onExpand).not.toHaveBeenCalled();
    expect(selectMiniChatDesktop).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceId: 'device-2',
        agentId: 'agent-2',
        workspaceId: chat.workspaceId,
      })
    );
  });

  it.each([undefined, { viewed: false, canClose: false, closed: false }])(
    'keeps the X usable when receipt state is %p',
    state => {
      mockViewedUpdate = state;
      const onClose = jest.fn();
      const { getByRole } = render(
        <WebChatDock chats={[chat]} onClose={onClose} onExpand={jest.fn()} />
      );
      const button = getByRole('button', { name: 'Close Persistent stream chat' });
      expect(button).not.toBeDisabled();
      fireEvent.click(button);
      expect(onClose).toHaveBeenCalledWith(expect.objectContaining({ sessionId: chat.sessionId }));
    }
  );

  it('hydrates an optimistic conversation when its agent name is missing', () => {
    render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(mockGetChat).toHaveBeenCalledWith(
      'session-1',
      'agent-1',
      expect.objectContaining({ includeMessages: true }),
      'workspace-1',
      'device-1'
    );
  });

  it('persists manager and employee circles from the authenticated participant inventory', () => {
    mockChatParticipants = [
      {
        agentId: 'agent-1',
        deviceId: 'device-1',
        sessionId: 'session-1',
        displayName: 'Mike',
        desktopLabel: 'Mike’s computer',
      },
      {
        agentId: 'employee-1',
        deviceId: 'device-2',
        sessionId: 'session-2',
        displayName: 'Agle',
        desktopLabel: 'Agle’s computer',
      },
    ];
    render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);
    expect(mockUpdateChat).toHaveBeenCalledWith('session-1', {
      participants: [
        { id: 'agent-1', name: 'Mike', imageUrl: null },
        { id: 'employee-1', name: 'Agle', imageUrl: null },
      ],
    });
  });

  it('revalidates a populated session cache against the authoritative runtime', async () => {
    const hydrated = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'fresh-message' }],
    };
    mockCachedConversation = {
      agentName: 'Agent',
      messages: [{ id: 'stale-message' }],
    };
    mockGetChat.mockResolvedValueOnce({ success: true, conversation: hydrated });

    render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    await waitFor(() => {
      expect(mockGetChat).toHaveBeenCalledWith(
        'session-1',
        'agent-1',
        expect.objectContaining({ includeMessages: true }),
        'workspace-1',
        'device-1'
      );
      expect(mockUpdateConversation).toHaveBeenCalledWith('session-1', hydrated);
      expect(mockMarkConversationHydrated).toHaveBeenCalledWith('session-1');
    });
  });

  it('renders a bounded cached transcript immediately while revalidation is pending', () => {
    mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    mockGetChat.mockReturnValueOnce(new Promise(() => undefined));

    const { getByTestId } = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );

    expect(getByTestId('chat-dialog-probe')).toBeTruthy();
  });

  it('keeps a newly launched chat mounted after the launch payload is consumed', () => {
    mockConversation = undefined;
    mockCachedConversation = { messages: [] };
    mockGetChat.mockReturnValueOnce(new Promise(() => undefined));
    useRemoteNewChatLaunchStore.getState().setPendingLaunch({
      sessionId: 'session-1',
      agentId: 'agent-1',
      workspaceId: 'workspace-1',
      message: 'Start this chat',
      clientMessageId: 'client-message-1',
      dispatchState: 'retryable',
      createdAt: Date.now(),
    });

    const { getByTestId } = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );

    expect(mockAutoLaunchCount).toBe(1);
    expect(useRemoteNewChatLaunchStore.getState().peekLaunch('session-1')).toBeNull();
    expect(getByTestId('chat-dialog-probe')).toBeTruthy();
  });

  it('does not restart hydration across repeated presentation and parent callback updates', () => {
    mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    mockGetChat.mockReturnValue(new Promise(() => undefined));
    const { rerender } = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );

    for (let revision = 0; revision < 64; revision += 1) {
      rerender(
        <WebChatDock
          chats={[
            {
              ...chat,
              title: `Updated task title ${revision}`,
              ticketLabel: `AGLE-${revision}`,
            },
          ]}
          onClose={jest.fn()}
          onExpand={jest.fn()}
        />
      );
    }

    expect(mockGetChat).toHaveBeenCalledTimes(1);
  });

  it('preserves a persisted open chat across a remote 404 during refresh', async () => {
    const onClose = jest.fn();
    mockCachedConversation = { messages: [] };
    mockGetChat.mockRejectedValueOnce(
      Object.assign(new Error('Conversation not found'), { status: 404 })
    );

    const view = render(<WebChatDock chats={[chat]} onClose={onClose} onExpand={jest.fn()} />);

    await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(view.getByText("Couldn't load this chat.")).toBeTruthy());
    mockGetChat.mockResolvedValueOnce({
      success: true,
      conversation: { id: chat.sessionId, agentId: chat.agentId, messages: [] },
    });
    fireEvent.click(view.getByRole('button', { name: 'Retry loading chat' }));
    await waitFor(() => expect(mockMarkConversationHydrated).toHaveBeenCalledWith(chat.sessionId));
  });

  it('keeps a newly created empty chat mounted across a transient authoritative 404', async () => {
    const onClose = jest.fn();
    mockCachedConversation = { messages: [] };
    mockGetChat.mockRejectedValueOnce(
      Object.assign(new Error('Conversation not found'), { status: 404 })
    );
    useRemoteNewChatLaunchStore.getState().setPendingLaunch({
      sessionId: chat.sessionId,
      agentId: chat.agentId,
      workspaceId: chat.workspaceId ?? null,
      message: '',
      attachments: null,
      clientMessageId: null,
      dispatchState: 'dispatching',
      createdAt: Date.now(),
    });

    const view = render(<WebChatDock chats={[chat]} onClose={onClose} onExpand={jest.fn()} />);

    await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    expect(view.getByTestId('chat-dialog-probe')).toBeTruthy();
  });

  it('clears an empty launch marker after authoritative hydration succeeds', async () => {
    mockCachedConversation = { messages: [] };
    mockGetChat.mockResolvedValueOnce({
      success: true,
      conversation: { id: chat.sessionId, agentId: chat.agentId, messages: [] },
    });
    useRemoteNewChatLaunchStore.getState().setPendingLaunch({
      sessionId: chat.sessionId,
      agentId: chat.agentId,
      workspaceId: chat.workspaceId ?? null,
      message: '',
      attachments: null,
      clientMessageId: null,
      dispatchState: 'dispatching',
      createdAt: Date.now(),
    });

    render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    await waitFor(() =>
      expect(useRemoteNewChatLaunchStore.getState().peekLaunch(chat.sessionId)).toBeNull()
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

    const { getAllByText, getByLabelText } = render(
      <WebChatDock chats={[millyChat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );

    expect(getAllByText('Milly').length).toBeGreaterThan(0);
    expect(getByLabelText('Chat participants').textContent).toBe('M');
    expect(mockUpdateChat).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        participants: expect.arrayContaining([
          expect.objectContaining({ id: 'agent-1', name: 'Milly' }),
        ]),
      })
    );
  });

  it('preserves descriptor agentId=agle-agent after hydration returns agentId=current-shell-agent', () => {
    mockStoredAgentName = 'Egllt';
    mockConversation = {
      agentId: 'current-shell-agent',
      agentName: 'Egllt',
      messages: [{}],
      sessionContext: {},
      title: '',
    };
    mockCachedConversation = mockConversation;
    const agleChat: MiniChatDescriptor = {
      ...chat,
      agentId: 'agle-agent',
      deviceId: 'device-agle',
      title: '',
      hasExplicitTitle: false,
      participants: [{ id: 'agle-agent', name: 'Agle' }],
    };

    const { getAllByText, getByLabelText, queryByText } = render(
      <WebChatDock chats={[agleChat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );

    expect(getAllByText('Agle').length).toBeGreaterThan(0);
    expect(queryByText('Egllt')).toBeNull();
    expect(getByLabelText('Chat participants').textContent).toBe('A');
    expect(mockUpdateChat).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        agentId: 'agle-agent',
        participants: expect.arrayContaining([
          expect.objectContaining({ id: 'agle-agent', name: 'Agle' }),
        ]),
      })
    );
  });

  it('keeps dock chats compact and delegates expansion to routed navigation', async () => {
    const onExpand = jest.fn();
    mockGetChat.mockResolvedValueOnce({
      success: true,
      conversation: { id: 'session-1', agentId: 'agent-1', agentName: 'Agent', messages: [] },
    });
    const { getByTestId, getByRole } = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={onExpand} />
    );
    await waitFor(() => expect(getByTestId('chat-dialog-probe')).toBeTruthy());
    const dialog = getByTestId('chat-dialog-probe');

    expect(dialog.getAttribute('data-layout')).toBe('desktop');
    expect(dialog.getAttribute('data-stream-pane-suppressed')).toBe('true');
    expect(dialog.getAttribute('data-windowed')).toBe('true');
    expect(dialog.getAttribute('data-preserve-stream')).toBe('undefined');

    fireEvent.click(getByRole('button', { name: 'Expand Persistent stream chat' }));
    expect(onExpand).toHaveBeenCalledWith(chat);
  });

  it('does not retain a full dialog for a header-only minimized chat', async () => {
    mockGetChat.mockResolvedValue({
      success: true,
      conversation: { id: 'session-1', agentId: 'agent-1', agentName: 'Agent', messages: [] },
    });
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

    await waitFor(() => expect(queryByTestId('chat-dialog-probe')).not.toBeNull());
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

  it('keeps a persisted-only launch snapshot referentially stable across rerenders', () => {
    const persistedLaunch = {
      sessionId: chat.sessionId,
      agentId: chat.agentId,
      workspaceId: chat.workspaceId ?? null,
      message: 'restore this once',
      attachments: null,
      clientMessageId: `remote-new-chat-${chat.sessionId}`,
      dispatchState: 'retryable' as const,
      createdAt: Date.now(),
    };
    window.sessionStorage.setItem(
      `aglit:remote-new-chat-launch:${chat.sessionId}`,
      JSON.stringify(persistedLaunch)
    );
    const first = useRemoteNewChatLaunchStore.getState().peekLaunch(chat.sessionId);
    const second = useRemoteNewChatLaunchStore.getState().peekLaunch(chat.sessionId);

    expect(first).toBe(second);

    const { rerender } = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    rerender(<WebChatDock chats={[{ ...chat }]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(mockAutoLaunchCount).toBe(1);
  });

  it('keeps independently visible mini chats mounted for simultaneous clients', async () => {
    mockGetChat.mockResolvedValue({
      success: true,
      conversation: { id: 'session-1', agentId: 'agent-1', agentName: 'Agent', messages: [] },
    });
    const secondChat: MiniChatDescriptor = {
      ...chat,
      sessionId: 'session-2',
      title: 'Second visible chat',
    };
    const { getAllByTestId } = render(
      <WebChatDock chats={[chat, secondChat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );

    await waitFor(() => expect(getAllByTestId('chat-dialog-probe')).toHaveLength(2));
    expect(mockDialogMountCount).toBe(2);
  });

  it('keeps up to 20 chat runtimes mounted without viewport virtualization', async () => {
    mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    const originalIntersectionObserver = window.IntersectionObserver;
    const observe = jest.fn();
    class TestIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly thresholds = [0];
      disconnect = jest.fn();
      observe = observe;
      takeRecords = () => [];
      unobserve = jest.fn();
    }
    window.IntersectionObserver = TestIntersectionObserver;
    const chats = Array.from({ length: 20 }, (_, index) => ({
      ...chat,
      sessionId: `session-${index + 1}`,
    }));
    const view = render(<WebChatDock chats={chats} onClose={jest.fn()} onExpand={jest.fn()} />);

    try {
      expect(observe).not.toHaveBeenCalled();
      expect(view.queryAllByTestId('chat-dialog-probe')).toHaveLength(3);
      expect(view.container.querySelectorAll('[data-chat-runtime-mounted="true"]')).toHaveLength(
        20
      );
    } finally {
      view.unmount();
      window.IntersectionObserver = originalIntersectionObserver;
    }
  });

  it('virtualizes chat runtimes only when more than 20 chats are open', async () => {
    mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    const originalIntersectionObserver = window.IntersectionObserver;
    const observed: Array<{
      callback: IntersectionObserverCallback;
      target: Element;
    }> = [];
    class TestIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly thresholds = [0];
      constructor(private readonly callback: IntersectionObserverCallback) {}
      disconnect = jest.fn();
      observe = (target: Element) => {
        observed.push({ callback: this.callback, target });
      };
      takeRecords = () => [];
      unobserve = jest.fn();
    }
    window.IntersectionObserver = TestIntersectionObserver;
    const chats = Array.from({ length: 21 }, (_, index) => ({
      ...chat,
      sessionId: `session-${index + 1}`,
    }));
    const view = render(<WebChatDock chats={chats} onClose={jest.fn()} onExpand={jest.fn()} />);

    try {
      expect(observed).toHaveLength(42);
      expect(view.queryAllByTestId('chat-dialog-probe')).toHaveLength(0);

      act(() => {
        observed[2].callback(
          [{ isIntersecting: true, target: observed[2].target } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });

      await waitFor(() => expect(view.queryAllByTestId('chat-dialog-probe')).toHaveLength(1));
      expect(
        view.container
          .querySelector('[aria-label="Persistent stream chat"]')
          ?.getAttribute('data-chat-runtime-mounted')
      ).toBe('false');
    } finally {
      view.unmount();
      window.IntersectionObserver = originalIntersectionObserver;
    }
  });

  it('keeps an offscreen chat runtime mounted while it has a pending approval', async () => {
    mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    mockActiveSessions = {
      'session-1': { hasPendingApproval: true },
    };
    const originalIntersectionObserver = window.IntersectionObserver;
    class TestIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly thresholds = [0];
      constructor(private readonly callback: IntersectionObserverCallback) {}
      disconnect = jest.fn();
      observe = (target: Element) => {
        this.callback([{ isIntersecting: false, target } as IntersectionObserverEntry], this);
      };
      takeRecords = () => [];
      unobserve = jest.fn();
    }
    window.IntersectionObserver = TestIntersectionObserver;
    const view = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    try {
      await waitFor(() => expect(view.getByTestId('chat-dialog-probe')).toBeTruthy());
      expect(
        view.container
          .querySelector('[aria-label="Persistent stream chat"]')
          ?.getAttribute('data-chat-runtime-mounted')
      ).toBe('true');
      expect(mockGetChat).toHaveBeenCalledWith(
        'session-1',
        'agent-1',
        expect.objectContaining({ includeMessages: true }),
        'workspace-1',
        'device-1'
      );
    } finally {
      view.unmount();
      window.IntersectionObserver = originalIntersectionObserver;
    }
  });

  it('rehydrates an already-open offscreen chat for approval and keeps its active continuation mounted', async () => {
    mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    mockGetChat.mockResolvedValue({ success: true, conversation: mockConversation });
    const originalIntersectionObserver = window.IntersectionObserver;
    let observerCallback: IntersectionObserverCallback | null = null;
    let observedTarget: Element | null = null;
    class TestIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly thresholds = [0];
      constructor(callback: IntersectionObserverCallback) {
        observerCallback = callback;
      }
      disconnect = jest.fn();
      observe = (target: Element) => {
        observedTarget = target;
      };
      takeRecords = () => [];
      unobserve = jest.fn();
    }
    window.IntersectionObserver = TestIntersectionObserver;
    const view = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    try {
      act(() => {
        observerCallback?.(
          [{ isIntersecting: true, target: observedTarget! } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });
      await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(1));

      act(() => {
        observerCallback?.(
          [{ isIntersecting: false, target: observedTarget! } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });
      mockActiveSessions = { 'session-1': { hasPendingApproval: true } };
      view.rerender(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

      await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(2));
      expect(view.getByTestId('chat-dialog-probe')).toBeTruthy();

      mockActiveSessions = { 'session-1': { hasPendingApproval: false } };
      mockSessionRunActive = true;
      view.rerender(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);
      expect(view.getByTestId('chat-dialog-probe')).toBeTruthy();
    } finally {
      view.unmount();
      window.IntersectionObserver = originalIntersectionObserver;
    }
  });

  it('prefetches nearby chats without mounting them or fetching distant chats', async () => {
    mockGetChat.mockResolvedValue({
      success: true,
      conversation: { id: 'session-1', agentId: 'agent-1', agentName: 'Agent', messages: [] },
    });
    const originalIntersectionObserver = window.IntersectionObserver;
    const observed: Array<{
      callback: IntersectionObserverCallback;
      target: Element;
      rootMargin: string;
    }> = [];
    class TestIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin: string;
      readonly thresholds = [0];
      constructor(
        private readonly callback: IntersectionObserverCallback,
        options?: IntersectionObserverInit
      ) {
        this.rootMargin = options?.rootMargin ?? '0px';
      }
      disconnect = jest.fn();
      observe = (target: Element) => {
        observed.push({ callback: this.callback, target, rootMargin: this.rootMargin });
      };
      takeRecords = () => [];
      unobserve = jest.fn();
    }
    window.IntersectionObserver = TestIntersectionObserver;
    const chats = Array.from({ length: 21 }, (_, index) => ({
      ...chat,
      sessionId: `session-${index + 1}`,
      title: `Chat ${index + 1}`,
    }));
    const view = render(<WebChatDock chats={chats} onClose={jest.fn()} onExpand={jest.fn()} />);

    try {
      expect(observed).toHaveLength(42);
      expect(mockGetChat).not.toHaveBeenCalled();

      const nearby = observed.filter(entry => entry.rootMargin === '0px 1600px');
      const runtime = observed.filter(entry => entry.rootMargin === '0px 1200px');
      expect(nearby).toHaveLength(21);
      expect(runtime).toHaveLength(21);
      act(() => {
        nearby[11].callback(
          [{ isIntersecting: true, target: nearby[11].target } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });

      await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(1));
      expect(mockGetChat.mock.calls[0]?.[0]).toBe('session-12');
      expect(view.queryAllByTestId('chat-dialog-probe')).toHaveLength(0);

      act(() => {
        nearby[11].callback(
          [{ isIntersecting: false, target: nearby[11].target } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
        runtime[11].callback(
          [{ isIntersecting: true, target: runtime[11].target } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });
      await waitFor(() => expect(view.queryAllByTestId('chat-dialog-probe')).toHaveLength(1));
      expect(mockGetChat).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
      window.IntersectionObserver = originalIntersectionObserver;
    }
  });

  it('keeps hidden browser tabs cache-only until the document becomes visible', async () => {
    mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    const view = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    try {
      expect(mockGetChat).not.toHaveBeenCalled();
      expect(view.queryByTestId('chat-dialog-probe')).toBeNull();
      expect(
        view.container
          .querySelector('[aria-label="Persistent stream chat"]')
          ?.getAttribute('data-chat-runtime-mounted')
      ).toBe('false');

      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      act(() => document.dispatchEvent(new Event('visibilitychange')));

      await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(view.getByTestId('chat-dialog-probe')).toBeTruthy());
    } finally {
      view.unmount();
      if (originalVisibility) {
        Object.defineProperty(document, 'visibilityState', originalVisibility);
      }
    }
  });

  it('preserves an already mounted runtime across a hidden-tab idle lease', async () => {
    mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    const originalIntersectionObserver = window.IntersectionObserver;
    const observed: Array<{
      callback: IntersectionObserverCallback;
      target: Element;
    }> = [];
    class TestIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly thresholds = [0];
      constructor(private readonly callback: IntersectionObserverCallback) {}
      disconnect = jest.fn();
      observe = (target: Element) => {
        observed.push({ callback: this.callback, target });
      };
      takeRecords = () => [];
      unobserve = jest.fn();
    }
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    window.IntersectionObserver = TestIntersectionObserver;
    const chats = Array.from({ length: 21 }, (_, index) => ({
      ...chat,
      sessionId: `session-${index + 1}`,
    }));
    const view = render(<WebChatDock chats={chats} onClose={jest.fn()} onExpand={jest.fn()} />);

    try {
      act(() => {
        observed[0].callback(
          [{ isIntersecting: true, target: observed[0].target } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });
      await waitFor(() => expect(view.getByTestId('chat-dialog-probe')).toBeTruthy());

      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      act(() => document.dispatchEvent(new Event('visibilitychange')));

      expect(view.getByTestId('chat-dialog-probe')).toBeTruthy();
      expect(mockDialogUnmountCount).toBe(0);

      act(() => {
        observed[0].callback(
          [{ isIntersecting: false, target: observed[0].target } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });
      expect(view.getByTestId('chat-dialog-probe')).toBeTruthy();
      expect(mockDialogUnmountCount).toBe(0);

      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      act(() => document.dispatchEvent(new Event('visibilitychange')));
      act(() => {
        observed[0].callback(
          [{ isIntersecting: false, target: observed[0].target } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });

      await waitFor(() => expect(view.queryByTestId('chat-dialog-probe')).toBeNull());
      expect(mockDialogUnmountCount).toBe(1);
    } finally {
      view.unmount();
      window.IntersectionObserver = originalIntersectionObserver;
      if (originalVisibility) {
        Object.defineProperty(document, 'visibilityState', originalVisibility);
      }
    }
  });

  it('restores the horizontal dock scroll after a refresh remount', () => {
    const first = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);
    const dock = first.getByRole('region', { name: 'Open chats' });
    dock.scrollLeft = 420;
    fireEvent.scroll(dock);
    expect(
      window.sessionStorage.getItem('aglit:web-chat-dock-scroll-left:v2:email:allen@aglit.ai')
    ).toBe('420');

    first.unmount();
    const restored = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    expect(restored.getByRole('region', { name: 'Open chats' }).scrollLeft).toBe(420);
  });

  it('restores saved scroll when chats appear after the dock mounts', () => {
    window.sessionStorage.setItem('aglit:web-chat-dock-scroll-left:v2:email:allen@aglit.ai', '320');
    const view = render(<WebChatDock chats={[]} onClose={jest.fn()} onExpand={jest.fn()} />);
    view.rerender(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);
    expect(view.getByRole('region', { name: 'Open chats' }).scrollLeft).toBe(320);
  });

  it('keeps horizontal dock scroll separate for each signed-in user', () => {
    const first = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);
    const firstDock = first.getByRole('region', { name: 'Open chats' });
    firstDock.scrollLeft = 420;
    fireEvent.scroll(firstDock);
    first.unmount();

    mockAccountScopeKey = 'email:brian@aglit.ai';
    const second = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);
    const secondDock = second.getByRole('region', { name: 'Open chats' });
    expect(secondDock.scrollLeft).toBe(0);
    secondDock.scrollLeft = 180;
    fireEvent.scroll(secondDock);
    second.unmount();

    mockAccountScopeKey = 'email:allen@aglit.ai';
    const restored = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );
    expect(restored.getByRole('region', { name: 'Open chats' }).scrollLeft).toBe(420);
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

  it('reveals an existing chat when reopening moves it to the right edge', () => {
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
    Object.defineProperty(dock, 'scrollWidth', { configurable: true, value: 760 });
    Object.defineProperty(dock, 'scrollTo', { configurable: true, value: scrollTo });

    rerender(<WebChatDock chats={[secondChat, chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(scrollTo).toHaveBeenCalledWith({ left: 760, behavior: 'smooth' });
  });

  it('reveals an offscreen collapsed chat when restored without changing its order', () => {
    const other = { ...chat, sessionId: 'session-2' };
    const { container, rerender } = render(
      <WebChatDock
        chats={[other, { ...chat, minimized: true }]}
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    const dock = container.querySelector('section')!;
    const card = container.querySelector('[data-chat-session-id="session-1"]')!;
    const scrollTo = jest.fn();
    Object.defineProperty(dock, 'scrollTo', { configurable: true, value: scrollTo });
    jest.spyOn(dock, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 800 } as DOMRect);
    jest
      .spyOn(card, 'getBoundingClientRect')
      .mockReturnValue({ left: 900, right: 1260 } as DOMRect);
    rerender(
      <WebChatDock
        chats={[other, { ...chat, minimized: false }]}
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );
    expect(scrollTo).toHaveBeenCalledWith({ left: 460, behavior: 'smooth' });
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
