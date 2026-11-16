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
const { taskTodoItems, completedTodoTaskUpdate } = policyExports;
const task = (overrides = {}) => ({
  id: 'task', kind: 'task', status: 'active', trigger: [], ...overrides,
});
const completed = [{ id: 'one', type: 'todo', status: 'completed' }];

test('completes a finished checklist in every supported historical file format', () => {
  for (const file of [completed, { items: completed }, { todos: completed }]) {
    const update = completedTodoTaskUpdate(task(), taskTodoItems(file));
    assert.equal(update.status, 'completed');
    assert.equal(update.resolution, 'completed');
    assert.equal(update.nextRunAt, null);
    assert.equal(update.waitingReason, null);
  }
});

test('does not complete empty, unfinished, or cancelled checklists', () => {
  for (const items of [[], [{ status: 'pending' }], [{ status: 'in_progress' }],
    [{ status: 'processing' }], [{ status: 'cancelled' }],
    [...completed, { status: 'pending' }]]) {
    assert.equal(completedTodoTaskUpdate(task(), items), null);
  }
});

test('pending message work prevents completion even when todos are done', () => {
  for (const status of ['pending', 'in_progress', 'processing']) {
    assert.equal(completedTodoTaskUpdate(task(), [...completed, { type: 'message', status }]), null);
  }
  for (const status of ['completed', 'cancelled']) {
    assert.equal(completedTodoTaskUpdate(task(), [...completed, { type: 'message', status }]).status, 'completed');
  }
});

test('preserves explicit lifecycle states, recurring work, and manager review', () => {
  for (const overrides of [
    { status: 'paused' }, { status: 'draft' }, { status: 'completed' },
    { kind: 'project' }, { resolution: 'cancelled' }, { attentionReason: 'Review pending' },
    { delegatedExecution: { role: 'manager' } },
    { trigger: [{ type: 'time', frequency: 'daily' }] },
    { trigger: [{ type: 'email' }] }, { trigger: [{ type: 'webhook' }] },
  ]) assert.equal(completedTodoTaskUpdate(task(overrides), completed), null);
  assert.equal(completedTodoTaskUpdate(task({ trigger: [{ type: 'time', frequency: 'once' }] }), completed).status, 'completed');
});

test('a smaller completed checklist cannot erase unfinished original acceptance scope', () => {
  for (const percentageComplete of [50, null]) {
    assert.equal(completedTodoTaskUpdate(task({ progress: { scopeRevision: 'original', percentageComplete } }), completed), null);
  }
  assert.equal(completedTodoTaskUpdate(task({ progress: { scopeRevision: 'original', percentageComplete: 100 } }), completed).status, 'completed');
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
  exports: methodExports, fs, path, console, taskTodoItems, completedTodoTaskUpdate,
  getTaskDefinitionEmployeeId: record => record.employeeId,
  getTaskChatSessionId: record => record.chatSessionId,
  resolveSessionPath: storage => storage.sessionPath,
}, { filename: serviceFilename });

test('repairs a missed completion from the persisted checklist and is idempotent', async t => {
  const sessionPath = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aglit-task-todos-'));
  t.after(() => fs.rmSync(sessionPath, { recursive: true, force: true }));
  fs.writeFileSync(path.join(sessionPath, 'todo-list.json'), JSON.stringify({ todos: completed }));
  let stored = task({ employeeId: 'employee', chatSessionId: 'session' });
  let writes = 0;
  const service = new methodExports.CompletionService();
  service.storageManager = { sessionPath };
  service.getTaskForLifecycle = async () => stored;
  service.attachCanonicalProgress = async records => records;
  service.updateTask = async (id, update) => { writes++; stored = { ...stored, ...update }; return stored; };
  assert.equal((await service.reconcileTaskTodos(stored, 'session', 'employee')).status, 'completed');
  assert.equal(stored.status, 'completed');
  assert.equal(await service.reconcileTaskTodos(stored, 'session', 'employee'), null);
  assert.equal(writes, 1);
});

test('a fresh pause or different chat binding wins over stale list metadata', async t => {
  const sessionPath = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aglit-task-todos-'));
  t.after(() => fs.rmSync(sessionPath, { recursive: true, force: true }));
  fs.writeFileSync(path.join(sessionPath, 'todo-list.json'), JSON.stringify({ items: completed }));
  const stale = task({ employeeId: 'employee', chatSessionId: 'session' });
  const service = new methodExports.CompletionService();
  service.storageManager = { sessionPath };
  service.attachCanonicalProgress = async records => records;
  service.updateTask = async () => assert.fail('must not complete this task');
  for (const update of [{ status: 'paused' }, { chatSessionId: 'other' }, { employeeId: 'other' }]) {
    service.getTaskForLifecycle = async () => ({ ...stale, ...update });
    assert.equal(await service.reconcileTaskTodos(stale, 'session', 'employee'), null);
  }
});
