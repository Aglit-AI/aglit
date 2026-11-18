'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { DatabaseSync } = require('node:sqlite');
const { transformSync } = require('esbuild');

test('employee pages merge original SQL homes, apply authorization before offsets, and persist only returned pointers', async t => {
  const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'native-catalogue-page-')));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data)); };
  const read = file => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  const sourcePath = id => path.join(profile, 'agents', 'employee', 'sessions', id);
  for (const [source, base] of [['a', 0], ['b', 4]]) {
    const session = sourcePath(source); const home = path.join(session, '.codex-home', '.codex');
    fs.mkdirSync(home, { recursive: true });
    write(path.join(session, 'session-config.json'), { employeeId: 'employee', deviceId: 'device', nativeHistoryAccountNamespace: 'owner', taskId: source === 'a' ? 'task-a' : 'missing-task' });
    const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, title TEXT, archived INTEGER, name TEXT, preview TEXT); CREATE INDEX idx_threads_updated_at ON threads(updated_at DESC, id DESC);');
    for (let i = 1; i <= 4; i++) db.prepare('INSERT INTO threads VALUES (?, ?, 1, ?, ?, ?, 0, NULL, ?)')
      .run(source + i, path.join(home, source + i), base + i, 'exec', 'Chat ' + source + i, 'Chat ' + source + i);
    db.close();
  }
  const ensureSessionConfigFile = async (file, initial, patch) => {
    const current = read(file); const next = current ? { ...current, ...await patch?.(current) } : initial;
    if (JSON.stringify(current) !== JSON.stringify(next)) write(file, next);
  };
  const file = path.join(__dirname, 'native-session-history.ts'); const nativeRequire = createRequire(file);
  const imports = {
    '../identity/installed-employee-identity': { employeeStoragePath: id => id },
    'node:os': { ...os, homedir: () => profile },
    './session-config-utils': { getLocalSessionDeviceId: () => 'device', ensureSessionConfigFile,
      patchSessionConfigFile: async (file, patch) => { const current = read(file); write(file, { ...current, ...await patch(current) }); } },
    '../approvals/native-mcp-durable-json': {}, '../approvals/native-mcp-approval-projection': {},
    './canonical-chat-scope': { assertCanonicalChatScope(input) { assert.equal(input.authorizedEmployeeId, 'employee'); } },
    './session-path-resolver': { resolveSessionPath: (_storage, input) => sourcePath(input.sessionId) },
    '../../../provider/history-import/import-provider-codex.cjs': { createNativeImportReader() { throw Error('Indexed listing must not spawn Codex'); } },
    './native-task-lifecycle': { readNativeTaskCreationMessage() { throw Error('Indexed listing must not read transcript lifecycle'); } },
    './session-timeline-log': {},
  };
  const module = { exports: {} };
  vm.runInNewContext(transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs' }).code,
    { module, exports: module.exports, require: id => id in imports ? imports[id] : nativeRequire(id), process, Buffer, console, setTimeout, clearTimeout });
  let taskTitle = 'Canonical task title';
  let sourceReassigned = false;
  const runtime = module.exports.createNativeSessionHistoryRuntime({ getUserDataPath: () => profile,
    getInstalledEmployeeScope: async () => null,
    getTaskTitle: async id => id === 'task-a' ? taskTitle : undefined,
    isReassignedSourceChat: (_storage, id, scope) => sourceReassigned && id === 'task-a' &&
      scope.sessionId === 'a' && scope.deviceId === 'device' && scope.employeeId === 'employee',
    isSourceRuntime: () => false, readLocalInstallationOwner: async () => ({ namespace: 'owner', evidence: 'admitted' }),
    hasLiveHistoryOwner: () => false, resolveNativeCommand() { throw Error('No native process needed'); } });
  const storage = { userDataPath: profile, getFullFilePath: parts => path.join(profile, ...parts) };
  const options = { limit: 3, canReadSession: id => id !== 'b3' };
  const first = await runtime.listNativeEmployeeConversations(storage, 'employee', { ...options, offset: 0 });
  assert.deepEqual(Array.from(first.conversations, row => row.id), ['b4', 'b2', 'b1']);
  assert.equal(first.conversations[0].title, 'Chat b4');
  assert.equal(first.hasMore, true); assert.equal(first.partial, false);
  assert.deepEqual(fs.readdirSync(path.join(profile, 'sessions')).sort(), ['b1', 'b2', 'b4']);
  const second = await runtime.listNativeEmployeeConversations(storage, 'employee', { ...options, offset: 3 });
  assert.deepEqual(Array.from(second.conversations, row => row.id), ['a4', 'a3', 'a2']);
  assert.equal(second.conversations[0].title, taskTitle);
  assert.equal(second.conversations[0].sessionContext.taskTitle, taskTitle);
  taskTitle = 'Renamed task';
  const last = await runtime.listNativeEmployeeConversations(storage, 'employee', { ...options, offset: 6 });
  assert.deepEqual(Array.from(last.conversations, row => row.id), ['a1']);
  assert.equal(last.conversations[0].title, taskTitle);
  assert.equal(last.hasMore, false); assert.equal(last.totalCountExact, true);
  assert.equal(fs.existsSync(path.join(profile, 'sessions', 'b3')), false);
  const config = path.join(sourcePath('a'), 'session-config.json');
  write(config, { ...read(config), nativeCodexHistory: { threadId: 'a4' } });
  sourceReassigned = true;
  const afterHandoff = await runtime.listNativeEmployeeConversations(storage, 'employee', { ...options, offset: 3 });
  assert.deepEqual(Array.from(afterHandoff.conversations, row => row.id), ['a3', 'a2', 'a1']);
  assert.equal(afterHandoff.totalCount, 6);
  assert.equal(afterHandoff.hasMore, false);
});

