import { type MiniChatDescriptor, useWebChatDockStore } from './webChatDockStore';

jest.mock('../config/api-auth-storage', () => ({
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT: 'aglit:test-credentials-changed',
}));

const chat: MiniChatDescriptor = {
  sessionId: 'coordination', employeeId: 'employee', deviceId: 'device',
  taskId: 'task', ticketLabel: 'AGLE-66', title: 'Task chat',
  participants: [{ id: 'employee', name: 'Assistant' }],
};

beforeEach(() => {
  localStorage.clear();
  useWebChatDockStore.setState({ accountScopeKey: null, chats: [], viewedUpdates: {}, chatRevealRequest: null });
  useWebChatDockStore.getState().setAccountScope('email:allen@aglit.ai');
});

it('retains the task binding when a bulk open repeats a chat without task metadata', () => {
  const store = useWebChatDockStore.getState();
  store.openChat(chat);
  store.openChats([{ ...chat, taskId: null, ticketLabel: null }]);
  store.openChat({ ...chat, sessionId: 'execution' });
  expect(useWebChatDockStore.getState().chats).toHaveLength(1);
  expect(useWebChatDockStore.getState().chats[0]).toMatchObject({ sessionId: 'execution', taskId: 'task', ticketLabel: 'AGLE-66' });
});

it('retains that binding across saved-layout restoration', () => {
  const store = useWebChatDockStore.getState();
  store.openChat(chat);
  store.openChats([{ ...chat, taskId: null }]);
  store.setAccountScope(null);
  store.setAccountScope('email:allen@aglit.ai');
  store.openAttentionChat({ ...chat, sessionId: 'execution' }, { eventKey: 'event', occurredAt: Date.now() });
  expect(useWebChatDockStore.getState().chats).toHaveLength(1);
  expect(useWebChatDockStore.getState().chats[0].sessionId).toBe('coordination');
});

it('preserves known task bindings when applying a metadata-light account layout', () => {
  const store = useWebChatDockStore.getState();
  store.openChat(chat);
  store.replaceSavedChats([{ ...chat, taskId: null, ticketLabel: null }, { ...chat, sessionId: 'execution' }]);
  expect(useWebChatDockStore.getState().chats).toHaveLength(1);
  expect(useWebChatDockStore.getState().chats[0].taskId).toBe('task');
});

it('collapses restored sessions once their authenticated task bindings arrive', () => {
  const store = useWebChatDockStore.getState();
  const second = { ...chat, sessionId: 'execution', taskId: null };
  store.replaceSavedChats([{ ...chat, taskId: null }, second]);
  store.updateChat(chat, { taskId: 'task' });
  store.updateChat(second, { taskId: 'task' });
  expect(useWebChatDockStore.getState().chats).toHaveLength(1);
});

it('keeps unrelated owners and same-title conversations separate', () => {
  const store = useWebChatDockStore.getState();
  store.openChats([chat, { ...chat, deviceId: 'other-device' }, { ...chat, employeeId: 'other-employee' }, { ...chat, sessionId: 'unrelated', taskId: 'other-task' }]);
  expect(useWebChatDockStore.getState().chats).toHaveLength(4);
});
