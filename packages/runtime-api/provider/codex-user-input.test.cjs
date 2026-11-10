const assert = require('node:assert/strict');
const test = require('node:test');
const { resolveCodexUserInput } = require('./codex-adapter.cjs');
const { runCodexTurn } = require('./codex-turn.cjs');
const request = {
  threadId: 'thread', turnId: 'turn', itemId: 'question', isBlocking: true,
  questions: [{ id: 'pick', header: 'Choose', question: 'Which one?', options: [{ label: 'One', description: 'First' }] }],
};

test('rejects malformed or foreign native questions before presenting them', async () => {
  let calls = 0;
  const options = { threadId: 'thread', turnId: 'turn', signal: new AbortController().signal,
    request: async () => { calls++; return { answers: {} }; } };
  for (const invalid of [
    { ...request, threadId: 'other' },
    { ...request, turnId: 'other' },
    { ...request, unsupported: true },
    { ...request, questions: [...request.questions, ...request.questions] },
    { ...request, questions: [{ ...request.questions[0], isSecret: 'yes' }] },
  ]) await assert.rejects(resolveCodexUserInput(invalid, options));
  assert.equal(calls, 0);
});

test('rejects foreign answers and answers arriving after cancellation', async () => {
  const controller = new AbortController();
  await assert.rejects(resolveCodexUserInput(request, { threadId: 'thread', turnId: 'turn', signal: controller.signal,
    request: async () => ({ answers: { foreign: { answers: ['One'] } } }) }));
  await assert.rejects(resolveCodexUserInput(request, { threadId: 'thread', turnId: 'turn', signal: controller.signal,
    request: async () => { controller.abort(); return { answers: { pick: { answers: ['One'] } } }; } }));
});

test('shared turn resolves the original native question RPC before the native final', async () => {
  let receive, answer;
  const events = [];
  const pending = runCodexTurn({
    harness: { submit: async input => { assert.equal(input.clientUserMessageId, 'user-stable'); return { turn: { id: 'turn' } }; }, interrupt: async () => {} },
    threadId: 'thread', clientUserMessageId: 'user-stable', text: 'hello', signal: new AbortController().signal,
    subscribe: listener => { receive = listener; return () => {}; },
    requestUserInput: async input => { assert.equal(input.itemId, 'question'); return { answers: { pick: { answers: ['One'] } } }; },
    reply: async (id, result) => {
      answer = { id, result };
      receive({ method: 'item/completed', params: { threadId: 'thread', turnId: 'turn',
        item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'Done' } } });
      receive({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
    },
    publish: async event => events.push(event),
  });
  await new Promise(resolve => setImmediate(resolve));
  receive({ id: 41, method: 'item/tool/requestUserInput', params: request });
  assert.equal(await pending, 'Done');
  assert.deepEqual(answer, { id: 41, result: { answers: { pick: { answers: ['One'] } } } });
  assert.equal(events.filter(event => event.type === 'message').length, 1);
});

test('shared session projection waits for an exact answer and removes the question without persisting secrets', async () => {
  const { NativeSessionStore } = require('./session-store.cjs');
  let sequence = 0, snapshot;
  const store = await NativeSessionStore.open({ employeeId: 'agent', deviceId: 'phone', uuid: () => `chat-${++sequence}`,
    state: () => ({ assistant_name: 'Lucas', model: 'model', provider_connected: true }),
    persistence: { load: async () => null, save: async value => { snapshot = structuredClone(value); } },
    runner: () => ({ run: async () => {} }), approvalTimeoutMs: 1000 });
  const chat = await store.create();
  await store.publish(chat.id, { type: 'thread', threadId: 'thread' });
  const events = [];
  const unsubscribe = store.subscribe(event => events.push(event));
  const pending = store.requestUserInput(chat.id, { ...request, questions: [{ ...request.questions[0], isSecret: true }] }, new AbortController().signal);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.conversation(chat.id).pausedAction.userInputRequest.itemId, 'question');
  await assert.rejects(store.decideUserInput(chat.id, 'wrong', { pick: { answers: ['secret'] } }));
  await assert.rejects(store.decideUserInput(chat.id, 'question', { foreign: { answers: ['secret'] } }));
  assert.throws(() => store.decideToolApproval(chat.id, 'question', true));
  await store.decideUserInput(chat.id, 'question', { pick: { answers: ['secret'] } });
  assert.deepEqual(await pending, { answers: { pick: { answers: ['secret'] } } });
  assert.equal(store.conversation(chat.id).pausedAction, null);
  assert.equal(JSON.stringify(snapshot).includes('"secret"'), false);
  assert.equal(events.filter(event => event.type === 'history_refresh').length, 2);
  unsubscribe();
});

