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
  let rejection;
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
    if (name === './task-reassignment-project') return { REASSIGNMENT_PROJECT_NOT_READY: 'TASK_REASSIGNMENT_PROJECT_NOT_READY' };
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
      if (rejection) {
        const { status, body: errorBody } = rejection;
        rejection = undefined;
        return new Response(JSON.stringify(errorBody), { status });
      }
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
    reject: (status, body) => { rejection = { status, body }; },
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

test('tagged static conflicts identify capacity and task identity while generic conflicts stay sanitized', async t => {
  for (const [body, expected] of [
    [{ error: '/private/account/path' }, 'Destination reassignment stage failed (HTTP 409)'],
    [{ code: 'TASK_REASSIGNMENT_CONFLICT', reason: 'capacity', message: '/private/account/path' },
      'Destination reassignment stage failed (HTTP 409). Destination computer resource readiness is unavailable.'],
    [{ code: 'TASK_REASSIGNMENT_CONFLICT', reason: 'task_identity' },
      'Destination reassignment stage failed (HTTP 409). Destination task identity conflicts with this reassignment.'],
    [{ code: 'TASK_REASSIGNMENT_CONFLICT', reason: 'toString' },
      'Destination reassignment stage failed (HTTP 409) [TASK_REASSIGNMENT_CONFLICT]'],
  ]) {
    const f = fixture(t); f.reject(409, body);
    await assert.rejects(f.advance(), error => error.message === expected);
    assert.equal(f.journal.status, 'pending');
    assert.equal(f.journal.error, expected);
    assert.equal(f.journal.requestId, 'transfer');
  }
});

test('502 reports its phase and static transport identifier while retrying the same immutable snapshot', async t => {
  const f = fixture(t);
  f.reject(502, { error: 'tunnel_unreachable', message: 'Private account and host details' });
  await assert.rejects(f.advance(), /stage failed \(HTTP 502\) \[tunnel_unreachable\]/);
  const initial = f.requests[0], digest = f.journal.snapshotSha256;
  assert.equal(f.journal.status, 'pending');
  assert.equal(f.journal.requestId, 'transfer');
  assert(f.journal.retryAt > Date.now());
  f.task.description = 'Changed after uncertain response';
  f.retry(); await f.advance();
  assert.equal(f.requests[1].bundle, initial.bundle);
  assert.equal(f.requests[1].sha256, digest);
  assert.equal(f.requests[1].request_id, initial.request_id);
  assert.equal(f.nativeReads, 1);
  assert.equal(f.journal.status, 'completed');
});

test('activation transport failure keeps committed ownership and access denials suppress remote detail', async t => {
  for (const [status, body, suffix] of [
    [502, { code: 'proxy_error', message: 'Private account details' }, ' [proxy_error]'],
    [502, { error: 'invalid machine identifier with private details' }, ''],
    [403, { code: 'PRIVATE_ACCOUNT_ID', error: 'Private account details' }, ''],
  ]) {
    const f = fixture(t); f.loseActivation();
    await assert.rejects(f.advance(), /Lost activation/);
    f.retry(); f.reject(status, body);
    await assert.rejects(f.advance(), error =>
      error.message === 'Destination reassignment activate failed (HTTP ' + status + ')' + suffix);
    assert.equal(f.journal.status, 'committed');
    assert.equal(f.requests.filter(row => row.operation === 'stage').length, 1);
  }
});

