'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const ts = require('typescript');
const os = require('node:os');
const contract = require('../../../types/src/employee-task-delegation.ts');
const recovery = require('../../../../scripts/deploy/managed-vm-recovery.cjs');
function load(file, dependencies = {}, globals = {}) {
  const filename = path.resolve(__dirname, file);
  const exports = {};
  const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename, reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  assert.equal((result.diagnostics ?? []).filter(d => d.category === ts.DiagnosticCategory.Error).length, 0);
  vm.runInNewContext(result.outputText, {
    exports, Request, Response, URL, Buffer, TextEncoder, TextDecoder, atob, crypto: crypto.webcrypto,
    Date, ...globals,
    require: name => {
      if (Object.hasOwn(dependencies, name)) return dependencies[name];
      if (name.startsWith('node:')) return require(name);
      throw Error('Unmocked dependency ' + name);
    },
  }, { filename });
  return exports;
}
function authHarness(t, changes = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recovery-auth-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const names = ['manager', 'peer', 'target', 'outsider'];
  const keys = Object.fromEntries(names.map(name => [name, crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })]));
  const assignments = names.map(name => ({
    employeeId: name, agentId: name + '-agent', primaryLaptopDeviceId: name + '-device',
    primaryLaptopPublicKey: keys[name].publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  }));
  const teams = [{ managerDeviceId: 'manager-device', icDeviceIds: ['peer-device', 'target-device'] },
    { managerDeviceId: 'outsider-device', icDeviceIds: [] }];
  const registry = names.map(name => ({
    deviceId: name + '-device', deviceName: name, platform: 'mac', vmName: name + '-vm',
    remoteAccessAllowedEmailPatterns: ['allen@aglit.ai'], workspaces: [{ slug: 'fixture', remoteAccessAllowedEmailPatterns: ['allen@aglit.ai'] }],
  }));
  const workspaces = [{ deviceAssignments: assignments, employeeTeams: teams }];
  changes({ assignments, teams, registry, workspaces });
  const normalized = load('managed-device-registry-types.ts', { '@aglit-ai/types/device-registration': {} });
  const verifier = load('third-party-api/device-signature-auth.ts', {
    '../managed-device-registry.json': registry, '../managed-device-registry-types': normalized,
  });
  const auth = load('vm-restart-auth.ts', {
    '@aglit-ai/types/employee-task-delegation': contract,
    './generated-enterprise-workspaces.json': { workspaces },
    './managed-device-registry.json': registry, './managed-device-registry-types': normalized,
    './third-party-api/device-signature-auth': verifier,
  });
  const requests = [];
  return {
    requests, auth,
    async request(name = 'peer', operation = 'restarts', body = { employee_id: 'target', request_id: 'request-1' }, alter = request => request) {
      const keyPath = path.join(root, name + '.pem');
      fs.writeFileSync(keyPath, keys[name].privateKey.export({ type: 'pkcs8', format: 'pem' }));
      let principal;
      await recovery.signedPost({ api_origin: 'https://unused.invalid/' },
        { device_id: name + '-device', key_path: keyPath }, operation, body,
        async (url, options) => {
          const request = alter(new Request(url, options));
          requests.push(request);
          principal = await auth.authenticateVmRestartRequest(request);
          return Response.json({});
        });
      return principal;
    },
  };
}
test('real device RSA signatures authorize peers/managers and host-only poll/result scope', async t => {
  const h = authHarness(t);
  for (const source of ['manager', 'peer', 'target']) {
    const result = await h.request(source);
    assert.equal(result.operation, 'enqueue');
    assert.equal(result.deviceId, 'target-device');
    assert.equal(result.sourceDeviceId, source + '-device');
  }
  const poll = await h.request('target', 'poll', {});
  assert.equal(poll.deviceId, 'target-device');
  assert.equal(poll.operation, 'poll');
  const outcome = await h.request('target', 'result', { request_id: 'request-1', status: 'restart_started' });
  assert.equal(outcome.operation, 'result');
});
test('cross-team, forged identities, invalid signature and tampered body are denied', async t => {
  const h = authHarness(t);
  assert.equal((await h.request('outsider')).status, 403);
  assert.equal((await h.request('peer', 'restarts', undefined, req => {
    req.headers.set('x-aglit-device-id', 'manager-device'); return req;
  })).status, 401);
  assert.equal((await h.request('peer', 'restarts', undefined, req => {
    req.headers.set('x-aglit-request-signature', 'AAAA'); return req;
  })).status, 401);
  assert.equal((await h.request('peer', 'restarts', undefined, req => new Request(req.url, {
    method: 'POST', headers: req.headers, body: JSON.stringify({ employee_id: 'manager', request_id: 'request-1' }),
  }))).status, 401);
  assert.equal((await h.auth.authenticateVmRestartRequest(new Request('https://unused.invalid/api/device-recovery/poll', { method: 'POST', body: '{}' }))).status, 401);
});
test('closed recovery inputs, malformed JSON, query scope and unsupported targets fail closed', async t => {
  const h = authHarness(t);
  assert.equal((await h.request('peer', 'restarts', { employee_id: 'target', request_id: 'request-1', command: 'shell' })).status, 400);
  assert.equal((await h.request('peer', 'poll', { employee_id: 'target' })).status, 400);
  assert.equal((await h.request('peer', 'restarts', { employee_id: 'target', request_id: 'x'.repeat(2048) })).status, 400);
  assert.equal((await h.request('peer', 'restarts', undefined, req => new Request(req.url + '?device_id=target-device', req))).status, 400);
  assert.equal((await h.request('peer', 'restarts', undefined, req => new Request(req.url, { method: 'POST', headers: req.headers, body: '{' }))).status, 400);
  const disabled = authHarness(t, state => { state.registry.find(d => d.deviceName === 'target').remoteAccess = { enabled: false }; });
  assert.equal((await disabled.request()).status, 403);
  const host = authHarness(t, state => { state.registry.find(d => d.deviceName === 'target').runtimeTarget = 'host'; });
  assert.equal((await host.request()).status, 403);
});
test('project workspace membership does not obscure the single explicit recovery team', async t => {
  const h = authHarness(t, state => {
    state.workspaces.unshift({ deviceAssignments: state.assignments, employeeTeams: [] });
  });
  const result = await h.request();
  assert.equal(result.operation, 'enqueue');
  assert.equal(result.deviceId, 'target-device');
  assert.equal((await h.request('outsider')).status, 403);
  assert.equal((await h.request('peer', 'restarts', undefined, req => {
    req.headers.set('x-aglit-request-signature', 'AAAA'); return req;
  })).status, 401);
});
test('workspace assignment without explicit team membership does not grant recovery', async t => {
  const h = authHarness(t, state => { state.teams[0].icDeviceIds = ['target-device']; });
  const response = await h.request();
  assert.ok(response.status === 401 || response.status === 403);
});
test('missing/ambiguous explicit teams never fall back to workspace membership', async t => {
  for (const change of [state => { state.teams.length = 0; }, state => { state.teams.push(state.teams[0]); },
    state => { state.workspaces.push(state.workspaces[0]); }]) {
    const h = authHarness(t, change);
    const response = await h.request();
    assert.ok(response.status === 401 || response.status === 403);
  }
});
function stateHarness() {
  let now = Date.now();
  class Clock extends Date { static now() { return now; } }
  const data = new Map();
  let alarm;
  let serial = Promise.resolve();
  const ctx = {
    blockConcurrencyWhile(fn) { const next = serial.then(fn); serial = next.catch(() => {}); return next; },
    storage: {
      async get(key) { return structuredClone(data.get(key)); },
      async put(key, value) {
        if (typeof key === 'string') data.set(key, structuredClone(value));
        else for (const [name, val] of Object.entries(key)) data.set(name, structuredClone(val));
      },
      async setAlarm(value) { alarm = value; }, async deleteAll() { data.clear(); },
    },
  };
  const { VmRestartState } = load('vm-restart-state.ts', {}, { Date: Clock });
  const state = new VmRestartState(ctx);
  let nonce = 0;
  return {
    data, state, get alarm() { return alarm; },
    advance(ms) { now += ms; },
    call(operation, body = {}, overrides = {}) {
      return state.fetch(new Request('https://unused.invalid/' + operation, {
        method: 'POST', body: JSON.stringify({
          device_id: 'target-device', source_device_id: 'peer-device',
          nonce: (++nonce).toString(16).padStart(64, '0'), nonceExpiresAt: now + 5 * 60_000,
          ...body, ...overrides,
        }),
      }));
    },
  };
}
test('durable queue serializes concurrent admission and retries without changing request identity', async () => {
  const h = stateHarness();
  const results = await Promise.all([h.call('enqueue', { request_id: 'one' }), h.call('enqueue', { request_id: 'two' })]);
  assert.deepEqual(results.map(r => r.status), [200, 409]);
  assert.equal((await (await h.call('poll')).json()).restart.request_id, 'one');
  const retried = await (await h.call('enqueue', { request_id: 'one' })).json();
  assert.equal(retried.status, 'queued');
  assert.equal((await h.call('enqueue', { request_id: 'one' }, { source_device_id: 'manager-device' })).status, 409);
  await h.call('result', { request_id: 'one', status: 'restart_started' });
  assert.equal((await (await h.call('poll')).json()).restart, null);
  assert.equal((await h.call('result', { request_id: 'one', status: 'failed' })).status, 409);
  assert.equal((await h.call('enqueue', { request_id: 'two' })).status, 409);
  h.advance(5 * 60_000 + 1);
  assert.equal((await h.call('enqueue', { request_id: 'two' })).status, 200);
  assert.equal((await (await h.call('enqueue', { request_id: 'one' })).json()).status, 'restart_started');
});
test('queue expires, rejects replay and bounds nonce/history retention', async () => {
  const h = stateHarness();
  await h.call('enqueue', { request_id: '__proto__' });
  assert.equal((await h.call('enqueue', { request_id: '__proto__' })).status, 200);
  h.advance(5 * 60_000 + 1);
  assert.equal((await (await h.call('poll')).json()).restart, null);
  assert.equal(h.data.get('restart').record.status, 'expired');
  assert.equal((await h.call('result', { request_id: '__proto__', status: 'failed' })).status, 409);
  const nonce = 'f'.repeat(64);
  assert.equal((await h.call('poll', {}, { nonce })).status, 200);
  assert.equal((await h.call('poll', {}, { nonce })).status, 409);
  assert.equal((await h.call('poll', {}, { nonceExpiresAt: 1 })).status, 400);
  for (let i = 0; i < 512; i++) await h.call('poll');
  assert.ok(Object.keys(h.data.get('nonces')).length <= 512);
  h.advance(11 * 60_000);
  assert.equal((await h.call('poll')).status, 200);
  assert.equal(Object.keys(h.data.get('nonces')).length, 1);
  await h.state.alarm();
  assert.equal(h.data.size, 0);
});
