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
  };
  const module = { exports: {} };
  vm.runInNewContext(transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs' }).code,
    { module, exports: module.exports, require: id => id in imports ? imports[id] : nativeRequire(id), process, Buffer, console, setTimeout, clearTimeout });
  let taskTitle = 'Canonical task title';
  const runtime = module.exports.createNativeSessionHistoryRuntime({ getUserDataPath: () => profile,
    getTaskTitle: async id => id === 'task-a' ? taskTitle : undefined,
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
});