async function routerFailure(error) {
  const filename = require.resolve('../../routers/task-reassignment-router.ts');
  const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = module.paths;
  const crypto = require('node:crypto');
  const key = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'der' });
  const session = { sessionId: 'remote-session', signingPublicKey: key.toString('base64'), encryptionPublicKey: 'encryption-key' };
  const fingerprint = crypto.createHash('sha256').update(key).digest('hex');
  const owner = { ownerId: 'owner', sessionId: 'owner-session', email: 'owner@example.test' };
  let handler;
  loaded.require = name => {
    if (name === 'express') return { Router: () => ({ post: (_path, callback) => { handler = callback; } }) };
    if (name === 'tsyringe') return { container: { resolve: () => ({ validateSessionToken: async () => ({ session }) }) } };
    if (name.endsWith('/remote-channel-principal')) return { getAuthenticatedRemoteChannel: () => ({ kind: 'viewer' }) };
    if (name.endsWith('/user-model-connections')) return { currentModelOwner: async () => owner };
    if (name.endsWith('/remote-session-service')) return { RemoteSessionService: class {} };
    if (name.endsWith('/personal-device-enrollment')) return {
      readEnrolledAccountDevices: async () => [{ deviceId: 'source-device', publicKeyFingerprint: fingerprint }],
      personalDeviceEnrollmentTeam: async () => ({ computers: [{ deviceId: 'source-device' }] }),
    };
    if (name.endsWith('/session-config-utils')) return { getLocalSessionDeviceId: () => 'destination-device' };
    if (name.endsWith('/task-reassignment-receiver')) return { receiveTaskReassignment: async () => { throw error; } };
    if (name.endsWith('/task-reassignment-project')) return { REASSIGNMENT_PROJECT_NOT_READY: 'TASK_REASSIGNMENT_PROJECT_NOT_READY' };
    if (name === './model-connections-router') return { validateModelOperation: () => {} };
    return require(name);
  };
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, filename);
  loaded.exports.createTaskReassignmentRouter({});
  return new Promise(resolve => {
    const response = { headersSent: false, destroyed: false, once() {}, off() {},
      status(status) { this.statusCode = status; return this; },
      json(body) { resolve({ status: this.statusCode, body }); },
    };
    handler({ get: () => 'opaque-token', query: {}, body: {}, encryptionKey: Buffer.alloc(32),
      remoteSession: session, remoteUser: { email: owner.email } }, response);
  });
}

test('router emits only known conflict categories and keeps arbitrary and authentication messages private', async () => {
  const secret = 'Private account and native filesystem details';
  for (const reason of ['capacity', 'task_identity', 'state']) {
    const result = await routerFailure(Object.assign(Error(secret), { status: 409, code: 'TASK_REASSIGNMENT_CONFLICT', reason }));
    assert.equal(result.status, 409);
    assert.equal(result.body.code, 'TASK_REASSIGNMENT_CONFLICT');
    assert.equal(result.body.reason, reason);
    assert(!JSON.stringify(result).includes(secret));
  }
  for (const failure of [
    Object.assign(Error(secret), { status: 409, code: 'TASK_REASSIGNMENT_CONFLICT', reason: secret }),
    Object.assign(Error(secret), { status: 403, code: 'TASK_REASSIGNMENT_CONFLICT', reason: 'capacity' }),
    Object.assign(Error(secret), { status: 409, code: secret, reason: 'capacity' }),
  ]) {
    const result = await routerFailure(failure);
    assert.equal(result.body.code, undefined);
    assert.equal(result.body.reason, undefined);
    assert(!JSON.stringify(result).includes(secret));
  }
});

test('receiver tags resource and existing task conflicts without exposing its private error text', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'task-receiver-conflict-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filename = require.resolve('./task-reassignment-receiver.ts');
  const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = module.paths;
  class TaskService {} class EmployeeManagementService {}
  let duplicate = false;
  loaded.require = name => {
    if (name.startsWith('node:')) return require(name);
    if (name === 'tsyringe') return { container: { resolve: ctor =>
      ctor === EmployeeManagementService ? { getInstalledEmployee: async () => ({ id: 'destination' }) } :
      ctor === TaskService ? { getTaskForExecution: async () => duplicate ? { id: 'task' } : null } : {} } };
    if (name === '../agent/employee-management-service') return { EmployeeManagementService };
    if (name === '../task/task-service') return { TaskService };
    if (name.endsWith('/session-config-utils')) return { getLocalSessionDeviceId: () => 'destination-device' };
    if (name === './employee-capacity') return { readLocalEmployeeCapacity: async () => ({ incomplete: true }) };
    if (name === './task-reassignment-project') return { parseReassignmentProject: () => undefined };
    return {};
  };
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, filename);
  for (const reason of ['capacity', 'task_identity']) {
    duplicate = reason === 'task_identity';
    await assert.rejects(loaded.exports.receiveTaskReassignment({ userDataPath: root }, {
      version: 1, operation: 'preflight', request_id: 'd029a2cc-778f-4321-9d0e-22397a091811',
      task_id: 'task', employee_id: 'destination',
    }, { deviceId: 'source-device', assertCurrent: async () => {} }),
    error => error.status === 409 && error.code === 'TASK_REASSIGNMENT_CONFLICT' && error.reason === reason);
  }
});
