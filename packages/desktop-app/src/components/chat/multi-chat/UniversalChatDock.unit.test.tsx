import { act, render, screen, waitFor } from '@testing-library/react';

import { openedChatLayout } from '../../../hooks/useOpenedChatLayout';
import { type MiniChatDescriptor, useWebChatDockStore } from '../../../stores/webChatDockStore';
import { UniversalChatDock } from './UniversalChatDock';

const mockInvoke = jest.fn();
const mockGetChat = jest.fn();
jest.mock('@aglit-ai/public-api-client', () => ({
  createPublicApiClient: () => ({ invoke: (...args: unknown[]) => mockInvoke(...args) }),
}));
jest.mock('../../../config/api', () => ({ getRemotePublicApiAuthHeaders: () => ({}) }));
jest.mock('../../../config/api-auth-storage', () => ({
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT: 'test:credentials',
}));
jest.mock('../../../api/runtime-api', () => ({
  getRuntimeAPI: () => ({ getChat: (...args: unknown[]) => mockGetChat(...args) }),
}));
jest.mock('../../../stores/remoteRouteStore', () => ({
  useRemoteRouteStore: (selector: (state: object) => unknown) => selector({}),
}));
jest.mock('./miniChatNavigation', () => ({ closeMiniChat: jest.fn(), expandMiniChat: jest.fn() }));
jest.mock('./WebChatDock', () => ({
  WebChatDock: ({ chats }: { chats: MiniChatDescriptor[] }) => (
    <div aria-label="Open chats">
      {chats.map(chat => (
        <div key={chat.sessionId}>{chat.title}</div>
      ))}
    </div>
  ),
}));
const account = 'person';
const a: MiniChatDescriptor = {
  sessionId: 'a',
  agentId: 'agent-a',
  deviceId: 'a',
  workspaceId: 'team',
  title: 'First chat',
  participants: [],
};
const b = { ...a, sessionId: 'b', agentId: 'agent-b', deviceId: 'b', title: 'Second chat' };
const scope = [{ deviceId: b.deviceId!, workspaceId: b.workspaceId! }];
const response = (chat: MiniChatDescriptor) => ({
  success: true,
  conversation: {
    id: chat.sessionId,
    agentId: chat.agentId,
    sessionContext: { deviceId: chat.deviceId, workspaceId: chat.workspaceId },
  },
});
beforeEach(() => {
  localStorage.clear();
  mockInvoke.mockReset();
  mockGetChat.mockReset();
  useWebChatDockStore.setState({ accountScopeKey: account, chats: [a, b] });
});
it('presents the complete saved order once after cold refresh, without showing the selected employee first', async () => {
  let finish!: (value: unknown) => void;
  mockInvoke.mockResolvedValue({ chats: openedChatLayout([a, b]) });
  mockGetChat.mockReturnValue(
    new Promise(resolve => {
      finish = resolve;
    })
  );
  render(<UniversalChatDock accountScopeKey={account} authorizedScopes={scope} />);
  await waitFor(() => expect(mockGetChat).toHaveBeenCalledTimes(1));
  expect(screen.getByLabelText('Open chats').textContent).toBe('');
  await act(async () => finish(response(a)));
  await waitFor(() =>
    expect(screen.getByLabelText('Open chats').textContent).toBe('First chatSecond chat')
  );
});
it('waits for the account layout response before presenting a cached subset', async () => {
  useWebChatDockStore.setState({ chats: [b] });
  let finishLayout!: (value: unknown) => void;
  mockInvoke.mockReturnValue(
    new Promise(resolve => {
      finishLayout = resolve;
    })
  );
  mockGetChat.mockResolvedValue(response(a));
  render(<UniversalChatDock accountScopeKey={account} authorizedScopes={scope} />);
  expect(screen.getByLabelText('Open chats').textContent).toBe('');
  expect(mockGetChat).not.toHaveBeenCalled();
  await act(async () => finishLayout({ chats: openedChatLayout([a, b]) }));
  await waitFor(() =>
    expect(screen.getByLabelText('Open chats').textContent).toBe('First chatSecond chat')
  );
});
it('keeps existing windows mounted while focus revalidates access, then removes a rejected identity', async () => {
  mockInvoke.mockResolvedValue({ chats: openedChatLayout([a, b]) });
  mockGetChat.mockResolvedValue(response(a));
  render(<UniversalChatDock accountScopeKey={account} authorizedScopes={scope} />);
  await waitFor(() =>
    expect(screen.getByLabelText('Open chats').textContent).toBe('First chatSecond chat')
  );
  let finish!: (value: unknown) => void;
  mockGetChat.mockReturnValue(
    new Promise(resolve => {
      finish = resolve;
    })
  );
  act(() => window.dispatchEvent(new Event('focus')));
  expect(screen.getByLabelText('Open chats').textContent).toBe('First chatSecond chat');
  await act(async () => finish({ success: false }));
  await waitFor(() => expect(screen.getByLabelText('Open chats').textContent).toBe('Second chat'));
});
