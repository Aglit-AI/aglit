'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { generateKeyPairSync } = require('node:crypto');
const ts = require('typescript');
const contract = require('../../../../types/src/employee-task-delegation.ts');
const { managedDeviceErrorMessage } = require('../../../../crypto/src/managed-device-request.ts');

function harness(configure = () => {}) {
  const assignments = [
    {
      employeeId: 'manager',
      agentId: 'manager-agent',
      primaryLaptopDeviceId: 'manager-device',
    },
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
  for (const assignment of assignments)
    assignment.primaryLaptopPublicKey = generateKeyPairSync('ed25519')
      .publicKey.export({ type: 'spki', format: 'pem' })
      .toString();
  const state = {
    verified: 0,
    claimed: 0,
    signedDeviceId: 'agle-device',
    validSignature: true,
  };
  const dependencies = {
    '@aglit-ai/types/employee-task-delegation': contract,
    '../generated-enterprise-workspaces.json': {
      workspaces: [
        {
          deviceAssignments: assignments,
          employeeTeams: [
            { managerDeviceId: 'manager-device', icDeviceIds: ['agle-device', 'peer-device'] },
          ],
        },
      ],
    },
    '../third-party-api/device-signature-auth': {
      verifyThirdPartyDeviceRequest: async options => {
        state.verified++;
        assert.equal(options.expectedPath, new URL(options.request.url).pathname);
        return state.validSignature && options.trustedPublicKeys.has(state.signedDeviceId)
          ? { ok: true, deviceId: state.signedDeviceId }
          : { ok: false, status: 401, code: 'invalid-signature' };
      },
    },
  };
  configure(dependencies['../generated-enterprise-workspaces.json'].workspaces, assignments);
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
    agentId: 'peer-agent',
    requestId: 'request1',
  };
  const body = {
    method: 'employee/tasks',
    delegation,
    query: { search: 'AGLI-2605', limit: 1 },
  };
  const request = (payload = body, agentId = payload.delegation.agentId) =>
    new Request(`https://unused.invalid/remote-access/api/agents/${agentId}/tools/execute`, {
      method: 'POST',
      headers: {
        'x-aglit-device-id': 'agle-device',
        'x-aglit-request-nonce': 'nonce1',
      },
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
    state,
    body,
    request,
    env,
  };
}

test('signed team creation accepts an ordinary UUID without an et receipt', async () => {
  const { auth, state, body, request, env } = harness();
  const result = await auth(
    request({
      method: 'tools/call',
      params: {
        name: 'p1_task',
        arguments: { action: 'create', name: 'Team communication check' },
      },
      delegation: {
        ...body.delegation,
        originSessionId: 'source-chat',
        employeeTaskId: '04d5773e-972c-4d0c-af4a-b749a3669815',
      },
    }),
    env
  );
  assert.equal(result.kind, 'task');
  assert.equal(result.targetDeviceId, 'peer-device');
  assert.equal(state.verified, 1);
  assert.equal(state.claimed, 1);
});

test('signed planning updates accept canonical dates and reject unrelated inputs before nonce claims', async () => {
  for (const cycle of ['2026-10-05', null]) {
    const { auth, state, body, request, env } = harness();
    const result = await auth(request({
      method: 'tools/call',
      params: { name: 'p1_task', arguments: {
        action: 'update', taskId: 'planning-task', cycle_start_date: cycle,
      } },
      delegation: { ...body.delegation, originSessionId: 'source-chat', employeeTaskId: 'planning-task' },
    }), env);
    assert.equal(result.kind, 'task');
    assert.equal(JSON.parse(result.rawBody).params.arguments.cycle_start_date, cycle);
    assert.equal(state.verified, 1);
    assert.equal(state.claimed, 1);
  }
  for (const fields of [
    { cycle_start_date: '2026-02-30' },
    { cycle_start_date: 5 },
    { cycle_start_date: '2026-10-05', unexpected: true },
  ]) {
    const { auth, state, body, request, env } = harness();
    const result = await auth(request({
      method: 'tools/call',
      params: { name: 'p1_task', arguments: { action: 'update', taskId: 'planning-task', ...fields } },
      delegation: { ...body.delegation, originSessionId: 'source-chat', employeeTaskId: 'planning-task' },
    }), env);
    assert.ok(result instanceof Response);
    assert.equal(result.status, 400);
    assert.equal(state.claimed, 0);
  }
});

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

test('invalid signature, claimed signer, wrong route, cross-team, revoked and unenrolled destinations deny before dispatch', async () => {
  for (const scenario of ['signature', 'signer', 'route', 'team', 'revoked', 'unenrolled']) {
    const { auth, state, body, assignments, request, env } = harness();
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
    if (scenario === 'unenrolled') delete assignments[2].primaryLaptopPublicKey;
    const result = await auth(request(payload, route ?? payload.delegation.agentId), env);
    assert.ok(result instanceof Response, scenario);
    assert.ok([401, 403].includes(result.status), scenario);
    assert.equal(state.claimed, 0, scenario);
  }
});

test('project workspaces do not obscure explicit team discovery, updates or continuation', async () => {
  for (const operation of ['discovery', 'continue', 'update']) {
    const { auth, body, state, request, env } = harness((workspaces, assignments) => {
      workspaces.push({ deviceAssignments: assignments });
    });
    const payload = operation === 'discovery' ? body : continuationBody(body);
    if (operation === 'update') payload.params.arguments = {
      action: 'update', taskId: 'et-original', cycle_start_date: '2026-10-05',
    };
    const result = await auth(request(payload), env);
    assert.equal(result.kind, operation === 'discovery' ? 'discovery' : 'task', operation);
    assert.equal(state.verified, 1, operation);
    assert.equal(state.claimed, 1, operation);
  }
});

test('missing and ambiguous explicit teams deny before signature or nonce effects', async () => {
  for (const configure of [
    workspaces => { delete workspaces[0].employeeTeams; },
    workspaces => { workspaces.push({ ...workspaces[0] }); },
  ]) {
    const { auth, body, state, request, env } = harness(configure);
    const result = await auth(request(body), env);
    assert.equal(result.status, 403);
    assert.equal(state.verified, 0);
    assert.equal(state.claimed, 0);
  }
});

function continuationBody(body) {
  return {
    method: 'tools/call',
    delegation: {
      ...body.delegation,
      originSessionId: 'origin-session',
      employeeTaskId: 'et-original',
      senderOrigin: {
        kind: 'task',
        title: 'Original recovery',
        agentId: 'agle-agent',
        sessionId: 'origin-session',
        deviceId: 'agle-device',
      },
    },
    params: {
      name: 'p1_task',
      arguments: {
        action: 'continue',
        task_id: 'et-original',
        run_id: 'run-original',
        session_id: 'chat-original',
        objective: 'Current authorized work',
        employee_instructions: 'Preserve original owner',
        send_follow_up: true,
        focus: false,
      },
    },
  };
}

test('version1 attributed Continue still authenticates and claims exactly one nonce', async () => {
  const { auth, body, state, request, env } = harness();
  const payload = continuationBody(body);
  const result = await auth(request(payload), env);
  assert.equal(result.kind, 'task');
  assert.deepEqual(
    JSON.parse(JSON.stringify(result.delegation.senderOrigin)),
    payload.delegation.senderOrigin
  );
  assert.deepEqual(JSON.parse(result.rawBody).params.arguments, payload.params.arguments);
  assert.equal(state.verified, 1);
  assert.equal(state.claimed, 1);
});

test('Continue rejection keeps safe field/kind/version through the original managed error formatter', async () => {
  const secret = 'other-user-private-payload-and-signature';
  const cases = [
    [
      'unknown_field',
      '$.params.arguments.*',
      payload => {
        payload.params.arguments[secret] = secret;
      },
    ],
    [
      'unknown_field',
      '$.delegation.senderOrigin.*',
      payload => {
        payload.delegation.senderOrigin[secret] = secret;
      },
    ],
    [
      'missing_field',
      '$.params.arguments',
      payload => {
        delete payload.params.arguments;
      },
    ],
    [
      'unsupported_version',
      '$.delegation.version',
      payload => {
        payload.delegation.version = secret;
      },
    ],
    [
      'invalid_value',
      '$.delegation.requestId',
      payload => {
        payload.delegation.requestId = '../' + secret;
      },
    ],
    [
      'scope_mismatch',
      '$.params.arguments.task_id',
      payload => {
        payload.params.arguments.task_id = secret;
      },
    ],
    [
      'unsupported_operation',
      '$.params.arguments.action',
      payload => {
        payload.params.arguments.action = secret;
      },
    ],
  ];
  for (const [kind, fieldPath, mutate] of cases) {
    const { auth, body, state, request, env } = harness();
    const payload = continuationBody(body);
    payload.params.arguments.objective = secret;
    mutate(payload);
    const result = await auth(request(payload), env);
    assert.equal(result.status, 400);
    const evidence = await result.json();
    assert.deepEqual(Object.keys(evidence).sort(), ['error', 'message']);
    assert.equal(evidence.error, 'Invalid employee delegation request');
    assert.equal(
      managedDeviceErrorMessage(evidence),
      `Invalid employee delegation request [schemaVersion=1; kind=${kind}; fieldPath=${fieldPath}]`
    );
    assert.equal(JSON.stringify(evidence).includes(secret), false);
    assert.equal(state.verified, 0);
    assert.equal(state.claimed, 0);
  }
});

test('malformed JSON and unexpected reader errors never expose body/header/exception text', async () => {
  const secret = 'private-body-header-exception';
  const { auth, body, state, request, env } = harness();
  const malformed = new Request(request().url, {
    method: 'POST',
    headers: {
      'x-aglit-device-id': secret,
      'x-aglit-request-signature': secret,
    },
    body: '{"private":"' + secret,
  });
  const invalidJson = await (await auth(malformed, env)).json();
  assert.equal(
    invalidJson.message,
    'Invalid employee delegation request [schemaVersion=1; kind=invalid_json; fieldPath=$]'
  );
  const broken = request(continuationBody(body));
  broken.clone = () => {
    throw new Error(secret);
  };
  const failure = await (await auth(broken, env)).json();
  assert.equal(
    failure.message,
    'Invalid employee delegation request [schemaVersion=1; kind=invalid_request; fieldPath=$]'
  );
  assert.equal(JSON.stringify([invalidJson, failure]).includes(secret), false);
  assert.equal(state.verified, 0);
  assert.equal(state.claimed, 0);
});

test('valid Continue diagnostics never relax signature, enrollment or device relationship denials', async () => {
  for (const scenario of ['signature', 'signer', 'unenrolled', 'revoked']) {
    const { auth, body, state, request, env, assignments } = harness();
    const payload = continuationBody(body);
    if (scenario === 'signature') state.validSignature = false;
    if (scenario === 'signer') state.signedDeviceId = 'manager-device';
    if (scenario === 'unenrolled') delete assignments[2].primaryLaptopPublicKey;
    if (scenario === 'revoked') assignments.splice(2, 1);
    const result = await auth(request(payload), env);
    assert.ok([401, 403].includes(result.status), scenario);
    const evidence = await result.json();
    assert.equal(evidence.message, undefined);
    assert.equal(state.claimed, 0);
  }
});
