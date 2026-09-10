import { resolveTaskChatReturn, type TaskChatReturn } from './taskChatReturnStore';

const context: TaskChatReturn = {
  collection: { deviceId: 'manager', workspaceId: 'workspace', agentId: 'manager-agent' },
  chat: {
    deviceId: 'mike',
    workspaceId: 'workspace',
    agentId: 'mike-agent',
    sessionId: 'original-chat',
  },
};
const key = 'aglit:tasks:chat-return:v1';
const reloadStore = () => {
  jest.resetModules();
  return (require('./taskChatReturnStore') as typeof import('./taskChatReturnStore'))
    .useTaskChatReturnStore;
};

beforeEach(() => {
  jest.restoreAllMocks();
  window.sessionStorage.clear();
});

it('returns the canonical manager collection for the exact employee chat', () => {
  expect(resolveTaskChatReturn(context, context.chat)).toEqual(context.collection);
});

it.each(['deviceId', 'workspaceId', 'agentId', 'sessionId'] as const)(
  'does not redirect another %s using a prior task return destination',
  field => {
    expect(resolveTaskChatReturn(context, { ...context.chat, [field]: 'unrelated' })).toBeNull();
    expect(resolveTaskChatReturn(context, { ...context.chat, [field]: null })).toBeNull();
  }
);

it('does not infer a destination without explicit return context', () => {
  expect(resolveTaskChatReturn(null, context.chat)).toBeNull();
});

it('preserves exact chat and collection identities across a reload', () => {
  reloadStore().getState().setContext(context);
  expect(resolveTaskChatReturn(reloadStore().getState().context, context.chat)).toEqual(
    context.collection
  );
});

it.each([
  'bad json',
  '{}',
  'null',
  JSON.stringify({ ...context, chat: { ...context.chat, sessionId: null } }),
  JSON.stringify({ ...context, collection: { ...context.collection, workspaceId: 'other' } }),
])('ignores malformed or cross-workspace context: %s', value => {
  window.sessionStorage.setItem(key, value);
  expect(reloadStore().getState().context).toBeNull();
});

it('keeps return navigation usable when persistence is blocked', () => {
  const store = reloadStore();
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  store.getState().setContext(context);
  expect(resolveTaskChatReturn(store.getState().context, context.chat)).toEqual(context.collection);
});
