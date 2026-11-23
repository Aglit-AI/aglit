const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const filename = path.join(__dirname, 'task-todo-completion.ts');
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const policyExports = {};
vm.runInNewContext(compiled, { exports: policyExports }, { filename });
const { taskTodoItems, taskTodoReviewUpdate } = policyExports;
const task = (overrides = {}) => ({
  id: 'task', kind: 'task', status: 'active', trigger: [], ...overrides,
});
const completed = [{ id: 'one', type: 'todo', status: 'completed' }];

test('completes a finished checklist in every supported historical file format', () => {
  for (const file of [completed, { items: completed }, { todos: completed }]) {
    const update = taskTodoReviewUpdate(task(), taskTodoItems(file));
    assert.equal(update.status, 'ready_for_review');
    assert.equal(update.resolution, undefined);
    assert.equal(update.nextRunAt, null);
    assert.equal(update.waitingReason, null);
  }
});

test('does not submit empty or unfinished checklists for review', () => {
  for (const items of [[], [{ status: 'pending' }], [{ status: 'in_progress' }],
    [{ status: 'processing' }],
    [...completed, { status: 'pending' }]]) {
    assert.equal(taskTodoReviewUpdate(task(), items), null);
  }
});

test('completed todos are sufficient regardless of other task metadata', () => {
  for (const overrides of [
    { status: 'paused' }, { status: 'draft' },
    { resolution: 'cancelled' }, { attentionReason: 'Stale review flag' },
    { delegatedExecution: { role: 'manager' } },
    { progress: { scopeRevision: 'original', percentageComplete: 50 } },
    { progress: { scopeRevision: 'original', percentageComplete: null } },
    { trigger: [{ type: 'time', frequency: 'daily' }] },
    { trigger: [{ type: 'email' }] }, { trigger: [{ type: 'webhook' }] },
  ]) assert.equal(taskTodoReviewUpdate(task(overrides), completed).status, 'ready_for_review');
  for (const status of ['pending', 'in_progress', 'processing']) {
    assert.equal(taskTodoReviewUpdate(task(), [...completed, { type: 'message', status }]).status, 'ready_for_review');
  }
});

test('does not complete projects, chats, or repeat completed updates', () => {
  for (const overrides of [{ kind: 'project' }, { kind: 'chat' }, { status: 'completed' }]) {
    assert.equal(taskTodoReviewUpdate(task(overrides), completed), null);
  }
});

test('rejects malformed todo files instead of treating them as completed work', () => {
  for (const file of [null, {}, 'completed', { items: 'completed' }, { items: [null] },
    { items: [[]] }, { items: ['completed'] }]) assert.equal(taskTodoItems(file), null);
});

// Exercise the actual service method with real session files and a bounded store.
// Native service construction brings unrelated device controllers into this check.
const serviceFilename = path.join(__dirname, 'task-service.ts');
const serviceSource = ts.createSourceFile(serviceFilename, fs.readFileSync(serviceFilename, 'utf8'), ts.ScriptTarget.Latest, true);
const serviceClass = serviceSource.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'TaskService');
const method = serviceClass.members.find(node => node.name?.getText(serviceSource) === 'reconcileTaskTodos');
const methodExports = {};
vm.runInNewContext(ts.transpileModule(`class CompletionService { ${method.getText(serviceSource)} } exports.CompletionService = CompletionService;`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports: methodExports, fs, path, console, taskTodoItems, taskTodoReviewUpdate,
  getTaskDefinitionEmployeeId: record => record.employeeId,
  getTaskChatSessionId: record => record.chatSessionId,
  resolveSessionPath: storage => storage.sessionPath,
}, { filename: serviceFilename });

test('repairs a missed completion from the persisted checklist and is idempotent', async t => {
  const sessionPath = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aglit-task-todos-'));
  t.after(() => fs.rmSync(sessionPath, { recursive: true, force: true }));
  fs.writeFileSync(path.join(sessionPath, 'todo-list.json'), JSON.stringify({ todos: completed }));
  let stored = task({ employeeId: 'employee', chatSessionId: 'session', status: 'draft',
    attentionReason: 'Stale review flag', progress: { scopeRevision: 'original', percentageComplete: 50 } });
  let writes = 0;
  const service = new methodExports.CompletionService();
  service.storageManager = { sessionPath };
  service.getTaskForLifecycle = async () => stored;
  service.attachCanonicalProgress = async records => records;
  service.updateTask = async (id, update) => { writes++; stored = { ...stored, ...update }; return stored; };
  assert.equal((await service.reconcileTaskTodos(stored, 'session', 'employee')).status, 'ready_for_review');
  assert.equal(stored.status, 'ready_for_review');
  assert.equal(await service.reconcileTaskTodos(stored, 'session', 'employee'), null);
  assert.equal(writes, 1);
});

test('a different chat or owner cannot complete a task from stale list metadata', async t => {
  const sessionPath = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aglit-task-todos-'));
  t.after(() => fs.rmSync(sessionPath, { recursive: true, force: true }));
  fs.writeFileSync(path.join(sessionPath, 'todo-list.json'), JSON.stringify({ items: completed }));
  const stale = task({ employeeId: 'employee', chatSessionId: 'session' });
  const service = new methodExports.CompletionService();
  service.storageManager = { sessionPath };
  service.attachCanonicalProgress = async records => records;
  service.updateTask = async () => assert.fail('must not complete this task');
  for (const update of [{ chatSessionId: 'other' }, { employeeId: 'other' }]) {
    service.getTaskForLifecycle = async () => ({ ...stale, ...update });
    assert.equal(await service.reconcileTaskTodos(stale, 'session', 'employee'), null);
  }
});
