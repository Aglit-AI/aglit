const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const adapter = require('../../../../../runtime-api/provider/codex-adapter.cjs');
const request = { threadId: 'thread', turnId: 'turn', itemId: 'question', isBlocking: true,
  questions: [{ id: 'choice', header: 'Choice', question: 'Which option?' }] };

function harness() {
  const messages = [], events = [], records = [];
  let entry, resolve;
  const approvals = {
    ensureStorageLoaded: async () => {},
    registerUserInputRequest: value => { entry = value; },
    getPendingApproval: id => entry?.id === id ? entry : undefined,
    waitForApprovalResolution: () => new Promise(done => { resolve = done; }),
    consumePendingApproval: () => { entry = null; },
  };
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(__dirname + '/codex-native-user-input.ts', 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const requireMock = name => {
    if (name === 'tsyringe') return { container: { resolve: type => typeof type === 'string' ? {} : approvals } };
    if (name.endsWith('/codex-adapter')) return adapter;
    if (name.endsWith('/session-path-resolver')) return { resolveSessionPath: () => '/original/chat' };
    if (name.endsWith('/session-config-utils')) return { writeSessionConfigFile: async (_, value) => records.push(value) };
    if (name.endsWith('/session-timeline-log')) return {
      appendSessionTimelineEntry: (_, value) => messages.push(value),
      readRecentSessionTimelineEntries: () => messages,
    };
    if (name.endsWith('/desktop-approvals')) return { PausedToolService: class {} };
    if (name.endsWith('/chat-orchestrator-service')) return { emitEventToSession: (_, value) => events.push(value) };
    if (name === 'fs') return { promises: { mkdir: async () => {} } };
    return require(name);
  };
  vm.runInNewContext(code, { exports, require: requireMock, process, AbortSignal });
  return { messages, events, records, run: input => exports.requestCodexUserInput(input),
    answer: answers => { const value = entry; entry = null; resolve({ status: 'approved', entry: { ...value, userInputAnswers: answers } }); },
    cancel: () => { entry = null; resolve({ status: 'rejected' }); } };
}

test('desktop native questions and answers use assistant and user timeline cards', async () => {
  const h = harness();
  const pending = h.run({ employeeId: 'agent', sessionId: 'chat', request, signal: new AbortController().signal });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.messages.length, 1);
  assert.equal(h.messages[0].role, 'assistant');
  assert.equal(h.messages[0].content, 'Which option?');
  h.answer({ choice: { answers: ['Second option'] } });
  const response = await pending;
  assert.equal(response.answers.choice.answers[0], 'Second option');
  assert.equal(h.messages.length, 2);
  assert.equal(h.messages[1].role, 'user');
  assert.equal(h.messages[1].content, 'Second option');
  assert.equal(h.events.filter(event => event.type === 'history_refresh').length, 2);
});

test('secret answers reach only the live caller while history retains a redacted user card', async () => {
  const h = harness();
  const pending = h.run({ employeeId: 'agent', sessionId: 'chat',
    request: { ...request, questions: [{ ...request.questions[0], isSecret: true }] },
    signal: new AbortController().signal });
  await new Promise(resolve => setImmediate(resolve));
  h.answer({ choice: { answers: ['private-answer'] } });
  assert.equal((await pending).answers.choice.answers[0], 'private-answer');
  assert.equal(h.messages[1].content, '[Hidden answer]');
  assert.equal(JSON.stringify([...h.messages, ...h.records]).includes('private-answer'), false);
});

test('cancelled native input retains the question without fabricating a user answer', async () => {
  const h = harness();
  const pending = h.run({ employeeId: 'agent', sessionId: 'chat', request, signal: new AbortController().signal });
  const rejected = assert.rejects(pending, /cancelled/);
  await new Promise(resolve => setImmediate(resolve));
  h.cancel();
  await rejected;
  assert.equal(h.messages.length, 1);
  assert.equal(h.messages[0].role, 'assistant');
});