/** Ordinary delivery aliases retain the provider of their original native thread. */
async function nativeResumeFixture(t, options = {}) {
  const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'native-resume-provider-')));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const employeeId = 'employee', sessionId = 'original-chat', threadId = 'original-thread';
  const sessionPath = path.join(profile, 'agents', employeeId, 'sessions', sessionId);
  const home = path.join(sessionPath, '.codex-home', '.codex');
  fs.mkdirSync(home, { recursive: true });
  const rollout = path.join(home, 'original.jsonl');
  fs.writeFileSync(rollout, 'original-history-bytes');
  const binding = { version: 1, originalDeviceId: 'device', employeeId, accountNamespace: 'owner',
    threadId, originalCodexHome: home, rolloutPath: rollout };
  const configFile = path.join(sessionPath, 'session-config.json');
  fs.writeFileSync(configFile, JSON.stringify({ employeeId, deviceId: 'device', sessionId,
    nativeHistoryAccountNamespace: 'owner', nativeCodexHistory: binding }));
  const before = fs.readFileSync(configFile, 'utf8');
  let admitted = true, reads = 0, leases = 0;
  const file = path.join(__dirname, 'native-session-history.ts'), nativeRequire = createRequire(file);
  const imports = {
    'node:os': { ...os, homedir: () => profile },
    '../identity/installed-employee-identity': { employeeStoragePath: (base, id, ...parts) => path.join(base, 'agents', id, ...parts) },
    './session-config-utils': { getLocalSessionDeviceId: () => 'device',
      ensureSessionConfigFile() { throw Error('Resume must not rewrite metadata'); },
      patchSessionConfigFile() { throw Error('Resume must not rewrite metadata'); } },
    '../approvals/native-mcp-durable-json': {}, '../approvals/native-mcp-approval-projection': {},
    './canonical-chat-scope': { assertCanonicalChatScope(input) { assert.equal(input.authorizedEmployeeId, employeeId); } },
    './session-path-resolver': { resolveSessionPath: () => sessionPath },
    './native-task-lifecycle': {}, '../../../provider/codex-history-index.cjs': {},
    './session-timeline-log': {},
    '../../../provider/codex-history-custody.cjs': { withColdCodexHistoryHome: async (_home, fn) => fn(),
      registerColdCodexHistoryCloser: () => () => {} },
    '../../../provider/history-import/import-provider-codex.cjs': {
      createNativeImportReader() { throw Error('Resume must reuse its admitted live lease'); } },
  };
  const module = { exports: {} };
  vm.runInNewContext(transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs' }).code,
    { module, exports: module.exports, require: id => id in imports ? imports[id] : nativeRequire(id),
      process, Buffer, console, setTimeout, clearTimeout });
  const runtime = module.exports.createNativeSessionHistoryRuntime({ getUserDataPath: () => profile,
    isSourceRuntime: () => false, readLocalInstallationOwner: async () => {
      if (!admitted) throw Error('Original owner revoked');
      return { namespace: 'owner', evidence: 'admitted' };
    }, hasLiveHistoryOwner: () => true,
    acquireLiveHistoryLease: async ({ authorize }) => {
      leases++; const scope = await authorize();
      return { ...scope, assertCurrent: async () => { if (!admitted) throw Error('Original owner revoked'); },
        request: async (method, input) => {
          reads++; assert.equal(method, 'thread/read');
          assert.equal(input.threadId, threadId); assert.equal(input.includeTurns, false);
          if (options.revoke) admitted = false;
          return { thread: { id: options.wrongThread ? 'different-thread' : threadId,
            path: options.wrongRollout ? rollout + '.other' : rollout, modelProvider: options.provider ?? 'model_connection' } };
        } };
    } });
  const storage = { userDataPath: profile, getFullFilePath: parts => path.join(profile, ...parts) };
  return { prepare: () => runtime.prepareNativeSessionHistory(storage, employeeId, sessionId), binding,
    reads: () => ({ reads, leases }), unchanged() {
      assert.equal(fs.readFileSync(configFile, 'utf8'), before);
      assert.equal(fs.readFileSync(rollout, 'utf8'), 'original-history-bytes');
    } };
}

test('ordinary resume obtains the original provider in one admitted live history read without rewriting history', async t => {
  for (const provider of ['model_connection', 'openai']) {
    const fixture = await nativeResumeFixture(t, { provider });
    const prepared = await fixture.prepare();
    assert.equal(prepared.scope.nativeModelProvider, provider);
    assert.equal(JSON.stringify(prepared.binding), JSON.stringify(fixture.binding));
    assert.deepEqual(fixture.reads(), { reads: 1, leases: 1 });
    fixture.unchanged();
  }
});

test('ordinary resume rejects another thread or rollout, invalid provider and revoked owner', async t => {
  for (const options of [{ wrongThread: true }, { wrongRollout: true }, { provider: 'invalid provider' }, { revoke: true }]) {
    const fixture = await nativeResumeFixture(t, options);
    await assert.rejects(fixture.prepare());
    fixture.unchanged();
  }
});
