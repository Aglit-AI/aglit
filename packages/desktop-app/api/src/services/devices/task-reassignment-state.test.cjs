const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const Module = require('node:module'), ts = require('typescript');
const filename = require.resolve('./task-reassignment-state.ts');
const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = module.paths;
loaded.require = name => name.endsWith('/native-mcp-durable-json') ? {
  replaceJsonFileDurably: async (file, value) => { assert.equal(typeof value, 'string'); JSON.parse(value); fs.writeFileSync(file, value); },
} : name.endsWith('/session-config-utils') ? {
  parseSessionConfigPayload: raw => ({ value: JSON.parse(raw) }),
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
test('handoff history retains ordered identities and names across chat reads', t => {
  const root = fixture(t);
  const first = state.taskReassignmentActivity({
    requestId: 'first', sourceEmployeeId: 'agle', sourceDeviceId: 'mac', sourceSessionId: 'original',
    sourceName: 'Agle', destinationName: 'Miki',
    destination: { employeeId: 'miki', deviceId: 'mini', sessionId: 'first' },
  }, 1500);
  const second = state.taskReassignmentActivity({
    requestId: 'second', sourceEmployeeId: 'miki', sourceDeviceId: 'mini', sourceSessionId: 'first',
    sourceName: 'Miki', destinationName: 'Joe',
    destination: { employeeId: 'joe', deviceId: 'windows', sessionId: 'second' },
  }, 3000);
  fs.writeFileSync(path.join(root, 'session-config.json'), JSON.stringify({
    taskReassignmentHistory: [first, { at: 2000 }, second],
  }));
  assert.deepEqual(state.readTaskReassignmentConfig(root).history, [first, second]);
});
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
test('the destination allows only a matching durable activation', t => {
  const root = fixture(t), directory = path.join(root, 'task-reassignments', 'incoming');
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'new-chat.json');
  const incoming = { version: 1, taskId: 'task', requestId: 'new-chat', status: 'staged' };
  fs.writeFileSync(file, JSON.stringify(incoming));
  assert.throws(() => state.assertTaskNotReassigning(root, 'task', 'new-chat'), /staged/);
  const activating = { ...incoming, status: 'activating', originalStatus: 'active', activationRunId: 'new-chat' };
  fs.writeFileSync(file, JSON.stringify({ ...activating, activationRunId: 'different-chat' }));
  assert.throws(() => state.assertTaskNotReassigning(root, 'task', 'new-chat'), /staged/);
  fs.writeFileSync(file, JSON.stringify({ ...activating, originalStatus: 'paused' }));
  assert.throws(() => state.assertTaskNotReassigning(root, 'task', 'new-chat'), /staged/);
  fs.writeFileSync(file, JSON.stringify(activating));
  assert.throws(() => state.assertTaskNotReassigning(root, 'task', 'new-chat'), /staged/);
  assert.throws(() => state.assertTaskNotReassigning(root, 'task', 'new-chat', 'different-run'), /staged/);
  state.assertTaskNotReassigning(root, 'task', 'new-chat', 'new-chat');
  assert.throws(() => state.assertTaskNotReassigning(root, 'wrong-task', 'new-chat', 'new-chat'), /identity/);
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
