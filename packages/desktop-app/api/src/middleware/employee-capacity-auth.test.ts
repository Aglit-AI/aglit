import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import * as contract from '../../../../types/src/employee-task-delegation';

const require = createRequire(import.meta.url);
const owner = 'google_100000000000000000001';
const scope = {
  version: 1 as const,
  managerEmployeeId: 'manager',
  employeeId: 'employee',
  sourceDeviceId: 'source',
  targetDeviceId: 'target',
  workspaceId: 'workspace',
  agentId: 'ic-agent',
  requestId: 'request',
};
const assignments = [
  {
    employeeId: 'manager',
    agentId: 'manager-agent',
    primaryLaptopDeviceId: 'source',
  },
  {
    employeeId: 'employee',
    agentId: 'ic-agent',
    primaryLaptopDeviceId: 'target',
    managerEmployeeId: 'manager',
  },
];
const catalog = {
  devices: ['source', 'target'].map(deviceId => ({
    descriptor: { deviceId, kind: 'laptop' },
    workspaceIds: ['workspace'],
  })),
};
const body = { method: 'employee/capacity', delegation: scope };
const route = '/remote-access/api/agents/ic-agent/tools/execute';
const teamKeys = Object.fromEntries(
  ['source', 'target', 'peer', 'peer-laptop'].map(id => [
    id,
    generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    }).publicKey,
  ])
);
function enrolledAssignments(values: typeof assignments, targetKey = teamKeys.target) {
  return values.map(entry => ({
    ...entry,
    primaryLaptopPublicKey:
      entry.primaryLaptopDeviceId === 'target' ? targetKey : teamKeys[entry.primaryLaptopDeviceId],
  }));
}

function load(filename: string, mocks: Record<string, unknown>) {
  const code = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} as any };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: (name: string) => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.startsWith('node:')) return require(name);
      throw new Error(`Unexpected test dependency: ${name}`);
    },
    Request,
    Response,
    Headers,
    URL,
    globalThis,
    process,
    console,
    Buffer,
  });
  return module.exports;
}

function sharedMocks(publicKey: string, signedDeviceId = 'source') {
  const registry = ['source', 'target'].map(deviceId => ({
    deviceId,
    deviceIdentity: { publicKey },
    remoteAccess: { ownerUserId: owner, enabled: true },
  }));
  return {
    registry,
    signed: {
      verifyThirdPartyDeviceRequest: async () => ({
        ok: true,
        deviceId: signedDeviceId,
        ownerUserId: owner,
      }),
    },
    contract,
    catalog: { normalizeRegisteredDeviceCatalog: () => catalog },
    normalize: { normalizeManagedDeviceRegistry: () => registry },
  };
}

test('team coordination admits normal tasks and cross-team work without receipt authority', () => {
  const binding = load(path.resolve(__dirname, '../services/devices/employee-task-binding.ts'), {
    '@aglit-ai/types/employee-task-delegation': contract,
    '../task/task-definition-contract': {
      getTaskDefinitionAgentId: (task: any) => task.sequence.tool.config.agentId,
    },
  });
  const signedScope = {
    ...scope,
    originSessionId: 'sender-chat',
    employeeTaskId: '63b0c4bf-e6d7-409b-81f6-b7f52d7dd7e6',
  };
  const task = {
    id: signedScope.employeeTaskId,
    workspaceId: scope.workspaceId,
    sequence: { tool: { config: { agentId: scope.agentId } } },
  };
  const delegatedTask = {
    ...task,
    sequence: {
      tool: {
        config: {
          agentId: scope.agentId,
          metadata: {
            employeeTaskDelegation: {
              ...signedScope,
              sourceDeviceId: scope.sourceDeviceId,
              managerEmployeeId: 'other-team',
            },
          },
        },
      },
    },
  };
  for (const action of ['get', 'get_run', 'list_runs', 'continue']) {
    assert.doesNotThrow(() => binding.assertEmployeeTaskBinding(task, signedScope, action));
    assert.doesNotThrow(() =>
      binding.assertEmployeeTaskBinding(delegatedTask, signedScope, action)
    );
    for (const invalid of [
      { ...task, workspaceId: 'other' },
      { ...task, id: 'other' },
      { ...task, sequence: { tool: { config: { agentId: 'other-agent' } } } },
    ]) {
      assert.throws(() => binding.assertEmployeeTaskBinding(invalid, signedScope, action));
    }
  }
  for (const action of [
    'run',
    'update',
    'cancel',
    'resume',
    'pause_until',
    'approve_pending_tool',
  ]) {
    // Roster authorization controls lifecycle actions before the resource ownership check.
    assert.doesNotThrow(() => binding.assertEmployeeTaskBinding(task, signedScope, action));
    assert.doesNotThrow(() =>
      binding.assertEmployeeTaskBinding(delegatedTask, signedScope, action)
    );
  }
});

