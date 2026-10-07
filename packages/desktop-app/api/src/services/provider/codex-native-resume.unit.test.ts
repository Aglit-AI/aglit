/** @jest-environment node */
import { CodexNativeConversation } from './codex-native-invocation';

jest.mock('../../utils/path-manager', () => ({ PathManager: {} }));

describe('bounded native resume', () => {
  const conversations: CodexNativeConversation[] = [];
  afterEach(() => {
    conversations.splice(0).forEach(conversation => conversation.stop());
    jest.useRealTimers();
  });
  const setup = (
    options: {
      pages?: any[];
      pending?: boolean;
      delay?: number;
      hang?: boolean;
    } = {}
  ) => {
    const entry = {
      message: 'Keep the original full request',
      idempotencyKey: 'user-1',
      queuedAt: 1,
    };
    let pending = options.pending ? [entry] : [];
    const requests: any[] = [];
    const events: any[] = [];
    const finish = jest.fn();
    let page = 0;
    const conversation = new CodexNativeConversation({
      sessionId: 'original-chat',
      input: { prompt: 'Continue', resumeSessionId: 'original-thread' },
      mailbox: {
        peekNativeUserEntries: () => pending,
        acknowledgeNativeUserEntry: (_session, key, message) => {
          expect({ key, message }).toEqual({
            key: entry.idempotencyKey,
            message: entry.message,
          });
          pending = [];
        },
      },
      emit: event => events.push(event),
      finish,
      write: request => {
        requests.push(request);
        if (!request.id) return;
        const result =
          request.method === 'thread/resume'
            ? { thread: { id: 'original-thread', turns: [] } }
            : request.method === 'thread/items/list'
              ? (options.pages?.[page++] ?? { data: [], nextCursor: null })
              : request.method === 'turn/start'
                ? { turn: { id: 'new-turn' } }
                : {};
        if (request.method === 'thread/resume' && options.hang) return;
        if (request.method === 'thread/resume' && options.delay) {
          setTimeout(() => conversation.receive({ id: request.id, result }), options.delay);
        } else queueMicrotask(() => conversation.receive({ id: request.id, result }));
      },
    });
    conversations.push(conversation);
    return {
      conversation,
      requests,
      events,
      finish,
      entry,
      pending: () => pending,
    };
  };

  it('resumes the same thread without hydrating or scanning acknowledged history', async () => {
    const { conversation, requests, finish } = setup();
    await conversation.start();
    expect(requests.find(request => request.method === 'thread/resume').params).toEqual({
      threadId: 'original-thread',
      excludeTurns: true,
    });
    expect(requests.some(request => request.method === 'thread/items/list')).toBe(false);
    expect(requests.some(request => request.method === 'thread/start')).toBe(false);
    expect(finish).not.toHaveBeenCalled();
  });

  it('allows a pressured native resume to finish after the former 30 second deadline', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    const { conversation, requests, finish } = setup({ delay: 45_000 });
    const started = conversation.start();
    for (let tick = 0; tick < 10; tick++) await Promise.resolve();
    await jest.advanceTimersByTimeAsync(45_000);
    await started;
    expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1);
    expect(finish).not.toHaveBeenCalled();
  });

  it('still terminates a hung resume without forking or replaying pending input', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    const { conversation, requests, events, finish, pending } = setup({
      pending: true,
      hang: true,
    });
    const started = conversation.start();
    for (let tick = 0; tick < 10; tick++) await Promise.resolve();
    await jest.advanceTimersByTimeAsync(120_000);
    await started;
    expect(finish).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledWith(true);
    expect(events.at(-1).error.message).toContain('thread/resume');
    expect(pending()).toHaveLength(1);
    expect(
      requests.some(request => request.method === 'turn/start' || request.method === 'thread/start')
    ).toBe(false);
  });

  it('reconciles an exact persisted message on a later page before any outbox replay', async () => {
    const { conversation, requests, pending } = setup({
      pending: true,
      pages: [
        {
          data: [{ item: { type: 'agentMessage', text: 'Old output' } }],
          nextCursor: 'page-2',
        },
        {
          data: [
            {
              item: {
                type: 'userMessage',
                clientId: 'user-1',
                content: [{ type: 'text', text: 'Keep the original full request' }],
              },
            },
          ],
          nextCursor: 'unused',
        },
      ],
    });
    await conversation.start();
    const pages = requests.filter(request => request.method === 'thread/items/list');
    expect(pages).toHaveLength(2);
    expect(pages[1].params).toEqual({
      threadId: 'original-thread',
      limit: 100,
      sortDirection: 'desc',
      cursor: 'page-2',
    });
    expect(pending()).toEqual([]);
    expect(requests.some(request => request.method === 'turn/steer')).toBe(false);
  });

  it('replays only after a complete scan proves the pending message is absent', async () => {
    const { conversation, requests, pending } = setup({ pending: true });
    await conversation.start();
    expect(requests.findIndex(request => request.method === 'thread/items/list')).toBeLessThan(
      requests.findIndex(request => request.method === 'turn/steer')
    );
    expect(pending()).toHaveLength(1);
  });

  it.each([
    [
      { data: [], nextCursor: 'repeat' },
      { data: [], nextCursor: 'repeat' },
    ],
    [
      {
        data: [
          {
            item: {
              type: 'userMessage',
              clientId: 'user-1',
              content: [{ type: 'text', text: 'Clipped' }],
            },
          },
        ],
        nextCursor: null,
      },
    ],
    [{ nextCursor: null }],
    [{ data: [{}], nextCursor: null }],
  ])('retains uncertain input and fails closed on invalid history', async (...pages) => {
    const { conversation, requests, finish, pending } = setup({
      pending: true,
      pages,
    });
    await conversation.start();
    expect(finish).toHaveBeenCalledWith(true);
    expect(pending()).toHaveLength(1);
    expect(requests.some(request => request.method === 'turn/start')).toBe(false);
  });
  it('bounds history scanning and retains unconfirmed input when the page budget is exhausted', async () => {
    const pages = Array.from({ length: 100 }, (_, index) => ({ data: [], nextCursor: `page-${index}` }));
    const { conversation, requests, finish, pending } = setup({ pending: true, pages });
    await conversation.start();
    expect(requests.filter(request => request.method === 'thread/items/list')).toHaveLength(100);
    expect(finish).toHaveBeenCalledWith(true);
    expect(pending()).toHaveLength(1);
    expect(requests.some(request => request.method === 'turn/start')).toBe(false);
  });
});
