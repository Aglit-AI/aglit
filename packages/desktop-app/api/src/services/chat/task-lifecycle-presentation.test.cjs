const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, overrides = {}, cache = new Map()) {
  file = path.resolve(file);
  if (cache.has(file)) return cache.get(file);
  const exports = {};
  cache.set(file, exports);
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    reportDiagnostics: true,
  });
  assert.equal(source.diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error).length, 0);
  vm.runInNewContext(source.outputText, {
    exports, module: { exports }, console, structuredClone, process,
    require: id => {
      if (Object.hasOwn(overrides, id)) return overrides[id];
      if (id.startsWith('.')) return load(path.resolve(path.dirname(file), id + '.ts'), overrides, cache);
      return require(id);
    },
  }, { filename: file });
  return exports;
}

test('verified creator retains employee name, ticket and original navigation', async () => {
  const origin = { employeeId: 'agent', sessionId: 'parent-chat', deviceId: 'device', ticketId: 'AGLE-42' };
  const overrides = {
    './message-origin-runtime': { resolveMessageOrigin: async () => origin },
    '@aglit-ai/types': { buildEmployeeChatPath: (employeeId, target) => '/chats?' + new URLSearchParams({employeeId, sessionId: target.sessionId, deviceId: target.deviceId}) },
    '@aglit-ai/runtime-api/node/conversations/session-timeline-log': {},
  };
  const cache = new Map();
  const context = load(path.join(__dirname, 'task-lifecycle-context.ts'), overrides, cache);
  const presentation = load(path.join(__dirname, 'task-lifecycle-presentation.ts'), overrides, cache);
  const actor = await context.resolveTaskLifecycleActor({ id: 'run', employeeId: 'agent', sessionId: 'parent-chat' }, async () => 'Agle');
  const task = { id: 'child', ticketId: 'AGLE-43', status: 'active', updatedAt: 'now' };
  const event = presentation.buildTaskLifecycleEvent(task, undefined, actor);
  assert.equal(event.actorLabel, 'Agle (AGLE-42)');
  assert.equal(event.navigation.sessionId, 'parent-chat');
  assert.equal(event.ticketId, 'AGLE-43');
  assert.equal(presentation.buildTaskLifecycleEvent(task, undefined).actorLabel, 'System');
  assert.equal(presentation.buildTaskLifecycleEvent(task, undefined, { kind: 'user', label: 'Allen' }).actorLabel, 'User');
  const forged = presentation.buildTaskLifecycleEvent(task, undefined, { kind: 'agent', label: 'Agle', origin });
  assert.equal(forged.actorLabel, 'Agle');
  assert.equal(forged.navigation, undefined);
});

test('human pause records the authenticated caller email without inferring requester identity', async () => {
  const saved = [];
  const overrides = {
    '@aglit-ai/types': {},
    '@aglit-ai/runtime-api/node/conversations/session-timeline-log': {
      appendSessionTimelineEntry: async (_path, entry) => saved.push(entry),
    },
  };
  const cache = new Map();
  const context = load(path.join(__dirname, 'task-lifecycle-context.ts'), overrides, cache);
  const presentation = load(path.join(__dirname, 'task-lifecycle-presentation.ts'), overrides, cache);
  const task = { id: 'task', status: 'paused', updatedAt: 'now', chatSessionId: 'chat',
    requesterEmail: 'requester@example.test', sequence: { tool: { config: { employeeId: 'agent' } } } };
  const actor = await context.resolveTaskLifecycleActor({ id: 'pause', employeeId: 'agent',
    metadata: { userInitiated: true, remoteAuth: { userEmail: ' pauser@example.test ' } } },
    async () => { throw Error('Human attribution must not use the employee'); });
  await context.withTaskLifecycleActor(actor, () =>
    presentation.persistTaskLifecycleEvent(task, 'active', () => '/original/chat'));
  assert.equal(saved[0].content, 'pauser@example.test paused this task');
  assert.equal(saved[0].metadata.taskLifecycle.actorLabel, 'pauser@example.test');
  assert.equal(saved[0].metadata.taskLifecycle.navigation, undefined);
  const browserActor = await context.resolveTaskLifecycleActor({ id: 'browser-pause', employeeId: 'agent',
    metadata: { userInitiated: false, taskLifecycleUserEmail: 'pauser@example.test',
      remoteAuth: { userEmail: 'pauser@example.test' } } }, async () => 'Agle');
  assert.equal(presentation.buildTaskLifecycleEvent(task, 'active', browserActor).actorLabel, 'pauser@example.test');
  assert.equal(presentation.buildTaskLifecycleEvent(task, 'active', { kind: 'user', label: 'User' }).actorLabel, 'User');
  assert.equal(presentation.buildTaskLifecycleEvent(task, 'active').actorLabel, 'System');
});

test('a transferred task records no new creation and still records later lifecycle events', () => {
  const presentation = load(path.join(__dirname, 'task-lifecycle-presentation.ts'), {
    '@aglit-ai/types': {},
    '@aglit-ai/runtime-api/node/conversations/session-timeline-log': {},
  });
  const task = { id: 'task', status: 'paused', updatedAt: 'now',
    reassignmentOrigin: { deviceId: 'source', employeeId: 'source', taskId: 'task', sessionId: 'old-chat' } };
  assert.equal(presentation.buildTaskLifecycleEvent(task, undefined), undefined);
  assert.equal(presentation.buildTaskLifecycleEvent(task, 'active').action, 'paused');
});
test('automatic completion names the employee and preserves explicit actor attribution', () => {
  const presentation = load(path.join(__dirname, 'task-lifecycle-presentation.ts'), {
    '@aglit-ai/types': {},
    '@aglit-ai/runtime-api/node/conversations/session-timeline-log': {},
  });
  const task = { id: 'task', status: 'completed', updatedAt: 'now' };
  assert.equal(presentation.buildTaskLifecycleEvent(task, 'active', undefined, 'Agle (Staging)').actorLabel, 'Agle (Staging)');
  assert.equal(presentation.buildTaskLifecycleEvent(task, 'active', { kind: 'user', label: 'Allen' }, 'Agle').actorLabel, 'User');
  assert.equal(presentation.buildTaskLifecycleEvent(task, 'active', { kind: 'agent', label: 'Miki' }, 'Agle').actorLabel, 'Miki');
  assert.equal(presentation.buildTaskLifecycleEvent({ ...task, status: 'paused' }, 'active', undefined, 'Agle').actorLabel, 'System');
  assert.equal(presentation.buildTaskLifecycleEvent(task, 'completed', undefined, 'Agle'), undefined);
});