test('capacity contract rejects task/tool injection, unknown aliases and indirect reports', () => {
  assert.equal(contract.parseEmployeeCapacityRequest(body).delegation.agentId, 'ic-agent');
  for (const invalid of [
    { ...body, params: { name: 'p1_system' } },
    { ...body, method: 'tools/call' },
    {
      ...body,
      delegation: { ...scope, employeeTaskId: 'et-' + 'a'.repeat(40) },
    },
    { ...body, delegation: { ...scope, workspace_id: 'workspace' } },
  ]) {
    assert.throws(() => contract.parseEmployeeCapacityRequest(invalid));
  }
  assert.ok(contract.isEmployeeTaskDelegationAuthorized(scope, assignments as any, catalog as any));
  const peerScope = {
    ...scope,
    sourceDeviceId: 'peer-laptop',
  };
  const peerAssignments = [
    ...assignments,
    {
      employeeId: 'peer',
      agentId: 'peer-agent',
      primaryLaptopDeviceId: 'peer-laptop',
      managerEmployeeId: 'manager',
    },
  ];
  const peerCatalog = {
    ...catalog,
    devices: [
      ...catalog.devices,
      {
        descriptor: { deviceId: 'peer-laptop', kind: 'laptop' },
        workspaceIds: ['workspace'],
      },
    ],
  };
  assert.equal(
    contract.isEmployeePeerCoordinationAuthorized(
      peerScope,
      peerAssignments as any,
      peerCatalog as any,
      'continue'
    ),
    true
  );
  assert.equal(
    contract.isEmployeePeerCoordinationAuthorized(
      peerScope,
      peerAssignments as any,
      peerCatalog as any,
      'create'
    ),
    true
  );
  assert.equal(
    contract.isEmployeePeerCoordinationAuthorized(
      peerScope,
      peerAssignments as any,
      peerCatalog as any,
      'update'
    ),
    false
  );
  for (const invalid of [
    { ...scope, employeeId: 'manager' },
    { ...scope, sourceDeviceId: 'target' },
    { ...scope, agentId: 'another-agent' },
  ]) {
    assert.equal(
      contract.isEmployeeTaskDelegationAuthorized(invalid, assignments as any, catalog as any),
      false
    );
  }
  // Middleware loads the roster for the signed workspace and verifies enrolled keys.
  // A second static device catalog must not veto a valid installed roster.
  assert.equal(
    contract.isEmployeeTaskDelegationAuthorized(scope, assignments as any, { devices: [] } as any),
    true
  );
});

test('public boundary permits only signed direct-report snapshot and claims replay before dispatch', async () => {
  const common = sharedMocks('public-key');
  let claims = 0;
  const filename = path.resolve(
    'packages/public-api/src/worker/remote-access/employee-task-delegation-auth.ts'
  );
  const mocks = {
    '@aglit-ai/types/employee-task-delegation': contract,
    '@aglit-ai/types/device-registration': common.catalog,
    '../generated-enterprise-workspaces.json': {
      workspaces: [
        {
          workspaceId: 'workspace',
          deviceAssignments: enrolledAssignments(assignments),
        },
      ],
    },
    '../registered-device-catalog.json': {},
    '../managed-device-registry.json': {},
    '../managed-device-registry-types': common.normalize,
    '../third-party-api/device-signature-auth': common.signed,
  };
  const auth = load(filename, mocks).authenticateEmployeeRequest;
  const request = (payload: unknown, target = route) =>
    new Request(`https://console.aglit.ai${target}`, {
      method: 'POST',
      headers: {
        'x-aglit-device-id': 'source',
        'x-aglit-request-nonce': 'nonce',
      },
      body: JSON.stringify(payload),
    });
  const env = {
    AGLIT_ARTIFACTS: {
      put: async () => {
        claims++;
        return claims === 1 ? {} : null;
      },
    },
  };
  const accepted = await auth(request(body), env);
  assert.equal(accepted.kind, 'capacity');
  assert.equal(accepted.targetDeviceId, 'target');
  const createScope = {
    ...scope,
    requestId: 'delivery-request',
    creationRequestId: 'creation-request',
    originSessionId: 'manager-session',
    employeeTaskId: '',
  };
  createScope.employeeTaskId =
    'et-' +
    createHash('sha256')
      .update(
        JSON.stringify([
          createScope.workspaceId,
          createScope.managerEmployeeId,
          createScope.employeeId,
          createScope.sourceDeviceId,
          createScope.targetDeviceId,
          createScope.agentId,
          createScope.originSessionId,
          createScope.creationRequestId,
        ])
      )
      .digest('hex')
      .slice(0, 40);
  const acceptedCreate = await auth(
    request({
      method: 'tools/call',
      params: {
        name: 'p1_task',
        arguments: { action: 'create', name: 'Create smoke' },
      },
      delegation: createScope,
    }),
    { AGLIT_ARTIFACTS: { put: async () => ({}) } }
  );
  assert.equal(acceptedCreate.kind, 'task');
  assert.equal(acceptedCreate.targetDeviceId, 'target');
  assert.equal((await auth(request(body), env)).status, 409);
  assert.equal((await auth(request({ ...body, params: {} }), env)).status, 400);
  assert.equal((await auth(request(body, route + '?deviceId=target'), env)).status, 400);
  assert.equal(
    (await auth(request({ ...body, delegation: { ...scope, agentId: 'other' } }), env)).status,
    403
  );
  const badSigner = load(filename, {
    ...mocks,
    '../third-party-api/device-signature-auth': sharedMocks('key', 'other').signed,
  }).authenticateEmployeeRequest;
  assert.equal((await badSigner(request(body), env)).status, 403);
  assert.equal(claims, 2, 'denied scope never reaches nonce storage or dispatch');
});

