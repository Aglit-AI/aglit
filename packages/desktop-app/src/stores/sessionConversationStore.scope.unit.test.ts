import type { SessionConversation } from '@aglit-ai/types';

let mockAccount = 'email:allen@aglit.ai';
let mockSelection = { enabled: true, deviceId: 'device-a', workspaceId: 'team-a' };
const mockChats: Array<Record<string, string>> = [];
let mockScopeListener: (state: typeof mockSelection, previous: typeof mockSelection) => void;
let mockAccountListener: (
  state: { accountScopeKey: string; chats?: Array<Record<string, string>> },
  previous: { accountScopeKey: string; chats?: Array<Record<string, string>> }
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
  useRemoteScopeStore: {
    getState: () => mockSelection,
    subscribe: (listener: typeof mockScopeListener) => {
      mockScopeListener = listener;
    },
  },
}));

import {
  selectScopedConversation,
  scopedConversationKey,
  useSessionConversationStore,
} from './sessionConversationStore';
import {
  appendNewChatLaunchMessage,
  markNewChatLaunchMessageSent,
} from '../utils/newChatLaunchMessage';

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

it('shows the first launch turn in its exact scope before any hydration or model reply', () => {
  const input = { ...a, message: 'My first message', attachments: [] };
  const id = appendNewChatLaunchMessage(input);
  const store = useSessionConversationStore.getState();
  expect(selectScopedConversation(store.conversations, a.sessionId, a)?.messages[0]).toMatchObject({
    content: 'My first message',
    role: 'user',
    status: 'queued',
    clientMessageId: id,
  });
  expect(selectScopedConversation(store.conversations, a.sessionId, b)).toBeNull();
  markNewChatLaunchMessageSent(input, id);
  expect(store.getConversation(a.sessionId, a)?.messages[0].status).toBe('sent');
  store.updateConversation(a.sessionId, { ...conversation(a, 'empty hydrate'), messages: [] });
  expect(store.getConversation(a.sessionId, a)?.messages.map(message => message.content)).toEqual([
    'My first message',
  ]);
  store.updateConversation(a.sessionId, {
    ...conversation(a, 'server echo'),
    messages: [
      {
        clientMessageId: id,
        role: 'user',
        content: input.message,
        status: 'sent',
        timestamp: new Date(),
      },
    ],
  });
  expect(store.getConversation(a.sessionId, a)?.messages).toHaveLength(1);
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
  expect(
    selectScopedConversation({ [scopedConversationKey(a.sessionId, a)]: wrong }, a.sessionId, a)
  ).toBeNull();
  expect(selectScopedConversation({ [a.sessionId]: wrong }, a.sessionId, a)).toBeNull();
});

it('removes the bare alias for colliding owners and cannot recreate it on later hydration', () => {
  mockChats.splice(0, mockChats.length);
  mockSelection = { enabled: false, deviceId: 'device-a', workspaceId: 'team-a' };
  const store = useSessionConversationStore.getState();
  useSessionConversationStore.setState({
    conversations: { collision: conversation(a, 'Legacy A') },
  });
  store.updateConversation(b.sessionId, conversation(b, 'B'));
  expect(useSessionConversationStore.getState().conversations.collision).toBeUndefined();
  expect(store.getConversation(a.sessionId)).toBeNull();
  expect(store.getConversation(a.sessionId, a)?.messages[0].content).toBe('Legacy A');
  expect(store.getConversation(b.sessionId, b)?.messages[0].content).toBe('B');
  store.updateConversation(a.sessionId, conversation(a, 'A again'));
  expect(useSessionConversationStore.getState().conversations.collision).toBeUndefined();
  expect(store.getConversation(a.sessionId)).toBeNull();
  expect(store.getConversation(b.sessionId, b)?.messages[0].content).toBe('B');
});

it('prunes an outgoing employee alias on selection change while retaining its scoped transcript', () => {
  mockSelection = { enabled: false, deviceId: 'device-a', workspaceId: 'team-a' };
  mockChats.splice(0, mockChats.length, a);
  const store = useSessionConversationStore.getState();
  store.updateConversation(a.sessionId, conversation(a, 'A'));
  expect(useSessionConversationStore.getState().conversations.collision?.messages[0].content).toBe(
    'A'
  );
  const previous = mockSelection;
  mockSelection = { enabled: true, deviceId: 'device-b', workspaceId: 'team-b' };
  // The getter denies a mismatched alias even before the selection subscription prunes it.
  expect(store.getConversation(a.sessionId)).toBeNull();
  mockScopeListener(mockSelection, previous);
  expect(useSessionConversationStore.getState().conversations.collision).toBeUndefined();
  expect(store.getConversation(a.sessionId, a)?.messages[0].content).toBe('A');
  store.updateConversation(a.sessionId, conversation(a, 'A delayed'));
  expect(useSessionConversationStore.getState().conversations.collision).toBeUndefined();
  expect(
    store
      .getConversation(a.sessionId, a)
      ?.messages.map(row => row.content)
      .sort()
  ).toEqual(['A', 'A delayed']);
});

it('denies a bare alias for colliding agents on the same device and team', () => {
  const otherAgent = { ...a, agentId: 'other-agent' };
  mockChats.splice(0, mockChats.length, a, otherAgent);
  const store = useSessionConversationStore.getState();
  store.updateConversation(a.sessionId, conversation(a, 'Agent A'));
  store.updateConversation(a.sessionId, conversation(otherAgent, 'Other agent'));
  expect(store.getConversation(a.sessionId)).toBeNull();
  expect(useSessionConversationStore.getState().conversations.collision).toBeUndefined();
  expect(store.getConversation(a.sessionId, a)?.messages[0].content).toBe('Agent A');
  expect(store.getConversation(a.sessionId, otherAgent)?.messages[0].content).toBe('Other agent');
});

it('removes the alias immediately when a colliding dock identity opens before hydration', () => {
  mockSelection = { enabled: false, deviceId: 'device-a', workspaceId: 'team-a' };
  mockChats.splice(0, mockChats.length, a);
  const store = useSessionConversationStore.getState();
  store.updateConversation(a.sessionId, conversation(a, 'A'));
  expect(useSessionConversationStore.getState().conversations.collision).toBeDefined();
  const previous = [...mockChats];
  mockChats.push(b);
  mockAccountListener(
    { accountScopeKey: mockAccount, chats: mockChats },
    { accountScopeKey: mockAccount, chats: previous }
  );
  expect(useSessionConversationStore.getState().conversations.collision).toBeUndefined();
  expect(store.getConversation(a.sessionId)).toBeNull();
  expect(store.getConversation(a.sessionId, a)?.messages[0].content).toBe('A');
});

it('exposes no bare alias to any remote reader even before a second owner hydrates', () => {
  mockChats.splice(0, mockChats.length, a);
  const store = useSessionConversationStore.getState();
  store.updateConversation(a.sessionId, conversation(a, 'A'));
  expect(useSessionConversationStore.getState().conversations.collision).toBeUndefined();
  expect(store.getConversation(a.sessionId)).toBeNull();
  expect(store.getConversation(a.sessionId, a)?.messages[0].content).toBe('A');
});
