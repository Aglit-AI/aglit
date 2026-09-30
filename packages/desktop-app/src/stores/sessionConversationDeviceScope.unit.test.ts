const mockChats: Array<{ sessionId: string; deviceId: string }> = [];
jest.mock('./webChatDockStore', () => ({
  useWebChatDockStore: { getState: () => ({ chats: mockChats }) },
}));
import { useRemoteScopeStore } from './remoteScopeStore';
import {
  mergeConversationPreservingLocalState,
  useSessionConversationStore,
} from './sessionConversationStore';
const conversation = (deviceId: string, text: string): any => ({
  id: 'same-session',
  agentId: 'mike',
  agentName: 'Mike',
  sessionPath: '',
  startTime: new Date(),
  lastActivity: new Date(),
  title: text,
  messages: [{ id: text, role: 'user', content: text, timestamp: new Date() }],
  toolExecutions: [],
  sessionContext: { deviceId },
});
afterEach(() => {
  mockChats.length = 0;
  useRemoteScopeStore.setState({ enabled: false, deviceId: null });
  useSessionConversationStore.setState({ conversations: {}, hydratedAtBySessionId: {} });
});
it('does not merge cloned session IDs from different devices', () => {
  const result = mergeConversationPreservingLocalState(
    conversation('agle', 'wrong-device'),
    conversation('mike', 'correct-device')
  );
  expect(result.messages.map(message => message.content)).toEqual(['correct-device']);
});
it('clears old device cache and rejects late hydration after navigation', () => {
  useRemoteScopeStore.setState({ enabled: true, deviceId: 'agle' });
  useSessionConversationStore
    .getState()
    .updateConversation('same-session', conversation('agle', 'old'));
  useRemoteScopeStore.setState({ deviceId: 'mike' });
  expect(useSessionConversationStore.getState().conversations['same-session']).toBeUndefined();
  useSessionConversationStore
    .getState()
    .updateConversation('same-session', conversation('agle', 'late'));
  expect(useSessionConversationStore.getState().conversations['same-session']).toBeUndefined();
  useSessionConversationStore
    .getState()
    .updateConversation('same-session', conversation('mike', 'correct'));
  expect(useSessionConversationStore.getState().conversations['same-session'].title).toBe(
    'correct'
  );
});

it('retains and hydrates a Mike dock chat while Agle is selected', () => {
  mockChats.push({ sessionId: 'same-session', deviceId: 'mike' });
  useRemoteScopeStore.setState({ enabled: true, deviceId: 'mike' });
  const store = useSessionConversationStore.getState();
  store.updateConversation('same-session', conversation('mike', 'before switch'));
  useRemoteScopeStore.setState({ deviceId: 'agle' });
  expect(store.getConversation('same-session')?.sessionContext.deviceId).toBe('mike');
  store.updateConversation('same-session', conversation('mike', 'after switch'));
  expect(store.getConversation('same-session')?.title).toBe('after switch');
  // The selected device cannot overwrite the separately owned dock session.
  store.updateConversation('same-session', conversation('agle', 'wrong owner'));
  expect(store.getConversation('same-session')?.title).toBe('after switch');
});
it('hydrates a restored owner-bound dock chat with no cached transcript', () => {
  mockChats.push({ sessionId: 'same-session', deviceId: 'mike' });
  useRemoteScopeStore.setState({ enabled: true, deviceId: 'agle' });
  const store = useSessionConversationStore.getState();
  store.updateConversation('same-session', conversation('mike', 'restored'));
  expect(store.getConversation('same-session')?.agentId).toBe('mike');
  expect(store.getConversation('same-session')?.sessionContext.deviceId).toBe('mike');
});
