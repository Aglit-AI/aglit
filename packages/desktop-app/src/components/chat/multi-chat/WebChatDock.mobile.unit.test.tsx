import { render, waitFor } from '@testing-library/react';

import {
  WebChatDock,
  chat,
  mockDock,
  resetWebChatDockTestState,
} from './WebChatDock.test-fixtures';
import { miniChatIdentityKey } from '../../../stores/webChatDockStore';

describe('mobile windowed chat opening', () => {
  const originalWidth = window.innerWidth;
  beforeEach(() => {
    resetWebChatDockTestState();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 393 });
    mockDock.mockGetChat.mockImplementation(async (sessionId, agentId, _options, deviceId) => ({
      success: true,
      conversation: { id: sessionId, agentId, messages: [], sessionContext: { deviceId } },
    }));
  });
  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
  });

  it('shows the deliberately opened existing chat at phone width', async () => {
    mockDock.mockChatRevealRequest = { identityKey: miniChatIdentityKey(chat) };
    const view = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);
    expect(view.getByRole('region', { name: 'Open chats' })).toBeTruthy();
    await waitFor(() =>
      expect(view.getByTestId('chat-dialog-probe').getAttribute('data-windowed')).toBe('true')
    );
    expect(mockDock.mockAutoLaunchCount).toBe(0);
    expect(mockDock.mockAcknowledgeChatReveal).toHaveBeenCalledWith(mockDock.mockChatRevealRequest);
  });

  it('retains the selected window after reveal acknowledgement and switches to another selected chat', () => {
    const second = { ...chat, sessionId: 'session-2', title: 'Another existing chat' };
    const props = { chats: [chat, second], onClose: jest.fn(), onExpand: jest.fn() };
    mockDock.mockChatRevealRequest = { identityKey: miniChatIdentityKey(chat) };
    const view = render(<WebChatDock {...props} />);
    mockDock.mockChatRevealRequest = null;
    view.rerender(<WebChatDock {...props} />);
    expect(view.container.querySelector('article')?.dataset.chatSessionId).toBe(chat.sessionId);
    mockDock.mockChatRevealRequest = { identityKey: miniChatIdentityKey(second) };
    view.rerender(<WebChatDock {...props} />);
    expect(view.container.querySelectorAll('article')).toHaveLength(1);
    expect(view.container.querySelector('article')?.dataset.chatSessionId).toBe(second.sessionId);
  });

  it('does not cover New Chat with passively restored windows', () => {
    const view = render(<WebChatDock chats={[chat]} onClose={jest.fn()} onExpand={jest.fn()} />);
    expect(view.queryByRole('region', { name: 'Open chats' })).toBeNull();
  });

  it('keeps an unverified requested identity hidden until its authorized chat is provided', async () => {
    mockDock.mockChatRevealRequest = { identityKey: miniChatIdentityKey(chat) };
    const props = { layoutChats: [chat], reservePendingPositions: true, onClose: jest.fn(), onExpand: jest.fn() };
    const view = render(<WebChatDock {...props} chats={[]} />);
    expect(view.queryByRole('region', { name: 'Open chats' })).toBeNull();
    expect(mockDock.mockAcknowledgeChatReveal).not.toHaveBeenCalled();
    view.rerender(<WebChatDock {...props} chats={[chat]} />);
    await waitFor(() => expect(view.getByTestId('chat-dialog-probe')).toBeTruthy());
  });
});
