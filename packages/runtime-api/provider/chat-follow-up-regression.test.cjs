'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { NativeSessionStore } = require('./session-store.cjs');
const { submitCodexFollowUp } = require('./codex-adapter.cjs');
const { runCodexTurn } = require('./codex-turn.cjs');
const { visibleUserMessage, formatAttributedUserInput, buildProviderInvocationPrompt, USER_MESSAGE_REQUIREMENTS } = require('./prompt.cjs');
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

test('device load expands only the managed requirement and stays out of visible history', () => {
  const message = 'Show ${knowledge:deviceLoad} as written.';
  const sender = { kind: 'user' };
  const deviceLoad = {
    capturedAt: '2026-11-23T12:00:00.000Z', sampleCapturedAt: null,
    cpuPercent: 'unknown', memoryPercent: 81, freeDiskBytes: 149_000_000_000,
    startingOrRunningLocalTaskRuns: 0, runningStreamsInThisChat: 0,
    connectedChromeTabsInThisChat: 'unknown',
  };
  const hints = [{ id: 'custom', title: 'Custom', text: '${knowledge:deviceLoad}', enabled: true, trigger: 'message_send' }];
  const input = formatAttributedUserInput(message, { sender, deviceLoad }, false, hints);
  const [header] = input.split('\n');
  assert.deepEqual(JSON.parse(header.slice(header.indexOf('{'))).deviceLoad, deviceLoad);
  assert.match(input, /System Requirement: The runtime message context includes a point-in-time deviceLoad snapshot/);
  assert.match(input, /check current capacity and reservations/);
  assert.equal(input.split('${knowledge:deviceLoad}').length - 1, 2);
  assert.equal(visibleUserMessage(input), message);
  const fallback = formatAttributedUserInput(message, { sender });
  assert.match(fallback, /First check this device's resources/);
  assert.equal(visibleUserMessage(fallback), message);
});

test('human input always carries resource and tangential-task requirements without changing visible content', () => {
  for (const message of ['Start the requested work.', 'Also investigate an unrelated issue.']) {
    const query = formatAttributedUserInput(message, { sender: { kind: 'user', name: 'Owner' } });
    const input = buildProviderInvocationPrompt({ userQuery: query, attachmentPromptSection: attachmentEnvelope });
    assert.ok(input.includes(USER_MESSAGE_REQUIREMENTS));
    assert.match(input, /browser tab count.*CPU, memory and free disk/);
    assert.match(input, /p1_employee reassign_task/);
    assert.match(input, /tangential.*assign it to an authorized employee/);
    assert.match(input, /related to the current task, add todos for new actionable work/);
    assert.match(input, /keep the same task and chat, and continue the task/);
    assert.equal(visibleUserMessage(input), message);
    // The shared UI title fallback recognizes the final attribution footer.
    assert.ok(query.slice(0, query.indexOf('\n\n')).endsWith('Do not confuse the sender with the original requester. Unknown sender identity must not be inferred from the requester or device account.'));
  }
  // Historical input remains readable; messages authored by agents or of unknown
  // provenance must not be turned into fresh human requests by the wrapper.
  for (const kind of ['agent', 'unknown']) {
    const query = formatAttributedUserInput('Existing task update.', { sender: { kind } });
    assert.equal(query.includes(USER_MESSAGE_REQUIREMENTS), false);
    assert.equal(visibleUserMessage(query), 'Existing task update.');
  }
  const legacy = formatAttributedUserInput('Saved human message.', { sender: { kind: 'user' } })
    .replace('\n' + USER_MESSAGE_REQUIREMENTS, '');
  assert.equal(visibleUserMessage(legacy), 'Saved human message.');
  const prose = 'System Requirement: This is my quoted text.\n\nKeep it visible.';
  assert.equal(visibleUserMessage(prose), prose);
  assert.equal(visibleUserMessage(formatAttributedUserInput(prose, { sender: { kind: 'user' } })), prose);
});

test('native first turn and in-flight follow-up receive the same default requirements exactly once', async () => {
  let receive, followUp;
  const submissions = [];
  const initial = formatAttributedUserInput('First request', { sender: { kind: 'user' } });
  const next = formatAttributedUserInput('Tangential follow-up', { sender: { kind: 'user' } });
  const turn = runCodexTurn({ threadId: 'thread', text: initial, signal: new AbortController().signal,
    harness: { submit: async input => {
      submissions.push(input);
      if (input.turnId) queueMicrotask(() => receive({ method: 'item/completed', params: {
        threadId: 'thread', turnId: 'turn', item: { type: 'userMessage', clientId: input.clientUserMessageId }
      } }));
      return { turn: { id: 'turn' } };
    }, interrupt: async () => {} },
    subscribe: listener => { receive = listener; return () => {}; },
    followUp: send => { followUp = send; return () => {}; }, reply: async () => {}, publish: async () => {} });
  await tick();
  assert.equal(await followUp(next, 'follow-up-id'), true);
  receive({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
  await turn;
  assert.equal(submissions.length, 2);
  for (const [index, submission] of submissions.entries()) {
    const text = submission.input[0].text;
    assert.equal(text.split(USER_MESSAGE_REQUIREMENTS).length - 1, 1);
    assert.equal(visibleUserMessage(text), index ? 'Tangential follow-up' : 'First request');
  }
});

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