test('desktop snapshot needs enrolled signature and destination key without Worker proof; creates no session', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'aglit-capacity-auth-'));
  try {
    const keys = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    await fs.writeFile(path.join(directory, 'app-rsa-key.pem'), keys.privateKey);
    const common = sharedMocks(keys.publicKey);
    const authenticated = new WeakSet();
    let signatureValid = true;
    const signedVerifier = common.signed.verifyThirdPartyDeviceRequest;
    common.signed.verifyThirdPartyDeviceRequest = async () =>
      signatureValid
        ? signedVerifier()
        : ({ ok: false, status: 401, code: 'invalid_signature' } as any);
    const mocks = {
      '@aglit-ai/types/employee-task-delegation': contract,
      '@aglit-ai/types/device-registration': common.catalog,
      '../../../../public-api/src/worker/managed-device-registry.json': {},
      '../../../../public-api/src/worker/registered-device-catalog.json': {},
      '../../../../public-api/src/worker/managed-device-registry-types': common.normalize,
      '../../../../public-api/src/worker/third-party-api/device-signature-auth': common.signed,
      tsyringe: { container: { resolve: () => ({ userDataPath: directory }) } },
      '../services/core/file-storage-manager': {},
      '../services/task/task-service': {},
      '../services/task/task-definition-contract': {},
      '../services/devices/employee-task-binding': {},
      '../services/asset/employee-file-transfer-scope': {},
      '../services/tool/tool-input-schema-validation': {},
      '../services/workspace/workspace-service': {
        getManagedWorkspaceDeviceAssignments: async () =>
          enrolledAssignments(assignments, keys.publicKey),
      },
      '../utils/remote-worker-identity': {
        verifyRemoteWorkerIdentity: () => {
          throw Error('Employee auth must not need Worker attestation');
        },
      },
      './employee-task-principal': {
        authenticatedEmployeeRequests: authenticated,
      },
    };
    const auth = load(
      path.resolve('packages/desktop-app/api/src/middleware/employee-task-delegation-auth.ts'),
      mocks
    ).authenticateEmployeeTaskDelegation;
    const response = () => ({
      code: 200,
      status(value: number) {
        this.code = value;
        return this;
      },
      json() {
        return this;
      },
    });
    const request = () => ({
      method: 'POST',
      originalUrl: route,
      headers: { 'x-aglit-device-id': 'source' },
      body,
    });
    const req = request();
    const res = response();
    assert.equal(await auth(req, res), true);
    assert.equal(res.code, 200);
    assert.equal(authenticated.has(req), true);
    assert.deepEqual((req as any).employeeCapacity, scope);
    assert.deepEqual((await fs.readdir(directory)).sort(), [
      'app-rsa-key.pem',
      'employee-delegation',
    ]);
    const repeated = request(),
      replay = response();
    await auth(repeated, replay);
    assert.equal(replay.code, 409);
    assert.equal(authenticated.has(repeated), false);
    signatureValid = false;
    const unsigned = request(),
      denied = response();
    await auth(unsigned, denied);
    assert.equal(denied.code, 401);
    assert.equal(authenticated.has(unsigned), false);
    signatureValid = true;
    const otherKeys = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    await fs.writeFile(path.join(directory, 'app-rsa-key.pem'), otherKeys.privateKey);
    const mismatched = request(),
      mismatchResponse = response();
    await auth(mismatched, mismatchResponse);
    assert.equal(mismatchResponse.code, 403);
    assert.equal(authenticated.has(mismatched), false);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
