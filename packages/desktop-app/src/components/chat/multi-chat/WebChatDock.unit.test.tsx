import { type ReactNode, useLayoutEffect } from 'react';

import { fireEvent, render } from '@testing-library/react';

import type { MiniChatDescriptor } from '../../../stores/webChatDockStore';
import { WebChatDock } from './WebChatDock';

let mockDialogMountCount = 0;
let mockDialogUnmountCount = 0;
const mockGetChat = jest.fn().mockResolvedValue({ success: false });
let mockConversation: Record<string, unknown> | undefined;
let mockCachedConversation: Record<string, unknown> | undefined = { messages: [{}] };

jest.mock('../dialog/ChatDialog', () => ({
  ChatDialog: (props: {
    headerOverride?: ReactNode;
    layout?: string;
    suppressPublicStreamPane?: boolean;
    windowed?: boolean;
    preserveLiveStreamOnPresentationChange?: boolean;
  }) => {
    useLayoutEffect(() => {
      mockDialogMountCount += 1;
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
        {props.headerOverride}
        <video data-testid="stream-video-probe" />
      </div>
    );
  },
}));

jest.mock('./MiniChatSettingsPopover', () => ({
  MiniChatSettingsPopover: () => null,
}));

jest.mock('../../../api/runtime-api', () => ({
  getRuntimeAPI: () => ({
    getChat: mockGetChat,
  }),
}));

jest.mock('../../../stores/agentStore', () => ({
  useAgentStore: (selector: (state: unknown) => unknown) =>
    selector({ agents: [{ id: 'agent-1', name: 'Agent' }] }),
}));

jest.mock('../../../stores/remoteNewChatLaunchStore', () => ({
  useRemoteNewChatLaunchStore: {
    getState: () => ({
      peekLaunch: () => null,
      clearLaunch: jest.fn(),
    }),
  },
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
    mockUpdateChat.mockReset();
    mockGetChat.mockClear();
    mockConversation = undefined;
    mockCachedConversation = { messages: [{}] };
  });

  it('hydrates an optimistic conversation when its agent name is missing', () => {
    render(
      <WebChatDock
        chats={[chat]}
        expandedSessionId={null}
        onClose={jest.fn()}
        onExpand={jest.fn()}
        onCollapse={jest.fn()}
      />
    );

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

    render(
      <WebChatDock
        chats={[chat]}
        expandedSessionId={null}
        onClose={jest.fn()}
        onExpand={jest.fn()}
        onCollapse={jest.fn()}
      />
    );

    expect(mockUpdateChat).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        participants: expect.arrayContaining([
          expect.objectContaining({ id: 'agent-1', name: 'Agent' }),
        ]),
      })
    );
  });

  it('keeps the same chat and media subtree mounted in both transition directions', () => {
    const onCollapse = jest.fn();
    const props = {
      chats: [chat],
      onClose: jest.fn(),
      onExpand: jest.fn(),
      onCollapse,
    };
    const { getByTestId, getByRole, rerender } = render(
      <WebChatDock {...props} expandedSessionId={null} />
    );
    const originalDialog = getByTestId('chat-dialog-probe');
    const originalVideo = getByTestId('stream-video-probe');

    expect(originalDialog.getAttribute('data-layout')).toBe('desktop');
    expect(originalDialog.getAttribute('data-stream-pane-suppressed')).toBe('true');
    expect(originalDialog.getAttribute('data-windowed')).toBe('true');
    expect(originalDialog.getAttribute('data-preserve-stream')).toBe('true');

    rerender(<WebChatDock {...props} expandedSessionId={chat.sessionId} />);

    expect(getByTestId('chat-dialog-probe')).toBe(originalDialog);
    expect(getByTestId('stream-video-probe')).toBe(originalVideo);
    expect(originalDialog.getAttribute('data-layout')).toBe('public');
    expect(originalDialog.getAttribute('data-stream-pane-suppressed')).toBe('false');
    expect(originalDialog.getAttribute('data-windowed')).toBe('false');
    expect(mockDialogMountCount).toBe(1);
    expect(mockDialogUnmountCount).toBe(0);

    fireEvent.click(getByRole('button', { name: 'Minimize Persistent stream chat' }));
    expect(onCollapse).toHaveBeenCalledWith(chat);

    rerender(<WebChatDock {...props} expandedSessionId={null} />);

    expect(getByTestId('chat-dialog-probe')).toBe(originalDialog);
    expect(getByTestId('stream-video-probe')).toBe(originalVideo);
    expect(originalDialog.getAttribute('data-layout')).toBe('desktop');
    expect(originalDialog.getAttribute('data-windowed')).toBe('true');
    expect(mockDialogMountCount).toBe(1);
    expect(mockDialogUnmountCount).toBe(0);
  });

  it('does not retain a full dialog for a header-only minimized chat', () => {
    const { queryByTestId, rerender } = render(
      <WebChatDock
        chats={[{ ...chat, minimized: true }]}
        expandedSessionId={null}
        onClose={jest.fn()}
        onExpand={jest.fn()}
        onCollapse={jest.fn()}
      />
    );

    expect(queryByTestId('chat-dialog-probe')).toBeNull();
    expect(mockDialogMountCount).toBe(0);

    rerender(
      <WebChatDock
        chats={[chat]}
        expandedSessionId={null}
        onClose={jest.fn()}
        onExpand={jest.fn()}
        onCollapse={jest.fn()}
      />
    );

    expect(queryByTestId('chat-dialog-probe')).not.toBeNull();
    expect(mockDialogMountCount).toBe(1);
  });

  it('retains only the expanded dialog when other chats are fully obscured', () => {
    const secondChat: MiniChatDescriptor = {
      ...chat,
      sessionId: 'session-2',
      title: 'Background chat',
    };
    const { getAllByTestId } = render(
      <WebChatDock
        chats={[chat, secondChat]}
        expandedSessionId={chat.sessionId}
        onClose={jest.fn()}
        onExpand={jest.fn()}
        onCollapse={jest.fn()}
      />
    );

    expect(getAllByTestId('chat-dialog-probe')).toHaveLength(1);
    expect(mockDialogMountCount).toBe(1);
  });

  it('keeps independently visible mini chats mounted for simultaneous clients', () => {
    const secondChat: MiniChatDescriptor = {
      ...chat,
      sessionId: 'session-2',
      title: 'Second visible chat',
    };
    const { getAllByTestId } = render(
      <WebChatDock
        chats={[chat, secondChat]}
        expandedSessionId={null}
        onClose={jest.fn()}
        onExpand={jest.fn()}
        onCollapse={jest.fn()}
      />
    );

    expect(getAllByTestId('chat-dialog-probe')).toHaveLength(2);
    expect(mockDialogMountCount).toBe(2);
  });

  it('animates the chat frame in both expand and collapse directions', () => {
    const getRect = jest
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function getMockRect(this: HTMLElement) {
        const expanded = this.classList.contains('fixed');
        return {
          x: expanded ? 0 : 840,
          y: expanded ? 0 : 360,
          left: expanded ? 0 : 840,
          top: expanded ? 0 : 360,
          width: expanded ? 1200 : 360,
          height: expanded ? 700 : 480,
          right: expanded ? 1200 : 1200,
          bottom: expanded ? 700 : 840,
          toJSON: () => ({}),
        } as DOMRect;
      });
    const cancel = jest.fn();
    const animate = jest.fn(() => ({ cancel }) as unknown as Animation);
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      value: animate,
    });
    const onExpand = jest.fn();
    const onCollapse = jest.fn();
    const props = {
      chats: [chat],
      onClose: jest.fn(),
      onExpand,
      onCollapse,
    };
    const { getByRole, rerender } = render(<WebChatDock {...props} expandedSessionId={null} />);

    fireEvent.click(getByRole('button', { name: 'Expand Persistent stream chat' }));
    expect(onExpand).toHaveBeenCalledWith(chat);
    rerender(<WebChatDock {...props} expandedSessionId={chat.sessionId} />);

    fireEvent.click(getByRole('button', { name: 'Minimize Persistent stream chat' }));
    expect(onCollapse).toHaveBeenCalledWith(chat);
    rerender(<WebChatDock {...props} expandedSessionId={null} />);

    expect(animate).toHaveBeenCalledTimes(2);

    getRect.mockRestore();
    delete (HTMLElement.prototype as { animate?: unknown }).animate;
  });
});
