const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Compile the real store with only identity/transport boundaries replaced.
// Files and the owner-private credential reader/writer remain real.
function load(filename, replacements = {}, globals = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(code, { exports, require: name => {
    if (Object.hasOwn(replacements, name)) return replacements[name];
    if (require('node:module').isBuiltin(name)) return require(name);
    throw Error('Unexpected dependency: ' + name);
  }, process, Buffer, AbortSignal, ...globals }, { filename });
  return exports;
}
function fixture(t) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'credential-lifecycle-')));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const records = new Map();
  let owner = { ownerId: 'owner', sessionId: 'account-session' };
  const storage = {
    get: async (_, key) => records.has(key) ? structuredClone(records.get(key)) : null,
    put: async (_, key, value) => { records.set(key, structuredClone(value)); },
    delete: async (_, key) => { records.delete(key); },
    list: async () => [...records.keys()],
  };
  const privateFiles = load(path.join(__dirname, 'private-credential-file.ts'));
  const api = load(path.join(__dirname, 'team-device-credentials.ts'), {
    '../../utils/path-manager': { PathManager: { getUserDataPath: () => directory } },
    './private-credential-file': privateFiles,
    '@aglit-ai/runtime-api/node/conversations/session-config-utils': { getLocalSessionDeviceId: () => 'device' },
    '../provider/user-model-connections': { currentModelOwner: async () => ({ ...owner }) },
    '../remote/team-enrollment-trust': { currentEnrollmentTeam: async () => ({ teamId: 'team', computers: [{ deviceId: 'device' }] }) },
    './private-employee-tools': { privateEmployeeRoster: async () => { throw Error('No peer calls expected'); } },
  });
  const context = { employeeId: 'employee', sessionId: 'chat' };
  return { api, storage, records, context, directory, changeOwner: () => { owner.ownerId = 'another-owner'; } };
}

test('create/update/list/delete preserve exact account scope and private files', async t => {
  const { api, storage, context, directory } = fixture(t);
  await api.shareFileCredential(storage, context, 'example.test', 'one@example.test', 'fixture-first', 'create');
  await assert.rejects(api.shareFileCredential(storage, context, 'example.test', 'one@example.test', 'fixture-rejected', 'create'), /already exists/);
  await assert.rejects(api.shareFileCredential(storage, context, 'example.test', 'missing@example.test', 'fixture-rejected', 'update'), /does not exist/);
  await api.shareFileCredential(storage, context, 'example.test', 'one@example.test', 'fixture-updated', 'update');
  const found = await api.readLocalSharedDeviceCredential(storage, context, 'example.test', 'team', 'ONE@example.test');
  assert.equal(found.password, 'fixture-updated');
  assert.equal(await api.readLocalSharedDeviceCredential(storage, context, 'example.test', 'team', 'another@example.test'), null);
  const list = await api.listLocalCredentials(storage, context);
  assert.equal(list.credentials.length, 1);
  assert.deepEqual(Object.keys(list.credentials[0]).sort(), ['source_device_id', 'username', 'website']);
  assert.equal(JSON.stringify(list).includes('fixture-'), false);
  const files = fs.readdirSync(path.join(directory, 'credentials/shared-device-defaults'));
  assert.equal(files.length, 1);
  assert.equal(fs.statSync(path.join(directory, 'credentials/shared-device-defaults', files[0])).mode & 0o777, 0o600);
  assert.equal((await api.deleteLocalCredential(storage, context, 'example.test', 'one@example.test')).deleted, true);
  assert.equal((await api.deleteLocalCredential(storage, context, 'example.test', 'one@example.test')).deleted, false);
  assert.equal((await api.listLocalCredentials(storage, context)).credentials.length, 0);
  assert.equal(await api.readLocalSharedDeviceCredential(storage, context, 'example.test', 'team', 'one@example.test'), null);
  assert.equal(fs.readdirSync(path.join(directory, 'credentials/shared-device-defaults')).length, 0);
});

