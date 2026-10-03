import type { SessionConversation } from '@aglit-ai/types';

let mockAccount = 'email:allen@aglit.ai';
let mockSelection = { enabled: true, deviceId: 'device-a', workspaceId: 'team-a' };
const mockChats: Array<Record<string, string>> = [];
let mockAccountListener: (
  state: { accountScopeKey: string },
  previous: { accountScopeKey: string }
) => void;
jest.mock('./webChatDockStore', () => ({
  useWebChatDockStore: {
    getState: () => ({ chats: mockChats, accountScopeKey: mockAccount }),
    subscribe: (listener: typeof mockAccountListener) => {
      mockAccountListener = listener;
    },
  },
}));
jest.mock('./remoteScopeStore', () => ({
  useRemoteScopeStore: { getState: () => mockSelection, subscribe: jest.fn() },
}));

import {
  selectScopedConversation,
  scopedConversationKey,
  useSessionConversationStore,
} from './sessionConversationStore';

const a = {
  deviceId: 'device-a',
  workspaceId: 'team-a',
  agentId: 'agent-a',
  sessionId: 'collision',
};
const b = { ...a, deviceId: 'device-b' };
const c = { ...a, workspaceId: 'team-b' };
const conversation = (scope: typeof a, content: string): SessionConversation =>
  ({
    id: scope.sessionId,
    agentId: scope.agentId,
    agentName: content,
    title: content,
    sessionPath: '/sessions/collision',
    startTime: new Date(),
    lastActivity: new Date(),
    sessionContext: { deviceId: scope.deviceId, workspaceId: scope.workspaceId },
    messages: [{ id: content, role: 'assistant', content, timestamp: new Date() }],
    toolExecutions: [],
  }) as SessionConversation;

beforeEach(() => {
  mockAccount = 'email:allen@aglit.ai';
  mockSelection = { enabled: true, deviceId: 'device-a', workspaceId: 'team-a' };
  mockChats.splice(0, mockChats.length, a, b, c);
  window.sessionStorage.clear();
  useSessionConversationStore.setState({ conversations: {}, hydratedAtBySessionId: {} });
});

it('keeps independent transcripts when colliding employee/team responses arrive after selection changes', () => {
  const store = useSessionConversationStore.getState();
  store.updateConversation(a.sessionId, conversation(a, 'A'));
  mockSelection = { enabled: true, deviceId: 'device-b', workspaceId: 'team-a' };
  store.updateConversation(b.sessionId, conversation(b, 'B'));
  store.updateConversation(c.sessionId, conversation(c, 'C delayed'));
  store.updateConversation(a.sessionId, conversation(a, 'A delayed'));
  expect(
    store
      .getConversation(a.sessionId, a)
      ?.messages.map(row => row.content)
      .sort()
  ).toEqual(['A', 'A delayed']);
  expect(store.getConversation(b.sessionId, b)?.messages.map(row => row.content)).toEqual(['B']);
  expect(store.getConversation(c.sessionId, c)?.messages.map(row => row.content)).toEqual([
    'C delayed',
  ]);
});

it('accepts exact legacy ownership without retargeting an unknown or different cache identity', () => {
  const known = conversation(a, 'known');
  expect(selectScopedConversation({ collision: known }, a.sessionId, a)).toBe(known);
  expect(selectScopedConversation({ collision: known }, b.sessionId, b)).toBeNull();
  expect(
    selectScopedConversation({ collision: { ...known, sessionContext: {} } }, a.sessionId, a)
  ).toBeNull();
});

it('clears snapshots on account switch and reloads only the account-scoped cache', () => {
  const store = useSessionConversationStore.getState();
  store.updateConversation(a.sessionId, conversation(a, 'Allen'));
  const key = scopedConversationKey(a.sessionId, a);
  window.sessionStorage.setItem(
    'aglit:session-conversation-cache:v4:email:allen@aglit.ai',
    JSON.stringify({
      conversations: { [key]: conversation(a, 'Restored Allen') },
      hydratedAtBySessionId: { [key]: 123 },
    })
  );
  const previous = mockAccount;
  mockAccount = 'email:brian@aglit.ai';
  mockAccountListener({ accountScopeKey: mockAccount }, { accountScopeKey: previous });
  expect(store.getConversation(a.sessionId, a)).toBeNull();
  mockAccount = previous;
  mockAccountListener({ accountScopeKey: previous }, { accountScopeKey: 'email:brian@aglit.ai' });
  expect(store.getConversation(a.sessionId, a)?.messages[0].content).toBe('Restored Allen');
});

it('rejects delayed hydration for an unowned scope after selection changes', () => {
  mockChats.splice(0, mockChats.length);
  mockSelection = { enabled: true, deviceId: 'device-b', workspaceId: 'team-a' };
  useSessionConversationStore.getState().updateConversation(a.sessionId, conversation(a, 'stale'));
  expect(useSessionConversationStore.getState().getConversation(a.sessionId, a)).toBeNull();
});
it('keeps voice messages and dialog snippets within their explicit chat identity', () => {
  const store = useSessionConversationStore.getState();
  store.updateConversation(a.sessionId, conversation(a, 'A'));
  store.updateConversation(b.sessionId, conversation(b, 'B'));
  store.appendMessage(
    a.sessionId,
    { id: 'voice-a', role: 'assistant', content: 'Voice A', timestamp: new Date() } as any,
    a
  );
  store.setLastDialogContent(b.sessionId, 'Only B snippet', { scope: b });
  expect(store.getConversation(a.sessionId, a)?.messages.map(row => row.content)).toEqual([
    'A',
    'Voice A',
  ]);
  expect(store.getConversation(b.sessionId, b)?.messages.map(row => row.content)).toEqual(['B']);
  expect(store.getConversation(b.sessionId, b)?.sessionContext.lastDialogContent).toBe(
    'Only B snippet'
  );
  expect(store.getConversation(a.sessionId, a)?.sessionContext.lastDialogContent).toBe('Voice A');
});
it('resolves a cached employee owner only from exact scope and refuses agent ambiguity', () => {
  const { selectEmployeeConversation } = jest.requireActual('./sessionConversationStore');
  const values = {
    first: conversation(a, 'A'),
    second: conversation(b, 'B'),
    duplicate: conversation(a, 'A'),
  };
  expect(selectEmployeeConversation(values, a.sessionId, a)?.agentId).toBe(a.agentId);
  expect(
    selectEmployeeConversation(values, a.sessionId, { ...a, workspaceId: 'unknown' })
  ).toBeNull();
  expect(
    selectEmployeeConversation(
      { ...values, another: conversation({ ...a, agentId: 'another' }, 'Other') },
      a.sessionId,
      a
    )
  ).toBeNull();
});

it('rejects a cache row indexed under the wrong session identity', () => {
  const wrong = { ...conversation(a, 'Wrong session'), id: 'other-session' };
  expect(selectScopedConversation({ [scopedConversationKey(a.sessionId, a)]: wrong }, a.sessionId, a)).toBeNull();
  expect(selectScopedConversation({ [a.sessionId]: wrong }, a.sessionId, a)).toBeNull();
});
