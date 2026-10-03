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
      updateChat: (id: string, patch: any) => {
        mockChats = mockChats.map(chat => (chat.sessionId === id ? { ...chat, ...patch } : chat));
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
          sessionContext: { taskId: 'task' },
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