test('concurrent creates do not overwrite the first credential', async t => {
  const { api, storage, context } = fixture(t);
  const result = await Promise.allSettled([
    api.shareFileCredential(storage, context, 'example.test', 'one', 'fixture-first', 'create'),
    api.shareFileCredential(storage, context, 'example.test', 'one', 'fixture-second', 'create'),
  ]);
  assert.equal(result.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(result.filter(item => item.status === 'rejected').length, 1);
  assert.equal((await api.readLocalSharedDeviceCredential(storage, context, 'example.test', 'team', 'one')).password, 'fixture-first');
});

test('an account change during a write check stops before private persistence', async t => {
  const { api, storage, context, directory, changeOwner } = fixture(t);
  storage.get = async () => { changeOwner(); return null; };
  await assert.rejects(api.shareFileCredential(storage, context, 'example.test', 'one', 'fixture-private', 'create'), /account or enrollment changed/);
  assert.equal(fs.existsSync(path.join(directory, 'credentials')), false);
});

test('foreign device grants are neither listed nor overwritten/deleted', async t => {
  const { api, storage, records, context } = fixture(t);
  await api.shareFileCredential(storage, context, 'example.test', 'one', 'fixture-private', 'create');
  const [key, grant] = [...records][0];
  records.set(key, { ...grant, deviceId: 'another-device' });
  assert.equal((await api.listLocalCredentials(storage, context)).credentials.length, 0);
  await assert.rejects(api.shareFileCredential(storage, context, 'example.test', 'one', 'fixture-new', 'update'), /grant changed/);
  await assert.rejects(api.deleteLocalCredential(storage, context, 'example.test', 'one'), /grant changed/);
  assert.equal(records.get(key).deviceId, 'another-device');
});

test('delete refuses unsafe files and cancelled calls', async t => {
  const { api, storage, records, context, directory } = fixture(t);
  await api.shareFileCredential(storage, context, 'example.test', 'one', 'fixture-private', 'create');
  const folder = path.join(directory, 'credentials/shared-device-defaults');
  const file = path.join(folder, fs.readdirSync(folder)[0]);
  const target = path.join(directory, 'preserve.txt');
  fs.writeFileSync(target, 'preserve');
  fs.unlinkSync(file); fs.symlinkSync(target, file);
  await assert.rejects(api.deleteLocalCredential(storage, context, 'example.test', 'one'), /Private credential file unavailable/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'preserve');
  assert.equal(records.size, 1);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(api.deleteLocalCredential(storage, { ...context, abortSignal: controller.signal }, 'example.test', 'one'));
  assert.equal(records.size, 1);
});

test('canonical password tool rejects ambiguous writes and routes metadata/delete', async () => {
  const calls = [];
  class BaseTool {
    get name() { return 'Passwords'; }
    createErrorResult(message) { return { isError: true, content: [{ type: 'text', text: message }] }; }
  }
  const module = load(path.join(__dirname, '../tool/first-party-providers/system/tools/passwords-tool.ts'), {
    '../../../../devices/customer-phone-scope': {},
    '@aglit-ai/runtime-api/node/conversations/session-config-utils': { getLocalSessionDeviceId: () => 'device' },
    tsyringe: { container: { resolve: () => ({}) } },
    '@aglit-ai/types/device-registration': {},
    '../../../../core/file-storage-manager': { FileStorageManager: class {} },
    '../../../../devices/team-device-credentials': {
      isDeviceCredentialService: value => ['system', 'phone-passcode', 'windows-pin', 'chrome-remote-desktop'].includes(value),
      listLocalCredentials: async (...args) => { calls.push(['list', ...args.slice(2)]); return { credentials: [] }; },
      deleteLocalCredential: async (...args) => { calls.push(['delete', ...args.slice(2)]); return { deleted: true }; },
      shareKeychainDeviceCredential: async (...args) => { calls.push(['keychain', ...args.slice(2)]); return {}; },
    },
    '../../../../remote/team-enrollment-trust': {},
    '../../../../../utils/path-manager': {},
    '../../../../devices/private-credential-file': {},
    '../../../../devices/registered-device-service': {},
    '../../base-tool': { BaseTool },
  });
  const tool = new module.PasswordsTool();
  const context = { employeeId: 'employee', sessionId: 'chat' };
  for (const args of [
    { action: 'create', website: 'example.test', username: 'one', password: 'fixture-not-accepted' },
    { action: 'create', website: 'example.test', username: 'one' },
    { action: 'update', website: 'system', username: 'one', credential_source: 'keychain', keychain_item: 'item', keychain_account: 'one' },
    { action: 'delete', website: 'chrome-remote-desktop', username: 'another-device' },
    { action: 'create', website: 'example.test', username: 'one', credential_source: 'keychain', keychain_item: 'item', keychain_account: 'two' },
    { action: 'list', username: 'one' },
  ]) assert.equal((await tool.execute(args, context)).isError, true);
  assert.equal(calls.length, 0);
  assert.equal((await tool.execute({ action: 'list' })).isError, true);
  assert.equal((await tool.execute({ action: 'list' }, context)).isError, false);
  assert.equal((await tool.execute({ action: 'delete', website: 'example.test', username: 'one' }, context)).isError, false);
  assert.equal((await tool.execute({ action: 'create', website: 'example.test', username: 'one', credential_source: 'keychain', keychain_item: 'item', keychain_account: 'one' }, context)).isError, false);
  assert.deepEqual(calls.map(call => call[0]), ['list', 'delete', 'keychain']);
  assert.equal(calls[2].at(-1), 'create');
  assert.deepEqual([...tool.isReadOnly], ['get', 'get_shared', 'list']);
});

test('owner settings edit preserves the grant and rejects a stale team', async t => {
  const { api, storage, context, records } = fixture(t);
  await api.shareFileCredential(storage, context, 'example.test', 'one', 'fixture-first', 'create');
  const ownerSettings = { employeeId: 'employee', userId: 'owner' };
  const verify = async () => {};
  const grant = structuredClone([...records.values()][0]);
  await assert.rejects(api.updateSharedPassword(storage, ownerSettings, 'example.test', 'one',
    'other-team', 'fixture-rejected', verify), /scope changed/);
  await assert.rejects(api.updateSharedPassword(storage, { ...ownerSettings, userId: 'another-owner' },
    'example.test', 'one', 'team', 'fixture-rejected', verify), /owner required/);
  await api.updateSharedPassword(storage, ownerSettings, 'example.test', 'one', 'team', 'fixture-updated', verify);
  assert.deepEqual([...records.values()], [grant]);
  assert.equal((await api.readLocalSharedDeviceCredential(storage, ownerSettings,
    'example.test', 'team', 'one')).password, 'fixture-updated');
});

test('protected settings creates an exact team grant and refuses duplicates and stale teams', async t => {
  const { api, storage, context } = fixture(t);
  const viewer = { employeeId: context.employeeId, userId: 'owner' };
  const assertOwner = async () => {};
  await assert.rejects(api.createSharedPassword(storage, viewer, 'example.test', 'fixture', 'different-team',
    'synthetic credential', assertOwner), /scope changed/);
  await api.createSharedPassword(storage, viewer, 'example.test', 'fixture', 'team', 'synthetic credential', assertOwner);
  await assert.rejects(api.createSharedPassword(storage, viewer, 'example.test', 'fixture', 'team',
    'replacement fixture', assertOwner), /already exists/);
  const read = await api.readLocalSharedDeviceCredential(storage, viewer, 'example.test', 'team', 'fixture');
  assert.equal(read.password, 'synthetic credential');
});

test('protected file upload stores only safe metadata, validates size and enforces owner and team download', async t => {
  const { api, storage, records, context, directory, changeOwner } = fixture(t);
  const viewer = { employeeId: context.employeeId, userId: 'owner' };
  const payload = Buffer.from([0, 1, 2, 3, 255]).toString('base64');
  const assertOwner = async () => {};
  await assert.rejects(api.createSharedCredentialFile(storage, viewer, 'team', 'large.bin',
    Buffer.alloc(api.maxSharedCredentialFileBytes + 1).toString('base64'), assertOwner), /Invalid shared file/);
  await assert.rejects(api.createSharedCredentialFile(storage, viewer, 'team', 'rejected.bin', payload,
    async () => { throw Error('Protected viewer revoked'); }), /Protected viewer revoked/);
  await api.createSharedCredentialFile(storage, viewer, 'team', 'fixture.bin', payload, assertOwner);
  await assert.rejects(api.createSharedCredentialFile(storage, viewer, 'team', 'fixture.bin', payload, assertOwner), /already exists/);
  const [id, metadata] = [...records.entries()][0];
  assert.equal(metadata.content, undefined);
  assert.equal(JSON.stringify(await api.listSharedCredentialFiles(storage, viewer, 'team')).includes(payload), false);
  const file = await api.readSharedCredentialFile(storage, viewer, 'team', id);
  assert.equal(file.name, 'fixture.bin');
  assert.equal(file.content, payload);
  assert.equal(fs.statSync(path.join(directory, 'credentials/shared-credential-files', id + '.json')).mode & 0o777, 0o600);
  await assert.rejects(api.readSharedCredentialFile(storage, viewer, 'another-team', id), /scope changed/);
  changeOwner();
  await assert.rejects(api.readSharedCredentialFile(storage, viewer, 'team', id), /Authenticated credential owner required/);
});

test('concurrent new credentials cannot overflow the original listing capacity', async t => {
  const { api, storage, records, context } = fixture(t);
  for (let i = 0; i < 127; i++) records.set('existing-' + i, { ownerId: 'unrelated-owner' });
  const viewer = { employeeId: context.employeeId, userId: 'owner' };
  const outcomes = await Promise.allSettled(['one', 'two'].map(username =>
    api.createSharedPassword(storage, viewer, 'example.test', username, 'team', 'synthetic value', async () => {})));
  assert.equal(outcomes.filter(value => value.status === 'fulfilled').length, 1);
  assert.equal(outcomes.find(value => value.status === 'rejected').reason.message, 'Shared credential limit reached');
  assert.equal(records.size, 128);
  assert.equal((await api.listLocalCredentials(storage, viewer, undefined, undefined, true)).credentials.length, 1);
});

test('protected settings mutations require both original viewer and current team administration', async () => {
  const writes = [];
  let canManage = false;
  let listedDeviceId = 'device';
  let roleChecks = 0;
  const original = { ownerId: 'owner', role: 'fixture' };
  const { createAgentPasswordSettingsHandlers } = load(path.join(__dirname, '../../routers/agent-password-settings-handlers.ts'), {
    '@aglit-ai/runtime-api/node/conversations/session-config-utils': { getLocalSessionDeviceId: () => 'device' },
    '../middleware/native-history-routing': { isNativeHistoryIpcRequest: () => false },
    '../services/provider/installed-desktop-owner': { readInstalledDesktopOwner: async () => null },
    '../services/provider/computer-use-history-owner': { readComputerUseHistoryOwner: async () => original },
    '../services/provider/user-model-connections': { currentModelOwner: async () => ({ ownerId: 'owner', token: 'fixture' }) },
    '../config/remote-config': { getPublicApiBaseUrl: () => 'https://fixture.example.test' },
    '../utils/public-api-client': { createBearerAuthHeaders: () => ({ Authorization: 'Bearer synthetic' }) },
    '../services/devices/team-device-credentials': {
      maxSharedCredentialFileBytes: 65536, listLocalCredentials: async () => ({ team_id: 'team', credentials: [] }),
      listSharedCredentialFiles: async () => [], createSharedPassword: async () => { writes.push('credential'); },
      createSharedCredentialFile: async () => { writes.push('upload'); },
      readSharedCredentialFile: async () => { writes.push('download'); return { name: 'fixture.txt', content: 'AA==' }; },
    },
    '../services/tool/first-party-providers/system/tools/passwords-tool': { normalizeWebsite: value => value.trim().toLowerCase() },
  }, { URL, fetch: async url => {
    assert.equal(url.href, 'https://fixture.example.test/api/team/access');
    roleChecks++;
    return { ok: true, json: async () => ({ teams: [{ teamId: 'team', canManage, agents: [{ deviceId: listedDeviceId }] }] }) };
  } });
  const handlers = createAgentPasswordSettingsHandlers({ userDataPath: '/fixture' });
  const request = async (body, deviceId = 'device', teamId = 'team') => {
    const req = { params: { employeeId: 'employee' }, query: { teamId }, body,
      authorizedAgentSettingsScope: { employeeId: 'employee', primaryLaptopDeviceId: deviceId, assertCurrent: async () => {} } };
    const res = { code: 200, setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handlers.action(req, res);
    return res;
  };
  const create = { action: 'create_credential', website: 'example.test', username: 'fixture', password: 'synthetic credential' };
  const upload = { action: 'upload_file', name: 'fixture.txt', content: 'AA==' };
  const download = { action: 'download_file', id: 'a'.repeat(64) };
  assert.equal((await request(create, 'other-device')).code, 403);
  assert.equal((await request(create, 'device', 'another-team')).code, 403);
  assert.equal(roleChecks, 0);
  for (const input of [create, upload, download]) assert.equal((await request(input)).code, 403);
  assert.deepEqual(writes, []);
  canManage = true;
  listedDeviceId = 'removed-device';
  assert.equal((await request(upload)).code, 403);
  listedDeviceId = 'device';
  assert.equal((await request({ ...upload, name: '../fixture.txt' })).code, 400);
  assert.equal((await request(create)).code, 200);
  assert.equal((await request(upload)).code, 200);
  assert.equal((await request(download)).body.content, 'AA==');
  assert.deepEqual(writes, ['credential', 'upload', 'download']);
});
