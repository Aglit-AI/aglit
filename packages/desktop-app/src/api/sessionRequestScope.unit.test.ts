import { bindSessionRequestDevice, readSessionRequestBinding } from './sessionRequestScope';
const mockChats: any[] = [];
const mockConversations: Record<string, any> = {};
jest.mock('../stores/webChatDockStore', () => ({
  useWebChatDockStore: { getState: () => ({ chats: mockChats }) },
}));
jest.mock('../stores/sessionConversationStore', () => ({
  useSessionConversationStore: {
    getState: () => ({ getConversation: (id: string) => mockConversations[id] }),
  },
}));
beforeEach(() => {
  mockChats.length = 0;
  for (const key of Object.keys(mockConversations)) delete mockConversations[key];
});
it('pins messages, tool calls, history and assets to the upfront persisted binding', () => {
  mockChats.push({
    sessionId: 'chat',
    agentId: 'mike',
    deviceId: 'mike-device',
    workspaceId: 'team',
  });
  for (const route of [
    '/chats/chat',
    '/providers/codex/stream',
    '/agents/mike/tools/execute',
    '/session-assets/mike/chat/proof.png',
  ]) {
    expect(bindSessionRequestDevice(route, 'chat')).toContain('deviceId=mike-device');
  }
});
it('keeps the persisted device after transcript eviction or stale cached metadata', () => {
  mockChats.push({ sessionId: 'chat', agentId: 'mike', deviceId: 'mike-device' });
  mockConversations.chat = { sessionContext: { deviceId: 'agle-device' } };
  expect(readSessionRequestBinding('chat')?.deviceId).toBe('mike-device');
  delete mockConversations.chat;
  expect(readSessionRequestBinding('chat')?.deviceId).toBe('mike-device');
});
it('uses authoritative saved history when no dock descriptor exists', () => {
  mockConversations.chat = { agentId: 'mike', sessionContext: { deviceId: 'mike-device' } };
  expect(bindSessionRequestDevice('/chats/chat', 'chat')).toContain('deviceId=mike-device');
});
it('does not silently assign an unscoped old chat to the selected employee', () => {
  mockChats.push({ sessionId: 'chat', agentId: 'mike' });
  expect(() => bindSessionRequestDevice('/chats/chat', 'chat')).toThrow('no saved device');
});
it('preserves explicit participant scope and leaves new-chat creation unbound', () => {
  expect(bindSessionRequestDevice('/stream?deviceId=participant', 'chat')).toBe(
    '/stream?deviceId=participant'
  );
  expect(bindSessionRequestDevice('/chats', null)).toBe('/chats');
});

it('honors an explicit owner when an old dock descriptor has no device and history was evicted', () => {
  mockChats.push({ sessionId: 'chat', agentId: 'mike' });
  expect(bindSessionRequestDevice('/tools/execute?deviceId=mike-device', 'chat')).toBe(
    '/tools/execute?deviceId=mike-device'
  );
});
it('requires explicit scope instead of choosing the first colliding owner', () => {
  mockChats.push(
    { sessionId: 'collision', deviceId: 'one', workspaceId: 'team' },
    { sessionId: 'collision', deviceId: 'two', workspaceId: 'team' }
  );
  expect(() => readSessionRequestBinding('collision')).toThrow('Explicit chat scope');
  expect(
    bindSessionRequestDevice('/chats/collision?deviceId=two&workspaceId=team', 'collision')
  ).toBe('/chats/collision?deviceId=two&workspaceId=team');
});
