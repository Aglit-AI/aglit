
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), Module = require('node:module'), ts = require('typescript');

function fixture(t) {
  const values = new Map(), requests = [];
  let authorized = true, team = 'team-one', canManage = true, conflict = false, failWrite = false;
  let pool = { revision: 1, canManage, accounts: [{ deviceId: 'peer', connectionId: 'local:codex:existing' }] };
  const filename = require.resolve('./team-model-account-pool.ts');
  const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = module.paths;
  loaded.require = name => {
    if (name.startsWith('node:')) return require(name);
    if (name.endsWith('/session-config-utils')) return { getLocalSessionDeviceId: () => 'original-device' };
    if (name === '../remote/team-enrollment-trust') return { currentEnrollmentTeam: async () => team ? { teamId: team } : null };
    if (name === '../../config/remote-config') return { getPublicApiBaseUrl: () => 'https://example.invalid' };
    if (name === '../../utils/public-api-client') return { createBearerAuthHeaders: () => ({ authorization: 'Bearer fixture-only' }) };
    return {};
  };
  const originalFetch = global.fetch;
  global.fetch = async (_url, options) => {
    const body = options.method === 'POST' ? JSON.parse(options.body) : undefined;
    requests.push({ method: options.method, body });
    if (body) {
      if (failWrite) return new Response('{}', { status: 503 });
      if (conflict) {
        conflict = false;
        pool = { ...pool, revision: pool.revision + 1, accounts: [...pool.accounts, { deviceId: 'another-peer', connectionId: 'local:claude' }] };
        return new Response('{}', { status: 409 });
      }
      assert.equal(body.expectedRevision, pool.revision);
      pool = { revision: pool.revision + 1, canManage, accounts: body.accounts };
    }
    return Response.json({ ...pool, canManage });
  };
  t.after(() => { global.fetch = originalFetch; });
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, filename);
  const storage = { userDataPath: 'original-profile',
    get: async (namespace, key) => values.get(namespace + key),
    entries: async (namespace, prefix) => [...values].filter(([key]) => key.startsWith(namespace + prefix))
      .map(([key, value]) => [key.slice(namespace.length), value]),
    put: async (namespace, key, value) => { values.set(namespace + key, value); },
  };
  const assertOwner = async () => { if (!authorized) throw Error('Original owner changed'); };
  const owner = { ownerId: 'owner', sessionId: 'session', token: 'fixture-only', email: 'owner@example.test' };
  return {
    share: accounts => loaded.exports.shareNewTeamModelAccounts(storage, owner, assertOwner, accounts),
    requests, values, get pool() { return pool; },
    remove: id => { pool.accounts = pool.accounts.filter(ref => ref.connectionId !== id); },
    conflict: () => { conflict = true; },
    failWrite: value => { failWrite = value; },
    revoke: () => { authorized = false; },
    team: value => { team = value; },
    manage: value => { canManage = value; },
  };
}
const account = (id, provider = 'codex') => ({
  id, kind: 'local', available: true, models: [{ id: provider + '-model', provider }],
  account_key: require('node:crypto').createHash('sha256').update(id).digest('hex'),
});

test('new model accounts across providers join the existing team pool once and later explicit removals persist', async t => {
  const f = fixture(t), accounts = [account('local:codex'), account('local:copilot', 'copilot'), account('local:custom:api', 'custom')];
  await f.share([...accounts, { ...account('local:team-pool:ignored'), name: 'Nested pool' },
    { ...account('local:expired'), expiresAt: 1 }, { ...account('local:voice'), models: [] }]);
  assert.equal(f.pool.accounts.length, 4);
  assert.deepEqual(f.pool.accounts.map(ref => ref.connectionId), ['local:codex:existing', ...accounts.map(value => value.id)]);
  assert.equal(f.requests.filter(request => request.method === 'POST').length, 1);
  assert(!JSON.stringify(f.requests).includes('fixture-only'));
  assert(!JSON.stringify(f.requests).includes('account_key'));
  f.remove('local:codex');
  const before = f.requests.length;
  await f.share(accounts);
  assert.equal(f.requests.length, before);
  assert(!f.pool.accounts.some(ref => ref.connectionId === 'local:codex'));
});

