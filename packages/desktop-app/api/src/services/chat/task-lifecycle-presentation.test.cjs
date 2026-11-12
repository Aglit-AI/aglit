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
    '@aglit-ai/types': { buildRemoteBrowserRoutePath: (_, p) => '/devices/' + p.deviceId + '/chats/' + p.sessionId },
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
