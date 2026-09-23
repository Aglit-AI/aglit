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