test('concurrent team edits are preserved by refreshing the exact pool revision', async t => {
  const f = fixture(t); f.conflict();
  await f.share([account('local:new')]);
  assert.deepEqual(f.pool.accounts.map(ref => ref.connectionId), ['local:codex:existing', 'local:claude', 'local:new']);
  assert.equal(f.requests.filter(request => request.method === 'POST').length, 2);
  assert.equal(f.values.size, 1);
});

test('offline membership remains unrecorded and retries from the durable connected account', async t => {
  const f = fixture(t); f.failWrite(true);
  await assert.rejects(f.share([account('local:new')]), /unavailable \(HTTP 503\)/);
  assert.equal(f.values.size, 0);
  f.failWrite(false); await f.share([account('local:new')]);
  assert(f.pool.accounts.some(ref => ref.connectionId === 'local:new'));
  assert.equal(f.values.size, 1);
});

test('team enrollment and administrator authority remain required before changing membership', async t => {
  const f = fixture(t);
  f.team(null); await f.share([account('local:new')]); assert.equal(f.requests.length, 0);
  f.team('team-one'); f.manage(false); await f.share([account('local:new')]);
  assert.equal(f.requests.filter(request => request.method === 'POST').length, 0);
  assert.equal(f.values.size, 0);
  f.manage(true); f.revoke();
  await assert.rejects(f.share([account('local:new')]), /owner changed/);
  assert.equal(f.requests.filter(request => request.method === 'POST').length, 0);
});

test('overlapping account completion passes preserve all new account identities', async t => {
  const f = fixture(t);
  await Promise.all([f.share([account('local:first')]), f.share([account('local:second', 'gemini')])]);
  assert.deepEqual(f.pool.accounts.map(ref => ref.connectionId), ['local:codex:existing', 'local:first', 'local:second']);
  assert.equal(f.values.size, 2);
  assert([...f.values.values()].every(value => value === true));
});

test('canonical local preparation enrolls native and API accounts while peer catalog reads keep their read-only scope', async () => {
  const filename = require.resolve('./user-model-connections.ts');
  for (const remote of [false, true]) {
    let shared = 0;
    const local = account('local:codex'), custom = account('local:custom:api', 'custom');
    class SystemSettingsService {}
    class ModelConnectionService { constructor(deps) { this.local = deps.local; } }
    const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = module.paths;
    loaded.require = name => {
      if (name === './consumer-voice-connections') return { restoreConsumerVoiceAccounts: async () => {} };
      if (name === 'tsyringe') return { container: { resolve: token => token === SystemSettingsService
        ? { getSettings: async () => ({ providerSettings: { customEndpoints: [] } }) }
        : { getInstalledEmployeeScope: async () => ({ employeeId: 'employee' }), getAgent: async () => ({ name: 'Employee' }) } } };
      if (name === '../system-settings-service') return { SystemSettingsService };
      if (name.endsWith('/session-config-utils')) return { getLocalSessionDeviceId: () => 'original-device' };
      if (name === './custom-model-connections') return { customModelConnections: async () => [custom] };
      if (name.endsWith('/model-connection-service')) return { ModelConnectionService };
      if (name.endsWith('/local-model-connections')) return { readLocalModelConnections: async () => [local] };
      if (name === './team-model-account-pool') return {
        migrateTeamAccountPool: async () => {},
        shareNewTeamModelAccounts: async (_storage, _owner, assertOwner, accounts) => {
          await assertOwner(); shared++; assert.deepEqual(accounts, [local, custom]);
        },
      };
      if (name === '../user/account-server-service') return { currentApplicationAuthorization: async () => ({
        token: 'fixture-only', session: { user: { id: 'owner', email: 'owner@example.test' }, sessionId: 'session', tokens: { accessToken: 'fixture-only' } },
      }) };
      return {};
    };
    loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText, filename);
    const service = await loaded.exports.userModelConnections({}, remote ? 'owner@example.test' : undefined);
    await service.local();
    assert.equal(shared, remote ? 0 : 1);
  }
});
