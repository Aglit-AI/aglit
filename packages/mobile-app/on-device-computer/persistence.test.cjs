'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm'), crypto = require('node:crypto');
const esbuild = require('esbuild');
function evaluate(file, imports) {
  const module = { exports: {} };
  const source = fs.readFileSync(file, 'utf8');
  const code = file.endsWith('.ts') ? esbuild.transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' }).code : source;
  vm.runInNewContext(code, { module, exports: module.exports, require: name => {
    if (Object.hasOwn(imports, name)) return imports[name];
    throw Error('Unexpected dependency: ' + name);
  }, console, setTimeout, clearTimeout, AbortController }, { filename: file });
  return module.exports;
}
function harness(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-session-persistence-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const keys = new Map(), root = directory + '/', ref = {};
  let failCommit = false;
  const secure = { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device', getItemAsync: async key => keys.get(key) ?? null,
    setItemAsync: async (key, value) => { if (failCommit && key.endsWith('sessions_slot')) throw Error('Keychain unavailable'); keys.set(key, value); }, deleteItemAsync: async key => keys.delete(key) };
  const files = { documentDirectory: root, makeDirectoryAsync: async target => fs.mkdirSync(target, { recursive: true }),
    getInfoAsync: async target => { try { const s = fs.statSync(target); return { exists: true, isDirectory: s.isDirectory(), size: s.size }; } catch (e) { if (e.code === 'ENOENT') return { exists: false }; throw e; } },
    readAsStringAsync: async target => fs.readFileSync(target, 'utf8'), writeAsStringAsync: async (target, text) => fs.writeFileSync(target, text),
    readDirectoryAsync: async target => fs.readdirSync(target) };
  const imports = { 'react-native': { Platform: { OS: 'ios' } }, 'expo-crypto': { randomUUID: crypto.randomUUID, CryptoDigestAlgorithm: { SHA256: 'sha256' }, digestStringAsync: async (_, value) => crypto.createHash('sha256').update(value).digest('hex') }, 'expo-file-system/legacy': files, 'expo-secure-store': secure };
  const registry = evaluate(path.join(__dirname, 'computerRegistry.ts'), { ...imports,
    '../../host-setup-shared/src/contracts/customer-employee-name': { createCustomerEmployeeName: () => 'New employee' },
    '../../host-setup-shared/src/contracts/customer-local-setup-contract': { resolveCustomerDefaultEmployeeName: () => 'Employee' } });
  const persistence = evaluate(path.join(__dirname, 'persistence.ts'), { ...imports, './computerRegistry': { computerStorageBinding: value => { assert.equal(value, ref); return { keyPrefix: 'test_', directory: root }; } } });
  return { directory, keys, ref, registry, persistence, files, failCommit: () => { failCommit = true; } };
}
test('native session files larger than the former 12 MiB limit reopen intact', async t => {
  const h = harness(t), storage = await h.persistence.openNativeSessionPersistence(h.ref);
  const snapshot = { version: 1, sessions: [], retained: 'x'.repeat(13 * 1024 * 1024) };
  await storage.save(snapshot);
  const reopened = await h.persistence.openNativeSessionPersistence(h.ref);
  assert.equal((await reopened.load()).retained.length, snapshot.retained.length);
});
test('missing active file recovers same-computer alternate and next save preserves it on failed commit', async t => {
  const h = harness(t), prefix = 'aglit_on_device_computer_v1_test_';
  h.keys.set(prefix + 'sessions_slot', 'a');
  fs.writeFileSync(path.join(h.directory, 'sessions-b.json'), JSON.stringify({ version: 1, sessions: [], retained: 'original' }));
  const storage = await h.persistence.openNativeSessionPersistence(h.ref);
  assert.equal((await storage.load()).retained, 'original');
  h.failCommit();
  await assert.rejects(storage.save({ version: 1, sessions: [] }), /Keychain unavailable/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.directory, 'sessions-b.json'))).retained, 'original');
  const reopened = await h.persistence.openNativeSessionPersistence(h.ref);
  assert.equal((await reopened.load()).retained, 'original');
});
test('committed snapshot wins over an alternate, and corrupt committed data is not silently replaced', async t => {
  const h = harness(t), key = 'aglit_on_device_computer_v1_test_sessions_slot'; h.keys.set(key, 'a');
  fs.writeFileSync(path.join(h.directory, 'sessions-a.json'), JSON.stringify({ retained: 'committed' }));
  fs.writeFileSync(path.join(h.directory, 'sessions-b.json'), JSON.stringify({ retained: 'uncommitted' }));
  const storage = await h.persistence.openNativeSessionPersistence(h.ref);
  assert.equal((await storage.load()).retained, 'committed');
  fs.writeFileSync(path.join(h.directory, 'sessions-a.json'), '{interrupted');
  await assert.rejects(storage.load());
  assert.equal(h.keys.get(key), 'a');
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.directory, 'sessions-b.json'))).retained, 'uncommitted');
});
test('stale Keychain pointers with missing files open an empty history without resetting settings or identity', async t => {
  const h = harness(t), prefix = 'aglit_on_device_computer_v1_test_', notices = [];
  h.keys.set(prefix + 'sessions_slot', 'a'); h.keys.set(prefix + 'employee_id', 'existing-agent');
  h.keys.set(prefix + 'device_id', 'existing-device');
  const configuration = JSON.stringify({ provider: 'codex', name: 'Configured employee' }); h.keys.set(prefix + 'configuration', configuration);
  const storage = await h.persistence.openNativeSessionPersistence(h.ref, kind => notices.push(kind));
  assert.equal(await storage.load(), null);
  assert.equal(h.keys.get(prefix + 'sessions_slot'), 'a');
  assert.equal(storage.employeeId, 'existing-agent');
  const computer = await h.persistence.openComputerPersistence(h.ref);
  assert.equal(computer.deviceId, 'existing-device');
  assert.equal(JSON.stringify(await computer.loadConfiguration()), configuration);
  assert.deepEqual(notices, ['sessions']);
  const { NativeSessionStore } = evaluate(path.resolve(__dirname, '../../runtime-api/provider/session-store.cjs'), { './codex-adapter.cjs': {} });
  const store = await NativeSessionStore.open({ employeeId: storage.employeeId, deviceId: computer.deviceId, persistence: storage, uuid: () => 'new-chat', state: () => ({ assistant_name: 'Configured employee', model: 'model' }), runner: () => ({ run: async () => {} }) });
  const chat = await store.create(); assert.equal(chat.id, 'new-chat');
  const reopened = await h.persistence.openNativeSessionPersistence(h.ref, () => assert.fail('New saved history must reopen normally'));
  assert.equal((await reopened.load()).version, 1);
  assert.equal(reopened.employeeId, 'existing-agent');
  assert.equal(h.keys.get(prefix + 'configuration'), configuration);
});
test('a failed first save after missing history keeps the stale pointer and configuration intact', async t => {
  const h = harness(t), prefix = 'aglit_on_device_computer_v1_test_'; h.keys.set(prefix + 'sessions_slot', 'a');
  const storage = await h.persistence.openNativeSessionPersistence(h.ref);
  assert.equal(await storage.load(), null); h.failCommit();
  await assert.rejects(storage.save({ version: 1, sessions: [] }), /Keychain unavailable/);
  assert.equal(h.keys.get(prefix + 'sessions_slot'), 'a');
  const reopened = await h.persistence.openNativeSessionPersistence(h.ref);
  assert.equal(await reopened.load(), null);
});
test('missing workspace and task snapshots do not block a surviving configured employee', async t => {
  const h = harness(t), prefix = 'aglit_on_device_computer_v1_test_', notices = [];
  h.keys.set(prefix + 'workspace_slot', 'a'); h.keys.set(prefix + 'tasks_slot', 'b');
  const computer = await h.persistence.openComputerPersistence(h.ref, kind => notices.push(kind));
  const tasks = await h.persistence.openNativeTaskPersistence(h.ref, kind => notices.push(kind));
  assert.equal(await computer.loadWorkspace(), null); assert.equal(await tasks.load(), null);
  assert.deepEqual(notices, ['workspace', 'tasks']);
  assert.equal(h.keys.get(prefix + 'workspace_slot'), 'a'); assert.equal(h.keys.get(prefix + 'tasks_slot'), 'b');
});
test('directory, read failure, and corrupt snapshots remain errors rather than empty histories', async t => {
  const h = harness(t), prefix = 'aglit_on_device_computer_v1_test_'; h.keys.set(prefix + 'sessions_slot', 'a');
  const file = path.join(h.directory, 'sessions-a.json'); fs.mkdirSync(file);
  const storage = await h.persistence.openNativeSessionPersistence(h.ref, () => assert.fail('Existing data is not missing'));
  await assert.rejects(storage.load(), /directory/); fs.rmdirSync(file);
  fs.writeFileSync(file, '{corrupt'); await assert.rejects(storage.load());
  const readFile = h.files.readAsStringAsync; h.files.readAsStringAsync = async () => { throw Error('EACCES'); };
  await assert.rejects(storage.load(), /EACCES/); h.files.readAsStringAsync = readFile;
  assert.equal(fs.readFileSync(file, 'utf8'), '{corrupt');
});
test('explicit employee selection survives registry reopen and rejects another account', async t => {
  const h = harness(t), first = await h.registry.openLocalComputerRegistry('first@example.test');
  const original = await first.defaultComputer(), configured = await first.create('Configured employee');
  assert.notEqual(configured.id, original.id);
  await first.select(configured);
  const reopened = await h.registry.openLocalComputerRegistry('first@example.test');
  assert.equal((await reopened.defaultComputer()).id, configured.id);
  const other = await h.registry.openLocalComputerRegistry('other@example.test');
  assert.throws(() => other.select(configured), /another account/);
});
test('shared store persists and restores histories above the former 8 MB ceiling', async () => {
  const { NativeSessionStore } = evaluate(path.resolve(__dirname, '../../runtime-api/provider/session-store.cjs'), { './codex-adapter.cjs': {} });
  let snapshot;
  const options = { employeeId: 'agent', deviceId: 'phone', uuid: () => 'chat', state: () => ({ assistant_name: 'Employee', model: 'model' }), runner: () => ({ run: async () => {} }),
    persistence: { load: async () => snapshot ?? null, save: async value => { snapshot = JSON.parse(JSON.stringify(value)); } } };
  const store = await NativeSessionStore.open(options), chat = await store.create();
  await store.publish(chat.id, { type: 'message_added', message: { id: 'large', role: 'assistant', content: 'x'.repeat(9_000_000), timestamp: new Date().toISOString() } });
  const reopened = await NativeSessionStore.open(options);
  assert.equal(reopened.conversation(chat.id).messages[0].content.length, 9_000_000);
  await assert.rejects(NativeSessionStore.open({ ...options, deviceId: 'other' }), /scope is invalid/);
});
