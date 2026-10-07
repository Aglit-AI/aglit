import { fireEvent, render, waitFor } from '@testing-library/react';

import { useRemoteNewChatLaunchStore } from '../../../stores/remoteNewChatLaunchStore';
import type { MiniChatDescriptor } from '../../../stores/webChatDockStore';
import {
  WebChatDock,
  chat,
  mockDock,
  resetWebChatDockTestState,
  selectMiniChatDesktop,
} from './WebChatDock.test-fixtures';

describe('WebChatDock presentation handoff', () => {
  beforeEach(resetWebChatDockTestState);

  it('reveals the requested source window after it mounts, even while a composer is focused', () => {
    const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
    const scrollTo = jest.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value: scrollTo,
    });
    const geometry = jest
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const left = this.dataset.chatSessionId === 'session-source' ? -500 : 0;
        return {
          left,
          right: left + 400,
          top: 0,
          bottom: 500,
          width: 400,
          height: 500,
          x: left,
          y: 0,
          toJSON: () => ({}),
        };
      });
    const composer = document.createElement('div');
    composer.className = 'pasted-content-input';
    composer.tabIndex = 0;
    document.body.appendChild(composer);
    const source = { ...chat, sessionId: 'session-source' };
    const identityKey = JSON.stringify([
      source.deviceId,
      source.workspaceId,
      source.agentId,
      source.sessionId,
    ]);
    mockDock.mockChatRevealRequest = { identityKey };
    try {
      composer.focus();
      const props = { onClose: jest.fn(), onExpand: jest.fn() };
      const view = render(<WebChatDock {...props} chats={[chat]} />);
      expect(mockDock.mockAcknowledgeChatReveal).not.toHaveBeenCalled();
      view.rerender(<WebChatDock {...props} chats={[chat, source]} />);
      expect(scrollTo).toHaveBeenCalledWith({ left: -500, behavior: 'smooth' });
      expect(mockDock.mockAcknowledgeChatReveal).toHaveBeenCalledWith({
        identityKey,
      });
      expect(document.activeElement).toBe(composer);
    } finally {
      composer.remove();
      geometry.mockRestore();
      if (originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollTo', originalScroll);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
    }
  });

  it('preserves the focused composer position across passive chat arrivals', () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
    const scrollTo = jest.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value: scrollTo,
    });
    const composer = document.createElement('div');
    composer.className = 'pasted-content-input';
    composer.setAttribute('contenteditable', 'true');
    composer.tabIndex = 0;
    document.body.appendChild(composer);
    try {
      const props = { onClose: jest.fn(), onExpand: jest.fn() };
      const view = render(<WebChatDock {...props} chats={[chat]} />);
      composer.focus();
      view.rerender(<WebChatDock {...props} chats={[chat, { ...chat, sessionId: 'session-2' }]} />);
      expect(document.activeElement).toBe(composer);
      expect(scrollTo).not.toHaveBeenCalled();
      composer.blur();
      view.rerender(
        <WebChatDock
          {...props}
          chats={[chat, { ...chat, sessionId: 'session-2' }, { ...chat, sessionId: 'session-3' }]}
        />
      );
      expect(scrollTo).toHaveBeenCalled();
    } finally {
      composer.remove();
      if (original) Object.defineProperty(HTMLElement.prototype, 'scrollTo', original);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
    }
  });

  it('keeps saved chats from different employees visible in a short desktop window', () => {
    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1024,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 464,
    });
    try {
      const otherEmployeeChat = {
        ...chat,
        sessionId: 'other-session',
        agentId: 'other-agent',
        deviceId: 'other-device',
      };
      const view = render(
        <WebChatDock chats={[chat, otherEmployeeChat]} onClose={jest.fn()} onExpand={jest.fn()} />
      );
      expect(view.getByLabelText('Open chats')).toBeTruthy();
      expect(view.container.querySelector('[data-chat-session-id="session-1"]')).toBeTruthy();
      expect(view.container.querySelector('[data-chat-session-id="other-session"]')).toBeTruthy();
      view.unmount();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: originalWidth,
      });
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: originalHeight,
      });
    }
  });

  it('selects the employee desktop without expanding the mini chat', () => {
    mockDock.mockConversation = { messages: [{}] };
    mockDock.mockChatParticipants = [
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
    expect(mockDock.mockSelectParticipant).toHaveBeenCalledWith('device-2');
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
      mockDock.mockViewedUpdate = state;
      const onClose = jest.fn();
      const { getByRole } = render(
        <WebChatDock chats={[chat]} onClose={onClose} onExpand={jest.fn()} />
      );
      const button = getByRole('button', {
        name: 'Close Persistent stream chat',
      });
      expect(button).not.toBeDisabled();
      fireEvent.click(button);
      expect(onClose).toHaveBeenCalledWith(expect.objectContaining({ sessionId: chat.sessionId }));
    }
  );

  it('hydrates an optimistic conversation when its agent name is missing', () => {
    render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(mockDock.mockGetChat).toHaveBeenCalledWith(
      chat.sessionId,
      'agent-1',
      expect.objectContaining({ includeMessages: true }),
      'workspace-1',
      'device-1'
    );
  });

  it('persists manager and employee circles from the authenticated participant inventory', () => {
    mockDock.mockChatParticipants = [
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
    expect(mockDock.mockUpdateChat).toHaveBeenCalledWith(chat, {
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
    mockDock.mockCachedConversation = {
      agentName: 'Agent',
      messages: [{ id: 'stale-message' }],
    };
    mockDock.mockGetChat.mockResolvedValueOnce({
      success: true,
      conversation: hydrated,
    });

    render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    await waitFor(() => {
      expect(mockDock.mockGetChat).toHaveBeenCalledWith(
        'session-1',
        'agent-1',
        expect.objectContaining({ includeMessages: true }),
        'workspace-1',
        'device-1'
      );
      expect(mockDock.mockUpdateConversation).toHaveBeenCalledWith('session-1', {
        ...hydrated,
        sessionContext: {
          deviceId: chat.deviceId,
          workspaceId: chat.workspaceId,
        },
      });
      expect(mockDock.mockMarkConversationHydrated).toHaveBeenCalledWith(
        JSON.stringify([chat.deviceId, chat.workspaceId, chat.agentId, chat.sessionId])
      );
    });
  });

  it('renders a bounded cached transcript immediately while revalidation is pending', () => {
    mockDock.mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    mockDock.mockGetChat.mockReturnValueOnce(new Promise(() => undefined));

    const { getByTestId } = render(
      <WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />
    );

    expect(getByTestId('chat-dialog-probe')).toBeTruthy();
  });

  it('keeps a newly launched chat mounted after the launch payload is consumed', () => {
    mockDock.mockConversation = undefined;
    mockDock.mockCachedConversation = { messages: [] };
    mockDock.mockGetChat.mockReturnValueOnce(new Promise(() => undefined));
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

    expect(mockDock.mockAutoLaunchCount).toBe(1);
    expect(useRemoteNewChatLaunchStore.getState().peekLaunch('session-1')).toBeNull();
    expect(getByTestId('chat-dialog-probe')).toBeTruthy();
  });

  it('does not restart hydration across repeated presentation and parent callback updates', () => {
    mockDock.mockConversation = {
      id: 'session-1',
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{ id: 'cached-message', role: 'assistant', content: 'Cached reply' }],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    mockDock.mockGetChat.mockReturnValue(new Promise(() => undefined));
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

    expect(mockDock.mockGetChat).toHaveBeenCalledTimes(1);
  });

  it('preserves a persisted open chat across a remote 404 during refresh', async () => {
    const onClose = jest.fn();
    mockDock.mockCachedConversation = { messages: [] };
    mockDock.mockGetChat.mockRejectedValueOnce(
      Object.assign(new Error('Conversation not found'), { status: 404 })
    );

    const view = render(<WebChatDock chats={[chat]} onClose={onClose} onExpand={jest.fn()} />);

    await waitFor(() => expect(mockDock.mockGetChat).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(view.getByText("Couldn't load this chat.")).toBeTruthy());
    mockDock.mockGetChat.mockResolvedValueOnce({
      success: true,
      conversation: { id: chat.sessionId, agentId: chat.agentId, messages: [] },
    });
    fireEvent.click(view.getByRole('button', { name: 'Retry loading chat' }));
    await waitFor(() =>
      expect(mockDock.mockMarkConversationHydrated).toHaveBeenCalledWith(
        JSON.stringify([chat.deviceId, chat.workspaceId, chat.agentId, chat.sessionId])
      )
    );
  });

  it('keeps a newly created empty chat mounted across a transient authoritative 404', async () => {
    const onClose = jest.fn();
    mockDock.mockCachedConversation = { messages: [] };
    mockDock.mockGetChat.mockRejectedValueOnce(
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

    await waitFor(() => expect(mockDock.mockGetChat).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    expect(view.getByTestId('chat-dialog-probe')).toBeTruthy();
  });

  it('clears an empty launch marker after authoritative hydration succeeds', async () => {
    mockDock.mockCachedConversation = { messages: [] };
    mockDock.mockGetChat.mockResolvedValueOnce({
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
    mockDock.mockConversation = {
      agentId: 'agent-1',
      agentName: '',
      messages: [{}],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    mockDock.mockCachedConversation = mockDock.mockConversation;

    render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(mockDock.mockUpdateChat).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: chat.sessionId,
        deviceId: chat.deviceId,
        workspaceId: chat.workspaceId,
        agentId: chat.agentId,
      }),
      expect.objectContaining({
        participants: expect.arrayContaining([
          expect.objectContaining({ id: 'agent-1', name: 'Agent' }),
        ]),
      })
    );
  });

  it('replaces a generic participant label with the configured agent name', () => {
    mockDock.mockStoredAgentName = 'Milly';
    mockDock.mockConversation = {
      agentId: 'agent-1',
      agentName: 'Agent',
      messages: [{}],
      sessionContext: {},
      title: 'Persistent stream chat',
    };
    mockDock.mockCachedConversation = mockDock.mockConversation;

    render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    expect(mockDock.mockUpdateChat).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: chat.sessionId,
        deviceId: chat.deviceId,
        workspaceId: chat.workspaceId,
        agentId: chat.agentId,
      }),
      expect.objectContaining({
        participants: expect.arrayContaining([
          expect.objectContaining({ id: 'agent-1', name: 'Milly' }),
        ]),
      })
    );
  });

  it('keeps the selected employee identity ahead of stale hydrated metadata', () => {
    mockDock.mockStoredAgentName = 'Agle';
    mockDock.mockConversation = {
      agentId: 'agent-1',
      agentName: 'Agle',
      messages: [{}],
      sessionContext: {},
      title: '',
    };
    mockDock.mockCachedConversation = mockDock.mockConversation;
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
    expect(mockDock.mockUpdateChat).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: chat.sessionId,
        deviceId: chat.deviceId,
        workspaceId: chat.workspaceId,
        agentId: chat.agentId,
      }),
      expect.objectContaining({
        participants: expect.arrayContaining([
          expect.objectContaining({ id: 'agent-1', name: 'Milly' }),
        ]),
      })
    );
  });

  it('preserves descriptor agentId=agle-agent after hydration returns agentId=current-shell-agent', () => {
    mockDock.mockStoredAgentName = 'Egllt';
    mockDock.mockConversation = {
      agentId: 'current-shell-agent',
      agentName: 'Egllt',
      messages: [{}],
      sessionContext: {},
      title: '',
    };
    mockDock.mockCachedConversation = mockDock.mockConversation;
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
    expect(mockDock.mockUpdateChat).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: chat.sessionId,
        deviceId: agleChat.deviceId,
        workspaceId: agleChat.workspaceId,
        agentId: agleChat.agentId,
      }),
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
    mockDock.mockGetChat.mockResolvedValueOnce({
      success: true,
      conversation: {
        id: 'session-1',
        agentId: 'agent-1',
        agentName: 'Agent',
        messages: [],
      },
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
    mockDock.mockGetChat.mockResolvedValue({
      success: true,
      conversation: {
        id: 'session-1',
        agentId: 'agent-1',
        agentName: 'Agent',
        messages: [],
      },
    });
    const { queryByTestId, rerender } = render(
      <WebChatDock
        chats={[{ ...chat, minimized: true }]}
        onClose={jest.fn()}
        onExpand={jest.fn()}
      />
    );

    expect(queryByTestId('chat-dialog-probe')).toBeNull();
    expect(mockDock.mockDialogMountCount).toBe(0);

    rerender(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);

    await waitFor(() => expect(queryByTestId('chat-dialog-probe')).not.toBeNull());
    expect(mockDock.mockDialogMountCount).toBe(1);
  });
});

