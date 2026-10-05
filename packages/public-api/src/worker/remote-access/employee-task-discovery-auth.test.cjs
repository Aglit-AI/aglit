'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const contract = require('../../../../types/src/employee-task-delegation.ts');

function harness() {
  const assignments = [
    { employeeId: 'manager', agentId: 'manager-agent', primaryLaptopDeviceId: 'manager-device' },
    {
      employeeId: 'agle',
      managerEmployeeId: 'manager',
      agentId: 'agle-agent',
      primaryLaptopDeviceId: 'agle-device',
    },
    {
      employeeId: 'peer',
      managerEmployeeId: 'manager',
      agentId: 'peer-agent',
      primaryLaptopDeviceId: 'peer-device',
    },
    {
      employeeId: 'outsider',
      managerEmployeeId: 'other-manager',
      agentId: 'outsider-agent',
      primaryLaptopDeviceId: 'outsider-device',
    },
  ];
  const ownerUserId = 'google_100000000000000000001';
  const registry = assignments.map(owner => ({
    deviceId: owner.primaryLaptopDeviceId,
    deviceIdentity: { publicKey: 'test-public-key' },
    remoteAccess: { ownerUserId },
  }));
  const catalog = {
    devices: assignments.map(owner => ({
      descriptor: { deviceId: owner.primaryLaptopDeviceId, kind: 'laptop' },
      workspaceIds: ['squad'],
    })),
  };
  const state = { verified: 0, claimed: 0, signedDeviceId: 'agle-device', validSignature: true };
  const dependencies = {
    '@aglit-ai/types/employee-task-delegation': contract,
    '@aglit-ai/types/device-registration': { normalizeRegisteredDeviceCatalog: () => catalog },
    '../generated-enterprise-workspaces.json': {
      workspaces: [{ workspaceId: 'squad', deviceAssignments: assignments }],
    },
    '../registered-device-catalog.json': {},
    '../managed-device-registry.json': {},
    '../managed-device-registry-types': { normalizeManagedDeviceRegistry: () => registry },
    '../third-party-api/device-signature-auth': {
      verifyThirdPartyDeviceRequest: async options => {
        state.verified++;
        assert.equal(options.expectedPath, new URL(options.request.url).pathname);
        return state.validSignature
          ? { ok: true, deviceId: state.signedDeviceId, ownerUserId }
          : { ok: false, status: 401, code: 'invalid-signature' };
      },
    },
  };
  const filename = path.join(__dirname, 'employee-task-delegation-auth.ts');
  const exports = {};
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText,
    {
      exports,
      Request,
      Response,
      URL,
      require: name => (name.startsWith('node:') ? require(name) : dependencies[name]),
    },
    { filename }
  );
  const delegation = {
    version: 1,
    managerEmployeeId: 'manager',
    employeeId: 'peer',
    sourceDeviceId: 'agle-device',
    targetDeviceId: 'peer-device',
    workspaceId: 'squad',
    agentId: 'peer-agent',
    requestId: 'request1',
  };
  const body = { method: 'employee/tasks', delegation, query: { search: 'AGLI-2605', limit: 1 } };
  const request = (payload = body, agentId = payload.delegation.agentId) =>
    new Request(`https://unused.invalid/remote-access/api/agents/${agentId}/tools/execute`, {
      method: 'POST',
      headers: { 'x-aglit-device-id': 'agle-device', 'x-aglit-request-nonce': 'nonce1' },
      body: JSON.stringify(payload),
    });
  const env = {
    AGLIT_ARTIFACTS: {
      put: async (_, __, options) => {
        assert.equal(options.onlyIf.etagDoesNotMatch, '*');
        state.claimed++;
        return state.claimed === 1 ? {} : null;
      },
    },
  };
  return {
    auth: exports.authenticateEmployeeRequest,
    assignments,
    registry,
    state,
    body,
    request,
    env,
  };
}

test('signed roster discovery is read-only, binds the exact destination and retains nonce protection', async () => {
  const { auth, state, body, request, env } = harness();
  const result = await auth(request(), env);
  assert.equal(result.kind, 'discovery');
  assert.equal(result.targetDeviceId, 'peer-device');
  assert.equal(JSON.parse(result.rawBody).query.search, 'AGLI-2605');
  assert.equal(state.verified, 1);
  assert.equal(state.claimed, 1);
  const replay = await auth(request(body), env);
  assert.equal(replay.status, 409);
});

test('unknown query or scope fields fail before signature verification or nonce effects', async () => {
  const { auth, state, body, request, env } = harness();
  for (const payload of [
    { ...body, query: { ...body.query, surprise: true } },
    { ...body, delegation: { ...body.delegation, role: 'manager' } },
    { ...body, query: { status: ['active'] } },
  ])
    assert.equal((await auth(request(payload), env)).status, 400);
  assert.equal(state.verified, 0);
  assert.equal(state.claimed, 0);
});

test('invalid signature, claimed signer, wrong route, cross-team, revoked and outside-workspace scopes deny before dispatch', async () => {
  for (const scenario of [
    'signature',
    'signer',
    'route',
    'team',
    'revoked',
    'workspace',
    'owner',
  ]) {
    const { auth, state, body, assignments, registry, request, env } = harness();
    let payload = body,
      route;
    if (scenario === 'signature') state.validSignature = false;
    if (scenario === 'signer') state.signedDeviceId = 'manager-device';
    if (scenario === 'route') route = 'manager-agent';
    if (scenario === 'team')
      payload = {
        ...body,
        delegation: {
          ...body.delegation,
          employeeId: 'outsider',
          targetDeviceId: 'outsider-device',
          agentId: 'outsider-agent',
        },
      };
    if (scenario === 'team') assignments.splice(3, 1);
    if (scenario === 'revoked') assignments.splice(2, 1);
    if (scenario === 'workspace')
      payload = { ...body, delegation: { ...body.delegation, workspaceId: 'outside' } };
    if (scenario === 'owner') registry[2].remoteAccess.ownerUserId = 'different-owner';
    const result = await auth(request(payload, route ?? payload.delegation.agentId), env);
    assert.ok(result instanceof Response, scenario);
    assert.ok([401, 403].includes(result.status), scenario);
    assert.equal(state.claimed, 0, scenario);
  }
});
