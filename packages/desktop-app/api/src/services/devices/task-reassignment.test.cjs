const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const Module = require('node:module'), ts = require('typescript');
function fixture(t, project) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'task-source-transfer-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'outgoing'); fs.mkdirSync(directory);
  const source = path.join(root, 'source'); fs.mkdirSync(source);
  let journal = { version: 1, requestId: 'transfer', taskId: 'task', sourceEmployeeId: 'source',
    sourceDeviceId: 'source-device', sourceSessionId: 'source-chat', ownerId: 'owner', ownerSessionId: 'session',
    destination: { employeeId: 'destination', deviceId: 'destination-device', sessionId: 'transfer' },
    fingerprint: 'a'.repeat(64), reason: 'Required phone', status: 'pending', originalStatus: 'active', updatedAt: 1, ...(project ? { project } : {}) };
  const task = { id: 'task', name: 'Original task', description: 'Original outcome', status: 'paused',
    sequence: { tool: { config: { employeeId: 'source', toolId: 'p1_chat' } } } };
  let writer = false, pendingApproval = false, failStage = false, failActivate = false, missingHistory = false, nativeReads = 0;
  const requests = [], writes = [];
  class FileStorageManager {} class EmployeeManagementService {} class TaskService {} class TaskExecutionService {} class PausedToolService {}
  const filename = require.resolve('./task-reassignment.ts');
  const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = module.paths;
  const receipts = new Map();
  let useModelProxy;
  const state = {
    readTaskReassignment: (_root, id) => structuredClone(id === 'task' ? journal : receipts.get(id)),
    writeTaskReassignment: async (_root, value) => { journal = structuredClone(value); writes.push(journal.status); },
    taskReassignmentPath: (_root, id) => path.join(directory, id + '.json'),
    readTaskReassignmentConfig: () => ({ history: [], useModelProxy }),
    taskReassignmentActivity: value => ({ id: value.requestId }),
  };
  loaded.require = name => {
    if (name === 'tsyringe') return { container: { resolve: ctor => {
      if (ctor === EmployeeManagementService) return { getInstalledEmployee: async () => ({ id: 'source' }) };
      if (ctor === TaskService) return { getTaskForExecution: async () => task, recordTaskReassignment: async (_id, value) => { task.reassignment = value; } };
      if (ctor === PausedToolService) return { ensureStorageLoaded: async () => {},
        rehydratePendingApprovalsForSession: async () => pendingApproval ? [{}] : [] };
      if (ctor === FileStorageManager) return { userDataPath: root };
      if (ctor === TaskExecutionService) return { pauseTaskRunForProviderRelease: async () => {} };
      throw Error('Unexpected dependency');
    } } };
    if (name === '../core/file-storage-manager') return { FileStorageManager };
    if (name === '../agent/employee-management-service') return { EmployeeManagementService };
    if (name === '../task/task-service') return { TaskService };
    if (name === '../task/task-execution-service') return { TaskExecutionService };
    if (name === '../../runtime/desktop-approvals') return { PausedToolService };
    if (name === './task-reassignment-state') return state;
    if (name === './task-reassignment-project') return {};
    if (name === '../task/task-definition-contract') return { getTaskDefinitionEmployeeId: task => task.sequence.tool.config.employeeId };
    if (name.endsWith('/canonical-chat-scope')) return {};
    if (name.endsWith('/session-config-utils')) return { getLocalSessionDeviceId: () => 'source-device' };
    if (name.endsWith('/session-path-resolver')) return { resolveSessionPath: () => source };
    if (name === '../chat/chat-orchestrator-service') return { hasProviderInvocationOwnerForSession: sessionId => writer || sessionId === 'blocked-chat',
      releaseProviderInvocationsForSession: async (_session, options) => { assert.equal(options.pausedByUser, false); } };
    if (name === '../provider/user-model-connections') return { currentModelOwner: async () => ({ ownerId: 'owner', sessionId: 'session' }) };
    if (name === '../provider/codex-session-history') return { prepareNativeSessionHistory: async () => { nativeReads++; return { binding: missingHistory ? null : { threadId: 'original-thread' } }; } };
    if (name === '../remote/private-account-device-channel') return { privateAccountDeviceChannel: () => ({}) };
    if (name === './private-employee-tools') return {};
    if (name === '../provider/remote-model-connection-client') return { requestPrivateDevice: async (_channel, _operation, body) => {
      requests.push(structuredClone(body));
      if (body.operation === 'stage' && failStage) { failStage = false; throw Error('Lost stage acknowledgement'); }
      if (body.operation === 'activate' && failActivate) { failActivate = false; throw Error('Lost activation acknowledgement'); }
      return { ok: true, json: async () => ({ request_id: body.request_id, task_id: body.task_id,
        employee_id: 'destination', device_id: 'destination-device', session_id: 'transfer',
        status: body.operation === 'stage' ? 'staged' : 'activated' }) };
    } };
    if (name.includes('codex-history-transfer')) return { exportCodexHistory: async () => ({ version: 1, rollout: 'complete-native-history' }) };
    return require(name);
  };
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, filename);
  const advance = () => loaded.exports.advanceTaskReassignment({ userDataPath: root }, journal);
  const recover = () => loaded.exports.recoverTaskReassignments({ userDataPath: root });
  const addBlockedSibling = () => {
    const recoveryDirectory = path.join(root, 'task-reassignments', 'outgoing');
    fs.mkdirSync(recoveryDirectory, { recursive: true });
    for (const id of ['blocked', journal.taskId]) fs.writeFileSync(path.join(recoveryDirectory, id + '.json'), '');
    receipts.set('blocked', { ...journal, taskId: 'blocked', sourceSessionId: 'blocked-chat' });
  };
  return { advance, recover, addBlockedSibling, task, requests, writes, root, source,
    setModelProxy: use => { useModelProxy = use; },
    get journal() { return journal; }, retry: () => { journal.retryAt = 0; },
    liveWriter: value => { writer = value; }, approval: value => { pendingApproval = value; },
    loseStage: () => { failStage = true; }, loseActivation: () => { failActivate = true; },
    loseHistory: () => { missingHistory = true; },
    get nativeReads() { return nativeReads; } };
}
test('a live source writer is never exported and approvals remain on the source', async t => {
  const f = fixture(t); f.liveWriter(true); await f.advance();
  assert.equal(f.nativeReads, 0); assert.equal(f.requests.length, 0);
  f.liveWriter(false); f.approval(true); await assert.rejects(f.advance(), /pending tool approvals/);
  assert.equal(f.requests.length, 0); assert.equal(f.journal.status, 'pending');
});
test('a permanently releasing source cannot starve a later pending transfer', async t => {
  const f = fixture(t);
  f.addBlockedSibling();
  await f.recover();
  assert.equal(f.requests.length, 0);
  assert.equal(f.journal.status, 'pending');
  await f.recover();
  assert.equal(f.journal.status, 'completed');
  assert.deepEqual(f.requests.map(request => request.operation), ['stage', 'activate']);
});
test('a lost stage response retries exactly the same snapshot despite later metadata changes', async t => {
  const f = fixture(t); f.loseStage(); await assert.rejects(f.advance(), /Lost stage/);
  const first = f.requests[0]; f.task.description = 'Later edit must not alter an uncertain transfer';
  fs.writeFileSync(path.join(f.source, 'todo-list.json'), JSON.stringify({ items: [] }));
  f.retry(); await f.advance();
  const retry = f.requests.find((request, index) => index > 0 && request.operation === 'stage');
  assert.equal(retry.bundle, first.bundle); assert.equal(retry.sha256, first.sha256);
  assert.equal(f.nativeReads, 1); assert.equal(f.journal.status, 'completed');
  assert(f.writes.indexOf('committed') > f.writes.indexOf('staged'));
  assert(!fs.existsSync(path.join(f.root, 'outgoing', 'task.json.snapshot.gz')));
});
test('missing native history preserves the fenced source instead of staging an empty chat', async t => {
  const f = fixture(t); f.loseHistory();
  await assert.rejects(f.advance(), /persisted Codex history is unavailable/);
  assert.equal(f.requests.length, 0); assert.equal(f.journal.status, 'pending');
});
test('activation failure retains committed ownership and retries activation without restaging', async t => {
  const f = fixture(t); f.loseActivation(); await assert.rejects(f.advance(), /Lost activation/);
  assert.equal(f.journal.status, 'committed'); f.retry(); await f.advance();
  assert.equal(f.requests.filter(row => row.operation === 'stage').length, 1);
  assert.equal(f.journal.status, 'completed');
});


test('the immutable task snapshot and destination operations retain the same project identity', async t => {
  const project = { groupId: '0fb5a39d-5ad8-4e8a-9a31-4e7759234dce', teamId: 'team', directory: 'packages/app' };
  const f = fixture(t, project);
  f.setModelProxy(true);
  await f.advance();
  assert.equal(f.journal.status, 'completed');
  assert.deepEqual(f.requests.map(request => request.project), [project, project]);
  const snapshot = JSON.parse(require('node:zlib').gunzipSync(Buffer.from(f.requests[0].bundle, 'base64')));
  assert.deepEqual(snapshot.project, project);
  assert.equal(snapshot.useModelProxy, true);
});