it('hydrates colliding session IDs independently and drops a removed owner’s late response', async () => {
  resetWebChatDockTestState();
  mockDock.mockCachedConversation = { messages: [] };
  const second = {
    ...chat,
    deviceId: 'device-2',
    workspaceId: 'workspace-2',
    title: 'Second owner',
  };
  let resolveFirst!: (value: unknown) => void;
  let resolveSecond!: (value: unknown) => void;
  mockDock.mockGetChat.mockImplementation(
    (_id, _agent, _options, workspaceId) =>
      new Promise(resolve => {
        if (workspaceId === chat.workspaceId) resolveFirst = resolve;
        else resolveSecond = resolve;
      })
  );
  const view = render(
    <WebChatDock chats={[chat, second]} onClose={jest.fn()} onExpand={jest.fn()} />
  );
  await waitFor(() => expect(mockDock.mockGetChat).toHaveBeenCalledTimes(2));
  expect(view.container.querySelectorAll('[data-chat-identity]')).toHaveLength(2);
  view.rerender(<WebChatDock chats={[second]} onClose={jest.fn()} onExpand={jest.fn()} />);
  resolveSecond({
    success: true,
    conversation: {
      id: chat.sessionId,
      agentId: chat.agentId,
      messages: [{ content: 'Second transcript' }],
    },
  });
  await waitFor(() => expect(mockDock.mockUpdateConversation).toHaveBeenCalledTimes(1));
  resolveFirst({
    success: true,
    conversation: {
      id: chat.sessionId,
      agentId: chat.agentId,
      messages: [{ content: 'Late first transcript' }],
    },
  });
  await waitFor(() => expect(mockDock.mockDialogMountCount).toBe(1));
  expect(mockDock.mockUpdateConversation).toHaveBeenCalledWith(
    chat.sessionId,
    expect.objectContaining({
      sessionContext: {
        deviceId: second.deviceId,
        workspaceId: second.workspaceId,
      },
      messages: [{ content: 'Second transcript' }],
    })
  );
  expect(mockDock.mockUpdateConversation).toHaveBeenCalledTimes(1);
  view.unmount();
});
