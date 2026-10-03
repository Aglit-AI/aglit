import type { MiniChatDescriptor } from '../stores/webChatDockStore';
import { retainChatOnEmployeeSwitch } from './retainChatOnEmployeeSwitch';

const chat: MiniChatDescriptor = {
  sessionId: 'chat-a',
  agentId: 'agent-a',
  deviceId: 'device-a',
  workspaceId: 'workspace-a',
  title: 'Open chat',
  participants: [{ id: 'agent-a', name: 'A' }],
};

describe('retainChatOnEmployeeSwitch', () => {
  it('keeps the active chat with its original owner when another employee is selected', () => {
    const openChat = jest.fn();

    retainChatOnEmployeeSwitch(chat, 'chat-a', 'device-b', openChat);

    expect(openChat).toHaveBeenCalledWith(chat);
    expect(openChat.mock.calls[0][0]).toMatchObject({
      deviceId: 'device-a',
      workspaceId: 'workspace-a',
    });
  });

  it.each([
    ['the same employee', chat, 'chat-a', 'device-a'],
    ['another active chat', chat, 'chat-b', 'device-b'],
    ['no active chat', chat, null, 'device-b'],
    ['an unscoped chat', { ...chat, workspaceId: null }, 'chat-a', 'device-b'],
  ])('does not register %s', (_description, descriptor, sessionId, deviceId) => {
    const openChat = jest.fn();

    retainChatOnEmployeeSwitch(descriptor, sessionId, deviceId, openChat);

    expect(openChat).not.toHaveBeenCalled();
  });
});

it('retains a chat when switching teams on the same device', () => {
  const openChat = jest.fn();
  retainChatOnEmployeeSwitch(chat, chat.sessionId, chat.deviceId!, openChat, 'workspace-b');
  expect(openChat).toHaveBeenCalledWith(chat);
  openChat.mockClear();
  retainChatOnEmployeeSwitch(chat, chat.sessionId, chat.deviceId!, openChat, chat.workspaceId);
  expect(openChat).not.toHaveBeenCalled();
});