test('answered native questions and replies survive reopening in existing message history', async () => {
  const { NativeSessionStore } = require('./session-store.cjs');
  let sequence = 0, snapshot;
  const options = { employeeId: 'agent', deviceId: 'phone', uuid: () => `history-${++sequence}`,
    state: () => ({ assistant_name: 'Agle', model: 'model', provider_connected: true }),
    persistence: { load: async () => snapshot ?? null, save: async value => { snapshot = structuredClone(value); } },
    runner: () => ({ run: async () => {} }), approvalTimeoutMs: 1000 };
  const store = await NativeSessionStore.open(options);
  const chat = await store.create();
  await store.publish(chat.id, { type: 'thread', threadId: 'thread' });
  const pending = store.requestUserInput(chat.id, request, new AbortController().signal);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.conversation(chat.id).messages[0].role, 'assistant');
  assert.match(store.conversation(chat.id).messages[0].content, /Which one/);
  await store.decideUserInput(chat.id, 'question', { pick: { answers: ['One'] } });
  await pending;
  const reopened = await NativeSessionStore.open(options);
  const messages = reopened.conversation(chat.id).messages;
  assert.deepEqual(messages.map(message => message.role), ['assistant', 'user']);
  assert.equal(messages[1].content, 'One');
  assert.equal(messages[1].metadata.excludeFromLLM, true);
  assert.equal(reopened.conversation(chat.id).pausedAction, null);
  assert.equal(reopened.approvals.size, 0);
  await assert.rejects(reopened.decideUserInput(chat.id, 'question', { pick: { answers: ['Two'] } }));
});

test('history redacts only secret answers and retains normal answers in mixed requests', () => {
  const { codexUserInputHistory } = require('./codex-adapter.cjs');
  const mixed = { ...request, questions: [
    ...request.questions, { id: 'password', header: 'Password', question: 'Enter password', isSecret: true },
  ] };
  const history = codexUserInputHistory(mixed, { pick: { answers: ['One'] }, password: { answers: ['private-value'] } });
  assert.match(history.content, /One/);
  assert.match(history.content, /Hidden answer/);
  assert.equal(JSON.stringify(history).includes('private-value'), false);
});

test('native final effects run after the durable projection and finish before finalization', async () => {
  const { CodexInvocationRuntime } = require('./codex-invocation.cjs');
  const events = [], durable = [];
  let release, effects = 0;
  const state = {};
  const runtime = new CodexInvocationRuntime({ employeeId: 'agent', sessionId: 'chat', runtimeState: state,
    verboseLog() {}, safeWrite: event => events.push(event), logAssistantMessage: (text, options) => durable.push({ text, metadata: options.metadata }),
  }, {
    recordProviderEvent: () => null, replaceGeneratedImageAttachmentLinks: text => text,
    completeNativeFinal: async item => { effects++; assert.equal(durable[0].text, item.text); await new Promise(resolve => { release = resolve; }); },
  });
  runtime.handleInvocationStart({ prompt: 'hello' });
  runtime.handleInvocationEvent({ type: 'turn.started' });
  runtime.handleInvocationEvent({ type: 'native.response', message: { method: 'item/completed', params: {
    threadId: 'thread', turnId: 'turn', item: { type: 'agentMessage', id: 'final', phase: 'final_answer', text: 'Done' },
  } } });
  runtime.handleInvocationEvent({ type: 'turn.completed' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.filter(event => event.type === 'session_finalized').length, 0);
  assert.equal(effects, 1);
  release();
  await state.nativeFinalCompletionQueue;
  assert.equal(durable.length, 1);
  assert.equal(events.filter(event => event.type === 'session_finalized').length, 1);
});

test('native request resolution cancels the exact question without fabricating a reply', async () => {
  let receive, questionSignal;
  const replies = [];
  const pending = runCodexTurn({
    harness: { submit: async () => ({ turn: { id: 'turn' } }), interrupt: async () => {} },
    threadId: 'thread', text: 'hello', signal: new AbortController().signal,
    subscribe: listener => { receive = listener; return () => {}; },
    requestUserInput: async (_question, signal) => {
      questionSignal = signal;
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('Native request resolved')), { once: true }));
    },
    reply: async (id, result) => replies.push({ id, result }),
  });
  await new Promise(resolve => setImmediate(resolve));
  receive({ id: 41, method: 'item/tool/requestUserInput', params: { ...request, isBlocking: false } });
  await new Promise(resolve => setImmediate(resolve));
  receive({ method: 'serverRequest/resolved', params: { threadId: 'foreign', requestId: 41 } });
  assert.equal(questionSignal.aborted, false);
  receive({ method: 'serverRequest/resolved', params: { threadId: 'thread', requestId: 41 } });
  assert.equal(questionSignal.aborted, true);
  receive({ method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'Done' } } });
  receive({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
  assert.equal(await pending, 'Done');
  assert.equal(replies.length, 0);
});
