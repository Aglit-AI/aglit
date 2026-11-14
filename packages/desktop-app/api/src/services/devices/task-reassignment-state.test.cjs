const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const Module = require('node:module'), ts = require('typescript');
const filename = require.resolve('./task-reassignment-state.ts');
const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = module.paths;
loaded.require = name => name.endsWith('/native-mcp-durable-json') ? {
  replaceJsonFileDurably: async (file, value) => { assert.equal(typeof value, 'string'); JSON.parse(value); fs.writeFileSync(file, value); },
} : require(name);
loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, filename);
const state = loaded.exports;
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'task-fence-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
test('the source is fenced from the first intent; routing changes only after commit', async t => {
  const root = fixture(t), taskId = 'original-task';
  const value = { version: 1, taskId, requestId: 'transfer', status: 'pending',
    destination: { deviceId: 'new-device', employeeId: 'new-owner', sessionId: 'new-chat' } };
  await state.writeTaskReassignment(root, value);
  assert.throws(() => state.assertTaskNotReassigning(root, taskId), /moving/);
  assert.equal(state.taskReassignmentTarget(root, taskId), null);
  await state.writeTaskReassignment(root, { ...value, status: 'committed' });
  assert.deepEqual(state.taskReassignmentTarget(root, taskId), value.destination);
  assert.throws(() => state.assertTaskNotReassigning(root, taskId), /moving/);
});
test('a staged destination cannot run; activation authority is task/session scoped', async t => {
  const root = fixture(t), directory = path.join(root, 'task-reassignments', 'incoming');
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'new-chat.json');
  const incoming = { taskId: 'task', requestId: 'new-chat', status: 'staged' };
  fs.writeFileSync(file, JSON.stringify(incoming));
  assert.throws(() => state.assertTaskNotReassigning(root, 'task', 'new-chat'), /staged/);
  await state.withTaskReassignmentActivation(root, 'task', 'new-chat', async () => {
    state.assertTaskNotReassigning(root, 'task', 'new-chat');
    assert.throws(() => state.assertTaskNotReassigning(root, 'wrong-task', 'new-chat'), /identity/);
  });
  assert.throws(() => state.assertTaskNotReassigning(root, 'task', 'new-chat'), /staged/);
  fs.writeFileSync(file, JSON.stringify({ ...incoming, status: 'activated' }));
  state.assertTaskNotReassigning(root, 'task', 'new-chat');
});
test('source path traversal and symlinked records are denied', async t => {
  const root = fixture(t);
  assert.throws(() => state.readTaskReassignment(root, '../other'), /Invalid/);
  const target = path.join(root, 'secret.json'); fs.writeFileSync(target, '{}');
  const file = state.taskReassignmentPath(root, 'task');
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.symlinkSync(target, file);
  assert.throws(() => state.readTaskReassignment(root, 'task'), /Invalid/);
});
