'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { generateKeyPairSync } = require('node:crypto');
const ts = require('typescript');
const contract = require('../../../../types/src/employee-task-delegation.ts');

function harness(source, target, teamsOverride) {
  const names = ['mike', 'agle', 'eglit', 'miki', 'milly', 'brian', 'iris'];
  const assignments = names.map(name => ({
    employeeId: name,
    agentId: `${name}-agent`,
    primaryLaptopDeviceId: `${name}-device`,
    primaryLaptopPublicKey: generateKeyPairSync('ed25519')
      .publicKey.export({ type: 'spki', format: 'pem' })
      .toString(),
    additionalDeviceIds: [],
  }));
  const teams = teamsOverride ?? [
    { managerDeviceId: 'mike-device', icDeviceIds: ['agle-device', 'eglit-device', 'miki-device'] },
    { managerDeviceId: 'milly-device', icDeviceIds: ['brian-device', 'iris-device'] },
  ];
  const state = { claimed: 0, signer: `${source}-device` };
  const dependencies = {
    '@aglit-ai/types/employee-task-delegation': contract,
    '../generated-enterprise-workspaces.json': {
      workspaces: [{ workspaceId: 'aglit', deviceAssignments: assignments, employeeTeams: teams }],
    },
    '../third-party-api/device-signature-auth': {
      verifyThirdPartyDeviceRequest: async ({ trustedPublicKeys }) =>
        trustedPublicKeys.has(state.signer)
          ? { ok: true, deviceId: state.signer }
          : { ok: false, status: 403, code: 'device-not-enrolled' },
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
    managerEmployeeId: 'claimed-manager',
    employeeId: target,
    sourceDeviceId: `${source}-device`,
    targetDeviceId: `${target}-device`,
    workspaceId: 'aglit',
    agentId: `${target}-agent`,
    requestId: 'request',
  };
  return {
    state,
    async execute(method) {
      const body =
        method === 'tools/call'
          ? {
              method,
              delegation: {
                ...delegation,
                originSessionId: 'origin',
                employeeTaskId: 'existing-task',
              },
              params: {
                name: 'p1_task',
                arguments: { action: 'continue', task_id: 'existing-task', objective: 'Follow up' },
              },
            }
          : method === 'employee/tasks'
            ? { method, delegation, query: { limit: 1 } }
            : { method, delegation };
      return exports.authenticateEmployeeRequest(
        new Request(
          `https://unused.invalid/remote-access/api/agents/${target}-agent/tools/execute`,
          {
            method: 'POST',
            headers: { 'x-aglit-device-id': state.signer, 'x-aglit-request-nonce': 'nonce' },
            body: JSON.stringify(body),
          }
        ),
        {
          AGLIT_ARTIFACTS: {
            put: async () => {
              state.claimed++;
              return {};
            },
          },
        }
      );
    },
  };
}

test('public boundary denies cross-squad follow-ups, discovery and capacity before nonce effects', async () => {
  for (const [source, target] of [
    ['agle', 'milly'],
    ['milly', 'agle'],
    ['agle', 'brian'],
    ['iris', 'mike'],
  ]) {
    for (const method of ['tools/call', 'employee/tasks', 'employee/capacity']) {
      const h = harness(source, target);
      const result = await h.execute(method);
      assert.equal(result.status, 403, `${source} -> ${target}: ${method}`);
      assert.equal(h.state.claimed, 0);
    }
  }
});

test('public boundary preserves manager, peer and Support & Demo collaboration within each squad', async () => {
  for (const [source, target] of [
    ['agle', 'mike'],
    ['agle', 'eglit'],
    ['milly', 'brian'],
    ['iris', 'brian'],
  ]) {
    const h = harness(source, target);
    const result = await h.execute('tools/call');
    assert.equal(result.kind, 'task');
    assert.equal(result.targetDeviceId, `${target}-device`);
    assert.equal(h.state.claimed, 1);
  }
});

test('public boundary denies missing membership and forged signer', async () => {
  const missing = harness('agle', 'mike', []);
  assert.equal((await missing.execute('tools/call')).status, 403);
  assert.equal(missing.state.claimed, 0);
  const forged = harness('agle', 'mike');
  forged.state.signer = 'milly-device';
  assert.equal((await forged.execute('tools/call')).status, 403);
  assert.equal(forged.state.claimed, 0);
});
