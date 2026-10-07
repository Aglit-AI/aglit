/** @jest-environment node */
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { DurablePendingUserMessageStore } from '../chat/durable-pending-user-message-store';
import { CodexNativeConversation } from './codex-native-invocation';
import { FOLLOW_UP_CONTINUATION_PROMPT } from '../chat/native-mailbox-continuation';

jest.mock('../../utils/path-manager', () => ({ PathManager: {} }));

describe('durable native submission recovery', () => {
  let root: string;
  const conversations: CodexNativeConversation[] = [];
  const session = 'same-chat';
  const message = 'Complete original request 全文🙂';
  const boundary = {
    threadId: 'same-thread',
    rolloutPath: '/synthetic/same-thread.jsonl',
    cursor: '100',
    fileIdentity: { dev: 1, ino: 1 },
  };
  const queue = (store: DurablePendingUserMessageStore, key = 'user-1') =>
    store.queue(session, { message, idempotencyKey: key, queuedAt: 1 });
  const nativeItem = {
    type: 'userMessage',
    clientId: 'user-1',
    content: [{ type: 'text', text: message }],
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-delivery-recovery-'));
  });
  afterEach(() => {
    conversations.splice(0).forEach(conversation => conversation.stop());
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const setup = (
    store: DurablePendingUserMessageStore,
    options: {
      recovery?: any[];
      legacy?: boolean;
      failSubmission?: boolean;
      inspectSubmission?: () => void;
    } = {}
  ) => {
    const requests: any[] = [];
    const events: any[] = [];
    const finish = jest.fn();
    const conversation = new CodexNativeConversation({
      sessionId: session,
      input: { prompt: FOLLOW_UP_CONTINUATION_PROMPT, resumeSessionId: 'same-thread' },
      mailbox: store,
      history: {
        capture: () => {
          requests.push({ method: 'native-history/capture' });
          return { ...boundary, cursor: '200' };
        },
        read: async (threadId, rolloutPath, cursor) => {
          requests.push({
            method: 'native-history/read',
            params: { threadId, rolloutPath, cursor },
          });
          return { data: options.recovery ?? [], nextCursor: null };
        },
      },
      emit: event => events.push(event),
      finish,
      write: request => {
        requests.push(request);
        if (!request.id) return;
        let result: any = {};
        if (request.method === 'thread/resume')
          result = { thread: { id: 'same-thread', path: boundary.rolloutPath, turns: [] } };
        if (request.method === 'turn/start') result = { turn: { id: 'new-turn' } };
        if ((request.params as any)?.clientUserMessageId) {
          options.inspectSubmission?.();
          if (options.failSubmission) throw new Error('Transport failed after possible acceptance');
        }
        if (request.method === 'turn/steer') result = { turnId: 'new-turn' };
        if (request.method === 'thread/items/list') {
          if ((request.params as any).limit === 1) {
            result = {
              data: [
                {
                  turnId: 'new-turn',
                  item: { type: 'agentMessage', id: 'latest', text: 'Prior output' },
                },
              ],
              nextCursor: null,
              backwardsCursor: 'before-new-submission',
            };
          } else if ((request.params as any).sortDirection === 'asc' || options.legacy) {
            result = { data: options.recovery ?? [], nextCursor: null, backwardsCursor: null };
          } else throw new Error('Unexpected whole-thread scan');
        }
        queueMicrotask(() => conversation.receive({ id: request.id, result }));
      },
    });
    conversations.push(conversation);
    return { conversation, requests, events, finish };
  };

  it('delivers never-submitted input without scanning any historical pages', async () => {
    const store = new DurablePendingUserMessageStore(root);
    store.registerNativeUserDelivery(session);
    queue(store);
    expect(store.peekNativeUserEntries(session)[0].nativeDelivery).toEqual({
      state: 'unsubmitted',
    });
    const { conversation, requests, finish } = setup(store);
    await conversation.start();
    expect(finish).not.toHaveBeenCalled();
    expect(requests.filter(request => request.method === 'native-history/read')).toEqual([]);
    expect(requests.filter(request => request.method === 'native-history/capture')).toHaveLength(1);
    expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1);
    expect(
      requests.find(request => request.method === 'turn/start').params.clientUserMessageId
    ).toBe('user-1');
  });

  it('persists the exact submission boundary before sending user input', async () => {
    const store = new DurablePendingUserMessageStore(root);
    store.registerNativeUserDelivery(session);
    queue(store);
    const inspected = jest.fn(() => {
      const other = new DurablePendingUserMessageStore(root);
      expect(other.peekNativeUserEntries(session)[0].nativeDelivery).toEqual({
        state: 'submitted',
        boundary: { ...boundary, cursor: '200' },
      });
    });
    const { conversation } = setup(store, { inspectSubmission: inspected });
    await conversation.start();
    expect(inspected).toHaveBeenCalledTimes(1);
  });

  it('recovers a crash after native persistence from only the saved turn and cursor', async () => {
    const old = new DurablePendingUserMessageStore(root);
    old.registerNativeUserDelivery(session);
    queue(old);
    old.recordNativeUserSubmission(session, 'user-1', message, boundary);
    const store = new DurablePendingUserMessageStore(root);
    const { conversation, requests, finish } = setup(store, {
      recovery: [{ turnId: 'old-turn', item: nativeItem }],
    });
    await conversation.start();
    expect(finish).not.toHaveBeenCalled();
    expect(
      requests
        .filter(request => request.method === 'native-history/read')
        .map(request => request.params)
    ).toEqual([{ threadId: 'same-thread', rolloutPath: boundary.rolloutPath, cursor: '100' }]);
    expect(store.peekNativeUserEntries(session)).toEqual([]);
    expect(requests.some(request => request.method === 'turn/steer')).toBe(false);
  });

  it('replays a crash-before-send attempt only after proving absence in its delivery window', async () => {
    const store = new DurablePendingUserMessageStore(root);
    store.registerNativeUserDelivery(session);
    queue(store);
    store.recordNativeUserSubmission(session, 'user-1', message, boundary);
    const { conversation, requests, finish } = setup(store);
    await conversation.start();
    expect(finish).not.toHaveBeenCalled();
    expect(requests.filter(request => request.method.startsWith('native-history/'))).toHaveLength(
      2
    );
    expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1);
    expect(
      requests.find(request => request.method === 'turn/start').params.clientUserMessageId
    ).toBe('user-1');
    expect(requests.find(request => request.method === 'native-history/read').params.cursor).toBe(
      '100'
    );
  });

  it('does not send when the durable submission receipt cannot be written', async () => {
    const store = new DurablePendingUserMessageStore(root);
    store.registerNativeUserDelivery(session);
    queue(store);
    const originalRename = fs.renameSync;
    jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).includes('native-submissions')) throw new Error('Receipt persistence failed');
      return originalRename(from, to);
    });
    const { conversation, requests, finish } = setup(store);
    await conversation.start();
    expect(finish).toHaveBeenCalledWith(true);
    expect(requests.some(request => (request.params as any)?.clientUserMessageId)).toBe(false);
    expect(store.peekNativeUserEntries(session)).toHaveLength(1);
  });

  it('retains uncertain transport failures and does not retry them in the same invocation', async () => {
    const store = new DurablePendingUserMessageStore(root);
    store.registerNativeUserDelivery(session);
    queue(store);
    const { conversation, requests, finish } = setup(store, { failSubmission: true });
    await conversation.start();
    await conversation.deliverFollowUps();
    expect(finish).toHaveBeenCalledWith(true);
    expect(requests.filter(request => (request.params as any)?.clientUserMessageId)).toHaveLength(
      1
    );
    expect(
      new DurablePendingUserMessageStore(root).peekNativeUserEntries(session)[0].nativeDelivery
        ?.state
    ).toBe('submitted');
  });

  it('keeps old queue entries uncertain even if caller-supplied metadata claims they are new', async () => {
    const store = new DurablePendingUserMessageStore(root);
    store.setNativeUserInput(session, true);
    store.queue(session, {
      message,
      idempotencyKey: 'user-1',
      nativeDelivery: { state: 'unsubmitted' },
    });
    store.registerNativeUserDelivery(session);
    expect(store.peekNativeUserEntries(session)[0].nativeDelivery).toBeUndefined();
    const { conversation, requests, finish } = setup(store, {
      legacy: true,
      recovery: [{ item: nativeItem }],
    });
    await conversation.start();
    expect(finish).not.toHaveBeenCalled();
    expect(
      requests.find(request => request.method === 'native-history/read').params.cursor
    ).toBeUndefined();
    expect(requests.some(request => request.method === 'turn/steer')).toBe(false);
  });

  it('isolates new queued input from old senders while keeping FIFO and duplicate protection', () => {
    const store = new DurablePendingUserMessageStore(root);
    store.setNativeUserInput(session, true);
    queue(store, 'legacy');
    store.registerNativeUserDelivery(session);
    store.setNativeUserInput(session, true); // A new receiver preserves the tracking protocol.
    store.queue(session, { message, idempotencyKey: 'new', queuedAt: 2 });
    const directory = path.join(
      root,
      crypto.createHash('sha256').update(session).digest('hex'),
      'queue'
    );
    const oldEntries = fs
      .readdirSync(directory)
      .map(file => JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8')));
    expect(oldEntries.map(entry => entry.idempotencyKey)).toEqual(['legacy']);
    expect(store.peekNativeUserEntries(session).map(entry => entry.nativeDelivery?.state)).toEqual([
      undefined,
      'unsubmitted',
    ]);
    expect(queue(new DurablePendingUserMessageStore(root), 'new')).toBe(false);
  });

  it.each([null, false, {}])(
    'does not treat a malformed receipt as never-submitted input: %p',
    receipt => {
      const store = new DurablePendingUserMessageStore(root);
      store.registerNativeUserDelivery(session);
      queue(store);
      store.recordNativeUserSubmission(session, 'user-1', message, boundary);
      const marker = path.join(
        root,
        crypto.createHash('sha256').update(session).digest('hex'),
        'native-submissions',
        crypto.createHash('sha256').update('user-1').digest('hex') + '.json'
      );
      fs.writeFileSync(marker, JSON.stringify(receipt));
      expect(() => store.peekNativeUserEntries(session)).toThrow('integrity');
    }
  );

  it('fails closed on receipts from a different native thread', async () => {
    const store = new DurablePendingUserMessageStore(root);
    store.registerNativeUserDelivery(session);
    queue(store);
    store.recordNativeUserSubmission(session, 'user-1', message, {
      ...boundary,
      threadId: 'different-thread',
    });
    const { conversation, requests, finish } = setup(store);
    await conversation.start();
    expect(finish).toHaveBeenCalledWith(true);
    expect(
      requests.some(request => request.method === 'turn/start' || request.method === 'turn/steer')
    ).toBe(false);
    expect(store.peekNativeUserEntries(session)).toHaveLength(1);
  });

  it('rejects modified text in the saved window without acknowledging or replaying it', async () => {
    const store = new DurablePendingUserMessageStore(root);
    store.registerNativeUserDelivery(session);
    queue(store);
    store.recordNativeUserSubmission(session, 'user-1', message, boundary);
    const { conversation, requests, finish } = setup(store, {
      recovery: [{ item: { ...nativeItem, content: [{ type: 'text', text: 'Clipped' }] } }],
    });
    await conversation.start();
    expect(finish).toHaveBeenCalledWith(true);
    expect(requests.some(request => request.method === 'turn/steer')).toBe(false);
    expect(store.peekNativeUserEntries(session)).toHaveLength(1);
  });
});
