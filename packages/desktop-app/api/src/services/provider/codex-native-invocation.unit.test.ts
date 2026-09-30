/** @jest-environment node */
import 'reflect-metadata';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DurablePendingUserMessageStore } from '../chat/pending-user-message-service';
import { CodexNativeConversation } from './codex-native-invocation';

const original =
  "Make sure the task rehaul also makes it easy to initalizeProject instead of intialize task btw. Ideally there's ana ction to also mark as subtask. Though just curious-- is it doing it on the p1_employee or p1_task tool...? Or both?";
const flush = async () => {
  for (let index = 0; index < 10; index++) await Promise.resolve();
};

describe('native user-message delivery', () => {
  let dir: string;
  const conversations: CodexNativeConversation[] = [];
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-user-input-'));
  });
  afterEach(() => {
    conversations.splice(0).forEach(conversation => conversation.stop());
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const setup = (options: { history?: any[]; resume?: string; message?: string } = {}) => {
    const store = new DurablePendingUserMessageStore(dir);
    const message = options.message ?? original;
    store.setNativeUserInput('mike', true);
    store.queue('mike', { message, idempotencyKey: 'allen-1', queuedAt: 1 });
    const requests: any[] = [];
    const events: any[] = [];
    const finish = jest.fn();
    const conversation = new CodexNativeConversation({
      sessionId: 'mike',
      input: { prompt: 'Continue task', resumeSessionId: options.resume },
      mailbox: store,
      emit: event => events.push(event),
      finish,
      write: request => {
        requests.push(request);
        if (!request.method || !request.id) return;
        let result: any = {};
        if (request.method.startsWith('thread/')) {
          result = { thread: { id: 'thread-1', turns: options.history ?? [] } };
        } else if (request.method === 'turn/start') result = { turn: { id: 'turn-1' } };
        else if (request.method === 'turn/steer') result = { turnId: 'turn-1' };
        queueMicrotask(() => conversation.receive({ id: request.id, result }));
      },
    });
    conversations.push(conversation);
    return { store, conversation, requests, events, finish, message };
  };

  it('preserves the incident message outside tool output and acknowledges only the exact native item', async () => {
    const { store, conversation, requests } = setup();
    await conversation.start();
    const steer = requests.find(request => request.method === 'turn/steer');
    expect(steer.params.input).toEqual([{ type: 'text', text: original, text_elements: [] }]);
    expect(steer.params.clientUserMessageId).toBe('allen-1');
    // The same agent slicing tool output to 450 chars cannot remove native input.
    expect(store.consumeAll('mike')).toEqual([]);
    expect(store.peekNativeUserEntries('mike')).toHaveLength(1);
    conversation.receive({
      method: 'item/started',
      params: {
        item: {
          type: 'userMessage',
          clientId: 'allen-1',
          content: [{ type: 'text', text: original, text_elements: [] }],
        },
      },
    });
    expect(store.hasPending('mike')).toBe(true);
    conversation.receive({
      method: 'item/completed',
      params: {
        item: {
          type: 'userMessage',
          clientId: 'allen-1',
          content: [{ type: 'text', text: original, text_elements: [] }],
        },
      },
    });
    expect(store.hasPending('mike')).toBe(false);
  });

  it('fails closed on a clipped native confirmation and retains the full original for recovery', async () => {
    const { store, conversation, finish, events } = setup();
    await conversation.start();
    conversation.receive({
      method: 'item/completed',
      params: {
        item: {
          type: 'userMessage',
          clientId: 'allen-1',
          content: [{ type: 'text', text: original.slice(0, 84), text_elements: [] }],
        },
      },
    });
    expect(store.peekNativeUserEntries('mike')[0].message).toBe(original);
    expect(finish).toHaveBeenCalledWith(true);
    expect(events.some(event => event.type === 'turn.failed')).toBe(true);
  });

  it('preserves Unicode, whitespace, NUL and a message larger than existing recovery and tool budgets', async () => {
    const message = ' \n' + '全文🙂\u0000'.repeat(120_000) + '\nEND OF USER MESSAGE  ';
    const { conversation, requests, store } = setup({ message });
    await conversation.start();
    const input = requests.find(request => request.method === 'turn/steer').params.input[0].text;
    expect(input).toBe(message);
    expect(store.peekNativeUserEntries('mike')[0].message).toBe(message);
  });

  it('recovers acceptance before an API restart without resending the user message', async () => {
    const { conversation, requests, store } = setup({
      resume: 'thread-1',
      history: [
        {
          items: [
            {
              type: 'userMessage',
              clientId: 'allen-1',
              content: [{ type: 'text', text: original, text_elements: [] }],
            },
          ],
        },
      ],
    });
    await conversation.start();
    expect(requests.some(request => request.method === 'thread/resume')).toBe(true);
    expect(requests.some(request => request.method === 'turn/steer')).toBe(false);
    expect(store.hasPending('mike')).toBe(false);
  });

  it('keeps employee coordination on the tool channel and human messages ordered in the native outbox', async () => {
    const { store, conversation, requests } = setup();
    store.queue('mike', { message: 'Employee update', source: 'agent_coordination', queuedAt: 2 });
    store.queue('mike', {
      message: 'Second human message',
      idempotencyKey: 'allen-2',
      queuedAt: 3,
    });
    expect(store.consumeAll('mike').map(entry => entry.message)).toEqual(['Employee update']);
    await conversation.start();
    expect(
      requests
        .filter(request => request.method === 'turn/steer')
        .map(request => request.params.input[0].text)
    ).toEqual([original, 'Second human message']);
    expect(store.peekNativeUserEntries('mike')).toHaveLength(2);
    await flush();
  });
});
