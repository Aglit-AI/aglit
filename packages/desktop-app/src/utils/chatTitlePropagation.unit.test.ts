import { propagateChatTitle } from './chatTitlePropagation';
let mockConversations: any;
let mockSummaries: any[];
let mockChats: any[];
jest.mock('../stores/sessionConversationStore', () => ({
  useSessionConversationStore: {
    getState: () => ({
      conversations: mockConversations,
      updateConversation: (id: string, value: unknown) => {
        mockConversations[id] = value;
      },
    }),
  },
}));
jest.mock('../stores/sessionHistoryStore', () => ({
  useSessionHistoryStore: {
    setState: (update: any) => {
      mockSummaries = update({ summaries: mockSummaries }).summaries;
    },
  },
}));
jest.mock('../stores/webChatDockStore', () => ({
  useWebChatDockStore: {
    getState: () => ({
      chats: mockChats,
      updateChat: (identity: any, patch: any) => {
        mockChats = mockChats.map(chat =>
          chat.sessionId === identity.sessionId &&
          chat.agentId === identity.agentId &&
          chat.deviceId === identity.deviceId &&
          chat.workspaceId === identity.workspaceId
            ? { ...chat, ...patch }
            : chat
        );
      },
    }),
    setState: (update: any) => {
      mockChats = update({ chats: mockChats }).chats;
    },
  },
}));
describe('immediate canonical title propagation', () => {
  it('updates open sessions and recents for the same task scope, preserving transcript and other devices', () => {
    mockChats = [
      {
        sessionId: 'one',
        agentId: 'owner',
        taskId: 'task',
        deviceId: 'device',
        workspaceId: 'workspace',
        title: 'Old',
      },
      {
        sessionId: 'two',
        agentId: 'owner',
        taskId: 'task',
        deviceId: 'device',
        workspaceId: 'workspace',
        title: 'Old',
      },
      {
        sessionId: 'other',
        agentId: 'owner',
        taskId: 'task',
        deviceId: 'other-device',
        workspaceId: 'workspace',
        title: 'Untouched',
      },
    ];
    mockConversations = Object.fromEntries(
      mockChats.map(chat => [
        chat.sessionId,
        {
          id: chat.sessionId,
          agentId: chat.agentId,
          title: chat.title,
          messages: ['keep'],
          sessionContext: {
            taskId: 'task',
            deviceId: chat.deviceId,
            workspaceId: chat.workspaceId,
          },
        },
      ])
    );
    mockSummaries = Object.values(mockConversations);
    propagateChatTitle('one', 'owner', 'Renamed', 'task');
    expect(mockChats.map(chat => chat.title)).toEqual(['Renamed', 'Renamed', 'Untouched']);
    expect(mockSummaries.map(chat => chat.title)).toEqual(['Renamed', 'Renamed', 'Untouched']);
    expect(mockConversations.two).toMatchObject({
      title: 'Renamed',
      messages: ['keep'],
      sessionContext: {
        taskId: 'task',
        taskTitle: 'Renamed',
        taskName: 'Renamed',
        titleSource: 'explicit',
      },
    });
    expect(mockConversations.other.title).toBe('Untouched');
  });
  it('ignores the same session belonging to another agent', () => {
    mockChats = [{ sessionId: 'one', agentId: 'other', title: 'Untouched' }];
    mockConversations = { one: { id: 'one', agentId: 'other', title: 'Untouched' } };
    mockSummaries = [mockConversations.one];
    propagateChatTitle('one', 'owner', 'Renamed');
    expect(mockConversations.one.title).toBe('Untouched');
    expect(mockChats[0].title).toBe('Untouched');
    expect(mockSummaries[0].title).toBe('Untouched');
  });
});
it('renames only the specified scope when the same agent/session exists on another team', () => {
  const a = {
    sessionId: 'same',
    agentId: 'owner',
    deviceId: 'device',
    workspaceId: 'one',
    title: 'A',
  };
  const b = { ...a, workspaceId: 'two', title: 'B' };
  mockChats = [a, b];
  mockConversations = {
    a: {
      id: 'same',
      agentId: 'owner',
      title: 'A',
      sessionContext: { deviceId: 'device', workspaceId: 'one' },
    },
    b: {
      id: 'same',
      agentId: 'owner',
      title: 'B',
      sessionContext: { deviceId: 'device', workspaceId: 'two' },
    },
  };
  mockSummaries = Object.values(mockConversations);
  propagateChatTitle('same', 'owner', 'Renamed', null, a);
  expect(mockChats.map(chat => chat.title)).toEqual(['Renamed', 'B']);
  expect(mockSummaries.map(chat => chat.title)).toEqual(['Renamed', 'B']);
  expect(mockConversations.b.title).toBe('B');
});

it('honors explicit scope without an expanded chat dock entry', () => {
  mockChats = [];
  mockConversations = {
    own: {
      id: 'same',
      agentId: 'owner',
      title: 'A',
      sessionContext: { deviceId: 'device', workspaceId: 'one' },
    },
    other: {
      id: 'same',
      agentId: 'owner',
      title: 'B',
      sessionContext: { deviceId: 'device', workspaceId: 'two' },
    },
    unknown: { id: 'same', agentId: 'owner', title: 'Unknown', sessionContext: {} },
  };
  mockSummaries = Object.values(mockConversations);
  propagateChatTitle('same', 'owner', 'Renamed', null, { deviceId: 'device', workspaceId: 'one' });
  expect(mockSummaries.map(row => row.title)).toEqual(['Renamed', 'B', 'Unknown']);
  expect(mockConversations.other.title).toBe('B');
  expect(mockConversations.unknown.title).toBe('Unknown');
  expect(mockConversations.same.title).toBe('Renamed');
});
