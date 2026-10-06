/** @jest-environment node */
import 'reflect-metadata';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DurablePendingUserMessageStore } from './durable-pending-user-message-store';
import { appendSessionTimelineEntry, readRecentSessionTimelineEntries } from './session-timeline-log';
import { CodexNativeConversation } from '../provider/codex-native-invocation';
import { canQueuePendingTodoFollowUp, queuePendingTodoFollowUp,
  PENDING_TODO_FOLLOW_UP, TODO_AUTOMATION_SOURCE } from './pending-todo-follow-up';

describe('ordinary native turn pending-todo continuation', () => {
  let dir: string;
  let store: DurablePendingUserMessageStore;
  const conversations: CodexNativeConversation[] = [];
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-follow-up-'));
    store = new DurablePendingUserMessageStore(path.join(dir, 'outbox'));
    store.setNativeUserInput('chat', true);
    input('Finish the task');
  });
  afterEach(() => {
    conversations.splice(0).forEach(value => value.stop());
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const input = (content: string) => appendSessionTimelineEntry(dir, {
    role: 'user', content, timestamp: new Date().toISOString(),
    metadata: { author: { kind: 'user', id: 'owner@example.com', displayName: 'Owner' } },
  });
  const todos = (ids: string[], status = 'pending') => fs.writeFileSync(path.join(dir, 'todo-list.json'),
    JSON.stringify({ items: ids.map(id => ({ id, type: 'todo', status, content: id })) }));
  const emit = jest.fn();
  const queue = () => queuePendingTodoFollowUp({ agentId: 'agent', sessionId: 'chat', sessionPath: dir,
    mailbox: { hasPending: id => store.hasPending(id),
      queue: (id, message, options) => { store.queue(id, { message, ...options }); } }, emit });
  const acknowledge = () => {
    for (const entry of store.peekNativeUserEntries('chat')) {
      store.acknowledgeNativeUserEntry('chat', entry.idempotencyKey!, entry.message);
    }
  };
  const reminders = () => readRecentSessionTimelineEntries(dir, { limit: 32, newestFirst: false })
    .filter(entry => entry.metadata?.source === TODO_AUTOMATION_SOURCE);

  it('persists exact visible wording and distinct automation attribution, with native sender context', () => {
    todos(['one']);
    expect(queue()).toBe(true);
    const entry = reminders()[0];
    expect(entry.content).toBe(PENDING_TODO_FOLLOW_UP);
    expect(entry.metadata?.author).toEqual({ kind: 'agent', id: 'task-automation',
      displayName: 'Task Automation', role: 'automation' });
    const outbox = store.peekNativeUserEntries('chat')[0];
    expect(outbox.displayMessage).toBe(PENDING_TODO_FOLLOW_UP);
    expect(outbox.message).toContain('"name":"Task Automation"');
    expect(outbox.message).not.toContain('owner@example.com');
    expect(outbox.idempotencyKey).toBe((entry.metadata as Record<string, unknown>)?.clientMessageId);
    expect(store.peekNativeUserEntries('other-chat')).toEqual([]);
  });

  it.each(['completed', 'cancelled'])('does not remind for %s todos', status => {
    todos(['one'], status);
    expect(queue()).toBe(false);
    expect(reminders()).toHaveLength(0);
  });
  it('does not treat a queued message as a todo or overtake human input', () => {
    fs.writeFileSync(path.join(dir, 'todo-list.json'), JSON.stringify({ items: [
      { id: 'message', type: 'message', status: 'pending' },
    ] }));
    expect(queue()).toBe(false);
    todos(['one']);
    store.queue('chat', { message: 'Stop', idempotencyKey: 'user-stop' });
    expect(queue()).toBe(false);
  });
  it('deduplicates replay, requires actual resolution, and caps reminders across fresh owners', () => {
    todos(['one', 'two', 'three', 'four']);
    expect(queue()).toBe(true);
    acknowledge();
    expect(queue()).toBe(false);
    todos(['one', 'two', 'three', 'four'], 'in_progress');
    expect(queue()).toBe(false);
    todos(['one', 'two', 'three']);
    expect(queue()).toBe(true);
    acknowledge();
    todos(['one', 'two']);
    expect(queue()).toBe(true);
    acknowledge();
    todos(['one']);
    expect(queue()).toBe(false);
    expect(reminders()).toHaveLength(3);
    input('Continue please');
    expect(queue()).toBe(true);
  });
  it.each(['userStopped', 'released', 'paused', 'awaitingInput', 'pendingApproval',
    'pendingTool', 'subInvocation'] as const)('respects %s independently', key => {
    const state = { userStopped: false, released: false, paused: false, awaitingInput: false,
      pendingApproval: false, pendingTool: false, subInvocation: false };
    expect(canQueuePendingTodoFollowUp(state)).toBe(true);
    expect(canQueuePendingTodoFollowUp({ ...state, [key]: true })).toBe(false);
  });
  it('continues the exact existing native thread once, then stops on no progress', async () => {
    todos(['one']);
    const requests: any[] = [];
    const finish = jest.fn();
    let turnNumber = 0;
    const conversation = new CodexNativeConversation({ sessionId: 'chat',
      input: { prompt: 'Finish task', resumeSessionId: 'original-thread' }, mailbox: store,
      onTurnCompleted: async () => { queue(); }, emit: jest.fn(), finish,
      write: request => {
        requests.push(request);
        if (!request.id) return;
        const result = request.method?.startsWith('thread/')
          ? { thread: { id: 'original-thread', turns: [] } }
          : request.method === 'turn/start' ? { turn: { id: 'turn-' + ++turnNumber } } : {};
        queueMicrotask(() => conversation.receive({ id: request.id, result }));
      },
    });
    conversations.push(conversation);
    await conversation.start();
    const end = (id: string) => conversation.receive({ method: 'turn/completed',
      params: { turn: { id, status: 'completed' } } });
    end('turn-1');
    end('turn-1');
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(finish).not.toHaveBeenCalled();
    const starts = requests.filter(value => value.method === 'turn/start');
    expect(starts).toHaveLength(2);
    expect(starts[1].params.threadId).toBe('original-thread');
    expect(starts[1].params.input[0].text).toContain(PENDING_TODO_FOLLOW_UP);
    const message = store.peekNativeUserEntries('chat')[0];
    conversation.receive({ method: 'item/completed', params: { item: { type: 'userMessage',
      clientId: message.idempotencyKey, content: [{ type: 'text', text: message.message }] } } });
    end('turn-2');
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(finish).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledWith(false);
    expect(reminders()).toHaveLength(1);
    expect(requests.filter(value => value.method === 'thread/resume')).toHaveLength(1);
  });
});