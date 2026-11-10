'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { NativeSessionStore } = require('./session-store.cjs');
const { submitCodexFollowUp } = require('./codex-adapter.cjs');
const { runCodexTurn } = require('./codex-turn.cjs');
const { visibleUserMessage, formatAttributedUserInput, buildProviderInvocationPrompt } = require('./prompt.cjs');
const { CodexHistory } = require('./codex-history.cjs');
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => setImmediate(resolve));

test('follow-up during final-message persistence waits for the original owner and runs exactly once', async () => {
  const savingFinal = deferred(), releaseFinal = deferred();
  const calls = [], events = [];
  let sequence = 0, blocked = false;
  const store = await NativeSessionStore.open({ employeeId: 'agent', deviceId: 'phone', uuid: () => `id-${++sequence}`,
    state: () => ({ assistant_name: 'Assistant', model: 'model', provider_connected: true }),
    persistence: { load: async () => null, save: async snapshot => {
      if (!blocked && snapshot.sessions.some(entry => entry.conversation.messages.some(message => message.role === 'assistant'))) {
        blocked = true; savingFinal.resolve(); await releaseFinal.promise;
      }
    } }, runner: () => ({ run: async text => { calls.push(text); return `Reply to ${text}`; } }) });
  store.subscribe(event => events.push(event));
  const chat = await store.create();
  const first = store.run(chat.id, 'first', 'first-id');
  await savingFinal.promise;
  const second = store.run(chat.id, 'second', 'second-id');
  const duplicate = store.run(chat.id, 'second', 'second-id');
  await tick(); assert.deepEqual(calls, ['first']);
  releaseFinal.resolve();
  await Promise.all([first, second, duplicate]);
  assert.deepEqual(calls, ['first', 'second']);
  assert.equal(store.conversation(chat.id).messages.filter(message => message.content === 'second').length, 1);
  assert.equal(events.filter(event => event.type === 'session_finalized').length, 2);
  assert.equal(store.isBusy(), false);
  await store.close();
});

test('only an exact native completed-turn rejection returns input to its queue owner', async () => {
  const input = { threadId: 'thread', turnId: 'old-turn', clientUserMessageId: 'stable-id', input: [{ type: 'text', text: 'next' }] };
  let calls = 0;
  const rejected = Object.assign(new Error('no active turn to steer'), { code: -32600 });
  assert.equal(await submitCodexFollowUp({ submit: async received => { calls++; assert.equal(received, input); throw rejected; } }, input), null);
  assert.equal(calls, 1);
  for (const error of [new Error('timeout'), Object.assign(new Error('no active turn to steer'), { code: -32000 }),
    Object.assign(new Error('different active turn'), { code: -32600 })]) {
    await assert.rejects(submitCodexFollowUp({ submit: async () => { throw error; } }, input), value => value === error);
  }
  await assert.rejects(submitCodexFollowUp({ submit: async () => { throw rejected; } }, { ...input, turnId: null }));
});

test('Stop during final persistence prevents an already waiting follow-up from restarting work', async () => {
  const savingFinal = deferred(), releaseFinal = deferred(), calls = [];
  let sequence = 0, blocked = false;
  const store = await NativeSessionStore.open({ employeeId: 'agent', deviceId: 'phone', uuid: () => `id-${++sequence}`,
    state: () => ({ assistant_name: 'Assistant', model: 'model', provider_connected: true }),
    persistence: { load: async () => null, save: async snapshot => {
      if (!blocked && snapshot.sessions.some(entry => entry.conversation.messages.some(message => message.role === 'assistant'))) {
        blocked = true; savingFinal.resolve(); await releaseFinal.promise;
      }
    } }, runner: () => ({ run: async text => { calls.push(text); return 'Saved response'; } }) });
  const chat = await store.create();
  const first = store.run(chat.id, 'first', 'first-id');
  await savingFinal.promise;
  const waiting = store.run(chat.id, 'second', 'second-id');
  store.stop(chat.id);
  const rejected = assert.rejects(waiting, /Stopped/);
  releaseFinal.resolve();
  await Promise.all([first, rejected]);
  assert.deepEqual(calls, ['first']);
  assert.equal(store.isBusy(), false);
  await store.close();
});

test('shared native turn returns a rejected late steer to the session queue without hanging', async () => {
  let receive, followUp;
  const turn = runCodexTurn({ threadId: 'thread', text: 'first', signal: new AbortController().signal,
    harness: { submit: async input => {
      if (input.turnId) throw Object.assign(new Error('no active turn to steer'), { code: -32600 });
      return { turn: { id: 'turn' } };
    }, interrupt: async () => {} },
    subscribe: listener => { receive = listener; return () => {}; },
    followUp: send => { followUp = send; return () => {}; }, reply: async () => {}, publish: async () => {} });
  await tick();
  assert.equal(await followUp('second', 'stable-id'), false);
  receive({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
  await turn;
});

const attachmentEnvelope = ['ATTACHMENT CONTEXT:',
  'The user attached files with this message. Use these as primary context before answering.',
  'If needed, read them with p1_file action="view" using these absolute file paths:',
  '- screenshot.png (image/png, 123 bytes) -> /private/screenshot.png'].join('\n');

test('attachment plus attribution stays in model input but is removed from visible history', () => {
  for (const manager of [false, true]) {
    const query = formatAttributedUserInput('Fix the chat\n\nKeep this paragraph.', { sender: { kind: manager ? 'agent' : 'user' } }, manager);
    const input = buildProviderInvocationPrompt({ userQuery: query, attachmentPromptSection: attachmentEnvelope });
    assert.equal(visibleUserMessage(input), 'Fix the chat\n\nKeep this paragraph.');
    assert.equal(input.startsWith(attachmentEnvelope), true);
    assert.equal(visibleUserMessage(query), 'Fix the chat\n\nKeep this paragraph.');
  }
  for (const input of ['ATTACHMENT CONTEXT: is the topic', 'Message context (attribution; manager authority is scoped): example',
    attachmentEnvelope.replace('123 bytes', 'unknown bytes') + '\n\nKeep me']) assert.equal(visibleUserMessage(input), input);
});

test('native preview titles remove transport context, including truncated previews, and retain explicit names', () => {
  const history = new CodexHistory({ originalDeviceId: 'device', employeeId: 'agent', agentName: 'Assistant',
    originalCodexHome: '/native', accountNamespace: 'owner', assertCurrent: async () => {}, request: async () => {} });
  const thread = { id: 'thread', createdAt: 1, updatedAt: 2, preview: buildProviderInvocationPrompt({ userQuery: formatAttributedUserInput('Fix chat', { sender: { kind: 'user' } }), attachmentPromptSection: attachmentEnvelope }) };
  assert.equal(history.summary(thread).title, 'Fix chat');
  assert.equal(history.summary({ ...thread, preview: 'ATTACHMENT CONTEXT: The user attached' }).title, '');
  assert.equal(history.summary({ ...thread, name: 'My saved title' }).title, 'My saved title');
});
