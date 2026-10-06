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

test('desktop create admission claims deterministic scope without hydrating task storage', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'aglit-create-auth-'));
  try {
    const keys = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    await fs.writeFile(path.join(directory, 'app-rsa-key.pem'), keys.privateKey);
    const common = sharedMocks(keys.publicKey);
    const authenticated = new WeakSet();
    const taskScope = {
      ...scope,
      originSessionId: 'manager-session',
      employeeTaskId: '',
    };
    taskScope.employeeTaskId = '04d5773e-972c-4d0c-af4a-b749a3669815';
    const createBody = {
      method: 'tools/call',
      params: {
        name: 'p1_task',
        arguments: {
          action: 'create',
          name: 'Delegation smoke test',
          delegation_message: 'Report hostname and UTC time.',
          estimated_duration_minutes: 3,
        },
      },
      delegation: taskScope,
    };
    let validatedArgs: Record<string, unknown> | null = null;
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
      '../services/devices/employee-task-binding': {
        assertEmployeeTaskBinding: () => {
          throw new Error('create admission must not hydrate task storage');
        },
      },
      '../services/asset/employee-file-transfer-scope': {},
      '../services/tool/tool-input-schema-validation': {
        validateGeneratedToolInput: (_toolId: string, args: Record<string, unknown>) => {
          validatedArgs = args;
          return {
            ok:
              !Object.hasOwn(args, 'delegation_message') &&
              !Object.hasOwn(args, 'estimated_duration_minutes'),
          };
        },
      },
      '../services/workspace/workspace-service': {
        getManagedWorkspaceDeviceAssignments: async () =>
          enrolledAssignments(assignments, keys.publicKey),
      },
      '../utils/remote-worker-identity': {
        verifyRemoteWorkerIdentity: () => ({ ok: true }),
      },
      './employee-task-principal': {
        authenticatedEmployeeRequests: authenticated,
      },
    };
    const auth = load(
      path.resolve('packages/desktop-app/api/src/middleware/employee-task-delegation-auth.ts'),
      mocks
    ).authenticateEmployeeTaskDelegation;
    const req = {
      method: 'POST',
      originalUrl: route,
      headers: { 'x-aglit-device-id': 'source' },
      body: createBody,
    };
    const res = {
      code: 200,
      status(value: number) {
        this.code = value;
        return this;
      },
      json() {
        return this;
      },
    };
    assert.equal(await auth(req, res), true);
    assert.equal(res.code, 200);
    assert.equal(authenticated.has(req), true);
    assert.deepEqual((req as any).employeeTaskDelegation, taskScope);
    assert.equal(
      JSON.stringify(validatedArgs),
      JSON.stringify({ action: 'create', name: 'Delegation smoke test' })
    );
    assert.equal(
      (req as any).body.params.arguments.delegation_message,
      'Report hostname and UTC time.'
    );
    assert.equal((req as any).body._meta.sessionId, `${taskScope.employeeTaskId}-control`);
    const sessionConfig = JSON.parse(
      await fs.readFile(
        path.join(
          directory,
          'agents',
          taskScope.agentId,
          'sessions',
          `${taskScope.employeeTaskId}-control`,
          'session-config.json'
        ),
        'utf8'
      )
    );
    assert.equal(sessionConfig.employeeControlScope.requestId, undefined);
    assert.equal(
      (await fs.readdir(path.join(directory, 'employee-delegation', 'requests'))).length,
      1
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('authorized peers use a caller-scoped control session without replacing the task owner session', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'aglit-peer-task-auth-'));
  try {
    const keys = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    await fs.writeFile(path.join(directory, 'app-rsa-key.pem'), keys.privateKey);
    const taskId = `et-${'a'.repeat(40)}`;
    const ownerScope = {
      ...scope,
      originSessionId: 'manager-session',
      employeeTaskId: taskId,
      requestedByEmail: 'manager@example.com',
    };
    const ownerBinding = { ...ownerScope };
    delete (ownerBinding as Partial<typeof ownerScope>).requestId;
    const ownerSessionId = `${taskId}-control`;
    const ownerConfigPath = path.join(
      directory,
      'agents',
      scope.agentId,
      'sessions',
      ownerSessionId,
      'session-config.json'
    );
    const ownerConfig = {
      agentId: scope.agentId,
      sessionId: ownerSessionId,
      workspaceId: scope.workspaceId,
      employeeControlScope: ownerBinding,
    };
    await fs.mkdir(path.dirname(ownerConfigPath), { recursive: true });
    await fs.writeFile(ownerConfigPath, JSON.stringify(ownerConfig));

    const peerScope = {
      ...scope,
      sourceDeviceId: 'peer-laptop',
      originSessionId: 'peer-session',
      employeeTaskId: taskId,
      requestId: 'peer-request-1',
    };
    const peerAssignments = [
      ...assignments,
      {
        employeeId: 'peer',
        agentId: 'peer-agent',
        primaryLaptopDeviceId: 'peer-laptop',
        managerEmployeeId: scope.managerEmployeeId,
      },
    ];
    const peerCatalog = {
      devices: ['source', 'target', 'peer-laptop'].map(deviceId => ({
        descriptor: { deviceId, kind: 'laptop' },
        workspaceIds: [scope.workspaceId],
      })),
    };
    const registry = ['source', 'target', 'peer-laptop'].map(deviceId => ({
      deviceId,
      deviceIdentity: { publicKey: keys.publicKey },
      remoteAccess: { ownerUserId: owner, enabled: true },
    }));
    const authenticated = new WeakSet();
    let bindingChecks = 0;
    const service = {
      userDataPath: directory,
      getTaskForLifecycle: async (id: string, workspaceId: string) => {
        assert.equal(id, taskId);
        assert.equal(workspaceId, scope.workspaceId);
        return {};
      },
      getDelegatedTaskForExecution: async () => {
        throw new Error('Communication must not require a delegation replica');
      },
      listTaskRuns: async () => [{ id: 'existing-run', sessionId: ownerSessionId }],
    };
    const mocks = {
      '@aglit-ai/types/employee-task-delegation': contract,
      '@aglit-ai/types/device-registration': {
        normalizeRegisteredDeviceCatalog: () => peerCatalog,
      },
      '../../../../public-api/src/worker/managed-device-registry.json': {},
      '../../../../public-api/src/worker/registered-device-catalog.json': {},
      '../../../../public-api/src/worker/managed-device-registry-types': {
        normalizeManagedDeviceRegistry: () => registry,
      },
      '../../../../public-api/src/worker/third-party-api/device-signature-auth': {
        verifyThirdPartyDeviceRequest: async () => ({
          ok: true,
          deviceId: peerScope.sourceDeviceId,
          ownerUserId: owner,
        }),
      },
      tsyringe: { container: { resolve: () => service } },
      '../services/core/file-storage-manager': {},
      '../services/task/task-service': {},
      '../services/task/task-definition-contract': {},
      '../services/devices/employee-task-binding': {
        assertEmployeeTaskBinding: () => {
          bindingChecks++;
        },
      },
      '../services/asset/employee-file-transfer-scope': {},
      '../services/tool/tool-input-schema-validation': {
        validateGeneratedToolInput: () => ({ ok: true }),
      },
      '../services/workspace/workspace-service': {
        getManagedWorkspaceDeviceAssignments: async () =>
          enrolledAssignments(peerAssignments, keys.publicKey),
      },
      '../utils/remote-worker-identity': {
        verifyRemoteWorkerIdentity: () => ({ ok: true }),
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
    const request = (requestId: string) => ({
      method: 'POST',
      originalUrl: route,
      headers: { 'x-aglit-device-id': peerScope.sourceDeviceId },
      body: {
        method: 'tools/call',
        params: { name: 'p1_task', arguments: { action: 'get', taskId } },
        delegation: { ...peerScope, requestId },
      },
    });

    const first = request(peerScope.requestId);
    const firstResponse = response();
    assert.equal(await auth(first as any, firstResponse as any), true);
    assert.equal(firstResponse.code, 200);
    const peerSessionId = (first as any).body._meta.sessionId as string;
    assert.match(peerSessionId, new RegExp(`^${taskId}-peer-[a-f0-9]{16}$`));
    assert.notEqual(peerSessionId, ownerSessionId);

    const second = request('peer-request-2');
    const secondResponse = response();
    assert.equal(await auth(second as any, secondResponse as any), true);
    assert.equal(secondResponse.code, 200);
    assert.equal((second as any).body._meta.sessionId, peerSessionId);
    assert.equal(bindingChecks, 2);
    assert.deepEqual(JSON.parse(await fs.readFile(ownerConfigPath, 'utf8')), ownerConfig);

    const peerConfig = JSON.parse(
      await fs.readFile(
        path.join(
          directory,
          'agents',
          scope.agentId,
          'sessions',
          peerSessionId,
          'session-config.json'
        ),
        'utf8'
      )
    );
    assert.equal(peerConfig.employeeControlScope.sourceDeviceId, peerScope.sourceDeviceId);
    assert.equal(peerConfig.employeeControlScope.originSessionId, peerScope.originSessionId);
    assert.equal(peerConfig.employeeControlScope.requestId, undefined);
    const continuation = request('peer-request-3');
    continuation.body.params.arguments = {
      action: 'continue',
      task_id: taskId,
      run_id: 'existing-run',
      session_id: ownerSessionId,
    } as any;
    const continuationResponse = response();
    await auth(continuation as any, continuationResponse as any);
    assert.equal(continuationResponse.code, 200);
    assert.equal(authenticated.has(continuation), true);
    const wrongRun = request('peer-request-4');
    wrongRun.body.params.arguments = {
      ...continuation.body.params.arguments,
      run_id: 'other-run',
    } as any;
    const wrongResponse = response();
    await auth(wrongRun as any, wrongResponse as any);
    assert.equal(wrongResponse.code, 403);
    assert.equal(authenticated.has(wrongRun), false);
    const wrongSession = request('peer-request-5');
    wrongSession.body.params.arguments = {
      ...continuation.body.params.arguments,
      session_id: 'other-session',
    } as any;
    const wrongSessionResponse = response();
    await auth(wrongSession as any, wrongSessionResponse as any);
    assert.equal(wrongSessionResponse.code, 403);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('snapshot exposes only the assigned employee workspace tasks and retains unknown device measurements', async () => {
  const runs = [
    {
      id: 'run-active',
      sessionId: 'session-active',
      taskId: 'mine',
      state: 'running',
      enqueuedAt: 1000,
      updatedAt: 3000,
      resourceKey: 'checkout-main',
    },
    {
      id: 'run-waiting',
      sessionId: null,
      taskId: 'mine',
      state: 'waiting',
      enqueuedAt: 2000,
      updatedAt: 4000,
      resourceKey: null,
    },
    {
      taskId: 'other-agent',
      state: 'running',
      enqueuedAt: 1000,
      updatedAt: 1000,
    },
    {
      taskId: 'other-workspace',
      state: 'waiting',
      enqueuedAt: 1000,
      updatedAt: 1000,
    },
  ];
  const guard = load(
    path.resolve('packages/desktop-app/api/src/services/chat/resource-pressure.ts'),
    {
      tsyringe: {
        inject: () => () => {},
        singleton: () => (target: unknown) => target,
      },
      '../core/computer-metrics-service': {},
    }
  );
  const providerCapacity = {
    activeCount: 3,
    maxConcurrent: 3,
    availableSlots: 0,
  };
  const services: Record<string, unknown> = {
    runs: { listCapacityRuns: async () => runs },
    tasks: {
      getTaskForExecution: async (id: string) => ({
        id,
        name: id,
        workspaceId: id === 'other-workspace' ? 'secret-workspace' : scope.workspaceId,
        agentId: id === 'other-agent' ? 'secret-agent' : scope.agentId,
      }),
    },
    metrics: {
      getFreshMetrics: async () => ({
        capturedAt: '2026-09-09T00:00:00.000Z',
        aglit: {},
        system: {
          cpuPercent: 96,
          memoryPercent: null,
          diskPercent: null,
          diskTotalBytes: null,
          diskUsedBytes: null,
        },
      }),
    },
  };
  const helper = load(
    path.resolve('packages/desktop-app/api/src/services/devices/employee-capacity.ts'),
    {
      tsyringe: { container: { resolve: (key: string) => services[key] } },
      '@aglit-ai/crypto/managed-device-request': {},
      '../../config/remote-config': {},
      '../core/file-storage-manager': {},
      '../core/computer-metrics-service': { ComputerMetricsService: 'metrics' },
      '../task/durable-task-runtime-store': { DurableTaskRuntimeStore: 'runs' },
      '../task/task-service': { TaskService: 'tasks' },
      '../task/task-definition-contract': {
        getTaskDefinitionAgentId: (task: any) => task.agentId,
      },
      '../chat/resource-pressure': guard,
      '../chat/chat-orchestrator-service': {
        getAutomaticProviderCapacity: () => providerCapacity,
      },
      '../workspace/workspace-service': {},
    }
  );
  const snapshot = await helper.readEmployeeCapacity(scope);
  assert.equal(snapshot.active_count, 1);
  assert.equal(snapshot.queued_count, 1);
  assert.equal(snapshot.tasks.length, 1);
  assert.equal(snapshot.tasks[0].task_id, 'mine');
  assert.equal(snapshot.device.memory_percent, null);
  assert.equal(snapshot.device.disk_free_bytes, null);
  assert.equal(snapshot.device.available_provider_slots, 0);
  assert.equal(JSON.stringify(snapshot).includes('secret'), false);
  assert.equal(snapshot.device.load_status, 'unknown');
  assert.equal(snapshot.device.cpu_core_count, null);
  assert.equal(snapshot.device.resource_pressure.cpuCoreCount, null);
  assert.equal(snapshot.device.sockets_open, null);
  assert.equal(snapshot.device.resource_pressure.pressured, false);
  assert.equal(snapshot.tasks[0].runs[0].run_id, 'run-active');
  assert.equal(snapshot.tasks[0].runs[0].session_id, 'session-active');
  assert.equal(snapshot.tasks[0].runs[0].resource_key, 'checkout-main');
  assert.equal(snapshot.tasks[0].runs[0].updated_at, new Date(3000).toISOString());

  // Known pressure must not become an idle admission recommendation, and an
  // unconfigured provider ceiling must remain distinct from zero free slots.
  (services.metrics as any).getFreshMetrics = async () => ({
    capturedAt: '2026-09-09T00:00:01.000Z',
    aglit: { socketsOpen: 7, socketsMax: 128 },
    system: {
      cpuPercent: 98,
      cpuCoreCount: 4,
      cpuCorePercents: [98, 97, 96, 99],
      memoryPercent: 60,
      diskPercent: null,
      diskTotalBytes: null,
      diskUsedBytes: null,
    },
  });
  providerCapacity.maxConcurrent = Infinity;
  providerCapacity.availableSlots = Infinity;
  const pressured = await helper.readEmployeeCapacity(scope);
  assert.equal(pressured.device.load_status, 'pressured');
  assert.equal(pressured.device.saturated_cpu_core_count, 4);
  assert.equal(pressured.device.resource_pressure.pressured, true);
  assert.equal(pressured.device.sockets_open, 7);
  assert.equal(pressured.device.max_concurrent_providers, null);
  assert.equal(pressured.device.available_provider_slots, null);
});

test('file transfer admits signed teammates at both boundaries and denies cross-team/session scope', async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'aglit-team-transfer-auth-'));
  try {
    const keys = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    await fs.writeFile(path.join(directory, 'app-rsa-key.pem'), keys.privateKey);
    const members = [
      ...assignments,
      {
        employeeId: 'peer',
        agentId: 'peer-agent',
        primaryLaptopDeviceId: 'peer',
        managerEmployeeId: 'manager',
      },
    ];
    const devices = {
      devices: ['source', 'target', 'peer'].map(deviceId => ({
        descriptor: { deviceId, kind: 'laptop' },
        workspaceIds: ['workspace'],
      })),
    };
    const registry = ['source', 'target', 'peer'].map(deviceId => ({
      deviceId,
      deviceIdentity: { publicKey: keys.publicKey },
      remoteAccess: { ownerUserId: owner, enabled: true },
    }));
    let signer = 'peer',
      destinationValid = true,
      claims = 0;
    const signed = {
      verifyThirdPartyDeviceRequest: async () => ({
        ok: true,
        deviceId: signer,
        ownerUserId: owner,
      }),
    };
    const manifest = {
      version: 1,
      delegation: {
        ...scope,
        sourceDeviceId: 'peer',
        originSessionId: 'peer-session',
        employeeTaskId: 'task',
        requestId: 'file-request',
      },
      direction: 'to_employee',
      sourceSessionId: 'peer-session',
      sourceRunId: 'peer-run',
      targetAgentId: 'ic-agent',
      targetSessionId: 'ic-session',
      targetTaskId: 'task',
      assetPath: 'transfers/file-request/proof.png',
      byteCount: 0,
      sha256: 'a'.repeat(64),
    };
    const fileRoute = '/remote-access/api/session-assets/ic-agent/ic-session/' + manifest.assetPath;
    const headers = (m = manifest) => ({
      'x-aglit-device-id': signer,
      'x-aglit-request-nonce': 'nonce',
      'x-aglit-employee-file-manifest': Buffer.from(
        JSON.stringify(contract.parseEmployeeFileTransferManifest(m))
      ).toString('base64url'),
      'content-type': 'application/octet-stream',
      'content-length': '0',
    });
    const publicAuth = load(
      path.resolve('packages/public-api/src/worker/remote-access/employee-task-delegation-auth.ts'),
      {
        '@aglit-ai/types/employee-task-delegation': contract,
        '@aglit-ai/types/device-registration': {
          normalizeRegisteredDeviceCatalog: () => devices,
        },
        '../generated-enterprise-workspaces.json': {
          workspaces: [
            {
              workspaceId: 'workspace',
              deviceAssignments: enrolledAssignments(members, keys.publicKey),
            },
          ],
        },
        '../registered-device-catalog.json': {},
        '../managed-device-registry.json': {},
        '../managed-device-registry-types': {
          normalizeManagedDeviceRegistry: () => registry,
        },
        '../third-party-api/device-signature-auth': signed,
      }
    ).authenticateEmployeeRequest;
    const env = {
      AGLIT_ARTIFACTS: {
        put: async () => {
          claims++;
          return {};
        },
      },
    };
    const publicRequest = (m = manifest) =>
      new Request('https://console.aglit.ai' + fileRoute, {
        method: 'PUT',
        headers: headers(m),
      });
    const accepted = await publicAuth(publicRequest(), env);
    assert.equal(accepted.kind, 'file');
    assert.equal(accepted.targetDeviceId, 'target');
    assert.equal(
      (
        await publicAuth(
          publicRequest({
            ...manifest,
            delegation: { ...manifest.delegation, workspaceId: 'outside-team' },
          }),
          env
        )
      ).status,
      403
    );
    assert.equal(
      (
        await publicAuth(
          publicRequest({
            ...manifest,
            delegation: { ...manifest.delegation, workspaceId: 'other' },
          }),
          env
        )
      ).status,
      403
    );
    signer = 'source';
    assert.equal((await publicAuth(publicRequest(), env)).status, 403);
    signer = 'peer';
    assert.equal(claims, 1);
    const authenticated = new WeakSet();
    const desktopAuth = load(
      path.resolve('packages/desktop-app/api/src/middleware/employee-task-delegation-auth.ts'),
      {
        '@aglit-ai/types/employee-task-delegation': contract,
        '@aglit-ai/types/device-registration': {
          normalizeRegisteredDeviceCatalog: () => devices,
        },
        '../../../../public-api/src/worker/managed-device-registry.json': {},
        '../../../../public-api/src/worker/registered-device-catalog.json': {},
        '../../../../public-api/src/worker/managed-device-registry-types': {
          normalizeManagedDeviceRegistry: () => registry,
        },
        '../../../../public-api/src/worker/third-party-api/device-signature-auth': signed,
        tsyringe: {
          container: { resolve: () => ({ userDataPath: directory }) },
        },
        '../services/core/file-storage-manager': {},
        '../services/task/task-service': {},
        '../services/devices/employee-task-binding': {},
        '../services/tool/tool-input-schema-validation': {},
        '../services/workspace/workspace-service': {
          getManagedWorkspaceDeviceAssignments: async () =>
            enrolledAssignments(members, keys.publicKey),
        },
        '../utils/remote-worker-identity': {
          verifyRemoteWorkerIdentity: () => ({ ok: true }),
        },
        './employee-task-principal': {
          authenticatedEmployeeRequests: authenticated,
        },
        '../services/asset/employee-file-transfer-scope': {
          authorizeEmployeeFileTransfer: async () => {
            if (!destinationValid) throw Error('Wrong session owner');
          },
        },
      }
    ).authenticateEmployeeTaskDelegation;
    const request = () => ({
      method: 'PUT',
      originalUrl: fileRoute,
      headers: headers(),
    });
    const response = () => ({
      code: 200,
      status(code: number) {
        this.code = code;
        return this;
      },
      json() {
        return this;
      },
    });
    const req = request(),
      res = response();
    await desktopAuth(req, res);
    assert.equal(res.code, 200);
    assert.equal(authenticated.has(req), true);
    const repeat = request(),
      replay = response();
    await desktopAuth(repeat, replay);
    assert.equal(replay.code, 409);
    assert.equal(authenticated.has(repeat), false);
    destinationValid = false;
    const wrong = request(),
      denied = response();
    await desktopAuth(wrong, denied);
    assert.equal(denied.code, 403);
    assert.equal(authenticated.has(wrong), false);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
