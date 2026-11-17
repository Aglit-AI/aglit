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

const root = path.resolve(__dirname, '../../../../..');

test('legacy controller chat labels disappear without losing title or task label handling', () => {
  const ui = load(path.join(root, 'runtime-ui/src/utils/conversationDisplayTitle.ts'));
  for (const title of [
    '[AIDE draft1] Fix chat labels',
    '[AIDE draft 1] Fix chat labels',
    '[AIDE QA 2] Fix chat labels',
    '[AIDE debug 3] [AIDE draft 1] Fix chat labels',
    'AGLE-43 [AIDE improve 4] Fix chat labels',
    '[AIDE draft 1] AGLE-43 Fix chat labels',
  ]) {
    assert.equal(ui.resolveConversationDisplayTitle({ title, taskId: 'AGLE-43' }).title, 'Fix chat labels');
  }
  assert.equal(ui.formatTaskConversationTitle('', 'Explain AIDE draft strategies'), 'Explain AIDE draft strategies');
  assert.equal(ui.formatTaskConversationTitle('', '[AIDE notes] Research'), '[AIDE notes] Research');
});

test('verified creator retains employee name, ticket and original navigation', async () => {
  const origin = { employeeId: 'agent', sessionId: 'parent-chat', deviceId: 'device', ticketId: 'AGLE-42' };
  const overrides = {
    './message-origin-runtime': { resolveMessageOrigin: async () => origin },
    '@aglit-ai/types': { buildEmployeeChatPath: (employeeId, p) => '/employees/' + employeeId + '/chats/' + p.sessionId + '?deviceId=' + p.deviceId },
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

test('controller creates normal worker and review titles while preserving occurrence identity', () => {
  const { AideControllerService } = load(path.join(__dirname, '../task/aide-controller-service.ts'));
  const controller = new AideControllerService({});
  const record = { id: 'record', mode: 'draft' };
  const journal = { root: { employeeId: 'agent' }, records: [record] };
  for (const kind of ['experiment', 'review']) {
    const intent = controller.intent(journal, { name: '[AIDE draft1] Fix chat labels' }, record, kind, 'Goal');
    assert.equal(intent.name, kind === 'review' ? 'Review: Fix chat labels' : 'Fix chat labels');
    assert.equal(intent.employeeId, 'agent');
    assert.notEqual(intent.taskId, intent.sessionId);
    assert.ok(intent.prompt.includes(intent.taskId));
  }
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

test('historical creator requires matching child, controller binding and root scope', async () => {
  const origin = { employeeId: 'agent', sessionId: 'root-chat', deviceId: 'device', ticketId: 'AGLE-1' };
  const presentation = load(path.join(__dirname, 'task-lifecycle-presentation.ts'), {
    './message-origin-runtime': { resolveMessageOrigin: async () => origin },
    '@aglit-ai/types': { buildEmployeeChatPath: (employeeId, p) => '/employees/' + employeeId + '/chats/' + p.sessionId + '?deviceId=' + p.deviceId },
    '@aglit-ai/runtime-api/node/conversations/session-timeline-log': {},
  });
  const child = { id: 'child', chatSessionId: 'child-chat', sequence: { tool: { config: { employeeId: 'agent' } } } };
  const rootTask = { ...child, id: 'root', chatSessionId: 'root-chat' };
  const input = { taskId: 'child', employeeId: 'agent', sessionId: 'child-chat' };
  const dependencies = {
    task: async id => id === 'child' ? child : rootTask,
    creator: async () => ({ taskId: 'root', employeeId: 'agent', sessionId: 'root-chat', runId: 'run' }),
    employeeName: async () => 'Agle',
  };
  assert.equal((await presentation.resolveHistoricalTaskCreationActor(input, dependencies)).actorLabel, 'Agle (AGLE-1)');
  assert.equal(await presentation.resolveHistoricalTaskCreationActor({ ...input, sessionId: 'other' }, dependencies), undefined);
  assert.equal(await presentation.resolveHistoricalTaskCreationActor(input, { ...dependencies, creator: async () => null }), undefined);
  assert.equal(await presentation.resolveHistoricalTaskCreationActor(input, { ...dependencies, task: async id => id === 'child' ? child : { ...rootTask, chatSessionId: 'other' } }), undefined);
});

test('controller history attribution rejects changed leaf ownership', async () => {
  const { AideControllerService } = load(path.join(__dirname, '../task/aide-controller-service.ts'));
  const root = { taskId: 'root', runId: 'root-run', employeeId: 'agent', sessionId: 'root-chat' };
  const binding = { taskId: 'child', runId: 'child-run', sessionId: 'child-chat', employeeId: 'agent', rootRunId: 'root-run' };
  const rows = { 'leaf:child': binding, 'run:root-run': { root, rootTaskId: 'root' } };
  const controller = new AideControllerService({ get: async (_, key) => rows[key] ?? null });
  const task = { id: 'child', chatSessionId: 'child-chat', sequence: { tool: { config: { employeeId: 'agent' } } } };
  assert.equal(await controller.creationSource(task), root);
  await assert.rejects(controller.creationSource({ ...task, chatSessionId: 'other' }), /ownership changed/);
  rows['run:root-run'] = { root: { ...root, runId: 'other' }, rootTaskId: 'root' };
  assert.equal(await controller.creationSource(task), null);
});

test('history projection repairs only old automatic creation and preserves audit identity', async () => {
  const { hydrateHistoricalTaskCreationEntry: hydrate } = load(path.join(root, 'runtime-api/src/node/conversations/task-lifecycle-history.ts'));
  const entry = { role: 'system', content: 'System created this task', timestamp: 'then', sequence: 12,
    metadata: { source: 'task_lifecycle', taskLifecycle: { eventId: 'old-id', taskId: 'child', action: 'created', actorLabel: 'System' } } };
  let calls = 0;
  const resolve = async scope => { calls++; assert.equal(scope.sessionId, 'child-chat'); return { actorLabel: 'Agle (AGLE-1)' }; };
  const result = await hydrate(entry, 'agent', 'child-chat', resolve);
  assert.equal(result.content, 'Agle (AGLE-1) created this task');
  assert.equal(result.metadata.taskLifecycle.eventId, 'old-id');
  assert.equal(result.sequence, 12);
  assert.equal(entry.content, 'System created this task');
  for (const lifecycle of [{ action: 'created', actorLabel: 'User' }, { action: 'completed', actorLabel: 'System' }]) {
    const explicit = { ...entry, metadata: { ...entry.metadata, taskLifecycle: { ...entry.metadata.taskLifecycle, ...lifecycle } } };
    assert.equal(await hydrate(explicit, 'agent', 'child-chat', resolve), explicit);
  }
  assert.equal(calls, 1);
  assert.equal(await hydrate(entry, 'agent', 'child-chat', async () => { throw Error('unavailable'); }), entry);
});
